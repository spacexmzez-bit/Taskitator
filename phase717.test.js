// Phase 7.17: date words (titles and quick subtasks), ranges and values, confirmation tiers,
// Emergency Bypass daily cap (client side) and local-only note extraction.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const read = f => fs.readFileSync(new URL('./' + f, import.meta.url), 'utf8');
const comp = read('components.js'), app = read('app.js'), html = read('index.html'), css = read('style.css'), worker = read('worker.js');

const dateSrc = comp.slice(comp.indexOf('// <<< MODULE_START: nlp-date.js >>>'), comp.indexOf('// <<< MODULE_END: nlp-date.js >>>'));
const ctx = {}; vm.createContext(ctx); vm.runInContext(dateSrc.replace('(globalThis)', '(this)'), ctx);
const D = ctx.TaskitatorNlpDate;
const T = '2026-12-12'; // a Saturday

test('date words: today, tomorrow and Arabic forms', () => {
    for (const w of ['tod', 'today', 'TODAY', 'اليوم']) assert.equal(D.resolve(w, T), T, w);
    for (const w of ['tom', 'tmr', 'tomorrow', 'غدا', 'بكرة']) assert.equal(D.resolve(w, T), '2026-12-13', w);
});

test('date words: a weekday is the next one after today, never today', () => {
    assert.equal(D.resolve('sat', T), '2026-12-19', 'today is Saturday');
    assert.equal(D.resolve('sun', T), '2026-12-13');
    assert.equal(D.resolve('mon', T), '2026-12-14');
    assert.equal(D.resolve('next monday', T), '2026-12-14');
    assert.equal(D.resolve('Thurs', T), '2026-12-17');
});

test('date words: next week, next month (clamped)', () => {
    assert.equal(D.resolve('next week', T), '2026-12-19');
    assert.equal(D.resolve('next month', T), '2027-01-12');
    assert.equal(D.resolve('next month', '2027-01-31'), '2027-02-28');
    assert.equal(D.resolve('next', T), null);
});

test('date words: months are always the next one unless a year is written', () => {
    assert.equal(D.resolve('jan', T), '2027-01-01');
    assert.equal(D.resolve('dec', T), '2027-12-01', '1 Dec already passed');
    assert.equal(D.resolve('dec', '2026-12-01'), '2026-12-01', 'the 1st itself is not past');
    assert.equal(D.resolve('jan 5', '2026-03-10'), '2027-01-05', 'a January date typed in March goes to next year');
    assert.equal(D.resolve('5 jan', T), '2027-01-05');
    assert.equal(D.resolve('jan 5th', T), '2027-01-05');
    assert.equal(D.resolve('dec 12', T), T);
    assert.equal(D.resolve('dec 11', T), '2027-12-11');
    assert.equal(D.resolve('jan 5 2026', T), '2026-01-05', 'a written year is kept, so it is overdue');
    assert.equal(D.resolve('5 jan 2026', T), '2026-01-05');
    assert.equal(D.resolve('january 2028', T), '2028-01-01');
    assert.equal(D.resolve('2026-01-05', T), '2026-01-05');
    assert.equal(D.resolve('feb 30', T), null);
    assert.equal(D.resolve('feb 29', T), null, '2027 is not a leap year');
    assert.equal(D.resolve('٥ jan', T), '2027-01-05', 'Arabic digits');
});

test('date words: plain words and numbers are not dates', () => {
    for (const w of ['Read', '5', '2027', 'week', 'month', '{num==1}', 'jan5']) assert.equal(D.resolve(w, T), null, w);
});

test('date tail (typing): the longest phrase that ends the text', () => {
    assert.deepEqual({ ...D.tail('Read chapter 5 jan ', T) }, { date: '2027-01-05', start: 13, raw: '5 jan' });
    assert.equal(D.tail('Call mom next month', T).raw, 'next month');
    assert.equal(D.tail('Read Mar', T).date, '2027-03-01', 'ordinary words become dates; the card is removable');
    assert.equal(D.tail('Read chapter', T), null);
});

