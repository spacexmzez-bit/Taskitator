// Phase 6.5 consecutive ranges, reworked in Phase 7.17.1: Auto create is gone; Consecutive takes lists, ranges and parameters.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const read = f => fs.readFileSync(new URL('./' + f, import.meta.url), 'utf8');
const comp = read('components.js'), html = read('index.html'), css = read('style.css');
const E = vm.runInNewContext(comp.slice(comp.indexOf('const SmartCriteriaEngine = {'), comp.indexOf('window.TaskitatorSmartCriteria')) + '; SmartCriteriaEngine', { window: { TaskitatorNotify() {} } });
const nums = r => Array.from(r.items, t => Number(/\{num==(\d+)\}/.exec(t)[1]));

test('lists and ranges expand in the order written, keeping the surrounding text', () => {
    const r = E.expandConsecutiveRange('Lesson {num==1,2,4-6,9,11-13} review');
    assert.equal(r.ok, true); assert.equal(r.count, 9);
    assert.deepEqual(nums(r), [1, 2, 4, 5, 6, 9, 11, 12, 13]);
    assert.equal(r.items[0], 'Lesson {num==1} review'); assert.equal(r.items[8], 'Lesson {num==13} review');
    assert.deepEqual(nums(E.expandConsecutiveRange('{num==1-15}')), Array.from({ length: 15 }, (_, i) => i + 1));
    assert.deepEqual(nums(E.expandConsecutiveRange('{num==5-5}')), [5]);
});

test('any syntax mistake is not a range (the caller keeps it as plain text)', () => {
    for (const bad of ['{num==15-1}', '{num==1-15_5_7}', '{num==1 - 15}', '{num==1, 2}', '{num==1,,2}', '{num==1,2,}', '{num==1-3,2}',
        '{num==1-4,[1-2:!1 ,@a]}', '{num==1-4,[0-2:!1]}', '{num==1-4,[3-5:!1]}', '{num==1-4,[2-1:!1]}', '{num==1-4,[1-2]}', '{num==1-4,[1-2:]}',
        '{num==1-4,[1-2:!1,]}', '{num==1-4,[1-2:x]}', '{num==1-4,[]}', '{num==a-b}', '{num==1-4,[1-2:!1}'])
        assert.equal(E.expandConsecutiveRange(bad).ok, false, bad);
});

test('oversize ranges are refused before any work (storage guard)', () => {
    assert.equal(E.expandConsecutiveRange('{num==1-1000}').ok, true, 'exactly 1000 is allowed');
    assert.equal(E.expandConsecutiveRange('{num==1-1001}').tooMany, true);
    assert.equal(E.expandConsecutiveRange('{num==1-600,601-1001}').tooMany, true);
    assert.equal(E.expandConsecutiveRange('{num==1-99999999999999999999}').ok, false);
});

test('range detection: lists, ranges and parameters; never a plain {num==5}', () => {
    assert.equal(E.hasRangePattern('Lesson {num==1-7}'), true);
    assert.equal(E.hasRangePattern('Lesson {num==1,3}'), true);
    assert.equal(E.hasRangePattern('Lesson {num==5,[5:!1]}'), true);
    assert.equal(E.hasRangePattern('{num==1 - 7}'), true, 'detected, then refused as a mistake');
    assert.equal(E.hasRangePattern('Lesson {num==5}'), false);
    assert.equal(E.hasRangePattern('{title==a-b}'), false);
    assert.equal(E.incrementConsecutiveNum('x {num==5}'), 'x {num==6}', 'single numbering is unchanged');
});

