// Phase 7.15: sleep weekdays, dump titles and extension, date sort, pull-from-tomorrow help, calendar tree and multiselect,
// early-date umbrella rule, Today context badges and the Today only filter.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { sleepWindow, sleepLockActive, sleepLockingPeriod, validSleepDays, sleepDays } from './worker.js';

const read = f => readFileSync(new URL(f, import.meta.url), 'utf8');
const app = read('./app.js'), html = read('./index.html'), css = read('./style.css'), core = read('./core.js');
const cal = read('./views/calendar.js'), sleepJs = read('./sleep.js'), worker = read('./worker.js'), sw = read('./sw.js');
await import('./dump-notes.js');
await import('./pro/early-bonus.js');
const Dump = globalThis.TaskitatorDumpNotes;
const Early = globalThis.TaskitatorEarly;

// ---- 1. Sleep Lock weekdays ------------------------------------------------------------------------------------------
// 2026-12-03 is a Thursday, 2026-12-04 a Friday (Riyadh = UTC+3).
const noFriday = { enabled: true, bedtime: '23:00', wake_time: '07:00', days: [0, 1, 2, 3, 4, 6] };
test('sleep: unticking Friday leaves Thursday night locked', () => {
    const thuNight = Date.parse('2026-12-03T20:30:00Z'); // Thu 23:30 Riyadh
    assert.equal(sleepWindow(noFriday, thuNight).day, '2026-12-03');
    assert.equal(sleepLockActive(noFriday, thuNight), true);
    assert.equal(sleepLockActive(noFriday, Date.parse('2026-12-04T03:00:00Z')), true, 'Fri 06:00 is still Thursday night');
});
test('sleep: an unticked Friday does not lock Friday night, and the next night is Saturday', () => {
    const friNight = Date.parse('2026-12-04T20:30:00Z'); // Fri 23:30 Riyadh
    assert.equal(sleepLockActive(noFriday, friNight), false);
    assert.equal(sleepLockActive(noFriday, Date.parse('2026-12-05T03:00:00Z')), false, 'Sat 06:00 is Friday night');
    assert.equal(sleepWindow(noFriday, friNight).day, '2026-12-05');
    assert.equal(sleepLockingPeriod(noFriday, friNight).locked, false);
});
test('sleep: one chosen weekday is still found up to a week ahead', () => {
    const w = sleepWindow({ ...noFriday, days: [3] }, Date.parse('2026-12-03T20:30:00Z'));
    assert.equal(w.day, '2026-12-09'); // next Wednesday
});
test('sleep: no list means every night; invalid lists are refused', () => {
    const all = { enabled: true, bedtime: '23:00', wake_time: '07:00' };
    assert.equal(sleepLockActive(all, Date.parse('2026-12-04T20:30:00Z')), true);
    assert.deepEqual(sleepDays(undefined), [0, 1, 2, 3, 4, 5, 6]);
    for (const bad of [[], [7], [1, 1], ['1'], [1.5], null, 'mon']) assert.equal(validSleepDays(bad), false, JSON.stringify(bad));
    assert.equal(validSleepDays([0, 6]), true);
});
test('sleep: the route accepts and stores days, and the form sends them', () => {
    assert.match(worker, /'enabled','bedtime','wake_time','revision','firm','today','days'/);
    assert.match(worker, /b\.days!==undefined&&!validSleepDays\(b\.days\)/);
    assert.match(worker, /days:\[\.\.\.\(b\.days===undefined\?sleepDays\(old\.days\):b\.days\)\]/);
    for (let d = 0; d < 7; d++) assert.match(html, new RegExp(`id="sleepDay${d}" data-day="${d}"`));
    assert.match(sleepJs, /JSON\.stringify\(\{enabled:enabled\.checked,bedtime:bed\.value,wake_time:wake\.value,revision,days\}\)/);
    assert.match(sleepJs, /Choose at least one night, or turn Sleep Lock off\./);
});

