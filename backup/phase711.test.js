// Phase 7.11: create tasks from the calendar (day "+", double-click, New task button); Study recurrence is now Study plans.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = f => fs.readFileSync(new URL('./' + f, import.meta.url), 'utf8');
const cal = read('views/calendar.js'), html = read('index.html');

test('calendar: day plus, double-click and New task button open the create form with that date', () => {
    assert.match(cal, /function createFromCalendar\(dateStr\)/);
    assert.match(cal, /TaskitatorApp\.openTaskCreationModal\(null, 'Create New Task'\)/);
    assert.match(cal, /due\.value = dateStr/);
    assert.match(cal, /cell\.addEventListener\('dblclick'/);
    assert.match(cal, /addBtn\.className = 'cal-cell-add'/);
    assert.match(cal, /getElementById\('calAddTaskBtn'\)\?\.addEventListener\('click', \(\) => createFromCalendar\(selectedDateStr\)\)/);
    assert.match(html, /id="calAddTaskBtn"/);
});
test('calendar: grid refreshes after create, edit or delete; completing stays blocked', () => {
    assert.match(cal, /'taskitator-task-created', 'taskitator-tasks-updated'/);
    assert.match(cal, /showCalendarCompleteNote\(\)/);
    assert.match(cal, /origin: 'calendar'/);
});
test('rename: no "Study recurrence" or "Smart study recurrence" is left in the app', () => {
    for (const f of ['app.js', 'components.js', 'worker.js', 'index.html', 'study-plans.js', 'pro/study-plan.js', 'pro/smart-study.js', 'locales/ar.js'])
        assert.ok(!/study recurrence/i.test(read(f)), f);
    assert.match(read('pro/study-plan.js'), /Study plans · Pro/);
    assert.match(read('components.js'), /proButton\('Study plans'/);
    assert.ok(read('locales/ar.js').includes('"Study plans · Pro": "خطط الدراسة · برو"'));
});
