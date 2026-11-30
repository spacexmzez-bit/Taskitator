// Phase 7.9: finishing a Dynamic Bonus task's last required child is not a loosening, and every refused push
// names its tasks and reason instead of failing silently.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import './worker.js';

const read = f => fs.readFileSync(new URL('./' + f, import.meta.url), 'utf8');
const SC = globalThis.TaskitatorStatusCount, day = '2026-11-29';
const T = (id, o = {}) => ({ id, title: id, status: 'active', due_date: day, ...o });
const loose = (a, b, settings = {}) => SC.loosenings({ tasks: a, settings }, { tasks: b, settings }, day).tasks.map(t => t.id);
const q = T('Q', { dynamic_bonus: true }), c1 = T('c1', { parent_id: 'Q', status: 'completed' }), c2 = T('c2', { parent_id: 'Q' });

test('finishing the last required child of a Dynamic Bonus task is allowed', () => {
    assert.deepEqual(loose([q, c1, c2], [q, c1, { ...c2, status: 'completed' }]), []);
    assert.deepEqual(loose([q, c1, c2], [q, c1, { ...c2, status: 'completed' }], { status_bonus_count: false }), []);
});
test('nested required work finishing is allowed', () => {
    const g = T('g', { parent_id: 'c2' });
    assert.deepEqual(loose([q, c1, c2, g], [q, c1, { ...c2, status: 'completed' }, { ...g, status: 'completed' }]), []);
});
test('trashing the last required child to force bonus is still locked', () => {
    assert.deepEqual(loose([q, c1, c2], [q, c1, { ...c2, status: 'trash' }]), ['Q']);
    assert.deepEqual(loose([q, c1, c2], [q, c1]), ['Q'], 'deleting it outright is locked too');
});
test('switching Dynamic Bonus on, or setting Bonus, is still locked', () => {
    const plain = T('Q'), done = T('d', { parent_id: 'Q', status: 'completed' });
    assert.deepEqual(loose([plain, done], [{ ...plain, dynamic_bonus: true }, done]), ['Q']);
    assert.deepEqual(loose([plain, done], [{ ...plain, is_bonus: true }, done]), ['Q']);
});
test('client opens the blocked panel for STATUS_LOCKED, BONUS_RULES and any 403 that names tasks', () => {
    const core = read('core.js');
    assert.match(core, /PROTECTION_CODES: \[[^\]]*'STATUS_LOCKED'[^\]]*'BONUS_RULES'/);
    assert.match(core, /res\.status===403 && \(this\.PROTECTION_CODES\.includes\(data\.code\) \|\| \(Array\.isArray\(data\.rejected\) && data\.rejected\.length\)\)/);
    assert.match(core, /Sync blocked\$\{names/);
    assert.match(core, /this\.lastBlocked = /);
});
test('Arabic strings exist for the new panel text', () => {
    const ar = read('locales/ar.js');
    assert.ok(ar.includes('"The cloud refused some changes, so nothing from this device was uploaded yet."'));
    assert.ok(ar.includes('"These tasks break a Bonus rule that Emergency Bypass does not lift.'));
});
test('nested Dynamic Bonus: finishing the last required work under two Dynamic Bonus ancestors is allowed', () => {
    const q1 = T('Q1', { dynamic_bonus: true }), q2 = T('Q2', { parent_id: 'Q1', dynamic_bonus: true });
    const k1 = T('k1', { parent_id: 'Q2', status: 'completed' }), k2 = T('k2', { parent_id: 'Q2' });
    assert.deepEqual(loose([q1, q2, k1, k2], [q1, q2, k1, { ...k2, status: 'completed' }]), []);
});
test('nested Dynamic Bonus: trashing the last required work under two ancestors is still locked', () => {
    const q1 = T('Q1', { dynamic_bonus: true }), q2 = T('Q2', { parent_id: 'Q1', dynamic_bonus: true });
    const k1 = T('k1', { parent_id: 'Q2', status: 'completed' }), k2 = T('k2', { parent_id: 'Q2' });
    assert.ok(loose([q1, q2, k1, k2], [q1, q2, k1, { ...k2, status: 'trash' }]).length > 0);
});
test('an unfinished child set to manual Bonus cannot unlock its Dynamic Bonus parent', () => {
    const study = T('Study', { dynamic_bonus: true }), c1 = T('c1', { parent_id: 'Study', status: 'completed' });
    const c2 = T('c2', { parent_id: 'Study', due_date: '2026-12-07' });
    assert.ok(loose([study, c1, c2], [study, c1, { ...c2, is_bonus: true }]).includes('Study'));
});
test('finishing required work while a manual Bonus child stays open is allowed, but turning the open one Bonus is not', () => {
    const study = T('Study', { dynamic_bonus: true }), c1 = T('c1', { parent_id: 'Study', status: 'completed' });
    const c2 = T('c2', { parent_id: 'Study' }), opt = T('opt', { parent_id: 'Study', is_bonus: true });
    assert.deepEqual(loose([study, c1, c2, opt], [study, c1, { ...c2, status: 'completed' }, opt]), [], 'honest finish');
    assert.ok(loose([study, c1, c2, opt], [study, c1, { ...c2, is_bonus: true }, opt]).includes('Study'), 'bypass');
});
test('nested: unfinished manual Bonus under the inner Dynamic Bonus task cannot unlock either parent', () => {
    const q1 = T('Q1', { dynamic_bonus: true }), q2 = T('Q2', { parent_id: 'Q1', dynamic_bonus: true });
    const k1 = T('k1', { parent_id: 'Q2', status: 'completed' }), k2 = T('k2', { parent_id: 'Q2', due_date: '2026-12-07' });
    assert.ok(loose([q1, q2, k1, k2], [q1, q2, k1, { ...k2, is_bonus: true }]).length > 0);
});
