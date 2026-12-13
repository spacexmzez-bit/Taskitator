// Phase 7.17.1: date grammar, date cards (joining, dismissed words, &&), quick subtask cards on space,
// date order setting, removable unsaved subtasks, and the consecutive "?" guide.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const read = f => fs.readFileSync(new URL('./' + f, import.meta.url), 'utf8');
const comp = read('components.js'), html = read('index.html'), settings = read('settings.html'), css = read('style.css');

const ctx = {}; vm.createContext(ctx);
vm.runInContext(comp.slice(comp.indexOf('// <<< MODULE_START: nlp-date.js >>>'), comp.indexOf('// <<< MODULE_END: nlp-date.js >>>')).replace('(globalThis)', '(this)'), ctx);
const D = ctx.TaskitatorNlpDate;
const T = '2026-12-13'; // a Sunday; default weekend Friday-Saturday
const r = (x, o) => D.resolve(x, T, o);

test('words: today, tomorrow, weekdays (next one after today, never today), Arabic forms', () => {
    for (const w of ['today', 'tod', 'TOD', 'اليوم']) assert.equal(r(w), T, w);
    for (const w of ['tomorrow', 'tom', 'غدا', 'بكرة']) assert.equal(r(w), '2026-12-14', w);
    assert.equal(r('sun'), '2026-12-20', 'today is Sunday');
    assert.equal(r('monday'), '2026-12-14');
    assert.equal(r('fri'), '2026-12-18');
    assert.equal(r('tmr'), null, 'not in the 7.17.1 list');
    assert.equal(r('next mon'), null, 'not in the 7.17.1 list');
});

test('next weekend = first day of the weekend; next week = first day after it (both from Settings)', () => {
    assert.equal(r('next weekend'), '2026-12-18');
    assert.equal(r('next week'), '2026-12-20');
    assert.equal(r('next weekend', { weekendStart: 6, weekendEnd: 0 }), '2026-12-19');
    assert.equal(r('next week', { weekendStart: 6, weekendEnd: 0 }), '2026-12-14');
    assert.equal(D.resolve('next weekend', '2026-12-18'), '2026-12-25', 'on the first weekend day it is the next one');
});

test('next month: the same date next month, or not a date at all', () => {
    assert.equal(r('next month'), '2027-01-13');
    assert.equal(D.resolve('next month', '2027-01-31'), null, 'no 31 February: stays text');
    assert.equal(D.resolve('next month', '2026-12-31'), '2027-01-31');
});

test('month in words: European with slashes, American with spaces and an optional comma', () => {
    assert.equal(r('10/jan/2026'), '2026-01-10');
    assert.equal(r('10/jan'), '2027-01-10');
    assert.equal(r('jan 10, 2026'), '2026-01-10');
    assert.equal(r('jan 10 2026'), '2026-01-10');
    assert.equal(r('jan 10'), '2027-01-10');
    assert.equal(r('jan 10,'), '2027-01-10');
    assert.equal(r('jan 10th'), '2027-01-10');
    assert.equal(r('5 jan'), null, 'day before a month name needs the slash form');
    assert.equal(r('10-jan-2026'), null, 'no hyphens');
});

test('month in numbers follows the Date order setting (European by default); ISO is refused', () => {
    assert.equal(r('10/1/2026'), '2026-01-10');
    assert.equal(r('10/1'), '2027-01-10');
    assert.equal(r('1/10/2026', { order: 'us' }), '2026-01-10');
    assert.equal(r('1/10', { order: 'us' }), '2027-01-10');
    assert.equal(r('13/13'), null);
    assert.equal(r('2026/01/05'), null);
    assert.equal(r('2026-01-05'), null);
    assert.equal(r('10/1/26'), null, 'four-digit years only');
});

test('parts of a month and year', () => {
    assert.equal(r('jan'), '2027-01-01');
    assert.equal(r('first of jan'), '2027-01-01');
    assert.equal(r('jan 1st'), '2027-01-01');
    assert.equal(r('dec'), '2027-12-01', '1 Dec already passed');
    assert.equal(D.resolve('first of jan', '2026-12-30'), '2027-01-01', 'even on the 30th');
    assert.equal(r('2027'), '2027-01-01');
    assert.equal(r('2026'), null, 'a bare year must be later than this year');
    assert.equal(r('first of 2027'), '2027-01-01');
    assert.equal(r('2027 1st'), '2027-01-01');
    assert.equal(r('2027 jan'), '2027-01-01');
    assert.equal(r('2027 jan 1st'), '2027-01-01');
    assert.equal(r('2027 mar 5th'), '2027-03-05');
});

