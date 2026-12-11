// Phase 7.16.2: Web Push for Pro accounts (temporary, until the mobile app ships). Free: no server cost per user.
// - A subscription is saved only for Pro. Each send re-checks Pro; a lapsed or expired subscription is removed.
// - Jobs live in Durable Object storage under push:due:<13-digit ms>:<account>:<id>, so the earliest is listed first.
//   The Durable Object alarm wakes exactly at the earliest job: no polling and no cron.
// - Breaks: every POST /breaks replaces the account's break jobs (one minute before each break ends), at no extra request.
// - Pomodoro: the page sends the whole remaining cycle in one request; pause, end or a new plan replaces it.
// Payloads are encrypted as RFC 8291 (aes128gcm) and signed with VAPID (RFC 8292), all with WebCrypto.
import { fail } from './pro-backend.js';

export const PUSH = Object.freeze({ subsMax: 5, jobsMax: 40, sendsPerRun: 40, horizon: 24 * 3600000, lead: 60000, ttl: 600,
    hosts: [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/] });

const enc = new TextEncoder();
export const b64u = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64u = s => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4)), c => c.charCodeAt(0));
const concat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let i = 0; for (const p of parts) { out.set(p, i); i += p.length; } return out; };
const hkdf = async (salt, ikm, info, length) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info },
    await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), length * 8));
const pad = n => String(Math.max(0, Math.floor(n))).padStart(13, '0');
const jobKey = (due, uid, id) => `push:due:${pad(due)}:${uid}:${id}`;
const dueOf = key => Number(key.slice(9, 22));

export function validEndpoint(endpoint) {
    try { const u = new URL(endpoint); return u.protocol === 'https:' && PUSH.hosts.some(h => h.test(u.hostname)); } catch { return false; }
}

// RFC 8291: encrypt one record for the subscription's p256dh/auth keys. `local` (an ECDH key pair) and `salt` are for tests.
export async function encrypt(payload, p256dh, authSecret, local = null, salt = null) {
    const ua = unb64u(p256dh), auth = unb64u(authSecret);
    if (ua.length !== 65 || auth.length !== 16) throw fail(400, 'PUSH_KEY', 'This browser sent an invalid push key.');
    local ||= await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    salt ||= crypto.getRandomValues(new Uint8Array(16));
    const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
    const uaKey = await crypto.subtle.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, local.privateKey, 256));
    const ikm = await hkdf(auth, shared, concat(enc.encode('WebPush: info\0'), ua, asPublic), 32);
    const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
    const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
    const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
    const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(enc.encode(payload), new Uint8Array([2]))));
    const rs = new Uint8Array([0, 0, 16, 0]); // 4096
    return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, body);
}

// RFC 8292: a VAPID JWT for the push service's origin.
export async function vapidHeader(endpoint, jwk, subject, now = Date.now()) {
    const key = await crypto.subtle.importKey('jwk', { ...jwk, key_ops: ['sign'] }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
    const claims = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })));
    const sig = b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head + '.' + claims)));
    return `vapid t=${head}.${claims}.${sig}, k=${publicKeyOf(jwk)}`;
}
export const publicKeyOf = jwk => b64u(concat(new Uint8Array([4]), unb64u(jwk.x), unb64u(jwk.y)));

const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);

export class PushService {
    constructor(sync) { this.sync = sync; this.storage = sync.storage; this.env = sync.env; }
    vapid() {
        try { const jwk = JSON.parse(this.env?.VAPID_PRIVATE_JWK || ''); return jwk?.d && jwk.x && jwk.y ? jwk : null; } catch { return null; }
    }
    subject() { return this.env?.VAPID_SUBJECT || 'https://taskitator.mazendev.com'; }
    info() { const jwk = this.vapid(); return { enabled: !!jwk, public_key: jwk ? publicKeyOf(jwk) : null }; }

    async subs(uid) { return (await this.storage.get('push:sub:' + uid))?.subs || []; }
    async subscribe(uid, body, now = Date.now()) {
        if (!this.vapid()) throw fail(503, 'PUSH_OFF', 'Background notifications are not set up on the server yet.');
        if (!(await this.sync.isPro(uid))) throw fail(403, 'PUSH_PRO', 'Background notifications are a Pro feature. Notifications still work while Taskitator is open.');
        const s = body?.subscription, endpoint = String(s?.endpoint || ''), p256dh = String(s?.keys?.p256dh || ''), auth = String(s?.keys?.auth || '');
        if (!validEndpoint(endpoint) || endpoint.length > 1000) throw fail(400, 'PUSH_SERVICE', 'This browser’s push service isn’t supported.');
        if (unb64u(p256dh).length !== 65 || unb64u(auth).length !== 16) throw fail(400, 'PUSH_KEY', 'This browser sent an invalid push key.');
        const list = (await this.subs(uid)).filter(x => x.endpoint !== endpoint);
        list.push({ endpoint, p256dh, auth, at: now });
        await this.storage.put('push:sub:' + uid, { subs: list.slice(-PUSH.subsMax) });
        return { ok: true, devices: Math.min(list.length, PUSH.subsMax) };
    }
    async unsubscribe(uid, body) {
        const endpoint = String(body?.endpoint || ''), list = (await this.subs(uid)).filter(x => endpoint && x.endpoint !== endpoint);
        if (list.length) await this.storage.put('push:sub:' + uid, { subs: list });
        else { await this.storage.delete('push:sub:' + uid); await this.replace(uid, null, []); }
        return { ok: true };
    }

