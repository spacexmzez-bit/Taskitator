// Phase 7.8: Deadlines (pro/deadline.js shared rules, the Worker freeze in TaskProtection.guardSync, the Pro gate,
// the phone-lock count and the server-owned Hard penalty day).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import './worker.js';
import { TaskProtection } from './pro-backend.js';

const read = f => fs.readFileSync(new URL('./' + f, import.meta.url), 'utf8');
const D = globalThis.TaskitatorDeadline, SC = globalThis.TaskitatorStatusCount;
const by = list => new Map(list.map(t => [t.id, t]));
const T = '2026-11-28';
const guardOf = (bypass = false, pro = true) => { const g = Object.create(TaskProtection.prototype); g.bypass = async () => bypass; g.proActive = async () => pro; return g; };
const realToday = () => D.logicalDay(Date.now(), {});

test('effective day: rolls to today until the deadline, then overdue from the deadline', () => {
    const t = { id: 'a', status: 'active', due_date: '2026-11-25', deadline: '2026-11-30' };
    assert.equal(D.due(by([t]), t, T), T, 'planned day passed: due today, not overdue');
    assert.equal(D.overdue(by([t]), t, T), false);
    assert.equal(D.due(by([t]), { ...t, due_date: '2026-11-29' }, T), '2026-11-29', 'a later planned day stays');
    assert.equal(D.due(by([t]), { ...t, due_date: '' }, T), T, 'no planned day: today');
    assert.equal(D.due(by([t]), { ...t, due_date: '2026-12-09' }, T), '2026-11-30', 'never past the deadline');
    const late = { ...t, deadline: '2026-11-27' };
    assert.equal(D.due(by([late]), late, T), '2026-11-27');
    assert.equal(D.overdue(by([late]), late, T), true, 'overdue only once the deadline passed');
    assert.equal(D.overdue(by([t]), t, '2026-11-30'), false, 'finishing on the deadline day is on time');
});

test('inheritance: undated subtasks follow the nearest dated ancestor; their own date or deadline breaks it', () => {
    const p = { id: 'p', status: 'active', due_date: '2026-11-20', deadline: '2026-12-05' };
    const kid = { id: 'k', parent_id: 'p', status: 'active' };
    const dated = { id: 'd', parent_id: 'p', status: 'active', due_date: '2026-11-26' };
    const own = { id: 'o', parent_id: 'p', status: 'active', due_date: '2026-11-29', deadline: '2026-12-01' };
    const m = by([p, kid, dated, own]);
    assert.equal(D.due(m, kid, T), T); assert.equal(D.range(m, kid).end, '2026-12-05');
    assert.equal(D.range(m, dated), null, 'its own date: the parent deadline does not apply');
    assert.equal(D.overdue(m, dated, T), true);
    assert.equal(D.range(m, own).end, '2026-12-01'); assert.equal(D.limitOf(m, own).id, 'p');
    assert.equal(D.range(m, { ...kid, id: 'h', deadline_mode: 'hard' }).mode, 'normal', 'Hard is never inherited');
});

test('roll writes today into unfinished deadlined tasks only', () => {
    const list = [
        { id: 'a', status: 'active', due_date: '2026-11-20', deadline: '2026-12-01' },
        { id: 'b', status: 'active', due_date: '2026-11-29', deadline: '2026-12-01' },
        { id: 'c', status: 'active', due_date: '2026-11-20', deadline: '2026-11-25' },
        { id: 'd', status: 'completed', due_date: '2026-11-20', deadline: '2026-12-01' },
        { id: 'e', status: 'active', due_date: '2026-11-20' }];
    assert.equal(D.roll(list, T), 1);
    assert.deepEqual(list.map(t => t.due_date), [T, '2026-11-29', '2026-11-20', '2026-11-20', '2026-11-20']);
});

