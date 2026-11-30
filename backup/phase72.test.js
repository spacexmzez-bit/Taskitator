// Phase 7.2: Collab. Behaviour on the real Universe rules is in uni/collab.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = f => fs.readFileSync(new URL('./' + f, import.meta.url), 'utf8');

test('Worker routes /collab/ to CollabService, which runs the Pro gate itself (Phase 7.5)', () => {
    const w = read('worker.js');
    assert.match(w, /const collabRoute = path\.startsWith\('\/collab\/'\)/);
    assert.match(w, /await this\.collab\.handle\(identity, path, method/);
});

test('Friends view creates and accepts collabs through /collab/ (Phase 7.5 replaced the Universe-based group)', () => {
    const ui = read('friends-ui.js');
    assert.match(ui, /act\('\/collab\/create', \{ title: name\.value\.trim\(\), ids \}/);
    assert.match(ui, /act\('\/collab\/accept', \{ id: c\.id \}/);
    assert.match(read('index.html'), /id="help-p-collab"/);
});
