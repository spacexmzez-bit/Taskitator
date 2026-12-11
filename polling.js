// Phase 7.16.2: how often each part of the app asks the server, and the idle state.
// - TaskitatorPolling: pure delay rules (also used by the tests).
// - TaskitatorIdle: after 10 minutes without input, unsent edits are sent once, every poller pauses, and the
//   sync dot turns purple. The next input wakes everything and syncs. Local timers (breaks, Pomodoro) keep running.
(function (root) {
    'use strict';
    const MIN = 60000;
    const Polling = {
        // Universe and collab: free 5 minutes, Pro 30 s (Universe) or 90 s (collab). Both also have a manual refresh.
        tierDelay(kind, tier) {
            const pro = tier === 'pro';
            if (kind === 'universe') return pro ? 30000 : 5 * MIN;
            if (kind === 'collab') return pro ? 90000 : 5 * MIN;
            throw new Error('Unknown poller: ' + kind);
        },
        // Break status: every 5 minutes; from 10 minutes before the next known change, every minute; one refresh just
        // after the change itself. An older Worker without `upcoming` keeps the old one-minute rate.
        breakDelay(view, now) {
            if (!view || !Array.isArray(view.upcoming)) return MIN;
            const next = view.upcoming.map(e => Number(e?.at)).filter(at => Number.isFinite(at) && at > now).sort((a, b) => a - b)[0];
            if (next === undefined) return 5 * MIN;
            const left = next - now;
            if (left > 10 * MIN) return Math.min(5 * MIN, left - 10 * MIN);
            return Math.max(1000, Math.min(MIN, left + 1500));
        },
        // A challenge ends at the end of its last Riyadh day.
        challengeEnd(c) {
            if (!c || c.status !== 'active' || !/^\d{4}-\d{2}-\d{2}$/.test(String(c.end || ''))) return null;
            const [y, m, d] = c.end.split('-').map(Number);
            return Date.UTC(y, m - 1, d + 1) - 3 * 3600000;
        },
        // Race bar: 90 s for everyone; 15 s while a running challenge is less than 5 minutes from its finish.
        raceDelay(challenges, now) {
            const close = (challenges || []).some(c => { const end = Polling.challengeEnd(c); return end !== null && end > now && end - now < 5 * MIN; });
            return close ? 15000 : 90000;
        },
        tier() { try { return root.TaskitatorTier?.get?.().tier === 'pro' ? 'pro' : 'free'; } catch { return 'free'; } }
    };

    const IDLE_MS = 10 * MIN;
    const Idle = {
        IDLE_MS,
        idle: false,
        last: Date.now(),
        paused() { return Idle.idle; },
        input() {
            Idle.last = Date.now();
            if (Idle.idle) Idle.wake();
        },
        async enter() {
            if (Idle.idle) return;
            Idle.idle = true;
            const S = root.SyncEngine;
            // Send unsent edits once, so other devices see them while this one is idle.
            try { if (S?.isConfigured?.() && S.isDirty?.() && !root.TaskitatorOffline?.active) await S.syncNow({ origin: 'auto' }); } catch { /* the dot shows the result */ }
            if (!Idle.idle) return;
            root.dispatchEvent?.(new CustomEvent('taskitator-idle'));
            root.TaskitatorSyncDot?.(S?.isDirty?.() ? 'pending' : 'synced');
        },
        wake() {
            if (!Idle.idle) return;
            Idle.idle = false;
            const S = root.SyncEngine;
            root.TaskitatorSyncDot?.(S?.isDirty?.() ? 'pending' : 'synced');
            root.dispatchEvent?.(new CustomEvent('taskitator-wake'));
            try { if (S?.isConfigured?.() && !root.TaskitatorOffline?.active) S.syncNow({ origin: 'auto' }).catch(() => {}); } catch { /* ignore */ }
        },
        check(now = Date.now()) { if (!Idle.idle && now - Idle.last >= IDLE_MS) void Idle.enter(); }
    };

    if (root.document?.addEventListener) {
        const opts = { capture: true, passive: true };
        for (const ev of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll']) root.document.addEventListener(ev, Idle.input, opts);
        setInterval(() => Idle.check(), 30000);
    }

    root.TaskitatorPolling = Polling;
    root.TaskitatorIdle = Idle;
})(typeof window !== 'undefined' ? window : globalThis);