test('parameters per part: commas between parameters, underscores between parts; first written wins a conflict', () => {
    const r = E.expandConsecutiveRange('Lesson {num==1-10,[1-4:!1,@school_5-10:!3]}');
    assert.equal(r.ok, true); assert.equal(r.params, true);
    assert.equal(r.items[0], 'Lesson {num==1} !1 @school');
    assert.equal(r.items[3], 'Lesson {num==4} !1 @school');
    assert.equal(r.items[4], 'Lesson {num==5} !3');
    const c = E.expandConsecutiveRange('X {num==1-4,[1-3:!1,#Uni_3-4:!2,#Home,@a,$$]}');
    assert.deepEqual(Array.from(c.items), ['X {num==1} !1 #Uni', 'X {num==2} !1 #Uni', 'X {num==3} !1 #Uni @a $$', 'X {num==4} !2 #Home @a $$'],
        'number 3: the first priority and project win; its tag and bonus still apply; 1, 2 and 4 are untouched');
    assert.deepEqual(Array.from(E.expandConsecutiveRange('{num==1-2,[1:@school_x]}').items), ['{num==1} @school_x', '{num==2}'], 'an underscore inside a tag stays part of it');
    assert.deepEqual(Array.from(c.tokens).sort(), ['!1', '!2', '#Home', '#Uni', '$$', '@a']);
});

// Run the real consecutiveRange with stubs.
const fnSrc = comp.slice(comp.indexOf('// Phase 7.17.1: consecutive ranges (Auto create is gone).'), comp.indexOf('// Phase 7.17.1: the quick subtask fields turn'));
function harness({ allowed = true, confirm = true, known = () => true } = {}) {
    const calls = { grant: 0, confirm: [], made: null, plain: 0, done: 0 };
    const ctx = {
        SmartCriteriaEngine: E,
        nlpEntryFor: t => known(t) ? { kind: 'x' } : null,
        grantConsecutive: async () => { calls.grant++; return allowed ? { allowed: true } : { allowed: false, status: 'denied', message: 'Pro only' }; },
        window: { TaskitatorConfirm: async o => { calls.confirm.push(o); return confirm; } }
    };
    vm.createContext(ctx);
    vm.runInContext(fnSrc + '; this.run = consecutiveRange;', ctx);
    const notice = { style: {}, textContent: '' };
    const run = (raw, o = {}) => {
        const input = { value: '', _quickGeneration: 1, focus() {} }, cons = { checked: o.consecutive ?? true };
        return ctx.run({ input, raw, extra: o.extra || [], generation: 1, noticeEl: notice, consecutiveCb: cons,
            create: items => { calls.made = items; }, plain: () => { calls.plain++; }, done: () => { calls.done++; } }).then(() => ({ input, cons, notice }));
    };
    return { run, calls };
}

test('ranges: one Pro check, no confirm up to 10, one batch', async () => {
    const h = harness();
    await h.run('Lesson {num==1-10}');
    assert.equal(h.calls.grant, 1); assert.equal(h.calls.confirm.length, 0); assert.equal(h.calls.made.length, 10); assert.equal(h.calls.done, 1);
});

test('ranges: more than 10 asks first; declining creates nothing and restores the text', async () => {
    const h = harness({ confirm: false });
    const r = await h.run('Lesson {num==1-21}');
    assert.equal(h.calls.confirm.length, 1); assert.match(h.calls.confirm[0].title, /21/); assert.equal(h.calls.confirm[0].tone, 'alarm');
    assert.equal(h.calls.made, null); assert.equal(r.input.value, 'Lesson {num==1-21}');
});

test('ranges: Consecutive off shows a hint and creates nothing', async () => {
    const h = harness();
    const b = await h.run('Lesson {num==1-7}', { consecutive: false });
    assert.match(b.notice.textContent, /Tick Consecutive/); assert.equal(h.calls.made, null); assert.equal(h.calls.plain, 0); assert.equal(h.calls.grant, 0);
});

test('ranges: Pro denied unticks Consecutive, shows the message and creates nothing', async () => {
    const h = harness({ allowed: false });
    const r = await h.run('Lesson {num==1-7}');
    assert.equal(h.calls.made, null); assert.equal(r.cons.checked, false); assert.equal(r.notice.textContent, 'Pro only');
});