test('phone lock: a planned future day does not count; a rolled or overdue deadline does; Hard penalty locks the finish day', () => {
    const s = { status_mode: 'harsh' };
    const future = [{ id: 'a', status: 'active', due_date: '2026-11-30', deadline: '2026-12-01' }];
    assert.equal(SC.unfinished(future, s, T), false);
    assert.equal(SC.unfinished([{ ...future[0], due_date: '2026-11-21' }], s, T), true, 'rolled to today');
    assert.equal(SC.unfinished([{ ...future[0], due_date: '2026-11-21', deadline: '2026-11-22' }], s, T), true, 'overdue');
    const done = [{ id: 'h', status: 'completed', ai_locked: true, due_date: '2026-11-20', deadline: '2026-11-20', deadline_mode: 'hard', deadline_penalty: T }];
    assert.equal(SC.unfinished(done, s, T), true, 'finished late: locked for the rest of that day');
    assert.equal(SC.unfinished(done, { status_mode: 'limited' }, T), true, 'in every mode');
    assert.equal(SC.unfinished(done, s, '2026-11-29'), false, 'free from the next logical day');
    assert.equal(SC.pending(done, T, s), true, 'settings stay locked too');
});

test('structural rules: scope, past, range, Hard needs AI, Hard is one-way, subtask limit', () => {
    const base = { id: 'a', status: 'active', title: 'A', due_date: '2026-11-29' };
    const codes = (prev, next) => D.guard({ tasks: prev }, { tasks: next }, T).map(r => r.id + ':' + r.code);
    assert.deepEqual(codes([base], [{ ...base, deadline: '2026-12-02', deadline_mode: 'normal' }]), []);
    assert.deepEqual(codes([base], [{ ...base, deadline: '2026-02-30' }]), ['a:DEADLINE_INVALID']);
    assert.deepEqual(codes([base], [{ ...base, deadline_mode: 'hard' }]), ['a:DEADLINE_INVALID']);
    assert.deepEqual(codes([base], [{ ...base, deadline: '2026-11-20' }]), ['a:DEADLINE_RANGE'], 'not in the past');
    assert.deepEqual(codes([base], [{ ...base, deadline: '2026-11-28', due_date: '2026-12-01' }]), ['a:DEADLINE_RANGE'], 'planned day after the deadline');
    assert.deepEqual(codes([base], [{ ...base, deadline: '2026-12-02', deadline_mode: 'hard' }]), ['a:DEADLINE_HARD']);
    assert.deepEqual(codes([base], [{ ...base, ai_locked: true, deadline: '2026-12-02', deadline_mode: 'hard' }]), [], 'AI lock in the same save');
    const hard = { ...base, ai_locked: true, deadline: '2026-12-02', deadline_mode: 'hard' };
    assert.deepEqual(codes([hard], [{ ...hard, deadline_mode: 'normal' }]), ['a:DEADLINE_HARD'], 'never back to Normal');
    for (const extra of [{ recurrence_series_id: 's' }, { study_plan_id: 'p' }, { early_date: '2026-11-28' }, { collab_link: { cid: 'x' } }])
        assert.deepEqual(codes([base], [{ ...base, ...extra, deadline: '2026-12-02' }]), ['a:DEADLINE_SCOPE'], JSON.stringify(extra));
    assert.deepEqual(codes([], [{ ...base, id: 'cbx_1_2', deadline: '2026-12-02' }]), ['cbx_1_2:DEADLINE_SCOPE']);
    const parent = { id: 'p', status: 'active', due_date: T, deadline: '2026-12-05' };
    const kid = { id: 'k', parent_id: 'p', status: 'active', due_date: T };
    assert.deepEqual(codes([parent, kid], [parent, { ...kid, deadline: '2026-12-09' }]), ['k:DEADLINE_RANGE'], 'subtask later than parent');
    const okKid = { ...kid, deadline: '2026-12-04' };
    assert.deepEqual(codes([parent, okKid], [{ ...parent, deadline: '2026-12-01' }, okKid]), ['p:DEADLINE_RANGE'], 'the changed side is rejected');
    const legacy = [{ ...base, deadline: '2026-11-01', due_date: '2026-11-01' }];
    assert.deepEqual(codes(legacy, legacy), [], 'unchanged tasks are never rejected');
});

