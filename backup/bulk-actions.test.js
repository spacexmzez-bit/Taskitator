// Phase 7.14: calendar bulk actions. Rules mirror the Tasks batch bar; the rule primitives come in through ctx.
import test from 'node:test';
import assert from 'node:assert/strict';
import './bulk-actions.js';
const B = globalThis.TaskitatorBulk;
const today = '2026-12-01';
const T = (id, extra = {}) => ({ id, title: id, status: 'active', due_date: '2026-12-05', is_bonus: false, tags: [], ...extra });
const ctx = (over = {}) => ({
    today, bypass: false,
    deletionError: () => null,
    deadline: { has: () => false, fits: () => true },
    early: { set: (tasks, ids) => ({ set: ids.filter(id => id !== 'nope'), skipped: ids.includes('nope') ? [{ id: 'nope', title: 'nope', reason: 'x' }] : [] }) },
    shieldedAncestor: () => false,
    stopsCounting: () => false,
    isBonusTask: () => false,
    statusLimited: false,
    statusLocked: false,
    statusCurrent: t => t.status_count !== false,
    dueNow: () => false,
    ...over,
});

test('bulk: completion and batch review are not operations', () => {
    assert.ok(!B.OPS.includes('complete'));
    assert.ok(!B.OPS.includes('review'));
    assert.throws(() => B.apply([T('a')], ['a'], 'complete', null, ctx()));
});

test('bulk tags: replaces tags on every active selected task, de-duplicated', () => {
    const tasks = [T('a'), T('b', { tags: ['old'] })];
    const r = B.apply(tasks, ['a', 'b'], 'tags', ['x', 'x', 'y'], ctx());
    assert.equal(r.changed, 2);
    assert.deepEqual(tasks[0].tags, ['x', 'y']);
    assert.deepEqual(tasks[1].tags, ['x', 'y']);
});

test('bulk: completed and trashed tasks are skipped with a reason, never changed', () => {
    const tasks = [T('a', { status: 'completed' }), T('b')];
    const r = B.apply(tasks, ['a', 'b'], 'priority', 'p1', ctx());
    assert.equal(r.changed, 1);
    assert.equal(tasks[0].priority_id, undefined);
    assert.match(r.skipped[0].reason, /active/);
});

test('bulk delete: moves to trash with subtree, skips blocked deletions with the guard reason', () => {
    const tasks = [T('p'), T('k', { parent_id: 'p' }), T('blocked')];
    const trashed = [];
    const r = B.apply(tasks, ['p', 'blocked'], 'delete', null, ctx({
        deletionError: id => (id === 'blocked' ? 'Locked by AI audit.' : null),
        onTrash: id => trashed.push(id),
    }));
    assert.equal(tasks[0].status, 'trash');
    assert.equal(tasks[1].status, 'trash');
    assert.equal(tasks[2].status, 'active');
    assert.equal(r.changed, 2);
    assert.deepEqual(trashed, ['p', 'k']);
    assert.equal(r.skipped[0].reason, 'Locked by AI audit.');
});

test('bulk due: deadlined task moves only when it fits; overdue AI-locked task is protected unless bypass', () => {
    const tasks = [
        T('dl', { deadline: '2026-12-10' }),
        T('locked', { ai_locked: true, due_date: '2026-11-30' }),
        T('free', { due_date: '2026-11-30' }),
    ];
    const c = ctx({ deadline: { has: t => t.id === 'dl', fits: (t, d) => d <= '2026-12-10' } });
    const r = B.apply(tasks, ['dl', 'locked', 'free'], 'due', '2026-12-08', c);
    assert.equal(tasks[0].due_date, '2026-12-08');
    assert.equal(tasks[1].due_date, '2026-11-30');
    assert.equal(tasks[2].due_date, '2026-12-08');
    assert.equal(r.changed, 2);
    assert.equal(r.skipped.length, 1);

    const bypassed = [T('locked', { ai_locked: true, due_date: '2026-11-30' })];
    B.apply(bypassed, ['locked'], 'due', '2026-12-08', ctx({ bypass: true }));
    assert.equal(bypassed[0].due_date, '2026-12-08');
});

test('bulk due: deadline that does not fit is skipped with the deadline reason', () => {
    const tasks = [T('dl', { deadline: '2026-12-10' })];
    const r = B.apply(tasks, ['dl'], 'due', '2026-12-20', ctx({ deadline: { has: () => true, fits: () => false } }));
    assert.equal(tasks[0].due_date, '2026-12-05');
    assert.match(r.skipped[0].reason, /deadline/);
});

test('bulk due: rejects an invalid date instead of writing it', () => {
    assert.throws(() => B.apply([T('a')], ['a'], 'due', '', ctx()));
});

test('bulk early: delegates to the early-date engine and reports its skips', () => {
    const tasks = [T('a'), T('nope')];
    const r = B.apply(tasks, ['a', 'nope'], 'early', '2026-12-02', ctx());
    assert.equal(r.changed, 1);
    assert.equal(r.skipped[0].id, 'nope');
});

test('bulk bonus: shielded and AI-audited tasks cannot become bonus; bonus off always allowed for them', () => {
    const tasks = [T('s', { strict_prerequisites: true }), T('ai', { ai_locked: true }), T('ok'), T('b', { is_bonus: true })];
    const r = B.apply(tasks, ['s', 'ai', 'ok', 'b'], 'bonus_on', null, ctx({ shieldedAncestor: () => false }));
    assert.equal(tasks[0].is_bonus, false);
    assert.equal(tasks[1].is_bonus, false);
    assert.equal(tasks[2].is_bonus, true);
    assert.equal(r.skipped.length, 2);
    const off = [T('b', { is_bonus: true, ai_locked: true })];
    B.apply(off, ['b'], 'bonus_off', null, ctx());
    assert.equal(off[0].is_bonus, false);
});

test('bulk counting off: blocked while today is unfinished and the task is due today', () => {
    const tasks = [T('due'), T('later')];
    const c = ctx({ statusLocked: true, dueNow: t => t.id === 'due', statusCurrent: () => true });
    const r = B.apply(tasks, ['due', 'later'], 'count_off', null, c);
    assert.equal(tasks[0].status_count, undefined);
    assert.equal(tasks[1].status_count, false);
    assert.equal(r.changed, 1);
    assert.match(r.skipped[0].reason, /Locked until/);
});

test('bulk: unknown operation throws', () => {
    assert.throws(() => B.apply([], [], 'nuke', null, ctx()), /Unknown bulk operation/);
});

test('bulk: the module is available as a global for the browser', () => {
    assert.equal(typeof globalThis.TaskitatorBulk.apply, 'function');
});