test('ranges: a mistake, or an unknown priority or project, becomes one plain subtask', async () => {
    const h = harness({ known: t => t !== '!9' });
    const r = await h.run('Lesson {num==9-2}');
    assert.equal(h.calls.made, null); assert.equal(h.calls.grant, 0); assert.equal(h.calls.plain, 1); assert.match(r.notice.textContent, /added as plain text/);
    await h.run('Lesson {num==1-3,[1-2:!9]}');
    assert.equal(h.calls.plain, 2); assert.equal(h.calls.made, null, 'never a half-applied batch');
    await h.run('Lesson {num==1-3,[1-2:@brandnew]}');
    assert.equal(h.calls.made.length, 3, 'a new tag is fine (it is created)');
});

test('ranges: cards on the field apply to every number after the range parameters (first wins)', async () => {
    const h = harness();
    await h.run('L {num==1-2,[1:!1]}', { extra: ['!2', '@x'] });
    assert.deepEqual(Array.from(h.calls.made), ['L {num==1} !1 @x', 'L {num==2} !2 @x']);
});

test('both quick inputs share one handler that routes ranges before any literal creation', () => {
    const body = comp.slice(comp.indexOf('const bindQuickSubtaskInput = '), comp.indexOf('const bindConsecutiveToggle'));
    assert.ok(body.indexOf('if (SmartCriteriaEngine.hasRangePattern(text))') < body.indexOf('addOne(full);'));
    assert.match(body, /create: items => addMany\(items\), plain: \(\) => addOne\(full\), done: \(\) => chips\.clear\(\)/);
    assert.match(body, /addMany: items => \{ const parentTask = detailParent\(\); if \(parentTask\) createDetailBatch\(items, parentTask\); \}/);
    assert.match(body, /addMany: items => items\.forEach\(addBuilderItem\)/);
});

test('batch creation: one save and one refresh, unique ids, created_at keeps the order', () => {
    const body = comp.slice(comp.indexOf('const createDetailBatch'), comp.indexOf('const addBuilderItem'));
    assert.equal((body.match(/host\.tasks\.save\(\)/g) || []).length, 1);
    assert.equal((body.match(/refreshDetailAfterAdd\(\)/g) || []).length, 1);
    assert.match(body, /used\.has\(id\)/); assert.match(body, /new Date\(base \+ i\)/);
});

test('markup: Auto create is gone; "?" buttons, help panels and chip rows in both panels', () => {
    assert.doesNotMatch(html, /AutoCreateToggle|auto-create-wrap|Auto create \{num/);
    assert.doesNotMatch(comp, /AutoCreateToggle|autoCreateRange|bindAutoCreateToggle/);
    assert.doesNotMatch(css, /auto-create/);
    for (const p of ['create', 'detail']) {
        assert.match(html, new RegExp('id="' + p + 'ConsecHelpBtn"[^>]*aria-expanded="false"[^>]*aria-controls="' + p + 'ConsecHelp"'));
        assert.match(html, new RegExp('id="' + p + 'ConsecHelp" hidden'));
        assert.match(html, new RegExp('id="' + p + 'QuickSubtaskChips" hidden'));
    }
    assert.match(html, /<label class="subtask-head-title">Subtasks Under This Task<\/label>\s*<button[^>]*id="detailConsecHelpBtn"/, 'button sits right of the label');
    assert.match(comp, /for\(const id of \['createConsecutiveToggle','detailConsecutiveToggle'\]\)\{const e=document\.getElementById\(id\);if\(e\)\{e\.disabled=!allowed;if\(!allowed\)e\.checked=false;\}\}/);
    assert.match(comp, /'\.subtask-head-tools', '\.quick-subtask-row', '\.quick-input-chips'/, 'locked with the rest of the subtask tools when the task is done');
});

test('help: Pro help section and README describe ranges and parameters; cache moved', () => {
    assert.match(html, /id="help-p-auto">\s*<h3>[^\n]*Consecutive ranges and parameters <span class="hp-pro">PRO<\/span><\/h3>/);
    assert.match(read('README.md'), /## Phase 7\.17\.1 changes/);
    assert.match(read('sw.js'), /CACHE_NAME = 'taskitator-phase4-v96'/);
});
