// ============================================================================
// Taskitator Consolidated Components & Recurrence Engine (components.js)
// Combines: ui-feedback, recurrence-core, recurrence-ui, and components.
// ============================================================================

// <<< MODULE_START: ui-feedback.js >>>
// File: ui-feedback.js
// UI v2 Phase 4: non-blocking toasts, promise-based confirm sheet, busy buttons.
(function () {
    'use strict';
    if (typeof document === 'undefined' || window.TaskitatorToast) return;

    const fx = () => window.TaskitatorFX;
    const supportsPopover = typeof HTMLElement !== 'undefined' && 'showPopover' in HTMLElement.prototype;
    let host = null;

    function ensureHost() {
        if (host && host.isConnected) return host;
        host = document.createElement('div');
        host.className = 'toast-host';
        host.setAttribute('role', 'status');
        host.setAttribute('aria-live', 'polite');
        if (supportsPopover) host.setAttribute('popover', 'manual');
        document.body.appendChild(host);
        return host;
    }

    // Keep the toast layer above native <dialog> elements (top layer).
    function raiseHost() {
        const el = ensureHost();
        if (!supportsPopover) return;
        try {
            if (el.matches(':popover-open')) el.hidePopover();
            el.showPopover();
        } catch (e) {}
    }

    function inferType(text) {
        const t = String(text || '');
        if (/success|locked successfully|extracted|updated\b|congratulations|saved/i.test(t)) return 'success';
        if (/blocked|fail|error|cannot|can't|could not|not loaded|required|too large|must|missing|removed|changed|exhausted|invalid|please|unavailable|no secret/i.test(t)) return 'error';
        return 'info';
    }

    const ICONS = { success: '✓', error: '!', warning: '!', info: 'i' };

    function dismiss(toast) {
        if (!toast || toast._leaving) return;
        toast._leaving = true;
        clearTimeout(toast._timer);
        toast.classList.add('is-leaving');
        const remove = () => {
            toast.remove();
            if (host && !host.children.length && supportsPopover) {
                try { host.hidePopover(); } catch (e) {}
            }
        };
        toast.addEventListener('animationend', remove, { once: true });
        setTimeout(remove, 400);
    }

    function show(message, opts = {}) {
        const text = String(message ?? '');
        const type = opts.type || inferType(text);
        const el = ensureHost();
        raiseHost();

        while (el.children.length >= 3) el.firstElementChild.remove();

        const toast = document.createElement('div');
        toast.className = `toast toast-${type}`;
        if (type === 'error') toast.setAttribute('role', 'alert');

        const icon = document.createElement('span');
        icon.className = 'toast-icon';
        icon.setAttribute('aria-hidden', 'true');
        icon.textContent = ICONS[type] || ICONS.info;

        const body = document.createElement('div');
        body.className = 'toast-body';
        body.textContent = text;

        toast.append(icon, body);

        if (opts.action && typeof opts.action.fn === 'function') {
            const act = document.createElement('button');
            act.type = 'button';
            act.className = 'toast-action';
            act.textContent = opts.action.label || 'Undo';
            act.addEventListener('click', (e) => {
                e.stopPropagation();
                fx()?.tap();
                try { opts.action.fn(); } finally { dismiss(toast); }
            });
            toast.appendChild(act);
        }

        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'toast-close';
        close.setAttribute('aria-label', 'Dismiss');
        close.textContent = '✕';
        close.addEventListener('click', (e) => { e.stopPropagation(); dismiss(toast); });
        toast.appendChild(close);

        el.appendChild(toast);

        if (type === 'error') fx()?.deny();
        else if (type === 'success') fx()?.success();

        const duration = opts.duration ?? Math.min(9000, Math.max(3200, text.length * 55));
        const arm = () => { toast._timer = setTimeout(() => dismiss(toast), duration); };
        toast.addEventListener('pointerenter', () => clearTimeout(toast._timer));
        toast.addEventListener('pointerleave', arm);
        arm();
        return { dismiss: () => dismiss(toast) };
    }

    // ---------------------------------------------------------------------
    // Confirm sheet. Accepts an options object or a legacy confirm() string.
    // ---------------------------------------------------------------------
    function parseLegacy(text) {
        const parts = String(text || '').split(/\n\s*\n/);
        let title = '';
        let message = String(text || '');
        const first = parts[0] || '';
        const stripped = first.replace(/[⚠️️]/g, '').trim();
        if (parts.length > 1 && stripped && stripped === stripped.toUpperCase()) {
            title = stripped.charAt(0) + stripped.slice(1).toLowerCase();
            message = parts.slice(1).join('\n\n');
        }
        return { title, message };
    }

    function confirmSheet(input) {
        const opts = typeof input === 'string' ? parseLegacy(input) : { ...(input || {}) };
        const raw = typeof input === 'string' ? input : `${opts.title || ''} ${opts.message || ''}`;
        const tone = opts.tone || (/irrevocable|irreversible|permanent|delete|stop future/i.test(raw) ? 'danger' : 'primary');

        if (typeof HTMLDialogElement === 'undefined') {
            return Promise.resolve(window.confirm([opts.title, opts.message].filter(Boolean).join('\n\n')));
        }

        return new Promise(resolve => {
            const dlg = document.createElement('dialog');
            dlg.className = `confirm-sheet confirm-${tone}`;

            const box = document.createElement('div');
            box.className = 'confirm-sheet-box';
            // Phase 7.17: 'alarm' is red whatever the theme (stronger still on the red Fictional theme).
            if (tone === 'alarm') {
                const band = document.createElement('div');
                band.className = 'confirm-alarm-band';
                band.setAttribute('aria-hidden', 'true');
                dlg.appendChild(band);
            }

            if (opts.title) {
                const h = document.createElement('h3');
                h.className = 'confirm-sheet-title';
                h.textContent = opts.title;
                box.appendChild(h);
            }
            const p = document.createElement('p');
            p.className = 'confirm-sheet-message';
            p.textContent = opts.message || '';
            box.appendChild(p);

            const actions = document.createElement('div');
            actions.className = 'confirm-sheet-actions';
            const cancel = document.createElement('button');
            cancel.type = 'button';
            cancel.className = 'icon-btn confirm-cancel';
            cancel.textContent = opts.cancelLabel || 'Cancel';
            const ok = document.createElement('button');
            ok.type = 'button';
            ok.className = `icon-btn confirm-ok ${tone === 'danger' || tone === 'alarm' ? 'btn-danger' : tone === 'warning' ? 'btn-warning' : 'btn-primary'}`;
            ok.textContent = opts.confirmLabel || (tone === 'danger' ? 'Yes, continue' : 'Confirm');
            actions.append(cancel, ok);
            box.appendChild(actions);
            dlg.appendChild(box);

            let settled = false;
            const finish = (value) => {
                if (settled) return;
                settled = true;
                fx()?.tap();
                dlg.classList.add('is-leaving');
                const cleanup = () => { try { dlg.close(); } catch (e) {} dlg.remove(); };
                dlg.addEventListener('animationend', cleanup, { once: true });
                setTimeout(cleanup, 320);
                resolve(value);
            };

            cancel.addEventListener('click', () => finish(false));
            ok.addEventListener('click', () => finish(true));
            dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(false); });
            dlg.addEventListener('click', (e) => { if (e.target === dlg) finish(false); });

            document.body.appendChild(dlg);
            dlg.showModal();
            // Safer default for destructive prompts.
            (tone === 'danger' || tone === 'alarm' ? cancel : ok).focus();
            if (host?.children.length) raiseHost();
        });
    }

    // ---------------------------------------------------------------------
    // Busy state for buttons: keeps width, shows spinner, blocks repeat taps.
    // ---------------------------------------------------------------------
    function setBusy(btn, busy, label) {
        if (!btn) return;
        if (busy) {
            if (btn.dataset.busyRestore === undefined) btn.dataset.busyRestore = btn.disabled ? '1' : '0';
            btn.disabled = true;
            btn.classList.add('is-loading');
            btn.setAttribute('aria-busy', 'true');
            if (label) btn.textContent = label;
        } else {
            btn.classList.remove('is-loading');
            btn.removeAttribute('aria-busy');
            if (btn.dataset.busyRestore !== undefined) {
                btn.disabled = btn.dataset.busyRestore === '1';
                delete btn.dataset.busyRestore;
            } else {
                btn.disabled = false;
            }
            if (label) btn.textContent = label;
        }
    }

    window.TaskitatorToast = { show, dismiss };
    window.TaskitatorNotify = (message, type) => show(message, type ? { type } : {});
    window.TaskitatorConfirm = confirmSheet;
    window.TaskitatorBusy = setBusy;
})();
// <<< MODULE_END: ui-feedback.js >>>

