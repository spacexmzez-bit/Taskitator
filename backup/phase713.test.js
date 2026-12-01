// Phase 7.13: pomodoro total/every model and break rules; calendar free expand/collapse and refresh after create.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const read = f => fs.readFileSync(new URL('./' + f, import.meta.url), 'utf8');
function engine() {
    const window = { addEventListener() {} };
    vm.runInNewContext(read('uni/focus-timer.js'), { window, document: { readyState: 'loading', addEventListener() {} }, navigator: {}, setInterval() {}, Date, JSON, Number, Math });
    return window.TaskitatorPomodoro;
}
const MIN = 60000;
const run = (P, cfg, steps) => {
    const s = P.fresh(); Object.assign(s.config, cfg); s.left = s.config.work * MIN; Object.assign(s, { running: true, target: 0 + s.config.work * MIN });
    const seq = [];
    for (let i = 0; i < steps && !s.done; i++) { const t = s.target; P.advance(s, t); seq.push(s.done ? 'done' : s.phase); }
    return { s, seq };
};

test('defaults: 25/5/35, 4 sessions, long break every 4; passes its own rules', () => {
    const P = engine(), s = P.fresh();
    assert.deepEqual([s.config.work, s.config.rest, s.config.large, s.config.sessions, s.config.every], [25, 5, 35, 4, 4]);
    assert.equal(P.check(s.config), null); assert.equal(P.valid(s), true);
});

test('long break every 2 of 6: pattern, and the last session ends the timer with no break', () => {
    const P = engine(); const { s, seq } = run(P, { sessions: 6, every: 2 }, 40);
    assert.deepEqual(seq, ['break', 'work', 'large', 'work', 'break', 'work', 'large', 'work', 'break', 'work', 'done']);
    assert.equal(s.done, true); assert.equal(s.running, false);
});

test('default 4/4 never plays the large break (a break with nothing after it does not start)', () => {
    const P = engine(); const { seq } = run(P, {}, 40);
    assert.ok(!seq.includes('large')); assert.equal(seq.at(-1), 'done');
});

test('16 sessions are allowed, 17 are not; every is capped at 6 and at the total', () => {
    const P = engine(), c = P.fresh().config;
    assert.equal(P.check({ ...c, sessions: 16, every: 6 }), null);
    assert.ok(P.check({ ...c, sessions: 17 })); assert.ok(P.check({ ...c, every: 7, sessions: 16 })); assert.ok(P.check({ ...c, sessions: 3, every: 4 }));
});

test('break rules: work<=120, short<=work, large<=2*work, large>=short, whole numbers only', () => {
    const P = engine(), c = P.fresh().config;
    assert.equal(P.check({ ...c, work: 120, rest: 120, large: 240 }), null);
    assert.ok(P.check({ ...c, work: 121 }));
    assert.ok(P.check({ ...c, rest: 26 }));
    assert.ok(P.check({ ...c, large: 51 }));
    assert.ok(P.check({ ...c, rest: 20, large: 10, work: 25 }));
    for (const f of ['work', 'rest', 'large', 'sessions', 'every']) assert.ok(P.check({ ...c, [f]: c[f] + 0.5 }), f);
});

test('catching up after a long absence stops at completion', () => {
    const P = engine(), s = P.fresh(); Object.assign(s, { running: true, target: 1000 });
    s.config.sessions = 16; s.config.every = 3;
    const r = P.advance(s, 1000 + 30 * 24 * 3600000);
    assert.equal(r.state.done, true); assert.equal(r.event, 'complete');
});

test('saved timers without `every` still load', () => {
    const src = read('uni/focus-timer.js');
    assert.match(src, /config\.every\?\?=/);
});

const cal = read('views/calendar.js');
test('calendar: every task with children has a free toggle with per-tab in-memory state', () => {
    assert.match(cal, /const calOpen = new Map\(\)/);
    assert.match(cal, /if \(kids\.length\) \{/);
    assert.match(cal, /opts\.pane \|\| 'cal'/); assert.match(cal, /pane: 'un'/);
    assert.ok(!/localStorage[^;]*calOpen|calOpen[^;]*localStorage/.test(cal));
});

test('calendar refreshes after create: batched listener, and the create flow dispatches again after saving', () => {
    assert.match(cal, /scheduleCalendarRefresh/);
    const comp = read('components.js');
    const i = comp.indexOf('host.tasks.save();\n                    // Phase 7.13');
    assert.ok(i > 0); assert.match(comp.slice(i, i + 300), /taskitator-tasks-updated/);
});
