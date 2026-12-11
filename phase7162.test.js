// Phase 7.16.2: polling rules, the idle state, break "upcoming" events and Pro background push.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import './worker.js'; // load the Worker first (avoids a circular-import error)
const { upcoming } = await import('./break-systems.js');
const { PushService, encrypt, vapidHeader, publicKeyOf, validEndpoint, b64u, unb64u, PUSH } = await import('./push-backend.js');
const read = f => fs.readFileSync(f, 'utf8');
const MIN = 60000;

const ctx = { window: {}, setInterval() {}, CustomEvent: class { constructor(t) { this.type = t; } }, Date, JSON, Number, Math, Array, String };
ctx.window = ctx; ctx.events = []; ctx.dispatchEvent = e => ctx.events.push(e.type);
vm.runInNewContext(read('polling.js'), ctx);
const { TaskitatorPolling: P, TaskitatorIdle: I } = ctx;

test('universe and collab: free 5 minutes, Pro 30 s and 90 s', () => {
    assert.equal(P.tierDelay('universe', 'free'), 5 * MIN);
    assert.equal(P.tierDelay('universe', 'pro'), 30000);
    assert.equal(P.tierDelay('collab', 'free'), 5 * MIN);
    assert.equal(P.tierDelay('collab', 'pro'), 90000);
});
test('break polling: 5 minutes, then every minute from 10 minutes before the next change, then once after it', () => {
    const now = 1e12;
    assert.equal(P.breakDelay({ upcoming: [] }, now), 5 * MIN);
    assert.equal(P.breakDelay({ upcoming: [{ at: now + 60 * MIN }] }, now), 5 * MIN);
    assert.equal(P.breakDelay({ upcoming: [{ at: now + 13 * MIN }] }, now), 3 * MIN); // lands on the 10-minute mark
    assert.equal(P.breakDelay({ upcoming: [{ at: now + 8 * MIN }] }, now), MIN);
    assert.equal(P.breakDelay({ upcoming: [{ at: now + 20000 }] }, now), 21500); // just after the change
    assert.equal(P.breakDelay({}, now), MIN, 'an older Worker without upcoming keeps one minute');
});
test('race: 90 s, and 15 s when a running challenge is under 5 minutes from its finish', () => {
    const end = Date.UTC(2026, 11, 10) - 3 * 3600000; // the end of 9 December in Riyadh
    const c = [{ status: 'active', end: '2026-12-09' }];
    assert.equal(P.challengeEnd(c[0]), end);
    assert.equal(P.raceDelay(c, end - 10 * MIN), 90000);
    assert.equal(P.raceDelay(c, end - 4 * MIN), 15000);
    assert.equal(P.raceDelay([{ status: 'pending', end: '2026-12-09' }], end - MIN), 90000);
});
test('idle: after 10 minutes it sends unsent edits once, pauses, and any input wakes and syncs', async () => {
    const calls = [], dots = [];
    ctx.SyncEngine = { isConfigured: () => true, isDirty: () => calls.length === 0, syncNow: async o => { calls.push(o.origin); } };
    ctx.TaskitatorSyncDot = s => dots.push(s);
    I.last = 0; I.check(5 * MIN); assert.equal(I.idle, false);
    I.check(10 * MIN); await new Promise(r => setTimeout(r, 0));
    assert.equal(I.idle, true); assert.deepEqual(calls, ['auto']); assert.ok(ctx.events.includes('taskitator-idle'));
    I.input();
    assert.equal(I.idle, false); assert.ok(ctx.events.includes('taskitator-wake')); assert.deepEqual(calls, ['auto', 'auto']);
});
test('wiring: every poller pauses while idle; the dot and legend have a purple Idle state', () => {
    for (const f of ['app.js', 'race-ui.js', 'collab-ui.js', 'uni/universe-ui.js', 'study-plans.js']) assert.match(read(f), /TaskitatorIdle\?\.paused\(\)/, f);
    assert.match(read('app.js'), /TaskitatorPolling\.breakDelay/);
    assert.doesNotMatch(read('app.js'), /this\.refresh\(\); \}, 60000\)/);
    assert.match(read('style.css'), /\.sync-dot\.idle \{\s*background-color: #a855f7/);
    assert.match(read('index.html'), /sync-dot idle[\s\S]*Purple: Idle/);
    assert.match(read('collab-ui.js'), /cb-refresh/);
    for (const f of ['index.html', 'settings.html', 'components.html']) assert.match(read(f), /src="polling\.js"/, f);
    assert.match(read('sw.js'), /'\.\/polling\.js'/);
});