// <<< MODULE_START: recurrence-core.js >>>
// File: recurrence-core.js
// Shared deterministic recurrence rules, used by the browser and Cloudflare Worker.
(function (root) {
    'use strict';
    const DAY = 86400000;
    const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
    function validDate(s) {
        return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) &&
            Number.isFinite(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
    }
    const dateMs = s => Date.parse(s + 'T00:00:00Z');
    const dateString = ms => new Date(ms).toISOString().slice(0, 10);
    function today(now = Date.now(), hour = 0) {
        return dateString(now + (3 - hour) * 3600000);
    }
    function schedule(input) {
        if (!input || !['daily', 'weekdays', 'monthly', 'month_day', 'half_yearly', 'yearly'].includes(input.kind)) throw new Error('Choose a recurrence schedule.');
        if (!validDate(input.start)) throw new Error('Choose a valid start date.');
        if (input.end && (!validDate(input.end) || input.end < input.start)) throw new Error('End date must be on or after the start date.');
        const result = { kind: input.kind, start: input.start, end: input.end || '' };
        if (input.kind === 'weekdays') {
            result.weekdays = [...new Set(input.weekdays || [])].sort();
            if (!result.weekdays.length || result.weekdays.some(n => !Number.isInteger(n) || n < 0 || n > 6)) throw new Error('Select at least one weekday.');
        }
        if (input.kind === 'month_day') {
            result.day = Number(input.day);
            if (!Number.isInteger(result.day) || result.day < 1 || result.day > 31) throw new Error('Day of month must be between 1 and 31.');
        }
        return result;
    }
    function nextDate(config, after = null) {
        const s = schedule(config);
        if (after !== null && !validDate(after)) throw new Error('Invalid previous occurrence date.');
        const floor = Math.max(dateMs(s.start), after === null ? dateMs(s.start) : dateMs(after) + DAY);
        let candidate;
        if (s.kind === 'daily') candidate = dateString(floor);
        else if (s.kind === 'weekdays') {
            for (let i = 0; i < 7; i++) {
                const ms = floor + i * DAY;
                if (s.weekdays.includes(new Date(ms).getUTCDay())) { candidate = dateString(ms); break; }
            }
        } else {
            const anchor = new Date(dateMs(s.start));
            const minimum = new Date(floor);
            const step = s.kind === 'half_yearly' ? 6 : s.kind === 'yearly' ? 12 : 1;
            const anchorMonth = anchor.getUTCFullYear() * 12 + anchor.getUTCMonth();
            const targetMonth = minimum.getUTCFullYear() * 12 + minimum.getUTCMonth();
            let offset = Math.max(0, Math.floor((targetMonth - anchorMonth) / step) * step);
            const wantedDay = s.kind === 'month_day' ? s.day : anchor.getUTCDate();
            for (let i = 0; i < 3; i++, offset += step) {
                const m = anchorMonth + offset, year = Math.floor(m / 12), month = m % 12;
                const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
                const ms = Date.UTC(year, month, Math.min(wantedDay, last));
                if (ms >= floor) { candidate = dateString(ms); break; }
            }
        }
        return candidate && (!s.end || candidate <= s.end) ? candidate : null;
    }
    function subtree(tasks, id) {
        const ids = new Set([id]);
        let changed = true;
        while (changed) { changed = false; for (const task of tasks) if (ids.has(task.parent_id) && !ids.has(task.id)) { ids.add(task.id); changed = true; } }
        return tasks.filter(task => ids.has(task.id));
    }
    function seriesFor(state, task) {
        return state.series.find(s => s.id === task?.recurrence_series_id) || null;
    }
    function canStart(tasks, id) {
        const branch = subtree(tasks, id);
        if (branch.some(t => t.recurrence_series_id)) throw new Error('A recurring branch cannot contain another recurring series.');
        let parent = tasks.find(t => t.id === id)?.parent_id; const seen = new Set();
        while (parent && !seen.has(parent)) {
            seen.add(parent); const p = tasks.find(t => t.id === parent);
            if (!p || p.status !== 'active') throw new Error('The parent must be active.');
            if (p.recurrence_series_id) throw new Error('This task already follows its recurring ancestor.');
            parent = p.parent_id;
        }
    }
    function cleanNode(task, key, parentKey, rootDate) {
        const t = copy(task);
        for (const field of ['id', 'parent_id', 'status', 'created_at', 'completed_at', 'verified_model', 'recurrence_series_id', 'recurrence_node_id', 'recurrence_hold_until', 'recurrence_occurrence', 'recurring', 'recurrence']) delete t[field];
        return { key, parent_key: parentKey, date_offset: validDate(task.due_date) && validDate(rootDate) ? Math.round((dateMs(task.due_date) - dateMs(rootDate)) / DAY) : 0, task: t };
    }
    function start(tasks, state, id, config, seriesId, now = Date.now()) {
        config = schedule(config); canStart(tasks, id);
        const task = tasks.find(t => t.id === id);
        if (!task || task.status !== 'active') throw new Error('Only an active task can start recurring.');
        const due = nextDate(config);
        if (!due) throw new Error('No occurrence falls within these dates.');
        const branch = subtree(tasks, id).filter(t => t.status !== 'trash');
        const keys = new Map(branch.map((t, i) => [t.id, String(i)]));
        const previousDate = task.due_date;
        const nodes = branch.map(t => cleanNode(t, keys.get(t.id), t.id === id ? null : keys.get(t.parent_id), previousDate));
        const s = { id: seriesId, enabled: true, schedule: config, parent_id: task.parent_id || null,
            occurrence: 0, current_root_id: id, current_date: due, nodes, created_at: new Date(now).toISOString() };
        state.reference_files ||= {};
        for (const t of branch) {
            if (!t.reference_inline_data) continue;
            const key = `${seriesId}_ref_${keys.get(t.id)}`;
            state.reference_files[key] = t.reference_inline_data;
            t.reference_id = key; delete t.reference_inline_data;
            const node = nodes.find(n=>n.key===keys.get(t.id));
            node.task.reference_id=key; delete node.task.reference_inline_data;
        }
        state.series.push(s);
        branch.forEach(t => { t.recurrence_series_id = seriesId; t.recurrence_node_id = keys.get(t.id); t.recurrence_occurrence = 0; });
        task.due_date = due;
        for (const t of branch) if (t !== task) {
            const node = nodes.find(n => n.key === keys.get(t.id)); t.due_date = dateString(dateMs(due) + node.date_offset * DAY);
        }
        return s;
    }
    function updateNode(state, task, fields) {
        const s = seriesFor(state, task); const node = s?.nodes.find(n => n.key === task.recurrence_node_id);
        if (!node) return;
        const allowed = ['title', 'raw_title', 'description', 'tags', 'priority_id', 'dynamic_priority_target', 'dynamic_bonus', 'project_id', 'is_bonus', 'strict_prerequisites', 'ai_locked', 'proof_criteria', 'raw_proof_criteria', 'reference_inline_data', 'reference_id'];
        for (const key of allowed) if (Object.prototype.hasOwnProperty.call(fields, key)) node.task[key] = copy(fields[key]);
    }
    function validateState(state, tasks) {
        if (!state || !Array.isArray(state.series) || !Array.isArray(state.history)) throw new Error('Recurring data is malformed. Restore a valid backup.');
        if(state.reference_files !== undefined && (!state.reference_files || typeof state.reference_files !== 'object' || Array.isArray(state.reference_files))) throw new Error('Invalid recurring references.');
        for(const h of state.history) if(!h || typeof h.id!=='string' || !['completed','deleted'].includes(h.outcome) || !Array.isArray(h.tasks)) throw new Error('Invalid recurrence history.');
        const ids = new Set();
        for (const s of state.series) {
            if (!s || typeof s.id !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(s.id) || ids.has(s.id)) throw new Error('Invalid recurring series ID.');
            ids.add(s.id); schedule(s.schedule);
            if (typeof s.enabled !== 'boolean' || !Number.isSafeInteger(s.occurrence) || s.occurrence < 0 || !Array.isArray(s.nodes) || !s.nodes.length || !validDate(s.current_date)) throw new Error('Invalid recurring series.');
            const keys = new Set();
            for (const n of s.nodes) {
                if (!n || typeof n.key !== 'string' || !/^[0-9]+$/.test(n.key) || keys.has(n.key) || !n.task || typeof n.task !== 'object' || Array.isArray(n.task) || !Number.isInteger(n.date_offset) || Math.abs(n.date_offset) > 36600) throw new Error('Invalid recurring template.');
                keys.add(n.key);
            }
            if (s.nodes.filter(n => n.parent_key === null).length !== 1) throw new Error('Recurring template needs one root.');
            for (const n of s.nodes) {
                const seen = new Set([n.key]); let key = n.parent_key;
                while (key !== null) {
                    if (!keys.has(key) || seen.has(key)) throw new Error('Recurring template contains an invalid parent cycle.');
                    seen.add(key); key = s.nodes.find(x => x.key === key).parent_key;
                }
            }
        }
        for (const t of tasks) if (t.recurrence_series_id && !ids.has(t.recurrence_series_id)) throw new Error('A recurring task is missing its series.');
        return state;
    }
    function reconcile(snapshot, now = Date.now()) {
        const state = snapshot.recurrence_state || { series: [], history: [] };
        validateState(state, snapshot.tasks);
        let tasks = snapshot.tasks; let changed = false;
        const hour = Math.max(0, Math.min(4, Number(snapshot.settings?.day_start_hour) || 0));
        for (const s of state.series) {
            const current = tasks.find(t => t.id === s.current_root_id);
            if (!current) { if (s.enabled) { s.enabled = false; s.stopped_reason = 'Current task removed'; changed = true; } continue; }
            let parentId = current.parent_id; const seen = new Set(); let ancestorDone = false;
            while (parentId && !seen.has(parentId)) {
                seen.add(parentId); const p = tasks.find(t => t.id === parentId);
                if (!p || p.status !== 'active') { ancestorDone = true; break; }
                if (p.recurrence_series_id && p.recurrence_series_id !== s.id) throw new Error('Nested recurring series are not supported.');
                parentId = p.parent_id;
            }
            if (ancestorDone && s.enabled) { s.enabled = false; s.stopped_reason = 'Parent completed or removed'; changed = true; }
            // Newly added children become part of the future branch automatically.
            const branch = subtree(tasks, current.id);
            const depth = t => {let n=0,p=t.parent_id,seen=new Set();while(p&&!seen.has(p)){seen.add(p);const parent=branch.find(x=>x.id===p);if(!parent)break;n++;p=parent.parent_id;}return n;};
            branch.sort((a,b)=>depth(a)-depth(b));
            for (const t of branch.filter(t => t.status !== 'trash')) {
                if (t.recurrence_series_id && t.recurrence_series_id !== s.id) throw new Error('Nested recurring series are not supported.');
                if (!t.recurrence_node_id || t.recurrence_series_id !== s.id) {
                    const key = String(Math.max(-1, ...s.nodes.map(n => Number(n.key))) + 1);
                    const parent = tasks.find(p => p.id === t.parent_id);
                    if (!parent?.recurrence_node_id) continue;
                    t.recurrence_series_id = s.id; t.recurrence_node_id = key; t.recurrence_occurrence = s.occurrence;
                    if(t.reference_inline_data){
                        state.reference_files ||= {};const refId=`${s.id}_ref_${key}`;
                        state.reference_files[refId]=t.reference_inline_data;t.reference_id=refId;delete t.reference_inline_data;
                    }
                    s.nodes.push(cleanNode(t, key, parent.recurrence_node_id, s.current_date)); changed = true;
                }
            }
            if (current.status === 'active' || Number(current.recurrence_hold_until) > now) continue;
            if (!['completed', 'trash'].includes(current.status)) throw new Error('Invalid recurring task status.');
            const reason = current.status === 'completed' ? 'completed' : 'deleted';
            const eventId = `${s.id}:${s.occurrence}`;
            if (!state.history.some(h => h.id === eventId)) state.history.push({ id: eventId, series_id: s.id,
                title: current.title, due_date: s.current_date, ended_at: current.completed_at || new Date(now).toISOString(),
                outcome: reason, tasks: branch.map(t => ({ title: t.title, status: t.status, ai_locked: !!t.ai_locked, verified_model: t.verified_model || null, project_id:t.project_id || 'inbox', priority_id:t.priority_id || null, completed_at:t.completed_at || (t.status==='completed' ? new Date(now).toISOString() : null) })) });
            state.history = state.history.slice(-500);
            const ids = new Set(branch.map(t => t.id)); tasks = tasks.filter(t => !ids.has(t.id));
            const finishedDate = today(Number.isFinite(Date.parse(current.completed_at)) ? Date.parse(current.completed_at) : now, hour);
            const after = [s.current_date, finishedDate, today(now, hour)].sort().at(-1);
            const due = s.enabled && !ancestorDone ? nextDate(s.schedule, after) : null;
            s.current_root_id = null;
            if (!due) { s.enabled = false; s.stopped_reason ||= 'Series stopped or end date reached'; changed = true; continue; }
            s.occurrence++;
            const idFor = key => `${s.id}_o${s.occurrence}_n${key}`;
            for (const n of s.nodes) {
                const t = copy(n.task);
                t.id = idFor(n.key); t.parent_id = n.parent_key === null ? current.parent_id || null : idFor(n.parent_key);
                t.status = 'active'; t.completed_at = null; t.created_at = new Date(now).toISOString(); delete t.verified_model;
                t.recurrence_series_id = s.id; t.recurrence_node_id = n.key; t.recurrence_occurrence = s.occurrence;
                t.due_date = n.parent_key === null ? due : (validDate(n.task.due_date) ? dateString(dateMs(due) + n.date_offset * DAY) : due);
                tasks.push(t); if (n.parent_key === null) s.current_root_id = t.id;
            }
            s.parent_id = current.parent_id || null; s.current_date = due; changed = true;
        }
        if(state.reference_files){
            const used=new Set([...tasks.map(t=>t.reference_id),...state.series.flatMap(s=>s.nodes.map(n=>n.task.reference_id))]);
            for(const key of Object.keys(state.reference_files))if(!used.has(key))delete state.reference_files[key];
        }
        snapshot.tasks = tasks; snapshot.recurrence_state = state;
        return { snapshot, changed };
    }
    const api = { schedule, nextDate, validDate, today, subtree, seriesFor, start, updateNode, validateState, reconcile };
    root.TaskitatorRecurrence = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);

// <<< MODULE_END: recurrence-core.js >>>
// <<< MODULE_START: dynamic-priority.js >>>
// Dynamic Priority (free since Phase 6.1.1): the effective priority is DERIVED from the task tree and never stored.
// priority_id always keeps the user's configured priority; dynamic_priority_target (a priority id, or
// absent/null when off) is the level used while no unfinished required descendant remains (trashed tasks are
// ignored). A task without required descendants, childless tasks included, uses the target immediately.
// Bonus includes Dynamic Bonus tasks whose required work is done (TaskitatorStatusCount.bonusIds).
(function(root){
    function effectiveMap(tasks, priorities) {
        const out = new Map();
        if (!Array.isArray(tasks)) return out;
        const valid = Array.isArray(priorities) ? new Set(priorities.map(p => p && p.id)) : null;
        let byParent = null, bonus = null;
        for (const t of tasks) {
            const target = t && t.dynamic_priority_target;
            if (typeof target !== 'string' || !target || t.status !== 'active' || target === t.priority_id) continue;
            if (valid && !valid.has(target)) continue;
            if (!byParent) {
                byParent = new Map();
                for (const c of tasks) if (c && c.parent_id) {
                    if (!byParent.has(c.parent_id)) byParent.set(c.parent_id, []);
                    byParent.get(c.parent_id).push(c);
                }
                bonus = root.TaskitatorStatusCount?.bonusIds ? root.TaskitatorStatusCount.bonusIds(tasks) : new Set(tasks.filter(c => c && c.is_bonus).map(c => c.id));
            }
            let required = false;
            const seen = new Set([t.id]), stack = [...(byParent.get(t.id) || [])];
            while (stack.length && !required) {
                const c = stack.pop();
                if (seen.has(c.id) || c.status === 'trash') continue;
                seen.add(c.id);
                if (c.status !== 'completed' && !bonus.has(c.id)) required = true;
                for (const k of byParent.get(c.id) || []) stack.push(k);
            }
            if (!required) out.set(t.id, target);
        }
        return out;
    }
    function effectiveId(task, map) { return map && map.has(task.id) ? map.get(task.id) : task.priority_id; }
    const api = { effectiveMap, effectiveId };
    root.TaskitatorPriority = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
// <<< MODULE_END: dynamic-priority.js >>>
// <<< MODULE_START: nlp-match.js >>>
// Phase 7.4: matching for the title shortcuts (!priority, #project, @tag) and the mention list.
// Case-insensitive, spaces ignored, any script (Arabic included); Arabic-Indic digits count as numbers.
// Priority: exact name, then rank position (!3 or !p3 = third level from the top), then a unique name start.
(function(root){
    const TOKEN = /(?:^|\s)((\$\$|[#!@][\p{L}\p{N}\p{M}_.\-]+))\s$/u;
    const ACTIVE = /(?:^|\s)([#!@])([\p{L}\p{N}\p{M}_.\-]*)$/u;
    const digits = s => s.replace(/[\u0660-\u0669]/g, d => String(d.charCodeAt(0) - 0x0660)).replace(/[\u06F0-\u06F9]/g, d => String(d.charCodeAt(0) - 0x06F0));
    const norm = s => digits(String(s == null ? '' : s).normalize('NFKC').replace(/\s+/g, '').toLocaleLowerCase());
    const ordered = list => (Array.isArray(list) ? list : []).filter(p => p && p.id != null)
        .map((p, i) => [p, i]).sort((a, b) => ((Number(a[0].rank) || 0) - (Number(b[0].rank) || 0)) || (a[1] - b[1])).map(x => x[0]);
    // alias(name): the name as shown on screen (the Arabic for the default High/Medium/Low); it matches too.
    const namesOf = (p, alias) => { const a = [norm(p.name)]; const t = alias ? norm(alias(String(p.name)) || '') : ''; if (t && t !== a[0]) a.push(t); return a; };
    function priority(list, raw, alias) {
        const prios = ordered(list), v = norm(raw);
        if (!v) return null;
        const exact = prios.find(p => namesOf(p, alias).includes(v));
        if (exact) return exact;
        const m = v.match(/^p?(\d{1,3})$/);
        if (m) { const n = Number(m[1]); return n >= 1 && n <= prios.length ? prios[n - 1] : null; }
        const starts = prios.filter(p => namesOf(p, alias).some(n => n.startsWith(v)));
        return starts.length === 1 ? starts[0] : null;
    }
    const projectsOf = list => (Array.isArray(list) ? list : []).filter(p => p && p.id != null && p.id !== 'inbox');
    function project(list, raw) {
        const v = norm(raw);
        return v ? projectsOf(list).find(p => norm(p.name) === v) || null : null;
    }
    // Returns {value, isNew}: an existing tag keeps its own spelling; a new one is stored in lower case.
    function tag(list, raw) {
        const v = norm(raw);
        if (!v) return null;
        const hit = (Array.isArray(list) ? list : []).find(t => norm(t) === v);
        return hit != null ? { value: hit, isNew: false } : { value: String(raw).trim().toLocaleLowerCase(), isNew: true };
    }
    function rankBy(items, q, nameOf) {
        if (!q) return items.slice();
        const a = [], b = [];
        for (const it of items) { const n = norm(nameOf(it)); if (n.startsWith(q)) a.push(it); else if (n.includes(q)) b.push(it); }
        return a.concat(b);
    }
    // Rows for the mention list: {kind, item, name, rank?, isNew?}.
    function suggest(kind, list, query, limit, alias) {
        const q = norm(query), max = limit || 50;
        if (kind === '!') {
            const prios = ordered(list);
            const rows = prios.map((p, i) => ({ kind, item: p, name: String(p.name), rank: i + 1 }));
            const m = q.match(/^p?(\d{1,3})$/);
            const byNum = m ? rows.filter(r => r.rank === Number(m[1])) : [];
            const shown = alias ? rows.map(r => ({ r, n: norm(alias(r.name) || '') })) : [];
            const byName = rankBy(rows, q, r => r.name).concat(shown.filter(x => x.n.startsWith(q) || x.n.includes(q)).map(x => x.r))
                .filter((r, i, all) => !byNum.includes(r) && all.indexOf(r) === i);
            return byNum.concat(byName).slice(0, max);
        }
        if (kind === '#') return rankBy(projectsOf(list), q, p => p.name).slice(0, max).map(p => ({ kind, item: p, name: String(p.name) }));
        if (kind === '@') {
            const tags = (Array.isArray(list) ? list : []).filter(t => typeof t === 'string' && t);
            const rows = rankBy(tags, q, t => t).slice(0, max).map(t => ({ kind, item: t, name: t }));
            if (q && !tags.some(t => norm(t) === q)) rows.push({ kind, item: String(query).trim().toLocaleLowerCase(), name: String(query).trim().toLocaleLowerCase(), isNew: true });
            return rows;
        }
        return [];
    }
    // Text typed for a picked row, so removing the chip gives back a token that matches again.
    const tokenOf = row => row.kind + String(row.name).replace(/\s+/g, '');
    // Phase 7.10: quick subtask fields do not parse while typing. On Enter or +, this strips the resolved tokens ($$, !priority,
    // #project, @tag) from the text and returns their values. Unknown names stay in the title as plain text.
    const QUICK = /(^|\s)([#!@][\p{L}\p{N}\p{M}_.\-]+)(?=\s|$)/gu;
    function parseQuick(raw, cat, alias) {
        const out = { text: '', bonus: false, priority: null, project: null, tags: [], newTags: [] };
        let text = String(raw == null ? '' : raw);
        if (text.includes('$$')) { out.bonus = true; text = text.replace(/\$\$/g, ' '); }
        text = text.replace(QUICK, (m, lead, tok) => {
            const kind = tok[0], value = tok.slice(1);
            if (kind === '!') { const p = priority(cat.priorities(), value, alias); if (p) { out.priority = p; return lead; } }
            else if (kind === '#') { const p = project(cat.projects(), value); if (p) { out.project = p; return lead; } }
            else if (kind === '@') {
                const t = tag(cat.tags(), value);
                if (t) { if (!out.tags.includes(t.value)) { out.tags.push(t.value); if (t.isNew) out.newTags.push(t.value); } return lead; }
            }
            return m;
        });
        out.text = text.replace(/\s+/g, ' ').trim();
        return out;
    }
    root.TaskitatorNlpMatch = { TOKEN, ACTIVE, norm, priority, project, tag, suggest, tokenOf, parseQuick };
})(globalThis);
// <<< MODULE_END: nlp-match.js >>>
// <<< MODULE_START: nlp-date.js >>>
// Phase 7.17.1: date words in task titles. Pure; `today` is the app's logical day (YYYY-MM-DD).
// opts: { order: 'eu' | 'us' (number dates only, default 'eu'), weekendStart: 0-6 (default 5), weekendEnd: 0-6 (default 6) }
//  today/tod, tomorrow/tom (also اليوم, غدا, بكرة)    weekdays (sunday/sun ... saturday/sat): the next one after today
//  next weekend: first day of the weekend              next week: first day after the weekend
//  next month: same date next month (no such date -> not a date)
//  10/jan/2026, 10/jan (European, month in words)      jan 10, 2026, jan 10, jan 10th (American, month in words)
//  10/1/2026, 10/1 (number month; order from Settings) jan, first of jan: 1 January
//  2027, first of 2027, 2027 1st: 1 January 2027       2027 jan, 2027 jan 1st: that date in 2027
// Without a year a date is always the next one (a past date moves to next year); a written year is kept as typed.
// Not accepted: YYYY/MM/DD (ISO), hyphens, a bare year that is not later than this year.
(function(root){
    const MONTHS = { jan:1, january:1, feb:2, february:2, mar:3, march:3, apr:4, april:4, may:5, jun:6, june:6, jul:7, july:7,
        aug:8, august:8, sep:9, sept:9, september:9, oct:10, october:10, nov:11, november:11, dec:12, december:12 };
    const DAYS = { sun:0, sunday:0, mon:1, monday:1, tue:2, tues:2, tuesday:2, wed:3, wednesday:3,
        thu:4, thur:4, thurs:4, thursday:4, fri:5, friday:5, sat:6, saturday:6 };
    const TODAY = new Set(['tod', 'today', 'اليوم']), TOMORROW = new Set(['tom', 'tomorrow', 'غدا', 'غداً', 'بكرة', 'بكره']);
    const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    const digits = s => String(s).replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06F0));
    const pad = n => String(n).padStart(2, '0');
    const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
    const ms = d => Date.parse(d + 'T00:00:00Z');
    const add = (d, n) => new Date(ms(d) + n * 86400000).toISOString().slice(0, 10);
    const last = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
    const valid = (y, m, d) => y >= 1970 && y <= 2999 && m >= 1 && m <= 12 && d >= 1 && d <= last(y, m);
    const exact = (y, m, d) => valid(y, m, d) ? iso(y, m, d) : null;
    const dayWord = (w, comma) => { const m = (comma ? /^(\d{1,2})(st|nd|rd|th)?,?$/ : /^(\d{1,2})(st|nd|rd|th)?$/).exec(w); return m ? Number(m[1]) : null; };
    const yearWord = w => /^\d{4}$/.test(w) ? Number(w) : null;
    const ordinalOne = w => /^1(st)?$/.test(w);
    const wday = (k, def) => { const n = Number(k); return Number.isInteger(n) && n >= 0 && n <= 6 ? n : def; };
    function upcoming(y, m, d, today) {
        if (!valid(y, m, d)) return null;
        const out = iso(y, m, d);
        return out < today ? exact(y + 1, m, d) : out;
    }
    function after(today, target) { const now = new Date(ms(today)).getUTCDay(); return add(today, ((target - now + 7) % 7) || 7); }
    function slash(a, today, order, ty) {
        const p = a.split('/');
        if (p.length < 2 || p.length > 3 || p.some(x => !x)) return null;
        if (/^\d{3,}$/.test(p[0])) return null;                     // YYYY/MM/DD is not accepted
        const year = p.length === 3 ? yearWord(p[2]) : undefined;
        if (year === null) return null;
        let d, m;
        if (has(MONTHS, p[1])) { if (!/^\d{1,2}$/.test(p[0])) return null; d = Number(p[0]); m = MONTHS[p[1]]; }
        else {
            if (!/^\d{1,2}$/.test(p[0]) || !/^\d{1,2}$/.test(p[1])) return null;
            [d, m] = order === 'us' ? [Number(p[1]), Number(p[0])] : [Number(p[0]), Number(p[1])];
        }
        return year === undefined ? upcoming(ty, m, d, today) : exact(year, m, d);
    }
    // A whole phrase (1-3 words) -> 'YYYY-MM-DD' or null.
    function resolve(words, today, opts = {}) {
        const w = (Array.isArray(words) ? words : String(words).trim().split(/\s+/)).map(x => digits(String(x || '')).toLowerCase()).filter(Boolean);
        if (!w.length || w.length > 3 || !/^\d{4}-\d{2}-\d{2}$/.test(String(today))) return null;
        const ty = Number(today.slice(0, 4)), tm = Number(today.slice(5, 7)), td = Number(today.slice(8, 10));
        const order = opts.order === 'us' ? 'us' : 'eu', ws = wday(opts.weekendStart, 5), we = wday(opts.weekendEnd, 6);
        const [a, b, c] = w;
        if (w.length === 1) {
            if (TODAY.has(a)) return today;
            if (TOMORROW.has(a)) return add(today, 1);
            if (has(DAYS, a)) return after(today, DAYS[a]);
            if (has(MONTHS, a)) return upcoming(ty, MONTHS[a], 1, today);
            const y = yearWord(a);
            if (y !== null) return y > ty ? iso(y, 1, 1) : null;
            if (a.includes('/')) return slash(a, today, order, ty);
            return null;
        }
        if (w.length === 2) {
            if (a === 'next') {
                if (b === 'week') return after(today, (we + 1) % 7);
                if (b === 'weekend') return after(today, ws);
                if (b === 'month') { const y = tm === 12 ? ty + 1 : ty, m = tm === 12 ? 1 : tm + 1; return exact(y, m, td); }
                return null;
            }
            if (has(MONTHS, a)) { const d = dayWord(b, true); return d === null ? null : upcoming(ty, MONTHS[a], d, today); }
            const y = yearWord(a);
            if (y !== null) {
                if (ordinalOne(b)) return iso(y, 1, 1);
                if (has(MONTHS, b)) return iso(y, MONTHS[b], 1);
            }
            return null;
        }
        if (a === 'first' && b === 'of') {
            if (has(MONTHS, c)) return upcoming(ty, MONTHS[c], 1, today);
            const y = yearWord(c);
            return y === null ? null : iso(y, 1, 1);
        }
        if (has(MONTHS, a)) { const d = dayWord(b, true), y = yearWord(c); return d === null || y === null ? null : exact(y, MONTHS[a], d); }
        const y = yearWord(a);
        if (y !== null && has(MONTHS, b)) { const d = dayWord(c, false); return d === null ? null : exact(y, MONTHS[b], d); }
        return null;
    }
    // The longest date phrase (up to 3 words) that ends the text. -> {date, start, raw} or null.
    function tail(text, today, opts) {
        const s = String(text || ''), sp = []; const re = /\S+/g; let m;
        while ((m = re.exec(s))) sp.push({ text: m[0], start: m.index });
        for (let n = Math.min(3, sp.length); n >= 1; n--) {
            const part = sp.slice(sp.length - n), date = resolve(part.map(x => x.text), today, opts);
            if (date) return { date, start: part[0].start, raw: part.map(x => x.text).join(' ') };
        }
        return null;
    }
    root.TaskitatorNlpDate = { resolve, tail };
    if (typeof module !== 'undefined' && module.exports) module.exports = root.TaskitatorNlpDate;
})(globalThis);
// <<< MODULE_END: nlp-date.js >>>
// <<< MODULE_START: recurrence-ui.js >>>
// File: recurrence-ui.js
(function () {
    'use strict';
    const Core = window.TaskitatorRecurrence;
    const KEY = 'taskitator_recurrence_state';
    const empty = () => ({ series: [], history: [] });
    const state = () => window.TaskitatorEditorDraft?.recurrence || JSON.parse(localStorage.getItem(KEY) || JSON.stringify(empty()));
    const tasks = () => window.TaskitatorEditorDraft?.tasks || window.TaskitatorApp?.getTasks() || JSON.parse(localStorage.getItem('taskitator_tasks') || '[]');
    const settings = () => JSON.parse(localStorage.getItem('taskitator_settings') || '{}');
    const today = () => Core.today(Date.now(), Number(settings().day_start_hour) || 0);
    function persist(snapshot) {
        if(window.TaskitatorEditorDraft&&(snapshot.tasks===window.TaskitatorEditorDraft.tasks||snapshot.recurrence_state===window.TaskitatorEditorDraft.recurrence)){Object.assign(window.TaskitatorEditorDraft,{tasks:snapshot.tasks,recurrence:snapshot.recurrence_state});return;}
        const beforeState=localStorage.getItem(KEY),beforeTasks=localStorage.getItem('taskitator_tasks');
        try {
            localStorage.setItem(KEY,JSON.stringify(snapshot.recurrence_state));
            localStorage.setItem('taskitator_tasks',JSON.stringify(snapshot.tasks));
        } catch(err) {
            localStorage.removeItem(KEY);localStorage.removeItem('taskitator_tasks');
            if(beforeState!==null)localStorage.setItem(KEY,beforeState);
            if(beforeTasks!==null)localStorage.setItem('taskitator_tasks',beforeTasks);
            window.TaskitatorNotify('Could not save recurring data. The previous saved copy was kept. If storage is full, reduce reference-file sizes or export a backup before cleaning old data.');
            throw err;
        }
    }
    function save(data, list = tasks()) {
        const result = Core.reconcile({ tasks: list, recurrence_state: data, settings: settings() });
        persist(result.snapshot);
        if(window.TaskitatorEditorDraft)return;
        window.SyncEngine?.markLocalModified();
        window.TaskitatorApp?.loadStorage(); window.TaskitatorApp?.renderUnifiedView();
        window.dispatchEvent(new CustomEvent('taskitator-tasks-updated'));
    }
    function element(tag, text, parent) {
        const e = document.createElement(tag); if (text !== undefined) e.textContent = text;
        if (parent) parent.append(e); return e;
    }
    function button(text, parent, fn) {
        const e = element('button', text, parent); e.type = 'button'; e.className = 'icon-btn'; e.style.marginBlock = '6px'; e.style.marginInline = '0 4px'; e.onclick = fn; return e;
    }
    // Same PRO pill as Dynamic Priority and Consecutive.
    function proButton(text, parent, fn) {
        const b = button(text, parent, fn), pill = element('span', 'PRO', b); pill.className = 'pro-feature-pill'; pill.style.marginInlineStart = '8px'; return b;
    }
    function input(label, type, value, parent) {
        const wrap = element('label', label, parent); wrap.style.cssText = 'display:block;margin:12px 0;color:var(--text-color)';
        const e = element('input', undefined, wrap); e.type = type; e.value = value || ''; e.style.cssText = 'display:block;width:100%;box-sizing:border-box;margin-top:6px;padding:9px'; return e;
    }
    function dialog(title) {
        const d = document.createElement('dialog'); d.className = 'recurrence-dialog';
        d.style.cssText = 'width:min(90vw,560px);box-sizing:border-box;max-height:88vh;overflow:auto;background:var(--card-bg,#0f1d3a);color:var(--text-color,#fff);border:1px solid #456;border-radius:14px;padding:22px;z-index:20000';
        element('h2', title, d); button('Close', d, () => d.close()); d.addEventListener('close', () => d.remove()); document.body.append(d); d.showModal(); return d;
    }
    function scheduleForm(parent, initial = { kind: 'daily', start: today(), end: '' }, optional = false) {
        const label = element('label', 'Repeat', parent); label.style.display = 'block';
        const select = element('select', undefined, label); select.style.cssText = 'display:block;padding:9px;width:100%;margin:6px 0';
        const kinds = [['daily','Daily'],['weekdays','Selected weekdays'],['monthly','Monthly - start-date day'],['month_day','Date of month'],['half_yearly','Every six months'],['yearly','Yearly']];
        if (optional) kinds.unshift(['none','Does not repeat']);
        kinds.forEach(([value,text]) => { const o = element('option', text, select); o.value = value; }); select.value = optional ? 'none' : initial.kind;
        const box = element('div', undefined, parent);
        const start = input('Start date', 'date', initial.start, box), end = input('End date (optional)', 'date', initial.end, box);
        const day = input('Day of month (1-31)', 'number', initial.day || 1, box); day.min = '1'; day.max = '31';
        const weekdays = element('div', undefined, box); element('p','Repeat on these days:', weekdays);
        const checks = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map((name, index) => {
            const label = element('label', name, weekdays); label.style.cssText = 'display:inline-flex;gap:4px;margin:7px';
            const cb = element('input', undefined, label); cb.type = 'checkbox'; cb.checked = (initial.weekdays || [1]).includes(index); return cb;
        });
        const change = () => { box.hidden = select.value === 'none'; day.parentElement.hidden = select.value !== 'month_day'; weekdays.hidden = select.value !== 'weekdays'; };
        select.onchange = change; change();
        return { get: () => select.value === 'none' ? null : Core.schedule({ kind: select.value, start: start.value, end: end.value, day: Number(day.value), weekdays: checks.flatMap((cb,i) => cb.checked ? [i] : []) }), reset: () => { select.value = 'none'; start.value = today(); end.value = ''; change(); } };
    }
    async function captureReferences(list, id) {
        for (const t of Core.subtree(list, id)) {
            if (!t.ai_locked || t.reference_inline_data) continue;
            const rec = await window.ExemplarStore?.getExemplar(t.id);
            if (rec?.inline_data) t.reference_inline_data = { inline_data: rec.inline_data };
        }
    }
    let createControl;
    async function attachCreated(id, list) {
        const config = createControl?.get(); if (!config) return;
        const session=localStorage.getItem('taskitator_session_id');
        await captureReferences(list, id);
        if(session!==localStorage.getItem('taskitator_session_id'))throw new Error('Account changed while preparing recurrence.');
        const data = state(); Core.start(list, data, id, config, 'repeat_' + crypto.randomUUID().replace(/-/g,''));
        persist({tasks:list,recurrence_state:data});
    }
    function validCreate(parentId) {
        const config = createControl?.get(); if (!config) return;
        if (parentId) {
            let p = tasks().find(t => t.id === parentId); const seen = new Set();
            while (p && !seen.has(p.id)) { seen.add(p.id); if (p.recurrence_series_id) throw new Error('This subtask uses its parent’s repeat schedule.'); p = tasks().find(t => t.id === p.parent_id); }
        }
    }
    function bindTask(id) {
        const form = document.getElementById('taskEditForm') || document.getElementById('taskDetailForm');
        const task = tasks().find(t => t.id === id); if (!task) return;
        let wrap = document.getElementById('recurrenceTaskControls');
        const parent = form || document.getElementById('taskDetailModal')?.querySelector('.modal-box'); if (!parent) return;
        if (!wrap) { wrap = element('div', undefined, parent); wrap.id = 'recurrenceTaskControls'; wrap.style.cssText='margin:16px 0;padding:12px;border:1px solid var(--border-color);border-radius:8px'; }
        const sub=document.getElementById('detailSubtasksList')?.parentElement;
        if(sub?.parentElement)sub.parentElement.insertBefore(wrap,sub);
        wrap.replaceChildren();
        const series = Core.seriesFor(state(), task);
        element('p', series ? (series.enabled ? 'Repeating branch: '+series.schedule.kind.replace(/_/g,' ') : 'Repetition stopped. You can still finish the current task.') : 'This task does not repeat.', wrap);
        button(series ? 'Recurrence & future criteria' : 'Set up recurrence', wrap, () => open(id));
        if (series) {
            const label = element('label', 'Apply ordinary task edits to:', wrap);
            const scope = element('select', undefined, label); scope.id = 'recurrenceEditScope'; scope.style.cssText='display:block;padding:8px;margin:6px 0;width:100%';
            [['one','This occurrence'],['future','This and future occurrences']].forEach(([v,t]) => { const o = element('option',t,scope);o.value=v; });
            element('small','Due-date changes apply to this occurrence. Use “Recurrence & future criteria” to change future dates or requirements.',wrap);
        }
    }
    async function applyEdit(task) {
        const data = state(), s = Core.seriesFor(data, task); if (!s) return;
        if (document.getElementById('recurrenceEditScope')?.value === 'future') {
            // Keep future-only validated criteria intact when ordinary fields are edited.
            const {title,raw_title,description,tags,priority_id,project_id,is_bonus,strict_prerequisites} = task;
            const fields={title,raw_title,description,tags,priority_id,project_id,is_bonus,strict_prerequisites,dynamic_priority_target:task.dynamic_priority_target??null,dynamic_bonus:task.dynamic_bonus===true};
            const node=s.nodes.find(n=>n.key===task.recurrence_node_id);
            if(task.ai_locked && !node.task.ai_locked){
                Object.assign(fields,{ai_locked:true,proof_criteria:task.proof_criteria,raw_proof_criteria:task.raw_proof_criteria});
                const ref=await window.ExemplarStore?.getExemplar(task.id);
                if(ref?.inline_data){data.reference_files ||= {};const key='ref_'+crypto.randomUUID().replace(/-/g,'');data.reference_files[key]={inline_data:ref.inline_data};task.reference_id=key;fields.reference_id=key;}
            }
            Core.updateNode(data,task,fields);
        }
        if(window.TaskitatorEditorDraft)window.TaskitatorEditorDraft.recurrence=data;
        else localStorage.setItem(KEY,JSON.stringify(data));
    }
    function open(id) {
        const list = tasks(), task = list.find(t => t.id === id); if (!task) return;
        const data = state(), s = Core.seriesFor(data, task);
        const d = dialog('Recurring task'); const feedback = element('p','',d); feedback.style.color='#ffbc65';
        if (!s) {
            const form = scheduleForm(d); button('Start repeating this branch',d,async () => {
                try { const config=form.get(); await captureReferences(list,id); Core.start(list,data,id,config,'repeat_'+crypto.randomUUID().replace(/-/g,'')); save(data,list);d.close();bindTask(id); } catch(e){feedback.textContent=e.message;}
            }); return;
        }
        const isRoot = s.current_root_id === id;
        element('p', isRoot ? 'This task and its subtasks repeat together.' : 'This subtask repeats with its parent. Complete the whole repeating task to start the next occurrence.',d);
        if (isRoot) {
            const form = scheduleForm(d,s.schedule);
            button('Save schedule for future occurrences',d,() => {
                try { s.schedule=form.get();save(data,list);d.close();bindTask(id); }catch(e){feedback.textContent=e.message;}
            });
            if (s.enabled) button('Stop future repetition',d,async () => {
                if (!(await window.TaskitatorConfirm({ title: 'Stop future occurrences?', message: 'The current task and its proof requirements stay active.', confirmLabel: 'Stop repeating', tone: 'danger' }))) return;
                s.enabled=false;s.stopped_reason='Stopped by user';save(data,list);d.close();bindTask(id);
            });
            else if (task.status==='active') button('Resume future repetition',d,() => {s.enabled=true;delete s.stopped_reason;save(data,list);d.close();bindTask(id);});
        }
        const node=s.nodes.find(n=>n.key===task.recurrence_node_id);
        if (task.ai_locked && node) {
            element('h3','Proof criteria - future occurrences only',d);
            const area=element('textarea',undefined,d);area.value=node.task.proof_criteria||'';area.rows=5;area.style.cssText='width:100%;box-sizing:border-box;padding:9px';
            element('p','Changes apply to future occurrences. Criteria must pass a new check with a score of at least 7/10.',d);
            const file=input('Replace future reference (optional, photo or PDF, up to 5 MB)','file','',d);file.accept='image/jpeg,image/png,image/webp,image/heic,application/pdf';
            const removeLabel=element('label','Remove future reference',d);const remove=element('input',undefined,removeLabel);remove.type='checkbox';
            const saveButton=button('Validate & save future criteria',d,async () => {
                const text=area.value.trim();if (!text || /\{[^}]+\}|\[[^\]]+\]/.test(text)){feedback.textContent='Enter concrete criteria with all placeholders filled in.';return;}
                const user=window.SyncEngine?.getConfig().username, session=localStorage.getItem('taskitator_session_id'), revision=localStorage.getItem('taskitator_local_revision');
                saveButton.disabled=true, saveButton.classList.toggle('is-loading', true);
                try {
                    let exemplar=file.files[0]||null;
                    if (exemplar) {const check=TaskitatorEngine.AuditEngine.validateFile(exemplar);if(!check.valid)throw new Error(check.error);}
                    if (!exemplar && !remove.checked && (node.task.reference_inline_data || data.reference_files?.[node.task.reference_id])) {
                        const ref=(node.task.reference_inline_data || data.reference_files[node.task.reference_id]).inline_data;
                        const bytes=Uint8Array.from(atob(ref.data),c=>c.charCodeAt(0));exemplar=new File([bytes],'reference',{type:ref.mime_type});
                    }
                    const engine=TaskitatorEngine.AuditEngine;
                    // This is deliberately a fresh validation, including replacement reference content.
                    TaskitatorEngine._criteriaValidationCache.clear();
                    feedback.textContent='Validating future criteria…';
                    const result=await engine.validateCriteria(text,node.task.title,exemplar);
                    if(!result.success||!result.passed||result.score<7)throw new Error(result.error||result.critique||'Criteria must score at least 7/10.');
                    if (user!==window.SyncEngine?.getConfig().username || session!==localStorage.getItem('taskitator_session_id') || revision!==localStorage.getItem('taskitator_local_revision')) throw new Error('Account or tasks changed during validation. Reopen this dialog and try again.');
                    node.task.proof_criteria=text;node.task.raw_proof_criteria=text;
                    if(remove.checked){delete node.task.reference_inline_data;delete node.task.reference_id;}
                    if(file.files[0]){data.reference_files ||= {};const refId='ref_'+crypto.randomUUID().replace(/-/g,'');data.reference_files[refId]=await engine.fileToBase64(file.files[0]);node.task.reference_id=refId;delete node.task.reference_inline_data;}
                    if (user!==window.SyncEngine?.getConfig().username || session!==localStorage.getItem('taskitator_session_id') || revision!==localStorage.getItem('taskitator_local_revision')) throw new Error('Account or tasks changed. Reopen this dialog.');
                    save(data,list);feedback.textContent='Validated '+result.score+'/10. Saved for future occurrences. Current criteria unchanged.';
                }catch(e){feedback.textContent=e.message;}finally{saveButton.disabled=false, saveButton.classList.toggle('is-loading', false);}
            });
        }
    }
    function overview() {
        const d=dialog('Recurring tasks & history'),data=state();
        proButton('Study plans',d,async()=>{const result=await window.TaskitatorStudy?.open();if(result?.status==='pro_required')window.TaskitatorNotify(result.message);});
        if(!data.series.length)element('p','Open a task’s details to set up recurrence, or choose Repeat when creating a task.',d);
        for(const s of data.series){const root=tasks().find(t=>t.id===s.current_root_id);element('h3',root?.title||s.nodes[0]?.task.title||'Recurring task',d);element('p',(s.enabled?'Repeating':'Stopped')+' · '+s.schedule.kind.replace(/_/g,' ')+' · Current date: '+s.current_date,d);if(root)button('Manage branch',d,()=>{d.close();open(root.id);});}
        element('h3','Occurrence history (latest 500)',d);
        for(const h of [...data.history].reverse()){element('p',h.title+' · '+h.due_date+' · '+h.outcome+' · '+(window.TaskitatorI18n?.dateTime(h.ended_at) ?? new Date(h.ended_at).toLocaleString()),d);}
        if(!data.history.length)element('p','No recurring-task history yet.',d);
    }
    window.addEventListener('taskitator-auth-ready',()=>{
        const form=document.getElementById('taskCreateForm');if(form){const wrap=element('fieldset',undefined,form);wrap.style.cssText='margin:14px 0;border:1px solid var(--border-color);border-radius:8px;padding:12px';element('legend','Recurrence',wrap);const sub=document.getElementById('subtaskBuilderList')?.parentElement;if(sub?.parentElement)sub.parentElement.insertBefore(wrap,sub);createControl=scheduleForm(wrap,undefined,true);proButton('Study plans',wrap,async()=>{const r=await window.TaskitatorStudy?.open({title:document.getElementById('taskTitleInput')?.value||''});if(r?.status==='pro_required')window.TaskitatorNotify(r.message);});}
        const nav=document.querySelector('.sidebar nav')||document.querySelector('nav');if(nav){const b=button('Recurring tasks',nav,overview);if(window.TaskitatorIcons&&nav.id==='drawerNavLinks')b.insertAdjacentHTML('afterbegin',window.TaskitatorIcons.icon('recurring')+' ');else b.textContent='↻ Recurring tasks';}
    });
    window.TaskitatorRecurrenceUI={state,save,persist,attachCreated,validCreate,bindTask,applyEdit,resetCreate:()=>createControl?.reset(),createConfig:()=>createControl?.get()||null,overview};
})();

// <<< MODULE_END: recurrence-ui.js >>>
// <<< MODULE_START: components.js >>>
// File: components.js
/**
 * Taskitator task-editor components. Classic script; no imports or build step.
 * Owns editor/audit state and UI wiring. The core is supplied through Host API v1.
 * See MODULES.md for the contract and independent maintenance rules.
 */
window.TaskitatorComponents = Object.freeze({
    apiVersion: 1,
    create(host) {
        if (!host || host.apiVersion !== 1) {
            throw new Error('TaskitatorComponents requires Host API version 1.');
        }
        const required = {
            tasks: ['getAll', 'reload', 'save', 'sort', 'descendants', 'shieldedAncestor',
                'hasUncompletedDescendant', 'remove',
                'moveProject', 'setStatus', 'finalize'],
            catalogs: ['projects', 'tags', 'priorities', 'lowestPriority', 'addTag'],
            view: ['current', 'refresh'],
            rules: ['bypassActive', 'strictCriteria'],
            effects: ['auditSuccess'],
            clock: ['today'],
            breaks: ['today']
        };
        for (const [group, methods] of Object.entries(required)) {
            for (const method of methods) {
                if (typeof host[group]?.[method] !== 'function') {
                    throw new Error(`TaskitatorComponents requires host.${group}.${method}().`);
                }
            }
        }
        let initialized = false;
        let pendingAuditTaskId = null;
        const pendingProofApprovals=new Map();
        let activeDetailTaskId = null;
        // Where the open editor came from. 'calendar' blocks completion inside the panel (Phase 4.0).
        let detailOrigin = null;
        // Phase 4.1: true while the subtask list is in hand-arranging mode (arrows instead of completion circles). Not saved anywhere.
        let manualSort = false;
        let graceTicker = null;
        const liveHost=host;
        let draft=null,editBaseline='',removeEditReference=false;
        // The Pro check for consecutive numbering runs once, when the box is ticked. Its result is held here (as a
        // promise, so overlapping requests share the one check) until Save Changes or until the editor is discarded.
        // Every quick subtask after the tick reads it instantly instead of asking the server again.
        // Denials and errors are dropped, so the next tick checks again; an allowed result lapses at its expiry.
        let consecutiveGrant=null;
        function clearConsecutiveGrant(){consecutiveGrant=null;}
        function grantConsecutive(){
            const held=consecutiveGrant;
            if(held&&!(held.expires_at!==null&&held.expires_at<=Date.now()))return held.promise;
            const grant={expires_at:null};
            grant.promise=(async()=>{
                const client=window.TaskitatorPro;
                if(!client?.checkConsecutiveEntitlement)return {allowed:false,status:'error',message:'Could not verify Taskitator Pro status right now. Ordinary manual subtask creation remains available — please retry the Pro consecutive option in a moment.'};
                const check=await client.checkConsecutiveEntitlement();
                if(check.allowed)grant.expires_at=check.expires_at??null;
                return check;
            })();
            consecutiveGrant=grant;
            const drop=()=>{if(consecutiveGrant===grant)consecutiveGrant=null;};
            grant.promise.then(check=>{if(!check.allowed)drop();},drop);
            return grant.promise;
        }
        const copy=v=>JSON.parse(JSON.stringify(v));
        function controls(){const m=document.getElementById('taskDetailModal');return JSON.stringify([...(m?.querySelectorAll?.('input,textarea,select,[contenteditable]')||[])].map(e=>[e.id,e.type==='checkbox'?e.checked:e.isContentEditable?e.textContent:e.value,e.files?[...e.files].map(f=>[f.name,f.size]):null]));}
        function dirty(){return draft&&(JSON.stringify(draft.tasks)!==draft.originalTasks||JSON.stringify(draft.recurrence)!==draft.originalRecurrence||draft.savedCriteria||draft.newTags?.length||controls()!==editBaseline||pendingEditExemplarFile||removeEditReference||JSON.stringify([...editModalSelectedTags])!==draft.tags||editModalSelectedPriority!==draft.priority||editModalSelectedProject!==draft.project||editModalIsBonus!==draft.bonus);}
        function discardDraft(){if(dirty()&&!confirm('Changes unsaved. Discard your changes?'))return false;draft=null;clearConsecutiveGrant();window.TaskitatorEditorDraft=null;return true;}
        // ---- Dynamic Priority controls (free) -------------------------------------------------------------
        const dpGeneration={create:0,edit:0};
        const dpEls=p=>({box:document.getElementById(p+'DynamicPriorityCheckbox'),opts:document.getElementById(p+'DynamicPriorityOptions'),sel:document.getElementById(p+'DynamicPriorityTarget'),note:document.getElementById(p+'DynamicPriorityNotice')});
        // Dynamic Priority is free (Phase 6.1.1): no entitlement check.
        async function dpEntitlement(){return {allowed:true,unavailable:false};}
        function dpMessage(){return '';}
        // Synchronous part fills the controls (so dirty-form baselines are correct); entitlement is applied after.
        function dpSetup(p,{target=null,locked=false}){
            const {box,opts,sel,note}=dpEls(p);if(!box||!sel)return;
            const gen=++dpGeneration[p],prios=[...(host.catalogs.priorities()||[])].sort((a,b)=>a.rank-b.rank),lowest=host.catalogs.lowestPriority();
            sel.innerHTML='';
            for(const pr of prios){const o=document.createElement('option');o.value=pr.id;o.textContent=pr.name;sel.appendChild(o);}
            const known=target&&prios.some(pr=>pr.id===target);
            if(target&&!known){const missing=document.createElement('option');missing.value=target;missing.textContent='Unavailable priority';sel.appendChild(missing);}
            sel.value=target||lowest||'';
            box.checked=Boolean(target);box.disabled=false;sel.disabled=false;
            if(opts)opts.style.display=box.checked?'block':'none';
            if(note){note.style.display='none';note.textContent='';}
            const show=text=>{if(note){note.textContent=text;note.style.display=text?'block':'none';}};
            if(target&&!known)show('The previously chosen priority no longer exists. Pick a new one or turn this off.');
            box.onchange=()=>{if(opts)opts.style.display=box.checked?'block':'none';};
            void gen;
        }
        const dpValue=p=>{const {box,sel}=dpEls(p);return box&&sel&&box.checked&&sel.value?sel.value:null;};
        // Returns false (after telling the user) when a requested change cannot be made.
        async function dpCommit(p,task,locked,had){
            const want=dpValue(p),current=had??null;
            if(!dpEls(p).box || !dpEls(p).sel || want===current)return true;
            
            if(want===null){delete task.dynamic_priority_target;return true;}
            task.dynamic_priority_target=want;return true;
        }
        // Opening an editor makes no network call. Ticking the box performs the one online check.
        function refreshConsecutive(){for(const id of ['createConsecutiveToggle','detailConsecutiveToggle']){const e=document.getElementById(id);if(e){e.disabled=false;e.title='';}}}
        function commitDraft(){
            if(!draft)return false;if(draft.session!==localStorage.getItem('taskitator_session_id')){window.TaskitatorNotify('Your account changed. Reopen the editor.');return false;}
            liveHost.tasks.reload();const current=liveHost.tasks.getAll(),original=JSON.parse(draft.originalTasks),changes=draft.tasks.filter(t=>JSON.stringify(t)!==JSON.stringify(original.find(o=>o.id===t.id)));
            if(changes.some(t=>JSON.stringify(current.find(o=>o.id===t.id))!==JSON.stringify(original.find(o=>o.id===t.id)))){window.TaskitatorNotify('This task changed elsewhere. Reopen the editor before saving.');return false;}
            const changedRecurrence=JSON.stringify(draft.recurrence)!==draft.originalRecurrence;
            if(changedRecurrence&&JSON.stringify(JSON.parse(localStorage.getItem('taskitator_recurrence_state')||'{"series":[],"history":[]}'))!==draft.originalRecurrence){window.TaskitatorNotify('The repeat schedule changed elsewhere. Reopen the editor.');return false;}
            if(changedRecurrence)localStorage.setItem('taskitator_recurrence_state',JSON.stringify(draft.recurrence));
            for(const tag of draft.newTags||[])liveHost.catalogs.addTag(tag);
            if(draft.savedCriteria)localStorage.setItem('taskitator_saved_criteria',JSON.stringify(draft.savedCriteria));
            // Phase 6.1.1: refuse phone-lock loosenings locally (the Worker refuses them too).
            {const SC=window.TaskitatorStatusCount;if(SC&&!window.TaskitatorEngine?.EmergencyManager?.isBypassActive?.()){
                let st={};try{st=JSON.parse(localStorage.getItem('taskitator_settings')||'{}')||{};}catch(e){}
                const day=liveHost.clock?.today?.()||window.TaskitatorTime.day(),after=current.map(o=>changes.find(t=>t.id===o.id)||o).concat(changes.filter(t=>!current.some(o=>o.id===t.id)));
                const l=SC.loosenings({tasks:current,settings:st},{tasks:after,settings:st},day);
                if(l.tasks.length&&SC.pending(current,day,st)){window.TaskitatorNotify(l.tasks[0].message+' Nothing was saved.');return false;}}}
            for(const t of changes){const i=current.findIndex(o=>o.id===t.id);if(i<0)current.push(t);else current[i]=t;}
            draft=null;window.TaskitatorEditorDraft=null;clearConsecutiveGrant();liveHost.tasks.save();return true;
        }
        host={...host,tasks:{...host.tasks,getAll:()=>draft?draft.tasks:liveHost.tasks.getAll(),reload:()=>{if(!draft)liveHost.tasks.reload();},save:()=>{if(!draft)liveHost.tasks.save();},moveProject:(id,project)=>{if(draft){for(const t of TaskitatorRecurrence.subtree(draft.tasks,id))t.project_id=project;}else liveHost.tasks.moveProject(id,project);}}};
        host.catalogs={...host.catalogs,tags:()=>[...liveHost.catalogs.tags(),...(draft?.newTags||[])],addTag:tag=>{if(draft){draft.newTags||=[];if(!draft.newTags.includes(tag)&&!liveHost.catalogs.tags().includes(tag))draft.newTags.push(tag);}else liveHost.catalogs.addTag(tag);}};
        host.tasks.descendants=id=>draft?TaskitatorRecurrence.subtree(draft.tasks,id).filter(t=>t.id!==id):liveHost.tasks.descendants(id);
        let criteriaValidationState = { validated: false, score: 0, isTemplate: false, isSavedCriteria: false, savedCriteriaText: '' };
        let editCriteriaValidationState = { validated: false, score: 0, isTemplate: false, isSavedCriteria: false, savedCriteriaText: '' };
        let pendingEditExemplarFile = null;
        let cachedTemplates = null;
        let activeTemplateTarget = 'create'; // 'create' | 'edit'
        let currentTemplatesTab = 'templates'; // 'templates' | 'saved'

        // Modal Selection State
        const createModalSelectedTags = new Set();
        let createModalSelectedPriority = null;
        let createModalSelectedProject = 'inbox';
        let createModalIsBonus = false;
        let activeCreateDraftId = null;

        const editModalSelectedTags = new Set();
        let editModalSelectedPriority = null;
        let editModalSelectedProject = 'inbox';
        let editModalIsBonus = false;
        let editAssignToday = false; // Phase 6.1.1: undated AI-locked task assigned to today

        // Mr. Study Gamification State
        let activeMrStudyRules = [];
        let isMrStudyLinked = false;

        // =========================================================================
        // Saved Criteria Store & Storage Helpers (Max 6, Max 4 Exemplars <= 4MB)
        // =========================================================================
        const SAVED_CRITERIA_KEY = 'taskitator_saved_criteria';
        // Limits live in saved-criteria.js (shared with the Worker): free 5 / Pro 100, exemplars 4 / 10, 8 MB of exemplars together.
        const SC = window.TaskitatorSavedCriteria;
        let savedIsPro = false;
        async function refreshSavedPro() {
            try { const s = await window.TaskitatorPro?.getStatus?.(); savedIsPro = Boolean(s && s.isPro); } catch (_) { savedIsPro = false; }
            return savedIsPro;
        }

        function getSavedCriteria() {
            if(draft?.savedCriteria)return draft.savedCriteria;
            try {
                return JSON.parse(localStorage.getItem(SAVED_CRITERIA_KEY) || '[]');
            } catch (e) {
                return [];
            }
        }

        function saveSavedCriteriaList(list) {
            if(draft){draft.savedCriteria=list;updateSavedCriteriaBadge();return;}
            localStorage.setItem(SAVED_CRITERIA_KEY, JSON.stringify(list));
            if (window.SyncEngine && typeof SyncEngine.markLocalModified === 'function') {
                SyncEngine.markLocalModified();
                SyncEngine.scheduleAutoPush();
            }
            updateSavedCriteriaBadge();
        }

        function updateSavedCriteriaBadge() {
            const badge = document.getElementById('savedCriteriaCountBadge');
            if (badge) {
                const count = getSavedCriteria().length;
                badge.textContent = `${count}/${SC.limits(savedIsPro).items}`;
            }
        }

        async function fileToBase64Payload(file) {
            if (!file) return null;
            return new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => {
                    resolve({
                        fileName: file.name || 'exemplar',
                        mimeType: file.type || 'application/octet-stream',
                        fileSize: file.size || 0,
                        data: String(reader.result).split(',')[1] || ''
                    });
                };
                reader.onerror = reject;
                reader.readAsDataURL(file);
            });
        }

        function base64PayloadToFile(payload) {
            if (!payload || !payload.data) return null;
            try {
                const byteChars = atob(payload.data);
                const byteNums = new Array(byteChars.length);
                for (let i = 0; i < byteChars.length; i++) {
                    byteNums[i] = byteChars.charCodeAt(i);
                }
                const byteArray = new Uint8Array(byteNums);
                const blob = new Blob([byteArray], { type: payload.mimeType || 'application/octet-stream' });
                return new File([blob], payload.fileName || 'exemplar', { type: payload.mimeType || 'application/octet-stream' });
            } catch (e) {
                console.warn('[SavedCriteria] Failed to reconstruct file from base64:', e);
                return null;
            }
        }

        // =========================================================================
        // Smart Criteria Variable Linker Helper Engine
        // =========================================================================
        const SmartCriteriaEngine = {
            parseTitle(rawInput) {
                const raw = String(rawInput || '');
                const varMap = {};
                const cleanTitle = raw.replace(/\{([^=]+)==([^}]+)\}/g, (match, key, value) => {
                    const cleanKey = key.trim().toLowerCase();
                    const cleanVal = value.trim();
                    varMap[cleanKey] = cleanVal;
                    return cleanVal;
                }).trim();

                return {
                    cleanTitle: cleanTitle.replace(/\s+/g, ' '),
                    varMap
                };
            },

            resolveCriteria(criteriaText, varMap = {}) {
                let text = String(criteriaText || '');
                const unresolvedKeys = [];

                text = text.replace(/\{([^=}]+)\}/g, (match, key) => {
                    const cleanKey = key.trim().toLowerCase();
                    if (Object.prototype.hasOwnProperty.call(varMap, cleanKey)) {
                        return varMap[cleanKey];
                    }
                    unresolvedKeys.push(cleanKey);
                    return match;
                });

                const hasUnresolved = unresolvedKeys.length > 0 || /\{[^}]+\}/.test(text);

                return {
                    resolvedText: text.trim(),
                    hasUnresolved,
                    unresolvedKeys
                };
            },

            validateCriteriaForSubmission(criteriaText, varMap = {}) {
                const { resolvedText, hasUnresolved, unresolvedKeys } = this.resolveCriteria(criteriaText, varMap);
                if (hasUnresolved) {
                    const missingList = unresolvedKeys.length > 0 ? unresolvedKeys.join(', ') : 'unknown';
                    window.TaskitatorNotify(`Criteria Error: Unresolved variable placeholder(s) detected: {${missingList}}.\nPlease define all referenced variables in the task title using the format: Task Title {${missingList}==value}.`);
                    return { valid: false, resolvedText: criteriaText };
                }
                return { valid: true, resolvedText };
            },

            reverseSubstitute(resolvedText, varMap = {}) {
                let text = String(resolvedText || '');
                for (const [key, val] of Object.entries(varMap)) {
                    if (val && String(val).trim()) {
                        const escapedVal = String(val).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                        const regex = new RegExp(escapedVal, 'g');
                        text = text.replace(regex, `{${key}}`);
                    }
                }
                return text;
            },

            incrementConsecutiveNum(text) {
                if (!text) return text;
                return text.replace(/\{num==(\d+)\}/i, (match, digits) => {
                    const nextVal = parseInt(digits, 10) + 1;
                    return `{num==${nextVal}}`;
                });
            },

            // Phase 7.17.1 consecutive ranges and values (replaces Auto create).
            //   {num==1,2,4-6,9,11-13}                   -> 1, 2, 4, 5, 6, 9, 11, 12, 13 (in the order written)
            //   {num==1-10,[1-4:!1,@school_5-10:!3]}      -> parameters per part: commas between parameters,
            //                                              underscores between parts; a part is one number or a-b.
            // Parameters: !priority, @tag, #project, $$. No spaces anywhere. On a conflict (two priorities or two projects
            // for one number) the first one written wins for that number only. Any mistake returns {ok:false}: the caller
            // keeps the text as a plain subtask. RANGE_MAX only protects the device's storage. {num==X} alone is not a range.
            RANGE_MAX: 1000,
            hasRangePattern(text) {
                return /\{num==(?!\d+\})[^}]*\}/i.test(String(text || ''));
            },
            PARAM: /^(\$\$|[!@#][\p{L}\p{N}\p{M}_.\-]+)$/u,
            parseRange(inner) {
                const src = String(inner || '');
                if (/\s/.test(src)) return null;
                const m = /^(\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*)(?:,\[([^\[\]]+)\])?$/.exec(src);
                if (!m) return null;
                const nums = [], seen = new Set();
                for (const part of m[1].split(',')) {
                    const [a, b] = part.split('-').map(Number), hi = b === undefined ? a : b;
                    if (!(a <= hi)) return null;
                    if (hi - a >= this.RANGE_MAX) return { tooMany: true };
                    for (let n = a; n <= hi; n++) { if (seen.has(n)) return null; seen.add(n); nums.push(n); }
                    if (nums.length > this.RANGE_MAX) return { tooMany: true };
                }
                const min = Math.min(...nums), max = Math.max(...nums), groups = [];
                if (m[2] !== undefined) {
                    for (const g of m[2].split(/_(?=\d+(?:-\d+)?:)/)) {
                        const gm = /^(\d+)(?:-(\d+))?:(.+)$/.exec(g);
                        if (!gm) return null;
                        const a = Number(gm[1]), b = gm[2] === undefined ? a : Number(gm[2]);
                        if (!(a <= b) || a < min || b > max) return null;
                        const params = gm[3].split(',');
                        if (!params.every(x => this.PARAM.test(x))) return null;
                        groups.push({ from: a, to: b, params });
                    }
                }
                return { nums, groups, min, max };
            },
            // First one of each kind wins (priority !, project #, bonus $$); tags add up without repeats.
            mergeParams(list) {
                const out = [], kinds = new Set();
                for (const p of list) {
                    const k = p === '$$' ? '$' : p[0];
                    if (k === '@') { if (!out.includes(p)) out.push(p); continue; }
                    if (kinds.has(k)) continue;
                    kinds.add(k); out.push(p);
                }
                return out;
            },
            expandConsecutiveRange(text, extra = []) {
                const raw = String(text || '');
                const m = /\{num==([^}]*)\}/i.exec(raw);
                const r = m && this.parseRange(m[1]);
                if (!r) return { ok: false };
                if (r.tooMany) return { ok: false, tooMany: true };
                const tokens = new Set();
                const items = r.nums.map(n => {
                    const own = r.groups.filter(g => n >= g.from && n <= g.to).flatMap(g => g.params);
                    const params = this.mergeParams(own.concat(extra));
                    params.forEach(p => tokens.add(p));
                    const item = raw.slice(0, m.index) + `{num==${n}}` + raw.slice(m.index + m[0].length);
                    return params.length ? item.replace(/\s+$/, '') + ' ' + params.join(' ') : item;
                });
                return { ok: true, items, count: items.length, from: r.min, to: r.max, params: r.groups.length > 0, tokens: [...tokens] };
            },
            // Phase 7.17 confirmation tiers. Without values: up to 10 none, 11-20 theme colour, 21+ red.
            // With values: up to 5 none, 6-10 theme colour, 11+ red.
            rangeTier(count, params) {
                const [quiet, theme] = params ? [5, 10] : [10, 20];
                return count <= quiet ? 'none' : count <= theme ? 'theme' : 'alarm';
            }
        };
        window.TaskitatorSmartCriteria = SmartCriteriaEngine; // the Test lab uses the same title-variable rules

        function updateMrStudyRuleDropdown() {
            const container = document.getElementById('mrstudyRuleContainer');
            const select = document.getElementById('taskMrstudyRuleSelect');
            const rewardInputs = document.getElementById('mrstudyRewardInputs');
            if (!container || !select) return;

            if (!isMrStudyLinked || activeMrStudyRules.length === 0) {
                container.style.display = 'none';
                return;
            }

            container.style.display = 'block';
            select.innerHTML = '<option value="">None (Standard Task)</option>';

            activeMrStudyRules.forEach(rule => {
                const opt = document.createElement('option');
                opt.value = rule.id;
                opt.textContent = `${rule.title} [${rule.min_xp}-${rule.max_xp} XP]`;
                select.appendChild(opt);
            });

            if (rewardInputs) rewardInputs.style.display = 'none';
        }

        // =========================================================================
        // Modal Selectors: Tags, Priorities & Projects
        // =========================================================================
        function renderModalProjectCloud(containerId, isEditModal) {
            const container = document.getElementById(containerId);
            if (!container) return;
            container.innerHTML = '';
            const globalProjects = host.catalogs.projects();

            globalProjects.forEach(proj => {
                const pill = document.createElement('span');
                pill.className = 'priority-select-pill';
                const isSelected = isEditModal 
                    ? (editModalSelectedProject === proj.id) 
                    : (createModalSelectedProject === proj.id);

                if (isSelected) {
                    pill.classList.add('selected');
                    pill.style.borderColor = proj.color;
                    pill.style.color = proj.color;
                }

                TaskitatorSafety.setProjectLabel(pill, proj);

                pill.addEventListener('click', () => {
                    if (isEditModal) {
                        editModalSelectedProject = proj.id;
                    } else {
                        createModalSelectedProject = proj.id;
                    }
                    renderModalProjectCloud(containerId, isEditModal);
                });
                container.appendChild(pill);
            });
        }

        function renderModalTagCloud(containerId, activeSet) {
            const container = document.getElementById(containerId);
            if (!container) return;
            container.innerHTML = '';
            const globalTags = host.catalogs.tags();

            globalTags.forEach(tag => {
                const pill = document.createElement('span');
                pill.className = 'tag-select-pill';
                if (activeSet.has(tag)) pill.classList.add('selected');
                pill.textContent = tag;
                pill.addEventListener('click', () => {
                    if (activeSet.has(tag)) activeSet.delete(tag);
                    else activeSet.add(tag);
                    renderModalTagCloud(containerId, activeSet);
                });
                container.appendChild(pill);
            });
        }

        function handleQuickAddTag(inputId, activeSet, containerId) {
            const input = document.getElementById(inputId);
            if (!input) return;
            const val = input.value.trim().toLowerCase().replace(/,/g, '');
            if (val) {
                host.catalogs.addTag(val);
                activeSet.add(val);
                input.value = '';
                renderModalTagCloud(containerId, activeSet);
            }
        }

        function renderModalPriorityCloud(containerId, isEditModal) {
            const container = document.getElementById(containerId);
            if (!container) return;
            container.innerHTML = '';
            const globalPriorities = host.catalogs.priorities();

            globalPriorities.forEach(p => {
                const pill = document.createElement('span');
                pill.className = 'priority-select-pill';
                const isSelected = isEditModal ? (editModalSelectedPriority === p.id) : (createModalSelectedPriority === p.id);

                if (isSelected) {
                    pill.classList.add('selected');
                    pill.style.color = p.color;
                }

                pill.innerHTML = `<span class="priority-color-dot" style="background-color: ${TaskitatorSafety.escapeHtml(TaskitatorSafety.cssColor(p.color))};"></span> ${TaskitatorSafety.escapeHtml(p.name)}`;

                pill.addEventListener('click', () => {
                    if (isEditModal) {
                        editModalSelectedPriority = (editModalSelectedPriority === p.id) ? null : p.id;
                    } else {
                        createModalSelectedPriority = (createModalSelectedPriority === p.id) ? null : p.id;
                    }
                    renderModalPriorityCloud(containerId, isEditModal);
                });
                container.appendChild(pill);
            });
        }

        // =========================================================================
        // Todoist-Style NLP Smart Creation Engine (Supports $$ Bonus Token)
        // =========================================================================
        const NLPEngine = (() => {
            function upgradeInput(inputId, contextType) {
                const el = document.getElementById(inputId);
                if (!el || el.tagName !== 'INPUT') return el;
                
                const div = document.createElement('div');
                div.id = inputId;
                div.className = 'task-rich-input';
                div.contentEditable = 'true';
                div.setAttribute('data-placeholder', el.getAttribute('placeholder') || 'Task Title...');
                
                el.parentNode.replaceChild(div, el);
                
                const insertText = text => {
                    div.focus();
                    const selection = window.getSelection();
                    const range = selection && selection.rangeCount ? selection.getRangeAt(0) : document.createRange();
                    if (!div.contains(range.commonAncestorContainer)) { range.selectNodeContents(div); range.collapse(false); }
                    range.deleteContents();
                    const node = document.createTextNode(text);
                    range.insertNode(node); range.setStartAfter(node); range.collapse(true);
                    selection.removeAllRanges(); selection.addRange(range);
                    div.dispatchEvent(new Event('input', { bubbles: true }));
                };
                div.addEventListener('paste', event => {
                    event.preventDefault(); insertText(event.clipboardData.getData('text/plain'));
                });
                div.addEventListener('drop', event => {
                    event.preventDefault(); insertText(event.dataTransfer.getData('text/plain'));
                });
                div.addEventListener('input', (e) => handleInput(e, contextType, div));
                div.addEventListener('click', (e) => { handleClick(e, contextType, div); updateMenu(div, contextType); });
                div.addEventListener('keyup', (e) => { if (!['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key)) updateMenu(div, contextType); });
                div.addEventListener('blur', () => setTimeout(() => { if (menu && menu.div === div && document.activeElement !== div) closeMenu(); }, 150));
                div.setAttribute('aria-autocomplete', 'list');
                div.addEventListener('keydown', handleKeydown);
                div.addEventListener('paste', handlePaste);
                
                return div;
            }

            // Phase 7.4: one chip builder for typed tokens and picks from the mention list.
            const esc = s => TaskitatorSafety.escapeHtml(s);
            function chipFor(kind, resolved, rawToken, contextType) {
                const edit = contextType === 'edit';
                if (kind === '$$') return {
                    html: `<span class="nlp-chip nlp-bonus" contenteditable="false" data-type="bonus" data-raw="$$"><svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-bonus"></use></svg> Bonus <button type="button" class="nlp-chip-remove">&times;</button></span>`,
                    action: () => {
                        if (edit) editModalIsBonus = true; else createModalIsBonus = true;
                        const cb = document.getElementById(edit ? 'editBonusTaskCheckbox' : 'bonusTaskCheckbox');
                        if (cb) cb.checked = true;
                    }
                };
                if (kind === '!') {
                    const pObj = resolved;
                    return {
                        html: `<span class="nlp-chip nlp-prio" contenteditable="false" data-type="prio" data-id="${esc(pObj.id)}" data-raw="${esc(rawToken)}"><span class="priority-color-dot" style="background:${esc(TaskitatorSafety.cssColor(pObj.color))}; width:8px; height:8px; display:inline-block; border-radius:50%; margin-inline-end:4px;"></span>${esc(shownName(pObj.name))} <button type="button" class="nlp-chip-remove">&times;</button></span>`,
                        action: () => {
                            if (edit) { editModalSelectedPriority = pObj.id; renderModalPriorityCloud('editPriorityCloud', true); }
                            else { createModalSelectedPriority = pObj.id; renderModalPriorityCloud('createPriorityCloud', false); }
                        }
                    };
                }
                if (kind === '#') {
                    const pObj = resolved;
                    return {
                        html: `<span class="nlp-chip nlp-proj" contenteditable="false" data-type="proj" data-id="${esc(pObj.id)}" data-raw="${esc(rawToken)}"><span>${esc(pObj.icon || '')}</span> ${esc(pObj.name)} <button type="button" class="nlp-chip-remove">&times;</button></span>`,
                        action: () => {
                            if (edit) { editModalSelectedProject = pObj.id; renderModalProjectCloud('editProjectCloud', true); }
                            else { createModalSelectedProject = pObj.id; renderModalProjectCloud('createProjectCloud', false); }
                        }
                    };
                }
                if (kind === '@') {
                    const value = resolved.value;
                    return {
                        html: `<span class="nlp-chip nlp-tag" contenteditable="false" data-type="tag" data-id="${esc(value)}" data-raw="${esc(rawToken)}"># ${esc(value)} <button type="button" class="nlp-chip-remove">&times;</button></span>`,
                        action: () => {
                            if (resolved.isNew) host.catalogs.addTag(value);
                            if (edit) { editModalSelectedTags.add(value); renderModalTagCloud('editTagCloud', editModalSelectedTags); }
                            else { createModalSelectedTags.add(value); renderModalTagCloud('createTagCloud', createModalSelectedTags); }
                        }
                    };
                }
                return null;
            }
            const shownName = n => window.TaskitatorI18n?.translateText?.(n) || n;
            function resolveToken(rawToken) {
                const M = window.TaskitatorNlpMatch;
                if (rawToken === '$$') return { kind: '$$', resolved: true };
                const kind = rawToken[0], value = rawToken.substring(1);
                if (kind === '!') return { kind, resolved: M.priority(host.catalogs.priorities(), value, shownName) };
                if (kind === '#') return { kind, resolved: M.project(host.catalogs.projects(), value) };
                if (kind === '@') return { kind, resolved: M.tag(host.catalogs.tags(), value) };
                return { kind, resolved: null };
            }
            // Swap node.textContent[start, end) for the chip and put the caret after it.
            function insertChip(node, startOffset, endOffset, chipData) {
                const sel = window.getSelection();
                const beforeText = node.textContent.substring(0, startOffset);
                const afterText = node.textContent.substring(endOffset).replace(/^[ \u00A0]/, '');
                node.textContent = beforeText;
                const chipWrapper = document.createElement('span');
                chipWrapper.innerHTML = chipData.html;
                const chipNode = chipWrapper.firstChild;
                const afterNode = document.createTextNode('\u00A0' + afterText);
                const parent = node.parentNode;
                // A task has one priority and one project: a newer chip of the same kind replaces the older one.
                const type = chipNode.getAttribute('data-type');
                if (type !== 'tag') (node.parentElement?.closest('.task-rich-input') || parent).querySelectorAll(`.nlp-chip[data-type="${type}"]`).forEach(c => c.remove());
                parent.insertBefore(chipNode, node.nextSibling);
                parent.insertBefore(afterNode, chipNode.nextSibling);
                chipData.action();
                const newRange = document.createRange();
                newRange.setStart(afterNode, 1);
                newRange.collapse(true);
                sel.removeAllRanges();
                sel.addRange(newRange);
            }

            // Phase 7.17: date words become a removable date card that sets the due date. Removing it puts the words back.
            const dueInputOf = contextType => document.getElementById(contextType === 'edit' ? 'editTaskDueDate' : 'taskDueDateInput');
            function dateLabel(date) {
                const today = host.clock.today(), opts = { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' };
                if (date.slice(0, 4) !== today.slice(0, 4)) opts.year = 'numeric';
                const d = new Date(date + 'T00:00:00Z');
                return window.TaskitatorI18n?.date ? window.TaskitatorI18n.date(d, opts) : d.toLocaleDateString(undefined, opts);
            }
            function dateChip(date, rawToken, contextType, prev, kind) {
                const label = (kind === 'parent' ? 'Parent date: ' : '') + dateLabel(date);
                return {
                    html: `<span class="nlp-chip nlp-date" contenteditable="false" data-type="date" data-kind="${kind === 'parent' ? 'parent' : 'date'}" data-id="${esc(date)}" data-raw="${esc(rawToken)}" data-prev="${esc(prev)}"><svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-calendar"></use></svg> ${esc(label)} <button type="button" class="nlp-chip-remove">&times;</button></span>`,
                    action: () => {
                        const due = dueInputOf(contextType);
                        if (!due || due.disabled) return;
                        due.value = date;
                        due.dispatchEvent(new Event('input', { bubbles: true })); due.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                };
            }
            // Phase 7.17.1: date options from Settings (number-date order, weekend days).
            function dateOpts() {
                let st = {};
                try { st = JSON.parse(localStorage.getItem('taskitator_settings') || '{}') || {}; } catch {}
                return { order: st.date_order === 'us' ? 'us' : 'eu', weekendStart: st.weekend_start ?? 5, weekendEnd: st.weekend_end ?? 6 };
            }
            // `&&` = the parent's date. Create Task: the chosen parent (#creationParentId). Task Details: the parent picker.
            function parentDue(contextType) {
                const pid = document.getElementById(contextType === 'edit' ? 'editTaskParentSelect' : 'creationParentId')?.value;
                if (!pid) return '';
                const parent = host.tasks.getAll().find(t => t.id === pid);
                return parent && /^\d{4}-\d{2}-\d{2}$/.test(String(parent.due_date || '')) ? parent.due_date : '';
            }
            // A removed date card leaves its words in a "dismissed" span: they never turn back into a card (or a smaller one),
            // and no later match reaches into them. Any edit inside the span ends that, and the next space re-parses it.
            function releaseDismissed(div) {
                div.querySelectorAll('.nlp-dismissed').forEach(span => {
                    if (span.textContent !== span.getAttribute('data-raw')) span.replaceWith(...span.childNodes);
                });
            }
            // Joins the text node at the caret with the plain text nodes right before it (they are one run of words).
            function mergeRun(node, caret) {
                let pre = '';
                while (node.previousSibling?.nodeType === Node.TEXT_NODE) { const p = node.previousSibling; pre = p.textContent + pre; p.remove(); }
                if (pre) node.textContent = pre + node.textContent;
                return caret + pre.length;
            }
            function tryDate(node, caret, contextType, div) {
                const D = window.TaskitatorNlpDate, due = dueInputOf(contextType);
                if (!D || !due || due.disabled) return false;
                const today = host.clock.today(), opts = dateOpts();
                caret = mergeRun(node, caret);
                const before = node.textContent.substring(0, caret), plain = before.replace(/ /g, ' ');
                const older = div.querySelector('.nlp-chip[data-type="date"]');
                const prevOf = () => older ? (older.getAttribute('data-prev') || '') : String(due.value || '');
                // One word right after a date card: it joins only if the whole is still one date; otherwise it stays text.
                const card = node.previousSibling;
                if (card?.nodeType === Node.ELEMENT_NODE && card.matches?.('.nlp-chip[data-type="date"]') && plain.trim() && !/\s/.test(plain.trim())) {
                    const word = plain.trim(), raw = card.getAttribute('data-raw') + ' ' + word;
                    const date = card.getAttribute('data-kind') === 'parent' ? null : D.resolve(raw, today, opts);
                    if (!date) return true;
                    const chipData = dateChip(date, raw, contextType, card.getAttribute('data-prev') || '');
                    card.remove();
                    insertChip(node, 0, caret, chipData);
                    return true;
                }
                if (/(?:^|\s)&&\s$/.test(plain)) {
                    const date = parentDue(contextType);
                    if (!date) return true;   // no parent date: && stays text
                    insertChip(node, plain.length - 3, caret, dateChip(date, '&&', contextType, prevOf(), 'parent'));
                    return true;
                }
                const hit = D.tail(plain, today, opts);
                if (!hit) return false;
                insertChip(node, hit.start, caret, dateChip(hit.date, hit.raw, contextType, prevOf()));
                return true;
            }

            function handleInput(e, contextType, div) {
                const sel = window.getSelection();
                if (!sel.rangeCount) { closeMenu(); return; }
                const range = sel.getRangeAt(0);
                const node = range.startContainer;
                if (node.nodeType !== Node.TEXT_NODE) { closeMenu(); return; }
                releaseDismissed(div);
                const textBeforeCaret = node.textContent.substring(0, range.startOffset);
                if (!textBeforeCaret.endsWith(' ')) { updateMenu(div, contextType); return; }
                closeMenu();
                if (node.parentElement?.closest('.nlp-dismissed')) return;   // typing inside dismissed words never makes a card
                const match = textBeforeCaret.match(window.TaskitatorNlpMatch.TOKEN);
                if (!match) { tryDate(node, range.startOffset, contextType, div); return; }
                const rawToken = match[1];
                const { kind, resolved } = resolveToken(rawToken);
                if (!resolved) return;   // unknown names stay as plain text
                const chipData = chipFor(kind, resolved, rawToken, contextType);
                if (!chipData) return;
                const startOffset = match.index + (match[0].length - match[1].length - 1);
                insertChip(node, startOffset, range.startOffset, chipData);
            }

            // ---- Mention list (Phase 7.4): typing ! @ or # at the start of a word lists levels, tags or projects.
            let menu = null;   // {el, div, contextType, rows, index, node, start, end}
            const KIND_LABEL = { '!': 'Priority', '#': 'Projects', '@': 'Tags' };
            function caretToken(div) {
                const sel = window.getSelection();
                if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
                const range = sel.getRangeAt(0), node = range.startContainer;
                if (node.nodeType !== Node.TEXT_NODE || !div.contains(node)) return null;
                const before = node.textContent.substring(0, range.startOffset);
                const m = before.match(window.TaskitatorNlpMatch.ACTIVE);
                if (!m) return null;
                return { node, kind: m[1], query: m[2], start: range.startOffset - m[2].length - 1, end: range.startOffset };
            }
            function listFor(kind) {
                if (kind === '!') return host.catalogs.priorities();
                if (kind === '#') return host.catalogs.projects();
                return host.catalogs.tags();
            }
            function closeMenu() {
                if (!menu) return;
                menu.el.remove();
                menu.div.removeAttribute('aria-activedescendant');
                menu.div.setAttribute('aria-expanded', 'false');
                menu = null;
            }
            function updateMenu(div, contextType) {
                const tok = caretToken(div);
                if (!tok) { closeMenu(); return; }
                const rows = window.TaskitatorNlpMatch.suggest(tok.kind, listFor(tok.kind), tok.query, 50, shownName);
                if (!rows.length) { closeMenu(); return; }
                if (!menu || menu.div !== div) {
                    closeMenu();
                    const el = document.createElement('div');
                    el.className = 'nlp-menu';
                    el.id = div.id + 'Mentions';
                    el.setAttribute('role', 'listbox');
                    el.addEventListener('mousedown', ev => ev.preventDefault());   // keep the caret in the title
                    el.addEventListener('click', ev => {
                        const opt = ev.target.closest('.nlp-menu-item');
                        if (opt && menu) pick(Number(opt.dataset.i));
                    });
                    const hostEl = div.closest('.form-group') || div.parentNode;
                    hostEl.classList.add('nlp-host');
                    hostEl.appendChild(el);
                    div.setAttribute('aria-controls', el.id);
                    div.setAttribute('aria-expanded', 'true');
                    menu = { el, div, contextType, rows: [], index: 0 };
                }
                const sameKind = menu.kind === tok.kind && menu.query === tok.query;
                Object.assign(menu, { rows, node: tok.node, start: tok.start, end: tok.end, kind: tok.kind, query: tok.query });
                if (!sameKind) menu.index = 0;
                menu.index = Math.min(menu.index, rows.length - 1);
                renderMenu();
            }
            function renderMenu() {
                const { el, rows, kind, div } = menu;
                el.replaceChildren();
                const head = document.createElement('div');
                head.className = 'nlp-menu-head';
                head.textContent = KIND_LABEL[kind];
                el.appendChild(head);
                rows.forEach((row, i) => {
                    const opt = document.createElement('div');
                    opt.className = 'nlp-menu-item' + (i === menu.index ? ' active' : '');
                    opt.id = el.id + '-' + i;
                    opt.dataset.i = String(i);
                    opt.setAttribute('role', 'option');
                    opt.setAttribute('aria-selected', i === menu.index ? 'true' : 'false');
                    if (kind === '!') {
                        opt.innerHTML = `<span class="nlp-menu-rank">${row.rank}</span><span class="priority-color-dot" style="background:${esc(TaskitatorSafety.cssColor(row.item.color))}"></span><span class="nlp-menu-name">${esc(row.name)}</span>`;
                    } else if (kind === '#') {
                        opt.innerHTML = `<span class="nlp-menu-icon">${esc(row.item.icon || '')}</span><span class="nlp-menu-name">${esc(row.name)}</span>`;
                    } else if (row.isNew) {
                        opt.innerHTML = `<span class="nlp-menu-icon">+</span><span class="nlp-menu-name">${esc(row.name)}</span><span class="nlp-menu-new">New tag</span>`;
                    } else {
                        opt.innerHTML = `<span class="nlp-menu-icon">#</span><span class="nlp-menu-name">${esc(row.name)}</span>`;
                    }
                    el.appendChild(opt);
                });
                div.setAttribute('aria-activedescendant', el.id + '-' + menu.index);
                el.querySelector('.nlp-menu-item.active')?.scrollIntoView?.({ block: 'nearest' });
            }
            function pick(i) {
                if (!menu) return;
                const row = menu.rows[i];
                const { node, start, end, contextType, div } = menu;
                closeMenu();
                if (!row || !node.isConnected) return;
                const resolved = row.kind === '@' ? { value: row.item, isNew: !!row.isNew } : row.item;
                const chipData = chipFor(row.kind, resolved, window.TaskitatorNlpMatch.tokenOf(row), contextType);
                if (!chipData) return;
                div.focus();
                insertChip(node, start, end, chipData);
            }
            // Keys go to the list first while it is open (window capture runs before the modals' Escape handlers).
            window.addEventListener('keydown', ev => {
                if (!menu || ev.target !== menu.div || ev.isComposing) return;
                const n = menu.rows.length;
                if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
                    menu.index = (menu.index + (ev.key === 'ArrowDown' ? 1 : -1) + n) % n;
                    renderMenu();
                } else if (ev.key === 'Enter' || ev.key === 'Tab') {
                    pick(menu.index);
                } else if (ev.key === 'Escape') {
                    closeMenu();
                } else return;
                ev.preventDefault();
                ev.stopImmediatePropagation();
            }, true);

            function handleClick(e, contextType, div) {
                if (e.target.matches('.nlp-chip-remove')) {
                    e.preventDefault();
                    e.stopPropagation();
                    
                    const chip = e.target.closest('.nlp-chip');
                    if (!chip) return;
                    
                    const raw = chip.getAttribute('data-raw');
                    const type = chip.getAttribute('data-type');
                    const id = chip.getAttribute('data-id');
                    
                    if (type === 'bonus') {
                        if (contextType === 'edit') {
                            editModalIsBonus = false;
                            const cb = document.getElementById('editBonusTaskCheckbox');
                            if (cb) cb.checked = false;
                        } else {
                            createModalIsBonus = false;
                            const cb = document.getElementById('bonusTaskCheckbox');
                            if (cb) cb.checked = false;
                        }
                    } else if (type === 'prio') {
                        if (contextType === 'edit' && editModalSelectedPriority === id) {
                            editModalSelectedPriority = host.catalogs.lowestPriority();
                            renderModalPriorityCloud('editPriorityCloud', true);
                        } else if (contextType === 'create' && createModalSelectedPriority === id) {
                            createModalSelectedPriority = host.catalogs.lowestPriority();
                            renderModalPriorityCloud('createPriorityCloud', false);
                        }
                    } else if (type === 'proj') {
                        if (contextType === 'edit' && editModalSelectedProject === id) {
                            editModalSelectedProject = 'inbox';
                            renderModalProjectCloud('editProjectCloud', true);
                        } else if (contextType === 'create' && createModalSelectedProject === id) {
                            createModalSelectedProject = 'inbox';
                            renderModalProjectCloud('createProjectCloud', false);
                        }
                    } else if (type === 'date') {
                        const due = dueInputOf(contextType);
                        if (due && !due.disabled && due.value === id) {
                            due.value = chip.getAttribute('data-prev') || '';
                            due.dispatchEvent(new Event('input', { bubbles: true })); due.dispatchEvent(new Event('change', { bubbles: true }));
                        }
                    } else if (type === 'tag') {
                        if (contextType === 'edit') {
                            editModalSelectedTags.delete(id);
                            renderModalTagCloud('editTagCloud', editModalSelectedTags);
                        } else {
                            createModalSelectedTags.delete(id);
                            renderModalTagCloud('createTagCloud', createModalSelectedTags);
                        }
                    }
                    
                    if (type === 'date') {
                        // Phase 7.17.1: the full words come back, marked so they never turn into a card again until edited.
                        const span = document.createElement('span');
                        span.className = 'nlp-dismissed'; span.setAttribute('data-raw', raw); span.textContent = raw;
                        chip.parentNode.insertBefore(document.createTextNode('\u00A0'), chip.nextSibling);
                        chip.parentNode.replaceChild(span, chip);
                    } else {
                        const textNode = document.createTextNode(raw + '\u00A0');
                        chip.parentNode.replaceChild(textNode, chip);
                    }
                    
                    div.focus();
                    const sel = window.getSelection();
                    if (sel) {
                        const range = document.createRange();
                        range.selectNodeContents(div);
                        range.collapse(false);
                        sel.removeAllRanges();
                        sel.addRange(range);
                    }
                }
            }

            function handleKeydown(e) {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    const form = this.closest('form');
                    if (form) form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
                }
            }

            function handlePaste(e) {
                e.preventDefault();
                const text = (e.originalEvent || e).clipboardData.getData('text/plain');
                document.execCommand('insertText', false, text);
            }

            function extractCleanTitle(inputId) {
                const div = document.getElementById(inputId);
                if (!div) return '';
                if (div.tagName === 'INPUT') return div.value.trim();
                
                let text = '';
                div.childNodes.forEach(node => {
                    if (node.nodeType === Node.TEXT_NODE) {
                        text += node.textContent;
                    } else if (node.nodeType === Node.ELEMENT_NODE) {
                        if (!node.classList.contains('nlp-chip')) {
                            text += node.textContent;
                        }
                    }
                });
                return text.replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
            }

            return { upgradeInput, extractCleanTitle };
        })();

        // =========================================================================
        // Proof Audit Modal Engine (Dual-Evidence)
        // =========================================================================
        async function openAuditModal(task) {
            pendingAuditTaskId = task.id;
            const auditModal = document.getElementById('auditModal');
            const auditTaskTitle = document.getElementById('auditTaskTitleDisplay');
            const auditCriteria = document.getElementById('auditCriteriaDisplay');
            const auditImage = document.getElementById('auditImageInput');
            const auditContext = document.getElementById('auditContextInput');
            const auditFeedback = document.getElementById('auditFeedbackContainer');
            const submitProofBtn = document.getElementById('submitProofBtn');

            if (auditTaskTitle) auditTaskTitle.textContent = task.title;
            
            let criteriaHtml = `<strong>Required Criteria &lt;PC&gt;:</strong> ${TaskitatorSafety.escapeHtml(task.proof_criteria || 'General confirmation of task completion.')}`;
            
            if (window.ExemplarStore) {
                const hasExemplar = await ExemplarStore.hasExemplar(task.id);
                if (hasExemplar) {
                    criteriaHtml += `<div style="margin-top: 6px; display: inline-flex; align-items: center; gap: 4px; color: var(--primary); font-size: 0.75rem; font-weight: 600;"><span><svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-clip"></use></svg></span> Reference Exemplar Required for Match</div>`;
                }
            }
            
            if (auditCriteria) auditCriteria.innerHTML = criteriaHtml;
            if (auditImage) auditImage.value = '';
            if (auditContext) auditContext.value = '';
            if (auditFeedback) auditFeedback.style.display = 'none';
            
            if (submitProofBtn) {
                submitProofBtn.disabled = false, submitProofBtn.classList.toggle('is-loading', false);
                submitProofBtn.textContent = 'Submit Proof';
            }
            if (auditModal) auditModal.classList.add('open');
        }

        // =========================================================================
        // Task Detail / Edit Modal Engine
        // =========================================================================
        // ---- Phase 4.0: completion inside the editor --------------------------------------------------------
        // The panel never has its own completion rules: it calls the list's handleTaskCompletion / undoTaskCompletion
        // (audit proof, prerequisites, strict mode, root rules, the 10 s grace timer). Afterwards the open editor's
        // draft is rebased on the live tasks so a later Save keeps the new status and the user's unsaved edits.
        const App = () => window.TaskitatorApp;
        const liveTask = id => liveHost.tasks.getAll().find(t => t.id === id);
        const graceEnd = id => App()?.graceEndsAt?.(id) ?? null;
        function rebaseDraft() {
            if (!draft) return;
            const live = liveHost.tasks.getAll(), original = JSON.parse(draft.originalTasks);
            const orig = new Map(original.map(t => [t.id, t])), mine = new Map(draft.tasks.map(t => [t.id, t])), liveIds = new Set(live.map(t => t.id));
            const next = [];
            for (const lt of live) {
                const o = orig.get(lt.id), d = mine.get(lt.id);
                if (!d || !o) { next.push(d || copy(lt)); continue; }
                const merged = copy(lt);
                for (const k of new Set([...Object.keys(o), ...Object.keys(d)])) {
                    if (JSON.stringify(o[k]) === JSON.stringify(d[k])) continue; // not edited here: the live value wins
                    if (d[k] === undefined) delete merged[k]; else merged[k] = copy(d[k]);
                }
                next.push(merged);
            }
            for (const d of draft.tasks) if (!liveIds.has(d.id) && !orig.has(d.id)) next.push(d); // created in this editor, not saved yet
            draft.tasks.splice(0, draft.tasks.length, ...next);
            draft.originalTasks = JSON.stringify(live);
        }
        function setCompletedLock(on) {
            const box = document.querySelector?.('#taskDetailModal .modal-box');
            if (!box) return;
            const keep = new Set(['editTitleGroup', 'editDescGroup', 'editSubtasksGroup']);
            const parts = [...box.querySelectorAll(':scope > .form-group, :scope > fieldset, :scope > .ai-audit-card, :scope > #recurrenceTaskControls')].filter(e => !keep.has(e.id));
            const sub = document.getElementById('editSubtasksGroup');
            for (const sel of ['.subtask-head-tools', '.quick-subtask-row', '.quick-input-chips', '#detailConsecutiveNotice', '.subtask-sort-tools']) { const e = sub?.querySelector(sel); if (e) parts.push(e); }
            for (const e of parts) { e.inert = on; e.classList.toggle('done-locked', on); }
            box.classList.toggle('is-done-locked', on);
            const note = document.getElementById('detailDoneNote');
            if (note) note.hidden = !on;
        }
        function blockedHere() {
            if (detailOrigin !== 'calendar') return false;
            window.TaskitatorNotify('Tasks can’t be completed from the calendar. Complete it from Today or General.');
            window.TaskitatorFX?.deny?.();
            return true;
        }
        function afterPanelStatus() {
            rebaseDraft();
            updateDetailCompletionUI();
            const r = document.getElementById('taskDetailModal')?._customRenderFn;
            if (typeof r === 'function') r(); else liveHost.view.refresh();
        }
        async function panelToggle(taskId, btn, row) {
            if (blockedHere()) return;
            const app = App();
            if (!app?.handleTaskCompletion) return;
            const live = liveTask(taskId);
            if (!live) return;
            if (graceEnd(taskId)) { window.TaskitatorFX?.tap?.(); app.undoTaskCompletion(taskId, afterPanelStatus); return; }
            const done = live.status === 'completed';
            const bypass = liveHost.rules.bypassActive();
            if ((done && live.ai_locked && !bypass) || (!done && app.isCompletionBlocked?.(taskId))) {
                app.handleTaskCompletion(taskId, afterPanelStatus);
                window.TaskitatorFX?.shake?.(row || btn);
                return;
            }
            if (!done && !live.ai_locked && window.TaskitatorFX?.complete) await window.TaskitatorFX.complete(btn, row);
            else window.TaskitatorFX?.tap?.();
            btn?.classList.remove('is-completing'); row?.classList.remove('is-completing');
            app.handleTaskCompletion(taskId, afterPanelStatus);
        }
        function priorityColor(task) {
            const p = (liveHost.catalogs.priorities() || []).find(x => x.id === task?.priority_id);
            return p?.color ? TaskitatorSafety.cssColor(p.color) : '';
        }
        function dressCheck(btn, task, done) {
            btn.classList.toggle('is-done', done);
            btn.classList.toggle('is-ai-locked', Boolean(task?.ai_locked));
            btn.textContent = '';
            if (window.TaskitatorIcons && task) btn.appendChild(window.TaskitatorIcons.taskAnimal(task.id));
            btn.setAttribute?.('aria-label', done ? 'Mark "' + (task?.title || '') + '" as not done' : 'Complete "' + (task?.title || '') + '"');
        }
        function tickGrace() {
            const box = document.getElementById('taskDetailModal');
            const els = [...(box?.querySelectorAll('[data-grace-for]') || [])].filter(e => !e.hidden);
            if (!els.length || !box.classList.contains('open')) { clearInterval(graceTicker); graceTicker = null; return; }
            for (const e of els) { const end = graceEnd(e.dataset.graceFor), sec = e.querySelector('[data-grace-sec]'); if (sec && end) sec.textContent = String(Math.max(0, Math.ceil((end - Date.now()) / 1000))); }
        }
        function startGraceTicker() { tickGrace(); if (!graceTicker) graceTicker = setInterval(tickGrace, 250); }
        function updateDetailCompletionUI() {
            const id = activeDetailTaskId, task = id && liveTask(id);
            const circle = document.getElementById('detailCompleteCircle'), row = document.getElementById('detailTitleRow'), undo = document.getElementById('detailUndoBtn');
            if (!task) return;
            const done = task.status === 'completed', pending = done && graceEnd(id);
            if (row) { row.style?.setProperty?.('--pc', priorityColor(task) || ''); row.style?.setProperty?.('--d', '0'); }
            if (circle) { circle.classList.remove('is-completing'); dressCheck(circle, task, done); circle.classList.toggle('is-blocked-here', detailOrigin === 'calendar'); }
            if (undo) { undo.hidden = !pending; undo.dataset.graceFor = id; }
            setCompletedLock(done);
            refreshDetailSubtaskList(id, document.getElementById('taskDetailModal')?._customRenderFn);
            if (pending) startGraceTicker();
        }
        function setupDetailCompletion(task) {
            const circle = document.getElementById('detailCompleteCircle'), undo = document.getElementById('detailUndoBtn'), row = document.getElementById('detailTitleRow');
            if (circle) circle.onclick = e => { e.preventDefault(); if (activeDetailTaskId) panelToggle(activeDetailTaskId, circle, row); };
            if (undo) undo.onclick = e => { e.preventDefault(); const id = activeDetailTaskId; if (id && graceEnd(id)) App()?.undoTaskCompletion(id, afterPanelStatus); };
            updateDetailCompletionUI();
        }

        // ---- Phase 4.2: parent picker --------------------------------------------------------------------
        // The hidden #editTaskParentSelect still holds the chosen parent (the save handler reads it); the popup only sets it.
        const trT = (k, v) => (window.TaskitatorI18n?.t ? window.TaskitatorI18n.t(k, v) : String(k).replace(/\{(\w+)\}/g, (_, x) => (v || {})[x] ?? ''));
        const isAudited = t => Boolean(t && (t.ai_locked || t.require_ai_proof));
        // Reducing load is not allowed while an audit is open: a task whose branch holds unfinished AI-audited work cannot
        // leave its current parent (the parent is waiting on it) without Emergency Bypass. Moving a root task under a
        // parent adds load and is always fine. The Worker enforces the same rule.
        function auditMoveReason(task, targetId, all = host.tasks.getAll()) {
            if (!task || !task.parent_id || (targetId || null) === task.parent_id || host.rules.bypassActive()) return null;
            const unfinished = TaskitatorRecurrence.subtree(all, task.id).some(t => t.status === 'active' && isAudited(t));
            return unfinished ? trT('A task with unfinished AI-audited work can’t leave its parent without Emergency Bypass.') : null;
        }
        function moveBlockReason(task, targetId) {
            const all = host.tasks.getAll(), by = new Map(all.map(t => [t.id, t])), bypass = host.rules.bypassActive();
            const sub = TaskitatorRecurrence.subtree(all, task.id), ids = new Set(sub.map(t => t.id));
            const same = (targetId || null) === (task.parent_id || null);
            if (targetId && ids.has(targetId)) return trT('Inside the task being moved');
            if (targetId) {
                let depth = 0; for (let n = by.get(targetId); n && depth < 200; n = n.parent_id ? by.get(n.parent_id) : null) depth++;
                let height = 1; for (const t of sub) { let h = 0; for (let n = t; n && n.id !== task.id && h < 200; n = n.parent_id ? by.get(n.parent_id) : null) h++; height = Math.max(height, h + 1); }
                if (depth + height > 64) return trT('Too deep: tasks can be nested at most 64 levels.');
                if (sub.some(t => t.recurrence_series_id)) {
                    const seen = new Set();
                    for (let n = by.get(targetId); n && !seen.has(n.id); n = n.parent_id ? by.get(n.parent_id) : null) {
                        seen.add(n.id);
                        if (n.recurrence_series_id && n.recurrence_series_id !== task.recurrence_series_id) return trT('Recurring branches cannot be nested.');
                    }
                }
            }
            if (task.recurrence_series_id && !same) {
                const series = TaskitatorRecurrence.seriesFor(window.TaskitatorRecurrenceUI?.state?.() || { series: [], history: [] }, task);
                if (series?.current_root_id !== task.id) return trT('A child must stay inside its recurring branch.');
            }
            if (!same && !bypass && host.tasks.shieldedAncestor(task.id)) return trT('Shielded tasks can’t be moved out of their parent.');
            return auditMoveReason(task, targetId, all);
        }
        function parentPickLabel() {
            const sel = document.getElementById('editTaskParentSelect'), label = document.getElementById('editParentPickLabel');
            if (!sel || !label) return;
            const t = sel.value ? host.tasks.getAll().find(x => x.id === sel.value) : null;
            label.textContent = t ? t.title : trT('Root level (no parent)');
        }
        async function pickParent() {
            const task = host.tasks.getAll().find(t => t.id === activeDetailTaskId), sel = document.getElementById('editTaskParentSelect');
            const App = window.TaskitatorApp;
            if (!task || !sel || !window.TaskitatorParentPicker || !App) return;
            const result = await window.TaskitatorParentPicker.open({
                task, tasks: host.tasks.getAll(), currentParentId: sel.value || null,
                projects: host.catalogs.projects(), priorities: host.catalogs.priorities(), tags: host.catalogs.tags(),
                sortMode: localStorage.getItem('taskitator_sort_mode') || 'priority', today: host.clock.today(),
                blockReason: id => moveBlockReason(task, id), active: App.filtersActive, match: App.taskMatchesFilters,
                sort: (list, mode) => App.sortTasks(list, mode)
            });
            if (!result) return;
            if (![...sel.options].some(o => o.value === (result.parentId || ''))) return;
            sel.value = result.parentId || '';
            parentPickLabel();
        }

        // ---- Phase 4.1: subtask order ---------------------------------------------------------------------
        // Order lives in each subtask's `order` number (1..n). It is written into the editor's draft, so it is saved,
        // confirmed and synced exactly like any other edit. Nothing here runs a persistent "auto" mode.
        const subsOf = id => host.tasks.getAll().filter(t => t.parent_id === id && t.status !== 'trash');
        const prioRank = t => { const p = (host.catalogs.priorities() || []).find(x => x.id === t.priority_id); return p ? p.rank : 9999; };
        const cmpText = (a, b) => String(a || '').localeCompare(String(b || ''), undefined, { sensitivity: 'base', numeric: true });
        const cmpTitle = (a, b) => globalThis.TaskitatorLabels?.compare ? globalThis.TaskitatorLabels.compare(a, b) : cmpText(a, b); // Phase 6.1.2 labels
        const cmpDefault = (a, b) => prioRank(a) - prioRank(b) || cmpText(a.due_date || '9999', b.due_date || '9999') || cmpText(a.created_at, b.created_at) || cmpTitle(a.title, b.title);
        const SORTERS = {
            alpha: (a, b) => cmpTitle(a.title, b.title) || cmpDefault(a, b),
            priority: (a, b) => cmpDefault(a, b),
            required: (a, b) => (!!a.is_bonus - !!b.is_bonus) || cmpDefault(a, b),
            date: (a, b) => cmpText(a.due_date || '9999', b.due_date || '9999') || cmpDefault(a, b)
        };
        function writeOrder(list) { list.forEach((t, i) => { t.order = i + 1; }); }
        function applyAutoSort(mode) {
            const id = activeDetailTaskId; if (!id) return;
            const kids = subsOf(id);
            if (mode === 'default') kids.forEach(t => { delete t.order; });
            else if (SORTERS[mode]) writeOrder([...kids].sort(SORTERS[mode]));
            else return;
            manualSort = false;
            refreshDetailSubtaskList(id, document.getElementById('taskDetailModal')?._customRenderFn);
        }
        function moveSubtask(childId, dir) {
            const id = activeDetailTaskId; if (!id) return;
            const list = host.tasks.sort([...subsOf(id)]), i = list.findIndex(t => t.id === childId), j = i + dir;
            if (i < 0 || j < 0 || j >= list.length) return;
            [list[i], list[j]] = [list[j], list[i]];
            writeOrder(list);
            refreshDetailSubtaskList(id, document.getElementById('taskDetailModal')?._customRenderFn);
        }
        function orderChanged() {
            if (!draft) return false;
            const was = new Map(JSON.parse(draft.originalTasks).map(t => [t.id, t.order ?? null]));
            return draft.tasks.some(t => was.has(t.id) && (t.order ?? null) !== was.get(t.id));
        }
        function setupSortTools() {
            const tools = document.getElementById('detailSortTools'), menu = document.getElementById('detailSortMenu');
            const auto = document.getElementById('detailAutoSortBtn'), manual = document.getElementById('detailManualSortBtn');
            if (!tools || !auto || !manual || tools._wired) return;
            tools._wired = true;
            const closeMenu = () => { if (menu) menu.hidden = true; auto.setAttribute('aria-expanded', 'false'); };
            auto.addEventListener('click', e => { e.stopPropagation(); const open = menu.hidden; menu.hidden = !open; auto.setAttribute('aria-expanded', String(open)); });
            menu?.addEventListener('click', e => { const b = e.target.closest?.('[data-sort]'); if (!b) return; closeMenu(); applyAutoSort(b.dataset.sort); });
            document.addEventListener('click', e => { if (menu && !menu.hidden && !tools.contains(e.target)) closeMenu(); });
            manual.addEventListener('click', () => { manualSort = !manualSort; closeMenu(); refreshDetailSubtaskList(activeDetailTaskId, document.getElementById('taskDetailModal')?._customRenderFn); });
        }

        function refreshDetailSubtaskList(parentId, triggerRenderFn) {
            const detailSubtasksList = document.getElementById('detailSubtasksList');
            if (!detailSubtasksList) return;

            detailSubtasksList.innerHTML = '';
            const directChildren = host.tasks.getAll().filter(t => t.parent_id === parentId && t.status !== 'trash');
            const sortedChildren = host.tasks.sort([...directChildren]);
            const parentDone = liveTask(parentId)?.status === 'completed';
            setupSortTools();
            {
                const tools = document.getElementById('detailSortTools'), manual = document.getElementById('detailManualSortBtn');
                if (tools) tools.hidden = sortedChildren.length < 2;
                if (sortedChildren.length < 2) manualSort = false;
                if (manual) {
                    manual.setAttribute('aria-pressed', String(manualSort));
                    manual.classList.toggle('is-on', manualSort);
                    const lbl = document.getElementById('detailManualSortLabel');
                    if (lbl) lbl.textContent = manualSort ? 'Done' : 'Arrange';
                }
            }

            if (sortedChildren.length === 0) {
                detailSubtasksList.innerHTML = '<li style="font-size: 0.825rem; color: var(--text-muted); padding: 4px 0;">No subtasks yet.</li>';
                return;
            }
            let anyPending = false;
            sortedChildren.forEach(child => {
                const live = liveTask(child.id), saved = Boolean(live);
                const done = (live || child).status === 'completed', pending = done && graceEnd(child.id);
                const sLi = document.createElement('li');
                sLi.className = 'detail-sub-row' + (done ? ' is-done' : '') + (pending ? ' is-pending' : '');
                const color = priorityColor(child);
                if (color) sLi.style?.setProperty?.('--pc', color);

                if (manualSort) {
                    // Arrange mode: the completion circle gives way to up/down arrows in the priority colour.
                    const idx = sortedChildren.indexOf(child);
                    const mv = document.createElement('div');
                    mv.className = 'detail-sub-move';
                    for (const [dir, glyph, label] of [[-1, '▲', 'Move up'], [1, '▼', 'Move down']]) {
                        const b = document.createElement('button');
                        b.type = 'button';
                        b.className = 'detail-sub-arrow';
                        b.textContent = glyph;
                        b.setAttribute('aria-label', label);
                        b.title = label;
                        b.disabled = dir < 0 ? idx === 0 : idx === sortedChildren.length - 1;
                        b.addEventListener('click', e => { e.stopPropagation(); moveSubtask(child.id, dir); });
                        mv.appendChild(b);
                    }
                    sLi.appendChild(mv);
                } else {
                const check = document.createElement('button');
                check.type = 'button';
                check.className = 'check-circle detail-sub-check';
                dressCheck(check, child, done);
                // A subtask that exists only in this editor (not saved yet) or sits under a completed parent can't be ticked here.
                check.disabled = !saved || parentDone;
                if (!saved) check.title = 'Save the task first';
                check.addEventListener('click', e => { e.stopPropagation(); panelToggle(child.id, check, sLi); });
                sLi.appendChild(check);
                }

                let cBadges = '';
                if (child.is_bonus) cBadges += '<span class="bonus-badge"><svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-bonus"></use></svg> Bonus</span> ';
                if (child.ai_locked) cBadges += '<span class="ai-badge"><svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-lock"></use></svg> AI</span> ';
                if (child.strict_prerequisites) cBadges += '<span class="ai-badge" style="background:#451a03; color:#fde68a; border-color:#78350f;"><svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-shield"></use></svg></span>';
                const open = document.createElement('button');
                open.type = 'button';
                open.className = 'detail-sub-open';
                open.innerHTML = `<span class="detail-sub-title">${TaskitatorSafety.escapeHtml(child.title)}</span> ${cBadges}`;
                open.title = 'Open subtask';
                open.addEventListener('click', () => openTaskDetailModal(child.id, triggerRenderFn, { origin: detailOrigin }));
                sLi.appendChild(open);
                // Phase 7.17.1: a subtask added here and not saved yet (one by one or by a consecutive range) can be removed.
                if (!saved && !manualSort) {
                    const rm = document.createElement('button');
                    rm.type = 'button'; rm.className = 'detail-sub-remove'; rm.textContent = '✕';
                    rm.setAttribute?.('aria-label', 'Remove subtask'); rm.title = 'Remove subtask';
                    rm.addEventListener('click', e => {
                        e.stopPropagation();
                        const all = host.tasks.getAll(), gone = new Set([child.id]);
                        let grew = true;
                        while (grew) { grew = false; for (const t of all) if (!gone.has(t.id) && gone.has(t.parent_id) && !liveTask(t.id)) { gone.add(t.id); grew = true; } }
                        for (let k = all.length - 1; k >= 0; k--) if (gone.has(all[k].id) && !liveTask(all[k].id)) all.splice(k, 1);
                        host.tasks.save();
                        refreshDetailSubtaskList(parentId, triggerRenderFn);
                        if (typeof triggerRenderFn === 'function') triggerRenderFn(); else host.view?.refresh?.();
                    });
                    sLi.appendChild(rm);
                }
                // Phase 7.10: removable chips for the subtask's own priority, project and tags; removing one resets it on this subtask only.
                if (typeof window.TaskitatorQuickChips === 'function') {
                    const parentRef = host.tasks.getAll().find(t => t.id === parentId), baseProject = parentRef?.project_id || 'inbox';
                    const chips = window.TaskitatorQuickChips(child, { priority: host.catalogs.lowestPriority(), project: baseProject }, (kind, value) => {
                        const own = host.tasks.getAll().find(t => t.id === child.id);
                        if (!own) return;
                        if (kind === 'tag') own.tags = (own.tags || []).filter(t => t !== value);
                        else if (kind === 'priority') own.priority_id = host.catalogs.lowestPriority();
                        else if (kind === 'project') own.project_id = baseProject;
                        host.tasks.save();
                        refreshDetailSubtaskList(parentId, triggerRenderFn);
                        if (typeof triggerRenderFn === 'function') triggerRenderFn(); else host.view?.refresh?.();
                    });
                    if (chips.length) {
                        const wrap = document.createElement('span');
                        wrap.className = 'detail-sub-chips';
                        wrap.style.cssText = 'display:inline-flex;flex-wrap:wrap;gap:4px;margin-inline-start:6px;';
                        chips.forEach(n => wrap.appendChild(n));
                        sLi.appendChild(wrap);
                    }
                }

                if (pending) {
                    anyPending = true;
                    const u = document.createElement('button');
                    u.type = 'button';
                    u.className = 'undo-grace-btn detail-undo-btn';
                    u.dataset.graceFor = child.id;
                    u.innerHTML = 'Undo (<span data-grace-sec>10</span>s)';
                    u.addEventListener('click', e => { e.stopPropagation(); if (graceEnd(child.id)) App()?.undoTaskCompletion(child.id, afterPanelStatus); });
                    sLi.appendChild(u);
                }
                detailSubtasksList.appendChild(sLi);
            });
            if (anyPending) startGraceTicker();
        }

        // Phase 2.5: edit an AI-locked task's criteria. One request: the Worker validates the new text and compares it with the
        // ORIGINAL criteria. Same/stricter is approved; weaker/different needs an Emergency Bypass window already active; a failed
        // validation is always refused. Approval goes into the open editor; Save applies it (the server approval lasts 10 minutes).
        async function openCriteriaEdit(taskId){
            const tr=(k,v)=>window.TaskitatorI18n?.t?window.TaskitatorI18n.t(k,v):k.replace(/\{(\w+)\}/g,(_,x)=>v?.[x]??'');
            const C=window.TaskitatorCriteriaEdit,task=host.tasks.getAll().find(t=>t.id===taskId);if(!task||!C)return;
            if(window.TaskitatorOffline?.active){window.TaskitatorNotify(tr('Editing locked criteria needs an internet connection.'));return;}
            const node=(tag,text,p,cls)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;p?.append(e);return e;};
            const d=node('dialog',undefined,undefined,'study-dialog criteria-edit-dialog');node('h2',tr('Edit proof criteria'),d);
            node('p',tr('Original criteria (the new text is compared with this):'),d,'study-hint');node('blockquote',C.originalOf(task),d,'criteria-edit-original');
            node('p',tr('Same or stricter: approved for free. Weaker or different: rejected with the reason; to apply it anyway, activate Emergency Bypass from the bypass panel (1 use, 15 minutes), then submit again. The new criteria must also pass validation (7/10), even with a bypass.'),d,'study-hint');
            const label=node('label',tr('New criteria'),d,'study-field'),area=node('textarea',undefined,label);area.rows=4;area.maxLength=4000;area.value=task.proof_criteria||'';
            const out=node('div',undefined,d,'criteria-edit-result');out.setAttribute('role','status');
            const row=node('div',undefined,d,'study-actions study-footer');
            const submit=node('button',tr('Submit for review'),row,'icon-btn study-btn study-primary');submit.type='button';
            const close=node('button',tr('Close'),row,'icon-btn study-btn');close.type='button';close.onclick=()=>d.close();
            const VERDICT={same:'the same as',stricter:'stricter than',weaker:'weaker than',different:'different from'};
            submit.onclick=async()=>{
                out.replaceChildren();submit.disabled=true;
                try{
                    const text=C.check(task,area.value);
                    if(window.SyncEngine?.isDirty?.()&&!await window.SyncEngine.forceImmediateSync?.())throw Error(tr('Sync your workspace first, then try again.'));
                    const sel=window.TaskitatorEngine.AuditEngine.selection();
                    const r=await window.TaskitatorAuth.api('/criteria/edit',{method:'POST',body:JSON.stringify({task_id:task.id,criteria:text,provider:sel.provider,model:sel.primary,key_version:sel.keyVersion,lang:document.documentElement.lang==='ar'?'ar':'en'})});
                    node('p',tr('Validation: {score}/10.',{score:r.score})+' '+r.critique,out,'study-hint');
                    if(r.passed)node('p',tr('Comparison: the new criteria are '+VERDICT[r.comparison]+' the original.')+' '+r.comparison_reason,out,'study-hint');
                    if(!r.allowed){
                        if(r.reason==='validation'){node('p',tr('Rejected: the new criteria need 7/10 or higher. Emergency Bypass cannot override this.'),out,'study-hint study-warn');if(r.suggested_rewrite)node('p',tr('Suggestion:')+' '+r.suggested_rewrite,out,'study-hint');}
                        else node('p',tr('Rejected because the new criteria are weaker or different. To apply them anyway, activate Emergency Bypass from the bypass panel (1 use, 15 minutes), then submit again.'),out,'study-hint study-warn');
                        return;
                    }
                    const live=host.tasks.getAll().find(t=>t.id===task.id);if(!live)throw Error(tr('This task is no longer open.'));
                    Object.assign(live,C.apply(live,r.grant));
                    const field=document.getElementById('editTaskCriteria');if(field&&activeDetailTaskId===task.id)field.value=r.grant.proof_criteria;
                    node('p',r.override?tr('Approved with Emergency Bypass. Press Save in the task editor within 10 minutes to apply it.'):tr('Approved. Press Save in the task editor within 10 minutes to apply it.'),out,'study-hint');
                    submit.hidden=true;
                }catch(e){node('p',e.message,out,'study-hint study-warn');}
                finally{submit.disabled=false;}
            };
            d.addEventListener('close',()=>d.remove());document.body.append(d);d.showModal();
        }

        async function openTaskDetailModal(taskId, triggerRenderFn, opts = {}) {
            if(draft&&!liveHost.tasks.getAll().some(t=>t.id===taskId)){window.TaskitatorNotify('Save this draft before opening its new subtask.');return;}
            if(draft&&!discardDraft())return;
            draft={tasks:copy(liveHost.tasks.getAll()),originalTasks:JSON.stringify(liveHost.tasks.getAll()),recurrence:copy(window.TaskitatorRecurrenceUI?.state()||{series:[],history:[]}),session:localStorage.getItem('taskitator_session_id')};
            draft.originalRecurrence=JSON.stringify(draft.recurrence);window.TaskitatorEditorDraft=draft;removeEditReference=false;
            const task = host.tasks.getAll().find(t => t.id === taskId);
            if (!task) return;
            activeDetailTaskId = taskId;
            detailOrigin = opts?.origin || null;
            manualSort = false;
            window.TaskitatorRecurrenceUI?.bindTask(taskId);

            const isBypassActive = host.rules.bypassActive();
            const isLocked = Boolean(task.ai_locked);
            const isShielded = Boolean(task.strict_prerequisites);

            const taskDetailModal = document.getElementById('taskDetailModal');
            const editTaskTitle = document.getElementById('editTaskTitle');
            const editTaskDesc = document.getElementById('editTaskDesc');
            const editTaskDueDate = document.getElementById('editTaskDueDate');
            const editAiLockCheckbox = document.getElementById('editAiLockCheckbox');
            const editStrictPrereqCheckbox = document.getElementById('editStrictPrereqCheckbox');
            
            const createAiAuditInfoBtn = document.getElementById('createAiAuditInfoBtn');
            const createAiAuditInfoBox = document.getElementById('createAiAuditInfoBox');
            if (createAiAuditInfoBtn && createAiAuditInfoBox) {
                createAiAuditInfoBtn.addEventListener('click', (e) => {
                    e.preventDefault();
                    createAiAuditInfoBox.style.display = createAiAuditInfoBox.style.display === 'none' ? 'block' : 'none';
                });
            }

            const editAiAuditInfoBtn = document.getElementById('editAiAuditInfoBtn');
            const editAiAuditInfoBox = document.getElementById('editAiAuditInfoBox');
            if (editAiAuditInfoBtn && editAiAuditInfoBox) {
                editAiAuditInfoBtn.addEventListener('click', (e) => {
                    e.preventDefault();
                    editAiAuditInfoBox.style.display = editAiAuditInfoBox.style.display === 'none' ? 'block' : 'none';
                });
            }

            const editBonusTaskCheckbox = document.getElementById('editBonusTaskCheckbox');
            const editCriteriaBoxContainer = document.getElementById('editCriteriaBoxContainer');
            const editTaskCriteria = document.getElementById('editTaskCriteria');
            const detailLockStatusBadge = document.getElementById('detailLockStatusBadge');
            const deleteFromDetailBtn = document.getElementById('deleteFromDetailBtn');
            if(deleteFromDetailBtn)deleteFromDetailBtn.textContent='Delete task';
            const editExemplarChip = document.getElementById('editExemplarChip');
            const editExemplarName = document.getElementById('editExemplarName');
            const editExemplarSize = document.getElementById('editExemplarSize');
            const editExemplarInput = document.getElementById('editExemplarInput');
            const editFeedback = document.getElementById('editCriteriaFeedbackBox');
            const detailQuickSubtaskInput = document.getElementById('detailQuickSubtaskInput');

            // Move Task Elements
            const editTaskParentSelect = document.getElementById('editTaskParentSelect');
            const moveShieldWarningBadge = document.getElementById('moveShieldWarningBadge');

            // Sibling Criteria Inheritance Elements
            const siblingInheritContainer = document.getElementById('siblingInheritContainer');
            const siblingTaskSelect = document.getElementById('siblingTaskSelect');

            pendingEditExemplarFile = null;
            editCriteriaValidationState = {
                validated: isLocked,
                score: isLocked ? 10 : 0,
                isTemplate: false,
                isSavedCriteria: false,
                savedCriteriaText: ''
            };

            if (editFeedback) {
                editFeedback.style.display = 'none';
                editFeedback.className = 'criteria-feedback-box';
                editFeedback.innerHTML = '';
            }

            if (editExemplarInput) editExemplarInput.value = '';

            const titleH = document.getElementById('detailTaskTitleHeader');
            if (titleH) titleH.textContent = task.title;
            
            // Bonus state lives in is_bonus/the checkbox; a stored "$$" token must not re-force bonus on save.
            const titleForEdit = String(task.raw_title !== undefined ? task.raw_title : (task.title || '')).replace(/\$\$/g, '').replace(/\s+/g, ' ').trim();
            if (editTaskTitle) {
                if (editTaskTitle.tagName === 'DIV') editTaskTitle.textContent = titleForEdit;
                else editTaskTitle.value = titleForEdit;
            }
            
            if (editTaskDesc) editTaskDesc.value = task.description || '';
            if (editTaskDueDate) editTaskDueDate.value = task.due_date === 'today' ? host.clock.today() : (task.due_date || '');
            const earlyNote = document.getElementById('editTaskEarlyNote');
            if (earlyNote) { earlyNote.hidden = true; earlyNote.textContent = ''; }
            // Phase 6.1.2: Early task (free). The due date stays; early_date adds an optional earlier appearance.
            {const E = window.TaskitatorEarly, row = document.getElementById('editEarlyTaskRow'), input = document.getElementById('editEarlyTaskDate'), clearBtn = document.getElementById('editEarlyTaskClear');
            if (E && row && input) {
                const list = host.tasks?.getAll?.() || [], by = E.index(list.length ? list : [task]), today = host.clock.today(), due = E.dueOf(by, task);
                const eligible = task.status === 'active' && !task.recurrence_series_id && !task.smart_early_date && !task.deadline && !!due && due > today;
                row.hidden = !eligible;
                input.min = today; input.max = due ? E.addDays?.(due, -1) || '' : '';
                input.value = eligible && task.early_date && E.appearance(by, task, today) ? task.early_date : '';
                input.dataset.initial = input.value;
                if (clearBtn) { clearBtn.hidden = !input.value; clearBtn.onclick = () => { input.value = ''; clearBtn.hidden = true; }; }
                input.onchange = () => { if (clearBtn) clearBtn.hidden = !input.value; };
            }}
            if (detailQuickSubtaskInput) { detailQuickSubtaskInput.value = ''; detailQuickSubtaskInput._quickGeneration = (detailQuickSubtaskInput._quickGeneration || 0) + 1; detailQuickSubtaskInput._quickChips?.clear(); }

            editModalSelectedTags.clear();
            (task.tags || []).forEach(t => editModalSelectedTags.add(t));
            editModalSelectedPriority = task.priority_id || null;
            editModalSelectedProject = task.project_id || 'inbox';
            editModalIsBonus = Boolean(task.is_bonus);

            if (editBonusTaskCheckbox) {
                editBonusTaskCheckbox.checked = editModalIsBonus;
            }
            window.TaskitatorStatusCountUI?.setup('edit', task, null);

            // Phase 4.0: a shield or AI lock no longer freezes Dynamic Priority (free since Phase 6.1.1).
            dpSetup('edit',{target:task.dynamic_priority_target||null});

            renderModalTagCloud('editTagCloud', editModalSelectedTags);
            renderModalPriorityCloud('editPriorityCloud', true);
            renderModalProjectCloud('editProjectCloud', true);

            // Move Task: Check Shield Confinement
            const shieldedAncestor = host.tasks.shieldedAncestor(taskId);
            if (editTaskParentSelect && moveShieldWarningBadge) {
                if (shieldedAncestor && !isBypassActive) {
                    moveShieldWarningBadge.style.display = 'inline-block';
                    editTaskParentSelect.disabled = true;
                    editTaskParentSelect.title = "Shielded task cannot be moved out of their parents";
                } else {
                    moveShieldWarningBadge.style.display = 'none';
                    editTaskParentSelect.disabled = false;
                    editTaskParentSelect.title = "";
                }

                const descendantIds = new Set(host.tasks.descendants(taskId).map(d => d.id));
                descendantIds.add(taskId);

                editTaskParentSelect.innerHTML = '<option value="">(Root Level - No Parent)</option>';
                host.tasks.getAll().forEach(candidate => {
                    if (descendantIds.has(candidate.id)) return;
                    if (candidate.status === 'trash' || candidate.status === 'completed') return;

                    const opt = document.createElement('option');
                    opt.value = candidate.id;
                    opt.textContent = `${candidate.title} [${candidate.project_id || 'inbox'}]`;
                    if (candidate.id === task.parent_id) opt.selected = true;
                    editTaskParentSelect.appendChild(opt);
                });
                if (!task.parent_id) {
                    editTaskParentSelect.value = '';
                }
                const pickBtn = document.getElementById('editParentPickBtn');
                if (pickBtn) { pickBtn.disabled = editTaskParentSelect.disabled; pickBtn.title = editTaskParentSelect.title; pickBtn.onclick = () => { void pickParent(); }; }
                parentPickLabel();
            }

            // Sibling Criteria Inheritance
            if (siblingInheritContainer && siblingTaskSelect) {
                const isEligibleForInherit = task.parent_id && task.status !== 'completed' && (!task.ai_locked || isBypassActive);
                if (isEligibleForInherit) {
                    const eligibleSiblings = host.tasks.getAll().filter(t => t.parent_id === task.parent_id && t.id !== task.id && t.status !== 'trash' && t.proof_criteria);
                    if (eligibleSiblings.length > 0) {
                        siblingInheritContainer.style.display = 'block';
                        siblingTaskSelect.innerHTML = '<option value="">Select a sibling with verified criteria...</option>';
                        eligibleSiblings.forEach(sib => {
                            const opt = document.createElement('option');
                            opt.value = sib.id;
                            const dispCrit = (sib.raw_proof_criteria || sib.proof_criteria).slice(0, 30);
                            opt.textContent = `${sib.title} (${dispCrit}...)`;
                            siblingTaskSelect.appendChild(opt);
                        });
                    } else {
                        siblingInheritContainer.style.display = 'none';
                    }
                } else {
                    siblingInheritContainer.style.display = 'none';
                }
            }

            const editProjectGroup = document.getElementById('editProjectCloud')?.closest('.form-group');
            if (editProjectGroup) {
                editProjectGroup.style.display = task.parent_id ? 'none' : 'block';
            }

            const cannotModifyLocked = isLocked && !isBypassActive;
            const cannotUnshield = isShielded && !isBypassActive;

            if (editAiLockCheckbox) {
                editAiLockCheckbox.checked = isLocked;
                editAiLockCheckbox.disabled = cannotModifyLocked;
            }

            if (editStrictPrereqCheckbox) {
                editStrictPrereqCheckbox.checked = isShielded;
                editStrictPrereqCheckbox.disabled = cannotModifyLocked || cannotUnshield;
            }

            if (editCriteriaBoxContainer) editCriteriaBoxContainer.style.display = isLocked ? 'block' : 'none';
            window.TaskitatorDynamicBonusUI?.setup('edit', task, { bypass: isBypassActive, shielded: Boolean(task.strict_prerequisites || host.tasks.shieldedAncestor(task.id)) });

            if (editExemplarChip && window.ExemplarStore) {
                const exemplarRecord = await ExemplarStore.getExemplar(task.id);
                if (exemplarRecord && isLocked) {
                    if (editExemplarName) editExemplarName.textContent = exemplarRecord.fileName || exemplarRecord.filename || 'Attached Reference Exemplar';
                    if (editExemplarSize) {
                        const bytes = exemplarRecord.fileSize || exemplarRecord.size || 0;
                        editExemplarSize.textContent = bytes ? (bytes / (1024 * 1024)).toFixed(2) + ' MB' : '';
                    }
                    editExemplarChip.style.display = 'flex';
                } else {
                    editExemplarChip.style.display = 'none';
                }
            }

            const editFileWrapper = editCriteriaBoxContainer?.querySelector('.file-picker-wrapper');
            const editActionsBar = editCriteriaBoxContainer?.querySelector('.criteria-actions-bar');
            if (editFileWrapper) editFileWrapper.style.display = cannotModifyLocked ? 'none' : 'block';
            if (editActionsBar) editActionsBar.style.display = cannotModifyLocked ? 'none' : 'flex';

            if (editTaskTitle) { editTaskTitle.contentEditable = cannotModifyLocked ? 'false' : 'true'; if (editTaskTitle.tagName === 'INPUT') editTaskTitle.readOnly = cannotModifyLocked; }
            { const n = document.getElementById('detailTitleLockNote'); if (n) n.hidden = !cannotModifyLocked; }
            if (editTaskDueDate) editTaskDueDate.disabled = cannotModifyLocked;
            // Phase 6.1.1: an undated AI-locked task can be assigned to today without Emergency Bypass (today only).
            editAssignToday = false;
            {const btn = document.getElementById('editAssignTodayBtn'), list = host.tasks.getAll(), byId = new Map(list.map(t => [t.id, t]));
            let undated = true; for (let n = task, i = 0; n && i < 100; n = byId.get(n.parent_id), i++) if (typeof n.due_date === 'string' && n.due_date.trim()) { undated = false; break; }
            if (btn) {
                btn.hidden = !(cannotModifyLocked && task.status === 'active' && undated);
                btn.onclick = () => { editAssignToday = true; if (editTaskDueDate) editTaskDueDate.value = host.clock.today(); btn.hidden = true; window.TaskitatorNotify('Due today. Save to apply. Changing it again needs Emergency Bypass.', 'info'); };
            }}
            window.TaskitatorDeadlineUI?.setup('edit', task, null); // Phase 7.8
            if (editTaskCriteria) {
                editTaskCriteria.disabled = cannotModifyLocked;
                editTaskCriteria.value = task.raw_proof_criteria || task.proof_criteria || '';
            }
            // Phase 2.5: locked criteria are edited through a server review (validation + comparison with the original).
            {const btn=document.getElementById('editLockedCriteriaBtn');
            if(btn){const show=isLocked&&task.status==='active'&&!task.recurrence_series_id&&new URLSearchParams(location.search).get('view')!=='universe';
             btn.hidden=!show;btn.onclick=()=>openCriteriaEdit(task.id);}}

            if (deleteFromDetailBtn) {
                const isDeleteBlocked = !isBypassActive && (isLocked || (isShielded && host.tasks.hasUncompletedDescendant(taskId)));
                deleteFromDetailBtn.disabled = isDeleteBlocked;
            }

            if (detailLockStatusBadge) {
                let statusHtml = '';
                if (task.is_bonus) {
                    statusHtml += '<span class="bonus-badge" style="margin-inline-end: 4px;"><svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-bonus"></use></svg> Bonus</span>';
                }
                if (isLocked) {
                    statusHtml += isBypassActive
                        ? '<span class="tag-chip" style="background:#451a03;color:#fde68a;">Bypass Active</span>'
                        : '<span class="ai-badge"><svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-lock"></use></svg> Locked</span>';
                } else {
                    statusHtml += '<span class="tag-chip">Standard</span>';
                }
                detailLockStatusBadge.innerHTML = statusHtml;
            }

            if (taskDetailModal) {
                taskDetailModal._customRenderFn = triggerRenderFn;
                taskDetailModal.classList.add('open');
                setupDetailCompletion(task);
                draft.tags=JSON.stringify([...editModalSelectedTags]);draft.priority=editModalSelectedPriority;draft.project=editModalSelectedProject;draft.bonus=editModalIsBonus;editBaseline=controls();
                refreshEditDraftBanner(taskId);
                void refreshConsecutive();
            }
        }

        // =========================================================================
        // Task Creation Launcher
        // =========================================================================
        function openTaskCreationModal(parentId = null, titleLabel = 'Create New Task', preselectedProjectId = null) {
            if(document.body.classList.contains('universe-active')){window.dispatchEvent(new Event('universe-create-task'));return;}
            if(draft&&!discardDraft())return;
            activeCreateDraftId = null;
            void refreshConsecutive();
            const form = document.getElementById('taskCreateForm');
            if (form) form.reset();

            const titleEl = document.getElementById('taskTitleInput');
            if (titleEl) {
                if (titleEl.tagName === 'DIV') titleEl.innerHTML = '';
                else titleEl.value = '';
            }

            window.TaskitatorRecurrenceUI?.resetCreate();
            const pIdField = document.getElementById('creationParentId');
            if (pIdField) pIdField.value = parentId || '';
            window.TaskitatorStatusCountUI?.setup('create', null, parentId || null);

            const modalTitle = document.getElementById('addTaskModalTitle');
            if (modalTitle) modalTitle.textContent = titleLabel;

            const critBox = document.getElementById('criteriaBoxContainer');
            if (critBox) critBox.style.display = 'none';

            const subtaskList = document.getElementById('subtaskBuilderList');
            if (subtaskList) subtaskList.innerHTML = '';

            const createQuickSubInput = document.getElementById('createQuickSubtaskInput');
            if (createQuickSubInput) { createQuickSubInput.value = ''; createQuickSubInput._quickGeneration = (createQuickSubInput._quickGeneration || 0) + 1; createQuickSubInput._quickChips?.clear(); }

            const dueIn = document.getElementById('taskDueDateInput');
            if (dueIn) {
                dueIn.value = (host.view.current() === 'today') ? host.clock.today() : '';
            }
            window.TaskitatorDeadlineUI?.setup('create', null, parentId || null); // Phase 7.8

            const bonusCheckbox = document.getElementById('bonusTaskCheckbox');
            createModalIsBonus = false;
            if (bonusCheckbox) bonusCheckbox.checked = false;
            dpSetup('create',{});
            {const aiBox = document.getElementById('aiLockCheckbox'); if (aiBox) aiBox.checked = false;
            window.TaskitatorDynamicBonusUI?.setup('create', null);}

            const mrStudySelect = document.getElementById('taskMrstudyRuleSelect');
            const mrStudyRewardInputs = document.getElementById('mrstudyRewardInputs');
            const mrstudyXpInput = document.getElementById('mrstudyXpInput');
            const mrstudyBanchInput = document.getElementById('mrstudyBanchInput');
            const aiLockCheckbox = document.getElementById('aiLockCheckbox');
            const strictPrereqCheckbox = document.getElementById('strictPrereqCheckbox');
            const mrstudyAiNotice = document.getElementById('mrstudyAiNotice');

            if (mrStudySelect) mrStudySelect.value = '';
            if (mrStudyRewardInputs) mrStudyRewardInputs.style.display = 'none';
            if (mrstudyXpInput) mrstudyXpInput.value = '';
            if (mrstudyBanchInput) mrstudyBanchInput.value = '';
            if (aiLockCheckbox) {
                aiLockCheckbox.checked = false;
                aiLockCheckbox.disabled = false;
            }
            if (strictPrereqCheckbox) {
                strictPrereqCheckbox.checked = false;
                strictPrereqCheckbox.disabled = false;
            }
            if (mrstudyAiNotice) mrstudyAiNotice.style.display = 'none';
            
            const exemplarInput = document.getElementById('createExemplarInput');
            const exemplarChip = document.getElementById('createExemplarChip');
            const exemplarGuidance = document.getElementById('exemplarGuidanceNote');
            if (exemplarInput) {
                exemplarInput.value = '';
                delete exemplarInput._savedCriteriaFile;
            }
            if (exemplarChip) exemplarChip.style.display = 'none';
            if (exemplarGuidance) exemplarGuidance.style.display = 'none';

            const pIdFieldVal = parentId || '';

            const projectGroup = document.getElementById('createProjectCloud')?.closest('.form-group');
            if (projectGroup) {
                projectGroup.style.display = pIdFieldVal ? 'none' : 'block';
            }

            createModalSelectedTags.clear();
            createModalSelectedPriority = host.catalogs.lowestPriority();

            if (pIdFieldVal) {
                const parentTask = host.tasks.getAll().find(t => t.id === pIdFieldVal);
                createModalSelectedProject = parentTask ? parentTask.project_id : 'inbox';
            } else {
                createModalSelectedProject = preselectedProjectId || 'inbox';
            }

            renderModalTagCloud('createTagCloud', createModalSelectedTags);
            renderModalPriorityCloud('createPriorityCloud', false);
            renderModalProjectCloud('createProjectCloud', false);

            criteriaValidationState = { validated: false, score: 0, isTemplate: false, isSavedCriteria: false, savedCriteriaText: '' };
            const feedback = document.getElementById('criteriaFeedbackBox');
            if (feedback) {
                feedback.style.display = 'none';
                feedback.className = 'criteria-feedback-box';
                feedback.innerHTML = '';
            }

            updateMrStudyRuleDropdown();

            const modal = document.getElementById('addTaskModal');
            if (modal) {
                modal.classList.add('open');
                setTimeout(() => { if (titleEl) titleEl.focus(); }, 100);
            }
        }


        // =========================================================================
        // Task drafts: park an unfinished create/edit form. Nothing is created, locked or sent to AI.
        // =========================================================================
        const draftsApi = () => window.TaskitatorDrafts;
        const fieldValue = id => { const e = document.getElementById(id); return !e ? '' : (e.tagName === 'DIV' || e.isContentEditable) ? e.textContent : e.value; };
        const setField = (id, v) => { const e = document.getElementById(id); if (!e) return; if (e.tagName === 'DIV' || e.isContentEditable) e.textContent = v; else e.value = v; };
        const setChecked = (id, v) => { const e = document.getElementById(id); if (e && !e.disabled) { e.checked = Boolean(v); e.dispatchEvent(new Event('change', { bubbles: true })); } };
        const knownPriority = id => id && (host.catalogs.priorities() || []).some(p => p.id === id) ? id : host.catalogs.lowestPriority();
        const knownProject = id => (host.catalogs.projects() || []).some(p => p.id === id) ? id : 'inbox';

        function collectCreateDraft() {
            const subtasks = [...document.querySelectorAll('#subtaskBuilderList .subtask-input-title')].map(i => i.value.trim()).filter(Boolean);
            const pending = document.getElementById('createQuickSubtaskInput')?.value.trim();
            if (pending) subtasks.push(pending);
            return {
                title: fieldValue('taskTitleInput').trim(), description: fieldValue('taskDescInput').trim(), due_date: fieldValue('taskDueDateInput'),
                parent_id: fieldValue('creationParentId') || null, project_id: createModalSelectedProject, priority_id: createModalSelectedPriority,
                tags: [...createModalSelectedTags], is_bonus: createModalIsBonus || Boolean(document.getElementById('bonusTaskCheckbox')?.checked),
                strict_prerequisites: Boolean(document.getElementById('strictPrereqCheckbox')?.checked),
                ai_locked: Boolean(document.getElementById('aiLockCheckbox')?.checked), criteria: fieldValue('taskCriteriaInput').trim(),
                dynamic_priority_target: dpValue('create'),
                mrstudy_rule_id: fieldValue('taskMrstudyRuleSelect'), mrstudy_xp: fieldValue('mrstudyXpInput'), mrstudy_banch: fieldValue('mrstudyBanchInput'),
                subtasks
            };
        }
        const confirmDraft = (title, message, confirmLabel) => window.TaskitatorConfirm({ title, message, confirmLabel });
        async function saveCreateDraft() {
            const api = draftsApi();
            if (!api) { window.TaskitatorNotify('Drafts are unavailable. Reload Taskitator.'); return; }
            if (!(await confirmDraft('Save draft?', 'Keep this form in Drafts. Nothing is created or locked.' + (activeCreateDraftId ? ' This replaces the draft you opened.' : ''), 'Save draft'))) return;
            try { activeCreateDraftId = api.saveCreate(collectCreateDraft(), activeCreateDraftId); }
            catch (err) { window.TaskitatorNotify(err.message); return; }
            document.getElementById('addTaskModal')?.classList.remove('open');
            activeCreateDraftId = null;
            window.TaskitatorNotify('Draft saved. Find it in the menu under Drafts.');
            refreshDraftBadges();
        }
        // Opens the create form pre-filled. Attachments (reference file) and the validation score are not stored.
        function openCreateFromDraft(id) {
            const d = draftsApi()?.getCreate(id);
            if (!d) { window.TaskitatorNotify('This draft no longer exists.'); return; }
            let parentId = d.parent_id;
            if (parentId) {
                const parent = host.tasks.getAll().find(t => t.id === parentId);
                if (!parent || parent.status === 'trash') { parentId = null; window.TaskitatorNotify('This draft’s parent task no longer exists. It will be created at the top level.'); }
            }
            openTaskCreationModal(parentId, 'Create New Task', parentId ? null : knownProject(d.project_id));
            if (!document.getElementById('addTaskModal')?.classList.contains('open')) return;
            activeCreateDraftId = id;
            setField('taskTitleInput', d.title); setField('taskDescInput', d.description); setField('taskDueDateInput', d.due_date);
            createModalSelectedTags.clear();
            const tags = host.catalogs.tags();
            d.tags.filter(t => tags.includes(t)).forEach(t => createModalSelectedTags.add(t));
            createModalSelectedPriority = knownPriority(d.priority_id);
            if (!parentId) createModalSelectedProject = knownProject(d.project_id);
            createModalIsBonus = d.is_bonus; setChecked('bonusTaskCheckbox', d.is_bonus);
            setChecked('strictPrereqCheckbox', d.strict_prerequisites);
            setChecked('aiLockCheckbox', d.ai_locked); setField('taskCriteriaInput', d.criteria);
            if (d.mrstudy_rule_id && document.querySelector('#taskMrstudyRuleSelect option[value="' + CSS.escape(d.mrstudy_rule_id) + '"]')) {
                setField('taskMrstudyRuleSelect', d.mrstudy_rule_id);
                document.getElementById('taskMrstudyRuleSelect')?.dispatchEvent(new Event('change', { bubbles: true }));
                setField('mrstudyXpInput', d.mrstudy_xp); setField('mrstudyBanchInput', d.mrstudy_banch);
            }
            dpSetup('create', { target: d.dynamic_priority_target && knownPriority(d.dynamic_priority_target) === d.dynamic_priority_target ? d.dynamic_priority_target : null });
            const list = document.getElementById('subtaskBuilderList');
            if (list) {
                list.innerHTML = '';
                for (const text of d.subtasks) {
                    const row = document.createElement('div');
                    row.className = 'subtask-builder-item';
                    row.innerHTML = '<input type="text" class="subtask-input-title" style="flex: 1; padding: 6px; border-radius: 6px; border: 1px solid var(--border-color); background: var(--bg-color); color: var(--text-color);"><button type="button" class="action-del-btn">✕</button>';
                    row.querySelector('input').value = text;
                    row.querySelector('.action-del-btn').addEventListener('click', () => row.remove());
                    list.appendChild(row);
                }
            }
            renderModalTagCloud('createTagCloud', createModalSelectedTags);
            renderModalPriorityCloud('createPriorityCloud', false);
            renderModalProjectCloud('createProjectCloud', false);
        }

        function collectEditDraft() {
            return {
                title: fieldValue('editTaskTitle').trim(), description: fieldValue('editTaskDesc').trim(), due_date: fieldValue('editTaskDueDate'),
                parent_id: fieldValue('editTaskParentSelect'), project_id: editModalSelectedProject, priority_id: editModalSelectedPriority,
                tags: [...editModalSelectedTags], is_bonus: editModalIsBonus,
                strict_prerequisites: Boolean(document.getElementById('editStrictPrereqCheckbox')?.checked),
                criteria: fieldValue('editTaskCriteria').trim(), dynamic_priority_target: dpValue('edit')
            };
        }
        async function saveEditDraft() {
            if (!activeDetailTaskId) return;
            if (!(await confirmDraft('Save draft?', 'Keep these edits in Drafts. The task itself is unchanged until you press Save Changes. This replaces any earlier draft of this task.', 'Save draft'))) return;
            try { draftsApi().saveEdit(activeDetailTaskId, collectEditDraft()); }
            catch (err) { window.TaskitatorNotify(err.message); return; }
            window.TaskitatorNotify('Draft saved. The task itself is unchanged until you press Save Changes.');
            refreshEditDraftBanner(activeDetailTaskId);
            refreshDraftBadges();
        }
        // Only controls the user is currently allowed to change are filled, so a draft can never bypass a lock or shield.
        async function applyEditDraft(taskId) {
            const d = draftsApi()?.getEdit(taskId);
            if (!d) return;
            if (!(await confirmDraft('Restore draft?', 'The form is filled with the draft\'s edits. Anything you typed here and did not save is replaced.', 'Restore'))) return;
            const writable = id => { const e = document.getElementById(id); return e && !e.disabled && e.contentEditable !== 'false'; };
            if (writable('editTaskTitle')) setField('editTaskTitle', d.title);
            if (writable('editTaskDesc')) setField('editTaskDesc', d.description);
            if (writable('editTaskDueDate')) setField('editTaskDueDate', d.due_date);
            if (writable('editTaskParentSelect') && [...document.getElementById('editTaskParentSelect').options].some(o => o.value === d.parent_id)) { setField('editTaskParentSelect', d.parent_id); parentPickLabel(); }
            if (writable('editTaskCriteria')) setField('editTaskCriteria', d.criteria);
            editModalSelectedTags.clear();
            const tags = host.catalogs.tags();
            d.tags.filter(t => tags.includes(t)).forEach(t => editModalSelectedTags.add(t));
            editModalSelectedPriority = knownPriority(d.priority_id);
            editModalSelectedProject = knownProject(d.project_id);
            if (writable('editBonusTaskCheckbox')) { editModalIsBonus = d.is_bonus; setChecked('editBonusTaskCheckbox', d.is_bonus); }
            if (writable('editStrictPrereqCheckbox')) setChecked('editStrictPrereqCheckbox', d.strict_prerequisites);
            renderModalTagCloud('editTagCloud', editModalSelectedTags);
            renderModalPriorityCloud('editPriorityCloud', true);
            renderModalProjectCloud('editProjectCloud', true);
            window.TaskitatorNotify('Draft changes restored. Review them, then press Save Changes.');
        }
        function refreshEditDraftBanner(taskId) {
            let banner = document.getElementById('editDraftBanner');
            const modal = document.getElementById('taskDetailModal');
            const d = taskId ? draftsApi()?.getEdit(taskId) : null;
            if (!d || !modal) { banner?.remove(); return; }
            if (!banner) {
                banner = document.createElement('div');
                banner.id = 'editDraftBanner';
                banner.className = 'draft-banner';
                const box = modal.querySelector('.modal-box');
                box?.insertBefore(banner, box.firstChild);
            }
            banner.textContent = '';
            const label = document.createElement('span');
            label.textContent = 'You have draft changes for this task (' + (window.TaskitatorI18n?.dateTime(d.saved_at) ?? new Date(d.saved_at).toLocaleString()) + ').';
            const restore = document.createElement('button'); restore.type = 'button'; restore.className = 'icon-btn'; restore.textContent = 'Restore';
            restore.addEventListener('click', () => applyEditDraft(taskId));
            const discard = document.createElement('button'); discard.type = 'button'; discard.className = 'icon-btn'; discard.textContent = 'Discard draft';
            discard.addEventListener('click', () => { draftsApi().removeEdit(taskId); refreshEditDraftBanner(taskId); refreshDraftBadges(); });
            banner.append(label, restore, discard);
        }

        // Drafts list (menu entry): one overlay built on demand so every page that has task forms gets it.
        function refreshDraftBadges() {
            const n = draftsApi()?.count() || 0;
            document.querySelectorAll('[data-draft-count]').forEach(el => { el.textContent = n ? ' (' + n + ')' : ''; });
        }
        function openDraftsList() {
            const api = draftsApi();
            if (!api) return;
            api.pruneEdits(host.tasks.getAll().filter(t => t.status !== 'trash').map(t => t.id));
            document.getElementById('draftsListModal')?.remove();
            const overlay = document.createElement('div');
            overlay.className = 'modal-overlay open'; overlay.id = 'draftsListModal';
            const box = document.createElement('div'); box.className = 'modal-box';
            const head = document.createElement('h3'); head.style.cssText = 'margin-top:0;color:var(--primary);'; head.textContent = 'Drafts';
            box.appendChild(head);
            const close = () => overlay.remove();
            const row = (title, meta, openFn, deleteFn) => {
                const r = document.createElement('div'); r.className = 'draft-row';
                const info = document.createElement('div'); info.style.cssText = 'flex:1;min-width:0;';
                const t = document.createElement('strong'); t.textContent = title || '(untitled)';
                const m = document.createElement('div'); m.className = 'draft-meta'; m.textContent = meta;
                info.append(t, m);
                const open = document.createElement('button'); open.type = 'button'; open.className = 'icon-btn'; open.textContent = 'Open';
                open.addEventListener('click', () => { close(); openFn(); });
                const del = document.createElement('button'); del.type = 'button'; del.className = 'icon-btn'; del.textContent = 'Delete';
                del.addEventListener('click', async () => {
                    if (!(await window.TaskitatorConfirm('Delete this draft?'))) return;
                    deleteFn(); openDraftsList(); refreshDraftBadges();
                });
                r.append(info, open, del); box.appendChild(r);
            };
            const creates = api.listCreate(), edits = api.listEdits();
            for (const d of creates) row(d.title, 'New task · saved ' + (window.TaskitatorI18n?.dateTime(d.saved_at) ?? new Date(d.saved_at).toLocaleString()), async () => { if (await confirmDraft('Restore draft?', 'The new-task form opens with this draft filled in. Nothing is created until you save it.', 'Restore')) openCreateFromDraft(d.id); }, () => api.removeCreate(d.id));
            for (const d of edits) {
                const task = host.tasks.getAll().find(t => t.id === d.task_id);
                row(task ? task.title : d.title, 'Edit of an existing task · saved ' + (window.TaskitatorI18n?.dateTime(d.saved_at) ?? new Date(d.saved_at).toLocaleString()), () => openTaskDetailModal(d.task_id), () => api.removeEdit(d.task_id));
            }
            if (!creates.length && !edits.length) {
                const empty = document.createElement('p'); empty.className = 'draft-meta'; empty.textContent = 'No drafts. Use “Draft” when creating or editing a task.';
                box.appendChild(empty);
            }
            const actions = document.createElement('div'); actions.style.cssText = 'display:flex;justify-content:flex-end;margin-top:16px;';
            const closeBtn = document.createElement('button'); closeBtn.type = 'button'; closeBtn.className = 'icon-btn'; closeBtn.textContent = 'Close';
            closeBtn.addEventListener('click', close);
            actions.appendChild(closeBtn); box.appendChild(actions); overlay.appendChild(box);
            overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
            document.body.appendChild(overlay);
        }
        function initDrafts() {
            document.getElementById('saveTaskDraftBtn')?.addEventListener('click', saveCreateDraft);
            document.getElementById('saveEditDraftBtn')?.addEventListener('click', saveEditDraft);
            document.addEventListener('click', e => {
                const link = e.target.closest?.('[data-open-drafts]');
                if (link) { e.preventDefault(); document.getElementById('drawerBackdrop')?.click(); openDraftsList(); }
            });
            window.addEventListener('taskitator-drafts-changed', refreshDraftBadges);
            window.addEventListener('taskitator-auth-ready', refreshDraftBadges);
            refreshDraftBadges();
        }

        function init() {
            if (initialized) return;
            initialized = true;
            try {
                const rawRules = localStorage.getItem('taskitator_mrstudy_rules');
                if (rawRules) {
                    activeMrStudyRules = JSON.parse(rawRules) || [];
                    isMrStudyLinked = activeMrStudyRules.length > 0;
                }
            } catch (e) {}

            updateSavedCriteriaBadge();

            // Sibling Criteria Inheritance
            const applySiblingInheritBtn = document.getElementById('applySiblingInheritBtn');
            if (applySiblingInheritBtn) {
                applySiblingInheritBtn.addEventListener('click', async () => {
                    const siblingSelect = document.getElementById('siblingTaskSelect');
                    const sibId = siblingSelect?.value;
                    if (!sibId) {
                        window.TaskitatorNotify('Please select a sibling task first.');
                        return;
                    }

                    const sibling = host.tasks.getAll().find(t => t.id === sibId);
                    if (!sibling) return;

                    const editTaskCriteriaInput = document.getElementById('editTaskCriteria');
                    const editAiLockCheckbox = document.getElementById('editAiLockCheckbox');
                    const editCriteriaBoxContainer = document.getElementById('editCriteriaBoxContainer');
                    const editExemplarChip = document.getElementById('editExemplarChip');
                    const editExemplarName = document.getElementById('editExemplarName');
                    const editExemplarSize = document.getElementById('editExemplarSize');
                    const editFeedback = document.getElementById('editCriteriaFeedbackBox');

                    let inheritedTemplateText = sibling.raw_proof_criteria || '';
                    if (!inheritedTemplateText && sibling.proof_criteria) {
                        const { varMap } = SmartCriteriaEngine.parseTitle(sibling.raw_title || sibling.title);
                        inheritedTemplateText = SmartCriteriaEngine.reverseSubstitute(sibling.proof_criteria, varMap);
                    }

                    if (editTaskCriteriaInput) editTaskCriteriaInput.value = inheritedTemplateText;
                    if (editAiLockCheckbox) editAiLockCheckbox.checked = true;
                    if (editCriteriaBoxContainer) editCriteriaBoxContainer.style.display = 'block';

                    if (window.ExemplarStore) {
                        const sibRecord = await ExemplarStore.getExemplar(sibling.id);
                        const inlineObj = sibRecord?.inline_data || sibRecord?.inlineData;
                        if (inlineObj && inlineObj.data) {
                            try {
                                const mimeType = inlineObj.mime_type || sibRecord.mimeType || 'application/pdf';
                                const fileName = sibRecord.fileName || sibRecord.filename || 'cloned_exemplar.pdf';
                                const byteChars = atob(inlineObj.data);
                                const byteNums = new Array(byteChars.length);
                                for (let i = 0; i < byteChars.length; i++) {
                                    byteNums[i] = byteChars.charCodeAt(i);
                                }
                                const byteArray = new Uint8Array(byteNums);
                                const clonedBlob = new Blob([byteArray], { type: mimeType });
                                pendingEditExemplarFile = new File([clonedBlob], fileName, { type: mimeType });

                                if (editExemplarName) editExemplarName.textContent = pendingEditExemplarFile.name;
                                if (editExemplarSize) editExemplarSize.textContent = (pendingEditExemplarFile.size / (1024 * 1024)).toFixed(2) + ' MB';
                                if (editExemplarChip) editExemplarChip.style.display = 'flex';
                            } catch (err) {
                                console.warn('[Inheritance] Exemplar blob reconstruction error:', err);
                            }
                        }
                    }

                    editCriteriaValidationState = { validated: true, score: 10, isTemplate: true, isSavedCriteria: false, savedCriteriaText: '' };
                    if (editFeedback) {
                        editFeedback.style.display = 'block';
                        editFeedback.className = 'criteria-feedback-box pass';
                        editFeedback.innerHTML = `<strong>✓ Inherited (10/10)</strong>: Copied raw template criteria and reference exemplar from "${TaskitatorSafety.escapeHtml(sibling.title)}".`;
                    }
                });
            }

            // Phase 7.17.1: consecutive ranges (Auto create is gone). Consecutive must be ticked (Pro). A mistake, or a priority or
            // project that doesn't exist, keeps the whole text as one plain subtask. One Pro check, one in-app confirm by size.
            async function consecutiveRange({ input, raw, extra, generation, noticeEl, consecutiveCb, create, plain, done }) {
                const show = msg => { if (noticeEl) { noticeEl.textContent = msg; noticeEl.style.display = 'block'; } };
                const restore = () => { if (generation === input._quickGeneration && input.value === '') input.value = raw; };
                if (!consecutiveCb?.checked) { show('Tick Consecutive to create a range. Nothing was created.'); restore(); return; }
                const exp = SmartCriteriaEngine.expandConsecutiveRange(raw, extra);
                if (exp.tooMany) { show(`A range can make up to ${SmartCriteriaEngine.RANGE_MAX} subtasks at once. Nothing was created.`); restore(); return; }
                const unknown = exp.ok && exp.tokens.some(t => (t[0] === '!' || t[0] === '#') && !nlpEntryFor(t));
                if (!exp.ok || unknown) { plain(); done(); show('That range could not be read, so it was added as plain text.'); return; }
                input._pendingConsecutiveText = raw;
                try {
                    const check = await grantConsecutive();
                    if (!check.allowed) {
                        if (check.status !== 'error') consecutiveCb.checked = false;
                        show(check.message);
                        restore();
                        return;
                    }
                    const tier = SmartCriteriaEngine.rangeTier(exp.count, exp.params);
                    if (tier !== 'none') {
                        const ok = typeof window.TaskitatorConfirm === 'function' && await window.TaskitatorConfirm({
                            title: `Create ${exp.count} subtasks?`,
                            message: `This creates ${exp.count} subtasks, numbered ${exp.from} to ${exp.to}${exp.params ? ', with the values you set for each part' : ''}.` + (tier === 'alarm' ? '\n\nThat is a lot of subtasks. Check the range before you continue.' : ''),
                            confirmLabel: `Create ${exp.count}`,
                            tone: tier === 'alarm' ? 'alarm' : 'primary'
                        });
                        if (!ok) { restore(); return; }
                    }
                    if (noticeEl) { noticeEl.style.display = 'none'; noticeEl.textContent = ''; }
                    create(exp.items);
                    done();
                } finally {
                    if (input._pendingConsecutiveText === raw) delete input._pendingConsecutiveText;
                    input.focus?.();
                }
            }
            // Phase 7.17.1: the quick subtask fields turn !priority, #project, @tag, $$ and && into cards on space (like the
            // Create Task rows). Cards sit under the field; removing one puts its text back. On Enter the cards' tokens are
            // added to the text, so creation parses them exactly as before.
            function quickInputChips(input, box, parentDue) {
                const st = { bonus: false, priority: null, project: null, tags: [], parent: false };
                const putBack = raw => { const t = input.value.replace(/\s+$/, ''); input.value = (t ? t + ' ' : '') + raw; input.focus?.(); };
                const draw = () => {
                    if (!box?.replaceChildren) return;
                    box.replaceChildren();
                    const mk = (cls, html, onRemove) => {
                        const span = document.createElement('span');
                        span.className = 'nlp-chip ' + cls; span.setAttribute('contenteditable', 'false');
                        span.innerHTML = html + ' <button type="button" class="nlp-chip-remove" aria-label="Remove">&times;</button>';
                        span.querySelector('button').addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); onRemove(); draw(); });
                        box.appendChild(span);
                    };
                    if (st.bonus) mk('nlp-bonus', '<svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-bonus"></use></svg> Bonus', () => { st.bonus = false; putBack('$$'); });
                    quickChipNodes({ priority_id: st.priority?.value, project_id: st.project?.value, tags: st.tags.map(t => t.value) }, { priority: null, project: null }, (kind, value) => {
                        if (kind === 'tag') { const t = st.tags.find(x => x.value === value); st.tags = st.tags.filter(x => x !== t); if (t) putBack(t.raw); }
                        else { const e = st[kind]; st[kind] = null; if (e) putBack(e.raw); }
                        draw();
                    }).forEach(n => box.appendChild(n));
                    if (st.parent) mk('nlp-date', '<svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-calendar"></use></svg> Parent date', () => { st.parent = false; putBack('&&'); });
                    box.hidden = !box.childNodes.length;
                };
                input.addEventListener('keydown', e => {
                    if (e.key !== ' ' || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
                    const pos = input.selectionStart ?? input.value.length;
                    const m = input.value.slice(0, pos).match(/(?:^|\s)(\$\$|&&|[#!@][\p{L}\p{N}\p{M}_.\-]+)$/u);
                    if (!m) return;
                    // A token inside a consecutive range ({num==...[1-4:!1]}) is part of the range, not a card.
                    if (/\{num==[^}]*$/i.test(input.value.slice(0, pos))) return;
                    const entry = m[1] === '&&' ? (parentDue() ? { kind: 'parent', raw: '&&' } : null) : nlpEntryFor(m[1]);
                    if (!entry) return;
                    e.preventDefault();
                    const start = pos - m[1].length;
                    input.value = input.value.slice(0, start) + input.value.slice(pos);
                    input.setSelectionRange?.(start, start);
                    if (entry.kind === 'bonus') st.bonus = true;
                    else if (entry.kind === 'parent') st.parent = true;
                    else if (entry.kind === 'tag') { if (entry.isNew) host.catalogs.addTag(entry.value); if (!st.tags.some(t => t.value === entry.value)) st.tags.push(entry); }
                    else st[entry.kind] = entry;
                    draw();
                });
                return {
                    tokens: () => [st.bonus && '$$', st.priority?.raw, st.project?.raw, ...st.tags.map(t => t.raw), st.parent && '&&'].filter(Boolean),
                    clear: () => { st.bonus = false; st.priority = null; st.project = null; st.tags = []; st.parent = false; draw(); }
                };
            }
            const buildDetailSubtask = (rawInput, parentTask, id, createdAt) => {
                const quick = quickParse(rawInput);
                const isBonusSub = quick.bonus;
                const cleanedBonusInput = quick.text;
                const { cleanTitle, varMap } = SmartCriteriaEngine.parseTitle(cleanedBonusInput);
                const templateCriteria = parentTask.raw_proof_criteria || parentTask.proof_criteria || '';
                let resolvedCriteria = '';
                if (templateCriteria) resolvedCriteria = SmartCriteriaEngine.resolveCriteria(templateCriteria, varMap).resolvedText;
                return {
                    id,
                    parent_id: parentTask.id,
                    title: cleanTitle,
                    raw_title: cleanedBonusInput,
                    description: '',
                    tags: quick.tags.slice(),
                    priority_id: quick.priority ? quick.priority.id : host.catalogs.lowestPriority(),
                    project_id: quick.project ? quick.project.id : (parentTask.project_id || 'inbox'),
                    status: 'active',
                    due_date: quick.parent ? (document.getElementById('editTaskDueDate')?.value || parentTask.due_date || '') : '',
                    ai_locked: false,
                    proof_criteria: resolvedCriteria,
                    raw_proof_criteria: templateCriteria,
                    strict_prerequisites: false,
                    is_bonus: isBonusSub,
                    created_at: createdAt,
                    completed_at: null
                };
            };
            const refreshDetailAfterAdd = () => {
                const taskDetailModal = document.getElementById('taskDetailModal');
                refreshDetailSubtaskList(activeDetailTaskId, taskDetailModal?._customRenderFn);
                if (typeof taskDetailModal?._customRenderFn === 'function') taskDetailModal._customRenderFn();
                else host.view.refresh();
            };
            const createDetailBatch = (items, parentTask) => {
                const all = host.tasks.getAll(), used = new Set(all.map(t => t.id)), base = Date.now();
                items.forEach((raw, i) => {
                    let id;
                    do { id = 'task_' + base + '_' + i.toString(36) + Math.random().toString(36).substr(2, 4); } while (used.has(id));
                    used.add(id);
                    all.push(buildDetailSubtask(raw, parentTask, id, new Date(base + i).toISOString()));
                });
                host.tasks.save();
                refreshDetailAfterAdd();
            };
            // Phase 7.10: one parse for both quick fields; new @tags join the tag list the way typed chips do.
            const quickParse = raw => {
                const M = window.TaskitatorNlpMatch || globalThis.TaskitatorNlpMatch;
                if (!M?.parseQuick) { // matcher not loaded: keep the old $$-only behaviour
                    const text = String(raw == null ? '' : raw);
                    return { text: text.replace(/\$\$/g, ' ').replace(/\s+/g, ' ').trim(), bonus: text.includes('$$'), priority: null, project: null, tags: [], newTags: [] };
                }
                const q = M.parseQuick(raw, host.catalogs, n => window.TaskitatorI18n?.translateText?.(n) || n);
                q.newTags.forEach(t => host.catalogs.addTag(t));
                // Phase 7.17.1: no date words in quick subtasks (yet). && = "same date as the parent".
                q.parent = /(?:^|\s)&&(?=\s|$)/.test(q.text);
                if (q.parent) q.text = q.text.replace(/(?:^|\s)&&(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
                return q;
            };
            // Phase 7.14: resolves one typed token exactly as the parser does. Returns {kind, value, raw} or null (unknown names stay text).
            const nlpEntryFor = tok => {
                const M = window.TaskitatorNlpMatch || globalThis.TaskitatorNlpMatch;
                if (!M?.parseQuick) return null;
                const one = M.parseQuick(tok, host.catalogs, n => window.TaskitatorI18n?.translateText?.(n) || n);
                if (one.bonus) return { kind: 'bonus', value: null, raw: '$$' };
                if (one.priority) return { kind: 'priority', value: one.priority.id, raw: tok };
                if (one.project) return { kind: 'project', value: one.project.id, raw: tok };
                if (one.tags.length) return { kind: 'tag', value: one.tags[0], raw: tok, isNew: one.newTags.includes(one.tags[0]) };
                return null;
            };
            // Removable chips for a quick subtask's priority, project and tags. `defaults` are the values that need no chip.
            const quickChipNodes = window.TaskitatorQuickChips = (v, defaults, onRemove) => {
                const nodes = [], esc = s => TaskitatorSafety.escapeHtml(s);
                const chip = (cls, type, html, kind, value) => {
                    const span = document.createElement('span');
                    span.className = 'nlp-chip ' + cls; span.dataset.type = type; span.setAttribute('contenteditable', 'false');
                    span.innerHTML = html + ' <button type="button" class="nlp-chip-remove" aria-label="Remove">&times;</button>';
                    span.querySelector('button').addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); onRemove(kind, value); });
                    nodes.push(span);
                };
                if (v.priority_id && v.priority_id !== defaults.priority) {
                    const p = host.catalogs.priorities().find(x => x.id === v.priority_id);
                    if (p) chip('nlp-prio', 'prio', `<span class="priority-color-dot" style="background:${esc(TaskitatorSafety.cssColor(p.color))}; width:8px; height:8px; display:inline-block; border-radius:50%;"></span> ${esc(p.name)}`, 'priority');
                }
                if (v.project_id && v.project_id !== defaults.project) {
                    const p = host.catalogs.projects().find(x => x.id === v.project_id);
                    if (p) chip('nlp-proj', 'proj', `<span>${esc(p.icon || '')}</span> ${esc(p.name)}`, 'project');
                }
                for (const t of v.tags || []) chip('nlp-tag', 'tag', `# ${esc(t)}`, 'tag', t);
                if (v.parent) chip('nlp-date', 'date', `<svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-calendar"></use></svg> Parent date`, 'parent', null);
                return nodes;
            };
            const addBuilderItem = (rawText) => {
                const subtaskBuilderList = document.getElementById('subtaskBuilderList');
                if (!subtaskBuilderList) return;
                const div = document.createElement('div');
                div.className = 'subtask-builder-item';
                div.style.flexWrap = 'wrap';
                const q = quickParse(rawText);
                // Phase 7.10: the parsed values live on the row (not in the text); chips under the row remove them one by one.
                div._quick = { bonus: q.bonus, priority_id: q.priority ? q.priority.id : null, project_id: q.project ? q.project.id : null, tags: q.tags.slice(), parent: q.parent, raw: q.parent ? [{ kind: 'parent', value: null, raw: '&&' }] : [] };
                // Phase 7.14: the literal token behind each resolved value, so removing its chip can put it back into the text.
                {
                    const M = window.TaskitatorNlpMatch || globalThis.TaskitatorNlpMatch;
                    for (const tok of String(rawText).match(/\$\$|[#!@][\p{L}\p{N}\p{M}_.\-]+/gu) || []) {
                        const entry = M?.parseQuick ? nlpEntryFor(tok) : null;
                        if (entry) div._quick.raw.push(entry);
                    }
                }
                div.innerHTML = `
                                <input type="text" class="subtask-input-title" value="${TaskitatorSafety.escapeHtml(q.text)}" style="flex: 1; padding: 6px; border-radius: 6px; border: 1px solid var(--border-color); background: var(--card-bg); color: var(--text-color);" required>
                                <button type="button" class="action-del-btn">✕</button>
                                <div class="quick-chips" style="flex-basis:100%; display:flex; flex-wrap:wrap; gap:4px;"></div>
                            `;
                const chipsEl = div.querySelector('.quick-chips');
                const drawChips = () => {
                    if (!chipsEl?.replaceChildren) return;
                    chipsEl.replaceChildren();
                    const v = div._quick;
                    if (v.bonus) {
                        const b = document.createElement('span');
                        b.className = 'nlp-chip nlp-bonus'; b.dataset.type = 'bonus'; b.setAttribute('contenteditable', 'false');
                        b.innerHTML = '<svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-bonus"></use></svg> Bonus <button type="button" class="nlp-chip-remove" aria-label="Remove">&times;</button>';
                        b.querySelector('button').addEventListener('click', e => { e.preventDefault(); restoreRaw('bonus', null); v.bonus = false; drawChips(); });
                        chipsEl.appendChild(b);
                    }
                    quickChipNodes({ priority_id: v.priority_id, project_id: v.project_id, tags: v.tags, parent: v.parent }, { priority: null, project: null }, (kind, value) => {
                        restoreRaw(kind, value);
                        if (kind === 'tag') v.tags = v.tags.filter(t => t !== value); else if (kind === 'parent') v.parent = false; else v[kind + '_id'] = null;
                        drawChips();
                    }).forEach(n => chipsEl.appendChild(n));
                    chipsEl.hidden = !chipsEl.childNodes.length;
                };
                // Phase 7.14: removing a chip puts its literal token back into the row's text, so it can be typed again.
                const titleInput = div.querySelector('.subtask-input-title');
                const restoreRaw = (kind, value) => {
                    const hit = div._quick.raw.find(x => x.kind === kind && (kind !== 'tag' || x.value === value));
                    if (!hit) return;
                    div._quick.raw = div._quick.raw.filter(x => x !== hit);
                    const text = titleInput.value.replace(/\s+$/, '');
                    titleInput.value = (text ? text + ' ' : '') + hit.raw;
                };
                // Phase 7.14: pressing space after a token that resolves turns it into a chip. Unknown names stay literal text.
                // New tags are accepted (stored like the parser stores them); a newer chip of priority or project replaces the older one.
                titleInput.addEventListener('keydown', e => {
                    if (e.key !== ' ' || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
                    const pos = titleInput.selectionStart ?? titleInput.value.length;
                    const m = titleInput.value.slice(0, pos).match(/(?:^|\s)(\$\$|&&|[#!@][\p{L}\p{N}\p{M}_.\-]+)$/u);
                    if (!m) return;
                    // Phase 7.17.1: && = the parent's date (only while the parent has one).
                    const entry = m[1] === '&&' ? (document.getElementById('taskDueDateInput')?.value ? { kind: 'parent', value: null, raw: '&&' } : null) : nlpEntryFor(m[1]);
                    if (!entry) return;
                    e.preventDefault();
                    const start = pos - m[1].length;
                    titleInput.value = titleInput.value.slice(0, start) + titleInput.value.slice(pos);
                    titleInput.setSelectionRange(start, start);
                    const v = div._quick;
                    if (entry.kind === 'bonus') { v.bonus = true; v.raw = v.raw.filter(x => x.kind !== 'bonus'); }
                    else if (entry.kind === 'parent') { v.parent = true; v.raw = v.raw.filter(x => x.kind !== 'parent'); }
                    else if (entry.kind === 'priority') { v.priority_id = entry.value; v.raw = v.raw.filter(x => x.kind !== 'priority'); }
                    else if (entry.kind === 'project') { v.project_id = entry.value; v.raw = v.raw.filter(x => x.kind !== 'project'); }
                    else {
                        if (entry.isNew) host.catalogs.addTag(entry.value);
                        if (!v.tags.includes(entry.value)) v.tags.push(entry.value);
                    }
                    if (!(entry.kind === 'tag' && v.raw.some(x => x.kind === 'tag' && x.value === entry.value))) v.raw.push(entry);
                    drawChips();
                });
                drawChips();
                div.querySelector('.action-del-btn').addEventListener('click', () => div.remove());
                subtaskBuilderList.appendChild(div);
            };

            // Dual-Panel Sequential Quick-Subtask Inputs (Enter commits, maintains focus, consecutive auto-increment)
            // Phase 7.17.1: shared by both panels. The field's text plus its cards' tokens make the subtask; a consecutive
            // single number ({num==3}) refills the field with the next number and keeps the cards.
            const bindQuickSubtaskInput = ({ input, chips, noticeId, toggleId, ready, addOne, addMany }) => {
                input.addEventListener('input', () => { input._quickGeneration = (input._quickGeneration || 0) + 1; });
                input.addEventListener('keydown', async (e) => {
                    if (e.key !== 'Enter' || e.isComposing) return;
                    e.preventDefault();
                    e.stopPropagation?.();
                    e.stopImmediatePropagation?.();
                    if (!ready()) return;
                    const text = input.value.trim(), extra = chips.tokens();
                    if (!text && !extra.length) return;
                    if (input._pendingConsecutiveText === text) return;
                    const full = [text, ...extra].join(' ').trim();
                    const generation = input._quickGeneration = (input._quickGeneration || 0) + 1;
                    // Consume submitted title synchronously before any async Pro entitlement check
                    input.value = '';
                    input.focus();
                    const noticeEl = document.getElementById(noticeId), consecutiveCb = document.getElementById(toggleId);
                    if (SmartCriteriaEngine.hasRangePattern(text)) {
                        await consecutiveRange({ input, raw: text, extra, generation, noticeEl, consecutiveCb,
                            create: items => addMany(items), plain: () => addOne(full), done: () => chips.clear() });
                        return;
                    }
                    addOne(full);
                    if (consecutiveCb && consecutiveCb.checked && /\{num==\d+\}/i.test(text)) {
                        input._pendingConsecutiveText = text;
                        try {
                            const check = await grantConsecutive();
                            if (generation !== input._quickGeneration || !consecutiveCb.checked) return;
                            if (check.allowed) {
                                if (noticeEl) { noticeEl.style.display = 'none'; noticeEl.textContent = ''; }
                                if (input.value === '') input.value = SmartCriteriaEngine.incrementConsecutiveNum(text);
                            } else {
                                chips.clear();
                                if (check.status !== 'error') consecutiveCb.checked = false;
                                if (noticeEl) { noticeEl.textContent = check.message; noticeEl.style.display = 'block'; }
                            }
                        } finally {
                            if (input._pendingConsecutiveText === text) delete input._pendingConsecutiveText;
                        }
                    } else chips.clear();
                });
            };
            const detailQuickSubtaskInput = document.getElementById('detailQuickSubtaskInput');
            if (detailQuickSubtaskInput) {
                const detailParent = () => host.tasks.getAll().find(t => t.id === activeDetailTaskId);
                const chips = detailQuickSubtaskInput._quickChips = quickInputChips(detailQuickSubtaskInput, document.getElementById('detailQuickSubtaskChips'),
                    () => document.getElementById('editTaskDueDate')?.value || detailParent()?.due_date || '');
                bindQuickSubtaskInput({
                    input: detailQuickSubtaskInput, chips, noticeId: 'detailConsecutiveNotice', toggleId: 'detailConsecutiveToggle',
                    ready: () => Boolean(activeDetailTaskId && detailParent()),
                    addOne: raw => {
                        const parentTask = detailParent();
                        if (!parentTask) return;
                        host.tasks.getAll().push(buildDetailSubtask(raw, parentTask, 'task_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4), new Date().toISOString()));
                        host.tasks.save();
                        refreshDetailAfterAdd();
                    },
                    addMany: items => { const parentTask = detailParent(); if (parentTask) createDetailBatch(items, parentTask); }
                });
            }

            const createQuickSubtaskInput = document.getElementById('createQuickSubtaskInput');
            if (createQuickSubtaskInput) {
                const chips = createQuickSubtaskInput._quickChips = quickInputChips(createQuickSubtaskInput, document.getElementById('createQuickSubtaskChips'),
                    () => document.getElementById('taskDueDateInput')?.value || '');
                bindQuickSubtaskInput({
                    input: createQuickSubtaskInput, chips, noticeId: 'createConsecutiveNotice', toggleId: 'createConsecutiveToggle',
                    ready: () => true,
                    addOne: raw => addBuilderItem(raw),
                    addMany: items => items.forEach(addBuilderItem)
                });
            }

            
            const bindConsecutiveToggle = (toggleId, noticeId, inputId) => {
                const toggleEl = document.getElementById(toggleId);
                const noticeEl = document.getElementById(noticeId);
                if (!toggleEl) return;
                toggleEl.disabled=true;
                toggleEl.addEventListener('change', async () => {
                    if (!toggleEl.checked) {
                        if (noticeEl) { noticeEl.style.display = 'none'; noticeEl.textContent = ''; }
                        return;
                    }
                    const check = await grantConsecutive();
                    if (check.allowed) {
                        if (noticeEl) { noticeEl.style.display = 'none'; noticeEl.textContent = ''; }
                        // Phase 7.10: ticking adds {num==1} once at the end of the field; the user changes the number.
                        const field = inputId && document.getElementById(inputId);
                        if (field && toggleEl.checked && !/\{num==/i.test(field.value)) {
                            field.value = (field.value.replace(/\s+$/, '') + ' {num==1}').trimStart();
                            field.focus?.();
                        }
                    } else {
                        toggleEl.checked = false;
                        if (noticeEl) {
                            noticeEl.textContent = check.message;
                            noticeEl.style.display = 'block';
                        }
                    }
                });
            };
            bindConsecutiveToggle('createConsecutiveToggle', 'createConsecutiveNotice', 'createQuickSubtaskInput');
            bindConsecutiveToggle('detailConsecutiveToggle', 'detailConsecutiveNotice', 'detailQuickSubtaskInput');
            // Phase 6.5 "?" panel next to the subtasks label. Phase 7.17.1: ranges, lists and parameters (Auto create is gone).
            const consecutiveHelpHtml = '<ol class="consec-steps">' +
                '<li><b>Tick Consecutive</b> (Pro) beside the subtask field.</li>' +
                '<li><b>One at a time:</b> type <code>Lesson {num==1}</code> and press Enter. The field refills with <code>Lesson {num==2}</code>.</li>' +
                '<li><b>Many at once:</b> write numbers and ranges with commas, like <code>Lesson {num==1,2,4-6}</code>, and press Enter once.</li>' +
                '<li><b>Parameters per part:</b> add <code>[part:parameters]</code> after a comma. Parameters (<code>!priority</code>, <code>@tag</code>, <code>#project</code>, <code>$$</code>) are separated by commas; parts by an underscore.</li></ol>' +
                '<div class="consec-demo"><code>Lesson {num==1-4,[1-2:!1,@school_3-4:!3]}</code><span class="consec-demo-label">creates</span>' +
                '<div class="consec-demo-out"><span>Lesson 1 · !1 @school</span><span>Lesson 2 · !1 @school</span><span>Lesson 3 · !3</span><span>Lesson 4 · !3</span></div></div>' +
                '<p>No spaces inside <code>{ }</code>. Two priorities or projects for one number: the first written wins for that number. A mistake, or a priority or project that doesn\'t exist, keeps the text as one plain subtask. Large ranges ask first.</p>';
            for (const [btnId, helpId] of [['createConsecHelpBtn', 'createConsecHelp'], ['detailConsecHelpBtn', 'detailConsecHelp']]) {
                const btn = document.getElementById(btnId), help = document.getElementById(helpId);
                if (!btn || !help) continue;
                help.innerHTML = consecutiveHelpHtml;
                btn.addEventListener('click', e => {
                    e.preventDefault();
                    help.hidden = !help.hidden;
                    btn.setAttribute('aria-expanded', String(!help.hidden));
                });
            }
            for(const id of ['createQuickSubtaskInput','detailQuickSubtaskInput']){const input=document.getElementById(id);if(input){input.setAttribute?.('enterkeyhint','done');input.addEventListener('beforeinput',e=>{if(e.inputType==='insertLineBreak'&&!e.isComposing){e.preventDefault();input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));}});}}
            void refreshConsecutive();
            let proExpiry=null;
            window.addEventListener('taskitator-pro-status',event=>{clearTimeout(proExpiry);const s=event.detail,allowed=s?.isPro===true&&s.status==='active'&&(s.expires_at===null||s.expires_at>Date.now());for(const id of ['createConsecutiveToggle','detailConsecutiveToggle']){const e=document.getElementById(id);if(e){e.disabled=!allowed;if(!allowed)e.checked=false;}}if(allowed&&s.expires_at!==null)proExpiry=setTimeout(()=>{void refreshConsecutive();},Math.min(2147483647,s.expires_at-Date.now()));});
            window.addEventListener('beforeunload',e=>{if(dirty()){e.preventDefault();e.returnValue='';}});
            document.addEventListener('keydown',e=>{if(e.key==='Escape'&&draft&&document.getElementById('taskDetailModal')?.classList.contains('open')){e.preventDefault();e.stopImmediatePropagation();if(discardDraft()){document.getElementById('taskDetailModal').classList.remove('open');activeDetailTaskId=null;}}},true);
            document.addEventListener('click',e=>{if(!draft)return;const link=e.target.closest?.('a[href]');if(link&&!discardDraft()){e.preventDefault();e.stopImmediatePropagation();}},true);
            window.addEventListener('taskitator-auth-ready',()=>{if(draft&&draft.session!==localStorage.getItem('taskitator_session_id')){draft=null;clearConsecutiveGrant();window.TaskitatorEditorDraft=null;activeDetailTaskId=null;pendingEditExemplarFile=null;document.getElementById('taskDetailModal')?.classList.remove('open');}});

            const openRootAddModalBtn = document.getElementById('openRootAddModalBtn');
            if (openRootAddModalBtn) {
                openRootAddModalBtn.addEventListener('click', () => {
                    openTaskCreationModal(null, 'Create New Task');
                });
            }

            const createQuickTagBtn = document.getElementById('createQuickTagBtn');
            if (createQuickTagBtn) {
                createQuickTagBtn.addEventListener('click', () => {
                    handleQuickAddTag('createQuickTagInput', createModalSelectedTags, 'createTagCloud');
                });
            }
            const createQuickTagInput = document.getElementById('createQuickTagInput');
            if (createQuickTagInput) {
                createQuickTagInput.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        handleQuickAddTag('createQuickTagInput', createModalSelectedTags, 'createTagCloud');
                    }
                });
            }

            const editQuickTagBtn = document.getElementById('editQuickTagBtn');
            if (editQuickTagBtn) {
                editQuickTagBtn.addEventListener('click', () => {
                    handleQuickAddTag('editQuickTagInput', editModalSelectedTags, 'editTagCloud');
                });
            }
            const editQuickTagInput = document.getElementById('editQuickTagInput');
            if (editQuickTagInput) {
                editQuickTagInput.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        handleQuickAddTag('editQuickTagInput', editModalSelectedTags, 'editTagCloud');
                    }
                });
            }

            const aiLockCheckbox = document.getElementById('aiLockCheckbox');
            if (aiLockCheckbox) {
                aiLockCheckbox.addEventListener('change', () => {
                    const cBox = document.getElementById('criteriaBoxContainer');
                    if (!aiLockCheckbox.disabled && cBox) {
                        cBox.style.display = aiLockCheckbox.checked ? 'block' : 'none';
                    }
                });
            }

            const bonusTaskCheckbox = document.getElementById('bonusTaskCheckbox');
            if (bonusTaskCheckbox) {
                bonusTaskCheckbox.addEventListener('change', () => {
                    createModalIsBonus = Boolean(bonusTaskCheckbox.checked);
                });
            }

            
            const createAiAuditInfoBtn = document.getElementById('createAiAuditInfoBtn');
            const createAiAuditInfoBox = document.getElementById('createAiAuditInfoBox');
            if (createAiAuditInfoBtn && createAiAuditInfoBox) {
                createAiAuditInfoBtn.addEventListener('click', (e) => {
                    e.preventDefault();
                    createAiAuditInfoBox.style.display = createAiAuditInfoBox.style.display === 'none' ? 'block' : 'none';
                });
            }

            const editAiAuditInfoBtn = document.getElementById('editAiAuditInfoBtn');
            const editAiAuditInfoBox = document.getElementById('editAiAuditInfoBox');
            if (editAiAuditInfoBtn && editAiAuditInfoBox) {
                editAiAuditInfoBtn.addEventListener('click', (e) => {
                    e.preventDefault();
                    editAiAuditInfoBox.style.display = editAiAuditInfoBox.style.display === 'none' ? 'block' : 'none';
                });
            }

            const editBonusTaskCheckbox = document.getElementById('editBonusTaskCheckbox');
            if (editBonusTaskCheckbox) {
                editBonusTaskCheckbox.addEventListener('change', () => {
                    editModalIsBonus = Boolean(editBonusTaskCheckbox.checked);
                });
            }

            const subtaskBuilderList = document.getElementById('subtaskBuilderList');
            // Existing draft rows consume Enter locally instead of submitting the parent form.
            subtaskBuilderList?.addEventListener('keydown', e => {
                if (e.key !== 'Enter' || !e.target?.matches?.('.subtask-input-title')) return;
                if (e.isComposing) return;
                e.preventDefault(); e.stopPropagation?.();
                document.getElementById('createQuickSubtaskInput')?.focus();
            });
            for (const [buttonId, inputId] of [['addSubtaskFieldBtn','createQuickSubtaskInput'], ['detailAddQuickSubtaskBtn','detailQuickSubtaskInput']]) {
                document.getElementById(buttonId)?.addEventListener('click', () => {
                    const input = document.getElementById(inputId);
                    input?.focus();
                    if (input?.value.trim() || input?._quickChips?.tokens().length) input.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true, cancelable:true}));
                });
            }

            const closeAddTaskModalBtn = document.getElementById('closeAddTaskModalBtn');
            const addTaskModal = document.getElementById('addTaskModal');
            if (closeAddTaskModalBtn && addTaskModal) {
                closeAddTaskModalBtn.addEventListener('click', () => {
                    addTaskModal.classList.remove('open');
                });
            }
            // Phase 6.3: the top-right ✕ does exactly what Cancel does.
            document.getElementById('addTaskCloseX')?.addEventListener('click', () => closeAddTaskModalBtn?.click());

            // Gamification Selection Handlers
            const mrStudySelect = document.getElementById('taskMrstudyRuleSelect');
            const mrStudyRewardInputs = document.getElementById('mrstudyRewardInputs');
            const mrstudyXpInput = document.getElementById('mrstudyXpInput');
            const mrstudyBanchInput = document.getElementById('mrstudyBanchInput');
            const mrstudyXpRangeLabel = document.getElementById('mrstudyXpRangeLabel');
            const mrstudyBanchRangeLabel = document.getElementById('mrstudyBanchRangeLabel');
            const mrstudyAiNotice = document.getElementById('mrstudyAiNotice');
            
            const mrstudyInfoTriggerBtn = document.getElementById('mrstudyInfoTriggerBtn');
            const mrstudyInfoModal = document.getElementById('mrstudyInfoModal');
            const closeMrstudyInfoModalBtn = document.getElementById('closeMrstudyInfoModalBtn');
            const dismissMrstudyInfoModalBtn = document.getElementById('dismissMrstudyInfoModalBtn');

            if (mrstudyInfoTriggerBtn && mrstudyInfoModal) {
                mrstudyInfoTriggerBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    mrstudyInfoModal.classList.add('open');
                });
                if (closeMrstudyInfoModalBtn) closeMrstudyInfoModalBtn.addEventListener('click', () => mrstudyInfoModal.classList.remove('open'));
                if (dismissMrstudyInfoModalBtn) dismissMrstudyInfoModalBtn.addEventListener('click', () => mrstudyInfoModal.classList.remove('open'));
            }

            if (mrStudySelect && mrStudyRewardInputs && aiLockCheckbox) {
                mrStudySelect.addEventListener('change', () => {
                    const ruleId = mrStudySelect.value;
                    if (!ruleId) {
                        mrStudyRewardInputs.style.display = 'none';
                        mrstudyXpInput.removeAttribute('required');
                        mrstudyBanchInput.removeAttribute('required');
                        aiLockCheckbox.disabled = false;
                        mrstudyAiNotice.style.display = 'none';
                        return;
                    }

                    const rule = activeMrStudyRules.find(r => r.id === ruleId);
                    if (rule) {
                        mrStudyRewardInputs.style.display = 'block';
                        
                        mrstudyXpInput.min = rule.min_xp;
                        mrstudyXpInput.max = rule.max_xp;
                        mrstudyXpInput.value = rule.max_xp;
                        mrstudyXpInput.required = true;
                        if (mrstudyXpRangeLabel) mrstudyXpRangeLabel.textContent = `${rule.min_xp} – ${rule.max_xp}`;
                        
                        mrstudyBanchInput.min = rule.min_banch;
                        mrstudyBanchInput.max = rule.max_banch;
                        mrstudyBanchInput.value = rule.max_banch;
                        mrstudyBanchInput.required = true;
                        if (mrstudyBanchRangeLabel) mrstudyBanchRangeLabel.textContent = `${rule.min_banch} – ${rule.max_banch}`;

                        if (rule.requires_ai) {
                            aiLockCheckbox.checked = true;
                            aiLockCheckbox.disabled = true;
                            mrstudyAiNotice.style.display = 'block';
                            
                            const cBox = document.getElementById('criteriaBoxContainer');
                            if (cBox) cBox.style.display = 'block';

                            const labelEl = aiLockCheckbox.closest('label');
                            if (labelEl) {
                                labelEl.style.transition = 'color 0.3s ease';
                                labelEl.style.color = '#fbbf24';
                                setTimeout(() => labelEl.style.color = '', 800);
                            }
                        } else {
                            aiLockCheckbox.disabled = false;
                            mrstudyAiNotice.style.display = 'none';
                        }
                    }
                });

                mrstudyXpInput.addEventListener('change', () => {
                    if (!mrstudyXpInput.value) return;
                    const min = parseInt(mrstudyXpInput.min, 10);
                    const max = parseInt(mrstudyXpInput.max, 10);
                    let val = parseInt(mrstudyXpInput.value, 10);
                    if (val < min) val = min;
                    if (val > max) val = max;
                    mrstudyXpInput.value = val;
                });
                mrstudyBanchInput.addEventListener('change', () => {
                    if (!mrstudyBanchInput.value) return;
                    const min = parseInt(mrstudyBanchInput.min, 10);
                    const max = parseInt(mrstudyBanchInput.max, 10);
                    let val = parseInt(mrstudyBanchInput.value, 10);
                    if (val < min) val = min;
                    if (val > max) val = max;
                    mrstudyBanchInput.value = val;
                });
            }

            window.addEventListener('taskitator-mrstudy-rules-updated', (e) => {
                if (e.detail) {
                    isMrStudyLinked = e.detail.linked;
                    activeMrStudyRules = e.detail.rules || [];
                    const modal = document.getElementById('addTaskModal');
                    if (modal && modal.classList.contains('open')) {
                        updateMrStudyRuleDropdown();
                    }
                }
            });

            // Exemplar Picker in Creation
            const createExemplarInput = document.getElementById('createExemplarInput');
            const createExemplarChip = document.getElementById('createExemplarChip');
            const createExemplarName = document.getElementById('createExemplarName');
            const createExemplarSize = document.getElementById('createExemplarSize');
            const removeCreateExemplarBtn = document.getElementById('removeCreateExemplarBtn');
            const exemplarGuidanceNote = document.getElementById('exemplarGuidanceNote');

            if (createExemplarInput) {
                createExemplarInput.addEventListener('change', (e) => {
                    const file = e.target.files[0];
                    if (!file) {
                        createExemplarChip.style.display = 'none';
                        exemplarGuidanceNote.style.display = 'none';
                        return;
                    }
                    const maxBytes = 5 * 1024 * 1024;
                    if (file.size > maxBytes) {
                        window.TaskitatorNotify(`File is too large (${(file.size / (1024 * 1024)).toFixed(1)} MB). Maximum allowed is 5 MB.`);
                        createExemplarInput.value = '';
                        createExemplarChip.style.display = 'none';
                        exemplarGuidanceNote.style.display = 'none';
                        return;
                    }
                    createExemplarName.textContent = file.name;
                    createExemplarSize.textContent = (file.size / (1024 * 1024)).toFixed(2) + ' MB';
                    createExemplarChip.style.display = 'flex';
                    exemplarGuidanceNote.style.display = 'block';
                });
            }

            if (removeCreateExemplarBtn) {
                removeCreateExemplarBtn.addEventListener('click', () => {
                    createExemplarInput.value = '';
                    delete createExemplarInput._savedCriteriaFile;
                    createExemplarChip.style.display = 'none';
                    exemplarGuidanceNote.style.display = 'none';
                    criteriaValidationState = { validated: false, score: 0, isTemplate: false, isSavedCriteria: false, savedCriteriaText: '' };
                    const feedback = document.getElementById('criteriaFeedbackBox');
                    if (feedback) {
                        feedback.style.display = 'none';
                        feedback.innerHTML = '';
                    }
                });
            }

            // Exemplar Picker in Edit / Detail Modal
            const editExemplarInput = document.getElementById('editExemplarInput');
            const editExemplarChip = document.getElementById('editExemplarChip');
            const editExemplarName = document.getElementById('editExemplarName');
            const editExemplarSize = document.getElementById('editExemplarSize');
            const removeEditExemplarBtn = document.getElementById('removeEditExemplarBtn');

            if (editExemplarInput) {
                editExemplarInput.addEventListener('change', (e) => {
                    const file = e.target.files[0];
                    if (!file) {
                        pendingEditExemplarFile = null;
                        return;
                    }
                    const maxBytes = 5 * 1024 * 1024;
                    if (file.size > maxBytes) {
                        window.TaskitatorNotify(`File is too large (${(file.size / (1024 * 1024)).toFixed(1)} MB). Maximum allowed is 5 MB.`);
                        editExemplarInput.value = '';
                        pendingEditExemplarFile = null;
                        return;
                    }
                    pendingEditExemplarFile = file;
                    if (editExemplarName) editExemplarName.textContent = file.name;
                    if (editExemplarSize) editExemplarSize.textContent = (file.size / (1024 * 1024)).toFixed(2) + ' MB';
                    if (editExemplarChip) editExemplarChip.style.display = 'flex';

                    editCriteriaValidationState = { validated: false, score: 0, isTemplate: false, isSavedCriteria: false, savedCriteriaText: '' };
                    const fb = document.getElementById('editCriteriaFeedbackBox');
                    if (fb) {
                        fb.style.display = 'none';
                        fb.innerHTML = '';
                    }
                });
            }

            if (removeEditExemplarBtn) {
                removeEditExemplarBtn.addEventListener('click', async () => {
                    if (editExemplarInput) editExemplarInput.value = '';
                    pendingEditExemplarFile = null;
                    if (activeDetailTaskId && window.ExemplarStore) {
                        removeEditReference=true;
                    }
                    if (editExemplarChip) editExemplarChip.style.display = 'none';
                    editCriteriaValidationState = { validated: false, score: 0, isTemplate: false, isSavedCriteria: false, savedCriteriaText: '' };
                    const fb = document.getElementById('editCriteriaFeedbackBox');
                    if (fb) {
                        fb.style.display = 'none';
                        fb.innerHTML = '';
                    }
                });
            }

            // Criteria text modification listeners to drop validation if altered
            const createCriteriaInputEl = document.getElementById('taskCriteriaInput');
            if (createCriteriaInputEl) {
                createCriteriaInputEl.addEventListener('input', () => {
                    if (criteriaValidationState.isSavedCriteria) {
                        if (createCriteriaInputEl.value.trim() !== (criteriaValidationState.savedCriteriaText || '').trim()) {
                            criteriaValidationState.validated = false;
                            criteriaValidationState.score = 0;
                            criteriaValidationState.isSavedCriteria = false;
                            criteriaValidationState.isTemplate = false;
                            const feedback = document.getElementById('criteriaFeedbackBox');
                            if (feedback) {
                                feedback.style.display = 'block';
                                feedback.className = 'criteria-feedback-box fail';
                                feedback.innerHTML = '<strong><svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-warning"></use></svg> Criteria modified:</strong> Saved verification dropped. Please re-validate (score &ge; 7 required to save task).';
                            }
                        }
                    } else if (criteriaValidationState.validated) {
                        criteriaValidationState.validated = false;
                        criteriaValidationState.score = 0;
                        criteriaValidationState.isTemplate = false;
                    }
                });
            }

            const editTaskCriteriaInput = document.getElementById('editTaskCriteria');
            if (editTaskCriteriaInput) {
                editTaskCriteriaInput.addEventListener('input', () => {
                    if (editCriteriaValidationState.isSavedCriteria) {
                        if (editTaskCriteriaInput.value.trim() !== (editCriteriaValidationState.savedCriteriaText || '').trim()) {
                            editCriteriaValidationState.validated = false;
                            editCriteriaValidationState.score = 0;
                            editCriteriaValidationState.isSavedCriteria = false;
                            editCriteriaValidationState.isTemplate = false;
                            const feedback = document.getElementById('editCriteriaFeedbackBox');
                            if (feedback) {
                                feedback.style.display = 'block';
                                feedback.className = 'criteria-feedback-box fail';
                                feedback.innerHTML = '<strong><svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-warning"></use></svg> Criteria modified:</strong> Saved verification dropped. Please re-validate (score &ge; 7 required to save task).';
                            }
                        }
                    } else if (editCriteriaValidationState.validated) {
                        editCriteriaValidationState.validated = false;
                        editCriteriaValidationState.score = 0;
                        editCriteriaValidationState.isTemplate = false;
                    }
                });
            }

            NLPEngine.upgradeInput('taskTitleInput', 'create');
            NLPEngine.upgradeInput('editTaskTitle', 'edit');

            // Task Creation Submission Hook
            const taskCreateForm = document.getElementById('taskCreateForm');
            if (taskCreateForm) {
                taskCreateForm.addEventListener('submit', async (e) => {
                    e.preventDefault();
                    const quick=document.activeElement;
                    if(quick?.id==='createQuickSubtaskInput'&&!e.submitter){if(quick.value.trim())quick.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));return;}
                    let rawTitle = NLPEngine.extractCleanTitle('taskTitleInput');
                    const desc = document.getElementById('taskDescInput')?.value.trim() || '';
                    const dueDate = document.getElementById('taskDueDateInput')?.value || '';
                    const isAi = Boolean(document.getElementById('aiLockCheckbox')?.checked);
                    const isStrictPrereq = Boolean(document.getElementById('strictPrereqCheckbox')?.checked);
                    const rawCriteria = document.getElementById('taskCriteriaInput')?.value.trim() || '';
                    const parentId = document.getElementById('creationParentId')?.value || null;
                    
                    const exemplarInput = document.getElementById('createExemplarInput');
                    const exemplarFile = (isAi && exemplarInput)
                        ? (exemplarInput._savedCriteriaFile || (exemplarInput.files.length > 0 ? exemplarInput.files[0] : null))
                        : null;

                    if (!rawTitle) return;
                    try { window.TaskitatorRecurrenceUI?.validCreate(parentId); }
                    catch (err) { window.TaskitatorNotify(err.message); return; }

                    let isBonus = createModalIsBonus || rawTitle.includes('$$');
                    rawTitle = rawTitle.replace(/\$\$/g, '').trim();

                    const { cleanTitle, varMap } = SmartCriteriaEngine.parseTitle(rawTitle);

                    if (isAi && window.TaskitatorOffline?.active) {
                        window.TaskitatorNotify('AI-locked tasks can\'t be created offline. Reconnect to create one.');
                        return;
                    }
                    let finalCriteria = rawCriteria;
                    if (isAi && rawCriteria) {
                        const gate = SmartCriteriaEngine.validateCriteriaForSubmission(rawCriteria, varMap);
                        if (!gate.valid) return;
                        finalCriteria = gate.resolvedText;

                        if (host.rules.strictCriteria()) {
                            if (!criteriaValidationState.validated || criteriaValidationState.score < 7) {
                                window.TaskitatorNotify('Criteria validation required: Please click "Validate Criteria" and ensure a score of at least 7/10 before creating an AI-locked task.');
                                return;
                            }
                        }
                    }

                    if (isAi) {
                        const confirmed = await window.TaskitatorConfirm(
                            "IRREVOCABLE TASK WARNING\n\n" +
                            "Once created, AI-Checked tasks CANNOT be edited (except description/tags) and CANNOT be deleted.\n\n" +
                            "If phone lock is active, your device stays locked until verified by AI proof.\n\n" +
                            "Proceed with creation?"
                        );
                        if (!confirmed) return;
                    } else if (isStrictPrereq) {
                        const confirmed = await window.TaskitatorConfirm(
                            "IRREVERSIBLE SHIELD\n\n" +
                            "The Shield is permanent.\n" +
                            "Once created, this task cannot be completed until ALL core subtasks are finished, and the Shield cannot be turned off.\n\n" +
                            "Proceed with creation?"
                        );
                        if (!confirmed) return;
                    }

                    let assignedProject = createModalSelectedProject || 'inbox';
                    if (parentId) {
                        const parentTask = host.tasks.getAll().find(t => t.id === parentId);
                        if (parentTask) assignedProject = parentTask.project_id || 'inbox';
                    }

                    // Phase 6.1.1: AI audit excludes Bonus and Dynamic Bonus; Bonus excludes Dynamic Bonus.
                    if (isAi && isBonus) { window.TaskitatorNotify('An AI-audited task can’t be bonus work. Uncheck Bonus or the AI audit.'); return; }
                    {const why = window.TaskitatorDeadlineUI?.check('create', { audited: isAi }); if (why) { window.TaskitatorNotify(why); return; }} // Phase 7.8
                    let dynamicBonus = window.TaskitatorDynamicBonusUI?.value('create') === true && !isBonus && !isAi;
                    if (dynamicBonus) {
                        const required = [...(document.getElementById('subtaskBuilderList')?.querySelectorAll('.subtask-input-title') || [])].filter(i => i.value.trim() && !i.value.includes('$$') && !i.closest('.subtask-builder-item')?._quick?.bonus).length;
                        if (!required && !(await window.TaskitatorDynamicBonusUI.confirmNoRequired())) return;
                    }

                    const submitBtn = document.getElementById('submitTaskCreateBtn');
                    if (submitBtn) {
                        submitBtn.disabled = true, submitBtn.classList.toggle('is-loading', true);
                        submitBtn.textContent = 'Saving...';
                    }

                    const newTaskId = 'task_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4);
                    
                    if (exemplarFile && window.ExemplarStore) {
                        try {
                            await window.ExemplarStore.saveExemplar(newTaskId, exemplarFile);
                        } catch (err) {
                            window.TaskitatorNotify(`Failed to save exemplar image locally: ${err.message}`);
                            if (submitBtn) { submitBtn.disabled = false, submitBtn.classList.toggle('is-loading', false); submitBtn.textContent = 'Save Task'; }
                            return;
                        }
                    }

                    const newTask = {
                        id: newTaskId,
                        parent_id: parentId,
                        title: cleanTitle,
                        raw_title: rawTitle,
                        description: desc,
                        tags: Array.from(createModalSelectedTags),
                        priority_id: createModalSelectedPriority,
                        project_id: assignedProject,
                        status: 'active',
                        due_date: dueDate,
                        ai_locked: isAi,
                        proof_criteria: isAi ? finalCriteria : '',
                        raw_proof_criteria: isAi ? rawCriteria : '',
                        strict_prerequisites: isStrictPrereq,
                        is_bonus: isBonus,
                        created_at: new Date().toISOString(),
                        completed_at: null
                    };
                    {const sc = window.TaskitatorStatusCountUI?.value('create'); if (sc !== undefined) newTask.status_count = sc;}
                    if (dynamicBonus) newTask.dynamic_bonus = true;
                    window.TaskitatorDeadlineUI?.apply('create', newTask); // Phase 7.8

                    if (dpValue('create')) {
                        const dpEnt = await dpEntitlement();
                        if (!dpEnt.allowed) {
                            window.TaskitatorNotify(dpMessage(dpEnt));
                            if (submitBtn) { submitBtn.disabled = false, submitBtn.classList.toggle('is-loading', false); submitBtn.textContent = 'Save Task'; }
                            return;
                        }
                        newTask.dynamic_priority_target = dpValue('create');
                    }

                    const mrStudySelect = document.getElementById('taskMrstudyRuleSelect');
                    if (mrStudySelect && mrStudySelect.value && isMrStudyLinked) {
                        const ruleId = mrStudySelect.value;
                        const assignedXp = parseInt(document.getElementById('mrstudyXpInput')?.value || 0, 10);
                        const assignedBanch = parseInt(document.getElementById('mrstudyBanchInput')?.value || 0, 10);
                        
                        newTask.mrstudy_binding = {
                            rule_id: ruleId,
                            assigned_xp: assignedXp,
                            assigned_banch: assignedBanch
                        };
                    }

                    host.tasks.getAll().push(newTask);
                    window.dispatchEvent(new CustomEvent('taskitator-task-created', { detail: { id: newTaskId } }));

                    if (subtaskBuilderList) {
                        const quickSubtaskInputs = subtaskBuilderList.querySelectorAll('.subtask-input-title');
                        quickSubtaskInputs.forEach(input => {
                            let rawSubText = input.value.trim();
                            if (rawSubText) {
                                const qv = input.closest('.subtask-builder-item')?._quick || {};
                                const isSubBonus = rawSubText.includes('$$') || qv.bonus === true;
                                rawSubText = rawSubText.replace(/\$\$/g, '').trim();

                                const subParsed = SmartCriteriaEngine.parseTitle(rawSubText);
                                host.tasks.getAll().push({
                                    id: 'task_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
                                    parent_id: newTaskId,
                                    title: subParsed.cleanTitle,
                                    raw_title: rawSubText,
                                    description: '',
                                    tags: (qv.tags || []).slice(),
                                    priority_id: qv.priority_id || host.catalogs.lowestPriority(),
                                    project_id: qv.project_id || assignedProject,
                                    status: 'active',
                                    due_date: qv.parent ? (newTask.due_date || '') : '',   // Phase 7.17.1: && = the parent's date
                                    ai_locked: false,
                                    proof_criteria: '',
                                    raw_proof_criteria: '',
                                    strict_prerequisites: false,
                                    is_bonus: isSubBonus,
                                    created_at: new Date().toISOString(),
                                    completed_at: null
                                });
                            }
                        });
                    }

                    if (exemplarFile) {
                        newTask.reference_inline_data = await TaskitatorEngine.AuditEngine.fileToBase64(exemplarFile);
                    }
                    try { await window.TaskitatorRecurrenceUI?.attachCreated(newTaskId, host.tasks.getAll()); }
                    catch (err) {
                        const list = host.tasks.getAll();
                        const ids = new Set(TaskitatorRecurrence.subtree(list, newTaskId).map(t => t.id));
                        for (let i=list.length-1;i>=0;i--) if(ids.has(list[i].id)) list.splice(i,1);
                        if(window.ExemplarStore) await ExemplarStore.deleteExemplar(newTaskId).catch(()=>{});
                        window.TaskitatorNotify(err.message); if(submitBtn){submitBtn.disabled=false, submitBtn.classList.toggle('is-loading', false);submitBtn.textContent='Save Task';} return;
                    }
                    host.tasks.save();
                    // Phase 7.13: the created event fires before this save, so other views (Calendar) must hear again once the task is stored.
                    window.dispatchEvent(new CustomEvent('taskitator-tasks-updated', { detail: { id: newTaskId } }));
                    if (submitBtn) {
                        submitBtn.disabled = false, submitBtn.classList.toggle('is-loading', false);
                        submitBtn.textContent = 'Save Task';
                    }
                    
                    const addTaskModal = document.getElementById('addTaskModal');
                    if (addTaskModal) addTaskModal.classList.remove('open');
                    if (activeCreateDraftId) { window.TaskitatorDrafts?.removeCreate(activeCreateDraftId); activeCreateDraftId = null; refreshDraftBadges(); }
                    
                    // The Projects workspace and the Today list are separate renderers: a task created from Today
                    // must show there at once, not only after the next sync event re-renders it.
                    if (typeof window.refreshCurrentProjectView === 'function') window.refreshCurrentProjectView();
                    host.view.refresh();
                });
            }

            const taskDetailModal = document.getElementById('taskDetailModal');
            const closeDetailModalBtn = document.getElementById('closeDetailModalBtn');
            document.getElementById('taskDetailForm')?.addEventListener('submit',e=>e.preventDefault());
            document.getElementById('taskEditForm')?.addEventListener('submit',e=>e.preventDefault());
            if (closeDetailModalBtn && taskDetailModal) {
                closeDetailModalBtn.addEventListener('click', () => {
                    if(!discardDraft())return;
                    taskDetailModal.classList.remove('open');
                    activeDetailTaskId = null;
                    pendingEditExemplarFile = null;
                });
            }

            const editAiLockCheckbox = document.getElementById('editAiLockCheckbox');
            if (editAiLockCheckbox) {
                editAiLockCheckbox.addEventListener('change', () => {
                    const cBox = document.getElementById('editCriteriaBoxContainer');
                    if (!editAiLockCheckbox.disabled && cBox) {
                        cBox.style.display = editAiLockCheckbox.checked ? 'block' : 'none';
                        if (editAiLockCheckbox.checked) {
                            const task = host.tasks.getAll().find(t => t.id === activeDetailTaskId);
                            if (!task || !task.ai_locked) {
                                editCriteriaValidationState = { validated: false, score: 0, isTemplate: false, isSavedCriteria: false, savedCriteriaText: '' };
                            }
                        }
                    }
                });
            }

            // Save Task Details Hook
            const saveTaskDetailsBtn = document.getElementById('saveTaskDetailsBtn');
            if (saveTaskDetailsBtn) {
                saveTaskDetailsBtn.addEventListener('click', async () => {
                    if (!activeDetailTaskId) return;

                    host.tasks.reload();
                    const task = host.tasks.getAll().find(t => t.id === activeDetailTaskId);
                    if (!task) {
                        window.TaskitatorNotify('This task was removed in a background synchronization.');
                        if (taskDetailModal) taskDetailModal.classList.remove('open');
                        activeDetailTaskId = null;
                        host.view.refresh();
                        return;
                    }

                    const isBypassActive = host.rules.bypassActive();
                    // All-or-nothing: an AI-audited title can't change without Emergency Bypass, so refuse the whole save
                    // with a message instead of silently dropping the title and saving the rest.
                    if (task.ai_locked && !isBypassActive) {
                        const typed = String(NLPEngine.extractCleanTitle('editTaskTitle') || '').replace(/\$\$/g, '').replace(/\s+/g, ' ').trim();
                        const stored = String(task.raw_title !== undefined ? task.raw_title : (task.title || '')).replace(/\$\$/g, '').replace(/\s+/g, ' ').trim();
                        if (typed && typed !== stored) { window.TaskitatorNotify('The title of an AI-audited task can’t be changed without Emergency Bypass. Nothing was saved.'); return; }
                    }
                    const dpHad = task.dynamic_priority_target || null;
                    if (!(await dpCommit('edit', task, false, dpHad))) return;
                    const willBeAiLocked = Boolean(document.getElementById('editAiLockCheckbox')?.checked);
                    let willBeStrict = Boolean(document.getElementById('editStrictPrereqCheckbox')?.checked);
                    const editedCriteriaRaw = document.getElementById('editTaskCriteria')?.value.trim() || '';
                    let rawEditedTitle = NLPEngine.extractCleanTitle('editTaskTitle') || task.raw_title || task.title;

                    let willBeBonus = editModalIsBonus;
                    if (rawEditedTitle.includes('$$')) {
                        willBeBonus = true;
                        rawEditedTitle = rawEditedTitle.replace(/\$\$/g, '').trim();
                    }

                    if (!task.is_bonus && willBeBonus && !isBypassActive && (task.strict_prerequisites || host.tasks.shieldedAncestor(task.id))) { window.TaskitatorNotify('Required work protected by a shield cannot become bonus work.'); return; }
                    // Phase 6.1.1: Dynamic Bonus and the AI audit / Bonus exclusivity.
                    const DB = window.TaskitatorDynamicBonusUI, auditedAfter = willBeAiLocked || Boolean(task.require_ai_proof);
                    if (willBeBonus && auditedAfter && !(task.is_bonus && DB?.audited(task))) { window.TaskitatorNotify('An AI-audited task can’t be bonus work. Nothing was saved.'); return; }
                    const dbWant = DB?.value('edit');
                    let dynamicBonusAfter = Boolean(task.dynamic_bonus);
                    if (dbWant === false) dynamicBonusAfter = false;
                    if (dbWant === true) {
                        if (willBeBonus || auditedAfter) { window.TaskitatorNotify('Dynamic Bonus can’t be combined with Bonus or AI audit. Nothing was saved.'); return; }
                        if (!task.dynamic_bonus && !isBypassActive && (task.strict_prerequisites || host.tasks.shieldedAncestor(task.id))) { window.TaskitatorNotify('Dynamic Bonus can’t be turned on once a shield protects this task. Nothing was saved.'); return; }
                        if (!window.TaskitatorStatusCount?.hasRequired(host.tasks.getAll(), task.id) && !(await DB.confirmNoRequired())) return;
                        dynamicBonusAfter = true;
                    }
                    if (willBeBonus || auditedAfter) dynamicBonusAfter = false;
                    {const why = window.TaskitatorDeadlineUI?.check('edit', { audited: auditedAfter }); if (why) { window.TaskitatorNotify(why + ' ' + (window.TaskitatorI18n?.translateText?.('Nothing was saved.') || 'Nothing was saved.')); return; }}
                    const { cleanTitle, varMap } = SmartCriteriaEngine.parseTitle(rawEditedTitle);

                    const editTaskParentSelect = document.getElementById('editTaskParentSelect');
                    const targetParentId = editTaskParentSelect ? (editTaskParentSelect.value.trim() || null) : task.parent_id;

                    if (targetParentId !== task.parent_id) {
                        const movingIds = new Set(TaskitatorRecurrence.subtree(host.tasks.getAll(),task.id).map(t=>t.id));
                        const containsSeries = host.tasks.getAll().some(t=>movingIds.has(t.id) && t.recurrence_series_id);
                        let parent = host.tasks.getAll().find(t=>t.id===targetParentId); const seen=new Set();
                        while(parent && !seen.has(parent.id)) {
                            seen.add(parent.id);
                            if(containsSeries && parent.recurrence_series_id && parent.recurrence_series_id !== task.recurrence_series_id){window.TaskitatorNotify('Recurring branches cannot be nested.');return;}
                            parent=host.tasks.getAll().find(t=>t.id===parent.parent_id);
                        }
                    }
                    if (task.recurrence_series_id && targetParentId !== task.parent_id) {
                        const data = TaskitatorRecurrenceUI.state();
                        let parent = host.tasks.getAll().find(t=>t.id===targetParentId);
                        const seen = new Set();
                        while(parent && !seen.has(parent.id)) {
                            seen.add(parent.id);
                            if(parent.recurrence_series_id && parent.recurrence_series_id !== task.recurrence_series_id) { window.TaskitatorNotify('Recurring branches cannot be nested.'); return; }
                            parent=host.tasks.getAll().find(t=>t.id===parent.parent_id);
                        }
                        const series=TaskitatorRecurrence.seriesFor(data,task);
                        if(series?.current_root_id !== task.id) { window.TaskitatorNotify('A child must stay inside its recurring branch.'); return; }
                    }
                    if (task.recurrence_series_id && task.ai_locked && editedCriteriaRaw !== (task.raw_proof_criteria || task.proof_criteria || '')) {
                        window.TaskitatorNotify('Change recurring proof criteria through Recurrence & future criteria. The current occurrence keeps its original requirements.'); return;
                    }
                    if (targetParentId !== task.parent_id) {
                        const auditWhy = auditMoveReason(task, targetParentId);
                        if (auditWhy) { window.TaskitatorNotify(auditWhy); return; }
                        const shieldedAncestor = host.tasks.shieldedAncestor(task.id);
                        if (shieldedAncestor && !isBypassActive) {
                            window.TaskitatorNotify("Shielded task can't be moved out of their parents.");
                            return;
                        }

                        const descendants = host.tasks.descendants(task.id);
                        if (targetParentId === task.id || descendants.some(d => d.id === targetParentId)) {
                            window.TaskitatorNotify("Circular Reference Error: You cannot move a task into one of its own subtasks.");
                            return;
                        }

                        task.parent_id = targetParentId;

                        if (targetParentId) {
                            const targetParent = host.tasks.getAll().find(t => t.id === targetParentId);
                            if (targetParent) {
                                task.project_id = targetParent.project_id || 'inbox';
                                host.tasks.moveProject(task.id, task.project_id);
                            }
                        }
                    }

                    if (task.strict_prerequisites && !isBypassActive) {
                        willBeStrict = true;
                    }

                    if (window.TaskitatorOffline?.active && (willBeAiLocked || (task.ai_locked && editedCriteriaRaw !== (task.raw_proof_criteria || task.proof_criteria || '')))) {
                        window.TaskitatorNotify('AI-locked tasks can\'t be changed offline. Reconnect to make this change.');
                        return;
                    }
                    let finalEditedCriteria = editedCriteriaRaw;
                    if (willBeAiLocked && (!task.ai_locked || isBypassActive)) {
                        if (editedCriteriaRaw) {
                            const gate = SmartCriteriaEngine.validateCriteriaForSubmission(editedCriteriaRaw, varMap);
                            if (!gate.valid) return;
                            finalEditedCriteria = gate.resolvedText;
                        }

                        if (host.rules.strictCriteria()) {
                            if (!editCriteriaValidationState.validated || editCriteriaValidationState.score < 7) {
                                window.TaskitatorNotify('Criteria validation required: Please click "Validate Criteria" and ensure a score of at least 7/10 before saving an AI-locked task.');
                                return;
                            }
                        }
                    }

                    if (!task.ai_locked && willBeAiLocked) {
                        const confirmed = await window.TaskitatorConfirm(
                            "IRREVOCABLE TASK WARNING\n\n" +
                            "Enabling AI Proof on this task is permanent.\n" +
                            "Once saved, this task cannot be un-checked, criteria cannot be changed, and it CANNOT be deleted without an Emergency Bypass.\n\n" +
                            "Do you want to permanently lock this task?"
                        );
                        if (!confirmed) return;
                    } else if (!task.strict_prerequisites && willBeStrict && !willBeAiLocked) {
                        const confirmed = await window.TaskitatorConfirm(
                            "IRREVERSIBLE SHIELD\n\n" +
                            "Enabling the Shield is permanent.\n" +
                            "Once saved, this task cannot be completed until ALL core subtasks are finished, and the Shield cannot be turned off.\n\n" +
                            "Proceed?"
                        );
                        if (!confirmed) return;
                    }

                    if (task.recurrence_series_id && task.ai_locked && pendingEditExemplarFile) {
                        window.TaskitatorNotify('Replace recurring reference files through Recurrence & future criteria so the current requirements stay unchanged.'); return;
                    }
                    if (pendingEditExemplarFile && willBeAiLocked && window.ExemplarStore) {
                        try {
                            task.reference_inline_data=await TaskitatorEngine.AuditEngine.fileToBase64(pendingEditExemplarFile);
                            await window.ExemplarStore.saveExemplar(task.id, pendingEditExemplarFile);
                            pendingEditExemplarFile = null;
                        } catch (err) {
                            window.TaskitatorNotify(`Failed to save reference exemplar: ${err.message}`);
                            return;
                        }
                    }

                    task.description = document.getElementById('editTaskDesc')?.value.trim() || '';
                    task.tags = Array.from(editModalSelectedTags);
                    task.priority_id = editModalSelectedPriority;
                    task.is_bonus = willBeBonus;
                    if (dynamicBonusAfter) task.dynamic_bonus = true; else delete task.dynamic_bonus;

                    if (!task.parent_id) {
                        const oldProjectId = task.project_id;
                        task.project_id = editModalSelectedProject || 'inbox';
                        if (oldProjectId !== task.project_id) {
                            host.tasks.moveProject(task.id, task.project_id);
                        }
                    }

                    if (task.ai_locked && !isBypassActive && editAssignToday && !String(task.due_date || '').trim()) task.due_date = host.clock.today();
                    if (!task.ai_locked || isBypassActive) {
                        task.title = cleanTitle;
                        task.raw_title = rawEditedTitle;
                        task.due_date = document.getElementById('editTaskDueDate')?.value || '';
                        task.ai_locked = willBeAiLocked;
                        task.proof_criteria = willBeAiLocked ? finalEditedCriteria : '';
                        task.raw_proof_criteria = willBeAiLocked ? editedCriteriaRaw : '';
                    }
                    window.TaskitatorDeadlineUI?.apply('edit', task); // Phase 7.8: deadline + planned day inside it
                    
                    // Phase 6.1.2: Early task from the task panel. An invalid date is skipped with a message; the rest still saves.
                    {const E = window.TaskitatorEarly, input = document.getElementById('editEarlyTaskDate'), row = document.getElementById('editEarlyTaskRow');
                    if (E && input && row && !row.hidden && input.value !== input.dataset.initial) {
                        if (!input.value) { delete task.early_date; delete task.early_rollup; }
                        else { const why = E.reason(E.index(host.tasks.getAll()), task, input.value, host.clock.today()); if (why) window.TaskitatorNotify(why + ' The early date was not changed.'); else { task.early_date = input.value; delete task.early_rollup; } }
                    }}
                    task.strict_prerequisites = willBeStrict;
                    {const sc = window.TaskitatorStatusCountUI?.value('edit'); if (sc !== undefined) task.status_count = sc;}
                    await window.TaskitatorRecurrenceUI?.applyEdit(task);
                    if(removeEditReference){if(task.ai_locked&&!isBypassActive){window.TaskitatorNotify('Emergency Bypass is required to remove this reference.');return;}await window.ExemplarStore?.deleteExemplar(task.id);delete task.reference_inline_data;delete task.reference_id;}

                    if (orderChanged() && !(await window.TaskitatorConfirm({ title: 'Save subtask order?', message: 'The subtasks of this task will be saved in the order you set. Subtasks you add later go to the end.', confirmLabel: 'Save order' }))) return;
                    if(!commitDraft())return;
                    window.TaskitatorDrafts?.removeEdit(task.id); refreshDraftBadges();
                    if (taskDetailModal) taskDetailModal.classList.remove('open');
                    
                    const customRender = taskDetailModal?._customRenderFn;
                    activeDetailTaskId = null;
                    pendingEditExemplarFile = null;

                    if (typeof customRender === 'function') customRender();
                    else host.view.refresh();
                });
            }

            const deleteFromDetailBtn = document.getElementById('deleteFromDetailBtn');
            if (deleteFromDetailBtn) {
                deleteFromDetailBtn.addEventListener('click', () => {
                    if (!activeDetailTaskId) return;
                    const customRender = taskDetailModal?._customRenderFn;
                    const branch=TaskitatorRecurrence.subtree(host.tasks.getAll(),activeDetailTaskId);
                    if(branch.some(t=>t.ai_locked||t.strict_prerequisites)&&!host.rules.bypassActive()){window.TaskitatorNotify('Emergency Bypass is required to delete protected work.');return;}
                    for(const t of branch)t.status='trash';
                    deleteFromDetailBtn.textContent='Marked for deletion — press Save';
                });
            }

            const openChildAddModalBtn = document.getElementById('openChildAddModalBtn');
            if (openChildAddModalBtn) {
                openChildAddModalBtn.addEventListener('click', () => {
                    if (!activeDetailTaskId) return;
                    if(!discardDraft())return;
                    const parentTask = host.tasks.getAll().find(t => t.id === activeDetailTaskId);
                    if (taskDetailModal) taskDetailModal.classList.remove('open');
                    activeDetailTaskId = null;
                    pendingEditExemplarFile = null;
                    openTaskCreationModal(parentTask.id, `Add Subtask to "${parentTask.title}"`);
                });
            }

            const auditModal = document.getElementById('auditModal');
            const closeAuditModalBtn = document.getElementById('closeAuditModalBtn');
            if (closeAuditModalBtn && auditModal) {
                closeAuditModalBtn.addEventListener('click', () => {
                    auditModal.classList.remove('open');
                    pendingAuditTaskId = null;
                });
            }

            // Dual-Evidence Audit Submission
            const submitProofBtn = document.getElementById('submitProofBtn');
            if (submitProofBtn) {
                submitProofBtn.addEventListener('click', async () => {
                    if (!pendingAuditTaskId) return;
                    const task = host.tasks.getAll().find(t => t.id === pendingAuditTaskId);
                    if (!task) return;
                    if (window.TaskitatorOffline?.active) {
                        window.TaskitatorNotify('Proof can\'t be submitted offline. The task stays locked until you reconnect or use Emergency Bypass.');
                        return;
                    }

                    const auditSession = localStorage.getItem('taskitator_session_id');
                    const auditedId = task.id;
                    const fileList = Array.from(document.getElementById('auditImageInput')?.files || []);
                    const file = fileList[0];
                    if (!file) {
                        window.TaskitatorNotify('Please attach an evidence photo or PDF document.');
                        return;
                    }

                    if (window.TaskitatorEngine?.AuditEngine?.validateProofFiles) {
                        const check = TaskitatorEngine.AuditEngine.validateProofFiles(fileList);
                        if (!check.valid) {
                            window.TaskitatorNotify(check.error);
                            return;
                        }
                    }

                    submitProofBtn.disabled = true, submitProofBtn.classList.toggle('is-loading', true);
                    submitProofBtn.textContent = 'Verifying Evidence...';
                    const auditFeedback = document.getElementById('auditFeedbackContainer');
                    if (auditFeedback) auditFeedback.style.display = 'none';

                    const cachedApproval=pendingProofApprovals.get(auditedId);
                    let result = cachedApproval?.session===auditSession ? cachedApproval.result : { success: false, error: 'Audit engine missing' };
                    if (!result.job_id && window.TaskitatorEngine?.AuditEngine?.verifyProof) {
                        let refExemplarPart = task.reference_inline_data || TaskitatorRecurrenceUI.state().reference_files?.[task.reference_id] || null;
                        if (window.ExemplarStore) {
                            const exemplarRecord = await ExemplarStore.getExemplar(task.id);
                            if (exemplarRecord && exemplarRecord.inline_data) {
                                refExemplarPart = { inline_data: exemplarRecord.inline_data };
                            }
                        }

                        if (task.reference_id && !refExemplarPart) throw new Error('This task’s reference exemplar is missing on this device. Restore the reference file before submitting proof.');

                        result = await TaskitatorEngine.AuditEngine.verifyProof({
                            taskId: task.id,
                            file: file,
                            files: fileList,
                            taskTitle: task.title,
                            criteria: task.proof_criteria,
                            userContext: document.getElementById('auditContextInput')?.value.trim() || '',
                            exemplarPart: refExemplarPart
                        });
                    }

                    if (task.recurrence_series_id && (auditSession !== localStorage.getItem('taskitator_session_id') || pendingAuditTaskId !== auditedId || !host.tasks.getAll().some(t=>t.id===auditedId && t.status==='active'))) {
                        submitProofBtn.disabled=false, submitProofBtn.classList.toggle('is-loading', false);submitProofBtn.textContent='Submit Proof';return;
                    }
                    if (result.approved && TaskitatorRecurrence.subtree(host.tasks.getAll(),task.id).some(t=>t.id!==task.id && t.status==='active' && t.ai_locked)) {
                        result={success:false,error:'Submit proof for unfinished AI-audited children before completing this parent.'};
                    }
                    if(result.success && result.approved) {
                        pendingProofApprovals.set(auditedId,{session:auditSession,result});
                        try {
                            await window.TaskitatorPro.batchConfirm({jobId:result.job_id,taskIds:[auditedId],batch:false});
                            pendingProofApprovals.delete(auditedId);
                            host.tasks.reload();host.effects.auditSuccess();
                            if(draft&&activeDetailTaskId){liveHost.tasks.reload();rebaseDraft();updateDetailCompletionUI();}
                            if(auditModal)auditModal.classList.remove('open');
                            pendingAuditTaskId=null;host.view.refresh();
                        } catch(error){
                            if(['TASK_CHANGED','APPROVAL_EXPIRED','APPROVAL_INVALID'].includes(error.code))pendingProofApprovals.delete(auditedId);
                            submitProofBtn.disabled=false, submitProofBtn.classList.toggle('is-loading', false);submitProofBtn.textContent='Retry Confirmation';
                            if(auditFeedback){auditFeedback.style.display='block';auditFeedback.textContent=error.message;}
                        }
                    } else {
                        submitProofBtn.disabled=false, submitProofBtn.classList.toggle('is-loading', false);submitProofBtn.textContent='Retry Submission';
                        if (auditFeedback) {
                            auditFeedback.className = 'audit-critique-box';
                            auditFeedback.style.display = 'block';
                            const rawVerdict = (result.verdict || 'REJECTED').toLowerCase();
                            const verdictUpper = TaskitatorSafety.escapeHtml(rawVerdict === 'incomplete' ? 'INSUFFICIENT PROOF' : rawVerdict.toUpperCase());
                            const critiqueText = TaskitatorSafety.escapeHtml(result.error || result.critique || result.reason || 'Proof was not approved.');
                            let noticeHtml = '';
                            if (rawVerdict === 'incomplete') {
                                if (result.is_pro || result.discount_applied) {
                                    const costMsg = (result.credits_charged === 0) ? '0 tokens (FREE audit)' : (result.credits_charged != null ? result.credits_charged + ' tokens' : '50% discount applied');
                                    noticeHtml = `<div style="margin-top: 8px; font-size: 0.8rem; color: #34d399; font-weight: 600;">ℹ️ Insufficient proof: A 50% token discount was applied (${costMsg}).</div>`;
                                } else {
                                    noticeHtml = `<div style="margin-top: 8px; font-size: 0.8rem; color: #cbd5e1;">ℹ️ Insufficient proof: Free tier accounts do not receive the 50% discount on insufficient audits.</div>`;
                                }
                            } else if (!result.error) {
                                noticeHtml = `<div style="margin-top: 8px; font-size: 0.8rem; color: #fca5a5;"><svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-warning"></use></svg> Token notice: Usage was calculated and consumed for this audit. No refund issued.</div>`;
                            }
                            auditFeedback.innerHTML = `<strong>Verdict: ${verdictUpper}</strong><br>${critiqueText}${noticeHtml}`;
                        }
                    }
                });
            }

            // Validate Criteria (Pre-flight) Engine with >= 8/10 Saved Criteria Gate
            async function runCriteriaValidation(criteriaText, taskTitle, exemplarFile, feedbackEl, btnEl, isEditMode) {
                if (!criteriaText) {
                    if (feedbackEl) {
                        feedbackEl.style.display = 'block';
                        feedbackEl.className = 'criteria-feedback-box fail';
                        feedbackEl.textContent = 'Please enter proof criteria before validating.';
                    }
                    return;
                }

                const { cleanTitle, varMap } = SmartCriteriaEngine.parseTitle(taskTitle);
                const { resolvedText, hasUnresolved, unresolvedKeys } = SmartCriteriaEngine.resolveCriteria(criteriaText, varMap);

                if (hasUnresolved) {
                    const missing = unresolvedKeys.length > 0 ? unresolvedKeys.join(', ') : 'unknown';
                    window.TaskitatorNotify(`Criteria Error: Cannot validate criteria with unresolved template variables: {${TaskitatorSafety.escapeHtml(missing)}}.\nPlease define all variables in the task title (e.g. {${TaskitatorSafety.escapeHtml(missing)}==value}).`);
                    if (feedbackEl) {
                        feedbackEl.style.display = 'block';
                        feedbackEl.className = 'criteria-feedback-box fail';
                        feedbackEl.innerHTML = `<strong>Validation Blocked:</strong> Unresolved template variable(s): <code>{${TaskitatorSafety.escapeHtml(missing)}}</code>`;
                    }
                    return;
                }

                btnEl.disabled = true, btnEl.classList.toggle('is-loading', true);
                btnEl.textContent = 'Validating...';
                if (feedbackEl) {
                    feedbackEl.style.display = 'block';
                    feedbackEl.className = 'criteria-feedback-box loading';
                    feedbackEl.textContent = 'Checking criteria…';
                }

                let res = { success: false, error: 'Audit engine missing' };
                if (window.TaskitatorEngine?.AuditEngine?.validateCriteria) {
                    res = await TaskitatorEngine.AuditEngine.validateCriteria(resolvedText, cleanTitle, exemplarFile);
                }

                btnEl.disabled = false, btnEl.classList.toggle('is-loading', false);
                btnEl.textContent = 'Validate Criteria';

                const stateTarget = isEditMode ? editCriteriaValidationState : criteriaValidationState;

                if (!res.success) {
                    if (feedbackEl) {
                        feedbackEl.className = 'criteria-feedback-box fail';
                        feedbackEl.innerHTML = `<strong>Audit Halted:</strong> ${TaskitatorSafety.escapeHtml(res.error || 'Failed to communicate with AI model.')}`;
                    }
                    stateTarget.validated = false;
                    stateTarget.score = 0;
                    stateTarget.isTemplate = false;
                    stateTarget.isSavedCriteria = false;
                    return;
                }

                stateTarget.validated = true;
                stateTarget.score = res.score;
                stateTarget.isTemplate = false;
                stateTarget.isSavedCriteria = false;

                if (feedbackEl) {
                    if (res.passed) {
                        feedbackEl.className = 'criteria-feedback-box pass';
                        let html = `<strong>✓ Verified (${TaskitatorSafety.escapeHtml(res.score)}/10)</strong>: ${TaskitatorSafety.escapeHtml(res.critique)}`;

                        // Strict Score >= 8 gate for saving criteria
                        if (res.score >= 8) {
                            html += `
                                <div style="margin-top: 10px; padding-top: 8px; border-top: 1px dashed rgba(255,255,255,0.2); display: flex; align-items: center; justify-content: space-between;">
                                    <span style="font-size: 0.75rem; color: #86efac; font-weight: 600;">Eligible to save (&ge; 8/10)</span>
                                    <button type="button" class="icon-btn save-as-criteria-btn btn-primary" style="background: var(--primary); color: #fff; font-size: 0.75rem; padding: 4px 10px; font-weight: 700; border: none;"><svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-save"></use></svg> Save Criteria</button>
                                </div>
                                <div class="save-criteria-inline-prompt" style="display: none; margin-top: 8px;">
                                    <input type="text" class="save-criteria-title-input" placeholder="Enter title for saved criteria..." value="${TaskitatorSafety.escapeHtml(cleanTitle || 'Verified Criteria')}" style="width: 100%; padding: 5px 8px; border-radius: 6px; border: 1px solid var(--border-color); background: var(--card-bg); color: var(--text-color); font-size: 0.8rem; box-sizing: border-box; margin-bottom: 6px;">
                                    <div style="display: flex; justify-content: flex-end; gap: 6px;">
                                        <button type="button" class="icon-btn cancel-save-criteria-btn" style="font-size: 0.72rem; padding: 2px 6px;">Cancel</button>
                                        <button type="button" class="icon-btn confirm-save-criteria-btn btn-primary" style="font-size: 0.72rem; padding: 2px 8px; background: var(--primary); color: #fff; border: none; font-weight: 600;">Confirm Save</button>
                                    </div>
                                    <div class="save-criteria-inline-error" style="color: #fca5a5; font-size: 0.75rem; margin-top: 4px; display: none;"></div>
                                </div>
                            `;
                        } else {
                            html += `
                                <div style="margin-top: 6px; font-size: 0.72rem; color: var(--text-muted);">
                                    ℹ️ Score must be 8/10 or higher to save to your personal Saved Criteria.
                                </div>
                            `;
                        }
                        feedbackEl.innerHTML = html;

                        const saveBtn = feedbackEl.querySelector('.save-as-criteria-btn');
                        const promptDiv = feedbackEl.querySelector('.save-criteria-inline-prompt');
                        const confirmBtn = feedbackEl.querySelector('.confirm-save-criteria-btn');
                        const cancelBtn = feedbackEl.querySelector('.cancel-save-criteria-btn');
                        const titleInput = feedbackEl.querySelector('.save-criteria-title-input');
                        const errDiv = feedbackEl.querySelector('.save-criteria-inline-error');

                        if (saveBtn && promptDiv) {
                            saveBtn.addEventListener('click', () => {
                                saveBtn.style.display = 'none';
                                promptDiv.style.display = 'block';
                                if (titleInput) titleInput.focus();
                            });
                        }

                        if (cancelBtn && promptDiv && saveBtn) {
                            cancelBtn.addEventListener('click', () => {
                                promptDiv.style.display = 'none';
                                saveBtn.style.display = 'inline-block';
                            });
                        }

                        if (confirmBtn && titleInput) {
                            confirmBtn.addEventListener('click', async () => {
                                const userTitle = titleInput.value.trim();
                                if (!userTitle) {
                                    if (errDiv) {
                                        errDiv.style.display = 'block';
                                        errDiv.textContent = 'Please enter a title.';
                                    }
                                    return;
                                }

                                await refreshSavedPro();
                                const currentSaved = getSavedCriteria();
                                const limitError = SC.addError(currentSaved, savedIsPro, exemplarFile ? exemplarFile.size : 0);
                                if (limitError) {
                                    if (errDiv) { errDiv.style.display = 'block'; errDiv.textContent = limitError; }
                                    return;
                                }

                                confirmBtn.disabled = true, confirmBtn.classList.toggle('is-loading', true);
                                confirmBtn.textContent = 'Saving...';

                                let exemplarPayload = null;
                                if (exemplarFile) {
                                    exemplarPayload = await fileToBase64Payload(exemplarFile);
                                }

                                const newSavedItem = {
                                    id: 'sc_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
                                    title: SC.clean(userTitle),
                                    criteria: criteriaText,
                                    score: res.score,
                                    has_exemplar: Boolean(exemplarPayload),
                                    exemplar: exemplarPayload,
                                    created_at: new Date().toISOString()
                                };

                                currentSaved.push(newSavedItem);
                                saveSavedCriteriaList(currentSaved);

                                promptDiv.innerHTML = `<span style="font-size: 0.78rem; color: #86efac; font-weight: 700;">✓ Saved to "Saved Criteria" tab!</span>`;
                            });
                        }
                    } else {
                        feedbackEl.className = 'criteria-feedback-box fail';
                        let feedbackHtml = `<strong><svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-warning"></use></svg> Low Quality Rating (${TaskitatorSafety.escapeHtml(res.score)}/10)</strong>: ${TaskitatorSafety.escapeHtml(res.critique)}`;
                        if (res.suggested_rewrite) {
                            feedbackHtml += `
                                <div style="margin-top: 8px; padding-top: 8px; border-top: 1px dashed rgba(255,255,255,0.2);">
                                    <strong>Suggested Artifact:</strong> "${TaskitatorSafety.escapeHtml(res.suggested_rewrite)}"
                                    <div style="margin-top: 6px;">
                                        <button type="button" class="icon-btn apply-suggestion-btn" style="padding: 3px 8px; font-size: 0.75rem; background: var(--card-subtle);">Use Suggestion</button>
                                    </div>
                                </div>
                            `;
                        }
                        feedbackEl.innerHTML = feedbackHtml;

                        const applyBtn = feedbackEl.querySelector('.apply-suggestion-btn');
                        if (applyBtn) {
                            applyBtn.addEventListener('click', () => {
                                const inputEl = isEditMode 
                                    ? document.getElementById('editTaskCriteria') 
                                    : document.getElementById('taskCriteriaInput');
                                if (inputEl) inputEl.value = res.suggested_rewrite;
                                stateTarget.validated = true;
                                stateTarget.score = 9;
                                stateTarget.isTemplate = true;
                                stateTarget.isSavedCriteria = false;
                                feedbackEl.className = 'criteria-feedback-box pass';
                                feedbackEl.innerHTML = `<strong>✓ Verified (9/10)</strong>: Suggestion applied.`;
                            });
                        }
                    }
                }
            }

            // Creation Validation Button
            const validateCriteriaBtn = document.getElementById('validateCriteriaBtn');
            if (validateCriteriaBtn) {
                validateCriteriaBtn.addEventListener('click', async () => {
                    const criteriaText = document.getElementById('taskCriteriaInput')?.value.trim() || '';
                    const rawTitle = NLPEngine.extractCleanTitle('taskTitleInput') || '';
                    const feedback = document.getElementById('criteriaFeedbackBox');
                    const exemplarInput = document.getElementById('createExemplarInput');
                    const exemplarFile = (exemplarInput && (exemplarInput._savedCriteriaFile || (exemplarInput.files.length > 0 ? exemplarInput.files[0] : null)));

                    await runCriteriaValidation(criteriaText, rawTitle, exemplarFile, feedback, validateCriteriaBtn, false);
                });
            }

            // Edit Modal Validation Button
            const editValidateCriteriaBtn = document.getElementById('editValidateCriteriaBtn');
            if (editValidateCriteriaBtn) {
                editValidateCriteriaBtn.addEventListener('click', async () => {
                    const criteriaText = document.getElementById('editTaskCriteria')?.value.trim() || '';
                    const rawTitle = NLPEngine.extractCleanTitle('editTaskTitle') || '';
                    const feedback = document.getElementById('editCriteriaFeedbackBox');
                    
                    let exemplarFile = pendingEditExemplarFile;
                    if (!exemplarFile && activeDetailTaskId && window.ExemplarStore) {
                        const record = await window.ExemplarStore.getExemplar(activeDetailTaskId);
                        if (record && record.blob) exemplarFile = record.blob;
                    }

                    await runCriteriaValidation(criteriaText, rawTitle, exemplarFile, feedback, editValidateCriteriaBtn, true);
                });
            }

            // Test your criteria: a dry-run audit with the draft criteria, using the same prompt, exemplar and billing
            // as a real proof. The server never attests a test, so it can't complete, save or lock the task.
            // Gate: validation >= 7/10 (templates count as 10, saved criteria as 9), skipped when validation is off.
            // Locked criteria can't be tested unless Emergency Bypass is active.
            const criteriaTestModal = document.getElementById('criteriaTestModal');
            let criteriaTestContext = null;
            function criteriaTestBlock(mode) {
                const criteria = (document.getElementById(mode === 'edit' ? 'editTaskCriteria' : 'taskCriteriaInput')?.value || '').trim();
                if (!criteria) return 'Enter proof criteria before testing it.';
                if (mode === 'edit') {
                    const task = host.tasks.getAll().find(t => t.id === activeDetailTaskId);
                    if (task && (task.ai_locked || task.require_ai_proof) && !host.rules.bypassActive())
                        return 'Criteria tests are unavailable once a task\'s criteria is locked. Use Emergency Bypass to test changes.';
                }
                if (host.rules.strictCriteria()) {
                    const state = mode === 'edit' ? editCriteriaValidationState : criteriaValidationState;
                    if (!state.validated || !(state.score >= 7)) return 'Validate this criteria first. Tests need a score of at least 7/10.';
                }
                return '';
            }
            async function openCriteriaTest(mode) {
                if (window.TaskitatorOffline?.active) { window.TaskitatorNotify('Criteria tests need an internet connection.'); return; }
                const blocked = criteriaTestBlock(mode);
                if (blocked) { window.TaskitatorNotify(blocked); return; }
                const rawTitle = String(NLPEngine.extractCleanTitle(mode === 'edit' ? 'editTaskTitle' : 'taskTitleInput') || '').replace(/\$\$/g, '').trim();
                const rawCriteria = (document.getElementById(mode === 'edit' ? 'editTaskCriteria' : 'taskCriteriaInput')?.value || '').trim();
                const { cleanTitle, varMap } = SmartCriteriaEngine.parseTitle(rawTitle);
                const gate = SmartCriteriaEngine.validateCriteriaForSubmission(rawCriteria, varMap);
                if (!gate.valid) return;
                // Same exemplar the save would store: a newly attached/saved-criteria file first, else the task's current reference.
                let exemplarPart = null, exemplarFile = null;
                if (mode === 'edit') {
                    const task = host.tasks.getAll().find(t => t.id === activeDetailTaskId);
                    exemplarFile = pendingEditExemplarFile || null;
                    if (!exemplarFile && task && !removeEditReference) {
                        const record = await window.ExemplarStore?.getExemplar(task.id);
                        if (record?.inline_data) exemplarPart = { inline_data: record.inline_data };
                        else if (task.reference_inline_data) exemplarPart = task.reference_inline_data;
                        else if (task.reference_id) exemplarPart = TaskitatorRecurrenceUI.state().reference_files?.[task.reference_id] || null;
                    }
                } else {
                    const input = document.getElementById('createExemplarInput');
                    exemplarFile = input ? (input._savedCriteriaFile || input.files?.[0] || null) : null;
                }
                if (exemplarFile) {
                    const check = TaskitatorEngine.AuditEngine.validateFile(exemplarFile);
                    if (!check.valid) { window.TaskitatorNotify(check.error); return; }
                    exemplarPart = await TaskitatorEngine.AuditEngine.fileToBase64(exemplarFile);
                }
                criteriaTestContext = {
                    mode,
                    taskId: mode === 'edit' && activeDetailTaskId ? activeDetailTaskId : 'test_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8),
                    title: cleanTitle || 'Task',
                    criteria: gate.resolvedText,
                    exemplarPart
                };
                const display = document.getElementById('criteriaTestCriteriaDisplay');
                if (display) display.textContent = gate.resolvedText + (exemplarPart ? '\n\nReference exemplar included' : '');
                const fileInput = document.getElementById('criteriaTestFileInput');
                if (fileInput) fileInput.value = '';
                const ctx = document.getElementById('criteriaTestContextInput');
                if (ctx) ctx.value = '';
                const result = document.getElementById('criteriaTestResult');
                if (result) { result.style.display = 'none'; result.innerHTML = ''; }
                criteriaTestModal?.classList.add('open');
            }
            document.getElementById('testCriteriaBtn')?.addEventListener('click', () => openCriteriaTest('create'));
            document.getElementById('editTestCriteriaBtn')?.addEventListener('click', () => openCriteriaTest('edit'));
            document.getElementById('closeCriteriaTestBtn')?.addEventListener('click', () => { criteriaTestModal?.classList.remove('open'); criteriaTestContext = null; });
            const runCriteriaTestBtn = document.getElementById('runCriteriaTestBtn');
            runCriteriaTestBtn?.addEventListener('click', async () => {
                const test = criteriaTestContext;
                if (!test) return;
                const blocked = criteriaTestBlock(test.mode);
                if (blocked) { window.TaskitatorNotify(blocked); return; }
                const fileList = Array.from(document.getElementById('criteriaTestFileInput')?.files || []);
                if (!fileList.length) { window.TaskitatorNotify('Attach a test proof photo or PDF.'); return; }
                const check = TaskitatorEngine.AuditEngine.validateProofFiles(fileList);
                if (!check.valid) { window.TaskitatorNotify(check.error); return; }
                const resultBox = document.getElementById('criteriaTestResult');
                runCriteriaTestBtn.disabled = true; runCriteriaTestBtn.classList.add('is-loading'); runCriteriaTestBtn.textContent = 'Testing…';
                let result;
                try {
                    result = await TaskitatorEngine.AuditEngine.verifyProof({
                        taskId: test.taskId, file: fileList[0], files: fileList, taskTitle: test.title, criteria: test.criteria,
                        userContext: document.getElementById('criteriaTestContextInput')?.value.trim() || '',
                        exemplarPart: test.exemplarPart, test: true
                    });
                } catch (err) { result = { success: false, error: err.message }; }
                runCriteriaTestBtn.disabled = false; runCriteriaTestBtn.classList.remove('is-loading'); runCriteriaTestBtn.textContent = 'Run test again';
                if (criteriaTestContext !== test || !resultBox) return;
                resultBox.style.display = 'block';
                if (!result?.success) {
                    resultBox.className = 'audit-critique-box';
                    resultBox.innerHTML = `<strong>Test failed to run</strong><br>${TaskitatorSafety.escapeHtml(result?.error || 'The audit could not be completed.')}`;
                    return;
                }
                const verdict = String(result.verdict || 'rejected').toLowerCase();
                const label = verdict === 'approved' ? 'APPROVED' : verdict === 'incomplete' ? 'INSUFFICIENT PROOF' : 'REJECTED';
                const cost = result.credits_charged != null ? `${TaskitatorSafety.escapeHtml(result.credits_charged)} credits used.` : 'AI usage was consumed for this test.';
                resultBox.className = verdict === 'approved' ? 'criteria-feedback-box pass' : 'audit-critique-box';
                resultBox.innerHTML = `<strong>Test verdict: ${label}</strong><br>${TaskitatorSafety.escapeHtml(result.critique || result.reason || '')}` +
                    `<div style="margin-top: 8px; font-size: 0.75rem; color: var(--text-muted);"><svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-test"></use></svg> Test only. Nothing was saved or locked. ${cost}</div>`;
            });

            // Template & Saved Criteria Picker Modal
            const templatesModal = document.getElementById('templatesModal');
            const closeTemplatesModalBtn = document.getElementById('closeTemplatesModalBtn');
            const openTemplatesBtn = document.getElementById('openTemplatesBtn');
            const editOpenTemplatesBtn = document.getElementById('editOpenTemplatesBtn');
            const tabTemplatesBtn = document.getElementById('tabTemplatesBtn');
            const tabSavedCriteriaBtn = document.getElementById('tabSavedCriteriaBtn');
            const paneTemplates = document.getElementById('paneTemplates');
            const paneSavedCriteria = document.getElementById('paneSavedCriteria');

            function switchTemplatesModalTab(targetTab) {
                currentTemplatesTab = targetTab;
                if (targetTab === 'saved') {
                    if (tabTemplatesBtn) tabTemplatesBtn.classList.remove('active');
                    if (tabSavedCriteriaBtn) tabSavedCriteriaBtn.classList.add('active');
                    if (paneTemplates) paneTemplates.classList.remove('active');
                    if (paneSavedCriteria) paneSavedCriteria.classList.add('active');
                    renderSavedCriteriaList();
                    refreshSavedPro().then(() => { if (currentTemplatesTab === 'saved') renderSavedCriteriaList(); });
                } else {
                    if (tabTemplatesBtn) tabTemplatesBtn.classList.add('active');
                    if (tabSavedCriteriaBtn) tabSavedCriteriaBtn.classList.remove('active');
                    if (paneTemplates) paneTemplates.classList.add('active');
                    if (paneSavedCriteria) paneSavedCriteria.classList.remove('active');
                }
            }

            if (tabTemplatesBtn) {
                tabTemplatesBtn.addEventListener('click', () => switchTemplatesModalTab('templates'));
            }
            if (tabSavedCriteriaBtn) {
                tabSavedCriteriaBtn.addEventListener('click', () => switchTemplatesModalTab('saved'));
            }

            document.getElementById('savedCriteriaSearch')?.addEventListener('input', () => renderSavedCriteriaList());
            function renderSavedCriteriaList() {
                const container = document.getElementById('savedCriteriaListContainer');
                if (!container) return;
                container.innerHTML = '';
                const savedList = getSavedCriteria();
                updateSavedCriteriaBadge();
                const searchEl = document.getElementById('savedCriteriaSearch');
                if (searchEl) searchEl.hidden = !savedIsPro || savedList.length === 0;
                const hint = document.getElementById('savedCriteriaHint');
                if (hint) { const L = SC.limits(savedIsPro), u = SC.usage(savedList); hint.textContent = `Your custom criteria verified at 8/10 or higher (max ${L.items} criteria, up to ${L.exemplars} with exemplars, 4 MB each and 8 MB together: ${(u.bytes / 1048576).toFixed(1)} MB used).`; }
                const shown = savedIsPro && searchEl && searchEl.value.trim() ? SC.search(savedList, searchEl.value) : savedList;

                if (savedList.length === 0) {
                    container.innerHTML = `
                        <div style="text-align: center; color: var(--text-muted); font-size: 0.85rem; padding: 24px 0;">
                            No saved criteria yet.<br>
                            Validate criteria with a score of <strong>8/10 or higher</strong> to save your own reusable versions.
                        </div>
                    `;
                    return;
                }

                if (!shown.length) {
                    container.innerHTML = '<div style="text-align:center;color:var(--text-muted);font-size:0.85rem;padding:24px 0;">No saved criteria match your search.</div>';
                    return;
                }
                shown.forEach(item => {
                    const card = document.createElement('div');
                    card.className = 'template-picker-card';
                    card.style.cssText = 'position: relative; padding: 12px 14px; border: 1.5px solid var(--border-color); border-radius: 8px; margin-bottom: 8px; cursor: pointer; background: var(--card-subtle);';

                    let exemplarBadge = '';
                    if (item.has_exemplar) {
                        exemplarBadge = `<span class="tag-chip" style="background: rgba(59, 130, 246, 0.2); color: #93c5fd; border: 1px solid rgba(59, 130, 246, 0.4); font-size: 0.7rem;"><svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-clip"></use></svg> Exemplar Attached</span>`;
                    }

                    card.innerHTML = `
                        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
                            <div style="display: flex; align-items: center; gap: 8px;">
                                <strong class="saved-crit-title" style="color: var(--text-color); font-size: 0.9rem;">${TaskitatorSafety.escapeHtml(item.title)}</strong>
                                ${item.source === 'lab' ? '<span class="tag-chip saved-lab-tag" title="Made in the Test lab" style="font-size: 0.7rem;"><svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-test"></use></svg> Lab</span>' : ''}
                                <span class="tag-chip" style="font-size: 0.7rem; background: #052e16; color: #86efac;">${TaskitatorSafety.escapeHtml(item.score)}/10</span>
                                ${exemplarBadge}
                            </div>
                            <span><button type="button" class="action-del-btn rename-saved-crit-btn" title="Rename" aria-label="Rename" style="font-size: 0.85rem; padding: 2px 6px;">✎</button><button type="button" class="action-del-btn delete-saved-crit-btn" title="Delete Saved Criteria" style="font-size: 0.85rem; padding: 2px 6px;">✕</button></span>
                        </div>
                        <p style="margin: 0; font-size: 0.8rem; color: var(--text-muted); line-height: 1.4; white-space: pre-wrap;">${TaskitatorSafety.escapeHtml(item.criteria)}</p>
                    `;

                    const renameBtn = card.querySelector('.rename-saved-crit-btn');
                    if (renameBtn) {
                        renameBtn.addEventListener('click', (e) => {
                            e.stopPropagation();
                            const titleEl = card.querySelector('.saved-crit-title');
                            if (!titleEl || titleEl.tagName === 'INPUT') return;
                            const input = document.createElement('input');
                            input.type = 'text'; input.value = item.title || ''; input.maxLength = SC.POLICY.title; input.className = 'saved-crit-rename';
                            input.style.cssText = 'font-size:0.9rem;min-width:0;width:11em;';
                            input.addEventListener('click', ev => ev.stopPropagation());
                            let done = false;
                            const finish = (save) => {
                                if (done) return; done = true;
                                if (save) {
                                    try { saveSavedCriteriaList(SC.rename(getSavedCriteria(), item.id, input.value)); }
                                    catch (err) { window.TaskitatorNotify(err.message); }
                                }
                                renderSavedCriteriaList();
                            };
                            input.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); finish(true); } else if (ev.key === 'Escape') finish(false); });
                            input.addEventListener('blur', () => finish(true));
                            titleEl.replaceWith(input); input.focus(); input.select();
                        });
                    }
                    const delBtn = card.querySelector('.delete-saved-crit-btn');
                    if (delBtn) {
                        delBtn.addEventListener('click', (e) => {
                            e.stopPropagation();
                            const updated = getSavedCriteria().filter(c => c.id !== item.id);
                            saveSavedCriteriaList(updated);
                            renderSavedCriteriaList();
                        });
                    }

                    card.addEventListener('click', () => {
                        applySavedCriteria(item);
                    });

                    container.appendChild(card);
                });
            }

            function applySavedCriteria(savedItem) {
                const isEdit = activeTemplateTarget === 'edit';
                const inputEl = isEdit ? document.getElementById('editTaskCriteria') : document.getElementById('taskCriteriaInput');
                const feedbackEl = isEdit ? document.getElementById('editCriteriaFeedbackBox') : document.getElementById('criteriaFeedbackBox');
                const stateTarget = isEdit ? editCriteriaValidationState : criteriaValidationState;

                if (inputEl) {
                    inputEl.value = savedItem.criteria;
                }

                if (savedItem.has_exemplar && savedItem.exemplar) {
                    const restoredFile = base64PayloadToFile(savedItem.exemplar);
                    if (restoredFile) {
                        if (isEdit) {
                            pendingEditExemplarFile = restoredFile;
                            const chip = document.getElementById('editExemplarChip');
                            const nameEl = document.getElementById('editExemplarName');
                            const sizeEl = document.getElementById('editExemplarSize');
                            if (nameEl) nameEl.textContent = restoredFile.name;
                            if (sizeEl) sizeEl.textContent = (restoredFile.size / (1024 * 1024)).toFixed(2) + ' MB';
                            if (chip) chip.style.display = 'flex';
                        } else {
                            const chip = document.getElementById('createExemplarChip');
                            const nameEl = document.getElementById('createExemplarName');
                            const sizeEl = document.getElementById('createExemplarSize');
                            const noteEl = document.getElementById('exemplarGuidanceNote');
                            if (nameEl) nameEl.textContent = restoredFile.name;
                            if (sizeEl) sizeEl.textContent = (restoredFile.size / (1024 * 1024)).toFixed(2) + ' MB';
                            if (chip) chip.style.display = 'flex';
                            if (noteEl) noteEl.style.display = 'block';

                            const input = document.getElementById('createExemplarInput');
                            if (input) {
                                input._savedCriteriaFile = restoredFile;
                            }
                        }
                    }
                }

                stateTarget.validated = true;
                stateTarget.score = 9; // Manually saved criteria count as 9/10 (templates are 10/10).
                stateTarget.isTemplate = false;
                stateTarget.isSavedCriteria = true;
                stateTarget.savedCriteriaText = savedItem.criteria;

                if (feedbackEl) {
                    feedbackEl.style.display = 'block';
                    feedbackEl.className = 'criteria-feedback-box pass';
                    feedbackEl.innerHTML = `<strong>✓ Applied Saved Criteria (${TaskitatorSafety.escapeHtml(stateTarget.score)}/10)</strong>: "${TaskitatorSafety.escapeHtml(savedItem.title)}"<br><small style="color:var(--text-muted);">Modifying this criteria will automatically drop its verification.</small>`;
                }

                if (templatesModal) templatesModal.classList.remove('open');
            }

            async function openTemplatesPicker(targetMode) {
                activeTemplateTarget = targetMode;
                switchTemplatesModalTab('templates');
                updateSavedCriteriaBadge();

                if (!cachedTemplates) {
                    try {
                        const resp = await fetch('./CRITERIA_TEMPLATES.json');
                        if (resp.ok) cachedTemplates = await resp.json();
                    } catch (e) {}
                }
                const container = document.getElementById('templatesListContainer');
                if (container) {
                    container.innerHTML = '';
                    const list = cachedTemplates || [];
                    if (list.length === 0) {
                        container.innerHTML = '<div style="color: var(--text-muted); font-size: 0.85rem; padding: 12px 0;">No templates available.</div>';
                    } else {
                        list.forEach(t => {
                            const card = document.createElement('div');
                            card.className = 'template-picker-card';
                            card.innerHTML = `
                                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
                                    <strong style="color: var(--text-color); font-size: 0.88rem;">${TaskitatorSafety.escapeHtml(t.label)}</strong>
                                    <span class="tag-chip" style="font-size: 0.7rem;">${TaskitatorSafety.escapeHtml(t.category)}</span>
                                </div>
                                <p style="margin: 0; font-size: 0.8rem; color: var(--text-muted); line-height: 1.35;">${TaskitatorSafety.escapeHtml(t.template)}</p>
                            `;
                            card.addEventListener('click', () => {
                                if (activeTemplateTarget === 'edit') {
                                    const tIn = document.getElementById('editTaskCriteria');
                                    if (tIn) tIn.value = t.template;
                                    editCriteriaValidationState = { validated: true, score: 10, isTemplate: true, isSavedCriteria: false, savedCriteriaText: '' };
                                    const fb = document.getElementById('editCriteriaFeedbackBox');
                                    if (fb) {
                                        fb.style.display = 'block';
                                        fb.className = 'criteria-feedback-box pass';
                                        fb.innerHTML = `<strong>✓ Verified (10/10)</strong>: Standard verified artifact template selected.`;
                                    }
                                } else {
                                    const tIn = document.getElementById('taskCriteriaInput');
                                    if (tIn) tIn.value = t.template;
                                    criteriaValidationState = { validated: true, score: 10, isTemplate: true, isSavedCriteria: false, savedCriteriaText: '' };
                                    const fb = document.getElementById('criteriaFeedbackBox');
                                    if (fb) {
                                        fb.style.display = 'block';
                                        fb.className = 'criteria-feedback-box pass';
                                        fb.innerHTML = `<strong>✓ Verified (10/10)</strong>: Standard verified artifact template selected.`;
                                    }
                                }
                                templatesModal.classList.remove('open');
                            });
                            container.appendChild(card);
                        });
                    }
                }
                templatesModal.classList.add('open');
            }

            if (openTemplatesBtn) {
                openTemplatesBtn.addEventListener('click', () => openTemplatesPicker('create'));
            }
            if (editOpenTemplatesBtn) {
                editOpenTemplatesBtn.addEventListener('click', () => openTemplatesPicker('edit'));
            }
            if (closeTemplatesModalBtn && templatesModal) {
                closeTemplatesModalBtn.addEventListener('click', () => {
                    templatesModal.classList.remove('open');
                });
            }

            initDrafts();
        }

        return Object.freeze({
            apiVersion: 1,
            init,
            openCreate: openTaskCreationModal,
            openCreateFromDraft,
            openDrafts: openDraftsList,
            openDetail: openTaskDetailModal,
            openAudit: openAuditModal,
            renderTags: renderModalTagCloud,
            isEditing: () => activeDetailTaskId !== null
        });
    }
});

