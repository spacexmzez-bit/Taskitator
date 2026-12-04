// ============================================================================
// Taskitator Consolidated Core Engine (core.js)
// Combines: auth-config, auth-client, sync-engine, deletion-client,
// deletion-status, login-page, and auth-bootstrap.
// ============================================================================

// <<< MODULE_START: auth-config.js >>>
// PUBLIC configuration only. Never put a Clerk secret key in this file.
window.TASKITATOR_AUTH_CONFIG = Object.freeze({
    publishableKey: 'pk_live_Y2xlcmsubWF6ZW5kZXYuY29tJA',
    workerUrl: 'https://taskitator-sync.spacexmzez.workers.dev',
    // Public ES256 (P-256) JWK that verifies the Worker-signed offline Pro entitlement.
    // Generate the pair with tools/offline-pro-keygen.mjs. While this is null, offline Pro stays off.
    offlineProPublicKey: null
});

// <<< MODULE_END: auth-config.js >>>
// <<< MODULE_START: offline.js >>>
// Offline access. A previously signed-in device keeps using its cached workspace;
// this module tracks whether the Taskitator backend is reachable, enforces a fresh
// sign-in after seven days without a server-confirmed response, gates features that
// need a connection, and verifies the Worker-signed offline Pro entitlement.
// Nothing here grants server-side access: the Worker still checks every request.
(function () {
    'use strict';
    const KEY = {
        identity: 'taskitator_offline_identity_v1',
        online: 'taskitator_last_online_at',
        clock: 'taskitator_clock_high_water',
        pro: 'taskitator_offline_pro_token_v1'
    };
    const NOTICE = 'taskitator_reauth_notice', REAUTH_SESSION = 'taskitator_reauth_session';
    const REAUTH_MS = 7 * 86400000, PROBE_TIMEOUT_MS = 6000, MIN_DELAY_MS = 10000, MAX_DELAY_MS = 60000;
    // Connection-dependent controls. Clicks on these are stopped while offline.
    const GATED = ['#openCopilotNavBtn', '#openCopilotFabBtn', '#startCopilotBtn', '#copilotForm',
        '[data-switch-view="universe"]', 'a[href*="view=universe"]', '#vaultSaveBtn', '#vaultUseProviderBtn',
        '#vaultTestBtn', '#vaultShowBtn', '#vaultCopyBtn', '#vaultRefreshBtn', '#vaultDeleteBtn',
        '#pro-activate-btn', '#generatePhoneTokenBtn', '#revokePhoneTokenBtn',
        '[data-requires-online]'].join(',');
    let active = false, bootOffline = false, timer = null, delay = MIN_DELAY_MS, probing = null, recovering = false;

    class OfflineError extends Error {
        constructor(message) {
            super(message || 'You are offline. This needs an internet connection.');
            this.name = 'OfflineError'; this.offline = true;
        }
    }
    const workerUrl = () => String(window.TASKITATOR_AUTH_CONFIG?.workerUrl || '').replace(/\/+$/, '');
    const readJson = key => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
    const writeJson = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} };
    const number = key => { const n = Number(localStorage.getItem(key)); return Number.isFinite(n) && n > 0 ? n : 0; };

    // A failed request never proves the whole device is offline: the Worker, Clerk or
    // another service can fail alone. Only HTTP-less failures count as network-class.
    function isNetworkError(error) {
        if (!error || error.status) return false;
        if (error.offline || error.network || error.code === 'network_error') return true;
        if (error.name === 'AbortError' || error.name === 'TimeoutError') return true;
        return error.name === 'TypeError' && /fetch|network|load failed/i.test(String(error.message || ''));
    }
    // Reachability of the Taskitator Worker. Any HTTP answer, even 401, proves it is up.
    function probe() {
        if (probing) return probing;
        probing = (async () => {
            try {
                await fetch(workerUrl() + '/status', { cache: 'no-store', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
                return true;
            } catch { return false; }
        })().finally(() => { probing = null; });
        return probing;
    }
    async function confirmFailure() {
        if (active) return true;
        if (await probe()) return false;
        setActive(true);
        return true;
    }
    async function translate(error) {
        if (!error || error.status || error.offline) return error;
        const network = isNetworkError(error) || /session ended/i.test(String(error.message || ''));
        if (network && await confirmFailure()) return new OfflineError();
        return error;
    }
    function assertOnline() { if (active) throw new OfflineError(); }

    function identity() {
        const record = readJson(KEY.identity);
        return record && record.account && typeof record.account.user === 'string' ? record : null;
    }
    function noteConfirmed(serverNow) {
        try {
            localStorage.setItem(KEY.online, String(Date.now()));
            if (Number.isFinite(serverNow) && serverNow > 0) localStorage.setItem(KEY.clock, String(serverNow));
            sessionStorage.removeItem(REAUTH_SESSION); sessionStorage.removeItem(NOTICE);
        } catch {}
    }
    function recordConfirmed(account, clerkUser) {
        if (account && typeof account.user === 'string') {
            writeJson(KEY.identity, { account, clerk_user: clerkUser || window.Clerk?.user?.id || null, confirmed_at: Date.now() });
        }
        noteConfirmed();
    }
    function forget() {
        try { [KEY.identity, KEY.online, KEY.pro].forEach(key => localStorage.removeItem(key)); } catch {}
    }
    function touchClock() {
        try { const now = Date.now(); if (now > number(KEY.clock)) localStorage.setItem(KEY.clock, String(now)); } catch {}
    }
    // The latest time this device has seen. A rolled-back clock cannot move it backwards.
    const trustedNow = () => Math.max(Date.now(), number(KEY.clock));

    function freshSession(lastOnline) {
        const session = window.Clerk?.session;
        if (!session) return false;
        let previous = null;
        try { previous = sessionStorage.getItem(REAUTH_SESSION); } catch {}
        if (previous) return session.id !== previous;
        const created = session.createdAt instanceof Date ? session.createdAt.getTime() : Date.parse(session.createdAt || '');
        return Number.isFinite(created) && created > lastOnline;
    }
    // More than seven days (in either direction) since the last server-confirmed
    // response requires a sign-in that happened after that gap.
    function reauthRequired() {
        const last = number(KEY.online);
        if (!last || Math.abs(trustedNow() - last) <= REAUTH_MS) return false;
        return !freshSession(last);
    }
    function markReauthStarted() {
        try {
            sessionStorage.setItem(NOTICE, '1');
            if (window.Clerk?.session?.id) sessionStorage.setItem(REAUTH_SESSION, window.Clerk.session.id);
        } catch {}
    }
    // Open the cached account only for a network-class failure, never after an HTTP
    // answer (401, deletion), a deliberate logout, or when the data belongs to someone else.
    // Phase 6.8: can this device open the cached account at all? (no network check: the boot "Skip" button and the
    // 45 s cutoff use it, because a slow but reachable server would otherwise refuse the user who asked to stop waiting).
    function canOfferOffline() {
        try { if (sessionStorage.getItem('taskitator_logout_pending') === '1') return false; } catch {}
        const known = identity();
        return Boolean(known && localStorage.getItem('taskitator_local_owner') === known.account.user);
    }
    async function canOpenOffline(error) {
        if (error?.status) return false;
        if (!canOfferOffline()) return false;
        return isNetworkError(error) || !(await probe());
    }
    function enterBootOffline() {
        const known = identity();
        bootOffline = true;
        if (window.TaskitatorAuth) { window.TaskitatorAuth.account = known.account; window.TaskitatorAuth.deletion = null; }
        setActive(true);
    }
    function leaveBootOffline() { bootOffline = false; setActive(false); }
    const cachedUserId = () => (bootOffline ? identity()?.clerk_user || null : null);

    // ----- Worker-signed offline Pro entitlement (ES256 compact JWS, type TKOP) -----
    const bytes = text => {
        const padded = text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '=');
        return Uint8Array.from(atob(padded), c => c.charCodeAt(0));
    };
    async function verifyToken(token, jwk) {
        try {
            const [head, body, signature] = String(token).split('.');
            if (!head || !body || !signature) return null;
            const header = JSON.parse(new TextDecoder().decode(bytes(head)));
            if (header.alg !== 'ES256' || header.typ !== 'TKOP') return null;
            const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
            const valid = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, bytes(signature),
                new TextEncoder().encode(head + '.' + body));
            if (!valid) return null;
            const claims = JSON.parse(new TextDecoder().decode(bytes(body)));
            return claims && claims.v === 1 && typeof claims.sub === 'string' && Number.isFinite(claims.valid_until) ? claims : null;
        } catch { return null; }
    }
    function saveProToken(token, serverNow) {
        try {
            if (typeof token === 'string' && token) localStorage.setItem(KEY.pro, token); else localStorage.removeItem(KEY.pro);
            if (Number.isFinite(serverNow) && serverNow > 0) localStorage.setItem(KEY.clock, String(serverNow));
        } catch {}
    }
    // Same shape the Worker returns, so existing Pro checks work unchanged. Fails closed.
    async function proStatus() {
        // Same theme block as the Worker, computed locally from the shared registry.
        const themes = plan => window.TaskitatorThemes?.statusFor(plan);
        const none = status => ({ isPro: false, tier: 'free', plan: 'free', status, offline: true, expires_at: null, credits: null, themes: themes('free') });
        const jwk = window.TASKITATOR_AUTH_CONFIG?.offlineProPublicKey;
        const token = localStorage.getItem(KEY.pro);
        if (!jwk || !token) return none('free');
        const claims = await verifyToken(token, jwk);
        const known = identity();
        if (!claims || !known || !known.clerk_user || claims.sub !== known.clerk_user) return none('invalid');
        if (trustedNow() >= claims.valid_until) return none('expired');
        return { isPro: true, tier: 'pro', plan: 'pro', status: 'active', offline: true,
            expires_at: Number.isFinite(claims.exp) ? claims.exp : null, valid_until: claims.valid_until, credits: null, themes: themes('pro') };
    }

    // ----- Connectivity state, banner and interface gating -----
    let bannerDismissed = false, bannerTimer = 0, bootNoticeShown = false, reloadOnRecover = false;
    const BANNER_SHOW_MS = 6000;
    function renderBanner() {
        let bar = document.getElementById('offlineBanner');
        if (!active || bannerDismissed) { bar?.remove(); return; }
        if (!bar) {
            bar = document.createElement('div'); bar.id = 'offlineBanner'; bar.setAttribute('role', 'status');
            const text = document.createElement('span'); text.textContent = 'Offline. Changes sync when you reconnect.';
            const close = document.createElement('button');
            close.type = 'button'; close.textContent = '×'; close.setAttribute('aria-label', 'Dismiss offline notice');
            close.addEventListener('click', () => { bannerDismissed = true; clearTimeout(bannerTimer); bar.remove(); });
            bar.append(text, close);
            document.body?.append(bar);
            // A notice, not a permanent bar: the grey sync dot stays as the lasting indicator.
            clearTimeout(bannerTimer);
            bannerTimer = setTimeout(() => { bannerDismissed = true; bar.remove(); }, BANNER_SHOW_MS);
        }
    }
    // Phase 6.8: a lasting notice after the boot screen was skipped or gave up (45 s). Reconnect reloads the page, which
    // retries the update and sign-in cleanly. It replaces the 6-second offline banner and goes away once back online.
    const BOOT_TEXT = {
        timeout: "Taskitator couldn't connect, so it opened the copy saved on this device. Changes sync when you reconnect.",
        skipped: 'Opened offline from the copy saved on this device. Changes sync when you reconnect.',
        back: "You're back online. Reconnect to finish updating Taskitator."
    };
    function bootNotice(reason, opts = {}) {
        if (opts.updatePending) reloadOnRecover = true;
        bootNoticeShown = true;
        bannerDismissed = true;
        document.getElementById('offlineBanner')?.remove();
        if (!document.body) return;
        let bar = document.getElementById('bootOfflineNotice');
        if (!bar) {
            bar = document.createElement('div');
            bar.id = 'bootOfflineNotice';
            bar.setAttribute('role', 'status');
            const text = document.createElement('span');
            text.className = 'boot-offline-text';
            const again = document.createElement('button');
            again.type = 'button'; again.className = 'boot-offline-reconnect'; again.textContent = 'Reconnect';
            again.addEventListener('click', () => location.reload());
            const close = document.createElement('button');
            close.type = 'button'; close.className = 'boot-offline-close'; close.textContent = '×';
            close.setAttribute('aria-label', 'Dismiss notice');
            close.addEventListener('click', () => bar.remove());
            bar.append(text, again, close);
            document.body.append(bar);
        }
        bar.querySelector('.boot-offline-text').textContent = BOOT_TEXT[reason] || BOOT_TEXT.skipped;
        bar.dataset.reason = reason;
    }
    function applyUI() {
        document.querySelectorAll?.(GATED).forEach(node => {
            node.toggleAttribute('data-requires-online', active);
            if (active) node.setAttribute('aria-disabled', 'true'); else node.removeAttribute('aria-disabled');
        });
    }
    function setActive(next) {
        if (next === active) return;
        active = next;
        if (active) bannerDismissed = bootNoticeShown;
        if (!active) { bootNoticeShown = false; document.getElementById('bootOfflineNotice')?.remove(); }
        document.documentElement.classList.toggle('is-offline', active);
        renderBanner(); applyUI();
        window.dispatchEvent(new CustomEvent('taskitator-connectivity', { detail: { offline: active } }));
        if (active) schedule(); else { clearTimeout(timer); delay = MIN_DELAY_MS; }
    }
    function schedule() {
        clearTimeout(timer);
        timer = setTimeout(async () => {
            if (!active) return;
            if (await probe()) await recover();
            if (active) { delay = Math.min(delay * 2, MAX_DELAY_MS); schedule(); }
        }, delay);
    }
    async function recover() {
        if (recovering) return;
        // Opened offline while an update was waiting: the files on screen may be older than the server, so never
        // reconnect in place. Say it is back and let Reconnect reload.
        if (reloadOnRecover) { bootNotice('back'); return; }
        recovering = true;
        try { await window.TaskitatorAuth?.reconnect(); }
        catch (error) { if (!isNetworkError(error)) console.warn('[Offline] Reconnect failed:', error?.message || error); }
        finally { recovering = false; }
    }
    function notifyBlocked(event) {
        if (!active) return;
        const target = event.target?.closest?.(GATED);
        if (!target) return;
        event.preventDefault(); event.stopImmediatePropagation();
        window.TaskitatorNotify?.('This needs an internet connection and is turned off while you are offline.');
    }
    document.addEventListener('click', notifyBlocked, true);
    document.addEventListener('submit', notifyBlocked, true);
    window.addEventListener('offline', () => { void confirmFailure(); });
    window.addEventListener('online', () => { if (active) { delay = 1000; schedule(); } });
    document.addEventListener('visibilitychange', () => {
        touchClock();
        if (!document.hidden && active) { delay = 1000; schedule(); }
    });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', applyUI);
    setInterval(touchClock, 60000);
    touchClock();

    window.TaskitatorOffline = Object.freeze({
        OfflineError, isNetworkError, probe, confirmFailure, translate, assertOnline,
        get active() { return active; }, get bootOffline() { return bootOffline; },
        identity, recordConfirmed, noteConfirmed, forget, reauthRequired, markReauthStarted,
        canOpenOffline, canOfferOffline, bootNotice, enterBootOffline, leaveBootOffline, cachedUserId, setActive, applyUI,
        proStatus, saveProToken, trustedNow, lastOnline: () => number(KEY.online)
    });
})();

// <<< MODULE_END: offline.js >>>

