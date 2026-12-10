// Calendar view (moved out of components.html in Phase 3.0; runs inside the index.html shell).
// <<< MODULE_START: calendar.html >>>
(() => {
const TASKS_KEY = 'taskitator_tasks';
const PROJECTS_KEY = 'taskitator_projects';
const SETTINGS_KEY = 'taskitator_settings';

let tasks = [];
let projects = [];
// Phase 7.16: Riyadh time. "Today" is the app's logical day (the "new day begins at" setting), never the UTC date or the device's own day.
function calToday(ms = Date.now()) {
    let hour = 0;
    try { hour = JSON.parse(localStorage.getItem('taskitator_settings') || '{}').day_start_hour; } catch (e) { hour = 0; }
    return window.TaskitatorTime.day(ms, Number.parseInt(hour, 10));
}
// A Date whose local year, month and day are the given YYYY-MM-DD, so the month grid never depends on the device timezone.
function calDateOf(str) { const [y, m, d] = String(str).split('-').map(Number); return new Date(y, m - 1, d, 12); }
let currentDate = calDateOf(calToday());
let selectedDateStr = calToday();

// Phase 7.14: calendar multiselect. Off until the Select button turns it on. Keys are strings (task ids as data attributes).
let selectMode = false;
const selectedIds = new Set();
const BULK_PRIORITY_DEFAULTS = [
    { id: 'prio_high', name: 'High', rank: 1 },
    { id: 'prio_med', name: 'Medium', rank: 2 },
    { id: 'prio_low', name: 'Low', rank: 3 }
];

function isCalendarWorkspaceAllowed() {
    if (/[?&]view=(?:legal|compare|privacy|terms)(?:&|$)/i.test(window.location?.search || '')) return false;
    if (typeof window.TaskitatorAuth !== 'undefined') {
        return Boolean(window.TaskitatorAuth?.signedIn && localStorage.getItem('taskitator_local_owner') === window.TaskitatorAuth?.account?.user);
    }
    return true;
}

function loadData() {
    if (!isCalendarWorkspaceAllowed()) { tasks = []; projects = []; return; }
    try { tasks = JSON.parse(localStorage.getItem(TASKS_KEY) || '[]'); } catch (e) { tasks = []; }
    try { projects = JSON.parse(localStorage.getItem(PROJECTS_KEY) || '[]'); } catch (e) { projects = []; }
}

function saveDataAndSync() {
    // Phase 7.15: same early-date umbrella rule as the main save (bulk "early" can create shared dates).
    const Rec = window.TaskitatorRecurrence, st = (() => { try { return JSON.parse(localStorage.getItem('taskitator_settings') || '{}'); } catch (e) { return {}; } })();
    if (window.TaskitatorEarly && Rec) window.TaskitatorEarly.rollup(tasks, Rec.today(Date.now(), Number(st.day_start_hour) || 0));
    localStorage.setItem(TASKS_KEY, JSON.stringify(tasks));
    if (window.SyncEngine && typeof SyncEngine.markLocalModified === 'function') {
        SyncEngine.markLocalModified();
        SyncEngine.scheduleAutoPush();
    }
    window.dispatchEvent(new Event('taskitator-tasks-updated'));
}

function earlyAppearance(task) {
    const E = window.TaskitatorEarly; if (!E) return '';
    const today = TaskitatorRecurrence.today(Date.now(), Number(JSON.parse(localStorage.getItem('taskitator_settings') || '{}').day_start_hour) || 0);
    return E.appearance(E.index(tasks), task, today) || '';
}

function getNormalizedTaskDueDate(task) {
    const raw = String(task.due_date || '').trim().toLowerCase();
    if (!raw) return '';
    if (raw === 'today') return calToday();
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
    return '';
}

function isTaskRecurring(task) {
    return Boolean(task.recurring || task.recurrence || (task.tags && task.tags.includes('recurring')));
}

function renderCalendar() {
    if (!isCalendarWorkspaceAllowed()) return;
    const year = currentDate.getFullYear();
    const month = currentDate.getMonth();

    const monthNames = [
        'January', 'February', 'March', 'April', 'May', 'June',
        'July', 'August', 'September', 'October', 'November', 'December'
    ];

    document.getElementById('calendarMonthTitle').textContent = `${monthNames[month]} ${year}`;

    const grid = document.getElementById('calendarGridBody');
    grid.innerHTML = '';

    const firstDayIndex = new Date(year, month, 1).getDay();
    const offset = (firstDayIndex === 0 ? 6 : firstDayIndex - 1); // Monday start
    const daysInMonth = new Date(year, month + 1, 0).getDate();

    const todayStr = calToday();

    // Compute task date map
    const activeTasks = tasks.filter(t => t.status === 'active');
    const dayMetaMap = new Map();

    activeTasks.forEach(t => {
        const early = earlyAppearance(t);
        if (early) {
            if (!dayMetaMap.has(early)) dayMetaMap.set(early, { hasSolid: false, hasRing: false });
            dayMetaMap.get(early).hasEarly = true;
        }
        const d = getNormalizedTaskDueDate(t);
        if (!d) return;
        if (!dayMetaMap.has(d)) {
            dayMetaMap.set(d, { hasSolid: false, hasRing: false });
        }
        const meta = dayMetaMap.get(d);
        if (isTaskRecurring(t)) {
            meta.hasRing = true;
        } else {
            meta.hasSolid = true;
        }
    });

    // Empty lead cells
    for (let i = 0; i < offset; i++) {
        const emptyCell = document.createElement('div');
        emptyCell.className = 'calendar-cell empty';
        grid.appendChild(emptyCell);
    }

    // Month day cells
    for (let day = 1; day <= daysInMonth; day++) {
        const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const cell = document.createElement('div');
        cell.className = 'calendar-cell';

        if (dateStr === todayStr) cell.classList.add('today');
        if (dateStr === selectedDateStr) cell.classList.add('selected');

        const numberSpan = document.createElement('span');
        numberSpan.className = 'calendar-date-number';
        numberSpan.textContent = day;
        cell.appendChild(numberSpan);

        const dotsRow = document.createElement('div');
        dotsRow.className = 'calendar-dots-row';

        const meta = dayMetaMap.get(dateStr);
        if (meta) {
            if (meta.hasSolid) {
                const sDot = document.createElement('span');
                sDot.className = 'cal-dot-solid';
                dotsRow.appendChild(sDot);
            }
            if (meta.hasRing) {
                const rDot = document.createElement('span');
                rDot.className = 'cal-dot-ring';
                dotsRow.appendChild(rDot);
            }
            if (meta.hasEarly) {
                const eDot = document.createElement('span');
                eDot.className = 'cal-dot-early';
                dotsRow.appendChild(eDot);
            }
        }
        cell.appendChild(dotsRow);

        // Phase 7.13.1: the first press on a date only selects it; any further press on the selected date opens creation.
        cell.addEventListener('click', () => {
            if (selectedDateStr === dateStr) { createFromCalendar(dateStr); return; }
            selectedDateStr = dateStr;
            renderCalendar();
            renderAgenda();
        });

        grid.appendChild(cell);
    }
}

// Path-Preserving Tree Engine for Selected Date
function renderAgenda() {
    const list = document.getElementById('agendaListContainer');
    list.innerHTML = '';

    const dateParts = selectedDateStr.split('-');
    const dateObj = new Date(Date.UTC(dateParts[0], dateParts[1] - 1, dateParts[2], 12));
    const options = { weekday: 'long', year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' };
    document.getElementById('selectedDateHeading').textContent = (window.TaskitatorI18n?.date(dateObj, options) ?? dateObj.toLocaleDateString(undefined, options));

    const activeTasks = tasks.filter(t => t.status === 'active');
    const allChildrenMap = new Map();

    activeTasks.forEach(t => {
        const pId = t.parent_id || 'root';
        if (!allChildrenMap.has(pId)) allChildrenMap.set(pId, []);
        allChildrenMap.get(pId).push(t);
    });

    const matchMap = new Map();
    const descMatchMap = new Map();

    activeTasks.forEach(t => {
        const isMatch = getNormalizedTaskDueDate(t) === selectedDateStr || earlyAppearance(t) === selectedDateStr;
        matchMap.set(t.id, isMatch);
    });

    function checkDesc(nodeId) {
        if (descMatchMap.has(nodeId)) return descMatchMap.get(nodeId);
        const kids = allChildrenMap.get(nodeId) || [];
        let has = false;
        for (let k of kids) {
            if (matchMap.get(k.id) || checkDesc(k.id)) has = true;
        }
        descMatchMap.set(nodeId, has);
        return has;
    }
    activeTasks.forEach(t => checkDesc(t.id));

    const totalMatchingCount = activeTasks.filter(t => matchMap.get(t.id)).length;
    document.getElementById('agendaCountBadge').textContent = `${totalMatchingCount} task${totalMatchingCount === 1 ? '' : 's'}`;
    renderTreeInto(list, matchMap, { empty: 'No tasks assigned to this date.', showEarly: true });
    renderUnscheduledBacklog();
}

// Phase 7.12: one tree engine for the day agenda and the Unassigned tab.
// `flagged` marks the tasks that belong in the list (due that day / undated). Flagged tasks are shown normally; other tasks
// are dimmed (still fully clickable). A task is shown when it is flagged, or when it is a container of shown siblings.
// A shown task with no siblings is standalone (with a link to its parent); one with siblings nests under its parent.
// Children that are not shown sit in a collapsed, dimmed group behind an arrow.
function renderTreeInto(list, flagged, opts = {}) {
    list.innerHTML = '';
    opts.pane = opts.pane || 'cal';
    const active = tasks.filter(t => t.status === 'active');
    const byId = new Map(active.map(t => [t.id, t]));
    const parentOf = t => (t.parent_id && byId.has(t.parent_id)) ? t.parent_id : 'root';
    const kids = new Map();
    active.forEach(t => { const p = parentOf(t); if (!kids.has(p)) kids.set(p, []); kids.get(p).push(t); });
    const kidsOf = id => kids.get(id) || [];
    const hasSibs = t => kidsOf(parentOf(t)).length > 1;
    const memo = new Map();
    const shown = (t, guard = new Set()) => {
        if (memo.has(t.id)) return memo.get(t.id);
        if (guard.has(t.id)) return false;
        guard.add(t.id);
        const v = Boolean(flagged.get(t.id)) || kidsOf(t.id).some(c => hasSibs(c) && shown(c, guard));
        guard.delete(t.id);
        memo.set(t.id, v);
        return v;
    };
    const standalone = t => shown(t) && (parentOf(t) === 'root' || !hasSibs(t));
    const roots = active.filter(standalone);
    if (!roots.length) {
        list.innerHTML = `<li style="text-align: center; color: var(--text-muted); padding: 24px 0; font-size: 0.88rem;">${opts.empty || 'Nothing here.'}</li>`;
        return;
    }
    const seen = new Set();
    roots.forEach(t => list.appendChild(buildCard(t, 0, { flagged, kidsOf, hasSibs, shown, standalone, byId, parentOf, seen, opts }, true)));
}

// In-memory open/closed state per tab and task (cleared on reload by design).
const calOpen = new Map();
function buildCard(task, depth, cx, isTop) {
    const { flagged, kidsOf, hasSibs, shown, standalone, byId, parentOf, seen, opts } = cx;
    const li = document.createElement('li');
    li.className = 'task-node';
    if (seen.has(task.id)) return li;
    seen.add(task.id);

    const isFlag = Boolean(flagged.get(task.id));
    const row = document.createElement('div');
    row.className = 'task-row cal-row-openable';
    row.dataset.taskId = String(task.id);
    row.style.marginInlineStart = `${Math.min(depth, 8) * 20}px`;
    if (!isFlag) row.classList.add('cal-dimmed'); // dimmed rows are fully normal: no pointer-events block

    const main = document.createElement('div');
    main.className = 'task-main';
    const checkBtn = document.createElement('button');
    checkBtn.className = 'check-circle';
    checkBtn.type = 'button';
    checkBtn.setAttribute('aria-label', 'Complete it from Today or General');
    // Phase 4.0: tasks are never completed from the calendar; the circle only explains where to go.
    checkBtn.addEventListener('click', (e) => { e.stopPropagation(); if (selectMode) toggleSelected(task.id); else showCalendarCompleteNote(); });
    // Phase 7.14: in select mode a row toggles its selection. Phase 7.15: dimmed context rows can be selected too.
    row.addEventListener('click', () => { if (!selectMode) openFromCalendar(task.id); else toggleSelected(task.id); });
    window.TaskitatorIcons?.decorateTask?.({ li, row, checkBtn, task, depth });
    if (selectMode) {
        // Phase 7.16: identical to Today's row: a check-square that toggles, and row-selected on the node and the row.
        const on = selectedIds.has(String(task.id));
        checkBtn.className = 'check-square' + (on ? ' selected' : '');
        checkBtn.textContent = on ? '✓' : '';
        checkBtn.title = on ? 'Deselect task' : 'Select task';
        checkBtn.removeAttribute('aria-label');
        if (on) { row.classList.add('row-selected'); li.classList.add('row-selected'); }
        if (deleteMode && deleteBlock(task.id)) li.classList.add('batch-undeletable');
    }
    main.appendChild(checkBtn);

    const titleSpan = document.createElement('span');
    titleSpan.className = 'task-title';
    titleSpan.textContent = task.title;
    main.appendChild(titleSpan);

    if (opts.showEarly && isFlag && earlyAppearance(task) === selectedDateStr && getNormalizedTaskDueDate(task) !== selectedDateStr) {
        const earlyBadge = document.createElement('span');
        earlyBadge.className = 'bonus-badge early-badge';
        earlyBadge.textContent = 'Early · due ' + getNormalizedTaskDueDate(task);
        main.appendChild(earlyBadge);
    }
    const proj = projects.find(p => p.id === (task.project_id || 'inbox'));
    if (proj && proj.id !== 'inbox') {
        const pBadge = document.createElement('span');
        pBadge.className = 'project-badge-chip';
        pBadge.style.borderColor = proj.color;
        pBadge.style.color = proj.color;
        TaskitatorSafety.setProjectLabel(pBadge, proj);
        main.appendChild(pBadge);
    }
    // A shown task with no siblings stands alone, so it links to its parent.
    const pid = parentOf(task);
    if (isTop && pid !== 'root') {
        const link = document.createElement('button');
        link.type = 'button';
        link.className = 'cal-parent-link';
        link.textContent = '↰ ' + (byId.get(pid)?.title || '');
        link.title = 'Open parent';
        link.addEventListener('click', (e) => { e.stopPropagation(); openFromCalendar(pid); });
        main.appendChild(link);
    }
    row.appendChild(main);

    if (opts.assign && isFlag && !getNormalizedTaskDueDate(task)) {
        const assignBtn = document.createElement('button');
        assignBtn.className = 'icon-btn';
        assignBtn.style.cssText = 'padding:2px 8px;font-size:0.75rem;';
        assignBtn.textContent = 'Assign to Today';
        assignBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            loadData();
            const current = tasks.find(item => item.id === task.id && item.status === 'active');
            if (current && !getNormalizedTaskDueDate(current)) {
                current.due_date = calToday();
                saveDataAndSync();
            }
            refreshCalendar();
        });
        row.appendChild(assignBtn);
    }

    // Phase 7.13: every task with children has its own free toggle. Open/closed state is per task, per tab, and lives in memory only (a reload resets it).
    // Shown (nested) children start open; the other children start closed. Every child stays reachable either way.
    const kids = kidsOf(task.id);
    const nested = kids.filter(k => hasSibs(k) && shown(k));
    const hidden = kids.filter(k => !nested.includes(k) && !standalone(k));
    const stateKey = (opts.pane || 'cal') + ':' + task.id;
    let subUl = null, hiddenUl = null;
    if (kids.length) {
        const arrow = document.createElement('button');
        arrow.type = 'button';
        arrow.className = 'cal-arrow';
        arrow.setAttribute('aria-label', 'Show or hide subtasks');
        const isOpen = () => calOpen.has(stateKey) ? calOpen.get(stateKey) : nested.length > 0;
        const apply = () => {
            const open = isOpen();
            if (subUl) subUl.hidden = !open;
            if (hiddenUl) hiddenUl.hidden = !open;
            arrow.textContent = open ? '\u25BE' : '\u25B8';
            arrow.setAttribute('aria-expanded', String(open));
        };
        arrow.addEventListener('click', (e) => { e.stopPropagation(); calOpen.set(stateKey, !isOpen()); apply(); });
        row.insertBefore(arrow, row.firstChild);
        li.appendChild(row);
        if (nested.length) {
            subUl = document.createElement('ul');
            subUl.className = 'task-subtree';
            nested.forEach(k => subUl.appendChild(buildCard(k, depth + 1, cx, false)));
            li.appendChild(subUl);
        }
        if (hidden.length) {
            hiddenUl = document.createElement('ul');
            hiddenUl.className = 'task-subtree cal-hidden-group';
            hidden.forEach(k => hiddenUl.appendChild(buildCard(k, depth + 1, cx, false)));
            li.appendChild(hiddenUl);
        }
        apply();
        return li;
    }
    li.appendChild(row);
    return li;
}

const calTr = (k, v) => window.TaskitatorI18n?.t ? window.TaskitatorI18n.t(k, v) : k;
function showCalendarCompleteNote() {
    const note = document.getElementById('calendarCompleteNote');
    if (!note) return;
    const text = note.querySelector('[data-cal-note-text]');
    if (text) text.textContent = calTr('Tasks can\u2019t be completed from the calendar. Complete it from Today or General.');
    note.hidden = false;
    window.TaskitatorFX?.deny?.();
}
// Phase 7.11: opens the normal create form (all fields, subtasks, NLP) with the due date set to the chosen day.
function createFromCalendar(dateStr) {
    if (!window.TaskitatorApp?.openTaskCreationModal) return;
    TaskitatorApp.loadStorage?.();
    TaskitatorApp.openTaskCreationModal(null, 'Create New Task');
    const due = document.getElementById('taskDueDateInput');
    if (due && /^\d{4}-\d{2}-\d{2}$/.test(dateStr || '')) { due.value = dateStr; due.dispatchEvent(new Event('change', { bubbles: true })); }
}
function openFromCalendar(taskId) {
    loadData();
    if (!tasks.some(t => t.id === taskId && t.status !== 'trash')) { refreshCalendar(); return; }
    if (!window.TaskitatorApp?.openTaskDetailModal) return;
    TaskitatorApp.loadStorage?.();
    TaskitatorApp.openTaskDetailModal(taskId, refreshCalendar, { origin: 'calendar' });
}

function renderUnscheduledBacklog() {
    const list = document.getElementById('unscheduledListContainer');
    if (!list) return;
    const active = tasks.filter(t => t.status === 'active');
    const flagged = new Map(active.map(t => [t.id, !getNormalizedTaskDueDate(t)]));
    document.getElementById('unscheduledCountBadge').textContent = active.filter(t => flagged.get(t.id)).length;
    renderTreeInto(list, flagged, { empty: 'No unscheduled tasks.', assign: true, pane: 'un' });
}

// Phase 7.12: Calendar / Unassigned tabs (same tab look as Plans / Drafts, with a short slide).
function setCalendarTab(which) {
    const cal = document.getElementById('calPaneCalendar'), un = document.getElementById('calPaneUnassigned');
    const tc = document.getElementById('calTabCalendar'), tu = document.getElementById('calTabUnassigned');
    if (!cal || !un) return;
    const toUn = which === 'unassigned';
    const was = un.hidden ? 'calendar' : 'unassigned';
    if (was === which) return;
    const show = toUn ? un : cal, hide = toUn ? cal : un;
    hide.hidden = true;
    show.classList.remove('cal-from-left', 'cal-from-right');
    show.hidden = false;
    show.classList.add(toUn ? 'cal-from-right' : 'cal-from-left');
    tc.setAttribute('aria-selected', String(!toUn));
    tu.setAttribute('aria-selected', String(toUn));
    if (toUn) renderUnscheduledBacklog();
}
document.getElementById('calTabCalendar')?.addEventListener('click', () => setCalendarTab('calendar'));
document.getElementById('calTabUnassigned')?.addEventListener('click', () => setCalendarTab('unassigned'));

// Navigation Events
document.getElementById('prevMonthBtn').addEventListener('click', () => {
    currentDate.setMonth(currentDate.getMonth() - 1);
    renderCalendar();
});

document.getElementById('nextMonthBtn').addEventListener('click', () => {
    currentDate.setMonth(currentDate.getMonth() + 1);
    renderCalendar();
});

document.getElementById('todayJumpBtn').addEventListener('click', () => {
    currentDate = calDateOf(calToday());
    selectedDateStr = calToday();
    renderCalendar();
    renderAgenda();
});

function refreshCalendar() {
    loadData();
    renderCalendar();
    renderAgenda();
    updateBulkBar();
}
document.getElementById('calRefreshBtn')?.addEventListener('click', refreshCalendar);
document.getElementById('calAddTaskBtn')?.addEventListener('click', () => createFromCalendar(selectedDateStr));

// ---- Phase 7.16: calendar multiselect = a copy of Today's multiselect ----------------------------------------------
// The bar and the five batch dialogs are cloned from Today's markup, so the UI is identical. Only what the calendar
// cannot reach is removed (batch review). Bulk rules come from bulk-actions.js, the same guards the Today bar uses.
let deleteMode = false;
const calBar = () => document.getElementById('calBatchBar');
const deleteBlock = id => window.TaskitatorSafety?.deletionError(tasks, id, Boolean(window.TaskitatorEngine?.EmergencyManager?.isBypassActive?.())) || null;
function cloneById(srcId, dstId) {
    const src = document.getElementById(srcId);
    if (!src || document.getElementById(dstId)) return document.getElementById(dstId);
    const c = src.cloneNode(true);
    c.id = dstId;
    c.querySelectorAll('[id]').forEach(el => { el.id = 'cal-' + el.id; });
    c.querySelectorAll('[aria-controls]').forEach(el => el.setAttribute('aria-controls', 'cal-' + el.getAttribute('aria-controls')));
    c.querySelectorAll('[for]').forEach(el => el.setAttribute('for', 'cal-' + el.getAttribute('for')));
    document.body.appendChild(c);
    return c;
}
const calEl = id => document.getElementById('cal-' + id);
let calBuilt = false;
function buildBatchUi() {
    if (calBuilt) return;
    if (!document.getElementById('batchActionBar')) return;
    calBuilt = true;
    cloneById('batchActionBar', 'calBatchBar');
    ['batchTagsModal', 'batchPriorityModal', 'batchDueDateModal', 'batchBonusModal', 'batchStatusModal'].forEach(id => cloneById(id, 'cal-' + id));
    // Not reachable from the calendar: batch review.
    calEl('batchReviewSelectedBtn')?.remove();
    calBar()?.querySelector('.batch-cost-warning')?.remove();
    wireBatchUi();
}
function setSelectMode(on) {
    selectMode = Boolean(on);
    deleteMode = false;
    selectedIds.clear();
    buildBatchUi();
    const btn = document.getElementById('calSelectBtn');
    if (btn) { btn.setAttribute('aria-pressed', String(selectMode)); btn.classList.toggle('active', selectMode); }
    updateBulkBar();
    refreshCalendar();
}
function setDeleteMode(on) {
    deleteMode = Boolean(on) && selectMode;
    if (deleteMode) for (const id of [...selectedIds]) if (deleteBlock(id)) selectedIds.delete(id);
    updateBulkBar();
    refreshCalendar();
}
function visibleSelectableIds() {
    return [...document.querySelectorAll('.task-row[data-task-id]')]
        .filter(r => !r.closest('[hidden]') && !(deleteMode && deleteBlock(r.dataset.taskId)))
        .map(r => r.dataset.taskId);
}
function toggleSelected(id) {
    const key = String(id);
    if (selectedIds.has(key)) selectedIds.delete(key);
    else {
        const blocked = deleteMode ? deleteBlock(key) : null;
        if (blocked) { window.TaskitatorNotify?.(blocked); return; }
        selectedIds.add(key);
    }
    updateBulkBar();
    refreshCalendar();
}
function toggleSelectAllVisible() {
    const visible = visibleSelectableIds();
    const allOn = visible.length > 0 && visible.every(id => selectedIds.has(id));
    visible.forEach(id => (allOn ? selectedIds.delete(id) : selectedIds.add(id)));
    updateBulkBar();
    refreshCalendar();
}
function bulkPriorities() {
    try {
        const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
        if (Array.isArray(s.custom_priorities) && s.custom_priorities.length) return s.custom_priorities;
    } catch (e) { /* fall through to defaults */ }
    return BULK_PRIORITY_DEFAULTS;
}
function updateBulkBar() {
    const bar = calBar();
    if (!bar) return;
    bar.classList.toggle('open', selectMode);
    bar.classList.toggle('delete-mode', deleteMode);
    const label = calEl('batchSelectedCountLabel');
    if (label) label.textContent = selectMode ? (deleteMode ? `${selectedIds.size} to delete` : `${selectedIds.size} Selected`) : '0 Selected';
    const visible = visibleSelectableIds();
    const all = calEl('batchSelectAllBtn');
    if (all) all.textContent = visible.length && visible.every(id => selectedIds.has(id)) ? 'Deselect all' : 'Select all';
    const ad = calEl('batchApplyDeleteBtn');
    if (ad) { ad.disabled = selectedIds.size === 0; ad.textContent = `Apply · delete ${selectedIds.size}`; }
    let st = {}; try { st = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') || {}; } catch (e) { st = {}; }
    const sb = calEl('batchOpenStatusBtn');
    if (sb) sb.hidden = !(window.TaskitatorStatusCount && window.TaskitatorStatusCount.mode(st) === 'normal' && st.status_bulk === true);
    const resize = () => document.documentElement.style.setProperty('--batch-clearance', bar.classList.contains('open') ? (Math.ceil(bar.getBoundingClientRect().height) + 32) + 'px' : '0px');
    requestAnimationFrame(resize);
}
function bulkContext() {
    // Reads the `tasks` that runBulk already loaded. Reloading here would swap the array out from under the caller.
    let settings = {};
    try { settings = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') || {}; } catch (e) { settings = {}; }
    const SC = window.TaskitatorStatusCount;
    const today = TaskitatorRecurrence.today(Date.now(), Number(settings.day_start_hour) || 0);
    const bypass = Boolean(window.TaskitatorEngine?.EmergencyManager?.isBypassActive?.());
    const byId = new Map(tasks.map(t => [t.id, t]));
    const bonus = SC ? SC.bonusIds(tasks) : new Set();
    const pending = Boolean(!bypass && SC && SC.pending(tasks, today, settings));
    const shieldedAncestor = id => {
        let cur = byId.get(id);
        const seen = new Set();
        while (cur && cur.parent_id) {
            if (seen.has(cur.id)) break;
            seen.add(cur.id);
            const parent = byId.get(cur.parent_id);
            if (!parent) break;
            if (parent.strict_prerequisites) return parent;
            cur = parent;
        }
        return null;
    };
    return {
        today, bypass,
        deletionError: id => window.TaskitatorSafety?.deletionError(tasks, id, bypass) || null,
        onTrash: id => window.ExemplarStore?.deleteExemplar?.(id),
        deadline: window.TaskitatorDeadline,
        early: window.TaskitatorEarly,
        shieldedAncestor,
        stopsCounting: t => pending && SC.dueNow(byId, t, today) && SC.counts(byId, t, settings, bonus) && !SC.counts(byId, { ...t, is_bonus: true }, settings, new Set([t.id])),
        isBonusTask: t => bonus.has(t.id),
        statusLimited: Boolean(SC && SC.mode(settings) === 'limited'),
        statusLocked: pending,
        statusCurrent: t => (bonus.has(t.id) ? (typeof t.status_count === 'boolean' ? t.status_count : SC.bonusCount(settings)) : SC.effective(byId, t)),
        dueNow: t => SC.dueNow(byId, t, today),
    };
}
// Runs one bulk operation on the selection, closes the dialog and, like Today, keeps select mode on with an empty selection.
function runBulk(op, value, modalId) {
    const B = window.TaskitatorBulk;
    loadData();
    const ids = tasks.filter(t => selectedIds.has(String(t.id))).map(t => t.id);
    if (!B || !ids.length) { window.TaskitatorNotify?.('Please select at least one task first.'); return; }
    let result;
    try { result = B.apply(tasks, ids, op, value, bulkContext()); }
    catch (err) { window.TaskitatorNotify?.(err.message); return; }
    if (result.changed) saveDataAndSync();
    if (modalId) document.getElementById(modalId)?.classList.remove('open');
    selectedIds.clear();
    updateBulkBar();
    refreshCalendar();
    renderUnscheduledBacklog();
    const parts = [`${result.changed} updated.`];
    if (result.skipped.length) parts.push(`${result.skipped.length} skipped: ${result.skipped.slice(0, 3).map(x => `"${x.title}" (${x.reason})`).join('; ')}`);
    window.TaskitatorNotify?.(parts.join(' '));
}
async function applyBulkDelete() {
    const chosen = [...selectedIds];
    if (!chosen.length) { window.TaskitatorNotify?.('Select at least one task to delete.'); return; }
    const ok = await window.TaskitatorConfirm({
        title: `Delete ${chosen.length} task${chosen.length === 1 ? '' : 's'}?`,
        message: `${chosen.length === 1 ? 'This task' : 'These tasks'} and all subtasks will move to Trash.`,
        confirmLabel: 'Delete', tone: 'danger'
    });
    if (!ok) return;
    const B = window.TaskitatorBulk;
    loadData();
    const ids = tasks.filter(t => selectedIds.has(String(t.id))).map(t => t.id);
    const result = B.apply(tasks, ids, 'delete', null, bulkContext());
    if (result.changed) saveDataAndSync();
    selectedIds.clear();
    deleteMode = false;
    updateBulkBar();
    refreshCalendar();
    renderUnscheduledBacklog();
    window.TaskitatorNotify?.(result.skipped.length ? `Moved ${result.changed} task${result.changed === 1 ? '' : 's'} to Trash. ${result.skipped.length} could not be deleted.` : `Moved ${result.changed} task${result.changed === 1 ? '' : 's'} to Trash.`);
}
function wireBatchUi() {
    const need = () => { if (!selectedIds.size) { window.TaskitatorNotify?.('Please select at least one task first.'); return false; } return true; };
    const open = id => document.getElementById(id)?.classList.add('open');
    const close = id => document.getElementById(id)?.classList.remove('open');
    calEl('batchSelectAllBtn')?.addEventListener('click', toggleSelectAllVisible);
    calEl('batchCancelBtn')?.addEventListener('click', () => { if (deleteMode) setDeleteMode(false); else setSelectMode(false); });
    calEl('batchDeleteBtn')?.addEventListener('click', () => setDeleteMode(true));
    calEl('batchApplyDeleteBtn')?.addEventListener('click', applyBulkDelete);
    // Tags
    const tagSet = new Set();
    const paintTags = () => {
        const box = calEl('batchTagCloud'); if (!box) return;
        box.replaceChildren();
        let tags = ['study', 'work', 'personal'];
        try { const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'); if (Array.isArray(s.custom_tags)) tags = s.custom_tags; } catch (e) { /* defaults */ }
        tags.forEach(tag => {
            const pill = document.createElement('span');
            pill.className = 'tag-select-pill' + (tagSet.has(tag) ? ' selected' : '');
            pill.textContent = tag;
            pill.addEventListener('click', () => { if (tagSet.has(tag)) tagSet.delete(tag); else tagSet.add(tag); paintTags(); });
            box.appendChild(pill);
        });
    };
    calEl('batchOpenTagsBtn')?.addEventListener('click', () => { if (!need()) return; tagSet.clear(); paintTags(); open('cal-batchTagsModal'); });
    calEl('closeBatchTagsBtn')?.addEventListener('click', () => close('cal-batchTagsModal'));
    calEl('applyBatchTagsBtn')?.addEventListener('click', () => runBulk('tags', [...tagSet], 'cal-batchTagsModal'));
    // Priority
    let prio = null;
    calEl('batchOpenPriorityBtn')?.addEventListener('click', () => {
        if (!need()) return;
        const list = bulkPriorities();
        prio = list.length ? list.reduce((a, b) => (b.rank > a.rank ? b : a)).id : null;
        const box = calEl('batchPriorityCloud');
        box.replaceChildren();
        list.forEach(p => {
            const pill = document.createElement('span');
            pill.className = 'priority-select-pill' + (prio === p.id ? ' selected' : '');
            const dot = document.createElement('span');
            dot.className = 'priority-color-dot';
            dot.style.backgroundColor = window.TaskitatorSafety?.cssColor ? window.TaskitatorSafety.cssColor(p.color) : p.color;
            pill.append(dot, ' ' + p.name);
            if (prio === p.id) pill.style.color = dot.style.backgroundColor;
            pill.addEventListener('click', () => { prio = p.id; box.querySelectorAll('.priority-select-pill').forEach(el => { el.classList.remove('selected'); el.style.color = ''; }); pill.classList.add('selected'); pill.style.color = dot.style.backgroundColor; });
            box.appendChild(pill);
        });
        open('cal-batchPriorityModal');
    });
    calEl('closeBatchPriorityBtn')?.addEventListener('click', () => close('cal-batchPriorityModal'));
    calEl('applyBatchPriorityBtn')?.addEventListener('click', () => { if (!prio) { window.TaskitatorNotify?.('Choose a priority.'); return; } runBulk('priority', prio, 'cal-batchPriorityModal'); });
    // Due date / early date
    calEl('batchOpenDueDateBtn')?.addEventListener('click', () => {
        if (!need()) return;
        const dueIn = calEl('batchDueDateInput'); if (dueIn) dueIn.value = calToday();
        const early = calEl('batchEarlyToggle'); if (early) { early.checked = false; early.disabled = false; }
        const note = calEl('batchEarlyNotice'); if (note) { note.style.display = 'none'; note.textContent = ''; }
        open('cal-batchDueDateModal');
    });
    calEl('closeBatchDueDateBtn')?.addEventListener('click', () => close('cal-batchDueDateModal'));
    calEl('batchEarlyHelpBtn')?.addEventListener('click', () => {
        const help = calEl('batchEarlyHelp'), btn = calEl('batchEarlyHelpBtn');
        if (!help) return;
        help.hidden = !help.hidden;
        btn.setAttribute('aria-expanded', String(!help.hidden));
    });
    calEl('applyBatchDueDateBtn')?.addEventListener('click', () => {
        const date = calEl('batchDueDateInput')?.value || '';
        runBulk(calEl('batchEarlyToggle')?.checked ? 'early' : 'due', date, 'cal-batchDueDateModal');
    });
    calEl('batchEarlyClearBtn')?.addEventListener('click', () => {
        loadData();
        const ids = tasks.filter(t => selectedIds.has(String(t.id))).map(t => t.id);
        const removed = window.TaskitatorEarly.clear(tasks, ids);
        if (removed) saveDataAndSync();
        close('cal-batchDueDateModal');
        selectedIds.clear(); updateBulkBar(); refreshCalendar(); renderUnscheduledBacklog();
        window.TaskitatorNotify?.(removed ? `${removed} early date(s) removed. Due dates are unchanged.` : 'None of the selected tasks had an early date.');
    });
    // Bonus and phone-lock counting
    calEl('batchOpenBonusBtn')?.addEventListener('click', () => { if (need()) open('cal-batchBonusModal'); });
    calEl('closeBatchBonusBtn')?.addEventListener('click', () => close('cal-batchBonusModal'));
    calEl('applyBatchBonusBtn')?.addEventListener('click', () => runBulk('bonus_on', null, 'cal-batchBonusModal'));
    calEl('applyBatchUnbonusBtn')?.addEventListener('click', () => runBulk('bonus_off', null, 'cal-batchBonusModal'));
    calEl('batchOpenStatusBtn')?.addEventListener('click', () => { if (need()) open('cal-batchStatusModal'); });
    calEl('closeBatchStatusBtn')?.addEventListener('click', () => close('cal-batchStatusModal'));
    calEl('applyBatchStatusOnBtn')?.addEventListener('click', () => runBulk('count_on', null, 'cal-batchStatusModal'));
    calEl('applyBatchStatusOffBtn')?.addEventListener('click', () => runBulk('count_off', null, 'cal-batchStatusModal'));
}
document.getElementById('calSelectBtn')?.addEventListener('click', () => setSelectMode(!selectMode));
// Changing month, day view or tab clears the selection, so the bar never acts on tasks the user can't see.
const clearSelectionOnNavigate = () => setTimeout(() => { if (selectMode && selectedIds.size) { selectedIds.clear(); refreshCalendar(); renderUnscheduledBacklog(); } }, 0);
for (const id of ['prevMonthBtn', 'nextMonthBtn', 'todayJumpBtn', 'calTabCalendar', 'calTabUnassigned']) document.getElementById(id)?.addEventListener('click', clearSelectionOnNavigate);
// Phase 7.15: multiselect holds the auto-sync countdown, so leaving the calendar closes it (and the countdown restarts).
window.addEventListener('taskitator-view-changed', () => { if (selectMode && window.TaskitatorShell?.current() !== 'calendar') setSelectMode(false); });
// Phase 7.11/7.13: a task created, edited or deleted while the calendar is showing refreshes the grid and agenda.
// Refreshes are batched into one frame-late run so they read the tasks after the other view has saved them.
let calRefreshTimer = null;
function scheduleCalendarRefresh() {
    if (window.TaskitatorShell?.current() !== 'calendar') return;
    clearTimeout(calRefreshTimer);
    calRefreshTimer = setTimeout(() => { if (window.TaskitatorShell?.current() === 'calendar') refreshCalendar(); }, 60);
}
for (const ev of ['taskitator-task-created', 'taskitator-tasks-updated']) window.addEventListener(ev, scheduleCalendarRefresh);
window.addEventListener('taskitator-synced', () => {
    if (window.TaskitatorShell?.current() === 'calendar') refreshCalendar();
});
document.getElementById('calendarCompleteNoteClose')?.addEventListener('click', () => { const n = document.getElementById('calendarCompleteNote'); if (n) n.hidden = true; });
window.renderCalendarView = refreshCalendar;
})();
// <<< MODULE_END: calendar.html >>>
    