// <<< MODULE_END: components.js >>>

// <<< MODULE_START: status-count-ui.js >>>
// Phase 2.3: "Count toward phone lock" checkbox (Normal mode only). A task stores status_count only when the user sets it
// differently from what it inherits, so untouched subtasks keep following their parent.
(function () {
    'use strict';
    const SC = () => window.TaskitatorStatusCount;
    const settings = () => { try { return JSON.parse(localStorage.getItem('taskitator_settings') || '{}') || {}; } catch (e) { return {}; } };
    const tasks = () => { try { return JSON.parse(localStorage.getItem('taskitator_tasks') || '[]') || []; } catch (e) { return []; } };
    const normal = () => !!SC() && SC().mode(settings()) === 'normal';
    const by = () => new Map(tasks().filter(t => t && typeof t === 'object').map(t => [t.id, t]));
    const today = () => window.TaskitatorRecurrence.today(Date.now(), Number(settings().day_start_hour) || 0);
    function locked() {
        if (window.TaskitatorEngine?.EmergencyManager?.isBypassActive?.()) return false;
        return SC().pending(tasks(), today(), settings());
    }
    function box(prefix) { return { group: document.getElementById(prefix + 'StatusCountGroup'), input: document.getElementById(prefix + 'StatusCount'), note: document.getElementById(prefix + 'StatusCountNote') }; }
    // Phase 6.1.1: bonus tasks never inherit a parent's flag. Without their own flag they follow "Count bonus tasks".
    function initial(map, task, parentId, bonus) {
        if (bonus) return task && typeof task.status_count === 'boolean' ? task.status_count : SC().bonusCount(settings());
        const base = task ? task : (parentId ? map.get(parentId) : null);
        return base ? SC().effective(map, base) : true;
    }
    function setup(prefix, task, parentId) {
        const { group, input, note } = box(prefix);
        if (!group || !input) return;
        group.hidden = !normal();
        if (group.hidden) return;
        const map = by(), createBonus = document.getElementById('bonusTaskCheckbox');
        const isBonus = () => task ? SC().bonusIds(tasks()).has(task.id) : Boolean(createBonus?.checked);
        const paint = () => {
            const value = initial(map, task, parentId, isBonus());
            input.checked = value; input.dataset.initial = String(value);
            const stuck = !!task && value && locked() && SC().dueNow(map, task, today()) && task.status === 'active';
            input.disabled = stuck;
            if (note) { note.hidden = !stuck; }
        };
        paint();
        // Creating: ticking "Bonus" changes the default until the person sets the box by hand.
        if (task) return;
        createPaint = () => { if (String(input.checked) === input.dataset.initial) paint(); };
        if (createBonus && !createBonus.dataset.scBound) { createBonus.dataset.scBound = '1'; createBonus.addEventListener('change', () => createPaint?.()); }
    }
    let createPaint = null;
    // undefined = leave the task alone (follows its parent, or "Count bonus tasks" for bonus work).
    function value(prefix) {
        const { group, input } = box(prefix);
        if (!group || group.hidden || !input || input.disabled) return undefined;
        return String(input.checked) === input.dataset.initial ? undefined : input.checked;
    }
    window.TaskitatorStatusCountUI = { setup, value, normal };
})();
// <<< MODULE_END: status-count-ui.js >>>

