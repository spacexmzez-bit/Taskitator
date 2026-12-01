// Phase 7.13.1: calendar header actions, first press selects / second creates, no cell "+", dimmed rows fully usable.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
const read = f => fs.readFileSync(new URL('./' + f, import.meta.url), 'utf8');
const cal = read('views/calendar.js'), html = read('index.html'), css = read('style.css'), shell = read('shell-router.js');
test('Today and Refresh sit in the title row', () => {
    const row = html.slice(html.indexOf('id="shellTitleRow"'), html.indexOf('id="shellTitleRow"') + 900);
    assert.match(row, /id="todayJumpBtn"/); assert.match(row, /id="calRefreshBtn"/);
    assert.ok(!/nav-right">\s*<button class="icon-btn" id="todayJumpBtn"/.test(html));
    assert.match(shell, /calTitleActions/); assert.match(cal, /calRefreshBtn[^\n]*refreshCalendar/);
    assert.match(css, /cal-refresh-label \{ display: none/);
});
test('first press selects, further press creates; no cell plus, no dblclick', () => {
    assert.ok(!cal.includes('cal-cell-add')); assert.ok(!cal.includes('dblclick'));
    assert.match(cal, /if \(selectedDateStr === dateStr\) \{ createFromCalendar\(dateStr\); return; \}/);
    assert.ok(!css.includes('.cal-cell-add'));
});
test('dimmed rows are not click-blocked', () => {
    assert.ok(!/classList\.add\('muted-breadcrumb'/.test(cal));
    assert.match(cal, /classList\.add\('cal-dimmed'\)/);
    assert.ok(!/\.cal-dimmed[^{]*\{[^}]*pointer-events/.test(css));
});