test('break view: upcoming lists the next changes in order, all in the future', () => {
    const now = Date.UTC(2026, 11, 10, 9), r = { scheduled: { breaks: [] }, flexible: { active: { planned_end: now + 30 * MIN } }, reserved: [],
        cycle_start: now - 9 * 3600000, cycle_end: now + 15 * 3600000, timezone: 'Asia/Riyadh', day_start_hour: 0, date: '2026-12-10' };
    const list = upcoming(r, now, [{ start_at: now - MIN, end_at: now + 20 * MIN }, { start_at: now + 2 * 3600000, end_at: now + 3 * 3600000 }]);
    assert.deepEqual(list.map(e => e.kind), ['block_end', 'break_end', 'block_start', 'block_end', 'reset']);
    assert.ok(list.every(e => e.at > now));
});

// ---- push --------------------------------------------------------------------------------------------------------------
function store() {
    const m = new Map(); let alarm = null;
    return { m, async get(k) { return m.get(k); }, async put(k, v) { if (typeof k === 'object') for (const [a, b] of Object.entries(k)) m.set(a, b); else m.set(k, v); },
        async delete(k) { for (const x of [].concat(k)) m.delete(x); },
        async list({ prefix, limit }) { return new Map([...m].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).slice(0, limit)); },
        async getAlarm() { return alarm; }, async setAlarm(a) { alarm = a; }, get alarm() { return alarm; } };
}
async function service(pro = true) {
    const { privateKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const jwk = await crypto.subtle.exportKey('jwk', privateKey), storage = store();
    const sync = { storage, env: { VAPID_PRIVATE_JWK: JSON.stringify(jwk) }, isPro: async () => pro,
        async alarmAt(at) { const e = await storage.getAlarm(); if (!e || e > at) await storage.setAlarm(at); } };
    return { svc: new PushService(sync), storage, jwk };
}
async function browserKeys() {
    const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const auth = crypto.getRandomValues(new Uint8Array(16));
    return { ua, auth, keys: { p256dh: b64u(await crypto.subtle.exportKey('raw', ua.publicKey)), auth: b64u(auth) } };
}
// The browser's side of RFC 8291, to check what the Worker sends (also checked against the http_ece reference library).
async function decrypt(body, ua, auth) {
    const salt = body.slice(0, 16), idlen = body[20], as = body.slice(21, 21 + idlen), ct = body.slice(21 + idlen);
    const uaPub = new Uint8Array(await crypto.subtle.exportKey('raw', ua.publicKey)), enc = new TextEncoder();
    const asKey = await crypto.subtle.importKey('raw', as, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, ua.privateKey, 256));
    const h = async (salt, ikm, info, n) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), n * 8));
    const join = (...p) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
    const ikm = await h(auth, shared, join(enc.encode('WebPush: info\0'), uaPub, as), 32);
    const key = await crypto.subtle.importKey('raw', await h(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['decrypt']);
    const out = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: await h(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12) }, key, ct));
    assert.equal(out.at(-1), 2);
    return new TextDecoder().decode(out.slice(0, -1));
}

