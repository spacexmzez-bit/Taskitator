// Phase 7.16: blocked periods, Pomodoro auto break, Riyadh time, mobile Unassigned tag, calendar multiselect clone.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = f => fs.readFileSync(f, 'utf8');
import './worker.js'; // load the Worker first (avoids a circular-import error)
globalThis.window = globalThis;
await import('./riyadh-time.js');
const T = globalThis.TaskitatorTime;
const pro = read('pro.js'), worker = read('worker.js'), app = read('app.js'), cal = read('views/calendar.js'), html = read('index.html'), css = read('style.css'), sw = read('sw.js'), ft = read('uni/focus-timer.js'), bs = read('break-systems.js');

test('riyadh helper: day follows UTC+3 and the day-start hour', () => {
    const at = Date.UTC(2026, 11, 5, 21, 30); // 00:30 on the 6th in Riyadh
    assert.equal(T.day(at), '2026-12-06');
    assert.equal(T.day(at, 2), '2026-12-05');
    assert.equal(T.ZONE, 'Asia/Riyadh');
});
test('riyadh time: wired on every page, cached, and the UTC-derived days are gone from the break core', () => {
    for (const f of ['index.html', 'settings.html', 'components.html', 'login.html']) assert.match(read(f), /src="riyadh-time\.js"/, f);
    assert.match(sw, /\.\/riyadh-time\.js/);
    for (const src of [pro, worker]) {
        assert.match(src, /const today=new Date\(now\+10800000\)/);
        assert.match(src, /const utc=new Date\(now\+10800000\)/);
    }
    assert.match(pro, /return pinned\|\|'Asia\/Riyadh'/);
    assert.match(read('i18n.js'), /o\.timeZone = 'Asia\/Riyadh'/);
    assert.doesNotMatch(cal, /new Date\(\)\.toISOString\(\)/);
    assert.doesNotMatch(app, /new Date\(\)\.toISOString\(\)\.split/);
});
test('blocked periods: limits, rows and weekday uniqueness', async () => {
    const m = await import('./break-systems.js');
    const ok = m.normalizeBlocked({ rows: [{ days: [0, 1], blocks: [{ start: '14:00', end: '15:00' }] }, { days: [2], blocks: [{ start: '14:00', end: '16:00' }] }] });
    assert.equal(ok.rows.length, 2);
    const bad = v => assert.throws(() => m.normalizeBlocked(v));
    bad({ rows: [{ days: [1], blocks: [{ start: '10:00', end: '14:00' }] }] }); // > 3 h
    bad({ rows: [{ days: [1], blocks: [{ start: '10:00', end: '11:00' }, { start: '11:15', end: '12:00' }] }] }); // < 30 min gap
    bad({ rows: [{ days: [1], blocks: [{ start: '10:00', end: '11:00' }] }, { days: [1], blocks: [{ start: '12:00', end: '13:00' }] }] }); // weekday twice
    bad({ rows: [{ days: [1], blocks: [{ start: '23:00', end: '01:00' }] }] }); // crosses midnight
    const day = [0, 3, 6, 9, 12].map(h => ({ start: String(h).padStart(2, '0') + ':00', end: String(h + 2).padStart(2, '0') + ':59' }));
    bad({ rows: [{ days: [1], blocks: day }] }); // > 12 h a day
});
test('blocked periods: the server refuses starts inside a block and caps the rest in flex_start', () => {
    assert.match(bs, /'BLOCKED_PERIOD'/);
    assert.match(bs, /'BLOCK_LIMIT'/);
    assert.match(bs, /if \(!bypass\)/);
    assert.match(bs, /apply\(r, action, body, now, cfg, bypass/);
});
test('blocked periods: the client caps from the cached view and asks with a warning confirm', () => {
    assert.match(pro, /flexCap\(/);
    assert.match(app, /tone: 'warning'/);
    assert.match(app, /engine\.flexCap\(length\)/);
    assert.match(read('pro.js'), /data-badd-row/);
    assert.match(css, /\.blocked-row/);
});
test('pomodoro auto break: off by default, server-refused under strict modes, applied before the timer starts', () => {
    assert.match(ft, /autoBreak:false/);
    assert.match(ft, /autoStart\(/);
    assert.match(ft, /releaseAuto\(/);
    assert.match(bs, /'AUTO_STRICT'/);
    assert.match(bs, /timer_end/);
});
test('mobile: the Unassigned text tag is hidden below 640px, the icon stays', () => {
    assert.match(css, /@media \(max-width: 639px\) \{ \.today-context-badge\.is-unassigned \.ctx-text \{ display: none; \}/);
    assert.match(app, /className = 'ctx-text'/);
});
test('calendar multiselect: a clone of Today\'s bar and button, icon-only on mobile', () => {
    assert.match(html, /id="calSelectBtn"/);
    assert.match(html, /class="icon-only-btn select-mode-btn" id="calSelectBtn"/);
    assert.match(cal, /cloneById\('batchActionBar', 'calBatchBar'\)/);
    for (const m of ['batchTagsModal', 'batchPriorityModal', 'batchDueDateModal', 'batchBonusModal', 'batchStatusModal']) assert.ok(cal.includes("'" + m + "'"), m);
    assert.match(cal, /check-square/);
    assert.match(cal, /row-selected/);
    assert.match(cal, /setDeleteMode/);
    assert.ok(!html.includes('id="calBulkBar"'));
});
