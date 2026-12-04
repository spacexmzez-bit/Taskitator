/* Early task (free since Phase 6.1.2; earlier called Early bonus). A task keeps its real due date; early_date adds an optional appearance on one earlier day.
   Shared by the browser and the Worker. Nothing here moves a due date or any other task. */
(function(root){
'use strict';
const ISO=/^\d{4}-\d{2}-\d{2}$/;
const date=s=>typeof s==='string'&&ISO.test(s)&&new Date(s+'T00:00Z').toISOString().slice(0,10)===s;
const index=tasks=>new Map((tasks||[]).filter(Boolean).map(t=>[t.id,t]));
// Own due date, else the nearest ancestor's. 'today' and empty values are not dates, so they never qualify.
function dueOf(by,task){let n=task;for(let i=0;n&&i<100;i++){if(date(n.due_date))return n.due_date;n=n.parent_id?by.get(n.parent_id):null;}return null;}
function reason(by,task,early,today){
 if(!task||task.status!=='active')return 'Only active tasks can be shown early.';
 if(task.recurrence_series_id)return 'Recurring tasks cannot be shown early.';
 if(task.smart_early_date)return 'Already shown early by Early Appearance.';
 if(task.deadline)return 'Tasks with a deadline can already be done any day before it.'; // Phase 7.8
 if(!date(early))return 'Choose a valid date.';
 if(early<today)return 'The early date cannot be in the past.';
 const due=dueOf(by,task);
 if(!due)return 'The task has no due date.';
 if(early>=due)return 'The early date must be before the due date ('+due+').';
 return null;
}
// Sets early_date on the selected tasks. A selected subtask under a selected, eligible parent is covered by the parent.
function set(tasks,ids,early,today){
 const by=index(tasks),pick=new Set(ids),result={set:[],covered:[],skipped:[]};
 const covered=t=>{for(let p=by.get(t.parent_id),i=0;p&&i<100;p=by.get(p.parent_id),i++)if(pick.has(p.id)&&!reason(by,p,early,today))return true;return false;};
 for(const id of pick){const t=by.get(id);if(!t)continue;
  if(covered(t)){result.covered.push(id);continue;}
  const why=reason(by,t,early,today);
  if(why){result.skipped.push({id,title:t.title,reason:why});continue;}
  t.early_date=early;delete t.early_rollup;result.set.push(id);
 }
 return result;
}
function clear(tasks,ids){let n=0;const pick=new Set(ids);for(const t of tasks)if(pick.has(t.id)&&t.early_date!==undefined){delete t.early_date;delete t.early_rollup;n++;}return n;}
// Phase 7.15: umbrella rule. When 2 or more active children of a parent share an early date, the parent shows early on the
// earliest such shared date. A parent set this way carries early_rollup, so it follows its children: it moves or clears
// when the shared date changes or goes away. A parent's own (manual) early date that is the same or earlier is kept.
// Deepest parents first, so a grandparent sees its children's new dates. Returns the number of parents changed.
function rollup(tasks,today){
 const list=(tasks||[]).filter(Boolean),by=index(list),kids=new Map();
 for(const t of list)if(t.status==='active'&&t.parent_id&&by.has(t.parent_id)){if(!kids.has(t.parent_id))kids.set(t.parent_id,[]);kids.get(t.parent_id).push(t);}
 const depth=t=>{let d=0;for(let n=t;n&&n.parent_id&&by.has(n.parent_id)&&d<100;n=by.get(n.parent_id))d++;return d;};
 const parents=[...kids.keys()].map(id=>by.get(id)).sort((a,b)=>depth(b)-depth(a));
 let changed=0;
 for(const p of parents){
  const counts=new Map();
  for(const c of kids.get(p.id))if(date(c.early_date)&&c.early_date>=today)counts.set(c.early_date,(counts.get(c.early_date)||0)+1);
  const shared=[...counts].filter(([,n])=>n>=2).map(([d])=>d).sort()[0]||null;
  const auto=p.early_rollup===true;
  if(!shared||p.status!=='active'||reason(by,p,shared,today)){
   if(auto){delete p.early_date;delete p.early_rollup;changed++;}
   continue;
  }
  if(!auto&&date(p.early_date)&&p.early_date<=shared)continue;
  if(auto&&p.early_date===shared)continue;
  p.early_date=shared;p.early_rollup=true;changed++;
 }
 return changed;
}
// Is this early appearance showing today? Requires a still-valid early date (before the current due date).
function showing(by,task,today){return !!task&&task.status==='active'&&task.early_date===today&&!task.recurrence_series_id&&!task.smart_early_date&&(dueOf(by,task)||'')>today;}
// Display copies for today's view. The real task is untouched; the copy is optional work dated today.
function view(tasks,today){
 const by=index(tasks);
 return (tasks||[]).map(t=>{
  if(!t||t.early_date===undefined||!showing(by,t,today))return t;
  return {...t,due_date:today,is_bonus:true,early_due:dueOf(by,t),early_bonus:!!t.is_bonus};
 });
}
// Dates on which this task also appears, for the calendar. Only still-valid, not-yet-past appearances.
function appearance(by,task,today){
 if(!task||task.status!=='active'||!date(task.early_date)||task.early_date<today||task.recurrence_series_id||task.smart_early_date)return null;
 const due=dueOf(by,task);return due&&task.early_date<due?task.early_date:null;
}
// Worker: drop appearances that can no longer apply (past, finished, removed, or the due date moved up to them).
function apply(snapshot,now=Date.now()){
 const today=root.TaskitatorRecurrence.today(now,Number(snapshot.settings?.day_start_hour)||0),by=index(snapshot.tasks);
 for(const t of snapshot.tasks||[]){
  if(t.early_date===undefined)continue;
  const due=dueOf(by,t);
  if(t.status!=='active'||!date(t.early_date)||t.early_date<today||!due||t.early_date>=due){delete t.early_date;delete t.early_rollup;}
 }
 return snapshot;
}
// Worker: validate every new or changed early_date. Clearing one is always allowed.
function guard(previous,next){
 const before=index(previous?.tasks),by=index(next?.tasks);
 for(const t of next?.tasks||[]){
  if(t.early_date===undefined||t.early_date===null){if(t.early_date===null)throw Error('Invalid early date.');continue;}
  const old=before.get(t.id);
  if(old&&old.early_date===t.early_date)continue;
  if(!date(t.early_date))throw Error('Choose a valid early date.');
  if(t.status!=='active')throw Error('Only active tasks can be shown early.');
  if(t.recurrence_series_id)throw Error('Recurring tasks cannot be shown early.');
  if(t.smart_early_date)throw Error('A task already shown early by Early Appearance cannot get another early date.');
  const due=dueOf(by,t);
  if(!due||t.early_date>=due)throw Error('The early date must be before the due date.');
 }
}
// Tasks whose early date was added or changed in this snapshot (these need Pro).
function changed(previous,next){const before=index(previous?.tasks);return (next?.tasks||[]).filter(t=>t.early_date!==undefined&&t.early_date!==null&&before.get(t.id)?.early_date!==t.early_date);}
function addDays(d,n){if(!date(d))return '';const x=new Date(d+'T00:00Z');x.setUTCDate(x.getUTCDate()+n);return x.toISOString().slice(0,10);}
root.TaskitatorEarly={date,index,dueOf,reason,set,clear,rollup,showing,view,appearance,apply,guard,changed,addDays};
})(typeof window==='undefined'?globalThis:window);
