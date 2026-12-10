// Phase 7.16.1: system notifications (Web Notifications API through the service worker). Free, no server.
// Notifications cannot tick live, so they show end times. Actions (Pause, Stop break) are shown only where the browser supports them.
(function (root) {
    'use strict';
    const KEY = 'taskitator_notify_v1';
    const defaults = { pomodoro: true, breaks: true };
    const T = () => root.TaskitatorTime;
    const clock = ms => { try { return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Riyadh' }).format(ms); } catch { return ''; } };
    function settings() { try { return { ...defaults, ...(JSON.parse(root.localStorage.getItem(KEY)) || {}) }; } catch { return { ...defaults }; } }
    function save(next) { try { root.localStorage.setItem(KEY, JSON.stringify({ ...settings(), ...next })); } catch { /* storage blocked */ } }
    const supported = () => typeof root.Notification === 'function';
    const permission = () => (supported() ? root.Notification.permission : 'unsupported');
    // Must be called from a click.
    async function request() { if (!supported()) return 'unsupported'; try { return await root.Notification.requestPermission(); } catch { return root.Notification.permission; } }
    async function show(kind, title, body, opts = {}) {
        if (!supported() || permission() !== 'granted' || !settings()[kind]) return false;
        const options = { body, tag: opts.tag || kind, renotify: true, icon: opts.icon, data: { kind, ...(opts.data || {}) } };
        try {
            const reg = await root.navigator?.serviceWorker?.getRegistration?.();
            if (reg?.showNotification) {
                if (opts.actions?.length && 'actions' in root.Notification.prototype) options.actions = opts.actions;
                await reg.showNotification(title, options); return true;
            }
            new root.Notification(title, options); return true;
        } catch { return false; }
    }
    // Pomodoro events: end time only, the live countdown stays in the app.
    function pomodoro(event, s) {
        const until = s?.running && s.target ? ` until ${clock(s.target)}` : '';
        // The timer's new phase decides the text: work = focus started, break/large = a break started.
        const map = {
            work: ['Focus session started', `Focus${until}.`],
            break: ['Break started', `Break${until}.`],
            large: ['Large break started', `Large break${until}.`],
            complete: ['Timer complete', 'All sessions finished.']
        };
        const [title, body] = map[event] || map.break;
        const actions = s?.running && event !== 'complete' ? [{ action: 'pause', title: 'Pause' }] : [];
        return show('pomodoro', title, body, { tag: 'pomodoro', actions });
    }
    // Breaks: one notice when a Flexible break starts, one when it ends. Stop is offered only once the server says it may end.
    let seen = null, endTimer = null;
    function onBreaks() {
        const view = root.TaskitatorEngine?.BreakEngine?.current?.();
        const a = view?.flexible?.active;
        if (endTimer) { clearTimeout(endTimer); endTimer = null; }
        if (!a) return;
        const endsAt = new Date(a.ends_at).getTime(), canEnd = new Date(a.can_end_at).getTime(), now = root.TaskitatorEngine.BreakEngine.serverNow();
        if (seen !== a.id) {
            seen = a.id;
            const stop = canEnd <= now ? [{ action: 'stop-break', title: 'Stop break' }] : [];
            show('breaks', 'Break started', `Break until ${clock(endsAt)}.`, { tag: 'break', actions: stop, data: { id: a.id } });
        }
        if (Number.isFinite(endsAt) && endsAt > now) endTimer = setTimeout(() => show('breaks', 'Break ended', 'Your break time is over.', { tag: 'break' }), endsAt - now + 500);
    }
    // Notification buttons arrive from the service worker.
    root.navigator?.serviceWorker?.addEventListener?.('message', async event => {
        const m = event.data;
        if (!m || m.type !== 'taskitator-notify-action') return;
        if (m.action === 'pause') root.dispatchEvent(new CustomEvent('taskitator-pomodoro-pause'));
        if (m.action === 'stop-break') {
            try { await root.TaskitatorEngine.BreakEngine.endFlexible(m.data?.id); }
            catch (e) { show('breaks', 'Could not stop the break', e?.message || 'The server refused.', { tag: 'break' }); }
        }
    });
    root.addEventListener?.('taskitator-breaks-changed', onBreaks);
    root.TaskitatorNotifications = { settings, save, supported, permission, request, show, pomodoro, clock, T };
})(typeof window !== 'undefined' ? window : globalThis);