test('years: none written = the next one; written = kept (overdue if past); a second year is not part of the date', () => {
    assert.equal(D.resolve('jan 10', '2026-03-10'), '2027-01-10');
    assert.equal(r('dec 13'), T);
    assert.equal(r('jan 10, 2025'), '2025-01-10');
    assert.equal(r('jan 6, 2028 2027'), null);
    assert.equal(r('feb 29'), null, '2027 is not a leap year');
    assert.equal(r('feb 29, 2028'), '2028-02-29');
});

test('tail: the longest phrase (up to 3 words) that ends the text', () => {
    assert.equal(D.tail('Read first of jan', T).raw, 'first of jan');
    assert.equal(D.tail('Call mom next weekend', T).raw, 'next weekend');
    assert.equal(D.tail('Read chapter', T), null);
    assert.equal(D.find, undefined, 'quick subtasks no longer parse dates');
});

// ---- title field cards ----
test('cards: one word after a card joins only if the whole is still a date; otherwise it stays text', () => {
    assert.match(comp, /const word = plain\.trim\(\), raw = card\.getAttribute\('data-raw'\) \+ ' ' \+ word;/);
    assert.match(comp, /if \(!date\) return true;\s*const chipData = dateChip\(date, raw, contextType, card\.getAttribute\('data-prev'\) \|\| ''\);/);
    assert.match(comp, /caret = mergeRun\(node, caret\);/, 'words split over text nodes are one run');
});

test('cards: removing one leaves dismissed words that never re-parse until edited', () => {
    assert.match(comp, /span\.className = 'nlp-dismissed'; span\.setAttribute\('data-raw', raw\); span\.textContent = raw;/);
    assert.match(comp, /if \(span\.textContent !== span\.getAttribute\('data-raw'\)\) span\.replaceWith\(\.\.\.span\.childNodes\);/);
    assert.match(comp, /if \(node\.parentElement\?\.closest\('\.nlp-dismissed'\)\) return;/);
    assert.match(comp, /due\.value = chip\.getAttribute\('data-prev'\) \|\| '';/, 'the earlier due date comes back');
});

test('&&: the parent date in the title (Create Task parent, Task Details parent picker); no parent date = text', () => {
    assert.match(comp, /document\.getElementById\(contextType === 'edit' \? 'editTaskParentSelect' : 'creationParentId'\)\?\.value/);
    assert.match(comp, /if \(!date\) return true;   \/\/ no parent date: && stays text/);
    assert.match(comp, /const label = \(kind === 'parent' \? 'Parent date: ' : ''\) \+ dateLabel\(date\);/);
    assert.match(comp, /card\.getAttribute\('data-kind'\) === 'parent' \? null/, 'nothing joins a parent-date card');
});

test('settings: Date order under Day & week, saved as date_order (eu default) and read by the title parser', () => {
    assert.match(settings, /<select id="dateOrderSelect" aria-describedby="dateOrderHint">\s*<option value="eu">European: day\/month/);
    assert.match(settings, /if \(dateOrderSelect\) settings\.date_order = dateOrderSelect\.value === 'us' \? 'us' : 'eu';/);
    assert.match(settings, /dayStartHourSelect, dateOrderSelect\]\.forEach/);
    assert.match(comp, /return \{ order: st\.date_order === 'us' \? 'us' : 'eu', weekendStart: st\.weekend_start \?\? 5, weekendEnd: st\.weekend_end \?\? 6 \};/);
});