// Phase 6.8: "taking longer than usual" for AI work (audits, Copilot, Universe review). One notice for the whole app:
// shown while at least one tracked request has waited 10 s, removed when the last one answers.
(function () {
    'use strict';
    if (typeof window === 'undefined' || window.TaskitatorSlow) return;
    const AFTER_MS = 10000;
    let waiting = 0;
    function render() {
        let pill = document.getElementById('aiSlowNotice');
        if (waiting > 0 && document.body) {
            if (!pill) {
                pill = document.createElement('div');
                pill.id = 'aiSlowNotice';
                pill.setAttribute('role', 'status');
                pill.textContent = 'AI is taking longer than usual…';
                document.body.append(pill);
            }
        } else pill?.remove();
    }
    function track(promise) {
        if (!promise || typeof promise.then !== 'function') return promise;
        let late = false;
        const timer = setTimeout(() => { late = true; waiting++; render(); }, AFTER_MS);
        const done = () => { clearTimeout(timer); if (late) { waiting = Math.max(0, waiting - 1); render(); } };
        promise.then(done, done);
        return promise;
    }
    // Requests that run a model. Quotes, key management and settings reads are quick and stay untracked.
    const isAiPath = path => /^\/(?:pro\/)?ai\/(?:generate|review|batch-review|personal-review|batch-confirm)(?:[/?]|$)/.test(String(path || ''))
        || /^\/universe\/.+\/submit(?:[/?]|$)/.test(String(path || ''));
    window.TaskitatorSlow = Object.freeze({ track, isAiPath, AFTER_MS, get waiting() { return waiting; } });
})();
// <<< MODULE_START: auth-client.js >>>
(function () {
    'use strict';
    const config = window.TASKITATOR_AUTH_CONFIG || {};
    const credentialFields = ['worker_passkey', 'session_token', 'phone_token', 'macro_token', 'auth_user_id'];
    const storageWarnings = [];
    const recoveryPrefix = 'taskitator_account_recovery_v1:';
    function readSnapshot(raw) {
        const snapshot = JSON.parse(raw);
        if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) throw new Error('Invalid saved copy');
        return cleanSnapshot(snapshot, true);
    }
    function recoveryCopies(username) {
        const raw = localStorage.getItem(recoveryPrefix + encodeURIComponent(username));
        if (!raw) return [];
        const copies = JSON.parse(raw);
        if (!Array.isArray(copies)) throw new Error('Invalid recovery copies');
        return copies.map(copy => cleanSnapshot(copy, true));
    }
    function preserveCopy(username, snapshot) {
        const key = recoveryPrefix + encodeURIComponent(username);
        const copies = recoveryCopies(username);
        const clean = cleanSnapshot(snapshot, true);
        if (!copies.some(copy => JSON.stringify(copy) === JSON.stringify(clean))) copies.push(clean);
        localStorage.setItem(key, JSON.stringify(copies));
    }
    function snapshotTime(snapshot) {
        const time = Date.parse(snapshot.taskitator_tasks_last_modified || '');
        return Number.isFinite(time) ? time : 0;
    }
    function cleanSettings(settings, exportSecrets = false, preserveLegacyAI = false) {
        const result = { ...(settings || {}) };
        credentialFields.forEach(key => delete result[key]);
        if (!preserveLegacyAI) {
            delete result.gemini_api_key;
            delete result.claude_api_key;
        }
        if (exportSecrets) {
            delete result.worker_username;
        }
        return result;
    }
    function cleanSnapshot(snapshot, preserveLegacyAI = false) {
        const result = { ...snapshot };
        if (result.taskitator_settings) {
            result.taskitator_settings = JSON.stringify(cleanSettings(JSON.parse(result.taskitator_settings),false,preserveLegacyAI));
        }
        delete result.taskitator_pending_rotation;
        return result;
    }
    function cleanLegacyStorage() {
        storageWarnings.length = 0;
        const settings = JSON.parse(localStorage.getItem('taskitator_settings') || '{}');
        if (settings.worker_passkey && settings.worker_username) {
            localStorage.setItem('taskitator_legacy_local_owner', settings.worker_username);
        }
        // Preserve drafts, but remove the reusable credential from keys and values.
        for (const key of Object.keys(localStorage)) {
            if (!key.startsWith('taskitator_account_cache:')) continue;
            const tail = key.slice('taskitator_account_cache:'.length);
            const username = tail.slice(0, tail.lastIndexOf(':'));
            try {
                const snapshot = readSnapshot(localStorage.getItem(key) || '{}');
                const safeKey = 'taskitator_account_cache_v2:' + encodeURIComponent(username);
                const existing = localStorage.getItem(safeKey);
                if (!existing) {
                    localStorage.setItem(safeKey, JSON.stringify(snapshot));
                } else {
                    const previous = readSnapshot(existing);
                    if (JSON.stringify(previous) !== JSON.stringify(snapshot)) {
                        // Save BOTH copies before any overwrite/removal. Never merge
                        // task arrays blindly: deletions and revisions can differ.
                        preserveCopy(username, previous);
                        preserveCopy(username, snapshot);
                        if (snapshotTime(snapshot) > snapshotTime(previous)) {
                            localStorage.setItem(safeKey, JSON.stringify(snapshot));
                        } else {
                            localStorage.setItem(safeKey, JSON.stringify(previous));
                        }
                    }
                }
                localStorage.removeItem(key);
            } catch (err) {
                // An unreadable or unwritable archive is never restored or deleted.
                // It must not prevent unrelated accounts from signing in.
                storageWarnings.push('Some old saved copies could not be prepared. They remain on this device; see SECURITY-SETUP.txt before clearing browser data.');
            }
        }
        const backup = localStorage.getItem('taskitator_unclaimed_backup');
        if (backup) {
            try { localStorage.setItem('taskitator_unclaimed_backup', JSON.stringify(readSnapshot(backup))); }
            catch (err) { storageWarnings.push('An old unclaimed backup is unreadable. It has been retained, not restored.'); }
        }
        // Vault migration runs after account ownership is known. Until encryption
        // succeeds, retain old AI values rather than silently discard a user's key.
        localStorage.setItem('taskitator_settings', JSON.stringify(cleanSettings(settings,false,true)));
        localStorage.removeItem('taskitator_pending_rotation');
    }
    async function loadScript(src, attributes = {}) {
        await new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = src; script.async = true; script.crossOrigin = 'anonymous';
            Object.entries(attributes).forEach(([key, value]) => script.setAttribute(key, value));
            script.onload = resolve;
            script.onerror = () => {
                const error = new Error('Could not load secure sign-in. Check your connection and authentication settings.');
                error.network = true;
                reject(error);
            };
            document.head.append(script);
        });
    }
    const auth = {
        account: null,
        cleanSettings,
        cleanLegacyStorage,
        storageWarnings,
        recoveryCopies,
        get userId() { return window.Clerk?.user?.id || window.TaskitatorOffline?.cachedUserId() || null; },
        // Offline, the cached account stands in for the live Clerk session. Every network
        // call is refused by api(), so this only unlocks local features.
        get signedIn() { return Boolean((window.Clerk?.session || window.TaskitatorOffline?.bootOffline) && this.account); },
        async token(fresh = false) {
            if (!window.Clerk?.session) throw new Error('Your session ended. Sign in again.');
            const token = await window.Clerk.session.getToken({skipCache:fresh});
            if (!token) throw new Error('Your session ended. Sign in again.');
            return token;
        },
        async api(path, options = {}) {
            const { freshToken = false, timeoutMs = 30000, reconnect = false, ...requestOptions } = options;
            const offline = window.TaskitatorOffline;
            if (!reconnect) offline?.assertOnline();
            const headers = new Headers(options.headers);
            let res, data;
            try {
                headers.set('Authorization', 'Bearer ' + await this.token(freshToken));
                if (options.body) headers.set('Content-Type', 'application/json');
                const call = fetch(config.workerUrl.replace(/\/$/, '') + path,
                    { ...requestOptions, headers, cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
                res = await (window.TaskitatorSlow?.isAiPath(path) ? window.TaskitatorSlow.track(call) : call);
                data = await res.json();
            } catch (error) { throw (await offline?.translate(error)) ?? error; }
            if (res.ok) offline?.noteConfirmed();
            if (!res.ok) {
                const message=res.status===404 && path.startsWith('/ai/') && /Endpoint not found/i.test(data.error||'')?
                    'The website is newer than its Worker. In GitHub Actions, run Deploy Taskitator security Worker on the branch you uploaded, wait for success, then reload. Your local data has been retained.':data.error || 'Account request failed.';
                const error = new Error(message); error.status = res.status; throw error;
            }
            return data;
        },
        async connect(body) {
            const data = await this.api('/auth/account', { method: 'POST', body: JSON.stringify(body) });
            this.account = data.account;
            await window.TaskitatorVault?.initialize();
            return data.account;
        },
        async signOut() {
            // Keep an intent marker across the redirect. If Clerk's session-change
            // listener navigates before the caller does, the login bootstrap can
            // finish logout instead of auto-entering the still-cached account.
            const marker = 'taskitator_logout_pending';
            sessionStorage.setItem(marker, '1');
            sessionStorage.removeItem('taskitator_login_return');
            try {
                await window.Clerk.signOut();
            } catch (error) {
                // Some SDK failures can arrive after the provider has already
                // cleared the session. Treat that as a completed logout.
                if (window.Clerk?.session) {
                    sessionStorage.removeItem(marker);
                    throw error;
                }
            }
            if (window.Clerk?.session) {
                sessionStorage.removeItem(marker);
                throw new Error('Taskitator could not confirm that your sign-in session ended. Please try Log Out again.');
            }
            this.account = null;
            // A deliberate logout must never reopen offline from the cached account.
            window.TaskitatorOffline?.forget();
        },
        async manageAccount() { window.Clerk.openUserProfile(); },
        // Phase 6.8: one load at a time. A boot that gave up keeps loading in the background; a later reconnect joins it
        // instead of adding the Clerk scripts a second time.
        loadClerk() {
            if (window.Clerk?.loaded) return Promise.resolve();
            if (!this.clerkLoading) this.clerkLoading = this.loadClerkOnce().catch(error => { this.clerkLoading = null; throw error; });
            return this.clerkLoading;
        },
        async loadClerkOnce() {
            if (window.Clerk?.loaded) return;
            if (!/^pk_(test|live)_[A-Za-z0-9+/=]+$/.test(config.publishableKey || '')) {
                throw new Error('Secure sign-in needs one-time setup. Follow SECURITY-SETUP.txt and fill in auth-config.js.');
            }
            const domain = atob(config.publishableKey.split('_')[2]).replace(/\$$/, '');
            if (!/^[a-zA-Z0-9.-]+$/.test(domain) || !domain.includes('.')) throw new Error('The Clerk publishable key is invalid.');
            // Audit L1: exact Clerk versions, not "latest 6.x": a new Clerk release runs here only after this line is changed
            // and the sign-in pages are retested. Update both together (they are released as a pair) and check Clerk's
            // changelog for security fixes regularly.
            const CLERK_JS_VERSION = '6.43.1', CLERK_UI_VERSION = '1.42.6';
            const clerkJs = 'https://' + domain + '/npm/@clerk/clerk-js@' + CLERK_JS_VERSION + '/dist/clerk.browser.js';
            // Fetch both Clerk bundles at once; they still run one after the other.
            const hint = document.createElement('link');
            hint.rel = 'preload'; hint.as = 'script'; hint.href = clerkJs; hint.crossOrigin = 'anonymous';
            document.head.append(hint);
            await loadScript('https://' + domain + '/npm/@clerk/ui@' + CLERK_UI_VERSION + '/dist/ui.browser.js');
            await loadScript(clerkJs,
                { 'data-clerk-publishable-key': config.publishableKey });
            // Arabic UI: the Clerk widget gets its own Arabic text (display only; sign-in works the same).
            let localization;
            if (window.TaskitatorI18n?.lang === 'ar') {
                try { if (!window.TaskitatorClerkLocalization) await loadScript('locales/clerk-ar.js'); localization = window.TaskitatorClerkLocalization; } catch { /* English widget */ }
            }
            await window.Clerk.load({ ui: { ClerkUI: window.__internal_ClerkUICtor }, telemetry: false, ...(localization ? { localization } : {}),
                signInUrl: location.origin + '/login.html', signUpUrl: location.origin + '/login.html',
                signInForceRedirectUrl: location.origin + '/login.html',
                signUpForceRedirectUrl: location.origin + '/login.html' });
        },
        // Seven days without a server-confirmed response: end the Clerk session (keeping
        // every local edit) so the user signs in again before anything syncs.
        async forceReauth() {
            window.TaskitatorReauthInProgress = true;
            window.TaskitatorOffline?.markReauthStarted();
            try { await window.Clerk.signOut(); }
            catch (error) { if (window.Clerk?.session) { window.TaskitatorReauthInProgress = false; throw error; } }
            this.account = null;
        },
        // Called when the backend becomes reachable again after an offline period.
        async reconnect() {
            const offline = window.TaskitatorOffline;
            await this.loadClerk();
            if (!window.Clerk.session) { location.replace('login.html'); return; }
            if (offline.reauthRequired()) { await this.forceReauth(); location.replace('login.html'); return; }
            const data = await this.api('/auth/me', { reconnect: true });
            if (data.deletion) {
                offline.forget();
                if (data.deletion.receipt) sessionStorage.setItem('taskitator_deletion_receipt', data.deletion.receipt);
                location.replace('settings.html?view=deletion-status'); return;
            }
            const known = offline.identity();
            if (!data.account || (known && known.account.user !== data.account.user)) { location.replace('login.html'); return; }
            this.account = data.account; this.deletion = null;
            offline.recordConfirmed(data.account, window.Clerk.user?.id);
            offline.leaveBootOffline();
            await window.TaskitatorVault?.initialize();
            window.TaskitatorWatchSession?.();
            window.dispatchEvent(new Event('taskitator-reconnected'));
            window.TaskitatorTier?.refresh?.();
            const engine = window.SyncEngine;
            if (engine?.isConfigured() && engine.isDirty()) { engine.armAutoSync(); void engine.syncNow({ origin: 'auto' }); }
        },
        async init() {
            cleanLegacyStorage();
            await this.loadClerk();

            // A logout may trigger the old page's session listener before its
            // explicit redirect completes. Never auto-enter an account while
            // that deliberate logout is being finalized.
            const logoutMarker = 'taskitator_logout_pending';
            if (sessionStorage.getItem(logoutMarker) === '1') {
                if (window.Clerk.session) {
                    try { await window.Clerk.signOut(); }
                    catch (error) {
                        if (window.Clerk.session) throw new Error('Taskitator could not finish signing out. Please retry Log Out.');
                    }
                }
                if (window.Clerk.session) throw new Error('Taskitator could not confirm that your sign-in session ended. Please retry Log Out.');
                sessionStorage.removeItem(logoutMarker);
                this.account = null;
                this.deletion = null;
                return;
            }
            if (window.Clerk.session) {
                if (window.TaskitatorOffline?.reauthRequired()) { await this.forceReauth(); return; }
                const data = await this.api('/auth/me');
                this.account = data.account;
                this.deletion = data.deletion || null;
                if (this.deletion) window.TaskitatorOffline?.forget();
                if (this.account && !this.deletion) {
                    window.TaskitatorOffline?.recordConfirmed(this.account, window.Clerk.user?.id);
                    await window.TaskitatorVault?.initialize();
                }
            }
        }
    };
    window.TaskitatorAuth = auth;
})();

// <<< MODULE_END: auth-client.js >>>
// <<< MODULE_START: merge.js >>>
// Field-level three-way merge for edits made on this device while the cloud also changed
// (typically after working offline). Compares base (last synced copy), local and remote:
// a change on one side wins, identical changes agree, and only a field changed differently
// on both sides, or a delete against an edit, is a conflict the user decides on this device.
// Conflicts are recomputed from the three copies on every sync; none are stored.
// Revert only server-rejected tasks to their cloud copy (pure; used by SyncEngine.revertRejected).
const TaskitatorRevert = {
    apply(localTasks, remoteTasks, rejected) {
        const ids = new Set();
        for (const r of rejected || []) { if (r && r.id != null) ids.add(r.id); for (const x of r?.related || []) ids.add(x); }
        const remote = new Map(remoteTasks.map(t => [t.id, t]));
        const changed = [], out = [];
        const seen = new Set();
        for (const t of localTasks) {
            if (!ids.has(t.id)) { out.push(t); continue; }
            seen.add(t.id);
            const r = remote.get(t.id);
            if (r) out.push(JSON.parse(JSON.stringify(r)));
            changed.push({ id: t.id, title: String((r || t).title ?? t.id) });
        }
        // Rejected because it was removed locally: restore it from the cloud.
        for (const id of ids) if (!seen.has(id) && remote.has(id)) {
            out.push(JSON.parse(JSON.stringify(remote.get(id))));
            changed.push({ id, title: String(remote.get(id).title ?? id) });
        }
        return { tasks: out, changed };
    }
};
if (typeof window !== 'undefined') window.TaskitatorRevert = TaskitatorRevert;

