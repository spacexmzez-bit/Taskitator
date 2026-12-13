// Phase 7.17: confirmation tiers, Emergency Bypass daily cap (client side) and local-only note extraction.
// (Date words and ranges were reworked in Phase 7.17.1: see phase7171.test.js and phase65.test.js.)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const read = f => fs.readFileSync(new URL('./' + f, import.meta.url), 'utf8');
const comp = read('components.js'), app = read('app.js'), html = read('index.html'), css = read('style.css'), worker = read('worker.js');

// ---- ranges and values ----
const E = vm.runInNewContext(comp.slice(comp.indexOf('const SmartCriteriaEngine = {'), comp.indexOf('window.TaskitatorSmartCriteria')) + '; SmartCriteriaEngine', { window: { TaskitatorNotify() {} } });



test('confirmation tiers: no values 10/20, with values 5/10', () => {
    assert.deepEqual([10, 11, 20, 21].map(n => E.rangeTier(n, false)), ['none', 'theme', 'theme', 'alarm']);
    assert.deepEqual([5, 6, 10, 11].map(n => E.rangeTier(n, true)), ['none', 'theme', 'theme', 'alarm']);
});

test('confirmations are in-app (no browser popup); alarm is red on every theme and louder on the red theme', () => {
    const fn = comp.slice(comp.indexOf('// Phase 7.17.1: consecutive ranges (Auto create is gone).'), comp.indexOf('// Phase 7.17.1: the quick subtask fields turn'));
    assert.match(fn, /window\.TaskitatorConfirm\(/); assert.doesNotMatch(fn, /window\.confirm\(/);
    assert.match(fn, /tone: tier === 'alarm' \? 'alarm' : 'primary'/);
    assert.match(comp, /band\.className = 'confirm-alarm-band';/);
    assert.match(css, /\.confirm-alarm \{[^}]*#ef4444/);
    assert.match(css, /html\[data-palette="fictional"\] \.confirm-alarm \{/);
    assert.match(css, /prefers-reduced-motion: reduce\) \{ html\[data-palette="fictional"\] \.confirm-alarm \{ animation: none; \}/);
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
    assert.match(read('sw.js'), /CACHE_NAME = 'taskitator-phase4-v96'/);
});
