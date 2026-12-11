(() => {
 'use strict';
 // Phase 7.13: `sessions` is the total number of study sessions; `every` is how many sessions come before each large break.
 // Phase 7.16: `autoBreak` starts a real Flexible break (same length as the large break) when a large break begins.
 const defaults={work:25,rest:5,large:35,sessions:4,every:4,sound:true,vibration:true,awake:false,autoBreak:false};
 const LIMITS={work:120,sessions:16,every:6};
 const fresh=()=>({config:{...defaults},phase:'work',session:1,running:false,left:1500000,target:null,done:false});
 const whole=(v,min,max)=>Number.isInteger(v)&&v>=min&&v<=max;
 // Returns an error message, or null when the settings are allowed.
 function check(c){
  if(!c||!whole(c.work,1,LIMITS.work))return 'Study minutes must be a whole number from 1 to 120.';
  if(!whole(c.rest,1,c.work))return 'Break minutes must be a whole number, and not longer than a study session.';
  if(!whole(c.large,1,2*c.work))return 'Large break minutes must be a whole number, and not longer than twice a study session.';
  if(c.large<c.rest)return 'The large break can\'t be shorter than the short break.';
  if(!whole(c.sessions,1,LIMITS.sessions))return 'Total sessions must be a whole number from 1 to 16.';
  if(!whole(c.every,1,Math.min(LIMITS.every,c.sessions)))return 'Large break every N sessions must be a whole number from 1 to 6, and not more than the total.';
  return null;
 }
 function valid(s){return Boolean(s)&&['work','break','large'].includes(s.phase)&&Number.isInteger(s.session)&&s.session>=1&&s.session<=LIMITS.sessions&&typeof s.running==='boolean'&&Number.isFinite(s.left)&&s.left>=0&&s.left<=2*LIMITS.work*60000&&(!s.running||Number.isFinite(s.target))&&!check(s.config)&&s.session<=s.config.sessions;}
 // After a study session ends: the timer finishes on the last session (no break starts), otherwise a large break every `every` sessions.
 function advance(s,now){let event=null,endedAt=null;
  for(let n=0;n<80&&s.running&&s.target<=now;n++){
   endedAt=s.target;
   if(s.phase==='work'){
    if(s.session>=s.config.sessions){s.running=false;s.done=true;s.left=0;event='complete';break;}
    const long=s.session%s.config.every===0;
    s.phase=long?'large':'break';event='work';s.target+=(long?s.config.large:s.config.rest)*60000;
   }else{s.phase='work';s.session++;event='break';s.target+=s.config.work*60000;}
  }if(s.running)s.left=Math.max(0,s.target-now);return {state:s,event,endedAt};
 }
 window.TaskitatorPomodoro={advance,fresh,valid,check};
 let autoBusy=false,autoBox=null;
 let key=null,tag,panel,surface,display,counter,phaseLabel,setup,restart,pause,end,message,pip=null,audio=null,wake=null,wakePending=false,busy=false;
 const user=()=>window.Clerk?.user?.id||window.TaskitatorAuth?.account?.user||null;
 const read=()=>{try{const s=JSON.parse(localStorage.getItem(key));if(s?.config){s.config.large??=defaults.large;s.config.every??=Math.min(defaults.every,s.config.sessions||defaults.every);s.config.autoBreak??=false;}return valid(s)?s:fresh();}catch{return fresh();}};
 const ask=(title,message,confirmLabel)=>typeof window.TaskitatorConfirm==='function'?window.TaskitatorConfirm({title,message,confirmLabel,cancelLabel:'Keep going',tone:'danger'}):Promise.resolve(window.confirm(title+'\n\n'+message));
 const el=(t,text,p)=>{const n=document.createElement(t);if(text!==undefined)n.textContent=text;p?.append(n);return n;};
 // Phase 7.16.2: every saved change also refreshes the background alert plan (Pro; sent only when it changed).
 function save(s){localStorage.setItem(key,JSON.stringify(s));try{window.TaskitatorNotifications?.schedule(s);}catch{}}
 async function exclusive(fn){if(!key)return;const current=key;const run=()=>current===key?fn():undefined;return navigator.locks?.request?navigator.locks.request('focus:'+current,run):run();}
 function unlockAudio(){try{audio ||=new(window.AudioContext||window.webkitAudioContext)();void audio.resume();}catch{}}
 function volume(){try{const r=localStorage.getItem('taskitator_pomodoro_volume'),v=r===null?NaN:Number(r);return Number.isFinite(v)&&v>=0&&v<=100?v/100:.8;}catch{return .8;}}
 function notify(event,s){if(s.config.sound&&volume()>0&&audio?.state==='running'){try{const amp=Math.min(.9,.15*volume()*5);const count=event==='complete'?3:event==='work'?2:1;for(let i=0;i<count;i++){const o=audio.createOscillator(),g=audio.createGain(),at=audio.currentTime+i*.3;o.frequency.value=event==='break'?880:587;o.connect(g);g.connect(audio.destination);g.gain.setValueAtTime(amp,at);g.gain.exponentialRampToValueAtTime(.001,at+.2);o.start(at);o.stop(at+.22);}}catch{}}
  if(s.config.vibration)try{navigator.vibrate?.(event==='complete'?[350,150,350,150,700]:event==='work'?[200,100,200]:[80,80,80]);}catch{}
 }
 async function screen(s){const wanted=s.config.awake&&s.running&&!document.hidden;
  if(!wanted&&wake){const old=wake;wake=null;await old.release().catch(()=>{});}
  if(wanted&&!wake&&!wakePending&&navigator.wakeLock){wakePending=true;const owner=key;try{const lock=await navigator.wakeLock.request('screen');if(owner!==key||document.hidden||!read().config.awake||!read().running)await lock.release();else{wake=lock;lock.addEventListener('release',()=>{if(wake===lock)wake=null;});}}catch{}finally{wakePending=false;}}
  if(message)message.textContent=s.config.awake?(!navigator.wakeLock?"This browser can't keep the screen awake.":wake?'Keeping your screen awake.':'Asked to keep the screen awake. The browser may still turn it off.') : '';
 }
 function render(s){if(!tag)return;const ms=s.running?Math.max(0,s.target-Date.now()):s.left,sec=Math.ceil(ms/1000),text=s.done?'Sessions complete':`${s.phase==='work'?'Study':s.phase==='large'?'Large break':'Break'} ${s.session}/${s.config.sessions} · ${Math.floor(sec/60).toString().padStart(2,'0')}:${(sec%60).toString().padStart(2,'0')}${s.running?'':' · paused'}`;
  const active=Boolean(s.target)&&!s.done,clock=`${Math.floor(sec/60).toString().padStart(2,'0')}:${(sec%60).toString().padStart(2,'0')}`;
  panel.classList.toggle('timer-paused',active&&!s.running);if(active)tag.textContent=clock;else if(!tag.querySelector('svg')){const ic=window.TaskitatorIcons?.node('timer');tag.textContent=ic?'':'\u23F1';if(ic)tag.append(ic);}tag.classList.toggle('timer-active',active);tag.title=active?text:'Focus timer';display.textContent=clock;phaseLabel.textContent=s.done?'Complete':s.phase==='large'?'Large break':s.phase==='work'?'Study':'Break';counter.textContent=`${s.done?s.config.sessions:s.session-(s.phase==='work'?1:0)} / ${s.config.sessions} sessions completed`;
  if(!active)setup.open=true;else if(!panel.open)setup.open=false;
  if(autoBox){const strict=strictOn();autoBox.input.checked=Boolean(s.config.autoBreak);autoBox.input.disabled=strict||(active&&s.config.autoBreak);autoBox.hint.textContent=strict?'Off while a strict break mode is on.':(active&&s.config.autoBreak)?'On until you end this timer.':'';}
  setup.querySelector('summary').textContent=active?'Restart':'Timer settings';restart.textContent=active?'Restart timer':'Start timer';pause.hidden=!active;end.hidden=!active;pause.textContent=s.running?'Pause':'Resume';if(pip&&!pip.closed)pip.document.body.textContent=text;void screen(s);
 }
 // Phase 7.16: automatic breaks. The auto break is a normal Flexible break, so it uses the daily allowance, follows blocked periods, and never runs under a strict break mode.
 const breaks=()=>window.TaskitatorEngine?.BreakEngine||null;
 const strictOn=()=>{const st=breaks()?.current?.()?.strict?.effective_today;return Boolean(st?.flexible?.enabled||st?.scheduled?.enabled);};
 const activeTimer=s=>Boolean(s.target)&&!s.done;
 // The auto break ends with its large break; forget it once the timer has moved on.
 function norm(s){if(s.autoBreak&&s.phase!=='large')delete s.autoBreak;if(s.pendingAuto&&s.phase!=='large')delete s.pendingAuto;return s;}
 // Called when the timer ends or restarts early: end the auto break now, so only the minutes already used are charged. Resolves true when the timer may go on.
 async function releaseAuto(){const cur=read();if(!cur.autoBreak)return true;const eng=breaks();
  try{await eng.endFlexible(cur.autoBreak.id,true);}catch(e){if(e?.status!==409){if(message)message.textContent="Couldn't end your break, so the timer was not ended. Check your connection and try again.";return false;}}
  return true;}
 async function autoStart(){if(autoBusy)return;autoBusy=true;try{
  let ok=null,why='',note='';
  try{
   const first=read();if(!first.pendingAuto)return;
   const eng=breaks();if(!eng?.startFlexible)throw Error('Breaks are unavailable right now.');
   let view=eng.current?.();if(!view){await eng.refresh();view=eng.current?.();}
   if(strictOn())throw Error('Automatic breaks are off while a strict break mode is on.');
   const cap=eng.flexCap(first.config.large),min=view?.flexible?.minimum||10;
   if(cap.capped&&cap.max<min)throw Error('A blocked period starts in '+cap.max+' minutes, which is less than the '+min+'-minute minimum for a break.');
   const minutes=cap.minutes;
   const out=await eng.startFlexible('custom',minutes,true);
   ok={id:out?.flexible?.active?.id,minutes};if(cap.capped)note='Your large break was shortened to '+minutes+' minutes because a blocked period starts then.';
  }catch(e){
   // A start that landed but whose answer was lost: adopt the running auto break instead of failing.
   const live=breaks()?.current?.()?.flexible?.active;if(live?.auto)ok={id:live.id,minutes:Math.max(1,Math.round((live.ends_at-Date.now())/60000))};else why=e?.message||'The break could not be started.';
  }
  if(!read().pendingAuto)return;
  await action(s=>{if(!s.pendingAuto)return;delete s.pendingAuto;
   if(ok){s.autoBreak={id:ok.id,minutes:ok.minutes};s.running=true;s.left=ok.minutes*60000;s.target=Date.now()+ok.minutes*60000;}});
  const msg=ok?note:why+' Your large break is paused. Press Resume to run it as a plain timer break.';
  if(msg){if(message)message.textContent=msg;window.TaskitatorNotify?.(msg,ok?'warning':'error');}
 }finally{autoBusy=false;}}
 async function tick(){if(busy||!key)return;busy=true;let startAuto=false;try{await exclusive(()=>{const s=read(),a=advance(s,Date.now());
   // Phase 7.16: the large break starts only after the server has accepted the auto break; until then the timer waits, paused.
   if(a.event==='work'&&s.phase==='large'&&s.config.autoBreak&&s.running&&Date.now()-a.endedAt<5000){s.running=false;s.left=s.config.large*60000;s.pendingAuto=true;}
   norm(s);if(s.pendingAuto)startAuto=true;
   // Phase 7.16.2: the notification is sent even when the change is noticed late (throttled background tab), up to 10 minutes; sound stays fresh-only.
   if(a.event){save(s);if(Date.now()-a.endedAt<600000)try{window.TaskitatorNotifications?.pomodoro(a.event==='complete'?'complete':s.phase,s);}catch{}if(Date.now()-a.endedAt<5000)notify(a.event,s);}render(s);});}catch{if(message)message.textContent="Couldn't save the timer. Your browser may be blocking storage.";}finally{busy=false;}
  if(startAuto)void autoStart();}
 async function action(fn){unlockAudio();await exclusive(()=>{const s=norm(advance(read(),Date.now()).state);fn(s);save(s);render(s);});}
 function mount(){const id=user(),next=id?'taskitator_focus_v1:'+id:null;if(next===key)return;key=next;tag?.remove();panel?.remove();tag=null;if(wake){void wake.release();wake=null;}pip?.close();pip=null;if(!key)return;
  tag=el('button','⏱ Focus timer',document.body);tag.type='button';tag.id='focusTimerTag';tag.className='icon-btn';tag.setAttribute('aria-label','Open focus timer');
  panel=el('dialog',undefined,document.body);panel.id='focusTimerPanel';panel.setAttribute('aria-labelledby','focusTimerHeading');surface=el('div',undefined,panel);surface.id='focusTimerSurface';const heading=el('h2','Focus timer',surface);heading.id='focusTimerHeading';phaseLabel=el('p','',surface);phaseLabel.className='focus-timer-phase';display=el('p','',surface);display.className='focus-timer-display';counter=el('p','',surface);counter.className='focus-timer-counter';message=el('p','',surface);message.className='focus-timer-status';message.setAttribute('role','status');
  setup=el('details',undefined,surface);el('summary','Timer settings',setup);setup.open=true;
  const fields=el('div',undefined,setup);fields.className='focus-timer-fields';
  const inputs={};for(const [name,label,max]of [['work','Study minutes',120],['rest','Break minutes',120],['large','Large break minutes',240]]){const l=el('label',label,fields),n=el('input',undefined,l);n.type='number';n.min=1;n.max=max;n.value=read().config[name];inputs[name]=n;}
  const stepper=(name,label,max)=>{const row=el('div',undefined,setup);row.className='focus-session-stepper';el('span',label,row);const minus=el('button','−',row),n=el('input',undefined,row),plus=el('button','+',row);n.type='number';n.min=1;n.max=max;n.step=1;n.value=read().config[name];n.setAttribute('aria-label',label);inputs[name]=n;for(const [b,delta,l]of [[minus,-1,'Fewer'],[plus,1,'More']]){b.type='button';b.className='icon-btn';b.setAttribute('aria-label',l+' — '+label);b.addEventListener('click',()=>{n.value=Math.max(1,Math.min(max,(Number(n.value)||1)+delta));});}};
  stepper('sessions','Total sessions',LIMITS.sessions);stepper('every','Large break every N sessions',LIMITS.every);
  const options=el('div',undefined,setup);options.className='focus-timer-options';
  for(const [name,label]of [['sound','Sound'],['vibration','Vibration'],['awake','Keep screen awake']]){const l=el('label',label,options),n=el('input',undefined,l);n.type='checkbox';n.checked=read().config[name];n.addEventListener('change',()=>action(s=>s.config[name]=n.checked));}
  // Phase 7.16: start a real break automatically at large breaks. Once on, it stays on until the timer is ended.
  {const l=el('label','Start a break automatically at large breaks',options),n=el('input',undefined,l);n.type='checkbox';n.checked=read().config.autoBreak;const hint=el('small','',options);hint.className='focus-timer-hint';autoBox={input:n,hint};
   n.addEventListener('change',()=>action(s=>{if(!n.checked&&activeTimer(s)&&s.config.autoBreak){n.checked=true;throw Error('Automatic breaks stay on until you end this timer.');}if(n.checked&&strictOn()){n.checked=false;throw Error('Automatic breaks are off while a strict break mode is on.');}s.config.autoBreak=n.checked;}).catch(e=>{if(message)message.textContent=e.message;}));}
  // Phase 7.16.1: system notifications (permission needs a click).
  {const N=window.TaskitatorNotifications;if(N?.supported()){const l=el('label','Notifications (focus and break alerts)',options),n=el('input',undefined,l);n.type='checkbox';n.checked=N.permission()==='granted'&&N.settings().pomodoro;
   const hint=el('small','',options);hint.className='focus-timer-hint';const paint=()=>{hint.textContent=n.checked?(N.pushOn()?'Alerts arrive even with Taskitator closed.':'Alerts arrive while Taskitator is open. Pro also gets them with Taskitator closed.'):'';};paint();
   n.addEventListener('change',async()=>{const r=await N.setEnabled(n.checked);if(!r.ok){n.checked=false;if(message)message.textContent=r.message;}paint();if(r.ok&&n.checked)save(read());});}}
  const vol=el('label','Volume',options);vol.className='focus-timer-volume';const volIn=el('input',undefined,vol);volIn.type='range';volIn.min=0;volIn.max=100;volIn.step=5;volIn.value=Math.round(volume()*100);volIn.setAttribute('aria-label','Timer sound volume');volIn.addEventListener('input',()=>{try{localStorage.setItem('taskitator_pomodoro_volume',volIn.value);}catch{}});volIn.addEventListener('change',()=>{unlockAudio();notify('break',{config:{sound:true,vibration:false}});});
  const actions=el('div',undefined,surface);actions.className='focus-timer-actions';
  function button(label,fn,parent=actions){const b=el('button',label,parent);b.type='button';b.className='icon-btn';b.addEventListener('click',()=>Promise.resolve(fn()).catch(e=>message.textContent=e.message));return b;}
  window.addEventListener('taskitator-pomodoro-pause',()=>{if(read().running)pause.click();});
  restart=button('Start timer',async()=>{const current=read();if(current.target&&!current.done&&!(await ask('Restart the timer?','Your progress in this round will be lost.','Restart')))return;if(!(await releaseAuto()))return;return action(s=>{delete s.autoBreak;delete s.pendingAuto;const c={...s.config};for(const [name,n]of Object.entries(inputs)){c[name]=n.value.trim()===''?NaN:Number(n.value);}const bad=check(c);if(bad)throw Error(bad);Object.assign(s,fresh(),{config:c,running:true,left:c.work*60000,target:Date.now()+c.work*60000});setup.open=false;});},setup);restart.classList.add('focus-timer-start');
  const fullscreen=button('⛶ Full screen',async()=>{
   if(!surface.requestFullscreen)throw Error('Full screen is unavailable in this browser.');
   await surface.requestFullscreen();
   if(window.matchMedia('(max-width: 767px)').matches && window.screen.orientation?.lock)try{await window.screen.orientation.lock('landscape');}catch{}
  });fullscreen.classList.add('focus-fullscreen-enter');
  const exit=button('✕',async()=>{if(document.fullscreenElement===surface)await document.exitFullscreen();});exit.classList.add('focus-fullscreen-exit');exit.setAttribute('aria-label','Exit full screen');
  pause=button('Pause',()=>action(s=>{if(s.done||s.pendingAuto)return;s.left=s.running?Math.max(0,s.target-Date.now()):s.left;s.running=!s.running;if(s.running)s.target=Date.now()+s.left;}));
  pause.classList.add('focus-fullscreen-pause');
  end=button('End timer',async()=>{if(!(await ask('End the timer now?',"It isn't finished yet. Your progress in this round will be lost.",'End timer')))return;if(!(await releaseAuto()))return;return action(s=>{delete s.autoBreak;delete s.pendingAuto;const c=s.config;Object.assign(s,fresh(),{config:c,left:c.work*60000});});});
  end.classList.add('focus-fullscreen-end');
  if(document.getElementById('distractionDumpModal'))button('💡 Scratchpad',()=>{panel.close();window.dispatchEvent(new Event('taskitator-timer-scratchpad'));});
  if(window.documentPictureInPicture)button('Floating timer',async()=>{pip=await window.documentPictureInPicture.requestWindow({width:300,height:100});pip.document.body.style.cssText='font:22px system-ui;background:#102038;color:white;padding:16px';render(read());});
  const help=el('p','The timer keeps running when you switch pages. Tap any timer button once to allow sound. If you use the floating timer, keep this tab open.',surface);help.className='focus-timer-help';
  button('Close',()=>panel.close());tag.addEventListener('click',()=>{unlockAudio();panel.showModal();render(read());});if(read().config.sound)unlockAudio();void tick();
 }
 document.addEventListener('fullscreenchange',()=>{if(!panel)return;const active=document.fullscreenElement===surface;panel.classList.toggle('focus-fullscreen',active);if(!active)window.screen.orientation?.unlock?.();});
 window.addEventListener('taskitator-auth-ready',mount);window.Clerk?.addListener?.(mount);window.addEventListener('storage',()=>{mount();void tick();});document.addEventListener('visibilitychange',()=>{mount();void tick();});window.addEventListener('pagehide',()=>{if(wake)void wake.release();});setInterval(()=>{mount();void tick();},500);
 if(document.readyState!=='loading')mount();
})();
