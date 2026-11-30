// Calendar view (moved out of components.html in Phase 3.0; runs inside the index.html shell).
// <<< MODULE_START: calendar.html >>>
(() => {
const TASKS_KEY = 'taskitator_tasks';
const PROJECTS_KEY = 'taskitator_projects';
const SETTINGS_KEY = 'taskitator_settings';

let tasks = [];
let projects = [];
let currentDate = new Date();
let selectedDateStr = new Date().toISOString().split('T')[0];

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
    if (raw === 'today') return new Date().toISOString().split('T')[0];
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

    const todayStr = new Date().toISOString().split('T')[0];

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

        // Phase 7.11: a "+" on each day (shown on hover, and always on the selected day) and double-click both create a task for that day.
        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'cal-cell-add';
        addBtn.textContent = '+';
        addBtn.setAttribute('aria-label', 'New task on ' + dateStr);
        addBtn.addEventListener('click', (e) => { e.stopPropagation(); selectedDateStr = dateStr; createFromCalendar(dateStr); });
        cell.appendChild(addBtn);
        cell.addEventListener('dblclick', () => { selectedDateStr = dateStr; createFromCalendar(dateStr); });

        cell.addEventListener('click', () => {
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
    const dateObj = new Date(dateParts[0], dateParts[1] - 1, dateParts[2]);
    const options = { weekday: 'long', year: 'numeric', month: 'short', day: 'numeric' };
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
    row.style.marginInlineStart = `${Math.min(depth, 8) * 20}px`;
    if (!isFlag) row.classList.add('muted-breadcrumb', 'cal-dimmed');

    const main = document.createElement('div');
    main.className = 'task-main';
    const checkBtn = document.createElement('button');
    checkBtn.className = 'check-circle';
    checkBtn.type = 'button';
    checkBtn.setAttribute('aria-label', 'Complete it from Today or General');
    // Phase 4.0: tasks are never completed from the calendar; the circle only explains where to go.
    checkBtn.addEventListener('click', (e) => { e.stopPropagation(); showCalendarCompleteNote(); });
    row.addEventListener('click', () => openFromCalendar(task.id));
    window.TaskitatorIcons?.decorateTask?.({ li, row, checkBtn, task, depth });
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
                current.due_date = new Date().toISOString().split('T')[0];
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
    currentDate = new Date();
    selectedDateStr = new Date().toISOString().split('T')[0];
    renderCalendar();
    renderAgenda();
});

function refreshCalendar() {
    loadData();
    renderCalendar();
    renderAgenda();
}
document.getElementById('calAddTaskBtn')?.addEventListener('click', () => createFromCalendar(selectedDateStr));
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
    