test('Hard penalty day is server-owned', () => {
    const hard = { id: 'h', status: 'active', ai_locked: true, due_date: '2026-11-20', deadline: '2026-11-20', deadline_mode: 'hard' };
    const run = (prev, next, day) => { const s = { tasks: next }; D.stamp({ tasks: prev }, s, day); return s.tasks[0].deadline_penalty; };
    assert.equal(run([hard], [{ ...hard, status: 'completed' }], '2026-11-21'), '2026-11-21', 'finished late');
    assert.equal(run([hard], [{ ...hard, status: 'completed' }], '2026-11-20'), undefined, 'finished on the deadline day');
    assert.equal(run([hard], [{ ...hard, deadline_penalty: '2026-11-21' }], '2026-11-21'), undefined, 'a device can\'t set it');
    const done = { ...hard, status: 'completed', deadline_penalty: '2026-11-21' };
    assert.equal(run([done], [{ ...done, deadline_penalty: '2026-11-01' }], '2026-11-21'), '2026-11-21', 'or change it');
    assert.equal(run([{ ...hard, deadline_mode: 'normal' }], [{ ...hard, deadline_mode: 'normal', status: 'completed' }], '2026-11-25'), undefined, 'Normal: no penalty');
    const list = [{ ...hard }]; D.stampIds(list, ['h'], '2026-11-22'); assert.equal(list[0].deadline_penalty, '2026-11-22', 'AI proof completion');
});

test('AI-locked deadlined task: the planned day moves inside the deadline; the deadline itself is frozen', async () => {
    const day = realToday(), end = D.addDays(day, 10), g = guardOf();
    const t = { id: 'a', title: 'A', status: 'active', ai_locked: true, proof_criteria: 'x', due_date: day, deadline: end, deadline_mode: 'normal' };
    const prev = { tasks: [t], settings: {} };
    await g.guardSync(null, 'u', prev, { tasks: [{ ...t, due_date: D.addDays(day, 5) }] });
    await g.guardSync(null, 'u', prev, { tasks: [{ ...t, due_date: end }] });
    const deny = async (next, code) => assert.rejects(g.guardSync(null, 'u', prev, { tasks: [next] }), e => e.status === 403 && e.code === code);
    await deny({ ...t, due_date: D.addDays(end, 1) }, 'REQUIREMENTS_LOCKED');
    await deny({ ...t, deadline: D.addDays(end, 3) }, 'REQUIREMENTS_LOCKED');
    await deny({ ...t, deadline: D.addDays(end, -3) }, 'REQUIREMENTS_LOCKED');
    await deny({ ...t, deadline_mode: 'hard' }, 'REQUIREMENTS_LOCKED');
    const plain = { ...t }; delete plain.deadline; delete plain.deadline_mode;
    await assert.rejects(g.guardSync(null, 'u', { tasks: [plain], settings: {} }, { tasks: [t] }), e => e.status === 403, 'no deadline added after the AI lock');
    await guardOf(true).guardSync(null, 'u', prev, { tasks: [{ ...t, deadline: D.addDays(end, 3) }] });
});

test('shielded task keeps its deadline; an undated AI-locked subtask can\'t be loosened through its parent\'s deadline', async () => {
    const day = realToday(), end = D.addDays(day, 6), g = guardOf();
    const s = { id: 's', title: 'S', status: 'active', strict_prerequisites: true, due_date: day, deadline: end };
    await g.guardSync(null, 'u', { tasks: [s], settings: {} }, { tasks: [{ ...s, due_date: D.addDays(day, 2) }] });
    await assert.rejects(g.guardSync(null, 'u', { tasks: [s], settings: {} }, { tasks: [{ ...s, deadline: D.addDays(end, 1) }] }), e => e.code === 'DEADLINE_LOCKED');
    const p = { id: 'p', title: 'P', status: 'active', due_date: day, deadline: end };
    const kid = { id: 'k', title: 'K', parent_id: 'p', status: 'active', ai_locked: true, proof_criteria: 'x' };
    const prev = { tasks: [p, kid], settings: {} };
    await assert.rejects(g.guardSync(null, 'u', prev, { tasks: [{ ...p, deadline: D.addDays(end, 4) }, kid] }), e => e.code === 'REQUIREMENTS_LOCKED' && e.rejected[0].related.includes('p'));
    await g.guardSync(null, 'u', prev, { tasks: [{ ...p, deadline: D.addDays(end, -1) }, kid] });
    const noDl = { ...p }; delete noDl.deadline;
    await g.guardSync(null, 'u', prev, { tasks: [noDl, kid] }, 'removing the deadline keeps the (earlier) planned day');
});

