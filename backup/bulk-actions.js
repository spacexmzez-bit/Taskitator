/* Phase 7.14: bulk actions for the calendar multiselect.
   Same rules as the Tasks batch bar (app.js): every guard that a single change would hit is checked per task, and a task
   that can't change is skipped with a reason instead of changing silently. Rule primitives (deletion, deadlines, early
   dates, counting, bonus shield) are passed in through `ctx`, so this file holds no DOM and no globals and can be tested
   in Node. Completion is deliberately not an operation. Batch review is not part of bulk actions. */
(function (root) {
    const OPS = ['delete', 'tags', 'priority', 'due', 'early', 'bonus_on', 'bonus_off', 'count_on', 'count_off'];
    const DATE = /^\d{4}-\d{2}-\d{2}$/;
    const ONLY_ACTIVE = 'Only active tasks can be changed in bulk.';

    function apply(tasks, ids, op, value, ctx) {
        if (!OPS.includes(op)) throw new Error('Unknown bulk operation: ' + op);
        const byId = new Map(tasks.map(t => [t.id, t]));
        const picked = [...new Set(ids || [])].map(id => byId.get(id)).filter(Boolean);
        const skipped = [];
        const skip = (t, reason) => skipped.push({ id: t.id, title: t.title, reason });
        let changed = 0;

        if (op === 'delete') {
            const visited = new Set();
            const markTrash = id => {
                if (visited.has(id)) return;
                visited.add(id);
                const target = byId.get(id);
                if (target && target.status !== 'trash') {
                    target.status = 'trash';
                    changed++;
                    if (ctx.onTrash) ctx.onTrash(id);
                }
                tasks.filter(t => t.parent_id === id).forEach(k => markTrash(k.id));
            };
            for (const t of picked) {
                if (t.status === 'trash') continue;
                // Re-check at the moment of deleting: state may have changed since the selection was made.
                const err = ctx.deletionError(t.id);
                if (err) { skip(t, err); continue; }
                markTrash(t.id);
            }
            return { changed, skipped };
        }

        if (op === 'early') {
            if (!DATE.test(String(value || ''))) throw new Error('Choose a valid early date.');
            const res = ctx.early.set(tasks, picked.map(t => t.id), value, ctx.today);
            for (const x of res.skipped || []) skipped.push({ id: x.id, title: x.title, reason: x.reason });
            return { changed: res.set.length, skipped };
        }

        if (op === 'due' && !DATE.test(String(value || ''))) throw new Error('Choose a valid due date.');

        for (const t of picked) {
            if (t.status !== 'active') { skip(t, ONLY_ACTIVE); continue; }

            if (op === 'tags') {
                t.tags = Array.from(new Set(value || []));
                changed++;
            } else if (op === 'priority') {
                t.priority_id = value;
                changed++;
            } else if (op === 'due') {
                // A deadlined task moves only between today and its deadline (AI-locked or shielded ones too).
                if (ctx.deadline.has(t)) {
                    if (ctx.deadline.fits(t, value, ctx.today)) { t.due_date = value; changed++; }
                    else skip(t, 'Its planned day must stay between today and its deadline.');
                    continue;
                }
                // An overdue AI-locked task can't be postponed without Emergency Bypass.
                if (t.ai_locked && t.due_date && t.due_date < ctx.today && !ctx.bypass) {
                    skip(t, 'Overdue AI-locked task: postponing needs proof or Emergency Bypass.');
                    continue;
                }
                t.due_date = value;
                changed++;
            } else if (op === 'bonus_on' || op === 'bonus_off') {
                const makeBonus = op === 'bonus_on';
                if (Boolean(t.is_bonus) === makeBonus) continue;
                if (makeBonus && !ctx.bypass && (t.strict_prerequisites || ctx.shieldedAncestor(t.id))) { skip(t, 'Shielded: needs Emergency Bypass to become bonus.'); continue; }
                // AI-audited tasks can't be bonus work (existing combinations stay until changed).
                if (makeBonus && (t.ai_locked || t.require_ai_proof)) { skip(t, 'AI-audited tasks can’t be bonus work.'); continue; }
                if (makeBonus && ctx.stopsCounting(t)) { skip(t, 'Locked until today’s tasks are finished or Emergency Bypass is on.'); continue; }
                t.is_bonus = makeBonus;
                if (makeBonus) delete t.dynamic_bonus;
                changed++;
            } else if (op === 'count_on' || op === 'count_off') {
                const count = op === 'count_on';
                if (ctx.isBonusTask(t) && ctx.statusLimited) { skip(t, 'Bonus tasks can’t count in Limited mode.'); continue; }
                if (ctx.statusCurrent(t) === count) continue;
                if (!count && ctx.statusLocked && ctx.dueNow(t)) { skip(t, 'Locked until all of today’s tasks are finished or Emergency Bypass is on.'); continue; }
                t.status_count = count;
                changed++;
            }
        }
        return { changed, skipped };
    }

    root.TaskitatorBulk = { OPS, apply };
    if (typeof module !== 'undefined' && module.exports) module.exports = root.TaskitatorBulk;
})(typeof window !== 'undefined' ? window : globalThis);