    // Replaces the account's jobs of one kind (null = every kind).
    async replace(uid, kind, jobs) {
        const idxKey = 'push:idx:' + uid, idx = (await this.storage.get(idxKey)) || [];
        const drop = idx.filter(k => kind === null || (this.kindOf(k) === kind));
        const keep = idx.filter(k => !drop.includes(k));
        const add = jobs.map(j => jobKey(j.due_at, uid, j.id));
        const puts = {}; jobs.forEach((j, i) => { puts[add[i]] = { uid, kind: j.kind, title: j.title, body: j.body, tag: j.tag, actions: j.actions || [], data: j.data || {} }; });
        const gone = drop.filter(k => !add.includes(k));
        if (gone.length) await this.storage.delete(gone);
        if (add.length) await this.storage.put(puts);
        const next = [...keep, ...add];
        if (next.length) await this.storage.put(idxKey, next); else await this.storage.delete(idxKey);
        if (jobs.length) await this.sync.alarmAt(Math.min(...jobs.map(j => j.due_at)));
    }
    kindOf(key) { return key.split(':').pop().split('-')[0]; }

    // Called after every POST /breaks with the new view. No subscription: nothing to schedule.
    async breaks(uid, view, now = Date.now()) {
        const has = (await this.subs(uid)).length > 0;
        const ends = has && Array.isArray(view?.upcoming) ? view.upcoming.filter(e => e.kind === 'break_end' && e.at - PUSH.lead > now + 5000) : [];
        const active = view?.flexible?.active, zone = view?.timezone || 'Asia/Riyadh';
        const clock = ms => { try { return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: zone }).format(ms); } catch { return ''; } };
        const jobs = ends.slice(0, 12).map(e => {
            const flex = active && new Date(active.ends_at).getTime() === e.at;
            return { id: 'break-' + e.at, kind: 'break', due_at: e.at - PUSH.lead, title: 'Your break ends in 1 minute', body: `Break ends at ${clock(e.at)}.`, tag: 'break',
                actions: flex ? [{ action: 'stop-break', title: 'Stop break' }] : [], data: flex ? { id: active.id } : {} };
        });
        await this.replace(uid, 'break', jobs);
    }

    // POST /notify/pomodoro { jobs:[{due_at,title,body}] }: the whole remaining cycle. An empty list cancels.
    async pomodoro(uid, body, now = Date.now()) {
        const list = Array.isArray(body?.jobs) ? body.jobs : null;
        if (!list || list.length > PUSH.jobsMax) throw fail(400, 'PUSH_TOO_MANY', `Send up to ${PUSH.jobsMax} timer alerts.`);
        if (list.length && !(await this.subs(uid)).length) return { ok: true, scheduled: 0 };
        const jobs = list.map((j, i) => {
            const due = Number(j?.due_at);
            if (!Number.isFinite(due) || due <= now - 60000 || due > now + PUSH.horizon) throw fail(400, 'PUSH_TIME', 'A timer alert has an invalid time.');
            return { id: 'pomodoro-' + i, kind: 'pomodoro', due_at: Math.max(due, now), title: clean(j.title, 60) || 'Focus timer', body: clean(j.body, 140), tag: 'pomodoro',
                actions: j.pause ? [{ action: 'pause', title: 'Pause' }] : [] };
        });
        await this.replace(uid, 'pomodoro', jobs);
        return { ok: true, scheduled: jobs.length };
    }

    // Alarm: sends every due job (capped per run). Returns { next: when the next one is due (or null), sent: jobs handled }.
    async run(now = Date.now()) {
        const jwk = this.vapid(), due = await this.storage.list({ prefix: 'push:due:', limit: PUSH.jobsMax });
        let sends = 0, handled = 0;
        const pro = new Map();
        for (const [key, job] of due) {
            if (dueOf(key) > now) break;
            if (sends >= PUSH.sendsPerRun) return { next: now + 1000, sent: handled };
            handled++;
            const uid = job.uid;
            if (!pro.has(uid)) pro.set(uid, await this.sync.isPro(uid).catch(() => false));
            if (jwk && pro.get(uid)) {
                let list = await this.subs(uid), changed = false;
                for (const sub of list) {
                    sends++;
                    const status = await this.send(sub, job, jwk).catch(() => 0);
                    if (status === 404 || status === 410) { sub.gone = true; changed = true; }
                }
                if (changed) { list = list.filter(x => !x.gone); if (list.length) await this.storage.put('push:sub:' + uid, { subs: list }); else await this.storage.delete('push:sub:' + uid); }
            } else if (!pro.get(uid)) await this.storage.delete('push:sub:' + uid); // Pro ended: stop background alerts
            await this.storage.delete(key);
            const idx = ((await this.storage.get('push:idx:' + uid)) || []).filter(k => k !== key);
            if (idx.length) await this.storage.put('push:idx:' + uid, idx); else await this.storage.delete('push:idx:' + uid);
        }
        const next = await this.storage.list({ prefix: 'push:due:', limit: 1 });
        for (const key of next.keys()) return { next: Math.max(dueOf(key), now + 1000), sent: handled };
        return { next: null, sent: handled };
    }
    async send(sub, job, jwk) {
        const payload = JSON.stringify({ title: job.title, body: job.body, tag: job.tag, actions: job.actions, data: { kind: job.kind, ...job.data } });
        const res = await fetch(sub.endpoint, { method: 'POST', body: await encrypt(payload, sub.p256dh, sub.auth),
            headers: { Authorization: await vapidHeader(sub.endpoint, jwk, this.subject()), 'Content-Encoding': 'aes128gcm',
                'Content-Type': 'application/octet-stream', TTL: String(PUSH.ttl), Urgency: 'high' } });
        return res.status;
    }
}