test('date find (quick subtasks): the first phrase anywhere, longest first', () => {
    const hit = D.find('Read 5 jan chapter', T);
    assert.equal(hit.date, '2027-01-05'); assert.equal(hit.raw, '5 jan'); assert.equal('Read 5 jan chapter'.slice(hit.start, hit.end), '5 jan');
    assert.equal(D.find('Lesson {num==3} tom', T).date, '2026-12-13');
    assert.equal(D.find('nothing here', T), null);
});

test('title field: date card sets the due date, joins a following number, and removing it restores the old date', () => {
    assert.match(comp, /data-type="date" data-id="\$\{esc\(date\)\}" data-raw="\$\{esc\(rawToken\)\}" data-prev="\$\{esc\(prev\)\}"/);
    assert.match(comp, /if \(!match\) \{ tryDate\(node, textBeforeCaret, range\.startOffset, contextType, div\); return; \}/);
    assert.match(comp, /const raw = prevChip\.getAttribute\('data-raw'\) \+ ' ' \+ word, date = D\.resolve\(raw, today\);/);
    assert.match(comp, /due\.value = chip\.getAttribute\('data-prev'\) \|\| '';/);
    assert.match(comp, /if \(!D \|\| !due \|\| due\.disabled\) return false;/, 'a locked due date is never changed');
    assert.match(comp, /const today = host\.clock\.today\(\);/, 'the logical day');
    assert.match(css, /\.nlp-date \{/);
});

test('quick subtasks: the date leaves the title and becomes the subtask due date (both panels)', () => {
    assert.match(comp, /const hit = window\.TaskitatorNlpDate\?\.find\(q\.text, host\.clock\.today\(\)\);/);
    assert.match(comp, /due_date: quick\.due \|\| '',/);
    assert.match(comp, /due_date: qv\.due \|\| '',/);
    assert.match(comp, /if \(v\.due\) chip\('nlp-date', 'date'/);
    assert.match(comp, /else if \(kind === 'date'\) v\.due = null;/);
});

// ---- ranges and values ----
const E = vm.runInNewContext(comp.slice(comp.indexOf('const SmartCriteriaEngine = {'), comp.indexOf('window.TaskitatorSmartCriteria')) + '; SmartCriteriaEngine', { window: { TaskitatorNotify() {} } });

test('ranges and values: each part gets its values; overlaps add up in order; skips still apply', () => {
    const r = E.expandConsecutiveRange('Lesson {num==1-10,[1-4:!1, 5-10:@school !3]}');
    assert.equal(r.ok, true); assert.equal(r.count, 10); assert.equal(r.params, true);
    assert.equal(r.items[0], 'Lesson {num==1} !1');
    assert.equal(r.items[4], 'Lesson {num==5} @school !3');
    const o = E.expandConsecutiveRange('X {num==1-6_3,[1-4:tom, 2:$$, 4-6:#Uni]} end');
    assert.deepEqual(Array.from(o.items), ['X {num==1} end tom', 'X {num==2} end tom $$', 'X {num==4} end tom #Uni', 'X {num==5} end #Uni', 'X {num==6} end #Uni']);
    assert.equal(E.expandConsecutiveRange('{num==1-3}').params, false);
});

test('ranges and values: anything unreadable creates nothing, with a generic message', () => {
    for (const bad of ['{num==1-10,[0-4:!1]}', '{num==1-10,[5-11:!1]}', '{num==1-10,[4-2:!1]}', '{num==1-10,[1-4]}', '{num==1-10,[1-4:]}',
        '{num==1-10,[]}', '{num==1-10,[1-4:!1}', '{num==1-10,1-4:!1}', '{num==1-10,[a:!1]}', '{num==10-1}']) {
        const r = E.expandConsecutiveRange(bad);
        assert.equal(r.ok, false, bad); assert.equal(r.error, E.RANGE_ERROR, bad);
        assert.doesNotMatch(r.error, /\{num|underscore|bracket|colon/i, 'errors never describe the format');
    }
});

test('confirmation tiers: no values 10/20, with values 5/10', () => {
    assert.deepEqual([10, 11, 20, 21].map(n => E.rangeTier(n, false)), ['none', 'theme', 'theme', 'alarm']);
    assert.deepEqual([5, 6, 10, 11].map(n => E.rangeTier(n, true)), ['none', 'theme', 'theme', 'alarm']);
});

test('confirmations are in-app (no browser popup); alarm is red on every theme and louder on the red theme', () => {
    const fn = comp.slice(comp.indexOf('// Phase 6.5: Auto create. One Pro check'), comp.indexOf('const buildDetailSubtask'));
    assert.match(fn, /window\.TaskitatorConfirm\(/); assert.doesNotMatch(fn, /window\.confirm\(/);
    assert.match(fn, /tone: tier === 'alarm' \? 'alarm' : 'primary'/);
    assert.match(comp, /band\.className = 'confirm-alarm-band';/);
    assert.match(css, /\.confirm-alarm \{[^}]*#ef4444/);
    assert.match(css, /html\[data-palette="fictional"\] \.confirm-alarm \{/);
    assert.match(css, /prefers-reduced-motion: reduce\) \{ html\[data-palette="fictional"\] \.confirm-alarm \{ animation: none; \}/);
});

test('ranges: the "?" tooltip does not explain values; Help does', () => {
    const tip = comp.slice(comp.indexOf('const consecutiveHelpHtml'), comp.indexOf('for (const [btnId, helpId]'));
    assert.doesNotMatch(tip, /\[1-4|values|up to 100/);
    const help = html.slice(html.indexOf('id="help-p-auto"'), html.indexOf('id="help-p-study"'));
    assert.match(help, /Lesson \{num==1-10,\[1-4:!1, 5-10:@school !3\]\}/);
    assert.match(help, /up to 10 subtasks are created at once; 11–20 ask first; 21 or more ask with a red warning/);
    assert.match(help, /up to 5 at once; 6–10 ask first; 11 or more ask with a red warning/);
});

// ---- Emergency Bypass daily cap (client) ----
test('bypass: every client shows and checks the daily cap', () => {
    assert.match(app, /Both Emergency Bypass uses for today have been used/);
    assert.match(app, /Uses remaining: \$\{dayLeft\}\/2 today, \$\{state\.uses_left\}\/4 this week/);
    assert.match(read('study-plans.js'), /if \(guarded && bypass\.day !== null && bypass\.day < 1\)/);
    assert.match(read('study-plans.js'), /and 1 of today\\'s 2 uses/);
    assert.match(read('settings.html'), /of 2 today/);
    assert.match(html, /1 of your 2 daily and 4 weekly bypasses/);
    assert.match(html, /<b>2 uses a day and 4 a week<\/b>/);
});

// ---- Distraction dump ----
test('note extraction is local: no AI call, no key, and the Worker refuses the notes format', () => {
    const fn = app.slice(app.indexOf('async function extractNotesBatch'), app.indexOf('// 10. Drawer UI Controller'));
    assert.doesNotMatch(fn, /executeModelCall|getApiKey|aiSelection|prompt|fetch\(/);
    assert.match(fn, /clean_text: String\(n\.text \|\| ''\)/);
    assert.match(worker, /\['criteria','criteria-edit','proof','batch-proof'\]\.includes\(payload\.taskitatorFormat\)/);
    assert.doesNotMatch(worker, /^\s*notes:jsonSchema/m);
    assert.doesNotMatch(html, /note cleanup|AI cleans spelling/);
});

test('an active bypass unlocks Extract All only: notes stay unreadable and Delete All stays hidden', () => {
    assert.match(app, /if \(!scratchpadBlocked\(\)\) return true;\s*try \{ return !!window\.TaskitatorEngine\?\.EmergencyManager\?\.isBypassActive\?\.\(\); \}/);
    assert.match(app, /if \(!scratchpadExtractOpen\(\)\) return \{success:false/);
    assert.match(app, /const extractOnly = notes\.length > 0 && window\.TaskitatorScratchpadExtractOpen\?\.\(\);/);
    assert.match(app, /if \(deleteAllBtn\) deleteAllBtn\.hidden = !!extractOnly;/);
    assert.match(html, /<p id="escrowBypassNote" class="escrow-bypass-note" hidden>/);
});

test('cache moved for 7.17', () => {
    assert.match(read('sw.js'), /CACHE_NAME = 'taskitator-phase4-v95'/);
});