(function () {
    'use strict';
    const DB_NAME = 'taskitator-merge', STORE = 'base';
    const LIST_SCOPES = ['tasks', 'projects'];
    const WHOLE_SCOPES = ['recurrence_state', 'saved_criteria'];
    // Per-device bookkeeping that is never a real disagreement.
    const VOLATILE_SETTINGS = new Set(['last_synced', 'worker_username', 'worker_url', 'worker_passkey']);

    function canon(value) {
        if (Array.isArray(value)) return '[' + value.map(canon).join(',') + ']';
        if (value && typeof value === 'object') {
            return '{' + Object.keys(value).sort().filter(k => value[k] !== undefined)
                .map(k => JSON.stringify(k) + ':' + canon(value[k])).join(',') + '}';
        }
        return JSON.stringify(value === undefined ? null : value);
    }
    const same = (a, b) => canon(a) === canon(b);
    const isPrimitiveList = v => Array.isArray(v) && v.every(x => x === null || typeof x !== 'object');
    const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

    // Tags and other primitive lists merge as sets: additions from both sides are kept and a
    // removal on either side sticks, so they never conflict.
    function mergeSet(base, local, remote) {
        const b = new Set(base), l = new Set(local), r = new Set(remote);
        const out = [];
        for (const x of [...remote, ...local]) {
            if (out.includes(x)) continue;
            const removed = (b.has(x) && (!l.has(x) || !r.has(x)));
            if (!removed) out.push(x);
        }
        return out;
    }

    function mergeItem(scope, id, base, local, remote, add, choice) {
        const out = {};
        const keys = new Set([...Object.keys(base || {}), ...Object.keys(local), ...Object.keys(remote)]);
        for (const key of keys) {
            const b = base?.[key], l = local[key], r = remote[key];
            if (same(l, r)) { if (l !== undefined) out[key] = clone(l); continue; }
            if (base && same(l, b)) { if (r !== undefined) out[key] = clone(r); continue; }
            if (base && same(r, b)) { if (l !== undefined) out[key] = clone(l); continue; }
            if (isPrimitiveList(l) && isPrimitiveList(r) && (b === undefined || isPrimitiveList(b))) {
                out[key] = mergeSet(b || [], l, r); continue;
            }
            const cid = `${scope}:${id}:${key}`;
            add({ id: cid, kind: 'field', scope, itemId: id, field: key, mine: clone(l), theirs: clone(r),
                guarded: scope === 'tasks' && Boolean(remote.ai_locked || remote.require_ai_proof),
                label: String(local.title ?? remote.title ?? base?.title ?? id) });
            const pick = choice(cid) === 'theirs' ? r : l;
            if (pick !== undefined) out[key] = clone(pick);
        }
        return out;
    }

    function mergeList(scope, base, local, remote, add, choice) {
        const byId = list => new Map((Array.isArray(list) ? list : []).filter(x => x && x.id !== undefined).map(x => [x.id, x]));
        const B = byId(base), L = byId(local), R = byId(remote);
        const result = new Map();
        const ids = [...R.keys(), ...[...L.keys()].filter(id => !R.has(id))];
        for (const id of [...new Set([...ids, ...B.keys()])]) {
            const b = B.get(id), l = L.get(id), r = R.get(id);
            if (!l && !r) continue; // gone on both sides
            if (l && r) { result.set(id, mergeItem(scope, id, b, l, r, add, choice)); continue; }
            const survivor = l || r, deletedHere = !l;
            if (!b) { result.set(id, clone(survivor)); continue; } // added on one side only
            if (same(survivor, b)) continue; // deleted on one side, untouched on the other
            const cid = `${scope}:${id}:deleted`;
            add({ id: cid, kind: 'delete', scope, itemId: id, field: null, deletedOn: deletedHere ? 'device' : 'cloud',
                guarded: scope === 'tasks' && Boolean((r || b)?.ai_locked || (r || b)?.require_ai_proof),
                mine: deletedHere ? undefined : clone(l), theirs: deletedHere ? clone(r) : undefined,
                label: String(survivor.title ?? b.title ?? id) });
            // "mine" = this device's version of the item (deleted, or edited); "theirs" = the cloud's.
            const theirs = choice(cid) === 'theirs';
            const keep = deletedHere ? theirs : !theirs;
            if (keep) result.set(id, clone(survivor));
        }
        // A subtask whose parent disappeared must not be left dangling.
        if (scope === 'tasks') {
            for (const [id, task] of [...result]) {
                if (task.parent_id && !result.has(task.parent_id)) {
                    const cid = `tasks:${id}:orphan`;
                    add({ id: cid, kind: 'orphan', scope, itemId: id, field: 'parent_id', mine: 'Keep as a main task', theirs: 'Remove it',
                        label: String(task.title ?? id) });
                    if (choice(cid) === 'theirs') result.delete(id);
                    else result.set(id, { ...task, parent_id: null });
                }
            }
        }
        return [...result.values()];
    }

    function mergeWhole(scope, base, local, remote, add, choice) {
        if (same(local, remote)) return clone(local);
        if (same(local, base)) return clone(remote);
        if (same(remote, base)) return clone(local);
        const cid = `${scope}::whole`;
        add({ id: cid, kind: 'whole', scope, itemId: null, field: null, mine: clone(local), theirs: clone(remote), label: scope });
        return clone(choice(cid) === 'theirs' ? remote : local);
    }

    function mergeKeys(scope, base, local, remote, add, choice) {
        const out = {};
        const keys = new Set([...Object.keys(base || {}), ...Object.keys(local || {}), ...Object.keys(remote || {})]);
        for (const key of keys) {
            if (VOLATILE_SETTINGS.has(key)) continue;
            const b = base?.[key], l = local?.[key], r = remote?.[key];
            let v;
            if (same(l, r) || same(r, b)) v = l;
            else if (same(l, b)) v = r;
            else {
                const cid = `${scope}::${key}`;
                add({ id: cid, kind: 'setting', scope, itemId: null, field: key, mine: clone(l), theirs: clone(r), label: key });
                v = choice(cid) === 'theirs' ? r : l;
            }
            if (v !== undefined) out[key] = clone(v);
        }
        return out;
    }

    // choices: { [conflictId]: 'mine' | 'theirs' }. Unchosen conflicts default to this device's value.
    function merge3(base, local, remote, choices = {}) {
        const conflicts = [];
        const add = c => conflicts.push(c);
        const choice = id => choices[id];
        const merged = {};
        for (const scope of LIST_SCOPES) merged[scope] = mergeList(scope, base[scope], local[scope], remote[scope], add, choice);
        merged.settings = mergeKeys('settings', base.settings, local.settings, remote.settings, add, choice);
        for (const scope of WHOLE_SCOPES) merged[scope] = mergeWhole(scope, base[scope], local[scope], remote[scope], add, choice);
        // The audit ledger only grows: keep every entry from both sides.
        const seen = new Set(), ledger = [];
        for (const entry of [...(remote.completed_audit_ledger || []), ...(local.completed_audit_ledger || [])]) {
            const k = canon(entry);
            if (!seen.has(k)) { seen.add(k); ledger.push(entry); }
        }
        merged.completed_audit_ledger = ledger;
        return { merged, conflicts, unresolved: conflicts.filter(c => !(c.id in choices)) };
    }

    // ---- Base snapshot (last copy known to match the cloud), kept in IndexedDB ----
    function openDb() {
        return new Promise((resolve, reject) => {
            if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB unavailable'));
            const req = indexedDB.open(DB_NAME, 1);
            req.onupgradeneeded = () => req.result.createObjectStore(STORE);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }
    async function withStore(mode, fn) {
        const db = await openDb();
        try {
            return await new Promise((resolve, reject) => {
                const tx = db.transaction(STORE, mode), req = fn(tx.objectStore(STORE));
                tx.oncomplete = () => resolve(req?.result);
                tx.onerror = tx.onabort = () => reject(tx.error);
            });
        } finally { db.close(); }
    }
    const SNAPSHOT_KEYS = ['tasks', 'projects', 'settings', 'recurrence_state', 'saved_criteria', 'completed_audit_ledger'];
    function snapshotOf(version, source) {
        const snap = { version };
        for (const key of SNAPSHOT_KEYS) snap[key] = clone(source[key]);
        return snap;
    }
    async function saveBase(user, version, source) {
        try { await withStore('readwrite', s => s.put(snapshotOf(version, source), user)); } catch { /* merge falls back to the copy chooser */ }
    }
    async function loadBase(user) {
        try { return (await withStore('readonly', s => s.get(user))) || null; } catch { return null; }
    }
    // Returns true when the account's base snapshot is gone (or IndexedDB is unavailable, so nothing was stored).
    async function clearBase(user) {
        if (typeof indexedDB === 'undefined') return true;
        try { await withStore('readwrite', s => s.delete(user)); return true; } catch { return false; }
    }
    // Full browser reset: drop the whole merge database.
    function clearAllBases() {
        return new Promise(resolve => {
            if (typeof indexedDB === 'undefined') return resolve(true);
            const req = indexedDB.deleteDatabase(DB_NAME);
            req.onsuccess = () => resolve(true);
            req.onerror = req.onblocked = () => resolve(false);
        });
    }

    // ---- Sync dialogs (run on this device only) ----
    // Phase 6.2: one Taskitator-styled shell for every sync decision, plain wording, a coloured
    // status line, and a list of what differs between this device and the cloud.
    const tr = (key, vars) => {
        const api = typeof window !== 'undefined' ? window.TaskitatorI18n : null;
        if (api && typeof api.t === 'function') return api.t(key, vars);
        return String(key).replace(/\{(\w+)\}/g, (m, k) => (vars && k in vars ? String(vars[k]) : m));
    };
    let panelOpen = false;
    const FIELD_NAMES = { title: 'Title', raw_title: 'Title', description: 'Description', due_date: 'Due date', priority_id: 'Priority',
        project_id: 'Project', status: 'Status', completed_at: 'Completed', parent_id: 'Parent task', proof_criteria: 'Proof criteria',
        raw_proof_criteria: 'Proof criteria', tags: 'Tags', is_bonus: 'Bonus', dynamic_bonus: 'Dynamic Bonus',
        dynamic_priority_target: 'Dynamic priority', early_date: 'Early task date', strict_prerequisites: 'Shield',
        ai_locked: 'AI check', require_ai_proof: 'AI proof', status_count: 'Counts toward phone lock', notes: 'Notes',
        recurrence: 'Repeat', reference_id: 'Reference file', reference_inline_data: 'Reference file', color: 'Colour', name: 'Name',
        status_mode: 'Phone lock mode', status_bonus_count: 'Count bonus tasks', day_start_hour: 'Day starts at', theme: 'Theme', language: 'Language' };
    // Bookkeeping fields that change on every save; they are never shown as differences.
    const QUIET_FIELDS = new Set(['updated_at', 'modified_at', 'last_modified', 'sort_order', 'order']);
    function fieldName(key) {
        if (FIELD_NAMES[key]) return tr(FIELD_NAMES[key]);
        const text = String(key).replace(/_/g, ' ').trim();
        return text.charAt(0).toUpperCase() + text.slice(1);
    }
    function show(value) {
        if (value === undefined || value === null || value === '') return tr('(empty)');
        if (value === true) return tr('Yes');
        if (value === false) return tr('No');
        if (typeof value === 'number') return String(value);
        if (typeof value === 'string') {
            if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) && Number.isFinite(Date.parse(value))) {
                const api = typeof window !== 'undefined' ? window.TaskitatorI18n : null;
                return api?.dateTime ? api.dateTime(value) : new Date(value).toLocaleString();
            }
            return value.length > 160 ? value.slice(0, 160) + '…' : value;
        }
        if (isPrimitiveList(value)) return value.length ? value.map(String).join(', ') : tr('(empty)');
        if (Array.isArray(value)) return tr('{n} entries', { n: value.length });
        return tr('Detailed settings');
    }
    const isProtected = t => Boolean(t && (t.ai_locked || t.require_ai_proof || t.strict_prerequisites));
    const titleOf = (...items) => { for (const t of items) if (t && t.title != null && String(t.title).trim()) return String(t.title); return ''; };

    // What differs between this device and the cloud. With a base copy (the last version both agreed on)
    // each difference says which side made it; without one it can only say the two copies differ.
    function diff(base, local, remote) {
        const out = { exact: Boolean(base), tasks: [], projects: 0, settings: [], other: [] };
        const list = v => (Array.isArray(v) ? v : []).filter(x => x && x.id !== undefined);
        const byId = v => new Map(list(v).map(x => [x.id, x]));
        const changed = (a, b) => {
            const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
            return [...keys].filter(k => !QUIET_FIELDS.has(k) && !same(a?.[k], b?.[k]));
        };
        const names = keys => [...new Set(keys.map(fieldName))];
        const L = byId(local.tasks), R = byId(remote.tasks), B = base ? byId(base.tasks) : null;
        for (const id of new Set([...L.keys(), ...R.keys()])) {
            const l = L.get(id), r = R.get(id), b = B?.get(id);
            const row = { id, title: titleOf(l, r, b) || tr('Untitled task'), protected: isProtected(r) || isProtected(l), fields: [] };
            if (l && r) {
                const all = changed(l, r);
                if (!all.length) continue;
                if (B && b) {
                    const mine = changed(b, l), theirs = changed(b, r);
                    row.kind = mine.length && theirs.length ? 'both' : mine.length ? 'device' : 'cloud';
                    row.fields = names(row.kind === 'both' ? [...mine, ...theirs] : mine.length ? mine : theirs);
                } else { row.kind = 'different'; row.fields = names(all); }
            } else if (l) row.kind = B ? (b ? 'deleted-cloud' : 'added-device') : 'only-device';
            else row.kind = B ? (b ? 'deleted-device' : 'added-cloud') : 'only-cloud';
            out.tasks.push(row);
        }
        const P = byId(local.projects), Q = byId(remote.projects);
        for (const id of new Set([...P.keys(), ...Q.keys()])) if (!same(P.get(id), Q.get(id))) out.projects++;
        const S = local.settings || {}, T = remote.settings || {};
        out.settings = [...new Set([...Object.keys(S), ...Object.keys(T)])]
            .filter(k => !VOLATILE_SETTINGS.has(k) && k !== 'gemini_api_key' && !same(S[k], T[k])).map(fieldName);
        if (!same(local.recurrence_state, remote.recurrence_state)) out.other.push(tr('Repeating tasks'));
        if (!same(local.saved_criteria, remote.saved_criteria)) out.other.push(tr('Saved criteria'));
        return out;
    }
    const KIND_TEXT = {
        device: 'Changed on this device', cloud: 'Changed in the cloud', both: 'Changed on both',
        different: 'Different', 'added-device': 'Added on this device', 'added-cloud': 'Added in the cloud',
        'deleted-device': 'Deleted on this device', 'deleted-cloud': 'Deleted in the cloud',
        'only-device': 'Only on this device', 'only-cloud': 'Only in the cloud'
    };

    const make = (tag, cls, text) => {
        const n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text !== undefined) n.textContent = text;
        return n;
    };
    const button = (label, cls) => { const b = make('button', 'icon-btn ' + (cls || ''), label); b.type = 'button'; return b; };

    // Shared shell. Returns helpers for the status line and for closing. tone: info | warning | danger.
    function shell({ id, tone = 'info', title, intro, onClose }) {
        const dialog = make('dialog', `confirm-sheet sync-dialog confirm-${tone === 'danger' ? 'danger' : tone === 'warning' ? 'warning' : 'primary'}`);
        if (id) dialog.id = id;
        dialog.setAttribute('aria-labelledby', (id || 'syncDialog') + 'Title');
        const box = make('div', 'confirm-sheet-box');
        const head = make('div', 'sync-dialog-head');
        const h = make('h3', 'confirm-sheet-title', title);
        h.id = (id || 'syncDialog') + 'Title';
        const close = button('×', 'sync-dialog-close');
        close.setAttribute('aria-label', tr('Close'));
        head.append(h, close);
        box.append(head);
        if (intro) box.append(make('p', 'confirm-sheet-message', intro));
        const status = make('div', 'sync-status');
        status.setAttribute('role', 'status');
        status.hidden = true;
        box.append(status);
        const body = make('div', 'sync-dialog-body');
        const actions = make('div', 'confirm-sheet-actions sync-actions');
        box.append(body, actions);
        dialog.append(box);
        let closed = false;
        const api = {
            dialog, body, actions, close,
            setStatus(text, kind = 'info') {
                status.hidden = !text;
                status.textContent = text || '';
                status.dataset.tone = kind;
                if (kind === 'error') status.setAttribute('role', 'alert'); else status.setAttribute('role', 'status');
            },
            remove() {
                if (closed) return;
                closed = true;
                try { dialog.close(); } catch { /* already closed */ }
                dialog.remove();
            },
            open() { document.body.appendChild(dialog); dialog.showModal(); }
        };
        close.addEventListener('click', () => onClose?.());
        dialog.addEventListener('cancel', event => { event.preventDefault(); onClose?.(); });
        return api;
    }

    // Renders the "What's different" list into a container.
    function renderDiff(container, d, limit = 25) {
        container.textContent = '';
        const total = d.tasks.length + (d.projects ? 1 : 0) + (d.settings.length ? 1 : 0) + d.other.length;
        const section = make('section', 'sync-diff');
        section.append(make('h4', 'sync-diff-title', tr("What's different")));
        if (!d.exact) section.append(make('p', 'sync-diff-note', tr("This device can't tell which side made each change, only that the two copies differ.")));
        if (!total) { section.append(make('p', 'sync-diff-note', tr('No differences in tasks or settings.'))); container.append(section); return; }
        const ul = make('ul', 'sync-diff-list');
        for (const row of d.tasks.slice(0, limit)) {
            const li = make('li', 'sync-diff-row');
            li.dataset.kind = row.kind;
            const name = make('span', 'sync-diff-name', (row.protected ? '🔒 ' : '') + row.title);
            name.setAttribute('translate', 'no');
            const what = make('span', 'sync-diff-kind', tr(KIND_TEXT[row.kind]) + (row.fields.length ? ': ' + row.fields.join(', ') : ''));
            li.append(name, what);
            ul.append(li);
        }
        if (d.tasks.length > limit) ul.append(make('li', 'sync-diff-more', tr('And {n} more tasks', { n: d.tasks.length - limit })));
        if (d.projects) ul.append(make('li', 'sync-diff-row', tr('Projects: {n} different', { n: d.projects })));
        if (d.settings.length) ul.append(make('li', 'sync-diff-row', tr('Settings: {list}', { list: d.settings.slice(0, 6).join(', ') + (d.settings.length > 6 ? '…' : '') })));
        for (const name of d.other) ul.append(make('li', 'sync-diff-row', tr('{name}: different', { name })));
        section.append(ul);
        container.append(section);
    }

    function describe(c) {
        if (c.kind === 'delete') return {
            title: c.label,
            line: c.deletedOn === 'device' ? tr('Deleted on this device, edited in the cloud') : tr('Edited on this device, deleted in the cloud'),
            mine: c.deletedOn === 'device' ? tr('Delete it') : tr('Keep my edited version'),
            theirs: c.deletedOn === 'device' ? tr('Keep the cloud version') : tr('Delete it') };
        if (c.kind === 'orphan') return { title: c.label, line: tr('Its parent task was removed in the cloud'), mine: tr('Keep as a main task'), theirs: tr('Remove it') };
        if (c.kind === 'whole') return { title: c.scope === 'recurrence_state' ? tr('Repeating tasks') : tr('Saved criteria'), line: tr('Changed on both'), mine: show(c.mine), theirs: show(c.theirs) };
        if (c.kind === 'setting') return { title: tr('Setting: {name}', { name: fieldName(c.field) }), line: tr('Changed on both'), mine: show(c.mine), theirs: show(c.theirs) };
        return { title: c.label, line: tr('{field} changed on both', { field: fieldName(c.field) }), mine: show(c.mine), theirs: show(c.theirs) };
    }

    // Field-by-field chooser. Resolves with a choices map, or null when the user decides later.
    function askUser(conflicts, times = {}) {
        if (panelOpen || typeof document === 'undefined' || !document.body) return Promise.resolve(null);
        panelOpen = true;
        return new Promise(resolve => {
            const choices = {};
            let ui;
            const finish = value => { ui.remove(); panelOpen = false; resolve(value); };
            ui = shell({ id: 'taskitatorMergePanel', title: tr('Pick which change to keep'),
                intro: conflicts.length === 1
                    ? tr('1 item was changed differently on this device and in the cloud. Everything else was combined automatically. Nothing is saved until you tap Save.')
                    : tr('{n} items were changed differently on this device and in the cloud. Everything else was combined automatically. Nothing is saved until you tap Save.', { n: conflicts.length }),
                onClose: () => finish(null) });
            const stamp = v => v ? (window.TaskitatorI18n?.dateTime?.(v) ?? new Date(v).toLocaleString()) : tr('unknown');
            ui.body.append(make('p', 'sync-times', tr('Last edit on this device: {a} · Last cloud save: {b}', { a: stamp(times.local), b: stamp(times.remote) })));
            const allRow = make('div', 'sync-all');
            const allMine = button(tr('This device for all'), 'sync-chip'), allCloud = button(tr('Cloud for all'), 'sync-chip');
            allRow.append(make('span', 'sync-all-label', tr('Quick pick:')), allMine, allCloud);
            ui.body.append(allRow);
            const save = button(tr('Save'), 'confirm-ok btn-primary');
            save.disabled = true;
            const refresh = () => {
                const left = conflicts.filter(c => !choices[c.id]).length;
                save.disabled = left > 0;
                ui.setStatus(left ? tr('{n} left to pick', { n: left }) : tr('Ready to save.'), left ? 'info' : 'success');
            };
            const pickers = [];
            for (const c of conflicts) {
                const d = describe(c);
                const card = make('div', 'sync-card');
                card.dataset.conflictId = c.id;
                const name = make('strong', 'sync-card-title', d.title);
                if (c.kind !== 'setting' && c.kind !== 'whole') name.setAttribute('translate', 'no');
                card.append(name, make('div', 'sync-card-line', d.line));
                if (c.guarded) {
                    card.dataset.guarded = 'true';
                    card.append(make('div', 'sync-card-guard', tr('🔒 Protected task. If your pick breaks its protection, the cloud value is kept for this one only.')));
                }
                const row = make('div', 'sync-options');
                const opts = {};
                for (const [side, heading, text] of [['mine', tr('This device'), d.mine], ['theirs', tr('Cloud'), d.theirs]]) {
                    const b = make('button', 'sync-option');
                    b.type = 'button';
                    b.dataset.side = side;
                    b.setAttribute('aria-pressed', 'false');
                    const value = make('span', 'sync-option-value', text);
                    if (c.kind === 'field') value.setAttribute('translate', 'no');
                    b.append(make('span', 'sync-option-head', heading), value);
                    b.addEventListener('click', () => { choices[c.id] = side; paint(); refresh(); });
                    opts[side] = b; row.append(b);
                }
                const paint = () => { for (const [s, b] of Object.entries(opts)) b.setAttribute('aria-pressed', String(choices[c.id] === s)); };
                pickers.push(paint);
                card.append(row);
                ui.body.append(card);
            }
            const all = side => { for (const c of conflicts) choices[c.id] = side; pickers.forEach(p => p()); refresh(); };
            allMine.addEventListener('click', () => all('mine'));
            allCloud.addEventListener('click', () => all('theirs'));
            const later = button(tr('Decide later'), 'confirm-cancel');
            later.addEventListener('click', () => finish(null));
            save.addEventListener('click', () => { if (!save.disabled) finish({ ...choices }); });
            ui.actions.append(later, save);
            refresh();
            ui.open();
        });
    }

    window.TaskitatorMerge = Object.freeze({ merge3, saveBase, loadBase, clearBase, clearAllBases, askUser, canon, diff, shell, renderDiff, show, fieldName, tr });
})();

// <<< MODULE_END: merge.js >>>
// <<< MODULE_START: sync-engine.js >>>
// File: sync-engine.js
// sync-engine.js
/**
 * Taskitator Unified Cloud Sync Engine
 * Change-triggered, fixed two-minute sync batches with protected cloud writes
 * Supports account isolation, password-change recovery and manual sync
 * Synchronizes: Tasks, Projects, Daily Breaks, App Settings, Audit Ledger, Saved Criteria. No idle cloud polling.
 */

