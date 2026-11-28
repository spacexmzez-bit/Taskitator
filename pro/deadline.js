/* Phase 7.8: Deadlines (Pro, personal tasks only). Shared by the browser and the Worker.
   A deadlined task stores:
     due_date       the planned day (may move freely between today and the deadline, AI-locked or shielded tasks too)
     deadline       YYYY-MM-DD, the last day it may be finished without being overdue
     deadline_mode  'normal' | 'hard'   (hard needs an AI audit; normal → hard only while the AI lock is being turned on)
     deadline_penalty  YYYY-MM-DD, server-owned. A hard task finished after its deadline keeps the phone locked for the
                    rest of the (logical) day it was finished on.
   Rolling: an unfinished deadlined task whose planned day has passed is due today, not overdue, until the deadline
   passes. This is derived (due()), so the Worker's phone lock is right even when no device opens the app; the browser
   also writes it back (roll()) so every list, filter and calendar shows the task on today.
   Inheritance: a task without its own date or deadline follows the nearest ancestor with one (its range included).
   A task with its own date or deadline does not follow the ancestor's deadline. A task's own deadline can't end after
   the nearest deadlined ancestor's. Hard mode is never inherited. */
(function(root){
'use strict';
const ISO=/^\d{4}-\d{2}-\d{2}$/;
const MODES=['normal','hard'];
const validDay=d=>typeof d==='string'&&ISO.test(d)&&Number.isFinite(Date.parse(d+'T00:00:00Z'))&&new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;
const has=t=>Boolean(t&&typeof t==='object'&&validDay(t.deadline));
const mode=t=>has(t)&&t.deadline_mode==='hard'?'hard':'normal';
const hard=t=>has(t)&&t.deadline_mode==='hard';
const audited=t=>Boolean(t&&(t.ai_locked||t.require_ai_proof));
const index=tasks=>new Map((tasks||[]).filter(t=>t&&typeof t==='object').map(t=>[t.id,t]));
const rawDue=t=>typeof t?.due_date==='string'?t.due_date.trim().toLowerCase():'';
// Same logical day as the Worker (Riyadh, UTC+3, minus the "Day starts at" hour 0-4).
function logicalDay(now,settings){const h=Number.parseInt(settings?.day_start_hour,10),hour=Number.isInteger(h)&&h>=0&&h<=4?h:0;return new Date(now+(3-hour)*3600000).toISOString().slice(0,10);}
function addDays(day,n){const d=new Date(day+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);}
// The planned day of one task ('' when undated or invalid).
function planned(t,today){const d=rawDue(t);return d==='today'?today:(validDay(d)?d:'');}
// The task whose date applies: the task itself or the nearest ancestor with a due date or a deadline.
function source(by,task){
 const seen=new Set();
 for(let n=task;n&&!seen.has(n.id);n=n.parent_id!=null?by.get(n.parent_id):null){seen.add(n.id);if(has(n)||rawDue(n))return n;}
 return null;
}
// The effective day of a source task. Deadlined: today while the planned day has passed and the deadline hasn't;
// the deadline itself once it has passed (overdue since then).
function effDay(node,today){
 const p=planned(node,today);
 if(!has(node))return p;
 const end=node.deadline;
 if(end<today)return end;
 if(!p||p<today)return today;
 return p>end?end:p;
}
function due(by,task,today){const s=source(by,task);return s?effDay(s,today):'';}
// The deadline that applies to a task (its own or inherited), or null.
function range(by,task){const s=source(by,task);return s&&has(s)?{end:s.deadline,mode:mode(s),owner:s.id,own:s.id===task.id}:null;}
// The nearest ancestor (not the task) with its own deadline: a task's own deadline can't end after it.
function limitOf(by,task){
 const seen=new Set([task?.id]);
 for(let n=task&&task.parent_id!=null?by.get(task.parent_id):null;n&&!seen.has(n.id);n=n.parent_id!=null?by.get(n.parent_id):null){seen.add(n.id);if(has(n))return n;}
 return null;
}
function overdue(by,task,today){const s=source(by,task);if(!s)return false;if(has(s))return s.deadline<today;const p=planned(s,today);return Boolean(p)&&p<today;}
// Browser: write the rolled planned day back (only unfinished tasks whose deadline hasn't passed). Returns the count.
function roll(tasks,today){
 let n=0;
 for(const t of tasks||[]){
  if(!has(t)||t.status!=='active'||t.deadline<today)continue;
  const p=planned(t,today);
  if(!p||p<today||rawDue(t)==='today'){t.due_date=today;n++;}
 }
 return n;
}
// Hard penalty: a hard task finished after its deadline locks the day it was finished on.
const penaltyDay=t=>validDay(t?.deadline_penalty)?t.deadline_penalty:'';
function penalty(tasks,today){return (tasks||[]).some(t=>t&&typeof t==='object'&&t.status==='completed'&&penaltyDay(t)===today);}
function penaltyTasks(tasks,today){return (tasks||[]).filter(t=>t&&typeof t==='object'&&t.status==='completed'&&penaltyDay(t)===today);}
// Worker: deadline_penalty is server-owned. Tasks finished in this write get it from the server's day; every other
// task keeps the stored value, whatever the device sent.
function stamp(previous,next,today){
 const before=index(previous?.tasks);
 for(const t of next?.tasks||[]){
  if(!t||typeof t!=='object')continue;
  const old=before.get(t.id);
  const finishedNow=t.status==='completed'&&(!old||old.status!=='completed');
  let value=penaltyDay(old);
  if(finishedNow)value=hard(t)&&t.deadline<today?today:'';
  else if(t.status!=='completed')value='';
  if(value)t.deadline_penalty=value;else delete t.deadline_penalty;
 }
}
// Stamp tasks the Worker completes itself (AI proof). ids: the tasks it just completed.
function stampIds(tasks,ids,today){
 const pick=new Set(ids);
 for(const t of tasks||[])if(t&&pick.has(t.id)){if(hard(t)&&t.deadline<today)t.deadline_penalty=today;else delete t.deadline_penalty;}
}
const same=(a,b)=>(a??null)===(b??null);
const changedDeadline=(old,t)=>!old||!same(old.deadline,t.deadline)||!same(old.deadline_mode,t.deadline_mode);
// Worker: structural rules for every pushed task. Returns [{id,code,message}]. Unchanged tasks are never rejected,
// so an old combination stays. (Freezing on AI-locked and shielded tasks is in TaskProtection.guardSync, which
// Emergency Bypass lifts.)
function guard(previous,next,today){
 const before=index(previous?.tasks),after=index(next?.tasks),out=[],bad=new Set();
 const reject=(id,code,message)=>{if(!bad.has(id)){bad.add(id);out.push({id,code,message});}};
 for(const t of next?.tasks||[]){
  if(!t||typeof t!=='object'||t.status==='trash')continue;
  const old=before.get(t.id),dl=changedDeadline(old,t),moved=!old||!same(old.due_date,t.due_date)||!same(old.parent_id,t.parent_id);
  if(!dl&&!moved)continue;
  if(t.deadline!=null&&!validDay(t.deadline)){reject(t.id,'DEADLINE_INVALID','The deadline must be a valid date.');continue;}
  if(t.deadline_mode!=null&&(!has(t)||!MODES.includes(t.deadline_mode))){reject(t.id,'DEADLINE_INVALID','A deadline mode needs a deadline (Normal or Hard).');continue;}
  if(!has(t))continue;
  if(String(t.id).startsWith('cbx_')||t.collab_link||t.universe_id||t.group_id){reject(t.id,'DEADLINE_SCOPE','Deadlines are for your own tasks, not Collab or Universe tasks.');continue;}
  if(t.recurrence_series_id||t.study_plan_id||t.smart_early_date){reject(t.id,'DEADLINE_SCOPE','Recurring and study-plan tasks can\'t have a deadline.');continue;}
  if(t.early_date){reject(t.id,'DEADLINE_SCOPE','An Early task can\'t also have a deadline.');continue;}
  if(dl&&(!old||!same(old.deadline,t.deadline))&&t.deadline<today&&t.status==='active'){reject(t.id,'DEADLINE_RANGE','A deadline can\'t be in the past.');continue;}
  const p=planned(t,today);
  if(p&&p>t.deadline){reject(t.id,'DEADLINE_RANGE','The planned day must be on or before the deadline.');continue;}
  if(hard(t)&&!audited(t)){reject(t.id,'DEADLINE_HARD','A Hard deadline needs an AI audit on the task.');continue;}
  if(hard(old)&&!hard(t)&&has(t)){reject(t.id,'DEADLINE_HARD','A Hard deadline can\'t be turned back to Normal.');continue;}
 }
 // A task's own deadline can't end after the nearest deadlined ancestor's. The changed side is rejected.
 for(const t of next?.tasks||[]){
  if(!has(t)||t.status==='trash')continue;
  const lim=limitOf(after,t);
  if(!lim||t.deadline<=lim.deadline)continue;
  const tOld=before.get(t.id),lOld=before.get(lim.id);
  const tChanged=!tOld||changedDeadline(tOld,t)||!same(tOld.parent_id,t.parent_id),lChanged=!lOld||changedDeadline(lOld,lim);
  if(tChanged)reject(t.id,'DEADLINE_RANGE','A subtask\'s deadline can\'t be later than its parent\'s deadline.');
  else if(lChanged)reject(lim.id,'DEADLINE_RANGE','This deadline would end before a subtask\'s own deadline. Move the subtask\'s deadline first.');
 }
 return out;
}
// Worker: tasks whose deadline was added or changed (removing one is free). Used for the Pro check.
function edits(previous,next){
 const before=index(previous?.tasks),ids=[];
 for(const t of next?.tasks||[]){if(!t||typeof t!=='object'||t.status==='trash'||!has(t))continue;if(changedDeadline(before.get(t.id),t))ids.push(t.id);}
 return ids;
}
// Is a planned day allowed for a deadlined task? ('' = no deadline applies.)
function fits(task,day,today){if(!has(task))return true;return validDay(day)&&day>=today&&day<=task.deadline;}
root.TaskitatorDeadline={MODES,validDay,has,mode,hard,audited,index,logicalDay,addDays,planned,source,effDay,due,range,limitOf,overdue,roll,penaltyDay,penalty,penaltyTasks,stamp,stampIds,guard,edits,fits};
})(typeof window==='undefined'?globalThis:window);