test('encryption: aes128gcm payload the browser can read; VAPID header signs for the push origin', async () => {
    const { ua, auth, keys } = await browserKeys();
    const body = await encrypt('{"title":"Break"}', keys.p256dh, keys.auth);
    assert.equal(await decrypt(body, ua, auth), '{"title":"Break"}');
    const { jwk } = await service();
    const h = await vapidHeader('https://fcm.googleapis.com/fcm/send/x', jwk, 'https://taskitator.mazendev.com');
    assert.match(h, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/);
    assert.equal(unb64u(publicKeyOf(jwk)).length, 65);
});
test('subscribe: Pro only, known push services only, five devices at most', async () => {
    const { keys } = await browserKeys();
    const free = (await service(false)).svc;
    await assert.rejects(free.subscribe('u1', { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/a', keys } }), /Pro feature/);
    const { svc } = await service();
    await assert.rejects(svc.subscribe('u1', { subscription: { endpoint: 'https://evil.example.com/x', keys } }), /isn’t supported/);
    assert.equal(validEndpoint('https://web.push.apple.com/abc'), true);
    for (let i = 0; i < 7; i++) await svc.subscribe('u1', { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/' + i, keys } });
    assert.equal((await svc.subs('u1')).length, PUSH.subsMax);
});
test('breaks: one job a minute before each break ends; a new view replaces them; no subscription, no jobs', async () => {
    const { svc, storage } = await service(), { keys } = await browserKeys(), now = 1e12;
    await svc.breaks('u1', { upcoming: [{ at: now + 30 * MIN, kind: 'break_end' }] }, now);
    assert.equal([...storage.m.keys()].filter(k => k.startsWith('push:due:')).length, 0);
    await svc.subscribe('u1', { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/a', keys } });
    const view = { upcoming: [{ at: now + 30 * MIN, kind: 'break_end' }, { at: now + 40 * MIN, kind: 'block_start' }], flexible: { active: { id: 'b1', ends_at: new Date(now + 30 * MIN).toISOString() } } };
    await svc.breaks('u1', view, now);
    let due = [...storage.m].filter(([k]) => k.startsWith('push:due:'));
    assert.equal(due.length, 1);
    assert.equal(Number(due[0][0].slice(9, 22)), now + 29 * MIN);
    assert.deepEqual(due[0][1].data, { id: 'b1' });
    assert.equal(storage.alarm, now + 29 * MIN);
    await svc.breaks('u1', { upcoming: [] }, now); // the break was stopped
    assert.equal([...storage.m.keys()].filter(k => k.startsWith('push:due:')).length, 0);
});
test('pomodoro: the whole cycle in one request; an empty list cancels; bad times are refused', async () => {
    const { svc, storage } = await service(), { keys } = await browserKeys(), now = 1e12;
    await svc.subscribe('u1', { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/a', keys } });
    const r = await svc.pomodoro('u1', { jobs: [{ due_at: now + 25 * MIN, title: 'Break started', body: 'x', pause: true }, { due_at: now + 30 * MIN, title: 'Focus', body: 'y' }] }, now);
    assert.equal(r.scheduled, 2);
    await assert.rejects(svc.pomodoro('u1', { jobs: [{ due_at: now + 48 * 3600000 }] }, now), /invalid time/);
    await svc.pomodoro('u1', { jobs: [] }, now);
    assert.equal([...storage.m.keys()].filter(k => k.startsWith('push:')).filter(k => !k.startsWith('push:sub:')).length, 0);
});
test('alarm run: sends due jobs encrypted, drops expired subscriptions, returns the next due time', async () => {
    const { svc, storage } = await service(), a = await browserKeys(), b = await browserKeys(), now = 1e12;
    await svc.subscribe('u1', { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/a', keys: a.keys } });
    await svc.subscribe('u1', { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/gone', keys: b.keys } });
    await svc.pomodoro('u1', { jobs: [{ due_at: now + MIN, title: 'Break started', body: 'until 10:30.' }, { due_at: now + 30 * MIN, title: 'Focus', body: '' }] }, now);
    const sent = [], realFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => { sent.push({ url, init }); return { status: url.endsWith('gone') ? 410 : 201 }; };
    try {
        assert.deepEqual(await svc.run(now), { next: now + MIN, sent: 0 }, 'nothing due yet');
        assert.equal(sent.length, 0);
        assert.deepEqual(await svc.run(now + MIN), { next: now + 30 * MIN, sent: 1 });
    } finally { globalThis.fetch = realFetch; }
    assert.equal(sent.length, 2);
    const msg = JSON.parse(await decrypt(new Uint8Array(sent[0].init.body), a.ua, a.auth));
    assert.equal(msg.title, 'Break started');
    assert.equal(sent[0].init.headers['Content-Encoding'], 'aes128gcm');
    assert.deepEqual((await svc.subs('u1')).map(s => s.endpoint), ['https://fcm.googleapis.com/fcm/send/a']);
});
test('alarm run: a lapsed Pro gets nothing and its subscription is removed', async () => {
    const { svc, storage } = await service(), { keys } = await browserKeys(), now = 1e12;
    await svc.subscribe('u1', { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/a', keys } });
    await svc.pomodoro('u1', { jobs: [{ due_at: now + MIN, title: 'x', body: '' }] }, now);
    svc.sync.isPro = async () => false;
    let calls = 0; const realFetch = globalThis.fetch; globalThis.fetch = async () => { calls++; return { status: 201 }; };
    try { assert.deepEqual(await svc.run(now + MIN), { next: null, sent: 1 }); } finally { globalThis.fetch = realFetch; }
    assert.equal(calls, 0);
    assert.equal(await storage.get('push:sub:u1'), undefined);
});
test('worker: routes, Pro check, one shared alarm for cleanup and push, break jobs after every break change', () => {
    const w = read('worker.js');
    assert.match(w, /'\/notify\/key', '\/notify\/subscribe', '\/notify\/unsubscribe', '\/notify\/pomodoro'/);
    assert.match(w, /await this\.push\.breaks\(identity\.userId, view\)/);
    assert.match(w, /\{ next: pushNext, sent: pushed \} = await this\.push\.run\(now\)/);
    assert.match(w, /Math\.min\(cleanupAt, pushNext\)/);
    assert.match(w, /async isPro\(owner\)/);
    assert.match(read('sw.js'), /addEventListener\('push'/);
    assert.match(read('tools/vapid-keygen.mjs'), /VAPID_PRIVATE_JWK/);
});
test('client: Pro push is reconciled with the plan; the Pomodoro plan follows the timer rules', () => {
    const w = { addEventListener() {} }; const c = { window: w, document: { readyState: 'loading', addEventListener() {} }, navigator: {}, setInterval() {}, Date, JSON, Number, Math };
    vm.runInNewContext(read('uni/focus-timer.js'), c);
    const n = { TaskitatorPomodoro: w.TaskitatorPomodoro, localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, Intl, Date, JSON, Number, Math, String, Array, Promise, setTimeout, clearTimeout, URL, addEventListener() {} };
    n.window = n; vm.runInNewContext(read('notifications.js'), n);
    const s = w.TaskitatorPomodoro.fresh(); Object.assign(s.config, { work: 25, rest: 5, large: 15, sessions: 4, every: 2 });
    Object.assign(s, { running: true, target: 1e12 + 25 * MIN });
    const jobs = n.TaskitatorNotifications.plan(s, 1e12);
    assert.deepEqual([...jobs.map(j => j.title)], ['Break started', 'Focus session started', 'Large break started', 'Focus session started', 'Break started', 'Focus session started', 'Timer complete']);
    assert.equal(jobs[0].due_at, 1e12 + 25 * MIN);
    s.config.autoBreak = true;
    assert.equal(n.TaskitatorNotifications.plan(s, 1e12).at(-1).body, 'Open Taskitator to start your automatic break.');
    const src = read('notifications.js');
    assert.match(src, /if \(pushOn\(\)\) return; \/\/ the Worker sends these/);
    assert.match(src, /'\/notify\/pomodoro'/);
    assert.match(read('uni/focus-timer.js'), /TaskitatorNotifications\?\.schedule\(s\)/);
});
