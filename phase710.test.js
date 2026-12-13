// Phase 7.10: quick subtask fields parse !priority, #project, @tag and $$ on Enter or +, never while typing.
// Auto create ranges carry the tokens to every subtask; ticking Consecutive / Auto create fills {num==X} / -Y once.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const read = f => fs.readFileSync(new URL('./' + f, import.meta.url), 'utf8');
const components = read('components.js');
const source = components.match(/\/\/ <<< MODULE_START: nlp-match\.js >>>([\s\S]*?)\/\/ <<< MODULE_END: nlp-match\.js >>>/)[1];
const context = vm.createContext({});
vm.runInContext(source.replace('})(globalThis);', '})(this);'), context);
const M = context.TaskitatorNlpMatch;
const plain = x => JSON.parse(JSON.stringify(x));

const cat = {
    priorities: () => [{ id: 'high', name: 'High', rank: 1 }, { id: 'med', name: 'Medium', rank: 2 }, { id: 'low', name: 'Low', rank: 3 }],
    projects: () => [{ id: 'inbox', name: 'Inbox' }, { id: 'uni', name: 'University' }],
    tags: () => ['reading', 'math']
};

test('parseQuick: priority by rank number or name, project, tag, bonus; tokens leave the title', () => {
    const q = plain(M.parseQuick('Chapter 4 !2 #University @reading $$', cat));
    assert.equal(q.text, 'Chapter 4');
    assert.equal(q.priority.id, 'med');
    assert.equal(q.project.id, 'uni');
    assert.deepEqual(q.tags, ['reading']);
    assert.equal(q.bonus, true);
    assert.equal(plain(M.parseQuick('x !high', cat)).priority.id, 'high');
});
test('parseQuick: unknown priority or project stays in the title; a new tag is created lower-cased', () => {
    const q = plain(M.parseQuick('Read #Nowhere !99 @New-Tag', cat));
    assert.equal(q.text, 'Read #Nowhere !99');
    assert.deepEqual(q.tags, ['new-tag']);
    assert.deepEqual(q.newTags, ['new-tag']);
    assert.equal(q.priority, null);
});
test('parseQuick: a later priority or project replaces the earlier one; repeated tags collapse; emails stay text', () => {
    const q = plain(M.parseQuick('t !1 !3 @math @math a@b.com', cat));
    assert.equal(q.priority.id, 'low');
    assert.deepEqual(q.tags, ['math']);
    assert.equal(q.text, 't a@b.com');
});
test('parseQuick: the range token survives untouched so Auto create can expand it afterwards', () => {
    assert.equal(plain(M.parseQuick('Chapter {num==1-5} !2 @tag', cat)).text, 'Chapter {num==1-5}');
});

test('wiring: both quick fields parse through quickParse and keep raw text for the Consecutive counter', () => {
    assert.match(components, /const quick = quickParse\(rawInput\);/);
    assert.match(components, /priority_id: quick\.priority \? quick\.priority\.id : host\.catalogs\.lowestPriority\(\)/);
    assert.match(components, /tags: quick\.tags\.slice\(\)/);
    assert.match(components, /const q = quickParse\(rawText\);/);
    // Phase 7.17.1: the field refills from its own text; its cards stay (their tokens are added on each Enter).
    assert.match(components, /if \(input\.value === ''\) input\.value = SmartCriteriaEngine\.incrementConsecutiveNum\(text\);/);
    assert.match(components, /const text = input\.value\.trim\(\), extra = chips\.tokens\(\);/);
});
test('wiring: the create modal keeps parsed values on the row and saves them with the subtask', () => {
    assert.match(components, /div\._quick = \{/);
    assert.match(components, /tags: \(qv\.tags \|\| \[\]\)\.slice\(\)/);
    assert.match(components, /priority_id: qv\.priority_id \|\| host\.catalogs\.lowestPriority\(\)/);
});
test('wiring: the quick fields make cards on space (Phase 7.17.1); their input listener just bumps the generation', () => {
    const m = components.match(/input\.addEventListener\('input', \(\) => \{([^}]*)\}\);/);
    assert.ok(m, 'the shared handler has an input listener');
    assert.match(m[1], /_quickGeneration/);
    assert.ok(!/parseQuick|quickParse|resolveToken|insertChip/.test(m[1]), 'typing itself does not parse');
    assert.match(components, /const chips = detailQuickSubtaskInput\._quickChips = quickInputChips\(detailQuickSubtaskInput, document\.getElementById\('detailQuickSubtaskChips'\)/);
    assert.match(components, /const chips = createQuickSubtaskInput\._quickChips = quickInputChips\(createQuickSubtaskInput, document\.getElementById\('createQuickSubtaskChips'\)/);
});
test('wiring: detail rows draw removable chips; ticking Consecutive fills the field once (Auto create is gone)', () => {
    assert.match(components, /window\.TaskitatorQuickChips\(child,/);
    assert.match(components, /' \{num==1\}'/);
    assert.match(components, /bindConsecutiveToggle\('createConsecutiveToggle', 'createConsecutiveNotice', 'createQuickSubtaskInput'\)/);
    assert.doesNotMatch(components, /bindAutoCreateToggle/);
});
