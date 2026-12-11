// Phase 7.16.1: system notifications (Web Notifications API through the service worker).
// Phase 7.16.2: Pro accounts also get background notifications (Web Push from the Worker) that arrive with the tab or app
// closed. Free accounts get them while Taskitator is open. Alerts: one minute before a break ends, and each Pomodoro
// phase change. Notifications can't tick, so they show end times. Buttons (Pause, Stop break) act through the app's rules.
(function (root) {
    'use strict';
    const KEY = 'taskitator_notify_v1', PUSH_KEY = 'taskitator_push_v1', SENT_KEY = 'taskitator_push_pomodoro_v1';
    const LEAD = 60000;
    const defaults = { pomodoro: true, breaks: true };
    const clock = ms => { try { return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Riyadh' }).format(ms); } catch { return ''; } };
    const json = (k, fallback) => { try { return JSON.parse(root.localStorage.getItem(k)) ?? fallback; } catch { return fallback; } };
    const put = (k, v) => { try { if (v === null) root.localStorage.removeItem(k); else root.localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked */ } };
    function settings() { return { ...defaults, ...(json(KEY, {}) || {}) }; }
    function save(next) { put(KEY, { ...settings(), ...next }); }
    const supported = () => typeof root.Notification === 'function';
    const permission = () => (supported() ? root.Notification.permission : 'unsupported');
    const user = () => root.Clerk?.user?.id || '';
    const isPro = () => root.TaskitatorTier?.get?.().tier === 'pro';
    // Background push is on for this user on this device.
    const pushOn = () => { const p = json(PUSH_KEY, null); return Boolean(p && p.user && p.user === user()); };
    // Must be called from a click.
    async function request() { if (!supported()) return 'unsupported'; try { return await root.Notification.requestPermission(); } catch { return root.Notification.permission; } }
    async function show(kind, title, body, opts = {}) {
        if (!supported() || permission() !== 'granted' || !settings()[kind]) return false;
        const options = { body, tag: opts.tag || kind, renotify: true, data: { kind, ...(opts.data || {}) } };
        try {
            const reg = await root.navigator?.serviceWorker?.getRegistration?.();
            if (reg?.showNotification) {
                if (opts.actions?.length && 'actions' in root.Notification.prototype) options.actions = opts.actions;
                await reg.showNotification(title, options); return true;
            }
            new root.Notification(title, options); return true;
        } catch { return false; }
    }

    // ---- Pomodoro ------------------------------------------------------------------------------------------------
    function text(phase, s) {
        const until = s?.running && s.target ? ` until ${clock(s.target)}` : '';
        if (phase === 'complete') return { title: 'Timer complete', body: 'All sessions finished.' };
        if (phase === 'work') return { title: 'Focus session started', body: `Session ${s?.session || 1}: focus${until}.` };
        if (phase === 'large') return { title: 'Large break started', body: `Large break${until}.` };
        return { title: 'Break started', body: `Break${until}.` };
    }
    // In-tab alert for a phase change (also when the change is noticed late). Pushed by the server instead when on.
    function pomodoro(phase, s) {
        if (pushOn()) return Promise.resolve(false);
        const t = text(phase, s);
        const actions = s?.running && phase !== 'complete' ? [{ action: 'pause', title: 'Pause' }] : [];
        return show('pomodoro', t.title, t.body, { tag: 'pomodoro', actions });
    }
    // Every remaining phase change of a running timer, worked out with the timer's own rules.
    function plan(s, now = Date.now()) {
        const P = root.TaskitatorPomodoro;
        if (!P || !s || !s.running || s.done || s.pendingAuto || !Number.isFinite(s.target)) return [];
        const c = JSON.parse(JSON.stringify(s)), out = [];
        for (let i = 0; i < 40 && c.running; i++) {
            const at = c.target, a = P.advance(c, at);
            if (!a.event) break;
            if (a.event === 'complete') { out.push({ due_at: at, ...text('complete', c) }); break; }
            if (c.phase === 'large' && c.config.autoBreak) { out.push({ due_at: at, title: 'Large break', body: 'Open Taskitator to start your automatic break.' }); break; }
            out.push({ due_at: at, ...text(c.phase, c), pause: true });
        }
        return out.filter(j => j.due_at > now);
    }
    // Sends the plan only when it differs from what the server has (a passed phase alone needs no request).
    let planTimer = null;
    function schedule(s) {
        if (!pushOn() || !settings().pomodoro) return;
        clearTimeout(planTimer);
        planTimer = setTimeout(async () => {
            const now = Date.now(), jobs = plan(s, now), sent = json(SENT_KEY, null);
            const same = sent && sent.user === user() && JSON.stringify(sent.jobs.filter(j => j.due_at > now)) === JSON.stringify(jobs);
            if (same) return;
            try {
                await root.TaskitatorAuth.api('/notify/pomodoro', { method: 'POST', body: JSON.stringify({ jobs }) });
                put(SENT_KEY, { user: user(), jobs });
            } catch { /* the in-tab alerts still work */ }
        }, 800);
    }

    // ---- Breaks: one alert a minute before each break ends ----------------------------------------------------------
    let breakTimers = [];
    function onBreaks() {
        breakTimers.forEach(clearTimeout); breakTimers = [];
        if (pushOn()) return; // the Worker sends these
        const engine = root.TaskitatorEngine?.BreakEngine, view = engine?.current?.();
        if (!view) return;
        const now = engine.serverNow(), active = view.flexible?.active;
        const ends = Array.isArray(view.upcoming) ? view.upcoming.filter(e => e.kind === 'break_end').map(e => e.at)
            : active ? [new Date(active.ends_at).getTime()] : [];
        for (const end of ends) {
            const wait = end - LEAD - now;
            if (!(wait > 0) || wait > 24 * 3600000) continue;
            const flex = active && new Date(active.ends_at).getTime() === end;
            breakTimers.push(setTimeout(() => show('breaks', 'Your break ends in 1 minute', `Break ends at ${clock(end)}.`,
                { tag: 'break', actions: flex ? [{ action: 'stop-break', title: 'Stop break' }] : [], data: flex ? { id: active.id } : {} }), wait));
        }
    }

    // ---- Background push (Pro) -------------------------------------------------------------------------------------
    const key = b64 => Uint8Array.from(atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4)), c => c.charCodeAt(0));
    async function enablePush() {
        if (!isPro() || permission() !== 'granted' || !root.TaskitatorAuth?.api) return false;
        const reg = await root.navigator?.serviceWorker?.ready;
        if (!reg?.pushManager) return false;
        const info = await root.TaskitatorAuth.api('/notify/key');
        if (!info?.enabled || !info.public_key) return false;
        const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key(info.public_key) });
        await root.TaskitatorAuth.api('/notify/subscribe', { method: 'POST', body: JSON.stringify({ subscription: sub.toJSON() }) });
        put(PUSH_KEY, { user: user(), endpoint: sub.endpoint });
        put(SENT_KEY, null);
        onBreaks();
        return true;
    }
    async function disablePush() {
        const p = json(PUSH_KEY, null);
        put(PUSH_KEY, null); put(SENT_KEY, null);
        try {
            const reg = await root.navigator?.serviceWorker?.ready, sub = await reg?.pushManager?.getSubscription();
            if (sub) await sub.unsubscribe();
            if (p?.endpoint) await root.TaskitatorAuth?.api?.('/notify/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: p.endpoint }) });
        } catch { /* nothing more to do */ }
        onBreaks();
    }
    // Turns everything on or off from the timer's checkbox (a click, so the permission prompt is allowed).
    async function setEnabled(on) {
        if (on) {
            const p = await request();
            if (p !== 'granted') return { ok: false, message: 'Notifications are blocked in your browser settings.' };
            save({ pomodoro: true, breaks: true });
            let background = false;
            try { background = await enablePush(); } catch { background = false; }
            return { ok: true, background };
        }
        save({ pomodoro: false, breaks: false });
        await disablePush();
        return { ok: true, background: false };
    }
    // Keeps the subscription in step with the plan. `serverPro` is the server's own answer (true/false) or null when
    // only the cached tier is known: a lapse is acted on only from the server's answer, never from a stale cache.
    function reconcile(serverPro = null) {
        const p = json(PUSH_KEY, null), wanted = settings().pomodoro && permission() === 'granted';
        if (p && (p.user !== user() || !wanted || serverPro === false)) { void disablePush(); return; }
        if (!p && wanted && (serverPro ?? isPro())) enablePush().catch(() => {});
    }

    // ---- Buttons on notifications ----------------------------------------------------------------------------------
    async function act(action, data) {
        if (action === 'pause') root.dispatchEvent(new CustomEvent('taskitator-pomodoro-pause'));
        if (action === 'stop-break') {
            try { await root.TaskitatorEngine.BreakEngine.endFlexible(data?.id); }
            catch (e) { show('breaks', 'Could not stop the break', e?.message || 'The server refused.', { tag: 'break' }); }
        }
    }
    root.navigator?.serviceWorker?.addEventListener?.('message', event => {
        const m = event.data;
        if (m?.type === 'taskitator-notify-action') void act(m.action, m.data);
    });
    // A button pressed while no page was open: the service worker opened the app with the action in the URL.
    function pendingFromUrl() {
        try {
            const u = new URL(root.location.href), action = u.searchParams.get('notify_action');
            if (!action) return;
            const id = u.searchParams.get('notify_id');
            u.searchParams.delete('notify_action'); u.searchParams.delete('notify_id');
            root.history?.replaceState?.(null, '', u.pathname + u.search + u.hash);
            setTimeout(() => void act(action, id ? { id } : {}), 1500); // let the timer and break engine mount
        } catch { /* ignore */ }
    }
    root.addEventListener?.('taskitator-breaks-changed', onBreaks);
    root.addEventListener?.('taskitator-auth-ready', () => { reconcile(null); pendingFromUrl(); });
    root.addEventListener?.('taskitator-pro-status', e => { const d = e?.detail; if (!d || d.offline) return; setTimeout(() => reconcile(d?.isPro === true && d.status === 'active'), 0); });
    root.TaskitatorNotifications = { settings, save, supported, permission, request, show, pomodoro, plan, schedule, setEnabled, pushOn, enablePush, disablePush, clock };
})(typeof window !== 'undefined' ? window : globalThis);
