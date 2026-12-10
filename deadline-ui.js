/* Phase 7.8: Deadline controls in the task panel (create and edit), the deadline badge and the Hard penalty banner.
   Rules live in pro/deadline.js (shared with the Worker, which enforces them):
   - Pro to add or change a deadline. Removing one and moving the planned day stay free (deadlines keep working after Pro).
   - Not for Collab copies, Universe, recurring or study-plan tasks, or Early tasks.
   - AI-audited and shielded tasks keep their deadline (Emergency Bypass lifts this); their planned day can still move
     between today and the deadline.
   - Hard needs an AI audit. Choosing Hard turns the AI lock on in the same save; Hard can't go back to Normal.
   - The planned day stays between today and the deadline; a task's deadline can't end after its parent's. */
(() => {
    'use strict';
    if (typeof document === 'undefined') return;
    const D = () => window.TaskitatorDeadline;
    const t = s => window.TaskitatorI18n?.translateText?.(s) || s;
    const tf = (tpl, ...vals) => t(vals.reduce((acc, v, i) => acc.replace('{' + i + '}', v), tpl));
    const IDS = {
        edit: { box: 'editDueDateContainer', due: 'editTaskDueDate', ai: 'editAiLockCheckbox' },
        create: { box: 'createDueDateContainer', due: 'taskDueDateInput', ai: 'aiLockCheckbox' }
    };
    const state = { edit: null, create: null };
    const isPro = () => { try { return window.TaskitatorTier?.get?.().tier === 'pro'; } catch { return false; } };
    const settings = () => { try { return JSON.parse(localStorage.getItem('taskitator_settings') || '{}') || {}; } catch { return {}; } };
    const tasks = () => { try { return JSON.parse(localStorage.getItem('taskitator_tasks') || '[]') || []; } catch { return []; } };
    const today = () => {
        const app = window.TaskitatorEngine?.BreakEngine?.getLogicalDayBounds?.()?.dateStr;
        return D()?.validDay(app) ? app : D().logicalDay(Date.now(), settings());
    };
    const bypass = () => { try { return Boolean(window.TaskitatorEngine?.EmergencyManager?.isBypassActive?.()); } catch { return false; } };
    const universe = () => new URLSearchParams(location.search).get('view') === 'universe';
    function fmt(day) {
        if (!D()?.validDay(day)) return day || '';
        const d = new Date(day + 'T12:00:00Z');
        try { return window.TaskitatorI18n?.date?.(d, { month: 'short', day: 'numeric', timeZone: 'UTC' }) || d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }); } catch { return day; }
    }
    function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
    const icon = key => { const I = window.TaskitatorIcons, s = el('span', 'tk-inline-ic'); s.setAttribute('aria-hidden', 'true'); if (I?.has?.(key)) s.append(I.node(key)); return s; };

    function build(prefix) {
        const host = document.getElementById(IDS[prefix].box);
        if (!host) return null;
        let box = document.getElementById(prefix + 'DeadlineBox');
        if (box) return box;
        box = el('div', 'dl-box'); box.id = prefix + 'DeadlineBox';
        const head = el('label', 'dl-toggle');
        const toggle = el('input'); toggle.type = 'checkbox'; toggle.id = prefix + 'DeadlineToggle';
        const pill = el('span', 'pro-feature-pill', 'PRO');
        head.append(toggle, el('span', '', 'Deadline'), pill);
        const fields = el('div', 'dl-fields'); fields.hidden = true;
        const dateLabel = el('label', 'dl-date', 'Finish by');
        const date = el('input'); date.type = 'date'; date.id = prefix + 'DeadlineDate';
        dateLabel.append(date);
        const modes = el('div', 'dl-modes'); modes.setAttribute('role', 'radiogroup'); modes.setAttribute('aria-label', 'Deadline mode');
        for (const [value, label] of [['normal', 'Normal'], ['hard', 'Hard']]) {
            const l = el('label', 'dl-mode'), r = el('input'); r.type = 'radio'; r.name = prefix + 'DeadlineMode'; r.value = value;
            l.append(r, el('span', '', label)); modes.append(l);
        }
        const help = el('small', 'dl-help', 'Do it any day up to the deadline. If it isn\'t done today it moves to tomorrow; it only becomes overdue after the deadline.');
        const hint = el('small', 'dl-hint'); hint.hidden = true;
        fields.append(dateLabel, modes, help, hint);
        const note = el('small', 'dl-note'); note.hidden = true;
        box.append(head, fields, note);
        host.append(box);
        return box;
    }
    function parts(prefix) {
        const box = build(prefix); if (!box) return null;
        return {
            box, toggle: box.querySelector('.dl-toggle input'), fields: box.querySelector('.dl-fields'), date: box.querySelector('.dl-date input'),
            radios: [...box.querySelectorAll('.dl-mode input')], hint: box.querySelector('.dl-hint'), note: box.querySelector('.dl-note'),
            due: document.getElementById(IDS[prefix].due), ai: document.getElementById(IDS[prefix].ai)
        };
    }
    const modeOf = p => p.radios.find(r => r.checked)?.value === 'hard' ? 'hard' : 'normal';
    const setMode = (p, m) => { for (const r of p.radios) r.checked = r.value === m; };
    function setHint(p, text) { p.hint.textContent = text ? t(text) : ''; p.hint.hidden = !text; }
    function setNote(p, text) { p.note.textContent = text ? t(text) : ''; p.note.hidden = !text; }

    // Tasks that can never take a deadline (the box is hidden).
    function excluded(task, parentId) {
        if (universe()) return true;
        const by = D().index(tasks());
        const chain = []; const seen = new Set();
        for (let n = task || (parentId ? by.get(parentId) : null); n && !seen.has(n.id); n = n.parent_id != null ? by.get(n.parent_id) : null) { seen.add(n.id); chain.push(n); }
        if (task && (String(task.id).startsWith('cbx_') || task.collab_link || task.smart_early_date || task.early_date)) return true;
        return chain.some(n => n.recurrence_series_id || n.study_plan_id);
    }
    function syncDue(p) {
        const st = state[p.prefix]; if (!p.due) return;
        if (!p.toggle.checked) { if (!st.frozen) { p.due.removeAttribute('min'); p.due.removeAttribute('max'); } return; }
        const now = today(), end = p.date.value;
        p.due.min = now; if (end) p.due.max = end; else p.due.removeAttribute('max');
        if (st.frozen) return;
        if (!p.due.value || p.due.value < now) p.due.value = now;
        if (end && p.due.value > end) p.due.value = end;
    }

    // prefix: 'edit' | 'create'. task: the task being edited (null when creating). parentId: the new task's parent.
    function setup(prefix, task, parentId) {
        const p = parts(prefix); if (!p || !D()) return;
        p.prefix = prefix;
        const st = state[prefix] = { task: task || null, hidden: false, frozen: false, initial: { deadline: task?.deadline || '', mode: D().mode(task) }, limit: null };
        const now = today(), by = D().index(tasks());
        if (excluded(task, parentId)) { st.hidden = true; p.box.hidden = true; return; }
        p.box.hidden = false;
        const own = D().has(task);
        // The nearest deadlined ancestor: inherited range (when the task has no date of its own) and the latest allowed deadline.
        const parent = D().limitOf(by, task || { id: null, parent_id: parentId || null });
        st.limit = parent ? parent.deadline : '';
        st.frozen = prefix === 'edit' && !!task && (D().audited(task) || task.strict_prerequisites) && !bypass();
        p.toggle.checked = own; p.fields.hidden = !own;
        p.date.value = own ? task.deadline : '';
        p.date.min = now; if (st.limit) p.date.max = st.limit; else p.date.removeAttribute('max');
        setMode(p, own ? D().mode(task) : 'normal');
        setHint(p, '');
        const inherited = !own && task && !String(task.due_date || '').trim() ? D().range(by, task) : null;
        // Controls: what may change here.
        let note = '';
        const pro = isPro();
        if (st.frozen) {
            note = own ? 'AI-audited and shielded tasks keep their deadline. You can still move the planned day up to the deadline.' : 'Deadlines can\'t be added to AI-audited or shielded tasks.';
        } else if (!pro) {
            note = own ? 'Pro ended: this deadline still works. You can remove it, but not change it.' : 'Deadlines need Pro.';
        }
        if (inherited) note = (note ? t(note) + ' ' : '') + tf('Follows the parent task\'s deadline: {0}.', fmt(inherited.end));
        else if (st.limit && !st.frozen) note = (note ? t(note) + ' ' : '') + tf('Can\'t end after the parent\'s deadline ({0}).', fmt(st.limit));
        setNote(p, note);
        const lockFields = st.frozen || !pro;
        p.toggle.disabled = st.frozen || (!pro && !own);
        p.date.disabled = lockFields;
        for (const r of p.radios) r.disabled = lockFields || (r.value === 'normal' && st.initial.mode === 'hard');
        // A frozen AI-locked task with a deadline: the planned day may still move inside it.
        if (st.frozen && own && p.due && task.status === 'active') { p.due.disabled = false; p.due.min = now; p.due.max = task.deadline; }
        else if (p.due && !own) { p.due.removeAttribute('min'); p.due.removeAttribute('max'); }
        if (own) syncDue(p);
        if (!p.box.dataset.bound) {
            p.box.dataset.bound = '1';
            p.toggle.addEventListener('change', () => {
                const s = state[prefix];
                p.fields.hidden = !p.toggle.checked;
                if (p.toggle.checked && !p.date.value) {
                    const base = D().validDay(p.due?.value) && p.due.value >= today() ? p.due.value : today();
                    let end = D().addDays(base, 7); if (s.limit && end > s.limit) end = s.limit;
                    p.date.value = end < today() ? today() : end;
                }
                if (!p.toggle.checked) setMode(p, s.initial.mode === 'hard' ? 'hard' : 'normal');
                syncDue(p);
            });
            p.date.addEventListener('change', () => syncDue(p));
            for (const r of p.radios) r.addEventListener('change', () => {
                if (modeOf(p) !== 'hard') { setHint(p, ''); return; }
                // Hard needs an AI audit: turn the AI lock on in the same save.
                if (p.ai && !p.ai.checked && !p.ai.disabled) { p.ai.checked = true; p.ai.dispatchEvent(new Event('change', { bubbles: true })); }
                setHint(p, p.ai && p.ai.checked ? 'Hard: if the deadline passes, every late day locks your phone, and the day you finish stays locked until it ends. The AI lock is on, so add proof criteria before saving.' : 'Hard needs an AI audit on this task.');
            });
            p.ai?.addEventListener('change', () => {
                if (!p.ai.checked && modeOf(p) === 'hard' && state[prefix]?.initial.mode !== 'hard') { setMode(p, 'normal'); setHint(p, 'Hard needs an AI audit, so the deadline went back to Normal.'); }
            });
        }
    }
    const value = p => ({ on: p.toggle.checked, deadline: p.toggle.checked ? p.date.value : '', mode: p.toggle.checked ? modeOf(p) : 'normal' });
    // Before saving: an error message, or null. ctx.audited: the task will have an AI audit after this save.
    function check(prefix, ctx = {}) {
        const p = parts(prefix), st = state[prefix];
        if (!p || !st || st.hidden || !D()) return null;
        const v = value(p), now = today();
        if (st.frozen) {
            if (D().has(st.task) && p.due && p.due.value && p.due.value !== st.task.due_date && !D().fits(st.task, p.due.value, now))
                return tf('Pick a planned day between today and the deadline ({0}).', fmt(st.task.deadline));
            return null;
        }
        if (!v.on) return null;
        const changed = v.deadline !== st.initial.deadline || v.mode !== st.initial.mode;
        if (changed && !isPro()) return t('Deadlines need Pro. Existing deadlines keep working and can be removed.');
        if (prefix === 'create' && window.TaskitatorRecurrenceUI?.createConfig?.()) return t('Repeating tasks can\'t have a deadline. Turn off the repeat or the deadline.');
        if (!D().validDay(v.deadline)) return t('Choose the deadline date.');
        if (v.deadline !== st.initial.deadline && v.deadline < now) return t('A deadline can\'t be in the past.');
        if (st.limit && v.deadline > st.limit) return tf('A subtask\'s deadline can\'t be later than its parent\'s deadline ({0}).', fmt(st.limit));
        const due = p.due?.value || now;
        if (due > v.deadline) return t('The planned day must be on or before the deadline.');
        if (v.mode === 'hard' && !ctx.audited) return t('A Hard deadline needs an AI audit on the task. Turn on the AI lock or choose Normal.');
        if (st.initial.mode === 'hard' && v.mode !== 'hard') return t('A Hard deadline can\'t be turned back to Normal.');
        if (prefix === 'edit' && st.task) {
            const kids = tasks().filter(k => k && k.status !== 'trash' && D().has(k) && D().limitOf(D().index(tasks()), k)?.id === st.task.id && k.deadline > v.deadline);
            if (kids.length) return tf('This deadline would end before the deadline of the subtask "{0}". Move that subtask\'s deadline first.', kids[0].title || '');
        }
        return null;
    }
    // After the rest of the panel is written into the task: store the deadline (or remove it) and keep the planned day inside it.
    function apply(prefix, task) {
        const p = parts(prefix), st = state[prefix];
        if (!p || !st || st.hidden || !task || !D()) return;
        const now = today();
        if (st.frozen) {
            if (D().has(task) && p.due && p.due.value && D().fits(task, p.due.value, now)) task.due_date = p.due.value;
            return;
        }
        const v = value(p);
        if (!v.on) { delete task.deadline; delete task.deadline_mode; return; }
        if (!isPro() && (v.deadline !== st.initial.deadline || v.mode !== st.initial.mode)) return;
        task.deadline = v.deadline; task.deadline_mode = v.mode;
        delete task.early_date; // a deadline already allows any earlier day
        let due = D().validDay(p.due?.value) ? p.due.value : now;
        if (due < now) due = now;
        if (due > v.deadline) due = v.deadline;
        task.due_date = due;
    }

    // Task row badge (own deadline only). Inherited deadlines show on the parent.
    function badge(task, day) {
        if (!D()?.has(task)) return null;
        const late = task.status === 'active' && task.deadline < day, hard = D().hard(task);
        const b = el('span', 'ai-badge dl-badge' + (late ? ' is-late' : '') + (hard ? ' is-hard' : ''));
        b.append(icon(hard ? 'flame' : 'timer'), document.createTextNode(' ' + (late ? tf('Deadline passed {0}', fmt(task.deadline)) : hard ? tf('Hard deadline {0}', fmt(task.deadline)) : tf('Deadline {0}', fmt(task.deadline)))));
        b.title = late ? t('Overdue since the deadline.') : t('Any day up to the deadline. Unfinished, it moves to the next day.');
        return b;
    }
    // Today: a late Hard deadline finished today keeps the phone locked until the day ends.
    function banner(list, day, anchor) {
        let bar = document.getElementById('deadlinePenaltyBar');
        const late = D()?.penaltyTasks(list, day) || [];
        if (!late.length) { if (bar) bar.hidden = true; return; }
        if (!bar) {
            if (!anchor?.parentNode) return;
            bar = el('div', 'dl-penalty'); bar.id = 'deadlinePenaltyBar'; bar.setAttribute('role', 'status');
            anchor.parentNode.insertBefore(bar, anchor);
        }
        bar.hidden = false; bar.textContent = '';
        bar.append(icon('flame'), el('span', '', late.length === 1 ? tf('Hard deadline missed: "{0}" was finished late, so your phone stays locked until today ends.', late[0].title || '') : tf('Hard deadlines missed: {0} tasks were finished late, so your phone stays locked until today ends.', String(late.length))));
    }
    window.TaskitatorDeadlineUI = { setup, check, apply, badge, banner, fmt };
})();