// ---- quick subtasks ----
test('quick subtasks: no date words; && sets the parent date (at save for Create Task rows)', () => {
    assert.doesNotMatch(comp, /TaskitatorNlpDate\?\.find|NlpDate\?\.tail\(titleInput/);
    assert.match(comp, /q\.parent = \/\(\?:\^\|\\s\)&&\(\?=\\s\|\$\)\/\.test\(q\.text\);/);
    assert.match(comp, /due_date: qv\.parent \? \(newTask\.due_date \|\| ''\) : '',/);
    assert.match(comp, /due_date: quick\.parent \? \(document\.getElementById\('editTaskDueDate'\)\?\.value \|\| parentTask\.due_date \|\| ''\) : '',/);
});

test('quick subtask fields: cards on space, removable back to text, tokens added on Enter; range text is left alone', () => {
    const fn = comp.slice(comp.indexOf('function quickInputChips('), comp.indexOf('const buildDetailSubtask'));
    assert.match(fn, /if \(e\.key !== ' ' \|\| e\.isComposing/);
    assert.match(fn, /if \(\/\\\{num==\[\^\}\]\*\$\/i\.test\(input\.value\.slice\(0, pos\)\)\) return;/);
    assert.match(fn, /tokens: \(\) => \[st\.bonus && '\$\$', st\.priority\?\.raw, st\.project\?\.raw, \.\.\.st\.tags\.map\(t => t\.raw\), st\.parent && '&&'\]\.filter\(Boolean\)/);
    assert.match(fn, /const putBack = raw =>/);
    assert.match(comp, /const full = \[text, \.\.\.extra\]\.join\(' '\)\.trim\(\);/);
    assert.match(comp, /input\?\._quickChips\?\.tokens\(\)\.length/, '+ works with only cards');
    assert.match(css, /\.quick-input-chips\[hidden\] \{ display: none; \}/);
});

test('quick subtask cards in a real DOM: space makes a card, removing it puts the text back, Enter adds the tokens', async () => {
    const fnSrc = comp.slice(comp.indexOf('function quickInputChips('), comp.indexOf('const buildDetailSubtask'));
    const listeners = {}, input = { value: '', selectionStart: 0, setSelectionRange(a) { this.selectionStart = a; }, focus() {}, addEventListener: (t, f) => { listeners[t] = f; } };
    const box = { kids: [], replaceChildren() { this.kids = []; }, appendChild(n) { this.kids.push(n); }, get childNodes() { return this.kids; }, hidden: true };
    const els = [];
    const document = { createElement: () => { const el = { className: '', innerHTML: '', setAttribute() {}, querySelector: () => ({ addEventListener: (t, f) => { el.remove = f; } }) }; els.push(el); return el; } };
    const c = vm.createContext({ document, host: { catalogs: { addTag() {} } },
        nlpEntryFor: t => t === '!1' ? { kind: 'priority', value: 'p1', raw: '!1' } : t.startsWith('@') ? { kind: 'tag', value: t.slice(1), raw: t } : null,
        quickChipNodes: (v, d, onRemove) => [v.priority_id && { kind: 'priority', onRemove }, ...v.tags.map(t => ({ kind: 'tag', t, onRemove }))].filter(Boolean) });
    vm.runInContext(fnSrc + '; this.make = quickInputChips;', c);
    const chips = c.make(input, box, () => '2027-01-01');
    const space = () => { let prevented = false; listeners.keydown({ key: ' ', preventDefault() { prevented = true; } }); return prevented; };
    input.value = 'Read !1'; input.selectionStart = 7; assert.equal(space(), true); assert.equal(input.value, 'Read ');
    input.value = 'Read @school'; input.selectionStart = 12; space();
    input.value = 'Read &&'; input.selectionStart = 7; space();
    input.value = 'Read !nope'; input.selectionStart = 10; assert.equal(space(), false, 'unknown names stay text');
    input.value = 'L {num==1-4,[1-2:!1'; input.selectionStart = input.value.length; assert.equal(space(), false, 'tokens inside a range stay in the range');
    assert.deepEqual(Array.from(chips.tokens()), ['!1', '@school', '&&']);
    input.value = 'Read';
    box.kids.find(k => k.kind === 'tag').onRemove('tag', 'school');
    assert.equal(input.value, 'Read @school'); assert.deepEqual(Array.from(chips.tokens()), ['!1', '&&']);
    chips.clear(); assert.deepEqual(Array.from(chips.tokens()), []);
});

test('Task Details: subtasks added and not saved yet (including consecutive batches) can be removed', () => {
    assert.match(comp, /if \(!saved && !manualSort\) \{\s*const rm = document\.createElement\('button'\);/);
    assert.match(comp, /for \(let k = all\.length - 1; k >= 0; k--\) if \(gone\.has\(all\[k\]\.id\) && !liveTask\(all\[k\]\.id\)\) all\.splice\(k, 1\);/);
});

test('the "?" guide explains lists, ranges and parameters; Help has the full guide', () => {
    const tip = comp.slice(comp.indexOf('const consecutiveHelpHtml'), comp.indexOf("for (const [btnId, helpId]"));
    assert.match(tip, /\{num==1,2,4-6\}/); assert.match(tip, /\[part:parameters\]/); assert.match(tip, /the first written wins/);
    assert.doesNotMatch(tip, /Auto create/);
    const help = html.slice(html.indexOf('id="help-p-auto"'), html.indexOf('id="help-p-study"'));
    assert.match(help, /\{num==1,2,4-6,9,11-13\}<\/code> creates 1, 2, 4, 5, 6, 9, 11, 12 and 13/);
    assert.match(help, /Lesson \{num==1-10,\[1-4:!1,@school_5-10:!3\]\}/);
    assert.match(html, /<b>Number dates in task titles<\/b> \(European by default\)/);
});