test('Pro: adding or changing a deadline needs Pro; removing, moving and finishing stay free', async () => {
    const t = { id: 'a', status: 'active', due_date: T, deadline: '2026-12-02', deadline_mode: 'normal' };
    const plain = { id: 'a', status: 'active', due_date: T };
    const free = guardOf(false, false);
    await assert.rejects(free.guardDeadline(null, 'u', { tasks: [plain] }, { tasks: [t] }), e => e.code === 'PRO_REQUIRED' && e.rejected[0].id === 'a');
    await assert.rejects(free.guardDeadline(null, 'u', { tasks: [t] }, { tasks: [{ ...t, deadline: '2026-12-03' }] }), e => e.code === 'PRO_REQUIRED');
    await free.guardDeadline(null, 'u', { tasks: [t] }, { tasks: [plain] });
    await free.guardDeadline(null, 'u', { tasks: [t] }, { tasks: [{ ...t, due_date: '2026-11-30' }] });
    await free.guardDeadline(null, 'u', { tasks: [t] }, { tasks: [{ ...t, status: 'completed' }] });
    await guardOf(false, true).guardDeadline(null, 'u', { tasks: [plain] }, { tasks: [t] });
});

test('wiring: Worker order, shared script before status-count, Early refuses deadlined tasks, assets cached', () => {
    const w = read('worker.js');
    assert.ok(w.indexOf("import './pro/deadline.js'") < w.indexOf("import './pro/status-count.js'"));
    const push = w.slice(w.indexOf('if (push) {\n                    const previous'));
    assert.ok(push.indexOf('TaskitatorDeadline,day') < push.indexOf('guardDeadline') && push.indexOf('guardDeadline') < push.indexOf('protection.guardSync'));
    assert.ok(push.indexOf('TaskitatorDeadline.stamp') > push.indexOf('locks.guardPush') && push.indexOf('TaskitatorDeadline.stamp') < push.indexOf('saveSnapshot'));
    assert.match(read('pro-backend.js'), /TaskitatorDeadline\?\.stampIds\(tasks,\[\.\.\.changed\]/);
    for (const page of ['index.html', 'settings.html']) { const h = read(page); assert.ok(h.indexOf('pro/deadline.js') > 0 && h.indexOf('pro/deadline.js') < h.indexOf('pro/status-count.js'), page); }
    const idx = read('index.html'); assert.ok(idx.indexOf('deadline-ui.js') > idx.indexOf('src="components.js"'));
    const sw = read('sw.js'); assert.match(sw, /'\.\/pro\/deadline\.js'/); assert.match(sw, /'\.\/deadline-ui\.js'/); assert.match(sw, /CACHE_NAME = 'taskitator-phase4-v91'/);
    const ctx = {}; vm.runInNewContext(read('pro/early-bonus.js'), ctx);
    assert.match(ctx.TaskitatorEarly.reason(new Map(), { id: 'a', status: 'active', deadline: '2026-12-02', due_date: '2026-12-01' }, '2026-11-29', T), /deadline/);
    assert.match(read('copilot-knowledge.js'), /[Dd]eadline/);
});

test('deadline UI has no emoji and every string has Arabic', () => {
    const src = read('deadline-ui.js');
    assert.doesNotMatch(src, /\p{Extended_Pictographic}/u);
    const ar = read('locales/ar.js');
    for (const s of ['Deadline', 'Finish by', 'Hard', 'Deadlines need Pro.', 'A Hard deadline can\'t be turned back to Normal.', 'Deadline {0}', 'Hard deadline {0}', 'Deadline passed {0}'])
        assert.ok(ar.includes(JSON.stringify(s).slice(1, -1)) || ar.includes(s.replace(/'/g, "\\'")) || ar.includes(s), 'Arabic for: ' + s);
});
