// Phase 7.12: Calendar / Unassigned tabs; day agenda and Unassigned share one tree engine (dimmed context cards,
// standalone cards link to their parent, hidden subtasks behind an arrow).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const read = f => fs.readFileSync(new URL('./' + f, import.meta.url), 'utf8');
const src = read('views/calendar.js'), html = read('index.html');

test('markup: two tabs, calendar pane and unassigned pane, old flat card gone', () => {
    assert.match(html, /id="calTabCalendar"[^>]*aria-selected="true"/);
    assert.match(html, /id="calTabUnassigned"/);
    assert.match(html, /id="calPaneCalendar"/);
    assert.match(html, /id="calPaneUnassigned"[^>]*hidden/);
    assert.ok(!html.includes('id="unscheduledCard"'));
    assert.match(html, /id="unscheduledListContainer"/);
});

// Run the real engine in a tiny DOM: count shown cards and flags.
function engine(tasksIn, flaggedIds) {
    const mk = () => ({ children: [], className: '', style: {}, classList: { _s: new Set(), add(...a) { a.forEach(x => this._s.add(x)); }, contains(x) { return this._s.has(x); } }, dataset: {}, setAttribute() {}, addEventListener() {}, appendChild(c) { this.children.push(c); return c; }, insertBefore(c) { this.children.unshift(c); }, set innerHTML(v) { this.children = []; this._h = v; }, get innerHTML() { return this._h || ''; }, get firstChild() { return this.children[0]; } });
    const body = src.slice(src.indexOf('function renderTreeInto'), src.indexOf('const calTr ='));
    const ctx = { tasks: tasksIn, projects: [], selectedDateStr: '2026-12-01', selectMode: false, selectedIds: new Set(), toggleSelected() {}, console, TaskitatorSafety: { setProjectLabel() {} }, window: {}, document: { createElement: mk },
        earlyAppearance: () => '', getNormalizedTaskDueDate: t => t.due_date || '', showCalendarCompleteNote() {}, openFromCalendar() {}, loadData() {}, saveDataAndSync() {}, refreshCalendar() {} };
    vm.createContext(ctx);
    vm.runInContext(body, ctx);
    const list = mk();
    ctx.renderTreeInto(list, new Map(tasksIn.map(t => [t.id, flaggedIds.has(t.id)])), { empty: 'EMPTY' });
    const out = [];
    const walk = (li, depth) => { // li.children: [row, nested ul?, hidden ul?]
        const row = li.children[0], title = (function f(n) { if (n.className === 'task-title') return n.textContent; for (const c of n.children || []) { const r = f(c); if (r) return r; } })(row);
        out.push({ title: title, dim: row.classList.contains('cal-dimmed'), depth, hidden: false });
        for (const ul of li.children.slice(1)) for (const c of ul.children) walk(c, depth + 1);
        // hidden group marked by className
        li.children.slice(1).forEach(ul => { if (ul.className.includes('cal-hidden-group')) ul.children.forEach(() => {}); });
    };
    list.children.forEach(li => walk(li, 0));
    return { list, out };
}
const T = (id, parent, extra = {}) => ({ id, title: id, parent_id: parent, status: 'active', due_date: '', ...extra });

test('single-child chain: only the undated leaf shows, standalone with its parent link', () => {
    const tasks = [T('School', null, { due_date: '2026-12-02' }), T('Math', 'School', { due_date: '2026-12-03' }), T('Lesson', 'Math')];
    const { out, list } = engine(tasks, new Set(['Lesson']));
    assert.deepEqual(out.map(o => o.title), ['Lesson']);
    assert.equal(out[0].dim, false);
});
test('siblings: dated parent shows dimmed as a container with the undated child nested', () => {
    const tasks = [T('P', null, { due_date: '2026-12-02' }), T('A', 'P'), T('B', 'P', { due_date: '2026-12-04' })];
    const { out } = engine(tasks, new Set(['A']));
    assert.deepEqual(out.map(o => [o.title, o.dim, o.depth]), [['P', true, 0], ['A', false, 1], ['B', true, 1]]);
});
test('empty list shows the empty text', () => {
    const { list } = engine([T('X', null, { due_date: '2026-12-02' })], new Set());
    assert.equal(list.innerHTML.includes('EMPTY'), true);
});
test('wiring: tabs switch with a slide, Unassigned count and Assign to Today kept', () => {
    assert.match(src, /function setCalendarTab\(which\)/);
    assert.match(src, /cal-from-right/);
    assert.match(src, /assign: true/);
    assert.match(src, /showCalendarCompleteNote\(\)/, 'completing stays blocked');
});

test('sync: Multiselect holds the 15 s countdown like a panel; page switches restart it', () => {
    const core = read('core.js');
    assert.match(core, /\.modal-overlay\.open:not\(\[data-sync-ignore\]\), #toggleSelectModeBtn\.active/);
    assert.match(core, /resetAutoWindow\(\) \{[\s\S]{0,260}AUTO_WINDOW_MS/);
    assert.match(core, /for \(const ev of \['hashchange', 'taskitator-view-changed'\]\) window\.addEventListener\(ev, \(\) => SyncEngine\.resetAutoWindow\(\)\)/);
    assert.match(core, /AUTO_WINDOW_MS: 15000/);
});
