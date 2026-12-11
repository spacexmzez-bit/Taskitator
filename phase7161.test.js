// Phase 7.16.1: system notifications for the Pomodoro timer and breaks.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = f => fs.readFileSync(f, 'utf8');
const n = read('notifications.js'), ft = read('uni/focus-timer.js'), sw = read('sw.js');
globalThis.window = globalThis;
const store = {}; globalThis.localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } };
await import('./notifications.js');
const N = globalThis.TaskitatorNotifications;

test('settings: both categories on by default, saved per key', () => {
    assert.deepEqual(N.settings(), { pomodoro: true, breaks: true });
    N.save({ breaks: false });
    assert.equal(N.settings().breaks, false);
    assert.equal(N.settings().pomodoro, true);
});
test('no permission means nothing is shown and nothing throws', async () => {
    assert.equal(N.permission(), 'unsupported');
    assert.equal(await N.show('pomodoro', 'x', 'y'), false);
});
test('text shows an end time, never a fake live countdown', () => {
    assert.match(n, /until \$\{clock\(s\.target\)\}/);
    assert.doesNotMatch(n, /setInterval/);
});
test('hooks: timer notify(), break view, wiring and caching', () => {
    assert.match(ft, /TaskitatorNotifications\?\.pomodoro\(a\.event==='complete'\?'complete':s\.phase,s\)/);
    assert.match(ft, /taskitator-pomodoro-pause/);
    assert.match(n, /taskitator-breaks-changed/);
    assert.match(sw, /'\.\/notifications\.js'/);
    assert.match(sw, /notificationclick/);
    for (const f of ['index.html', 'settings.html']) assert.match(read(f), /src="notifications\.js"/);
});
test('stop break: offered on the Flexible break alert and goes through the engine (7.16.2: one minute before it ends)', () => {
    assert.match(n, /action: 'stop-break'/);
    assert.match(n, /BreakEngine\.endFlexible\(data\?\.id\)/);
});