const SyncEngine = {
    STORAGE_KEY_SETTINGS: 'taskitator_settings',
    STORAGE_KEY_TASKS: 'taskitator_tasks',
    STORAGE_KEY_PROJECTS: 'taskitator_projects',
    STORAGE_KEY_BREAKS: 'taskitator_daily_breaks',
    STORAGE_KEY_LEDGER: 'taskitator_audit_ledger',
    STORAGE_KEY_MRSTUDY_RULES: 'taskitator_mrstudy_rules',
    STORAGE_KEY_LAST_LOGIN: 'taskitator_last_login',
    STORAGE_KEY_LAST_MODIFIED: 'taskitator_tasks_last_modified',
    STORAGE_KEY_SAVED_CRITERIA: 'taskitator_saved_criteria',
    HARDCODED_WORKER_URL: 'https://taskitator-sync.spacexmzez.workers.dev',

    STORAGE_KEY_OWNER: 'taskitator_local_owner',
    STORAGE_KEY_SESSION: 'taskitator_session_id',
    STORAGE_KEY_INITIAL_PULL: 'taskitator_initial_pull_required',
    STORAGE_KEY_REVISION: 'taskitator_local_revision',
    STORAGE_KEY_DIRTY: 'taskitator_sync_dirty',
    STORAGE_KEY_REMOTE_VERSION: 'taskitator_remote_version',
    STORAGE_KEY_VERSION_PENDING: 'taskitator_version_pending',
    STORAGE_KEY_ROTATION: 'taskitator_pending_rotation',
    STORAGE_KEY_AUTO_DEADLINE: 'taskitator_auto_sync_deadline',
    STORAGE_KEY_PENDING_DOWNLOAD: 'taskitator_pending_sync_download',
    AUTO_WINDOW_MS: 15000,
    refreshGuards: [],
    ACCOUNT_KEYS: [
        'taskitator_settings', 'taskitator_tasks', 'taskitator_projects',
        'taskitator_daily_breaks', 'taskitator_audit_ledger', 'taskitator_mrstudy_rules',
        'taskitator_saved_criteria', 'taskitator_last_login', 'taskitator_tasks_last_modified',
        'taskitator_collapsed_nodes', 'taskitator_distraction_notes', 'taskitator_archived_notes',
        'taskitator_emergency_state', 'taskitator_local_revision', 'taskitator_sync_dirty',
        'taskitator_remote_version', 'taskitator_version_pending', 'taskitator_pending_rotation', 'taskitator_auto_sync_deadline',
        'taskitator_pending_sync_download', 'taskitator_recurrence_state', 'taskitator_pending_grace', 'taskitator_points_cache'
    ],
    sessionId: null,
    pushQueue: Promise.resolve(),
    PROTECTION_CODES: ['PROOF_REQUIRED', 'REQUIREMENTS_LOCKED', 'SHIELD_REQUIRED', 'STATUS_LOCKED', 'BONUS_RULES'],
    debounceTimer: null,
    panelWasOpen: false,
    hasUnsavedChanges: false,
    listeners: [],

    onStatusChange(fn) {
        this.listeners.push(fn);
    },

    notify(status, detail = null) {
        console.log(`[SyncEngine] Status update: ${status}`, detail || '');
        this.listeners.forEach(fn => {
            try { fn(status, detail); } catch (e) { console.error(e); }
        });
        
        if (status === 'synced') {
            window.dispatchEvent(new CustomEvent('taskitator-synced', { detail }));
        } else if (status === 'error') {
            window.dispatchEvent(new CustomEvent('taskitator-sync-error', { detail }));
        } else if (status === 'unconfigured') {
            window.dispatchEvent(new CustomEvent('taskitator-unconfigured', { detail }));
        }
    },

    getConfig() {
        const account = window.TaskitatorAuth?.account;
        return {
            url: window.TASKITATOR_AUTH_CONFIG?.workerUrl || this.HARDCODED_WORKER_URL,
            username: account?.user || '',
            userId: window.TaskitatorAuth?.userId || '',
            authSessionId: window.Clerk?.session?.id || '',
            displayName: account?.display_name || '',
            last_synced: JSON.parse(localStorage.getItem(this.STORAGE_KEY_SETTINGS) || '{}').last_synced || null
        };
    },

    isConfigured() {
        return Boolean(window.TaskitatorAuth?.signedIn && this.getConfig().username);
    },

    accountCacheKey(config) {
        return `taskitator_account_cache_v2:${encodeURIComponent(config.username)}`;
    },

    archiveLocalAccount() {
        const localSettings = JSON.parse(localStorage.getItem(this.STORAGE_KEY_SETTINGS) || '{}');
        const cacheOwner = localStorage.getItem(this.STORAGE_KEY_OWNER) || localSettings.worker_username || '';
        const snapshot = {};
        this.ACCOUNT_KEYS.forEach(key => {
            const value = localStorage.getItem(key);
            if (value !== null) snapshot[key] = value;
        });
        if (!Object.keys(snapshot).length) return;
        if (snapshot[this.STORAGE_KEY_SETTINGS]) {
            const settings = window.TaskitatorAuth.cleanSettings(JSON.parse(snapshot[this.STORAGE_KEY_SETTINGS]), false,
                cacheOwner !== window.TaskitatorAuth.account?.user);
            delete settings.worker_username;
            delete settings.worker_passkey;
            snapshot[this.STORAGE_KEY_SETTINGS] = JSON.stringify(settings);
        }
        // A newly signed-in identity may differ from the cached data's owner.
        // Archive under the data owner before restoring the next account.
        const key = cacheOwner ? this.accountCacheKey({ username: cacheOwner }) : 'taskitator_unclaimed_backup';
        localStorage.setItem(key, JSON.stringify(snapshot));
    },

    clearLocalAccount() {
        this.ACCOUNT_KEYS.forEach(key => localStorage.removeItem(key));
        localStorage.removeItem(this.STORAGE_KEY_OWNER);
        localStorage.removeItem(this.STORAGE_KEY_INITIAL_PULL);
        sessionStorage.removeItem('gemini_fallback_active');
    },

    beginLogin(username) {
        if (localStorage.getItem(this.STORAGE_KEY_OWNER) === username) {
            const settings = window.TaskitatorAuth.cleanSettings(JSON.parse(localStorage.getItem(this.STORAGE_KEY_SETTINGS) || '{}'));
            settings.worker_username = username;
            localStorage.setItem(this.STORAGE_KEY_SETTINGS, JSON.stringify(settings));
            this.initializeSession();
            return;
        }
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this.pendingPageRefresh = false;
        this.pendingDownloadOrigin = null;
        this.archiveLocalAccount();
        const config = { username: username.trim().toLowerCase() };
        const raw = localStorage.getItem(this.accountCacheKey(config));
        const snapshot = raw ? JSON.parse(raw) : {};
        this.clearLocalAccount();
        this.ACCOUNT_KEYS.forEach(key => {
            if (typeof snapshot[key] === 'string') localStorage.setItem(key, snapshot[key]);
        });
        const settings = JSON.parse(localStorage.getItem(this.STORAGE_KEY_SETTINGS) || '{}');
        settings.worker_username = config.username;
        delete settings.worker_passkey;
        settings.worker_url = this.HARDCODED_WORKER_URL;
        localStorage.setItem(this.STORAGE_KEY_SETTINGS, JSON.stringify(settings));
        localStorage.setItem(this.STORAGE_KEY_OWNER, config.username);
        localStorage.setItem(this.STORAGE_KEY_INITIAL_PULL, 'true');
        this.sessionId = crypto.randomUUID();
        localStorage.setItem(this.STORAGE_KEY_SESSION, this.sessionId);
        this.hasUnsavedChanges = localStorage.getItem(this.STORAGE_KEY_DIRTY) === 'true';
    },

    initializeSession() {
        const config = this.getConfig();
        const owner = localStorage.getItem(this.STORAGE_KEY_OWNER);
        if (!localStorage.getItem('taskitator_exemplar_legacy_owner')) {
            localStorage.setItem('taskitator_exemplar_legacy_owner', config.username || '__unclaimed__');
        }
        if (config.username && !owner &&
            JSON.parse(localStorage.getItem(this.STORAGE_KEY_SETTINGS) || '{}').worker_username === config.username) {
            localStorage.setItem(this.STORAGE_KEY_OWNER, config.username);
        }
        if (!localStorage.getItem(this.STORAGE_KEY_SESSION)) {
            localStorage.setItem(this.STORAGE_KEY_SESSION, crypto.randomUUID());
        }
        this.sessionId = localStorage.getItem(this.STORAGE_KEY_SESSION);
        this.hasUnsavedChanges = localStorage.getItem(this.STORAGE_KEY_DIRTY) === 'true';
    },

    sessionMatches(config, sessionId = this.sessionId) {
        const current = this.getConfig();
        return sessionId === localStorage.getItem(this.STORAGE_KEY_SESSION) &&
            current.username === config.username && current.userId === config.userId &&
            current.authSessionId === config.authSessionId &&
            localStorage.getItem(this.STORAGE_KEY_OWNER) === config.username;
    },

    needsInitialPull() {
        return localStorage.getItem(this.STORAGE_KEY_INITIAL_PULL) === 'true';
    },

    isDirty() {
        return this.hasUnsavedChanges || localStorage.getItem(this.STORAGE_KEY_DIRTY) === 'true';
    },

    markLocalModified() {
        localStorage.setItem(this.STORAGE_KEY_LAST_MODIFIED, new Date().toISOString());
        localStorage.setItem(this.STORAGE_KEY_REVISION, crypto.randomUUID());
        localStorage.setItem(this.STORAGE_KEY_DIRTY, 'true');
        this.hasUnsavedChanges = true;
        this.startAutoWindow();
    },

    rememberRemoteVersion(version) {
        if (Number.isSafeInteger(version) && version >= 0) {
            localStorage.setItem(this.STORAGE_KEY_REMOTE_VERSION, String(version));
            localStorage.removeItem(this.STORAGE_KEY_VERSION_PENDING);
        }
    },

    getPayload(force = false, extraData = {}) {
        let tasks = [];
        let projects = [];
        let breaks = [];
        let ledger = [];
        let settings = {};
        let savedCriteria = [];

        try { tasks = JSON.parse(localStorage.getItem(this.STORAGE_KEY_TASKS) || '[]'); } catch (e) {}
        try { projects = JSON.parse(localStorage.getItem(this.STORAGE_KEY_PROJECTS) || '[]'); } catch (e) {}
        try { settings = JSON.parse(localStorage.getItem(this.STORAGE_KEY_SETTINGS) || '{}'); } catch (e) {}
        try { breaks = JSON.parse(localStorage.getItem(this.STORAGE_KEY_BREAKS) || '[]'); } catch (e) {}
        try { ledger = JSON.parse(localStorage.getItem(this.STORAGE_KEY_LEDGER) || '[]'); } catch (e) {}
        try { savedCriteria = JSON.parse(localStorage.getItem(this.STORAGE_KEY_SAVED_CRITERIA) || '[]'); } catch (e) {}

        const todayBreaks = globalThis.TaskitatorBreaks?.normalize(breaks,window.TaskitatorEngine?.BreakEngine?.getLogicalDayBounds?.().dateStr)||breaks;
        if(globalThis.TaskitatorBreaks)localStorage.setItem(this.STORAGE_KEY_BREAKS,JSON.stringify(todayBreaks));

        const lastLogin = localStorage.getItem(this.STORAGE_KEY_LAST_LOGIN) || null;
        // Record when the edit happened, not when its delayed upload started.
        const nowIso = this.isDirty()
            ? localStorage.getItem(this.STORAGE_KEY_LAST_MODIFIED) || new Date().toISOString()
            : new Date().toISOString();

        return {
            app: 'Taskitator',
            username: settings.worker_username || null,
            updated_at: nowIso,
            force: force,
            recurrence_state: JSON.parse(localStorage.getItem('taskitator_recurrence_state') || '{"series":[],"history":[]}'),
            recurrence_schema: 1,
            dynamic_priority_schema: 1,
            dynamic_bonus_schema: 1,
            tasks: tasks,
            projects: projects,
            settings: window.TaskitatorAuth.cleanSettings(settings),
            today_breaks: todayBreaks,
            completed_audit_ledger: ledger,
            saved_criteria: savedCriteria,
            last_login: lastLogin,
            ...extraData
        };
    },

    // A sync decision is open on this device: background and manual syncs wait for it.
    decisionOpen() {
        return Boolean(this.conflictDialogOpen || this.blockedDialogOpen || this.mergeInFlight);
    },

    push(force = false, extraData = {}) {
        if (this.decisionOpen()) return Promise.resolve({ success: false, conflict: true, deferred: true, error: 'Finish the open sync choice first.' });
        const sessionId = this.sessionId;
        const config = this.getConfig();
        const run = () => this.sessionMatches(config, sessionId)
            ? this.performPush(force, extraData)
            : { success: false, reason: 'session_changed' };
        const result = this.pushQueue.then(run, run);
        this.pushQueue = result.catch(() => {});
        return result;
    },

    async performPush(force = false, extraData = {}) {
        const recovered = await this.resumePasswordChange();
        if (!recovered.success) return recovered;
        const config = this.getConfig(), sessionId = this.sessionId;
        if (!this.isConfigured()) return { success: false, reason: 'unconfigured' };
        // Offline: keep the dirty flag and every local edit; sync resumes on reconnect.
        if (window.TaskitatorOffline?.active) return { success: false, reason: 'offline' };
        if (this.needsInitialPull()) return { success: false, reason: 'initial_pull_required' };
        let revision = localStorage.getItem(this.STORAGE_KEY_REVISION);
        if (!revision) {
            revision = crypto.randomUUID();
            localStorage.setItem(this.STORAGE_KEY_REVISION, revision);
        }
        this.notify('syncing');
        try {
            let base = localStorage.getItem(this.STORAGE_KEY_REMOTE_VERSION);
            if (base === null) {
                const remote = await this.readCloud(config);
                if (!this.sessionMatches(config, sessionId)) return { success: false, reason: 'session_changed' };
                if (!remote.empty) return this.reportConflict({ remote_version: remote.version });
                this.rememberRemoteVersion(remote.version);
                base = String(remote.version);
            }
            const { today_breaks: ignoredBreaks, __reverts: ignoredFlag, ...currentExtras } = extraData;
            const payload = this.getPayload(false, currentExtras);
            payload.base_version = Number(base);
            payload.mutation_id = revision;
            const bearerToken = await window.TaskitatorAuth.token();
            if (!this.sessionMatches(config, sessionId)) return { success: false, reason: 'session_changed' };
            const res = await this.request(`${config.url}/sync/push`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${bearerToken}`,
                    'X-App-ID': 'taskitator', 'X-Taskitator-User': config.username },
                body: JSON.stringify(payload)
            });
            const data = await res.json();
            if (!this.sessionMatches(config, sessionId)) return { success: false, reason: 'session_changed' };
            if (res.status === 409) return this.resolveConflict(data, this.mergeInFlight ? this.mergeAttempt : 0);
            // Phase 6.2: a protection refusal is not a disagreement between two copies. Put just the refused
            // tasks back to the cloud copy and upload everything else again (up to 3 passes, since a fix can
            // reveal the next refused item). Never offer "keep this device's copy": it would be refused again.
            const reverts = extraData.__reverts || 0;
            if(res.status===403 && Array.isArray(data.rejected) && data.rejected.length && reverts < 3){
                const reverted = await this.revertRejected(data.rejected, config, sessionId);
                if (reverted) return this.performPush(force, { ...extraData, __reverts: reverts + 1 });
            }
            // Phase 7.9: any 403 that names tasks (or a known protection code) opens the blocked panel with the task and reason,
            // instead of falling through to a bare error that leaves sync failing with no explanation.
            if(res.status===403 && (this.PROTECTION_CODES.includes(data.code) || (Array.isArray(data.rejected) && data.rejected.length)))
                return this.reportBlocked(data);
            if (!res.ok || data.success !== true || data.version !== payload.base_version + 1) {
                throw new Error(data.error || 'Upload acknowledgement is invalid. Local changes were retained.');
            }
            this.rememberRemoteVersion(data.version);
            await window.TaskitatorMerge?.saveBase(config.username, data.version, payload);
            const settings = JSON.parse(localStorage.getItem(this.STORAGE_KEY_SETTINGS) || '{}');
            settings.last_synced = data.updated_at;
            localStorage.setItem(this.STORAGE_KEY_SETTINGS, JSON.stringify(settings));
            const pending = revision !== localStorage.getItem(this.STORAGE_KEY_REVISION);
            if(!pending&&data.today_breaks){localStorage.setItem(this.STORAGE_KEY_BREAKS,JSON.stringify(data.today_breaks));window.dispatchEvent(new CustomEvent('taskitator-breaks-changed'));}
            if(data.points&&typeof data.points==='object')window.dispatchEvent(new CustomEvent('taskitator-points',{detail:data.points})); // Phase 7.0
            this.hasUnsavedChanges = pending;
            localStorage.setItem(this.STORAGE_KEY_DIRTY, String(pending));
            this.notify(pending ? 'pending' : 'synced', { timestamp: settings.last_synced });
            if (pending && !this.debounceTimer) this.queueAutoPush();
            return { success: true, pending, data };
        } catch (err) {
            if (!this.sessionMatches(config, sessionId)) return { success: false, reason: 'session_changed' };
            // Losing the connection is not a sync failure: the edits stay queued.
            if (err?.offline) { this.hasUnsavedChanges = true; return { success: false, reason: 'offline' }; }
            this.notify('error', err.message);
            return { success: false, error: err.message };
        }
    },

    async readCloud(config = this.getConfig()) {
        const bearerToken = await window.TaskitatorAuth.token();
        const res = await this.request(`${config.url}/sync/pull`, {
            method: 'GET', cache: 'no-store',
            headers: { 'Authorization': `Bearer ${bearerToken}`, 'X-App-ID': 'taskitator',
                'X-Taskitator-User': config.username }
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        if (!Number.isSafeInteger(data.version) || data.version < 0 || (!data.empty && !Array.isArray(data.tasks))) {
            throw new Error('Update the Worker: a valid versioned snapshot is required.');
        }
        return data;
    },

    async request(url, options) {
        const offline = window.TaskitatorOffline;
        offline?.assertOnline();
        const headers = new Headers(options.headers);
        headers.set('Authorization', 'Bearer ' + await window.TaskitatorAuth.token());
        headers.delete('X-Taskitator-User');
        options = { ...options, headers };
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 30000);
        try {
            const response = await fetch(url, { ...options, signal: controller.signal });
            // Keep the timeout active until the body has finished downloading.
            const data = await response.json();
            if (response.ok) offline?.noteConfirmed();
            return { ok: response.ok, status: response.status, json: async () => data };
        } catch (error) { throw (await offline?.translate(error)) ?? error; }
        finally { clearTimeout(timer); }
    },

    scheduleAutoPush(delayMs, extraData = {}) {
        // Compatibility with older callers: each saved edit joins the same batch.
        if (this.isConfigured()) this.markLocalModified();
    },

    queueAutoPush() {
        // Re-arm an existing deadline; never create a repeating cycle.
        this.armAutoSync();
    },

    // Auto-sync runs AUTO_WINDOW_MS after the last saved edit, once every
    // editing/creating panel is closed. Opening a panel holds the countdown;
    // closing the last one restarts it from the full window.
    editingPanelOpen() {
        if (typeof document === 'undefined' || !document.querySelector) return false;
        // Phase 7.12: Multiselect counts as an open panel (its button is .active while selecting).
        // Phase 7.15: the calendar's multiselect holds the countdown too; closing it restarts the full window.
        return this.decisionOpen() || !!document.querySelector('.modal-overlay.open:not([data-sync-ignore]), #toggleSelectModeBtn.active, #calSelectBtn.active');
    },

    // Phase 7.12: switching pages (also between views of the same HTML file) restarts a running countdown from the full window.
    resetAutoWindow() {
        if (!this.isConfigured() || this.autoSyncDeadline() === null || this.editingPanelOpen()) return;
        localStorage.setItem(this.STORAGE_KEY_AUTO_DEADLINE, String(Date.now() + this.AUTO_WINDOW_MS));
        this.armAutoSync();
    },

    startAutoWindow() {
        if (!this.isConfigured()) return;
        if (this.editingPanelOpen()) { this.holdAutoWindow(); return; }
        localStorage.setItem(this.STORAGE_KEY_AUTO_DEADLINE, String(Date.now() + this.AUTO_WINDOW_MS));
        this.armAutoSync();
    },

    holdAutoWindow() {
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
        if (localStorage.getItem(this.STORAGE_KEY_AUTO_DEADLINE) !== null) {
            localStorage.removeItem(this.STORAGE_KEY_AUTO_DEADLINE);
            this.announceCountdown();
        }
    },

    panelsChanged() {
        const open = this.editingPanelOpen();
        if (open === this.panelWasOpen) return;
        this.panelWasOpen = open;
        if (!this.isConfigured()) return;
        if (open) this.holdAutoWindow();
        else if (this.isDirty()) this.startAutoWindow();
    },

    autoSyncDeadline() {
        const deadline = Number(localStorage.getItem(this.STORAGE_KEY_AUTO_DEADLINE));
        return Number.isFinite(deadline) && deadline > 0 ? deadline : null;
    },

    announceCountdown() {
        if (typeof window !== 'undefined' && typeof CustomEvent === 'function')
            window.dispatchEvent(new CustomEvent('taskitator-autosync-countdown'));
    },

    armAutoSync() {
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
        this.announceCountdown();
        const raw = localStorage.getItem(this.STORAGE_KEY_AUTO_DEADLINE);
        if (raw === null || !this.isConfigured() || this.needsInitialPull()) return;
        const deadline = Number(raw);
        if (!Number.isFinite(deadline)) {
            localStorage.removeItem(this.STORAGE_KEY_AUTO_DEADLINE);
            return;
        }
        const config = this.getConfig(), sessionId = this.sessionId;
        this.debounceTimer = setTimeout(() => {
            this.debounceTimer = null;
            if (this.sessionMatches(config, sessionId)) {
                this.runAutoSync(deadline).catch(err => this.notify('error', err.message));
            }
        }, Math.max(0, deadline - Date.now()));
    },

    cancelAutoWindow() {
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
        localStorage.removeItem(this.STORAGE_KEY_AUTO_DEADLINE);
        this.announceCountdown();
    },

    async runAutoSync(deadline) {
        const run = async () => {
            if (localStorage.getItem(this.STORAGE_KEY_AUTO_DEADLINE) !== String(deadline)) return;
            if (Date.now() < deadline) { this.armAutoSync(); return; }
            if (!this.isConfigured() || this.needsInitialPull()) return;
            // Offline: keep the batch queued. Reconnecting re-arms it.
            if (window.TaskitatorOffline?.active) return;
            // Consume this batch once. Failed attempts wait for manual sync or a
            // new saved edit, rather than retrying on a loop.
            this.cancelAutoWindow();
            if (this.isDirty()) return this.syncNow({ origin: 'auto' });
        };
        if (typeof navigator !== 'undefined' && navigator.locks?.request) {
            return navigator.locks.request(`taskitator-auto:${this.getConfig().username}`,
                { ifAvailable: true }, lock => lock ? run() : undefined);
        }
        return run();
    },

    flushIfDirty() {
        // Navigation and tab hiding preserve the deadline without an early upload.
        this.armAutoSync();
    },

    async forceImmediateSync(extraData = {}) {
        const result = await this.syncNow({ origin: 'manual', extraData });
        return Boolean(result?.success);
    },

    async syncNow({ origin = 'manual', extraData = {} } = {}) {
        if (this.syncInFlight) {
            if (origin === 'manual') this.manualRefreshRequested = true;
            return this.syncInFlight;
        }
        let config = this.getConfig();
        const sessionId = this.sessionId;
        const run = async () => {
            const recovered = await this.resumePasswordChange();
            if (!recovered.success) return recovered;
            if (this.getConfig().username !== config.username || sessionId !== localStorage.getItem(this.STORAGE_KEY_SESSION)) {
                return { success: false, reason: 'session_changed' };
            }
            config = this.getConfig();
            if (!this.isConfigured()) return { success: false, reason: 'unconfigured' };
            if (window.TaskitatorOffline?.active) return { success: false, reason: 'offline' };
            if (this.isDirty()) {
                const sent = await this.push(false, extraData);
                if (!sent.success || sent.pending || this.isDirty()) return sent;
            }
            if (!this.sessionMatches(config, sessionId)) return { success: false, reason: 'session_changed' };
            if (!this.isSafeToRefresh()) {
                this.pendingDownloadOrigin = this.manualRefreshRequested ? 'manual' : origin;
                this.manualRefreshRequested = false;
                localStorage.setItem(this.STORAGE_KEY_PENDING_DOWNLOAD, this.pendingDownloadOrigin);
                return { success: true, deferred: true };
            }
            const received = await this.pull();
            if (!this.sessionMatches(config, sessionId) || !received.success || this.isDirty()) return received;
            this.cancelAutoWindow();
            this.pendingDownloadOrigin = null;
            localStorage.removeItem(this.STORAGE_KEY_PENDING_DOWNLOAD);
            const refreshOrigin = this.manualRefreshRequested ? 'manual' : origin;
            this.manualRefreshRequested = false;
            if (refreshOrigin === 'page-load') {
                window.dispatchEvent(new CustomEvent('taskitator-page-load-synced'));
            } else if (refreshOrigin === 'manual' || this.autoRefreshEnabled()) {
                this.pendingPageRefresh = true;
                this.pendingRefreshOrigin = refreshOrigin;
            }
            return received;
        };
        this.syncInFlight = run();
        let result;
        try { result = await this.syncInFlight; }
        finally { this.syncInFlight = null; }
        if (!result?.success) this.manualRefreshRequested = false;
        this.maybeRefreshPage();
        return result;
    },

    registerRefreshGuard(guard) {
        this.refreshGuards.push(guard);
    },

    isSafeToRefresh() {
        if (this.refreshGuards.some(guard => !guard())) return false;
        if (document.visibilityState === 'hidden') return false;
        if (document.querySelector?.('.modal-overlay.open, dialog[open], .pro-modal-backdrop')) return false;
        const active = document.activeElement;
        return !active?.isContentEditable && !['INPUT', 'TEXTAREA', 'SELECT'].includes(active?.tagName);
    },

    autoRefreshEnabled() {
        try { return JSON.parse(localStorage.getItem(this.STORAGE_KEY_SETTINGS) || '{}').auto_page_refresh !== false; }
        catch { return true; }
    },

    maybeRefreshPage() {
        if (this.syncInFlight || this.isDirty() || !this.isSafeToRefresh()) return;
        this.pendingDownloadOrigin ||= localStorage.getItem(this.STORAGE_KEY_PENDING_DOWNLOAD);
        if (this.pendingDownloadOrigin) {
            const origin = this.pendingDownloadOrigin;
            this.pendingDownloadOrigin = null;
            localStorage.removeItem(this.STORAGE_KEY_PENDING_DOWNLOAD);
            this.syncNow({ origin }).catch(err => this.notify('error', err.message));
            return;
        }
        if (this.pendingPageRefresh) {
            this.pendingPageRefresh = false;
            if (this.pendingRefreshOrigin !== 'auto' || this.autoRefreshEnabled()) window.location.reload();
        }
    },

    async changePassword() {
        await window.TaskitatorAuth.manageAccount();
        return { success: true };
    },

    async resumePasswordChange() {
        // Legacy credential rotation was replaced by managed account security.
        return { success: true };
    },

    async fetchMrStudyRules() {
        localStorage.removeItem(this.STORAGE_KEY_MRSTUDY_RULES);
        return { linked: false, rules: [] };
    },

    async pull(onUpdateCallback = null, options = {}) {
        const recovered = await this.resumePasswordChange();
        if (!recovered.success) return recovered;
        const config = this.getConfig(), sessionId = this.sessionId;
        if (!this.isConfigured()) return { success: false, reason: 'unconfigured' };
        if (window.TaskitatorOffline?.active) return { success: false, reason: 'offline' };
        const initial = this.needsInitialPull();
        const revision = localStorage.getItem(this.STORAGE_KEY_REVISION);
        if (!this.sessionMatches(config, sessionId)) return { success: false, reason: 'session_changed' };
        if (options.expectedRevision !== undefined && options.expectedRevision !== revision) {
            return { success: false, error: 'Local edits changed. Review the conflict again.' };
        }
        if (!initial && this.isDirty() && !options.discardLocal) {
            const result = await this.push(false);
            return result.success ? { ...result, localPushed: true } : result;
        }
        this.notify('syncing');
        try {
            const data = await this.readCloud(config);
            if (!this.sessionMatches(config, sessionId)) return { success: false, reason: 'session_changed' };
            if (revision !== localStorage.getItem(this.STORAGE_KEY_REVISION)) {
                return { success: false, reason: 'local_changed', error: 'Local edits occurred during download. Try again.' };
            }
            if (options.expectedVersion !== undefined && options.expectedVersion !== data.version) {
                return this.reportConflict({ remote_version: data.version });
            }
            const seen = localStorage.getItem(this.STORAGE_KEY_REMOTE_VERSION);
            if (!options.discardLocal && seen !== null && data.version < Number(seen)) {
                return this.reportConflict({ remote_version: data.version, why: 'The cloud has an older copy than this device, for example after a backup was restored on another device.' });
            }
            const modified = localStorage.getItem(this.STORAGE_KEY_LAST_MODIFIED);
            const legacyLocalNewer = seen === null && modified && data.updated_at &&
                Date.parse(modified) > Date.parse(data.updated_at);
            if (!options.discardLocal && !data.empty && (this.isDirty() || legacyLocalNewer)) {
                localStorage.removeItem(this.STORAGE_KEY_INITIAL_PULL);
                this.hasUnsavedChanges = true;
                localStorage.setItem(this.STORAGE_KEY_DIRTY, 'true');
                return this.resolveConflict({ remote_version: data.version });
            }
            if (data.empty && !options.discardLocal) {
                this.rememberRemoteVersion(data.version);
                localStorage.removeItem(this.STORAGE_KEY_INITIAL_PULL);
                this.notify(this.isDirty() ? 'pending' : 'synced', { empty: true });
                if (this.isDirty()) this.armAutoSync();
                return { success: true, empty: true, pending: this.isDirty() };
            }
            const currentSettings = JSON.parse(localStorage.getItem(this.STORAGE_KEY_SETTINGS) || '{}');
            const updates = {
                taskitator_recurrence_state: JSON.stringify(data.recurrence_state || {series:[],history:[]}),
                [this.STORAGE_KEY_TASKS]: JSON.stringify(data.tasks || []),
                [this.STORAGE_KEY_PROJECTS]: JSON.stringify(data.projects || []),
                [this.STORAGE_KEY_SETTINGS]: JSON.stringify({ ...window.TaskitatorAuth.cleanSettings(data.settings || currentSettings),
                    worker_username: config.username,
                    last_synced: data.saved_at || data.updated_at || new Date().toISOString() }),
                [this.STORAGE_KEY_LEDGER]: JSON.stringify(data.completed_audit_ledger || []),
                [this.STORAGE_KEY_SAVED_CRITERIA]: JSON.stringify(data.saved_criteria || []),
                [this.STORAGE_KEY_REMOTE_VERSION]: String(data.version),
                [this.STORAGE_KEY_REVISION]: crypto.randomUUID(),
                [this.STORAGE_KEY_DIRTY]: 'false'
            };
            let breakRecords = data.today_breaks || {};
            if (Array.isArray(breakRecords)) {
                const records = {};
                const hour = Number(data.settings?.day_start_hour) || 0;
                const saved = Date.parse(data.updated_at);
                const fallbackDate = Number.isFinite(saved) ? new Date(saved + (3 - hour) * 3600000).toISOString().slice(0, 10) : null;
                for (const b of breakRecords) {
                    const date = b?.date || fallbackDate;
                    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
                    records[date] ||= { date, locked: true, window_started_at: null, breaks: [] };
                    records[date].breaks.push(b);
                }
                breakRecords = records;
            }
            updates[this.STORAGE_KEY_BREAKS] = JSON.stringify(breakRecords);
            if (data.last_login) updates[this.STORAGE_KEY_LAST_LOGIN] = data.last_login;
            const before = new Map(Object.keys(updates).map(key => [key, localStorage.getItem(key)]));
            try {
                for (const [key, value] of Object.entries(updates)) localStorage.setItem(key, value);
            } catch (err) {
                // Restore the previous account copy if browser storage fills midway.
                for (const key of Object.keys(updates)) localStorage.removeItem(key);
                for (const [key, value] of before) if (value !== null) localStorage.setItem(key, value);
                throw err;
            }
            await window.TaskitatorMerge?.saveBase(config.username, data.version,
                { ...data, settings: window.TaskitatorAuth.cleanSettings(data.settings || {}) });
            localStorage.removeItem(this.STORAGE_KEY_INITIAL_PULL);
            localStorage.removeItem(this.STORAGE_KEY_VERSION_PENDING);
            this.hasUnsavedChanges = false;
            this.cancelAutoWindow();
            this.notify('synced', { timestamp: data.updated_at });
            window.dispatchEvent(new CustomEvent('taskitator-saved-criteria-updated'));
            if (onUpdateCallback) onUpdateCallback();
            return { success: true, data };
        } catch (err) {
            if (!this.sessionMatches(config, sessionId)) return { success: false, reason: 'session_changed' };
            if (err?.offline) return { success: false, reason: 'offline' };
            this.notify('error', err.message);
            return { success: false, error: err.message };
        }
    },

    // Merge this device's edits with the cloud copy field by field. Only items changed
    // differently on both sides reach the user; anything that cannot be merged safely
    // (no base copy, older cloud revision, repeated races) falls back to the copy chooser.
    async resolveConflict(info = {}, attempt = 0) {
        const merge = window.TaskitatorMerge;
        const fallback = () => this.reportConflict(info);
        if (attempt === 0 && this.mergeInFlight) {
            return { success: false, conflict: true, deferred: true, error: 'A merge is already waiting for your decision.' };
        }
        if (!merge || attempt >= 3) return fallback();
        const config = this.getConfig(), sessionId = this.sessionId;
        const top = attempt === 0;
        if (top) { this.mergeInFlight = true; this.mergeAttempt = 0; }
        try {
            const base = await merge.loadBase(config.username);
            if (!base) return fallback();
            const remote = await this.readCloud(config);
            if (!this.sessionMatches(config, sessionId)) return { success: false, reason: 'session_changed' };
            if (remote.empty || !Array.isArray(remote.tasks) || base.version > remote.version) return fallback();
            let revision = localStorage.getItem(this.STORAGE_KEY_REVISION);
            let local = this.getPayload();
            let choices = {}, asked = 0;
            // Phase 6.2: edits saved on this device while the panel was open are not an error. Re-read this
            // device's copy and merge again with the picks already made; only new clashes are asked about.
            for (let round = 0; ; round++) {
                const pass = merge.merge3(base, local, remote, choices);
                if (pass.unresolved.length) {
                    this.notify('conflict', { ...info, merge: true });
                    asked += pass.unresolved.length;
                    const picked = await merge.askUser(pass.unresolved, {
                        local: localStorage.getItem(this.STORAGE_KEY_LAST_MODIFIED), remote: remote.updated_at });
                    if (!picked) return { success: false, conflict: true, deferred: true, error: 'Conflicts are waiting for your decision on this device.' };
                    if (!this.sessionMatches(config, sessionId)) return { success: false, reason: 'session_changed' };
                    choices = { ...choices, ...picked };
                }
                const current = localStorage.getItem(this.STORAGE_KEY_REVISION);
                if (current === revision) break;
                if (round >= 3) return { success: false, error: 'This device kept changing during the merge. Sync again in a moment.' };
                revision = current;
                local = this.getPayload();
            }
            const { merged } = merge.merge3(base, local, remote, choices);
            const settings = JSON.parse(localStorage.getItem(this.STORAGE_KEY_SETTINGS) || '{}');
            const updates = {
                [this.STORAGE_KEY_TASKS]: JSON.stringify(merged.tasks),
                [this.STORAGE_KEY_PROJECTS]: JSON.stringify(merged.projects),
                [this.STORAGE_KEY_SETTINGS]: JSON.stringify({ ...settings, ...merged.settings }),
                [this.STORAGE_KEY_LEDGER]: JSON.stringify(merged.completed_audit_ledger),
                [this.STORAGE_KEY_SAVED_CRITERIA]: JSON.stringify(merged.saved_criteria || []),
                taskitator_recurrence_state: JSON.stringify(merged.recurrence_state || { series: [], history: [] })
            };
            for (const [key, value] of Object.entries(updates)) localStorage.setItem(key, value);
            this.rememberRemoteVersion(remote.version);
            localStorage.removeItem(this.STORAGE_KEY_INITIAL_PULL);
            localStorage.setItem(this.STORAGE_KEY_REVISION, crypto.randomUUID());
            this.hasUnsavedChanges = true;
            localStorage.setItem(this.STORAGE_KEY_DIRTY, 'true');
            window.dispatchEvent(new CustomEvent('taskitator-merged', { detail: { conflicts: asked } }));
            this.mergeAttempt = attempt + 1;
            const result = await this.performPush(false);
            if (result.success && !result.pending) this.pendingPageRefresh = true;
            return result;
        } catch (err) {
            if (err?.offline) return { success: false, reason: 'offline' };
            this.notify('error', err.message);
            return { success: false, error: err.message };
        } finally {
            if (top) this.mergeInFlight = false;
        }
    },

    // Plain-language reason for one refused task (Phase 6.2).
    plainReason(r = {}) {
        if (r.code === 'SHIELD_REQUIRED') return 'Protected by a shield. Changing it needs Emergency Bypass.';
        if (r.code === 'REQUIREMENTS_LOCKED' || r.code === 'PROOF_REQUIRED') return 'AI-checked task. Changing it needs proof or Emergency Bypass.';
        return r.message || 'This change is not allowed right now.';
    },

    // The server refused only some protected items. Put just those (and the ancestors that moved them)
    // back to the cloud copy; every other local edit and merge choice stays and is pushed again.
    // Phase 6.2: works even if this device changed during the upload (only the refused tasks are touched),
    // restores their protected reference files too, and tells the user in a plain warning toast.
    // Phase 6.2.1: the same set of tasks put back twice within 10 minutes means something on this device keeps
    // changing them again. Stop reverting automatically (the blocked panel explains) instead of looping.
    revertLooping(ids) {
        try {
            const sig = [...ids].sort().join('|'), now = Date.now();
            const log = JSON.parse(localStorage.getItem('taskitator_revert_log') || '{}');
            const prior = log.sig === sig && now - (log.at || 0) < 600000 ? (log.count || 0) : 0;
            localStorage.setItem('taskitator_revert_log', JSON.stringify({ sig, at: now, count: prior + 1 }));
            return prior >= 1;
        } catch { return false; }
    },

    async revertRejected(rejected, config, sessionId, { manual = false } = {}) {
        try {
            if (!manual && this.revertLooping(rejected.map(r => r.id))) return false;
            const remote = await this.readCloud(config);
            if (!this.sessionMatches(config, sessionId) || remote.empty || !Array.isArray(remote.tasks)) return false;
            const tasks = JSON.parse(localStorage.getItem(this.STORAGE_KEY_TASKS) || '[]');
            const result = TaskitatorRevert.apply(tasks, remote.tasks, rejected);
            if (!result.changed.length) return false;
            localStorage.setItem(this.STORAGE_KEY_TASKS, JSON.stringify(result.tasks));
            const cloudRefs = remote.recurrence_state?.reference_files || {};
            const state = JSON.parse(localStorage.getItem('taskitator_recurrence_state') || 'null');
            if (state && typeof state === 'object') {
                let touched = false;
                const refs = { ...(state.reference_files || {}) };
                for (const { id } of result.changed) {
                    const ref = remote.tasks.find(t => t.id === id)?.reference_id;
                    if (!ref || JSON.stringify(refs[ref] ?? null) === JSON.stringify(cloudRefs[ref] ?? null)) continue;
                    if (cloudRefs[ref] === undefined) delete refs[ref]; else refs[ref] = JSON.parse(JSON.stringify(cloudRefs[ref]));
                    touched = true;
                }
                if (touched) localStorage.setItem('taskitator_recurrence_state', JSON.stringify({ ...state, reference_files: refs }));
            }
            localStorage.setItem(this.STORAGE_KEY_REVISION, crypto.randomUUID());
            localStorage.setItem(this.STORAGE_KEY_DIRTY, 'true');
            this.hasUnsavedChanges = true;
            const detail = { reverted: result.changed, reasons: rejected.map(r => r.message) };
            this.notify('reverted', detail);
            window.dispatchEvent(new CustomEvent('taskitator-reverted', { detail }));
            window.dispatchEvent(new CustomEvent('taskitator-merged', { detail: { conflicts: 0, reverted: result.changed.length } }));
            const tr = window.TaskitatorMerge?.tr || (k => k);
            const shown = result.changed.slice(0, 3).map(t => `"${t.title}"`).join(', ');
            const names = result.changed.length > 3 ? tr('{names} and {n} more', { names: shown, n: result.changed.length - 3 }) : shown;
            const reasons = [...new Set(rejected.map(r => tr(this.plainReason(r))))].join(' ');
            const msg = tr('Not saved: {names}. {reasons} These tasks were put back to the cloud version. Your other changes are kept.', { names, reasons });
            if (window.TaskitatorToast?.show) window.TaskitatorToast.show(msg, { type: 'warning', duration: 12000 });
            else this.notify('error', msg);
            return true;
        } catch (err) {
            return false;
        }
    },

    reportConflict(data = {}) {
        const detail = { ...data, conflict: true,
            error: data.error || 'This device and the cloud have different changes. Choose which version to keep.' };
        this.notify('conflict', detail);
        this.notify('error', detail.error);
        if (typeof document.createElement === 'function' && document.body) {
            this.openConflictDialog({ why: data.why }).catch(err => this.notify('error', err.message));
        }
        return { success: false, conflict: true, error: detail.error, data: detail };
    },

    // Protected tasks were refused and could not be put back automatically. Never offers
    // "keep this device's copy" (it would be refused again).
    reportBlocked(data = {}) {
        // Phase 7.9: name the tasks and the reason in the persistent error, not only inside the panel.
        let error = 'Some changes to protected tasks are blocked. Nothing from this device was uploaded yet.';
        try {
            const list = Array.isArray(data.rejected) ? data.rejected : [];
            const tasks = JSON.parse(localStorage.getItem(this.STORAGE_KEY_TASKS) || '[]');
            const names = [...new Set(list.map(r => tasks.find(t => t.id === r.id)?.title).filter(Boolean))].slice(0, 3).map(n => `"${n}"`).join(', ');
            const why = list.length ? this.plainReason(list[0]) : (data.error || '');
            if (names || why) error = `Sync blocked${names ? ': ' + names : ''}. ${why} Nothing from this device was uploaded yet.`.replace(/\s+/g, ' ');
        } catch {}
        this.lastBlocked = { at: Date.now(), code: data.code || null, rejected: Array.isArray(data.rejected) ? data.rejected : [], error };
        this.notify('error', error);
        if (typeof document.createElement === 'function' && document.body) {
            try { this.openBlockedDialog(data); } catch (err) { this.notify('error', err.message); }
        }
        return { success: false, blocked: true, code: data.code, rejected: Array.isArray(data.rejected) ? data.rejected : [], error };
    },

    openBlockedDialog(data = {}) {
        const M = window.TaskitatorMerge;
        if (this.blockedDialogOpen || !M?.shell) return;
        this.blockedDialogOpen = true;
        const tr = M.tr, config = this.getConfig(), sessionId = this.sessionId;
        let rejected = Array.isArray(data.rejected) && data.rejected.length ? data.rejected : [];
        let busy = false;
        const done = () => { ui.remove(); this.blockedDialogOpen = false; };
        const ui = M.shell({ id: 'taskitatorBlockedPanel', tone: 'danger', title: tr('Some changes are blocked'),
            intro: tr('The cloud refused some changes, so nothing from this device was uploaded yet.'),
            onClose: () => { if (!busy) done(); } });
        const tasks = JSON.parse(localStorage.getItem(this.STORAGE_KEY_TASKS) || '[]');
        const ul = document.createElement('ul');
        ul.className = 'sync-diff-list';
        const rows = rejected.length ? rejected : [{ code: data.code, message: data.error }];
        for (const r of rows.slice(0, 20)) {
            const li = document.createElement('li');
            li.className = 'sync-diff-row';
            li.dataset.kind = 'blocked';
            const title = r.id != null ? (tasks.find(t => t.id === r.id)?.title || tr('Untitled task')) : '';
            if (title) {
                const name = document.createElement('span');
                name.className = 'sync-diff-name'; name.setAttribute('translate', 'no'); name.textContent = '🔒 ' + title;
                li.append(name);
            }
            const why = document.createElement('span');
            why.className = 'sync-diff-kind'; why.textContent = tr(this.plainReason(r));
            li.append(why);
            ul.append(li);
        }
        ui.body.append(ul);
        const help = document.createElement('p');
        help.className = 'sync-why';
        const bonusOnly = rows.length > 0 && rows.every(r => r.code === 'BONUS_RULES');
        help.textContent = bonusOnly
            ? tr('These tasks break a Bonus rule that Emergency Bypass does not lift. Put them back to the cloud version, then change them again.')
            : tr('To keep these changes, turn on Emergency Bypass, then tap Try again. Otherwise, put these tasks back to the cloud version.');
        ui.body.append(help);
        const extra = document.createElement('div');
        extra.className = 'sync-secondary';
        const retry = document.createElement('button');
        retry.type = 'button'; retry.className = 'icon-btn'; retry.textContent = tr('Try again');
        extra.append(retry);
        const trigger = document.getElementById('emergencyTriggerBtn') || document.getElementById('plansBypassBtn');
        if (trigger) {
            const bypass = document.createElement('button');
            bypass.type = 'button'; bypass.className = 'icon-btn btn-warning'; bypass.textContent = tr('Emergency bypass');
            bypass.addEventListener('click', () => { if (!busy) trigger.click(); });
            extra.append(bypass);
        }
        ui.body.append(extra);
        const later = document.createElement('button');
        later.type = 'button'; later.className = 'icon-btn confirm-cancel'; later.textContent = tr('Decide later');
        const undo = document.createElement('button');
        undo.type = 'button';
        undo.className = 'icon-btn confirm-ok ' + (rejected.length ? 'btn-primary' : 'btn-danger');
        undo.textContent = rejected.length ? tr('Put them back and sync') : tr('Use the cloud version');
        ui.actions.append(later, undo);
        later.addEventListener('click', () => { if (!busy) done(); });
        const run = async action => {
            if (busy) return;
            busy = true; retry.disabled = undo.disabled = true;
            ui.setStatus(tr('Working…'), 'info');
            try {
                if (!this.sessionMatches(config, sessionId)) { ui.setStatus(tr('You signed in to another account in a different tab. Reload this page.'), 'error'); return; }
                let result;
                if (action === 'undo' && rejected.length) {
                    const ok = await this.revertRejected(rejected, config, sessionId, { manual: true });
                    result = ok ? await this.performPush(false) : { success: false, error: tr('Could not reach the cloud. Check your connection and try again.') };
                } else if (action === 'undo') {
                    const remote = await this.readCloud(config);
                    result = await this.pull(null, { discardLocal: true, expectedVersion: remote.version,
                        expectedRevision: localStorage.getItem(this.STORAGE_KEY_REVISION) });
                } else result = await this.performPush(false);
                if (result?.blocked) {
                    if (result.rejected?.length) rejected = result.rejected;
                    ui.setStatus(tr('Still blocked. Turn on Emergency Bypass first, or put these tasks back to the cloud version.'), 'error');
                    return;
                }
                if (result?.success) { done(); window.TaskitatorToast?.show?.(tr('Sync fixed.'), { type: 'success' }); return; }
                ui.setStatus(result?.reason === 'offline' ? tr("You're offline. Connect to the internet, then try again.") : (result?.error || tr('Something went wrong. Try again.')), 'error');
            } catch (err) {
                ui.setStatus(err.offline ? tr("You're offline. Connect to the internet, then try again.") : err.message, 'error');
            } finally {
                busy = false; retry.disabled = undo.disabled = false;
            }
        };
        retry.addEventListener('click', () => run('retry'));
        undo.addEventListener('click', () => run('undo'));
        ui.open();
    },

    // Whole-copy chooser, used only when a field-by-field merge is not possible.
    async openConflictDialog(info = {}) {
        const M = window.TaskitatorMerge;
        if (this.conflictDialogOpen || !M?.shell) return;
        this.conflictDialogOpen = true;
        const tr = M.tr, config = this.getConfig(), sessionId = this.sessionId;
        let remote = null, local = null, pick = null, busy = false, ui = null;
        const done = () => { ui?.remove(); this.conflictDialogOpen = false; };
        try {
            ui = M.shell({ id: 'taskitatorCopyChooser', tone: 'warning', title: tr("This device and the cloud don't match"),
                intro: tr('Changes were saved here and on another device, and they could not be combined automatically. Nothing has been lost. Pick which version to keep.'),
                onClose: () => { if (!busy) done(); } });
            if (info.why) { const why = document.createElement('p'); why.className = 'sync-why'; why.textContent = tr(info.why); ui.body.append(why); }
            const diffBox = document.createElement('div');
            ui.body.append(diffBox);
            const options = document.createElement('div');
            options.className = 'sync-options sync-options-stack';
            const apply = document.createElement('button');
            apply.type = 'button'; apply.className = 'icon-btn confirm-ok btn-danger'; apply.textContent = tr('Choose a version');
            apply.disabled = true;
            const tiles = {};
            for (const [mode, head, text] of [
                ['local', tr("Keep this device's version"), tr("The cloud copy is replaced with this device's copy. Protected tasks that break their rules keep the cloud version.")],
                ['cloud', tr('Use the cloud version'), tr('Changes that exist only on this device are discarded.')]]) {
                const b = document.createElement('button');
                b.type = 'button'; b.className = 'sync-option'; b.dataset.side = mode === 'local' ? 'mine' : 'theirs';
                b.setAttribute('aria-pressed', 'false');
                const h = document.createElement('span'); h.className = 'sync-option-head'; h.textContent = head;
                const v = document.createElement('span'); v.className = 'sync-option-value'; v.textContent = text;
                b.append(h, v);
                b.addEventListener('click', () => {
                    if (busy) return;
                    pick = mode;
                    for (const [m, t] of Object.entries(tiles)) t.setAttribute('aria-pressed', String(m === mode));
                    apply.disabled = false;
                    apply.textContent = mode === 'local' ? tr("Keep this device's version") : tr('Use the cloud version');
                });
                tiles[mode] = b; options.append(b);
            }
            ui.body.append(options);
            const backup = document.createElement('details');
            backup.className = 'sync-backup';
            const summary = document.createElement('summary');
            summary.textContent = tr('Save a backup first (optional)');
            backup.append(summary);
            const downloadBackup = (snapshot, label) => {
                const settings = { ...(snapshot?.settings || {}) };
                delete settings.worker_passkey;
                delete settings.gemini_api_key;
                const data = {
                    export_date: new Date().toISOString(),
                    taskitator_recurrence_state: snapshot?.recurrence_state || {series:[],history:[]},
                    taskitator_tasks: snapshot?.tasks || [],
                    taskitator_projects: snapshot?.projects || [],
                    taskitator_settings: window.TaskitatorAuth.cleanSettings(settings),
                    taskitator_daily_breaks: snapshot?.today_breaks || {},
                    taskitator_audit_ledger: snapshot?.completed_audit_ledger || [],
                    taskitator_saved_criteria: snapshot?.saved_criteria || []
                };
                const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
                const link = document.createElement('a'); link.href = url; link.download = `taskitator-${label}-backup.json`;
                document.body.appendChild(link); link.click(); link.remove();
                setTimeout(() => URL.revokeObjectURL(url), 30000);
            };
            const row = document.createElement('div');
            row.className = 'sync-secondary';
            for (const [label, side] of [[tr("This device's copy"), 'device'], [tr('Cloud copy'), 'cloud']]) {
                const b = document.createElement('button');
                b.type = 'button'; b.className = 'icon-btn'; b.textContent = label;
                b.addEventListener('click', () => downloadBackup(side === 'device' ? local : remote, side));
                row.append(b);
            }
            backup.append(row);
            ui.body.append(backup);
            const later = document.createElement('button');
            later.type = 'button'; later.className = 'icon-btn confirm-cancel'; later.textContent = tr('Decide later');
            later.addEventListener('click', () => { if (!busy) done(); });
            ui.actions.append(later, apply);
            const signedOut = tr('You signed in to another account in a different tab. Reload this page.');
            // Reads both copies and redraws the difference list. Safe to call again at any time.
            const load = async () => {
                ui.setStatus(tr('Loading both copies…'), 'info');
                remote = await this.readCloud(config);
                if (!this.sessionMatches(config, sessionId)) { ui.setStatus(signedOut, 'error'); apply.disabled = true; return false; }
                local = this.getPayload();
                let base = await M.loadBase(config.username);
                if (base && (remote.empty || base.version > remote.version)) base = null;
                M.renderDiff(diffBox, M.diff(base, local, remote.empty ? { tasks: [], projects: [], settings: {} } : remote));
                ui.setStatus('', 'info');
                return true;
            };
            const choose = async () => {
                if (busy || !pick) return;
                busy = true; apply.disabled = true;
                ui.setStatus(tr('Saving your choice…'), 'info');
                const run = async () => {
                    if (!this.sessionMatches(config, sessionId)) return { success: false, error: signedOut };
                    // The cloud changed since the list was drawn: show the new list instead of failing.
                    const fresh = await this.readCloud(config);
                    if (fresh.version !== remote.version) return { success: false, changed: true };
                    // Edits saved on this device while the panel was open are part of "this device's version".
                    const revision = localStorage.getItem(this.STORAGE_KEY_REVISION);
                    if (pick === 'cloud') return this.pull(null, { discardLocal: true, expectedVersion: fresh.version, expectedRevision: revision });
                    this.rememberRemoteVersion(fresh.version);
                    localStorage.removeItem(this.STORAGE_KEY_INITIAL_PULL);
                    this.hasUnsavedChanges = true;
                    localStorage.setItem(this.STORAGE_KEY_DIRTY, 'true');
                    return this.performPush(false);
                };
                const pending = this.pushQueue.then(run, run);
                this.pushQueue = pending.catch(() => {});
                try {
                    const result = await pending;
                    if (result?.success) {
                        done();
                        window.TaskitatorToast?.show?.(tr('Sync fixed. Your choice was saved.'), { type: 'success' });
                        return;
                    }
                    if (result?.blocked) { done(); return; } // the blocked panel explains what happened
                    if (result?.changed || result?.conflict || result?.reason === 'local_changed') {
                        await load();
                        ui.setStatus(tr('Something changed while this was open. The list is updated. Check it and choose again.'), 'warning');
                        return;
                    }
                    ui.setStatus(result?.reason === 'offline' ? tr("You're offline. Connect to the internet, then try again.")
                        : (result?.error || tr('Something went wrong. Try again.')), 'error');
                } catch (err) {
                    ui.setStatus(err?.offline ? tr("You're offline. Connect to the internet, then try again.") : err.message, 'error');
                } finally {
                    busy = false;
                    if (ui.dialog.isConnected) apply.disabled = !pick;
                }
            };
            apply.addEventListener('click', choose);
            ui.open();
            await load();
        } catch (err) {
            if (ui?.dialog?.isConnected) ui.setStatus(err?.offline ? tr("You're offline. Connect to the internet, then try again.") : err.message, 'error');
            else this.conflictDialogOpen = false;
            throw err;
        }
    },

    async logout() {
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
        this.archiveLocalAccount();
        await window.TaskitatorAuth.signOut();
        this.clearLocalAccount();
        this.pendingPageRefresh = false;
        this.pendingDownloadOrigin = null;
        this.hasUnsavedChanges = false;
        this.sessionId = crypto.randomUUID();
        localStorage.setItem(this.STORAGE_KEY_SESSION, this.sessionId);
        this.notify('unconfigured');
        return true;
    }
};

SyncEngine.initializeSession();

// Centralized Authentication Gatekeeper (Clean Path Guard)
(function enforceAuthenticationGuard() {
    const cleanPath = window.location.pathname.split('/').pop().toLowerCase();
    const isLoginPage = cleanPath === 'login.html';
    const isConfigured = SyncEngine.isConfigured() && !SyncEngine.needsInitialPull();

    if (!SyncEngine.isConfigured() && !isLoginPage && !document.documentElement?.classList?.contains('auth-pending')) {
        window.location.replace('login.html');

    }
})();

window.SyncEngine = SyncEngine;

// No polling loop. Events only restore an existing change-triggered deadline
// or finish a download/reload deferred by an unfinished form.
window.addEventListener('taskitator-auth-ready', () => {
    if (window.location.pathname.split('/').pop().toLowerCase() === 'login.html') return;
    SyncEngine.armAutoSync();
    SyncEngine.maybeRefreshPage();
    if (typeof MutationObserver !== 'undefined' && document.body) {
        const observer = new MutationObserver(() => SyncEngine.maybeRefreshPage());
        observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class', 'open'] });
    }
});
const resumePendingWork = () => {
    SyncEngine.armAutoSync();
    SyncEngine.maybeRefreshPage();
};
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') resumePendingWork();
});
// Hold auto-sync while any editing/creating panel is open; restart the
// countdown when the last one closes.
if (typeof MutationObserver === 'function' && typeof document !== 'undefined') {
    const watchPanels = () => new MutationObserver(() => SyncEngine.panelsChanged())
        .observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'] });
    if (document.body) watchPanels(); else document.addEventListener('DOMContentLoaded', watchPanels, { once: true });
}
// A full page load (another HTML file) also restarts a countdown that is still running; one already due is left to fire.
document.addEventListener('DOMContentLoaded', () => { const d = SyncEngine.autoSyncDeadline(); if (d !== null && d > Date.now()) SyncEngine.resetAutoWindow(); }, { once: true });
for (const ev of ['hashchange', 'taskitator-view-changed']) window.addEventListener(ev, () => SyncEngine.resetAutoWindow());
window.addEventListener('focus', resumePendingWork);
window.addEventListener('online', resumePendingWork);
window.addEventListener('taskitator-refresh-safe', () => SyncEngine.maybeRefreshPage());
document.addEventListener('focusout', () => setTimeout(() => SyncEngine.maybeRefreshPage(), 0));
document.addEventListener('click', () => setTimeout(() => SyncEngine.maybeRefreshPage(), 0));
window.addEventListener('storage', event => {
    if (event.key === SyncEngine.STORAGE_KEY_SESSION && event.newValue !== SyncEngine.sessionId) {
        if (SyncEngine.debounceTimer) clearTimeout(SyncEngine.debounceTimer);
        window.location.reload();
    } else if (event.key === SyncEngine.STORAGE_KEY_AUTO_DEADLINE) {
        SyncEngine.armAutoSync();
    } else if (event.key === SyncEngine.STORAGE_KEY_DIRTY) {
        SyncEngine.hasUnsavedChanges = event.newValue === 'true';
    }
});

// <<< MODULE_END: sync-engine.js >>>
// <<< MODULE_START: deletion-client.js >>>
(function () {
    'use strict';
    const byId = id => document.getElementById(id);
    let proofId = null, verified = false, busy = false;
    let deletionOwner = null;
    const RECEIPT_KEY = 'taskitator_deletion_receipt';
    function feedback(message) { byId('accountDeletionFeedback').textContent = message; }
    function update() {
        byId('confirmAccountDeletionBtn').disabled = busy || !verified ||
            !byId('deletionBlockerDisabled').checked || byId('deletionPhrase').value !== 'Macrodroid disabled';
        byId('verifyDeletionPasswordBtn').disabled = busy;
        byId('verifyDeletionGoogleBtn').disabled = busy;
        byId('cancelAccountDeletionBtn').disabled = busy;
    }
    async function cleanLocal(user) {
        let complete = true;
        try {
            if (window.ExemplarStore?.deleteAccountFiles) complete = await window.ExemplarStore.deleteAccountFiles(user);
        } catch { complete = false; }
        try { if (window.TaskitatorTestLab && !await window.TaskitatorTestLab.clear(user)) complete = false; } catch { complete = false; }
        // Audit F09: the merge base snapshot (tasks, settings, audit ledger) lives in IndexedDB.
        try {
            if (window.TaskitatorMerge && !await window.TaskitatorMerge.clearBase(user)) complete = false;
        } catch { complete = false; }
        try {
            if (localStorage.getItem('taskitator_local_owner') === user) {
                window.SyncEngine?.clearLocalAccount();
                localStorage.removeItem('taskitator_session_id');
            }
            for (const key of Object.keys(localStorage)) {
                const safe = key === 'taskitator_account_cache_v2:'+encodeURIComponent(user) ||
                    key === 'taskitator_account_recovery_v1:'+encodeURIComponent(user);
                let legacy = false;
                if (key.startsWith('taskitator_account_cache:')) {
                    const tail = key.slice('taskitator_account_cache:'.length);
                    legacy = tail.slice(0,tail.lastIndexOf(':')) === user;
                }
                if (safe || legacy) localStorage.removeItem(key);
            }
            const raw = localStorage.getItem('taskitator_unclaimed_backup');
            if (raw) {
                try {
                    const snapshot = JSON.parse(raw), settings = JSON.parse(snapshot.taskitator_settings || '{}');
                    if (settings.worker_username === user) localStorage.removeItem('taskitator_unclaimed_backup');
                    else if (!settings.worker_username) complete = false;
                } catch { complete = false; }
            }
            if (localStorage.getItem('taskitator_legacy_local_owner') === user) localStorage.removeItem('taskitator_legacy_local_owner');
            if (localStorage.getItem('taskitator_exemplar_legacy_owner') === user) localStorage.setItem('taskitator_exemplar_legacy_owner','__deleted__');
        } catch { complete = false; }
        sessionStorage.setItem('taskitator_deletion_local_cleanup', complete ? 'complete' : 'incomplete');
        return complete;
    }
    async function start(method) {
        verified = false; proofId = null;
        const data = await window.TaskitatorAuth.api('/auth/verification/start',{
            method:'POST',body:JSON.stringify({method})});
        proofId = data.verification_id;
        sessionStorage.setItem('taskitator_deletion_verification',proofId);
        return data;
    }
    async function password() {
        if (busy) return;
        busy = true; update();
        const input = byId('deletionPassword');
        try {
            if (!input.value) throw new Error('Enter your current sign-in password.');
            feedback('Verifying with Clerk…');
            await start('password');
            // Password goes directly to Clerk's SDK, never to Taskitator's Worker.
            await window.Clerk.session.startVerification({level:'first_factor'});
            const result = await window.Clerk.session.attemptFirstFactorVerification({strategy:'password',password:input.value});
            if (result.status !== 'complete') throw new Error('Password verification did not complete.');
            await window.TaskitatorAuth.token(true);
            await window.TaskitatorAuth.api('/auth/verification/password',{
                method:'POST',freshToken:true,body:JSON.stringify({verification_id:proofId})});
            verified = true; feedback('Identity verified. Check the blocker confirmation and manually type the phrase. Verification expires after five minutes.');
        } catch (error) { verified = false; feedback(error.message || 'Verification failed. Try again.'); }
        finally { input.value = ''; busy = false; update(); }
    }
    function googleAuthorizationUrl(value) {
        let url;
        try {
            if (typeof value !== 'string' || !value.trim()) throw new Error();
            url = new URL(value);
            if (url.origin !== 'https://accounts.google.com' || url.pathname !== '/o/oauth2/v2/auth' ||
                url.username || url.password || url.hash) throw new Error();
        } catch {
            throw new Error('Google confirmation URL is missing or invalid. Check the Worker Google OAuth settings in pro/verification-setup.html, then retry or cancel.');
        }
        return url.href;
    }
    async function google() {
        if (busy) return;
        busy = true; update();
        try {
            const result = await start('google');
            const authorizationUrl = googleAuthorizationUrl(result.authorization_url);
            location.assign(authorizationUrl);
        } catch (error) { feedback(error.message); busy = false; update(); }
    }
    async function confirmDeletion() {
        if (busy || !verified || !byId('deletionBlockerDisabled').checked || byId('deletionPhrase').value !== 'Macrodroid disabled') return;
        busy = true; update();
        const account = window.TaskitatorAuth.account;
        deletionOwner = account.user;
        try {
            // Confirm with the server again immediately before the irreversible step.
            const proof = await window.TaskitatorAuth.api('/auth/verification/status',{
                method:'POST',body:JSON.stringify({verification_id:proofId})});
            if (!proof.verified) throw new Error('Verification expired. Verify again before deleting.');
            const receipt = Array.from(crypto.getRandomValues(new Uint8Array(32)), b=>b.toString(16).padStart(2,'0')).join('');
            // Retain the receipt BEFORE the request, including when its response is lost.
            sessionStorage.setItem(RECEIPT_KEY,receipt);
            feedback('Submitting permanent deletion…');
            const result = await window.TaskitatorAuth.api('/auth/account',{
                method:'DELETE',body:JSON.stringify({verification_id:proofId,receipt,
                    blocker_disabled:true,phrase:byId('deletionPhrase').value})});
            if (!result.accepted) throw new Error('Deletion was not accepted.');
            sessionStorage.setItem(RECEIPT_KEY,result.receipt || receipt);
            window.TaskitatorDeletionAccepted = true;
            if (window.SyncEngine?.debounceTimer) clearTimeout(window.SyncEngine.debounceTimer);
            await cleanLocal(account.user);
            window.TaskitatorAuth.account = null;
            location.replace('settings.html?view=deletion-status');
        } catch (error) {
            // A timeout may have occurred after acceptance. Keep the receipt and let
            // the status endpoint establish the result rather than resubmitting blind.
            feedback(error.message+' If the request timed out, use Check deletion status before trying again.');
            const button = byId('checkAccountDeletionStatusBtn'); button.hidden = false;
            if (error.status === 403) verified = false;
            busy = false; update();
        }
    }
    function open() {
        if (busy) return;
        verified = false; proofId = null;
        byId('deletionPhrase').value = ''; byId('deletionBlockerDisabled').checked = false;
        byId('deletionPassword').value = '';
        byId('checkAccountDeletionStatusBtn').hidden = true;
        feedback('Nothing has been deleted. Verify your identity, then confirm.');
        byId('deletionPassword').disabled = window.Clerk.user?.passwordEnabled === false;
        byId('accountDeletionDialog').showModal(); update();
    }
    window.TaskitatorAccountDeletion = {cleanLocal};
    window.addEventListener('taskitator-auth-ready', async () => {
        if (!byId('accountDeletionDialog')) return;
        byId('openAccountDeletionBtn').addEventListener('click',open);
        byId('cancelAccountDeletionBtn').addEventListener('click',()=>{ if (!busy) byId('accountDeletionDialog').close(); });
        byId('accountDeletionDialog').addEventListener('cancel',event=>{ if (busy) event.preventDefault(); });
        byId('verifyDeletionPasswordBtn').addEventListener('click',password);
        byId('verifyDeletionGoogleBtn').addEventListener('click',google);
        byId('confirmAccountDeletionBtn').addEventListener('click',confirmDeletion);
        byId('checkAccountDeletionStatusBtn').addEventListener('click',async()=>{
            try {
                const receipt = sessionStorage.getItem(RECEIPT_KEY);
                const response = await fetch(window.TASKITATOR_AUTH_CONFIG.workerUrl.replace(/\/$/,'')+'/auth/deletion/status',{
                    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({receipt}),
                    cache:'no-store',signal:AbortSignal.timeout(15000)});
                const result = await response.json();
                if (!response.ok || !result.accepted) throw new Error(result.error || 'Deletion acceptance could not be confirmed.');
                window.TaskitatorDeletionAccepted = true;
                if (deletionOwner) await cleanLocal(deletionOwner);
                window.TaskitatorAuth.account = null;
                location.replace('settings.html?view=deletion-status');
            } catch (error) { feedback(error.message+' Your current local data has not been cleared.'); }
        });
        byId('deletionBlockerDisabled').addEventListener('change',update);
        const phrase = byId('deletionPhrase');
        phrase.addEventListener('input',update);
        ['paste','drop'].forEach(name=>phrase.addEventListener(name,event=>event.preventDefault()));
        phrase.addEventListener('beforeinput',event=>{
            if (['insertFromPaste','insertFromDrop'].includes(event.inputType)) event.preventDefault();
        });
        // The part after the dot is a one-time secret from the Google step. It is sent back only by the browser tab
        // that started this confirmation (the id it saved must match), so a link opened elsewhere confirms nothing.
        const match = /^#delete-verification=([a-f0-9]{64})(?:\.([a-f0-9]{64}))?$/.exec(location.hash);
        if (match) {
            history.replaceState(null,'',location.pathname+location.search);
            open();
            try {
                if (sessionStorage.getItem('taskitator_deletion_verification') !== match[1])
                    throw new Error('That Google sign-in was for a different session. Please start again.');
                proofId = match[1];
                const result = await window.TaskitatorAuth.api('/auth/verification/status',{
                    method:'POST',body:JSON.stringify({verification_id:proofId,completion:match[2]})});
                verified = result.verified;
                feedback(verified ? 'Google identity confirmed. Check the blocker confirmation and manually type the phrase.' :
                    result.reason === 'google-session-old' ? 'Your Google sign-in is too old to confirm this. Sign out of Google and sign in again, then retry, or use your password instead.' :
                    'Google confirmation failed or was cancelled. Use the Google account already connected to this login and try again.');
            } catch (error) { feedback(error.message); }
            update();
        }
    });
})();

// <<< MODULE_END: deletion-client.js >>>
// <<< MODULE_START: deletion-status.js >>>
(function () {
    'use strict';
    let timer, checking = false, bound = false;
    async function check() {
        const status = document.getElementById('deletionStatus');
        if (!status || checking) return;
        checking = true; clearTimeout(timer);
        const receipt = sessionStorage.getItem('taskitator_deletion_receipt');
        if (!receipt) { status.textContent='No deletion receipt is saved in this tab. No deletion is submitted from this page. Sign in to check your account or contact Mazendev.'; checking=false; return; }
        try {
            const response = await fetch(window.TASKITATOR_AUTH_CONFIG.workerUrl.replace(/\/$/,'')+'/auth/deletion/status',{
                method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({receipt}),
                cache:'no-store',signal:AbortSignal.timeout(15000)});
            const data = await response.json();
            if (!response.ok) {
                if (response.status === 404) sessionStorage.removeItem('taskitator_deletion_receipt');
                throw new Error(data.error || 'Deletion status could not be checked.');
            }
            status.textContent = data.complete ? 'Cloud workspace and account deletion is complete.' :
                data.status==='retrying' ? 'Deletion was accepted and account access is blocked. Cleanup is retrying after a storage/provider error. You do not need to submit deletion again.' :
                'Deletion was accepted and account access is blocked. Cloud and sign-in cleanup is in progress.';
            if (data.legacy_review_needed) status.textContent += ' The legacy scan encountered unreadable records whose ownership could not be determined. Contact Mazendev for a manual review; unrelated records were not deleted.';
            if (data.migration_approval_remains) status.textContent += ' The old migration-approval configuration may still contain your username/email. Mazendev needs to remove that entry from its dashboard settings; the deleted workspace cannot be restored through it.';
            document.getElementById('phoneRecovery').textContent = 'Temporary phone unlock ends: '+(window.TaskitatorI18n?.dateTime(data.phone_recovery_until) ?? new Date(data.phone_recovery_until).toLocaleString())+'.';
            const local = sessionStorage.getItem('taskitator_deletion_local_cleanup');
            document.getElementById('localCleanup').textContent = local==='complete' ? 'Identified local data was cleared in this browser.' :
                'Local cleanup may be incomplete. Close other Taskitator tabs and clear site data here after checking the result. This does not affect cloud cleanup.';
            if (!data.complete) timer=setTimeout(check,10000);
        } catch (error) { status.textContent=error.message+' If the receipt is not found, do not assume deletion succeeded. Sign in to check your account or contact Mazendev.'; }
        finally { checking=false; }
    }
    function activate() {
        const panel = document.getElementById('accountDeletionStatusContainer');
        if (panel) panel.style.display = 'block';
        const appContainer = document.querySelector('.app-container');
        if (appContainer) appContainer.style.display = 'none';
        const sidebarDrawer = document.getElementById('sidebarDrawer');
        if (sidebarDrawer) sidebarDrawer.style.display = 'none';
        const copilotDrawer = document.getElementById('copilotDrawer');
        if (copilotDrawer) copilotDrawer.style.display = 'none';
        const refreshBtn = document.getElementById('refreshDeletionStatus');
        if (refreshBtn && !bound) {
            bound = true;
            refreshBtn.addEventListener('click', check);
        }
        check();
    }
    window.TaskitatorDeletionStatus = { check, activate };
    const isDeletionStatusRoute = typeof location !== 'undefined' && (
        location.pathname.endsWith('/account-deletion.html') ||
        (location.pathname.endsWith('/settings.html') && /[?&]view=deletion-status(?:&|$)/i.test(location.search || ''))
    );
    if (isDeletionStatusRoute || (!document.getElementById('authenticatedSettingsContainer') && document.getElementById('refreshDeletionStatus'))) {
        activate();
    }
})();
// <<< MODULE_END: deletion-status.js >>>
// <<< MODULE_START: login-page.js >>>
function runTaskitatorLoginPage() {
    if (!document.getElementById('loginFeedback') && !document.getElementById('secureSignIn')) return;
    (async function () {
    const feedback = document.getElementById('loginFeedback');
    const show = message => { feedback.textContent = message; feedback.hidden = false; };
    const continueButton = document.getElementById('continueBtn');
    const recoveryPanel = document.getElementById('recoveryPanel');
    let entering = false;
    function showConnected(account) {
        document.getElementById('connectPanel').hidden = true;
        continueButton.hidden = false;
        recoveryPanel.replaceChildren();
        const copies = TaskitatorAuth.recoveryCopies(account.user);
        recoveryPanel.hidden = !copies.length;
        if (!copies.length) return false;
        const message = document.createElement('p');
        message.textContent = 'Different old device copies were recovered. Download them before continuing; synchronization does not merge these copies.';
        recoveryPanel.append(message);
        copies.forEach((snapshot, index) => {
            const button = document.createElement('button'); button.type = 'button';
            button.textContent = 'Download recovered copy ' + (index + 1);
            button.onclick = () => {
                try {
                    // Match the existing settings-page backup import format.
                    const backup = { export_date: new Date().toISOString() };
                    for (const key of ['taskitator_tasks', 'taskitator_projects', 'taskitator_settings',
                        'taskitator_daily_breaks', 'taskitator_audit_ledger', 'taskitator_saved_criteria', 'taskitator_recurrence_state', 'taskitator_collapsed_nodes']) {
                        if (typeof snapshot[key] === 'string') backup[key] = JSON.parse(snapshot[key]);
                    }
                    backup.taskitator_settings = TaskitatorAuth.cleanSettings(backup.taskitator_settings, true);
                    backup.taskitator_tasks ||= [];
                    const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
                    const link = document.createElement('a'); link.href = url;
                    link.download = 'taskitator-recovered-copy-' + (index + 1) + '.json';
                    document.body.append(link); link.click(); link.remove();
                    setTimeout(() => URL.revokeObjectURL(url), 30000);
                } catch (err) { show('This saved copy could not be exported. It remains on this device.'); }
            };
            recoveryPanel.append(button);
        });
        return true;
    }
    async function enter(account) {
        if (entering) return;
        entering = true; continueButton.disabled = true;
        try {
            showConnected(account);
            SyncEngine.beginLogin(account.user);
            const pulled = await SyncEngine.pull();
            if (!pulled.success && !pulled.conflict) throw new Error(pulled.error || 'Initial synchronization failed. Your local drafts are retained.');
            if (!pulled.conflict) {
                let destination = 'index.html';
                try {
                    const saved = sessionStorage.getItem('taskitator_login_return');
                    sessionStorage.removeItem('taskitator_login_return');
                    if (saved) {
                        const target = new URL(saved, location.href);
                        const app = new URL('index.html', location.href);
                        const appPaths = [app.pathname, new URL('.', app).pathname, new URL('components.html', app).pathname, new URL('settings.html', app).pathname];
                        if (target.origin === app.origin && appPaths.includes(target.pathname)) {
                            destination = target.pathname + target.search + target.hash;
                        }
                    }
                } catch (_) {}
                location.replace(destination);
            }
            else show('This device has pending edits. Resolve the displayed cloud conflict, then choose Continue.');
        } finally { entering = false; continueButton.disabled = false; }
    }
    const redirect = location.origin + '/login.html';
    const signInNode = document.getElementById('secureSignIn');
    const choices = document.getElementById('loginChoices');
    const heading = document.getElementById('loginHeading'), intro = document.getElementById('loginIntro');
    if (!window.Clerk.session) {
        try {
            if (sessionStorage.getItem('taskitator_reauth_notice') === '1') {
                show('For your security, sign in again after this long away. Your unsynced changes are kept on this device.');
            }
        } catch {}
        let mode = 'signIn';
        const render = next => {
            if (mode === 'signUp') window.Clerk.unmountSignUp?.(signInNode);
            else window.Clerk.unmountSignIn?.(signInNode);
            mode = next;
            const options = {appearance:{elements:{rootBox:{width:'100%',maxWidth:'100%'},cardBox:{width:'100%',maxWidth:'100%'},card:{width:'100%',maxWidth:'100%',boxSizing:'border-box'}}},routing:'hash',forceRedirectUrl:redirect,signInForceRedirectUrl:redirect,signUpForceRedirectUrl:redirect};
            if (next === 'signUp') window.Clerk.mountSignUp(signInNode,options);
            else window.Clerk.mountSignIn(signInNode,{...options,withSignUp:true});
            document.getElementById('showSignInBtn')?.setAttribute('aria-pressed',String(next === 'signIn'));
            document.getElementById('showSignUpBtn')?.setAttribute('aria-pressed',String(next === 'signUp'));
        };
        const inButton=document.getElementById('showSignInBtn'), upButton=document.getElementById('showSignUpBtn');
        if (inButton) inButton.onclick=()=>render('signIn');
        if (upButton) upButton.onclick=()=>render('signUp');
        render('signIn'); return;
    }
    if (choices) choices.hidden=true;
    if (heading) heading.textContent='Your Taskitator account';
    if (intro) intro.textContent='You are signed in. Your tasks stay with this account.';
    document.getElementById('signedInPanel').hidden = false;
    if (TaskitatorAuth.storageWarnings.length) show([...new Set(TaskitatorAuth.storageWarnings)].join('\n'));
    document.getElementById('signedInEmail').textContent = window.Clerk.user?.primaryEmailAddress?.emailAddress || 'Signed in';
    document.getElementById('signOutLoginBtn').onclick = async () => {
        try { await SyncEngine.logout(); location.replace('login.html'); } catch (err) { show(err.message); }
    };
    continueButton.onclick = () => {
        if (TaskitatorAuth.account) return enter(TaskitatorAuth.account).catch(err => show(err.message));
    };
    if (TaskitatorAuth.account) {
        try { if (!showConnected(TaskitatorAuth.account) && !TaskitatorAuth.storageWarnings.length) await enter(TaskitatorAuth.account); }
        catch (err) { show(err.message); }
        return;
    }
    document.getElementById('connectPanel').hidden = false;
    const oldOwner = localStorage.getItem('taskitator_legacy_local_owner');
    if (oldOwner) document.getElementById('legacyUsername').value = oldOwner;
    document.getElementById('migrationForm').onsubmit = async event => {
        event.preventDefault();
        const button = document.getElementById('migrateAccountBtn'); button.disabled = true;
        const password = document.getElementById('legacyPassword');
        try {
            const account = await TaskitatorAuth.connect({ mode: 'migrate',
                username: document.getElementById('legacyUsername').value, password: password.value });
            password.value = '';
            if (!showConnected(account) && !TaskitatorAuth.storageWarnings.length) await enter(account);
        } catch (err) { show(err.message); } finally { password.value = ''; button.disabled = false; }
    };
    document.getElementById('newAccountBtn').onclick = async event => {
        if (!confirm('Start with an empty workspace? If you have an older Taskitator account, cancel and choose Import an older Taskitator account to keep its cloud tasks. Local drafts remain protected.')) return;
        event.target.disabled = true;
        try {
            const account = await TaskitatorAuth.connect({ mode: 'create' });
            sessionStorage.setItem('taskitator_new_tutorial', TaskitatorAuth.userId);
            if (!showConnected(account) && !TaskitatorAuth.storageWarnings.length) await enter(account);
        }
        catch (err) { show(err.message); } finally { event.target.disabled = false; }
    };

    
})();
}
if (document.documentElement?.classList?.contains('auth-pending')) {
    window.addEventListener('taskitator-auth-ready', runTaskitatorLoginPage);
} else {
    runTaskitatorLoginPage();
}

// <<< MODULE_END: login-page.js >>>
// <<< MODULE_START: auth-bootstrap.js >>>
// Do not initialize task UI or expose cached account data before server-checked sign-in.
(async function () {
    const loginPage = location.pathname.endsWith('/login.html');
    const deletionStatusPage = location.pathname.endsWith('/account-deletion.html') || (location.pathname.endsWith('/settings.html') && /[?&]view=deletion-status(?:&|$)/i.test(location.search || ''));
    const publicComponentView = location.pathname.endsWith('/components.html') && /[?&]view=(?:legal|compare|privacy|terms)(?:&|$)/i.test(location.search || '');
    const status = document.createElement('div');
    status.id = 'authLoadingStatus';
    status.style.cssText = 'position:fixed;inset:0;background:#0f172a;color:#e2e8f0;z-index:2147483647;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px;text-align:center;gap:16px';
    // Phase 6.8 boot watchdog. One clock from page start: "Taking longer than usual" at 10 s; at 45 s the boot stops
    // waiting and opens the copy saved on this device (offline) with a Reconnect notice. A Skip button does the same
    // at once. Both exist only where offline can open (a signed-in device with its own cached account); elsewhere the
    // 45 s cutoff shows a failure with Try again. The watchdog covers the secure-files update and sign-in.
    const msg = document.createElement('div');
    msg.className = 'boot-msg';
    msg.textContent = 'Loading . . .';
    const slow = document.createElement('p');
    slow.className = 'boot-slow';
    slow.hidden = true;
    slow.style.cssText = 'margin:0;font-size:13px;font-weight:600;opacity:.8';
    slow.textContent = 'Taking longer than usual…';
    status.append(msg, slow);
    document.body.append(status);
    const say = text => { msg.textContent = text; };
    const BOOT_STOP = new Error('Boot stopped.');
    let stopBoot = null, stopReason = '', wentOffline = false, updateWaiting = false;
    const stopped = new Promise((_, reject) => { stopBoot = reason => { stopReason = reason; reject(BOOT_STOP); }; });
    stopped.catch(() => {});
    const guard = work => Promise.race([work, stopped]);
    const stop = reason => { const fn = stopBoot; stopBoot = null; fn?.(reason); };
    const canSkip = () => !loginPage && !deletionStatusPage && !publicComponentView && Boolean(window.TaskitatorOffline?.canOfferOffline?.());
    let skip = null;
    if (canSkip()) {
        skip = document.createElement('button');
        skip.type = 'button';
        skip.className = 'boot-skip';
        skip.textContent = 'Skip and open offline';
        skip.style.cssText = 'position:absolute;left:50%;bottom:max(24px, env(safe-area-inset-bottom));transform:translateX(-50%);background:transparent;border:1px solid currentColor;color:inherit;opacity:.8;font:inherit;font-size:13px;font-weight:600;padding:8px 14px;border-radius:999px;cursor:pointer;white-space:nowrap';
        skip.addEventListener?.('click', () => stop('skipped'));
        status.append(skip);
    }
    const slowTimer = setTimeout(() => { slow.hidden = false; }, 10000);
    const cutTimer = setTimeout(() => stop('timeout'), 45000);
    const disarm = () => { clearTimeout(slowTimer); clearTimeout(cutTimer); stopBoot = null; skip?.remove?.(); skip = null; };
    // The boot stopped (Skip or 45 s): open offline, or explain why it cannot.
    const goOffline = () => {
        disarm();
        if (!canSkip()) {
            const error = new Error("Taskitator couldn't connect. Check your internet connection and try again.");
            error.bootFailure = true;
            throw error;
        }
        window.TaskitatorOffline.enterBootOffline();
        window.TaskitatorOffline.bootNotice?.(stopReason === 'timeout' ? 'timeout' : 'skipped', { updatePending: updateWaiting });
        wentOffline = true;
    };
    try {
        // Old cache-first workers ignore query strings and can return an old
        // sync engine to the new login. Activate the security worker first.
        if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
            const versionMatches = () => new Promise(resolve => {
                const controller = navigator.serviceWorker.controller;
                if (!controller) { resolve(false); return; }
                const channel = new MessageChannel();
                const timer = setTimeout(() => { channel.port1.close(); resolve(false); }, 1000);
                channel.port1.onmessage = event => {
                    clearTimeout(timer); channel.port1.close();
                    resolve(event.data?.version === 'taskitator-phase4-v91');
                };
                controller.postMessage({ type: 'TASKITATOR_SECURITY_VERSION' }, [channel.port2]);
            });
            // Offline, the cached files are all there is; waiting for a new worker would strand the user.
            if (!(await versionMatches()) && navigator.onLine !== false) {
                say('Updating secure app files…');
                updateWaiting = true;
                // Phase 6.8: no own time limit any more; the 45 s watchdog decides (offline copy or Try again).
                try {
                    await guard(new Promise((resolve, reject) => {
                        let complete = false;
                        const finish = error => {
                            if (complete) return; complete = true;
                            navigator.serviceWorker.removeEventListener('controllerchange', check);
                            if (error) reject(error); else resolve();
                        };
                        const check = async () => { if (await versionMatches()) finish(); };
                        navigator.serviceWorker.addEventListener('controllerchange', check);
                        navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
                            .then(registration => registration.update()).then(check).catch(finish);
                    }));
                } catch (error) {
                    if (error !== BOOT_STOP) throw error;
                    goOffline();
                }
                if (!wentOffline) {
                    // Styles and deferred scripts may already have come from the old
                    // controller. Rebuild the page under the new cache before init.
                    disarm();
                    location.reload();
                    return;
                }
            }
        } else if ('serviceWorker' in navigator) {
            // A first visit has no old worker intercepting scripts. Installation
            // may be disabled by the browser; secure login can still proceed.
            navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
                .catch(() => {});
        }
        if (deletionStatusPage) {
            disarm();
            window.TaskitatorDeletionStatus?.activate?.();
            document.documentElement.classList.remove('auth-pending');
            status.remove();
            return;
        }
        if (publicComponentView) {
            disarm();
            const activatePublicView = (rawView) => {
                const pubView = String(rawView || '').toLowerCase() === 'compare' ? 'compare' : 'legal';
                document.querySelectorAll('.component-view-pane').forEach(el => {
                    if (el.id !== 'componentView-compare' && el.id !== 'componentView-legal') {
                        el.style.display = 'none';
                        el.remove?.();
                    } else {
                        el.style.display = el.id === 'componentView-' + pubView ? 'block' : 'none';
                    }
                });
                document.querySelectorAll('.components-subnav-btn').forEach(btn => {
                    const sw = btn.getAttribute('data-switch-view');
                    if (sw !== 'compare' && sw !== 'legal') {
                        btn.style.display = 'none';
                        btn.disabled = true;
                        btn.remove?.();
                    } else {
                        btn.classList.toggle('active', sw === pubView);
                    }
                });
                const titleEl = document.getElementById('componentPageTitle');
                if (titleEl) titleEl.textContent = pubView === 'compare' ? 'Compare Free & Pro' : 'Privacy Policy & Terms';
            };
            ['sidebarDrawer', 'drawerBackdrop', 'copilotDrawer', 'copilotBackdrop', 'openDrawerBtn', 'openCopilotNavBtn', 'todayJumpBtn'].forEach(id => {
                document.getElementById(id)?.remove?.();
            });
            document.querySelectorAll('script[type="text/taskitator-script"]').forEach(s => s.remove?.());
            const params = new URLSearchParams(location.search || '');
            activatePublicView(params.get('view') || 'legal');
            document.querySelectorAll('.components-subnav-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    const sw = btn.getAttribute('data-switch-view');
                    if (sw !== 'compare' && sw !== 'legal') {
                        location.replace('login.html');
                        return;
                    }
                    history.replaceState?.(null, '', 'components.html?view=' + sw);
                    activatePublicView(sw);
                });
            });
            document.documentElement.classList.remove('auth-pending');
            status.remove();
            return;
        }
        // Download gated app files while sign-in runs; they still execute only after it.
        for (const original of document.querySelectorAll('script[type="text/taskitator-script"][src]')) {
            const hint = document.createElement('link');
            hint.rel = 'preload'; hint.as = 'script'; hint.href = original.getAttribute('src');
            document.head.append(hint);
        }
        if (!wentOffline) {
        try {
            const signIn = TaskitatorAuth.init();
            signIn?.catch?.(() => {});   // a sign-in that finishes after Skip must not raise an unhandled rejection
            await guard(signIn);
        }
        catch (error) {
            if (error === BOOT_STOP) goOffline(); else {
            const offline = window.TaskitatorOffline;
            // An HTTP answer that ends the account's access is final: no cached fallback.
            if (error?.status === 401 || error?.status === 403 || error?.status === 410) offline?.forget();
            if (!loginPage && offline && await offline.canOpenOffline(error)) offline.enterBootOffline();
            else throw error;
            }
        }
        }
        disarm();
        if (TaskitatorAuth.deletion) {
            if (TaskitatorAuth.deletion.receipt) sessionStorage.setItem('taskitator_deletion_receipt', TaskitatorAuth.deletion.receipt);
            location.replace('settings.html?view=deletion-status'); return;
        }
        if (!loginPage && (!TaskitatorAuth.signedIn || localStorage.getItem('taskitator_local_owner') !== TaskitatorAuth.account?.user)) {
            try {
                sessionStorage.setItem('taskitator_login_return', location.pathname + (location.search || '') + (location.hash || ''));
            } catch (_) {}
            location.replace('login.html'); return;
        }
        // Keep the original classic-script order and global bindings intact.
        // Consecutive external files are inserted together with async=false: the browser
        // downloads them in parallel but still executes them in document order. An inline
        // script waits for every external file before it.
        const scripts = [...document.querySelectorAll('script[type="text/taskitator-script"]')];
        let batch = [];
        const flush = async () => { await Promise.all(batch); batch = []; };
        for (const original of scripts) {
            const script = document.createElement('script');
            if (original.getAttribute('src')) {
                script.src = original.getAttribute('src'); script.async = false;
                batch.push(new Promise((resolve, reject) => {
                    script.onload = resolve; script.onerror = () => reject(new Error('An app file could not be loaded. Reload after checking your upload.'));
                }));
                document.body.append(script);
            } else { await flush(); script.textContent = original.textContent; document.body.append(script); }
        }
        await flush();
        // Initialize existing page controls after asynchronous authentication.
        if (TaskitatorAuth.account && !TaskitatorAuth.deletion && window.TaskitatorVault && !window.TaskitatorOffline?.active) { await window.TaskitatorVault.initialize(); }
        window.dispatchEvent(new Event('taskitator-auth-ready'));
        document.documentElement.classList.remove('auth-pending');
        status.remove();
        // Also called after an offline period ends, once Clerk has loaded.
        let watching = false;
        window.TaskitatorWatchSession = () => {
            if (watching || !window.Clerk) return;
            watching = true;
            const initialSession = window.Clerk.session?.id;
            window.Clerk.addListener(({ session }) => {
                window.TaskitatorProfile?.refresh();
                if (initialSession && session?.id !== initialSession) {
                    if (window.TaskitatorDeletionAccepted || window.TaskitatorReauthInProgress) return;
                    window.TaskitatorVault?.clear();
                    window.SyncEngine?.archiveLocalAccount();
                    window.SyncEngine?.clearLocalAccount();
                    location.replace('login.html');
                }
            });
        };
        window.TaskitatorWatchSession();
        window.TaskitatorOffline?.applyUI();
    } catch (err) {
        if (err.status === 401 && sessionStorage.getItem('taskitator_deletion_receipt')) {
            location.replace('settings.html?view=deletion-status'); return;
        }
        disarm();
        slow.hidden = true;
        say(err.message || 'Secure sign-in is unavailable. Reload to try again.');
        const reload = document.createElement('button'); reload.textContent = 'Try again';
        reload.onclick = () => location.reload(); status.append(reload);
    } finally {
        clearTimeout(slowTimer); clearTimeout(cutTimer);
    }
})();

// <<< MODULE_END: auth-bootstrap.js >>>

// Keep keyboard interaction within the open navigation drawer.
(function(){
 if(typeof document==='undefined'||typeof MutationObserver==='undefined')return;
 const drawer=document.getElementById('sidebarDrawer'),backdrop=document.getElementById('drawerBackdrop');if(!drawer||!backdrop)return;
 let wasOpen=false,returnFocus=null;const inerted=[];
 function update(){const open=drawer.classList.contains('open');if(open===wasOpen)return;wasOpen=open;
  if(open){returnFocus=document.activeElement;drawer.setAttribute('role','dialog');drawer.setAttribute('aria-modal','true');drawer.setAttribute('aria-label','Navigation');
   for(const child of document.body.children)if(child!==drawer&&child!==backdrop&&!child.contains(drawer)&&!child.matches('script,style,dialog,.cl-modalBackdrop')){inerted.push([child,child.inert]);child.inert=true;}
   drawer.querySelector('button,a,[tabindex]')?.focus();
  }else{for(const [child,previous]of inerted)child.inert=previous;inerted.length=0;drawer.removeAttribute('aria-modal');returnFocus?.focus();}
 }
 new MutationObserver(update).observe(drawer,{attributes:true,attributeFilter:['class']});
 document.addEventListener('keydown',e=>{if(!wasOpen)return;if(e.key==='Escape'){drawer.classList.remove('open');backdrop.classList.remove('open');e.preventDefault();}if(e.key==='Tab'){const nodes=[...drawer.querySelectorAll('a[href],button:not(:disabled),[tabindex="0"]')].filter(n=>n.getClientRects().length);if(!nodes.length)return;const first=nodes[0],last=nodes.at(-1);if(e.shiftKey&&document.activeElement===first){last.focus();e.preventDefault();}else if(!e.shiftKey&&document.activeElement===last){first.focus();e.preventDefault();}}});
})();

// Add a touch-friendly vertical resize handle to resizable text areas, including
// fields created when a modal or Universe form opens.
(function () {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;

    function addHandle(field) {
        if (!field.isConnected || field.classList.contains('criteria-resizable') ||
            getComputedStyle(field).resize === 'none') return;
        const label = field.labels?.[0]?.textContent?.trim() || field.getAttribute('aria-label') || field.placeholder || 'text field';
        const handle = document.createElement('button');
        handle.type = 'button';
        handle.className = 'criteria-resize-handle';
        handle.setAttribute('aria-label', `Resize ${label}. Drag vertically or use the up and down arrow keys.`);
        if (field.id) handle.setAttribute('aria-controls', field.id);
        handle.textContent = '↕';
        const wrapper = document.createElement('div');
        wrapper.className = 'criteria-resize-wrapper';
        field.parentNode.insertBefore(wrapper, field);
        wrapper.append(field, handle);
        field.classList.add('criteria-resizable');
        let startY = 0, startHeight = 0;
        const resize = height => {
            field.style.height = Math.max(72, Math.min(1600, height)) + 'px';
        };
        handle.addEventListener('pointerdown', event => {
            if (event.button !== 0) return;
            startY = event.clientY;
            startHeight = field.offsetHeight;
            handle.setPointerCapture(event.pointerId);
        });
        handle.addEventListener('pointermove', event => {
            if (handle.hasPointerCapture(event.pointerId)) resize(startHeight + event.clientY - startY);
        });
        handle.addEventListener('keydown', event => {
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
            event.preventDefault();
            resize(field.offsetHeight + (event.key === 'ArrowDown' ? 40 : -40));
        });
    }

    function scan(node) {
        if (node.nodeType !== 1) return;
        if (node.matches('textarea')) addHandle(node);
        node.querySelectorAll('textarea').forEach(addHandle);
    }
    function init() {
        scan(document.body);
        new MutationObserver(records => {
            for (const record of records) for (const node of record.addedNodes) scan(node);
        }).observe(document.body, {childList: true, subtree: true});
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, {once: true});
    else init();
})();