// ---- 2-3. Distraction Dump --------------------------------------------------------------------------------------------
test('dump: manual title wins, else the first 4 words; the model never writes titles', () => {
    assert.equal(Dump.titleFor({ title: '  Mine ', text: 'a b c d e' }), 'Mine');
    assert.equal(Dump.titleFor({ text: 'call the bank about the card' }), 'call the bank about');
    assert.equal(Dump.titleFor({ text: 'two words' }), 'two words');
    assert.equal(Dump.titleFor({ text: '   ' }), 'Untitled note');
    assert.doesNotMatch(app, /generate a concise, descriptive title/);
    assert.doesNotMatch(app, /Manual Title:/);
    assert.match(app, /title: TaskitatorDumpNotes\.titleFor\(byId\.get\(n\.id\)\)/);
});
test('dump: extend only when 12 hours or less remain, by 48 hours, as often as needed', () => {
    const H = 3600000, t0 = Date.parse('2026-12-01T00:00:00Z'), n = { id: 'a', text: 'x', created_at: t0 };
    assert.equal(Dump.canExtend(n, t0 + 35 * H), false, '13h left');
    assert.equal(Dump.extend(n, t0 + 35 * H), n);
    assert.equal(Dump.canExtend(n, t0 + 36 * H), true, 'exactly 12h left');
    const once = Dump.extend(n, t0 + 40 * H);
    assert.equal(once.expires_at, t0 + 96 * H);
    assert.equal(Dump.alive(once, t0 + 95 * H), true);
    assert.equal(Dump.canExtend(once, t0 + 50 * H), false);
    const twice = Dump.extend(once, t0 + 90 * H);
    assert.equal(twice.expires_at, t0 + 144 * H);
    assert.equal(Dump.canExtend(n, t0 + 49 * H), false, 'expired notes cannot be revived');
});
test('dump: garbage collection and the escrow list use the note expiry, with an Extend button', () => {
    assert.match(app, /notes\.filter\(n => TaskitatorDumpNotes\.alive\(n, now\)\)/);
    assert.match(app, /btn\.textContent = 'Extend 48h'/);
    assert.match(html, /src="dump-notes\.js"[\s\S]*src="app\.js/);
    assert.match(sw, /'\.\/dump-notes\.js'/);
});

// ---- 4-5. Sort by date, Pull from tomorrow ----------------------------------------------------------------------------
test('sort: a Date option sorts by due date, undated last, then priority', () => {
    assert.match(html, /data-sort-mode="date">Date \(earliest first\)/);
    assert.match(app, /if \(mode === 'date'\) \{/);
    assert.match(read('./parent-picker.js'), /\['priority', 'alpha', 'required', 'date'\]/);
});
test('pull from tomorrow: the dialog explains what moves, what changes and when a plan is locked', () => {
    assert.match(html, /<summary[^>]*>What exactly happens\?<\/summary>/);
    assert.match(html, /gets an early date of today/);
    assert.match(html, /It is not overdue and shows tomorrow as normal/);
});

// ---- 6-7. Calendar tree and multiselect -------------------------------------------------------------------------------
test('calendar: a collapsed tree is removed from layout for every group', () => {
    assert.match(css, /\.task-subtree\[hidden\] \{ display: none; \}/);
    assert.match(cal, /if \(subUl\) subUl\.hidden = !open;/);
});
test('calendar: multiselect works on dimmed rows and holds the sync countdown', () => {
    assert.match(cal, /else toggleSelected\(task\.id\)/);
    assert.doesNotMatch(cal, /pick\.disabled/);
    assert.match(core, /#toggleSelectModeBtn\.active, #calSelectBtn\.active/);
    assert.match(cal, /taskitator-view-changed[\s\S]{0,120}setSelectMode\(false\)/);
});
test('sync: the calendar select button holds the countdown and closing it restarts the window', () => {
    let selector = '';
    const doc = { querySelector: s => { selector = s; return s.includes('#calSelectBtn.active') ? {} : null; } };
    const start = core.indexOf('    editingPanelOpen() {'), end = core.indexOf('    resetAutoWindow() {');
    const ctx = { document: doc, result: null };
    vm.runInNewContext('const o={decisionOpen(){return false;},' + core.slice(start, end) + '\n};result=o.editingPanelOpen();', ctx);
    assert.equal(ctx.result, true);
    assert.match(selector, /#calSelectBtn\.active/);
});

// ---- 8-9. Early-date umbrella rule ------------------------------------------------------------------------------------
const today = '2026-12-04';
const fam = (...kids) => [{ id: 'p', status: 'active', due_date: '2026-12-20' }, ...kids.map((e, i) => ({ id: 'c' + i, parent_id: 'p', status: 'active', ...(e ? { early_date: e } : {}) }))];
test('early: two siblings on the same date put the parent early on that date', () => {
    const t = fam('2026-12-06', '2026-12-06', '2026-12-08');
    assert.equal(Early.rollup(t, today), 1);
    assert.equal(t[0].early_date, '2026-12-06');
    assert.equal(t[0].early_rollup, true);
});
test('early: the earliest shared date wins; unshared dates never move the parent', () => {
    const t = fam('2026-12-09', '2026-12-09', '2026-12-07', '2026-12-07', '2026-12-05');
    Early.rollup(t, today);
    assert.equal(t[0].early_date, '2026-12-07');
    const lone = fam('2026-12-05', '2026-12-06', '2026-12-07');
    assert.equal(Early.rollup(lone, today), 0);
    assert.equal(lone[0].early_date, undefined);
});
test('early: a rolled-up parent follows its children and clears when nothing is shared', () => {
    const t = fam('2026-12-06', '2026-12-06');
    Early.rollup(t, today);
    t[1].early_date = '2026-12-07'; t[2].early_date = '2026-12-07';
    Early.rollup(t, today);
    assert.equal(t[0].early_date, '2026-12-07');
    delete t[2].early_date;
    Early.rollup(t, today);
    assert.equal(t[0].early_date, undefined);
    assert.equal(t[0].early_rollup, undefined);
});
test('early: a manual parent date that is the same or earlier is kept; a later one is replaced', () => {
    const keep = fam('2026-12-08', '2026-12-08'); keep[0].early_date = '2026-12-05';
    Early.rollup(keep, today);
    assert.equal(keep[0].early_date, '2026-12-05');
    assert.equal(keep[0].early_rollup, undefined);
    const later = fam('2026-12-06', '2026-12-06'); later[0].early_date = '2026-12-10';
    Early.rollup(later, today);
    assert.equal(later[0].early_date, '2026-12-06');
});
test('early: the parent rule respects the normal early limits and reaches grandparents', () => {
    const due = fam('2026-12-06', '2026-12-06'); due[0].due_date = '2026-12-06';
    Early.rollup(due, today);
    assert.equal(due[0].early_date, undefined, 'early date must be before the parent due date');
    const deep = [{ id: 'g', status: 'active', due_date: '2026-12-30' }, { id: 'p1', parent_id: 'g', status: 'active' }, { id: 'p2', parent_id: 'g', status: 'active' },
        { id: 'a', parent_id: 'p1', status: 'active', early_date: '2026-12-06' }, { id: 'b', parent_id: 'p1', status: 'active', early_date: '2026-12-06' },
        { id: 'c', parent_id: 'p2', status: 'active', early_date: '2026-12-06' }, { id: 'd', parent_id: 'p2', status: 'active', early_date: '2026-12-06' }];
    Early.rollup(deep, today);
    assert.equal(deep[0].early_date, '2026-12-06');
    const past = fam('2026-12-01', '2026-12-01');
    Early.rollup(past, today);
    assert.equal(past[0].early_date, undefined, 'past dates are ignored');
});
test('early: manual set and clear drop the rollup marker; saves run the rule', () => {
    const t = fam('2026-12-06', '2026-12-06'); Early.rollup(t, today);
    Early.set(t, ['p'], '2026-12-05', today);
    assert.equal(t[0].early_rollup, undefined);
    Early.clear(t, ['p']);
    assert.equal(t[0].early_date, undefined);
    assert.match(app, /window\.TaskitatorEarly\?\.rollup\(snapshot\.tasks, getAppTodayStr\(\)\)/);
    assert.match(cal, /window\.TaskitatorEarly\.rollup\(tasks,/);
});
test('lone child: an early child shown alone on Today keeps the parent link (crumbs) to its parent', () => {
    assert.match(app, /crumbs\.className = 'today-path'/);
    assert.match(app, /openTaskDetailModal\(ancestor\.id\)/);
});

// ---- 10-11. Today context and Today only ------------------------------------------------------------------------------
const standingSrc = app.slice(app.indexOf('    const ISO_DAY ='), app.indexOf('    window.TaskitatorTodayStanding'));
const standing = (() => { const ctx = {}; vm.runInNewContext(standingSrc + '\nthis.f = todayStanding;', ctx); return ctx.f; })();
test('today: subtasks stand as today, later or unassigned', () => {
    assert.equal(standing({ due_date: '2026-12-04' }, today), 'today');
    assert.equal(standing({ due_date: '2026-12-01' }, today), 'today', 'overdue counts as today');
    assert.equal(standing({ due_date: 'today' }, today), 'today');
    assert.equal(standing({ due_date: '2026-12-09' }, today), 'later');
    assert.equal(standing({}, today), 'unassigned');
    assert.equal(standing({ due_date: '' }, today), 'unassigned');
});
test('today: subtasks not on today show their date or an Unassigned tag', () => {
    assert.match(app, /currentView === 'today' && depth > 0 && !task\.early_due/);
    assert.match(app, /standing === 'later' \? String\(task\.due_date\)\.trim\(\) : 'Unassigned'/);
});
test('today only: a filter option on Today, Include unassigned on by default', () => {
    assert.match(html, /id="filterTodaySection" class="filter-today-section" hidden/);
    assert.match(html, /id="filterTodayOnly"/);
    assert.match(html, /id="filterTodayUnassigned" checked disabled/);
    assert.match(app, /todayOnly: false, todayUnassigned: true/);
    assert.match(app, /if \(todayOnlyOn\) visibleChildren = visibleChildren\.filter\(c => keepOnToday\(c\)\)/);
    assert.match(app, /s === 'unassigned' && activeFilters\.todayUnassigned !== false/);
    assert.match(app, /draftFilters\.todayOnly = false;\n\s+draftFilters\.todayUnassigned = true;/);
});