// <<< MODULE_START: dynamic-bonus-ui.js >>>
// Phase 6.1.1: Dynamic Bonus checkbox. A task with dynamic_bonus turns into bonus work once all its required
// descendants are done (derived in TaskitatorStatusCount.bonusIds, never stored). Rules shown here, enforced by the Worker:
//  - Bonus and Dynamic Bonus exclude each other. AI-audited tasks can have neither (existing combinations stay).
//  - It can't be turned on for a task that is shielded or under a shield (without Emergency Bypass). Turning it off is always allowed.
(function () {
    'use strict';
    const audited = t => Boolean(t && (t.ai_locked || t.require_ai_proof));
    const ids = { create: ['createDynamicBonusCheckbox', 'bonusTaskCheckbox', 'aiLockCheckbox', 'createDynamicBonusNotice'],
                  edit: ['editDynamicBonusCheckbox', 'editBonusTaskCheckbox', 'editAiLockCheckbox', 'editDynamicBonusNotice'] };
    const state = { create: null, edit: null };
    const els = p => { const [d, b, a, n] = ids[p].map(id => document.getElementById(id)); return { db: d, bonus: b, ai: a, note: n }; };
    const show = (note, text) => { if (note) { note.textContent = text || ''; note.style.display = text ? 'block' : 'none'; } };
    function setDisabled(el, on, mark) { if (!el) return; if (on) { if (!el.disabled) el.dataset[mark] = '1'; el.disabled = true; } else if (el.dataset[mark]) { delete el.dataset[mark]; el.disabled = false; } }
    function uncheck(el) { if (el && el.checked) { el.checked = false; el.dispatchEvent(new Event('change', { bubbles: true })); } }
    function apply(p) {
        const st = state[p], { db, bonus, ai, note } = els(p);
        if (!st || !db) return;
        const task = st.task, aiOn = Boolean(ai?.checked) || audited(task);
        const grandfathered = !!task && audited(task) && !!task.is_bonus;
        let why = '';
        if (aiOn) {
            uncheck(db);
            if (bonus && bonus.checked && !grandfathered) uncheck(bonus);
            setDisabled(db, true, 'dbLock');
            setDisabled(bonus, !(grandfathered && bonus?.checked), 'dbLock');
            why = 'AI-audited tasks can’t be Bonus or Dynamic Bonus.';
        } else {
            setDisabled(bonus, db.checked, 'dbLock');
            const shieldBlock = !!task && !task.dynamic_bonus && !st.bypass && st.shielded;
            setDisabled(db, Boolean(bonus?.checked) || (shieldBlock && !db.checked), 'dbLock');
            if (bonus?.checked) why = 'Uncheck Bonus to use Dynamic Bonus.';
            else if (db.checked) why = '';
            else if (shieldBlock) why = 'Dynamic Bonus can’t be turned on once a shield protects this task.';
        }
        show(note, why);
    }
    function bind(p) {
        const { db, bonus, ai } = els(p);
        for (const el of [db, bonus, ai]) if (el && !el.dataset.dbBound) { el.dataset.dbBound = '1'; el.addEventListener('change', () => apply(p)); }
    }
    // task: the task being edited (null when creating). opts: { bypass, shielded }.
    function setup(p, task, opts = {}) {
        const { db, bonus, ai } = els(p);
        if (!db) return;
        for (const el of [db, bonus, ai]) if (el?.dataset.dbLock) { delete el.dataset.dbLock; el.disabled = false; }
        state[p] = { task: task || null, bypass: !!opts.bypass, shielded: !!opts.shielded };
        // Phase 6.1.2: one "?" panel explains Dynamic Priority and Dynamic Bonus.
        {const btn = document.getElementById(p + 'DynHelpBtn'), help = document.getElementById(p + 'DynHelp');
        if (btn && help && !btn.dataset.bound) { btn.dataset.bound = '1'; btn.addEventListener('click', e => { e.preventDefault(); help.hidden = !help.hidden; btn.setAttribute('aria-expanded', String(!help.hidden)); }); }}
        db.checked = Boolean(task && task.dynamic_bonus && !task.is_bonus);
        db.dataset.initial = String(db.checked);
        bind(p); apply(p);
    }
    // Creating: true/false. Editing: undefined when unchanged.
    function value(p) {
        const { db } = els(p);
        if (!db) return undefined;
        if (p === 'edit' && String(db.checked) === db.dataset.initial) return undefined;
        return db.checked;
    }
    async function confirmNoRequired() {
        const title = 'Dynamic Bonus won’t work here', message = 'This task has no required subtasks, so Dynamic Bonus never turns it into bonus work. Save anyway?';
        try { if (window.TaskitatorConfirm) return Boolean(await window.TaskitatorConfirm({ title, message, confirmLabel: 'Save anyway', tone: 'warning' })); } catch (e) { return false; }
        return typeof confirm === 'function' ? Boolean(confirm(message)) : false;
    }
    window.TaskitatorDynamicBonusUI = { setup, value, apply, confirmNoRequired, audited };
})();
// <<< MODULE_END: dynamic-bonus-ui.js >>>
