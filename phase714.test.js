// Phase 7.14: calendar multiselect wiring, and quick subtask NLP (parse on space, chip removal restores the token).
// Structural checks: the DOM-heavy parts run in the browser, so these pin the wiring and the rules that must not regress.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = f => fs.readFileSync(new URL('./' + f, import.meta.url), 'utf8');
const html = read('index.html'), cal = read('views/calendar.js'), sw = read('sw.js');
const comp = read('components.js'), css = read('style.css');

test('markup: Select button sits in the title row next to Refresh and Today', () => {
    const row = html.slice(html.indexOf('id="calTitleActions"'), html.indexOf('</span></div>', html.indexOf('id="calTitleActions"')));
    assert.match(row, /id="calRefreshBtn"/);
    assert.match(row, /id="todayJumpBtn"/);
    assert.match(row, /id="calSelectBtn"[^>]*aria-pressed="false"/);
});

test('markup: bulk bar offers every bulk action and no completion or batch review', () => {
    const bar = html.slice(html.indexOf('id="calBulkBar"'), html.indexOf('id="calBulkCancel"'));
    for (const op of ['delete', 'tags', 'priority', 'due', 'early', 'bonus_on', 'bonus_off', 'count_on', 'count_off']) {
        assert.match(bar, new RegExp(`value="${op}"`));
    }
    assert.ok(!/value="(complete|review)"/.test(bar));
    assert.ok(!/batch-?review/i.test(bar));
});

test('wiring: bulk script loads before the calendar and is cached for offline', () => {
    assert.ok(html.indexOf('src="bulk-actions.js"') > 0);
    assert.ok(html.indexOf('src="bulk-actions.js"') < html.indexOf('src="views/calendar.js"'));
    assert.match(sw, /'\.\/bulk-actions\.js'/);
});

test('calendar: bulk apply goes through the shared rules and saves the array it changed', () => {
    assert.match(cal, /B\.apply\(tasks, ids, op, value, bulkContext\(\)\)/);
    // Regression guard: bulkContext must not reload storage, which would swap the array out from under apply().
    const body = cal.slice(cal.indexOf('function bulkContext()'), cal.indexOf('async function applyBulk()'));
    assert.ok(!/loadData\(\)/.test(body));
});

// Phase 7.15 reversed this: dimmed context rows can be selected (see phase715.test.js).
test('calendar: dimmed context rows are selectable since 7.15', () => {
    assert.match(cal, /else toggleSelected\(task\.id\)/);
    assert.doesNotMatch(cal, /pick\.disabled = !isFlag;/);
});

test('calendar: navigation clears the selection so the bar never acts on hidden tasks', () => {
    assert.match(cal, /'prevMonthBtn', 'nextMonthBtn', 'todayJumpBtn', 'calTabCalendar', 'calTabUnassigned'/);
    assert.match(cal, /selectedIds\.clear\(\)/);
});

test('calendar: delete asks for confirmation and completion is not reachable from the bar', () => {
    assert.match(cal, /if \(op === 'delete'\) \{\s*const ok = await window\.TaskitatorConfirm/);
    assert.ok(!/op === 'complete'/.test(cal));
});

test('styles: bar, checkbox and selected-row rules exist', () => {
    for (const sel of ['.cal-bulk-bar {', '.cal-select-check {', '.task-row.cal-selected {']) assert.ok(css.includes(sel), sel);
});

test('subtask NLP: space commits a resolved token, unknown names stay literal', () => {
    const fn = comp.slice(comp.indexOf('const nlpEntryFor ='), comp.indexOf('const quickChipNodes'));
    assert.match(fn, /if \(one\.bonus\)/);
    assert.match(fn, /if \(one\.priority\)/);
    assert.match(fn, /if \(one\.project\)/);
    assert.match(fn, /if \(one\.tags\.length\)/);
    assert.match(fn, /return null;/);
    const row = comp.slice(comp.indexOf('const restoreRaw = (kind, value)'), comp.indexOf('drawChips();\n                div.querySelector(\'.action-del-btn\')'));
    assert.match(row, /if \(e\.key !== ' '/);
    assert.match(row, /if \(!entry\) return;/);
    assert.match(row, /if \(entry\.isNew\) host\.catalogs\.addTag/);
});

test('subtask NLP: removing any chip puts its literal token back into the text', () => {
    const drawer = comp.slice(comp.indexOf('const drawChips = () => {'), comp.indexOf('const titleInput = div.querySelector'));
    assert.match(drawer, /restoreRaw\('bonus', null\)/);
    assert.match(drawer, /restoreRaw\(kind, value\);/);
    const restore = comp.slice(comp.indexOf('const restoreRaw = (kind, value)'), comp.indexOf('// Phase 7.14: pressing space'));
    assert.match(restore, /titleInput\.value = \(text \? text \+ ' ' : ''\) \+ hit\.raw;/);
});

test('subtask NLP: a row keeps the literal token of each chip it shows', () => {
    const init = comp.slice(comp.indexOf('div._quick = { bonus: q.bonus'), comp.indexOf('const restoreRaw = (kind, value)'));
    assert.match(init, /raw: \[\]/);
    assert.match(init, /\\\$\\\$\|\[#!@\]/);
});
