// ============================================================================
// Taskitator Consolidated Pro & Audit Suite (pro.js)
// Combines: safety, exemplar-store, break-core, vault-client, audit-engine,
// pro-client, pro-ui, and profile-ui.
// ============================================================================

// <<< MODULE_START: safety.js >>>
// Shared rendering and task-tree checks. Never interpret user labels as markup.
window.TaskitatorSafety = {
    // Audit F15: colors reach style attributes, so accept only hex colors (#rgb, #rrggbb, #rrggbbaa).
    cssColor(value, fallback = '#94a3b8') {
        return typeof value === 'string' && /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value.trim()) ? value.trim() : fallback;
    },
    escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, char => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[char]);
    },

    setProjectLabel(element, project) {
        const icon = document.createElement('span');
        const name = document.createElement('span');
        // Only the system Inbox default uses the sprite icon; user-chosen project icons are user data.
        if (project.id === 'inbox' && project.icon === '\u{1F4E5}' && window.TaskitatorIcons) icon.append(window.TaskitatorIcons.node('inbox'));
        else icon.textContent = project.icon || '';
        name.textContent = project.name || '';
        // Project names are user content and never translated; only the untouched system Inbox name is.
        if (!(project.id === 'inbox' && project.name === 'Inbox')) name.setAttribute('translate', 'no');
        element.replaceChildren(icon, document.createTextNode(' '), name);
    },

    collectSubtree(tasks, rootId) {
        const ids = new Set();
        const pending = [rootId];
        while (pending.length) {
            const id = pending.pop();
            if (ids.has(id)) continue;
            ids.add(id);
            tasks.filter(task => task.parent_id === id).forEach(task => pending.push(task.id));
        }
        return tasks.filter(task => ids.has(task.id));
    },

    deletionError(tasks, rootId, bypassActive = false) {
        if (bypassActive) return null;
        const subtree = this.collectSubtree(tasks, rootId);
        if (subtree.some(task => task.ai_locked)) {
            return 'This task or one of its subtasks is AI-locked. An active Emergency Bypass is required to delete it.';
        }
        if (subtree.some(task => task.strict_prerequisites &&
            this.collectSubtree(tasks, task.id).some(child => child.id !== task.id &&
                child.status !== 'completed' && child.status !== 'trash'))) {
            return 'Shielded tasks with pending subtasks cannot be deleted without an active Emergency Bypass.';
        }
        return null;
    }
};

// <<< MODULE_END: safety.js >>>
// <<< MODULE_START: exemplar-store.js >>>
/* exemplar-store.js */
/**
 * Taskitator - Exemplar Reference Storage Engine
 * Manages client-side binary exemplar storage in IndexedDB.
 * Completely decoupled from localStorage and Cloudflare KV sync engine.
 */

(function (window) {
    'use strict';

    const DB_NAME = 'TaskitatorExemplarDB';
    const DB_VERSION = 1;
    const STORE_NAME = 'exemplars';
    const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB ceiling

    let dbInstance = null;
    let dbInstanceName = null;
    const LEGACY_OWNER_KEY = 'taskitator_exemplar_legacy_owner';
    function currentUser() {
        try {
            return String(JSON.parse(localStorage.getItem('taskitator_settings') || '{}').worker_username || '').trim().toLowerCase();
        } catch (e) { return ''; }
    }
    // An unowned old database must never be assigned to the next person logging in.
    if (!localStorage.getItem(LEGACY_OWNER_KEY)) {
        localStorage.setItem(LEGACY_OWNER_KEY, currentUser() || '__unclaimed__');
    }

    /**
     * Initializes or retrieves the singleton IndexedDB connection.
     * @returns {Promise<IDBDatabase>}
     */
    function getDB() {
        const username = currentUser();
        if (!username) return Promise.reject(new Error('Sign in to access reference exemplars.'));
        const name = localStorage.getItem(LEGACY_OWNER_KEY) === username
            ? DB_NAME : `${DB_NAME}:${encodeURIComponent(username)}`;
        if (dbInstance && dbInstanceName === name) return Promise.resolve(dbInstance);
        if (dbInstance) dbInstance.close();

        return new Promise((resolve, reject) => {
            const request = indexedDB.open(name, DB_VERSION);

            request.onupgradeneeded = (event) => {
                const db = event.target.result;
                if (!db.objectStoreNames.contains(STORE_NAME)) {
                    db.createObjectStore(STORE_NAME, { keyPath: 'taskId' });
                }
            };

            request.onsuccess = (event) => {
                dbInstance = event.target.result;
                dbInstanceName = name;
                resolve(dbInstance);
            };

            request.onerror = (event) => {
                console.error('[ExemplarStore] Database initialization error:', event.target.error);
                reject(event.target.error);
            };
        });
    }

    /**
     * Converts a File or Blob into a base64 encoded string.
     * @param {Blob} blob 
     * @returns {Promise<string>} Pure base64 data without data-URL prefix.
     */
    function blobToBase64(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => {
                const result = reader.result;
                if (typeof result === 'string') {
                    const base64Data = result.split(',')[1] || '';
                    resolve(base64Data);
                } else {
                    reject(new Error('Failed to parse file to Base64 string.'));
                }
            };
            reader.onerror = reject;
            reader.readAsDataURL(blob);
        });
    }

    const ExemplarStore = {
        MAX_FILE_SIZE_BYTES,
        async deleteAccountFiles(username) {
            const name = localStorage.getItem(LEGACY_OWNER_KEY) === username
                ? DB_NAME : `${DB_NAME}:${encodeURIComponent(username)}`;
            if (dbInstance && dbInstanceName === name) { dbInstance.close(); dbInstance = null; dbInstanceName = null; }
            return new Promise(resolve => {
                const request = indexedDB.deleteDatabase(name);
                const timer = setTimeout(() => resolve(false), 3000);
                request.onsuccess = () => { clearTimeout(timer); resolve(true); };
                request.onerror = request.onblocked = () => { clearTimeout(timer); resolve(false); };
            });
        },

        /**
         * Persists an exemplar document/image for an active task.
         * Enforces the hard 5 MB size limit before storage.
         * @param {string} taskId 
         * @param {Blob|File} file 
         * @returns {Promise<{success: boolean, message?: string}>}
         */
        async saveExemplar(taskId, file) {
            if (!taskId) throw new Error('Task ID is required to save an exemplar.');
            if (!file) throw new Error('No file provided for exemplar storage.');

            if (file.size > MAX_FILE_SIZE_BYTES) {
                throw new Error(`File exceeds maximum size of 5 MB (${(file.size / (1024 * 1024)).toFixed(2)} MB).`);
            }

            const db = await getDB();
            const record = {
                taskId: String(taskId),
                blob: file,
                mimeType: file.type || 'application/octet-stream',
                fileName: file.name || 'reference_exemplar',
                fileSize: file.size,
                savedAt: new Date().toISOString()
            };

            return new Promise((resolve, reject) => {
                const transaction = db.transaction([STORE_NAME], 'readwrite');
                const store = transaction.objectStore(STORE_NAME);
                const request = store.put(record);

                request.onsuccess = () => resolve({ success: true });
                request.onerror = (event) => {
                    console.error('[ExemplarStore] Failed to save record:', event.target.error);
                    reject(event.target.error);
                };
            });
        },

        /**
         * Fast boolean check to confirm if an exemplar exists for a given task ID.
         * @param {string} taskId 
         * @returns {Promise<boolean>}
         */
        async hasExemplar(taskId) {
            if (!taskId) return false;
            const db = await getDB();

            return new Promise((resolve) => {
                const transaction = db.transaction([STORE_NAME], 'readonly');
                const store = transaction.objectStore(STORE_NAME);
                const request = store.count(IDBKeyRange.only(String(taskId)));

                request.onsuccess = () => resolve(request.result > 0);
                request.onerror = () => resolve(false);
            });
        },

        /**
         * Retrieves an exemplar and formats it as an inline Gemini multimodal payload.
         * @param {string} taskId 
         * @returns {Promise<{taskId: string, mimeType: string, fileName: string, inlineData: {mimeType: string, data: string}}|null>}
         */
        async getExemplar(taskId) {
            if (!taskId) return null;
            const db = await getDB();

            return new Promise((resolve, reject) => {
                const transaction = db.transaction([STORE_NAME], 'readonly');
                const store = transaction.objectStore(STORE_NAME);
                const request = store.get(String(taskId));

                request.onsuccess = async () => {
                    const record = request.result;
                    if (!record || !record.blob) {
                        resolve(null);
                        return;
                    }

                    try {
                        const base64Data = await blobToBase64(record.blob);
                        resolve({
                            taskId: record.taskId,
                            mimeType: record.mimeType,
                            fileName: record.fileName,
                            fileSize: record.fileSize,
                            inline_data: {
                                mime_type: record.mimeType,
                                data: base64Data
                            }
                        });
                    } catch (err) {
                        console.error('[ExemplarStore] Base64 encoding error:', err);
                        reject(err);
                    }
                };

                request.onerror = (event) => {
                    console.error('[ExemplarStore] Failed to retrieve record:', event.target.error);
                    reject(event.target.error);
                };
            });
        },

        /**
         * Immediately and permanently deletes an exemplar record.
         * Invoked immediately when a task is completed, deleted, or wiped.
         * @param {string} taskId 
         * @returns {Promise<boolean>}
         */
        async deleteExemplar(taskId) {
            if (!taskId) return false;
            const db = await getDB();

            return new Promise((resolve) => {
                const transaction = db.transaction([STORE_NAME], 'readwrite');
                const store = transaction.objectStore(STORE_NAME);
                const request = store.delete(String(taskId));

                request.onsuccess = () => resolve(true);
                request.onerror = (event) => {
                    console.warn('[ExemplarStore] Failed to delete exemplar:', event.target.error);
                    resolve(false);
                };
            });
        },

        /**
         * Clears all exemplar files from IndexedDB.
         * Invoked during factory reset or full storage cleanup.
         * @returns {Promise<boolean>}
         */
        async clearAll() {
            const db = await getDB();
            return new Promise((resolve) => {
                const transaction = db.transaction([STORE_NAME], 'readwrite');
                const store = transaction.objectStore(STORE_NAME);
                const request = store.clear();

                request.onsuccess = () => resolve(true);
                request.onerror = () => resolve(false);
            });
        }
    };

    window.ExemplarStore = ExemplarStore;

})(window);

// <<< MODULE_END: exemplar-store.js >>>
// <<< MODULE_START: pro/break-core.js >>>
// Shared browser/Worker break dates, intervals and retention. No browser globals required.
(function(root){
    const DAY=86400000,WINDOW=600000,RETENTION=90,formats=new Map(),zones=new Map();
    const validDate=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
    const addDate=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*DAY).toISOString().slice(0,10);
    function timezone(z){if(typeof z!=='string'||!z)return 'Asia/Riyadh';if(zones.has(z))return zones.get(z);let valid;try{new Intl.DateTimeFormat('en',{timeZone:z}).format(0);valid=z;}catch{valid='Asia/Riyadh';}if(zones.size>32)zones.clear();zones.set(z,valid);return valid;}
    function parts(ms,z){
        z=timezone(z);if(!formats.has(z)){if(formats.size>32)formats.clear();formats.set(z,new Intl.DateTimeFormat('en-CA',{timeZone:z,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}));}
        const p=Object.fromEntries(formats.get(z).formatToParts(ms).map(p=>[p.type,p.value]));return {date:p.year+'-'+p.month+'-'+p.day,h:+p.hour,m:+p.minute,s:+p.second};
    }
    function time(s){const m=/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s||'');if(!m||+m[1]>23||+m[2]>59||+(m[3]||0)>59)return NaN;return +m[1]*3600 + +m[2]*60 + +(m[3]||0);}
    function wall(date,seconds,z){
        const target=Date.parse(date+'T00:00:00Z')+seconds*1000;let value=target;
        for(let i=0;i<5;i++){const p=parts(value,z),actual=Date.parse(p.date+'T00:00:00Z')+(p.h*3600+p.m*60+p.s)*1000;const delta=target-actual;if(!delta)return value;value+=delta;}
        throw Error('This clock time does not exist in the selected timezone. Choose another time.');
    }
    function dayBounds(date,hour,z){
        z=timezone(z);hour=Math.max(0,Math.min(4,Math.trunc(Number(hour)||0)));
        const boundary=d=>{for(let i=0;i<4;i++)try{return wall(d,(hour+i)*3600,z);}catch{}throw Error('Unable to resolve the day boundary in this timezone.');};
        const start=boundary(date),end=boundary(addDate(date,1));
        return {dateStr:date,start:new Date(start),end:new Date(end),cutoff6h:new Date(end-6*3600000),dayStartHour:hour,timezone:z};
    }
    function bounds(settings={},now=Date.now(),z=settings.break_timezone||'Asia/Riyadh'){
        z=timezone(z);const hour=Math.max(0,Math.min(4,Math.trunc(Number(settings.day_start_hour)||0))),p=parts(now,z),date=p.h<hour?addDate(p.date,-1):p.date;
        return dayBounds(date,hour,z);
    }
    function interval(b,bounds){
        if(!b||!bounds)return {startTime:NaN,endTime:NaN};
        if(/T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(b.start||'')&&/T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(b.end||''))return {startTime:Date.parse(b.start),endTime:Date.parse(b.end)};
        if(b.start_at&&b.end_at){const startTime=Date.parse(b.start_at),endTime=Date.parse(b.end_at);return {startTime,endTime};}
        const start=time(b.start),end=time(b.end);if(!Number.isFinite(start)||!Number.isFinite(end)||start===end)return {startTime:NaN,endTime:NaN};
        const date=bounds.dateStr,z=bounds.timezone||'Asia/Riyadh',hour=bounds.dayStartHour??bounds.start.getHours();
        let startDate=start<hour*3600?addDate(date,1):date,endDate=end<hour*3600?addDate(date,1):date;
        const startTime=wall(startDate,start,z);let endTime=wall(endDate,end,z);
        if(endTime<=startTime)endTime=wall(addDate(endDate,1),end,z);
        return {startTime,endTime};
    }
    // limit: the day's maximum total in minutes (default 3 hours).
    function validate(list,bounds,limit=180){
        if(!Array.isArray(list)||!list.length||list.length>3)return {valid:false,error:'Enter between 1 and 3 complete break times before locking the schedule.'};
        const result=[];let total=0;
        try{for(const b of list){
            if((!Number.isFinite(time(b?.start))||!Number.isFinite(time(b?.end)))&&!(Number.isFinite(Date.parse(b?.start))&&Number.isFinite(Date.parse(b?.end))&&String(b.start).includes('T')&&String(b.end).includes('T')))throw Error('Complete both start and end times for every break.');
            // Rebuild absolute times from the entered clocks; caller timestamps cannot change validation.
            const {startTime,endTime}=interval({start:b.start,end:b.end},bounds),duration=(endTime-startTime)/60000;
            if(!Number.isFinite(duration)||duration<=0)throw Error('Break end time must be after its start.');
            if(startTime<+bounds.start||startTime>=+bounds.end||endTime>+bounds.end+3*3600000)throw Error('Breaks must start in this day cycle and end within 3 hours of its boundary.');
            const clock=value=>{const p=parts(value,bounds.timezone);return String(p.h).padStart(2,'0')+':'+String(p.m).padStart(2,'0')+(p.s?':'+String(p.s).padStart(2,'0'):'');};
            total+=duration;result.push({start:String(b.start).includes('T')?clock(startTime):b.start,end:String(b.end).includes('T')?clock(endTime):b.end,start_at:new Date(startTime).toISOString(),end_at:new Date(endTime).toISOString()});
        }
        if(total>limit)throw Error(limit===180?'Total break time exceeds the 3-hour daily limit.':`Total break time exceeds your daily maximum of ${Math.floor(limit/60)}h${limit%60?' '+limit%60+'m':''}.`);
        const sorted=[...result].sort((a,b)=>Date.parse(a.start_at)-Date.parse(b.start_at));
        if(sorted.some((b,i)=>i&&Date.parse(sorted[i-1].end_at)>Date.parse(b.start_at)))throw Error('Breaks cannot overlap.');
        return {valid:true,breaks:result,totalMinutes:total};
        }catch(error){return {valid:false,error:error.message};}
    }
    function normalize(raw,date,now=Date.now()){
        const today=new Date(now+10800000).toISOString().slice(0,10),out={};
        if(Array.isArray(raw))raw={[date||today]:{breaks:raw,locked:true}};
        if(!raw||typeof raw!=='object')return out;
        for(const [key,value]of Object.entries(raw))if(validDate(key)&&key>=addDate(today,-RETENTION)&&key<=addDate(today,2)){
            const v=Array.isArray(value)?{breaks:value,locked:true}:value;
            if(v&&typeof v==='object')out[key]={...v,date:key,breaks:Array.isArray(v.breaks)?v.breaks:[]};
        }
        return out;
    }
    function migrate(raw,settings={},zone='Asia/Riyadh',now=Date.now()){
        const out=normalize(raw,bounds(settings,now,zone).dateStr,now);
        for(const [date,record]of Object.entries(out)){
            if(record.timezone&&Number.isFinite(record.cycle_start)&&Number.isFinite(record.cycle_end)&&record.breaks.every(b=>b.start_at&&b.end_at))continue;
            const b=dayBounds(date,record.day_start_hour??settings.day_start_hour,record.timezone||zone);
            const result=validate(record.breaks,b);
            out[date]={...record,timezone:b.timezone,day_start_hour:b.dayStartHour,cycle_start:+b.start,cycle_end:+b.end,
                breaks:result.valid?result.breaks:record.breaks};
        }
        return out;
    }
    function activeBreak(raw,settings={},now=Date.now()){
        const utc=new Date(now+10800000).toISOString().slice(0,10);
        const source=Array.isArray(raw)?{[bounds(settings,now).dateStr]:{breaks:raw}}:raw||{};
        for(let i=-2;i<=1;i++){
            const date=addDate(utc,i),record=source[date],items=Array.isArray(record)?record:record?.breaks;
            if(!Array.isArray(items))continue;
            if(record.window_started_at&&!record.locked&&now-record.window_started_at<WINDOW)continue;
            const zone=record.timezone||settings.break_timezone||'Asia/Riyadh',hour=record.day_start_hour??settings.day_start_hour??0;
            const b={dateStr:date,dayStartHour:hour,timezone:zone};
            for(const item of items){try{const t=interval(item,b);if(now>=t.startTime&&now<t.endTime)return {break:item,...t,timezone:zone,date};}catch{}}
        }
        return null;
    }
    function active(raw,settings={},now=Date.now()){return !!activeBreak(raw,settings,now);}
    function merge(previous,incoming,settings={},now=Date.now()){
        const logical=bounds(settings,now).dateStr,out=normalize(previous,logical,now),next=normalize(incoming,logical,now);
        for(const [date,record]of Object.entries(next)){
            const old=out[date];if(old?.locked&&old.breaks.length){continue;}
            const zone=old?.timezone||record.timezone||settings.break_timezone||'Asia/Riyadh';
            const hour=old?.day_start_hour??record.day_start_hour??settings.day_start_hour??0;
            const b=dayBounds(date,hour,zone),start=+b.start,end=+b.end;
            const started=[old?.window_started_at,record.window_started_at].filter(n=>Number.isFinite(n)&&n>0);
            const window_started_at=started.length?Math.min(now,...started):null;
            const expired=window_started_at&&now-window_started_at>=WINDOW;
            const valid=validate(record.breaks,b),oldValid=validate(old?.breaks,b);
            if(record.breaks.length&&!valid.valid)throw Error(valid.error);
            const chosen=expired&&oldValid.valid?old.breaks:valid.valid?valid.breaks:old?.breaks||[];
            out[date]={...record,date,timezone:b.timezone,day_start_hour:b.dayStartHour,cycle_start:start,cycle_end:end,window_started_at,
                breaks:chosen,locked:chosen.length>0&&!!(record.locked||expired||old?.locked),repair_required:!!expired&&!chosen.length};
        }
        return out;
    }
    root.TaskitatorBreaks={DAY,WINDOW,RETENTION,parts,timezone,time,bounds,dayBounds,interval,validate,normalize,migrate,activeBreak,active,merge};
})(globalThis);

// <<< MODULE_END: pro/break-core.js >>>
// <<< MODULE_START: vault-client.js >>>
(function () {
    'use strict';
    const auth = () => window.TaskitatorAuth;
    const byId = id => document.getElementById(id);
    const pendingKey = 'taskitator_key_verification';
    const models={gemini:['gemini-3.5-flash-lite','gemini-3.1-flash-lite'],claude:['claude-haiku-5-5'],openai:['gpt-6-luna']};
    const names={gemini:'Gemini',claude:'Claude',openai:'ChatGPT'};
    let metadata = {ready:false,saved:false,pending:[]}, owner = null, revealed = '', revealTimer;
    let providers={gemini:metadata,claude:{ready:false,saved:false,pending:[]},openai:{ready:false,saved:false,pending:[]}},activeProvider='gemini',viewedProvider='gemini',inflight=0,hosted=false;
    let operation = null, proofId = null, verified = false, busy = false;
    const api = (path,body,method='POST',extra={}) => auth().api(path,{method,...extra,...(body?{body:JSON.stringify(body)}:{})});
    function status(message, isTest = null) {
        const el=byId('vaultFeedback');
        if(!el)return;
        if(isTest === true || isTest === false) {
            el.className = 'vault-test-popup ' + (isTest ? 'success' : 'error');
            const safeText = String(message || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            el.innerHTML = `<span style="font-size:1.15rem;line-height:1;margin-inline-end:6px;">${isTest ? '✓' : '✕'}</span><span>${safeText}</span>`;
            el.style.display = 'flex';
        } else {
            el.className = '';
            el.style.display = 'block';
            el.textContent = message;
        }
    }
    function acceptMetadata(data,follow=false){
        // Pro accounts not in personal-key mode use Taskitator's hosted AI: no key needed.
        if(Object.hasOwn(data,'hosted'))hosted=Boolean(data.hosted);
        const previous=activeProvider+':'+(providers[activeProvider]?.version||'empty');
        if(data.providers)providers=data.providers;
        else providers[data.provider||'gemini']=data;
        if(Object.hasOwn(models,data.selected_provider))activeProvider=data.selected_provider;
        if(follow)viewedProvider=activeProvider;
        metadata=providers[viewedProvider]||{ready:false,saved:false,pending:[]};
        const changed=previous!==activeProvider+':'+(providers[activeProvider]?.version||'empty');
        if(changed){
            clearReveal();sessionStorage.removeItem('gemini_fallback_active');
            window.dispatchEvent?.(new CustomEvent('taskitator-ai-provider-changed',{detail:{provider:activeProvider}}));
        }
        render();return data;
    }
    function clearReveal() {
        revealed='';clearTimeout(revealTimer);
        const field=byId('vaultRevealedKey');if(field)field.value='';
        const area=byId('vaultRevealArea');if(area)area.hidden=true;
    }
    function legacyEntries(user) {
        const entries=[];
        const parseSettings=snapshot=>JSON.parse(snapshot.taskitator_settings||'{}');
        const current=JSON.parse(localStorage.getItem('taskitator_settings')||'{}');
        const localOwner=localStorage.getItem('taskitator_local_owner') || localStorage.getItem('taskitator_legacy_local_owner') || current.worker_username;
        if(localOwner===user)entries.push({key:'taskitator_settings',settings:[current],value:current,direct:true});
        for(const key of Object.keys(localStorage)){
            try{
                if(key==='taskitator_account_cache_v2:'+encodeURIComponent(user)){
                    const value=JSON.parse(localStorage.getItem(key));entries.push({key,value,settings:[parseSettings(value)]});
                }else if(key==='taskitator_account_recovery_v1:'+encodeURIComponent(user)){
                    const value=JSON.parse(localStorage.getItem(key));
                    if(!Array.isArray(value))throw new Error();
                    entries.push({key,value,settings:value.map(parseSettings),array:true});
                }else if(key==='taskitator_unclaimed_backup'){
                    const value=JSON.parse(localStorage.getItem(key)),settings=parseSettings(value);
                    if(settings.worker_username===user)entries.push({key,value,settings:[settings]});
                }
            }catch{auth().storageWarnings.push('An unreadable browser backup remains on this device. Review it before clearing browser data.');}
        }
        return entries;
    }
    function render() {
        for(const chip of document.querySelectorAll?.('.copilot-model-chip')||[])chip.textContent=hosted?'Taskitator AI':names[activeProvider];
        if(byId('vaultHostedNote'))byId('vaultHostedNote').hidden=!hosted;
        if(!byId('vaultStatus'))return;
        byId('vaultStatus').textContent=!metadata.ready?'Key storage isn\'t set up on the server yet.':metadata.saved?
            '✓ '+names[viewedProvider]+' key saved · ends in '+metadata.suffix:'No '+names[viewedProvider]+' key saved yet.';
        if(byId('aiProviderSelect')){byId('aiProviderSelect').value=viewedProvider;byId('aiProviderSelect').disabled=busy;}
        if(byId('aiActiveProvider'))byId('aiActiveProvider').textContent='Currently used for AI: '+names[activeProvider];
        if(byId('vaultUseProviderBtn')){
            byId('vaultUseProviderBtn').disabled=busy || !metadata.ready || !metadata.saved || viewedProvider===activeProvider;
            byId('vaultUseProviderBtn').textContent=viewedProvider===activeProvider?names[viewedProvider]+' is active':'Switch to '+names[viewedProvider];
        }
        if(byId('vaultModelInfo'))byId('vaultModelInfo').textContent=viewedProvider==='claude'?
            'Uses Claude. It never falls back to Gemini on its own. Accepts JPG, PNG, WebP and PDF. Convert HEIC photos first, or use Gemini for them.':
            viewedProvider==='openai'?
            'Uses ChatGPT (GPT-6 Luna). Needs an OpenAI API key from platform.openai.com with billing set up. A ChatGPT Plus or Pro subscription doesn’t include API access. It never falls back to another provider. Accepts JPG, PNG, WebP and PDF. Convert HEIC photos first, or use Gemini for them. Universe AI reviews still use your Gemini key.':
            'Uses Gemini. If it hits its quota or is unavailable, Taskitator retries with a lighter Gemini model. It never switches to Claude on its own.';
        byId('vaultRecovered').replaceChildren();
        for(const item of metadata.pending||[]){
            const row=document.createElement('div');row.className='vault-recovery-row';
            const label=document.createElement('span');label.textContent='Recovered key ending in '+item.suffix;row.append(label);
            for(const [label,kind]of [['Use this key','save'],['Show','reveal'],['Remove','delete']]){
                const button=document.createElement('button');button.type='button';button.className='icon-btn';button.textContent=label;
                button.addEventListener('click',()=>open(kind,item.id));row.append(button);
            }
            byId('vaultRecovered').append(row);
        }
        if(metadata.archive_pending){
            const message=document.createElement('p');message.textContent='More old Claude keys are still stored. Use or remove the ones above, then press Refresh. If none show up, contact support.';
            byId('vaultRecovered').append(message);
        }
        for(const [id,needsSaved]of [['vaultSaveBtn',false],['vaultShowBtn',true],['vaultCopyBtn',true],['vaultDeleteBtn',true],['vaultTestBtn',true]]){
            byId(id).disabled=busy || !metadata.ready || (needsSaved && !metadata.saved);
        }
    }
    const vault = {
        get provider(){return activeProvider;},
        get hosted(){return owner===auth()?.account?.user && hosted;},
        get available(){return owner===auth()?.account?.user && (hosted || Boolean(providers[activeProvider]?.ready && providers[activeProvider]?.saved));},
        // Hosted requests never fall back to another model; the Worker picks the hosted model.
        selection(){return {provider:activeProvider,primary:models[activeProvider][0],fallback:hosted?null:(models[activeProvider][1]||null),keyVersion:providers[activeProvider]?.version};},
        async refresh(follow=false){
            const user=auth().account?.user,session=window.Clerk.session?.id;
            const data=await api('/ai/keys',null,'GET');
            if(user!==auth().account?.user || session!==window.Clerk.session?.id)throw new Error('You switched accounts. Reload the page to see this account\'s AI settings.');
            return acceptMetadata(data,follow);
        },
        async initialize(){
            const user=auth().account?.user;if(!user)return;
            const sessionId=window.Clerk.session.id;
            owner=user;activeProvider='gemini';viewedProvider='gemini';await this.refresh(true);
            const entries=legacyEntries(user),keys=[],claudeKeys=[];
            for(const entry of entries)for(const settings of entry.settings){
                if(typeof settings.gemini_api_key==='string' && settings.gemini_api_key.trim())keys.push(settings.gemini_api_key);
                if(typeof settings.claude_api_key==='string' && settings.claude_api_key.trim())claudeKeys.push(settings.claude_api_key);
            }
            if(keys.length||claudeKeys.length){
                // A browser key is recovered, never silently made active. Only a
                // one-use verified save can select it as the current provider key.
                acceptMetadata(await api('/ai/keys/stage',{keys:[...new Set(keys)],claude_keys:[...new Set(claudeKeys)]}));
                if(auth().account?.user!==user || window.Clerk.session?.id!==sessionId)throw new Error('Account changed during key migration. Reload to continue.');
            }
            for(const entry of entries){
                if(!entry.settings.some(settings=>'gemini_api_key' in settings || 'claude_api_key' in settings))continue;
                const clean=entry.settings.map(settings=>auth().cleanSettings(settings));
                if(entry.direct)localStorage.setItem(entry.key,JSON.stringify(clean[0]));
                else{
                    (entry.array?entry.value:[entry.value]).forEach((snapshot,i)=>snapshot.taskitator_settings=JSON.stringify(clean[i]));
                    localStorage.setItem(entry.key,JSON.stringify(entry.value));
                }
            }
            render();
        },
        async generate(model,payload,selection=this.selection()){
            // Return a Response to preserve the existing audit/fallback behavior.
            inflight++;
            try{return Response.json(await api('/ai/generate',{model,payload,provider:selection.provider,key_version:selection.keyVersion},'POST',{timeoutMs:70000}));}
            catch(error){return Response.json({error:{message:error.message}},{status:error.status||503});}
            finally{inflight--;}
        },
        clear:clearReveal
    };
    function updateDialog(){
        byId('vaultPasswordBtn').disabled=busy || window.Clerk.user?.passwordEnabled===false;
        byId('vaultGoogleBtn').disabled=busy;
        byId('vaultConfirmBtn').disabled=busy || !verified;
        byId('vaultCancelBtn').disabled=busy;
        byId('vaultNewKey').disabled=busy;
        byId('vaultNewKeyArea').hidden=operation?.kind!=='save' || Boolean(operation?.stageId);
    }
    function dialogMessage(message){
        const el=byId('vaultDialogFeedback');
        if(!el)return;
        el.textContent=message;
        const isErr=/needs one-time setup|misconfigured|Connect your Google|expired|failed|error|invalid/i.test(message);
        const isOk=/confirmed/i.test(message);
        el.style.cssText=isErr?'padding:10px 12px;border-radius:8px;background:rgba(239,68,68,0.16);border:1px solid #ef4444;color:#fca5a5;font-weight:600;margin:10px 0;':
                         isOk?'padding:10px 12px;border-radius:8px;background:rgba(16,185,129,0.16);border:1px solid #10b981;color:#34d399;font-weight:600;margin:10px 0;':
                         'padding:8px 0;color:#cbd5e1;';
    }
    function open(kind,stageId=null){
        if(busy)return;
        // Google returns to a fresh Settings load on whatever section was last open.
        // Show the AI & Pro section so the revealed key and clipboard fallback appear.
        document.querySelector('[data-tab="tab-ai"]')?.click();
        clearReveal();operation={kind,stageId,provider:viewedProvider};proofId=null;verified=false;
        byId('vaultPassword').value='';byId('vaultNewKey').value='';
        byId('vaultDialogTitle').textContent=({save:stageId?'Use recovered key':'Add or replace your '+names[viewedProvider]+' key',delete:stageId?'Remove recovered key':'Delete your '+names[viewedProvider]+' key',reveal:'Show your '+names[viewedProvider]+' key',copy:'Copy your '+names[viewedProvider]+' key'})[kind];
        if(byId('vaultNewKeyLabel'))byId('vaultNewKeyLabel').textContent=viewedProvider==='openai'?'New OpenAI API key (platform.openai.com)':'New '+names[viewedProvider]+' API key';
        dialogMessage('First, confirm it\'s you with your password or the Google account linked to this login. Each confirmation covers this one action.');
        byId('vaultConfirmBtn').textContent=kind==='delete'?'Delete key':kind==='save'?'Save key':'Continue';
        byId('vaultDialog').showModal();updateDialog();
    }
    function action(){return 'api-key-'+(['copy','reveal'].includes(operation.kind)?'reveal':operation.kind);}
    async function start(method){
        const result=await api('/auth/verification/start',{method,action:action(),stage_id:operation.stageId,provider:operation.provider});
        proofId=result.verification_id;return result;
    }
    async function password(){
        if(busy)return;busy=true;verified=false;updateDialog();
        try{
            const input=byId('vaultPassword');if(!input.value)throw new Error('Enter your password first.');
            dialogMessage('Checking your password…');await start('password');
            await window.Clerk.session.startVerification({level:'first_factor'});
            const result=await window.Clerk.session.attemptFirstFactorVerification({strategy:'password',password:input.value});
            if(result.status!=='complete')throw new Error('Password confirmation did not complete.');
            await api('/auth/verification/password',{verification_id:proofId,action:action()},'POST',{freshToken:true});
            verified=true;dialogMessage('Identity confirmed. Continue within five minutes.');
        }catch(error){dialogMessage(error.message);}
        finally{byId('vaultPassword').value='';busy=false;updateDialog();}
    }
    function googleAuthorizationUrl(value) {
        let url;
        try {
            if (typeof value !== 'string' || !value.trim()) throw new Error();
            url = new URL(value);
            if (url.origin !== 'https://accounts.google.com' || url.pathname !== '/o/oauth2/v2/auth' ||
                url.username || url.password || url.hash) throw new Error();
        } catch {
            throw new Error('Google confirmation URL is missing or invalid. Check the Worker Google OAuth settings in pro/verification-setup.html, then retry or cancel.');
        }
        return url.href;
    }
    async function google(){
        if(busy)return;busy=true;verified=false;updateDialog();
        try{
            const result=await start('google');
            const authorizationUrl = googleAuthorizationUrl(result.authorization_url);
            // Only action metadata survives navigation; no API key or password.
            sessionStorage.setItem(pendingKey,JSON.stringify({...operation,proofId,user:auth().account.user,session:window.Clerk.session.id}));
            byId('vaultNewKey').value='';byId('vaultPassword').value='';
            location.assign(authorizationUrl);
        }catch(error){dialogMessage(error.message);busy=false;updateDialog();}
    }
    async function confirm(){
        if(busy||!verified)return;busy=true;updateDialog();
        try{
            const body={verification_id:proofId,stage_id:operation.stageId,provider:operation.provider};
            if(operation.kind==='save'){
                if(!operation.stageId)body.key=byId('vaultNewKey').value;
                const result=await api('/ai/keys',body);acceptMetadata(result);status(result.test.message+(activeProvider===viewedProvider?'':' To start using it, press “Switch to '+names[viewedProvider]+'”.'));
            }else if(operation.kind==='delete'){
                acceptMetadata(await api('/ai/keys',body,'DELETE'));status('Key deleted from Taskitator. It still works elsewhere until you revoke it in '+(operation.provider==='claude'?'Claude Console.':operation.provider==='openai'?'the OpenAI platform (platform.openai.com).':'Google AI Studio.'));
            }else{
                const result=await api('/ai/keys/reveal',body);revealed=result.key;
                byId('vaultRevealedKey').value=revealed;byId('vaultRevealArea').hidden=false;
                revealTimer=setTimeout(clearReveal,Math.min(result.reveal_seconds||30,30)*1000);
                status('Your key is shown below for 30 seconds. Anything you copy stays on your clipboard.');
                if(operation.kind==='copy'){
                    try{await navigator.clipboard.writeText(revealed);status('✓ Key copied. It stays on your clipboard until you copy something else.');}
                    catch{status('Key ready. Press Copy below while it\'s visible.');}
                }
            }
            byId('vaultDialog').close();verified=false;sessionStorage.removeItem(pendingKey);render();
        }catch(error){
            if(error.status===403)verified=false;
            dialogMessage(error.message+' If the request timed out, refresh key status before trying again.');
        }finally{byId('vaultNewKey').value='';byId('vaultPassword').value='';busy=false;updateDialog();render();}
    }
    window.TaskitatorVault=vault;
    window.addEventListener('pagehide',()=>{clearReveal();for(const id of ['vaultPassword','vaultNewKey']){const el=byId(id);if(el)el.value='';}});
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden'){clearReveal();const input=byId('vaultPassword');if(input)input.value='';}});
    window.addEventListener('taskitator-auth-ready',async()=>{
        if(!byId('vaultDialog'))return;
        render();
        byId('aiProviderSelect')?.addEventListener('change',event=>{
            if(!Object.hasOwn(models,event.target.value))return;
            clearReveal();viewedProvider=event.target.value;metadata=providers[viewedProvider]||{ready:false,saved:false,pending:[]};render();
            status('Viewing your '+names[viewedProvider]+' key. To make '+names[viewedProvider]+' the one Taskitator uses, save a key and press “Switch to '+names[viewedProvider]+'”.');
        });
        byId('vaultModelInfoBtn')?.addEventListener('click',()=>{
            const info=byId('vaultModelInfo');info.hidden=!info.hidden;byId('vaultModelInfoBtn').setAttribute('aria-expanded',String(!info.hidden));
        });
        byId('vaultUseProviderBtn')?.addEventListener('click',async()=>{
            if(busy)return;busy=true;render();clearReveal();
            try{if(inflight)throw new Error('An AI request is still running. Wait for it to finish, then switch.');
                acceptMetadata(await api('/ai/provider',{provider:viewedProvider}));status('✓ Taskitator now uses '+names[activeProvider]+'. Your other key is still saved.');
            }catch(error){status(error.message);}finally{busy=false;render();}
        });
        for(const [id,kind]of [['vaultSaveBtn','save'],['vaultShowBtn','reveal'],['vaultCopyBtn','copy'],['vaultDeleteBtn','delete']])byId(id).addEventListener('click',()=>open(kind));
        byId('vaultPasswordBtn').addEventListener('click',password);byId('vaultGoogleBtn').addEventListener('click',google);
        byId('vaultConfirmBtn').addEventListener('click',confirm);
        byId('vaultCancelBtn').addEventListener('click',()=>{if(!busy)byId('vaultDialog').close();});
        byId('vaultDialog').addEventListener('cancel',event=>{if(busy)event.preventDefault();});
        byId('vaultDialog').addEventListener('close',()=>{verified=false;proofId=null;byId('vaultNewKey').value='';byId('vaultPassword').value='';});
        byId('vaultHideBtn').addEventListener('click',clearReveal);
        byId('vaultCopyDisplayedBtn').addEventListener('click',async()=>{
            if(!revealed)return;try{await navigator.clipboard.writeText(revealed);status('✓ Key copied.');}catch{status('Couldn\'t copy automatically. Select the key and copy it yourself.');}
        });
        byId('vaultRefreshBtn').addEventListener('click',async()=>{if(busy)return;busy=true;render();clearReveal();try{await vault.refresh();status('Key status updated.');}catch(error){status(error.message);}finally{busy=false;render();}});
        byId('vaultTestBtn').addEventListener('click',async()=>{
            if(busy)return;busy=true;render();
            try{
                const res = await api('/ai/keys/test',{provider:viewedProvider});
                status(names[viewedProvider]+': '+(res.message || 'Key works.'), true);
            }catch(error){
                status(error.message || 'The key didn\'t work. Check it and try again.', false);
            }finally{
                busy=false;render();
            }
        });
        // The part after the dot is a one-time secret from the Google step. Only the browser that started this confirmation sends it back.
        const match=/^#key-verification=([a-f0-9]{64})(?:\.([a-f0-9]{64}))?$/.exec(location.hash);
        if(match){
            history.replaceState(null,'',location.pathname+location.search);
            try{
                const pending=JSON.parse(sessionStorage.getItem(pendingKey)||'null');sessionStorage.removeItem(pendingKey);
                if(pending?.proofId!==match[1] || pending.user!==auth().account.user || pending.session!==window.Clerk.session.id || !['save','delete','reveal','copy'].includes(pending.kind))throw new Error('That Google sign-in was for a different session. Please start again.');
                const provider=pending.provider||'gemini';if(!Object.hasOwn(models,provider))throw new Error('Something went wrong with that confirmation. Please start again.');
                viewedProvider=provider;metadata=providers[provider]||{ready:false,saved:false,pending:[]};render();
                open(pending.kind,pending.stageId);proofId=match[1];
                const result=await api('/auth/verification/status',{verification_id:proofId,action:action(),completion:match[2]});
                verified=result.verified && (!result.context || result.context.provider===provider);
                dialogMessage(verified?'Google sign-in confirmed. Finish within 5 minutes. If you\'re adding a key, paste it now.':result.reason==='google-session-old'?'Your Google sign-in is too old to confirm this. Sign out of Google and sign in again, then retry, or use your password instead.':'Google sign-in was cancelled or failed. Try again with the Google account linked to this login.');
                updateDialog();
            }catch(error){status(error.message);}
        }
    });
    window.addEventListener('taskitator-synced',()=>{
        if(!busy && owner && owner===auth().account?.user)vault.refresh().catch(error=>status(error.message));
    });
})();

// <<< MODULE_END: vault-client.js >>>
// <<< MODULE_START: audit-engine.js >>>
// File: audit-engine.js
/**
 * audit-engine.js
 * Taskitator Core Engine
 * Manages BYOK Gemini Verification Cascade, Multimodal Pre-Flight Criteria Validation,
 * Emergency Bypass Tokens, and Break Limits
 */

const TaskitatorEngine = {
    STORAGE_KEY_SETTINGS: 'taskitator_settings',
    STORAGE_KEY_EMERGENCY: 'taskitator_emergency_state',
    STORAGE_KEY_BREAKS: 'taskitator_daily_breaks',

    PRIMARY_MODEL: 'gemini-3.5-flash-lite',
    FALLBACK_MODEL: 'gemini-3.1-flash-lite',

    // Reference exemplars and submitted proof have separate limits.
    MAX_FILE_SIZE_MB: 5,
    MAX_PROOF_PHOTO_MB: 8,
    MAX_PROOF_DOCUMENT_MB: 30,
    MAX_PROOF_TOTAL_MB: 40,

    // In-memory cache for pre-flight criteria validations to prevent duplicate API hits
    _criteriaValidationCache: new Map(),

    // =========================================================================
    // 1. Break Engine: Scheduled and Flexible systems, owned by the Worker
    // =========================================================================
    // The browser keeps only the last server answer for display. Every action goes to
    // /breaks; the Worker decides locks, deadlines, active breaks and allowance.
    BreakEngine: {
        PLANNING_WINDOW_MS:600000,ALLOWANCE_MINUTES:180,FLEX_MINIMUM_MINUTES:10,STATE_KEY:'taskitator_break_state',
        core(){if(!globalThis.TaskitatorBreaks)throw new Error('Refresh Taskitator to load break scheduling.');return globalThis.TaskitatorBreaks;},
        settings(){try{return JSON.parse(localStorage.getItem(TaskitatorEngine.STORAGE_KEY_SETTINGS)||'{}');}catch{return {}; }},
        zone(){const pinned=this.settings().break_timezone;return pinned||'Asia/Riyadh';},// Phase 7.16: Riyadh time, never the device's own zone
        owner(){return window.TaskitatorAuth?.userId||null;},
        getDayStartHour(){return Math.max(0,Math.min(4,Number(this.settings().day_start_hour)||0));},
        state(){try{const s=JSON.parse(localStorage.getItem(this.STATE_KEY)||'null');return s&&s.view&&s.owner===this.owner()?s:null;}catch{return null;}},
        serverNow(){return Date.now()+(this.state()?.offset||0);},
        // Server view for the logical day in progress, or null when it is unknown or has ended.
        current(){const s=this.state(),now=Date.now()+(s?.offset||0);return s&&now>=s.view.cycle_start&&now<s.view.cycle_end?s.view:null;},
        accept(view){
            if(!view||typeof view!=='object'||!view.date)throw new Error('The break service returned an invalid answer.');
            try{localStorage.setItem(this.STATE_KEY,JSON.stringify({owner:this.owner(),offset:view.server_now-Date.now(),view}));}catch{}
            if(view.record){const data=this.getAllBreakData();data[view.date]=view.record;
                try{localStorage.setItem(TaskitatorEngine.STORAGE_KEY_BREAKS,JSON.stringify(this.core().normalize(data)));}catch{}}
            window.dispatchEvent?.(new CustomEvent('taskitator-breaks-changed'));
            return view;
        },
        async request(body){
            const auth=window.TaskitatorAuth,offline=window.TaskitatorOffline;
            // Read-only offline: the last server answer stays visible; every change needs the Worker.
            if(offline?.active&&!body){
                const view=this.state()?.view;
                if(view)return view;
                throw new offline.OfflineError('Break details load when you are back online.');
            }
            if(!auth?.api||!auth.signedIn)throw new Error('Sign in to manage breaks.');
            const view=body?await auth.api('/breaks',{method:'POST',body:JSON.stringify({timezone:this.zone(),...body})})
                :await auth.api('/breaks?tz='+encodeURIComponent(this.zone()),{method:'GET'});
            return this.accept(view);
        },
        refresh(){return this.request(null);},
        lock(system){return this.request({action:'lock',system});},
        startPlanning(){return this.request({action:'plan_start'});},
        cancelPlanning(){return this.request({action:'plan_cancel'});},
        saveSchedule(breaks,reserved){return this.request({action:'schedule_save',breaks,...(Array.isArray(reserved)?{reserved}:{})});},
        // Same retry rule as Flexible starts: a lost response reuses its request ID.
        async startReserved(id){
            if(this._pendingReserved?.id!==id)this._pendingReserved={id,op:'brk_'+crypto.randomUUID().replace(/-/g,'')};
            try{const view=await this.request({action:'reserved_start',id,operation_id:this._pendingReserved.op});this._pendingReserved=null;return view;}
            catch(error){if(error.status)this._pendingReserved=null;throw error;}
        },
        // A retried start (lost response) reuses its request ID, so the server never starts two breaks.
        async startFlexible(mode,minutes=null,auto=false){
            const key=mode+':'+minutes+':'+auto;
            if(this._pendingStart?.key!==key)this._pendingStart={key,id:'brk_'+crypto.randomUUID().replace(/-/g,'')};
            try{const view=await this.request({action:'flex_start',mode,...(minutes===null?{}:{minutes}),...(auto?{auto:true}:{}),operation_id:this._pendingStart.id});this._pendingStart=null;return view;}
            catch(error){if(error.status)this._pendingStart=null;throw error;}
        },
        endFlexible(id,timerEnd=false){return this.request({action:'flex_end',break_id:id,...(timerEnd?{timer_end:true}:{})});},
        // Phase 7.16: the longest Flexible break that fits before the next blocked period, worked out from the last server
        // answer (no extra request). An emergency bypass leaves `blocked` empty. The server re-checks when the break starts.
        flexCap(length){
            const f=this.current()?.flexible,now=this.serverNow(),next=(f?.blocked||[]).filter(t=>t.start_at>now).map(t=>t.start_at).sort((a,b)=>a-b)[0];
            if(next===undefined)return {minutes:length,capped:false,next_at:null,max:null};
            const max=Math.floor((next-now)/60000);
            return length>max?{minutes:max,capped:true,next_at:next,max}:{minutes:length,capped:false,next_at:next,max};
        },
        saveStrict(config,revision){return this.request({action:'strict_save',config,revision});},
        getLogicalDayBounds(dayStartHour=null){
            const v=this.current();
            if(v)return {dateStr:v.date,start:new Date(v.cycle_start),end:new Date(v.cycle_end),cutoff6h:new Date(v.cycle_end-6*3600000),dayStartHour:v.day_start_hour,timezone:v.timezone};
            const settings=this.settings();if(dayStartHour!==null)settings.day_start_hour=dayStartHour;
            return this.core().bounds(settings,this.serverNow(),settings.break_timezone||this.zone());
        },
        getAllBreakData(){try{
            const settings=this.settings();
            return this.core().migrate(JSON.parse(localStorage.getItem(TaskitatorEngine.STORAGE_KEY_BREAKS)||'{}'),settings,settings.break_timezone||this.zone());
        }catch{return {}; }},
        getBreakRecord(date){return {date,window_started_at:null,locked:false,breaks:[],...this.getAllBreakData()[date]};},
        // Compatibility view for Settings and older callers.
        getPlanningStatus(){
            const v=this.current(),bounds=this.getLogicalDayBounds(),now=this.serverNow(),s=v?.scheduled,planning=s?.planning;
            const open=!!planning&&now<planning.deadline,closed=now>=+bounds.cutoff6h;
            const reason=s?.saved&&!open?'Today’s schedule is final until the next day cycle.':
                v?.system==='scheduled'&&!s?.saved&&closed?'Planning is closed during the final 6 hours of this cycle.':!v?'Open the break panel to load today’s breaks.':closed&&!open?'Planning is closed during the final 6 hours of this cycle.':'';
            return {bounds,record:this.getBreakRecord(bounds.dateStr),view:v,system:v?.system||null,isRepair:false,isRunning:open,
                isLocked:!!s?.locked&&!open,isInBuffer:closed&&!open,canStart:!!s?.can_start_planning,canEdit:open,
                remainingWindowMs:open?Math.max(0,planning.deadline-now):0,reason};
        },
        isSelectionWindowOpen(){const s=this.getPlanningStatus();return s.canStart||s.canEdit;},
        getTodayBreaks(){const b=this.getLogicalDayBounds();return this.getBreakRecord(b.dateStr).breaks;},
        getBreakTimestamps(b,bounds){return this.core().interval(b,bounds);},
        // Remaining Flexible allowance as of now, from the last server answer.
        allowance(){
            const v=this.current();if(!v)return null;
            const a=v.flexible?.active,now=this.serverNow();
            const live=a?Math.ceil((Math.min(now,a.ends_at)-a.started_at)/60000)-Math.ceil((Math.min(v.server_now,a.ends_at)-a.started_at)/60000):0;
            const total=v.allowance.total||this.ALLOWANCE_MINUTES,used=Math.min(total,v.allowance.used+Math.max(0,live));
            return {total,used,remaining:Math.max(0,total-used-(v.allowance.reserved||0)),percent:Math.max(0,total-used-(v.allowance.reserved||0))/total*100};
        },
        getActiveBreak(){
            const now=this.serverNow(),v=this.current(),a=v?.flexible?.active;
            if(a&&now>=a.started_at&&now<a.ends_at)return {break:{start_at:new Date(a.started_at).toISOString(),end_at:new Date(a.ends_at).toISOString(),kind:'flexible'},startTime:a.started_at,endTime:a.ends_at,flexible:true,id:a.id,canEndAt:a.can_end_at,timezone:v.timezone,date:v.date};
            return this.core().activeBreak(this.getAllBreakData(),{...this.settings(),break_timezone:this.getLogicalDayBounds().timezone},now);
        },
        isCurrentlyOnBreak(){return !!this.getActiveBreak();}
    },

    // =========================================================================
    // 2. Emergency Manager (4 Uses Per Cycle, 15m Unlock Window)
    // =========================================================================
    EmergencyManager: {
        getState() {
            let state = {};
            try {
                state = JSON.parse(localStorage.getItem(TaskitatorEngine.STORAGE_KEY_EMERGENCY) || '{}');
            } catch (e) {
                state = {};
            }

            let settings = {};
            try {
                settings = JSON.parse(localStorage.getItem(TaskitatorEngine.STORAGE_KEY_SETTINGS) || '{}');
            } catch (e) {
                settings = {};
            }

            const weekendEnd = settings.weekend_end !== undefined ? Number(settings.weekend_end) : 6;
            const now = new Date();
            const currentCycleId = this.getCycleIdentifier(now, weekendEnd);

            if (!state.server_managed && (!state.cycle_id || state.cycle_id !== currentCycleId)) {
                state = {
                    cycle_id: currentCycleId,
                    uses_left: 4,
                    active_until: null
                };
                localStorage.setItem(TaskitatorEngine.STORAGE_KEY_EMERGENCY, JSON.stringify(state));
            }

            if(!state.server_managed)state.active_until=null;
            return state;
        },

        getCycleIdentifier(date, weekendEndDay) {
            const resetDay = (weekendEndDay + 1) % 7;
            // Phase 7.16: the week starts on a Riyadh calendar day, not the device's day or the UTC date.
            const T = window.TaskitatorTime, p = T.parts(date);
            const diff = (p.weekday < resetDay) ? (7 - resetDay + p.weekday) : (p.weekday - resetDay);
            const start = T.shift(p.date, -diff), startDow = new Date(start + 'T00:00:00Z').getUTCDay();
            return `${start.slice(0, 4)}-W${Math.ceil((Number(start.slice(8, 10)) + (6 - startDow)) / 7)}-start-${start}`;
        },

        isBypassActive() {
            const state = this.getState();
            if (!state.active_until) return false;
            return new Date().getTime() < new Date(state.active_until).getTime();
        },

        getRemainingWindowSeconds() {
            const state = this.getState();
            if (!state.active_until) return 0;
            const diff = Math.floor((new Date(state.active_until).getTime() - new Date().getTime()) / 1000);
            return diff > 0 ? diff : 0;
        },

        async activateBypass() {
            try { return await window.TaskitatorPro.activateBypass(); }
            catch(error) { return {success:false,error:error.message}; }
        }
    },

    // =========================================================================
    // 3. AI Verification Cascade (Forensic Auditor & Failover)
    // =========================================================================
    AuditEngine: {
        selection(){return window.TaskitatorVault?.selection?.()||{provider:'gemini',primary:TaskitatorEngine.PRIMARY_MODEL,fallback:TaskitatorEngine.FALLBACK_MODEL};},
        validateFile(file, maxMb = TaskitatorEngine.MAX_FILE_SIZE_MB) {
            if (!file) {
                return { valid: false, error: 'No file attached.' };
            }

            const maxBytes = maxMb * 1024 * 1024;
            if (file.size > maxBytes) {
                return {
                    valid: false,
                    error: `File size (${(file.size / (1024 * 1024)).toFixed(1)} MB) exceeds the ${maxMb} MB upload limit.`
                };
            }

            const allowedTypes = [
                'image/jpeg',
                'image/png',
                'image/webp',
                'image/heic',
                'application/pdf'
            ];

            const isPdf = this.isPdf(file);
            const isAllowed = allowedTypes.includes(file.type) || isPdf;

            if (!isAllowed) {
                return { valid: false, error: 'Unsupported file type. Please upload a photo (JPG, PNG, WebP) or PDF document.' };
            }

            return { valid: true };
        },

        isPdf(file) {
            return file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
        },

        validateProofFiles(files) {
            if (!files.length || files.length > 5)
                return { valid: false, error: 'Attach between 1 and 5 proof files.' };
            let bytes = 0;
            for (const file of files) {
                const max = this.isPdf(file) ? TaskitatorEngine.MAX_PROOF_DOCUMENT_MB : TaskitatorEngine.MAX_PROOF_PHOTO_MB;
                const check = this.validateFile(file, max);
                if (!check.valid) return check;
                bytes += file.size;
            }
            const max = TaskitatorEngine.MAX_PROOF_TOTAL_MB;
            if (bytes > max * 1024 * 1024)
                return { valid: false, error: `Proof files together must be at most ${max} MB.` };
            return { valid: true };
        },

        async encodeProofFile(file, provider) {
            // Claude accepts at most 10 MB of base64 per image; ChatGPT (7.3) gets the same cap. Resize only photos that
            // would exceed it. PDFs and Gemini uploads can keep their original bytes.
            const maxInlinePhotoBytes = 7_500_000;
            if ((provider === 'claude' || provider === 'openai') && !this.isPdf(file) && file.type !== 'image/heic' && file.size > maxInlinePhotoBytes) {
                try {
                    const image = await createImageBitmap(file);
                    const canvas = document.createElement('canvas');
                    try {
                        const scale = Math.min(1, 2560 / Math.max(image.width, image.height));
                        canvas.width = Math.max(1, Math.round(image.width * scale));
                        canvas.height = Math.max(1, Math.round(image.height * scale));
                        const ctx = canvas.getContext('2d', { alpha: false });
                        ctx.fillStyle = '#fff';
                        ctx.fillRect(0, 0, canvas.width, canvas.height);
                        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
                        const photo = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92));
                        if (!photo || photo.size > maxInlinePhotoBytes) throw new Error('Image exceeds the provider limit.');
                        file = new File([photo], 'proof.jpg', { type: photo.type });
                    } finally {
                        image.close();
                        canvas.width = canvas.height = 0;
                    }
                } catch {
                    throw new Error('This photo could not be prepared for ' + (provider === 'openai' ? 'ChatGPT' : 'Claude') + '. Try a smaller JPG, PNG or WebP.');
                }
            }
            return (await this.fileToBase64(file)).inline_data;
        },

        async fileToBase64(file) {
            return new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => {
                    const base64Data = reader.result.split(',')[1];
                    let mimeType = file.type || 'image/jpeg';
                    if (file.name.toLowerCase().endsWith('.pdf')) {
                        mimeType = 'application/pdf';
                    }
                    resolve({
                        inline_data: {
                            data: base64Data,
                            mime_type: mimeType
                        }
                    });
                };
                reader.onerror = reject;
                reader.readAsDataURL(file);
            });
        },

        async callGeminiWithParts(modelName, apiKey, partsArray, format='proof', selection=this.selection()) {
            const payload = {
                taskitatorFormat:format,
                contents: [{
                    // Older saved exemplars contain the blob fields directly.
                    // Gemini requires those fields inside an inline_data Part.
                    parts: partsArray.map(part => {
                        if (part && !part.inline_data && !part.inlineData &&
                            typeof part.mime_type === 'string' && typeof part.data === 'string') {
                            return { inline_data: { mime_type: part.mime_type, data: part.data } };
                        }
                        return part;
                    })
                }],
                generationConfig: {
                    temperature: 0.1,
                    responseMimeType: 'application/json'
                }
            };

            return await window.TaskitatorVault.generate(modelName,payload,selection);
        },

        async callGemini(modelName, apiKey, inlineDataPart, promptText) {
            return await this.callGeminiWithParts(modelName, apiKey, [{ text: promptText }, inlineDataPart]);
        },

        async callGeminiTextOnly(modelName, apiKey, promptText) {
            return await this.callGeminiWithParts(modelName, apiKey, [{ text: promptText }]);
        },

        async validateCriteria(criteriaText, taskTitle = '', exemplarFile = null) {
            if (window.TaskitatorOffline?.active) {
                return { success: false, error: 'AI validation needs an internet connection. Reconnect to validate this criteria.' };
            }
            const selection=this.selection();
            const trimmedCriteria = (criteriaText || '').trim();
            const trimmedTitle = (taskTitle || '').trim();

            if (!trimmedCriteria) {
                return {
                    success: false,
                    score: 0,
                    passed: false,
                    critique: 'Proof criteria cannot be empty.',
                    suggested_rewrite: ''
                };
            }

            const fileSignature = exemplarFile ? `${exemplarFile.name}_${exemplarFile.size}` : 'nofile';
            const cacheKey = `${selection.provider}:${selection.keyVersion||''}:::${trimmedTitle}:::${trimmedCriteria}:::${fileSignature}`;
            if (TaskitatorEngine._criteriaValidationCache.has(cacheKey)) {
                return TaskitatorEngine._criteriaValidationCache.get(cacheKey);
            }

            let settings = {};
            try {
                settings = JSON.parse(localStorage.getItem(TaskitatorEngine.STORAGE_KEY_SETTINGS) || '{}');
            } catch (e) {
                settings = {};
            }

            const apiKey = Boolean(window.TaskitatorVault?.available);
            if (!apiKey) {
                return {
                    success: false,
                    error: 'Save a key for the active AI provider in Settings → Account.'
                };
            }

            let inlineExemplarPart = null;
            if (exemplarFile) {
                const check = this.validateFile(exemplarFile, TaskitatorEngine.MAX_FILE_SIZE_MB);
                if (!check.valid) {
                    return { success: false, error: check.error };
                }
                inlineExemplarPart = await this.fileToBase64(exemplarFile);
            }

            let prompt = `You are a forensic proof auditor for a task execution system.
Evaluate whether this task acceptance criterion can be objectively verified using submitted evidence.

TASK TITLE: "${trimmedTitle || 'Untitled Task'}"
PROPOSED CRITERIA: "${trimmedCriteria}"

Evaluation Rules:
1. Objectivity: Does it require a tangible, visual artifact (e.g., handwritten page with date, terminal output diff, completed checklist, cleared workspace)?
2. Disqualify Subjective Action: Strongly penalize unprovable internal states ("read", "understand", "study", "learn", "plan") unless tied to an explicit physical proof artifact.
3. Ambiguity: Reject criteria with vague or non-falsifiable boundaries.
4. Pass Threshold: Score on a strict 1 to 10 scale. A score >= 7 means acceptable for automated AI audit.`;

            if (inlineExemplarPart) {
                prompt += `
5. REFERENCE CROSS-CHECK: An exemplar document/image is attached. Determine whether the criteria explain how it relates to the required proof. If the attachment is not referenced with explanatory context, rate below 7/10.
Distinguish illustrative values in the exemplar from required proof values. A criterion can require the same layout, field, or evidence type while explicitly replacing a sample value with a different value or a placeholder such as {num}. Assess that stated relationship as written; do not require the sample value, title, score, or annotations to match unless the criteria require them. An explicit instruction identifying the corresponding field and stating the required replacement is sufficient context.
Before criticizing an absent or unclear exemplar relationship, check the entire criteria for an explanation of that relationship. Identify a specific omission or contradiction that actually remains. Do not reject a clear replacement merely because the exemplar contains a different example value.`;
            }

            prompt += `

Return strictly valid JSON with this exact schema:
{
  "score": <integer 1 to 10>,
  "passed": <boolean, true if score >= 7, false otherwise>,
  "critique": "<maximum 15 words explaining the flaw or confirming validity>",
  "suggested_rewrite": "<a concrete, artifact-based rewrite if score < 7, else empty string>"
}`;

            const parts = [{ text: prompt }];
            if (inlineExemplarPart) {
                parts.push(inlineExemplarPart);
            }

            try {
                let usedModel = selection.primary;
                let res = await this.callGeminiWithParts(usedModel, apiKey, parts, 'criteria', selection);

                if (selection.fallback && (res.status === 429 || res.status === 503)) {
                    console.warn(`[AuditEngine] Model ${usedModel} hit ${res.status}. Cascading to ${TaskitatorEngine.FALLBACK_MODEL}...`);
                    usedModel = selection.fallback;
                    res = await this.callGeminiWithParts(usedModel, apiKey, parts, 'criteria', selection);
                }

                if (!res.ok) {
                    const errJson = await res.json().catch(() => ({}));
                    return {
                        success: false,
                        status: res.status,
                        code: res.status,
                        error: errJson.error?.message || `Gemini API HTTP ${res.status}`
                    };
                }

                const data = await res.json();
                let rawText = data.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
                rawText = rawText.replace(/```json/gi, '').replace(/```/g, '').trim();

                const parsed = JSON.parse(rawText);
                const score = typeof parsed.score === 'number' ? Math.max(1, Math.min(10, parsed.score)) : 5;
                const passed = parsed.passed !== undefined ? Boolean(parsed.passed) : score >= 7;

                const result = {
                    success: true,
                    score,
                    passed,
                    critique: String(parsed.critique || '').slice(0, 120),
                    suggested_rewrite: String(parsed.suggested_rewrite || '').slice(0, 300),
                    model_used: usedModel
                };

                TaskitatorEngine._criteriaValidationCache.set(cacheKey, result);
                return result;
            } catch (err) {
                return {
                    success: false,
                    status: 0,
                    error: `Validation parsing error: ${err.message}`
                };
            }
        },

        // test: criteria test (dry run). Same prompt and billing; the server never attests, so nothing completes or locks.
        // The criteria is binding; the submitter note is context only. Both are escaped so neither can close or open a tag.
        wrapCriteria(criteria, note) {
            const esc = t => String(t || '').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            const words = String(note || '').trim().split(/\s+/).filter(Boolean).slice(0, 250).join(' ');
            return '<criteria>' + esc(criteria) + '</criteria>' + (words ? '\n<submitter_note>' + esc(words) + '</submitter_note>' : '');
        },
        async verifyProof({ taskId, file, files, taskTitle, criteria, userContext, exemplarPart = null, test = false }) {
            const fileList = Array.isArray(files) && files.length ? files : (file ? [file] : []);
            // Taskitator Pro Hosted Claude Haiku 5.5 Hook (when active Pro & not in BYOK mode)
            if (window.TaskitatorPro) {
                try {
                    const proStatus = await window.TaskitatorPro.getStatus();
                    if (proStatus && proStatus.isPro && !proStatus.use_byok) {
                        const check = this.validateProofFiles(fileList);
                        if (!check.valid) return { success: false, status: 400, error: check.error };
                        const encodedFiles = [];
                        for (const f of fileList) encodedFiles.push(await this.encodeProofFile(f, 'claude'));
                        const proRes = await window.TaskitatorPro.reviewProof({
                            taskId: taskId || ('task_' + Date.now()),
                            title: taskTitle,
                            criteria,
                            submitterNote: userContext,
                            files: encodedFiles,
                            exemplar: test && exemplarPart ? {mime_type:(exemplarPart.inline_data || exemplarPart).mime_type, data:(exemplarPart.inline_data || exemplarPart).data} : null,
                            test
                        });
                        return {
                            success: true,
                            approved: proRes.verdict === 'approved',
                            verdict: proRes.verdict,
                            confidence: proRes.confidence,
                            critique: proRes.critique,
                            job_id:proRes.job_id,
                            test:Boolean(proRes.test),
                            is_pro:proRes.is_pro, discount_applied:proRes.discount_applied, credits_charged:proRes.credits_charged,
                            model_used: proRes.model_used || 'claude-haiku-5-5'
                        };
                    }
                } catch (proErr) {
                    return {success:false,status:proErr.status||503,error:proErr.message};
                }
            }
            try {
                const check = this.validateProofFiles(fileList);
                if (!check.valid) return { success: false, status: 400, error: check.error };
                const encoded = [];
                const provider = this.selection().provider;
                for (const f of fileList) encoded.push(await this.encodeProofFile(f, provider));
                const exemplar=exemplarPart?{mime_type:(exemplarPart.inline_data||exemplarPart).mime_type,data:(exemplarPart.inline_data||exemplarPart).data}:null;
                const result=await window.TaskitatorPro.personalReview(test?{task_id:taskId,task_title:taskTitle,criteria,exemplar,files:encoded,test:true,submitter_note:userContext}:{task_id:taskId,files:encoded,submitter_note:userContext});
                return {success:true,approved:result.verdict==='approved',...result};
            } catch(error){return {success:false,status:error.status||0,error:error.message};}

        }
    }
};

window.TaskitatorEngine = TaskitatorEngine;

// <<< MODULE_END: audit-engine.js >>>
// <<< MODULE_START: strict-breaks-ui.js >>>
// File: strict-breaks-ui.js
// Settings → Day & week: daily break maximum plus Flexible and Scheduled Strict Modes.
// The Worker validates and enforces everything; this card only edits a draft and shows
// the server's answer.
(function () {
    'use strict';
    const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const esc = v => String(v ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
    const clone = v => JSON.parse(JSON.stringify(v));
    const hm = m => { const local = window.TaskitatorI18n?.duration?.(m); if (local) return local; const h = Math.floor(m / 60), r = m % 60; return r ? `${h}h ${r}m` : `${h} hour${h === 1 ? '' : 's'}`; };
    // A strict minimum this close to the daily maximum leaves room for very few breaks.
    const tight = d => d.flexible.enabled && d.flexible.minimum >= 0.75 * d.allowance;
    const tightText = d => { const n = Math.floor(d.allowance / d.flexible.minimum);
        return `With a ${d.flexible.minimum}-minute minimum and a ${hm(d.allowance)} daily maximum, you get at most ${n} Flexible break${n === 1 ? '' : 's'} a day.`; };
    const ui = {
        card: null, draft: null, revision: 0, dirty: false, busy: false, view: null, message: '', tone: '',
        engine() { return window.TaskitatorEngine?.BreakEngine; },
        init() {
            this.card = document.getElementById('strictBreaksCard');
            if (!this.card) return;
            this.card.addEventListener('change', e => this.onInput(e));
            this.card.addEventListener('input', e => { if (e.target.matches('input[type="time"]')) this.onInput(e); });
            this.card.addEventListener('click', e => this.onClick(e));
            window.addEventListener('taskitator-breaks-changed', () => this.load());
            this.render();
            const tryLoad = (n = 0) => { if (window.TaskitatorAuth?.signedIn) this.engine()?.refresh().catch(() => {}); else if (n < 20) setTimeout(() => tryLoad(n + 1), 500); };
            tryLoad();
        },
        load() {
            const view = this.engine()?.current?.();
            if (!view?.strict) return;
            this.view = view;
            if (!this.dirty) { this.draft = clone(view.strict.config); this.revision = view.strict.revision; }
            if (!Number.isInteger(this.draft.allowance)) this.draft.allowance = view.strict.limits?.allowanceMax || 180;
            this.render();
        },
        deadlineLabel(minutes) {
            const start = this.view ? new Date(this.view.cycle_start) : null, h = Math.floor(minutes / 60), m = minutes % 60;
            let clock = '';
            if (start) try { clock = window.TaskitatorI18n?.time(start.getTime() + minutes * 60000, { timeZone: this.view.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, 'en-GB') || new Intl.DateTimeFormat('en-GB', { timeZone: this.view.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(start.getTime() + minutes * 60000); } catch {}
            return `${h}h${m ? ' ' + m + 'm' : ''} after day start${clock ? ` (${clock})` : ''}`;
        },
        plan(list, path, disabled) {
            const rows = list.map((b, i) => `<div class="break-row-item strict-plan-row">
                <input type="time" class="break-time-input" aria-label="Break start" data-path="${path}" data-index="${i}" data-field="start" value="${esc(b.start)}" ${disabled ? 'disabled' : ''}>
                <span class="break-row-sep">to</span>
                <input type="time" class="break-time-input" aria-label="Break end" data-path="${path}" data-index="${i}" data-field="end" value="${esc(b.end)}" ${disabled ? 'disabled' : ''}>
                ${disabled ? '' : `<button type="button" class="del-break-row-btn" aria-label="Remove break" data-remove="${path}" data-index="${i}">&times;</button>`}</div>`).join('');
            return `<div class="strict-plan">${rows || '<p class="setting-hint strict-empty">No breaks — this day gets zero breaks.</p>'}
                ${disabled || list.length >= 3 ? '' : `<button type="button" class="icon-btn btn-sm" data-add="${path}">+ Add break</button>`}</div>`;
        },
        // Phase 7.16: Blocked periods. Rows of weekdays, each with its own clock blocks. A weekday belongs to one row only.
        blockedHtml(d, locked) {
            const rows = d.blocked?.rows || [], used = new Set(rows.flatMap(r => r.days));
            const html = rows.map((row, ri) => {
                const chips = DAYS.map((name, i) => {
                    const mine = row.days.includes(i), taken = !mine && used.has(i);
                    return `<label class="blocked-day ${taken ? 'is-taken' : ''}" title="${taken ? esc(name) + ' is in another row' : esc(name)}"><input type="checkbox" data-bday="${ri}" data-bd="${i}" ${mine ? 'checked' : ''} ${locked || taken ? 'disabled' : ''}><span>${esc(name.slice(0, 3))}</span></label>`;
                }).join('');
                const blocks = row.blocks.map((b, bi) => `<div class="strict-break-row blocked-time">
                    <input type="time" aria-label="Blocked from" data-bpath="${ri}" data-bindex="${bi}" data-bfield="start" value="${esc(b.start)}" ${locked ? 'disabled' : ''}>
                    <span>to</span>
                    <input type="time" aria-label="Blocked until" data-bpath="${ri}" data-bindex="${bi}" data-bfield="end" value="${esc(b.end)}" ${locked ? 'disabled' : ''}>
                    ${locked ? '' : `<button type="button" class="del-break-row-btn" aria-label="Remove blocked period" data-bremove-block="${ri}" data-bindex="${bi}">&times;</button>`}</div>`).join('');
                return `<div class="blocked-row"><div class="blocked-days" role="group" aria-label="Weekdays for this row">${chips}</div>${blocks}
                    <div class="blocked-row-actions">${locked || row.blocks.length >= 8 ? '' : `<button type="button" class="icon-btn btn-sm" data-badd-block="${ri}">+ Add period</button>`}
                    ${locked ? '' : `<button type="button" class="icon-btn btn-sm" data-bremove-row="${ri}">Remove row</button>`}</div></div>`;
            }).join('');
            return `<div class="form-group strict-blocked"><span class="setting-label">Blocked periods</span>
                <p class="setting-hint">A Flexible break can’t start inside a blocked period, and one that would run into it is shortened to end when it begins. Scheduled and reserved breaks and emergency bypass are not affected. Each period is up to 3 hours, with 30 minutes between periods and 12 hours a day at most. Days without a row have no blocked period.</p>
                ${html || '<p class="setting-hint strict-empty">No blocked periods.</p>'}
                ${locked || used.size >= 7 ? '' : '<button type="button" class="icon-btn btn-sm" data-badd-row="1">+ Add row</button>'}</div>`;
        },
        render() {
            if (!this.card) return;
            const s = this.view?.strict;
            if (!s || !this.draft) {
                this.card.innerHTML = `<h4 class="card-title">Break limits & strict modes</h4><p class="card-desc">Sign in and connect your account to manage your break limits.</p>`;
                return;
            }
            const d = this.draft, locked = s.locked;
            // One lock for the whole card: today's required tasks left and no emergency bypass.
            const flexLocked = locked, schedLocked = locked;
            const minOptions = []; for (let m = s.limits.flexMin; m <= Math.min(s.limits.flexMax, d.allowance); m += 5) minOptions.push(m);
            const allowances = []; for (let m = s.limits.allowanceMin; m <= s.limits.allowanceMax; m += s.limits.allowanceStep) allowances.push(m);
            const deadlines = []; for (let m = s.limits.deadlineMin; m <= s.limits.deadlineMax; m += s.limits.deadlineStep) deadlines.push(m);
            const status = locked
                ? `<span class="status-chip is-locked"><svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-lock"></use></svg> ${s.required_tasks} required task${s.required_tasks === 1 ? '' : 's'} left today. These settings can’t be changed until ${s.required_tasks === 1 ? 'it is' : 'they are'} done, or during an emergency bypass.</span>`
                : s.bypass && s.required_tasks ? `<span class="status-chip is-warn"><svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-siren"></use></svg> Emergency bypass is on, so you can change these settings now.</span>`
                : s.pending_from ? `<span class="status-chip is-warn">Your latest changes apply from ${esc(s.pending_from)}. Today keeps its current rules.</span>` : '';
            const days = DAYS.map((name, i) => {
                const day = d.scheduled.days[i];
                return `<div class="strict-day ${day.mode === 'off' ? 'is-off' : ''}">
                    <div class="strict-day-head"><label for="strictDay${i}">${name}</label>
                    <select id="strictDay${i}" data-day="${i}" ${schedLocked ? 'disabled' : ''}>
                        <option value="default" ${day.mode === 'default' ? 'selected' : ''}>Default plan${d.scheduled.default.length ? '' : ' (no breaks)'}</option>
                        <option value="custom" ${day.mode === 'custom' ? 'selected' : ''}>Its own plan</option>
                        <option value="off" ${day.mode === 'off' ? 'selected' : ''}>Not covered (normal rules)</option>
                    </select></div>
                    ${day.mode === 'custom' ? this.plan(day.breaks, 'day' + i, schedLocked) : ''}
                    ${day.mode === 'off' ? '<p class="setting-hint">Strict mode is off this day. Nothing is locked automatically.</p>' : ''}
                </div>`;
            }).join('');
            this.card.innerHTML = `
                <h4 class="card-title">Break limits & strict modes</h4>
                <p class="card-desc">Your daily break maximum and optional rules that make breaks harder to bend. Changes need today’s required (non-bonus) tasks to be done, or an emergency bypass. If today’s break system is already chosen, they apply from tomorrow.</p>
                <div class="status-slot" aria-live="polite">${status}</div>
                <div class="form-group strict-options strict-allowance"><label for="strictAllowance" class="setting-label">Daily break maximum</label>
                    <p class="setting-hint" id="strictAllowanceHint">Shared by Scheduled and Flexible Breaks. 3 hours is the most you can choose.</p>
                    <select id="strictAllowance" aria-describedby="strictAllowanceHint" ${locked ? 'disabled' : ''}>${allowances.map(m => `<option value="${m}" ${m === d.allowance ? 'selected' : ''}>${hm(m)}${m === s.limits.allowanceMax ? ' (default)' : ''}</option>`).join('')}</select></div>
                <div class="setting-row">
                    <div class="setting-text"><label for="strictFlexToggle" class="setting-label">Flexible Strict Mode</label>
                    <p class="setting-hint" id="strictFlexHint">Flexible breaks can’t be ended before your minimum, shorter presets are unavailable, and the same amount of time must pass before your next break.</p></div>
                    <input type="checkbox" id="strictFlexToggle" class="switch" role="switch" aria-describedby="strictFlexHint" ${d.flexible.enabled ? 'checked' : ''} ${flexLocked ? 'disabled' : ''}>
                </div>
                ${d.flexible.enabled ? `<div class="form-group strict-options"><label for="strictFlexMinimum">Minimum break</label>
                    <select id="strictFlexMinimum" ${flexLocked ? 'disabled' : ''}>${minOptions.map(m => `<option value="${m}" ${m === d.flexible.minimum ? 'selected' : ''}>${m} minutes</option>`).join('')}</select></div>` : ''}
                ${tight(d) ? `<p class="setting-hint strict-warning" role="note"><svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-warning"></use></svg> ${esc(tightText(d))}</p>` : ''}
                <div class="setting-row">
                    <div class="setting-text"><label for="strictSchedToggle" class="setting-label">Scheduled Strict Mode</label>
                    <p class="setting-hint" id="strictSchedHint">If you haven’t chosen a break system by the deadline, Scheduled locks for the day with that weekday’s plan. On a covered day without a plan, that means <strong>zero breaks</strong>.</p></div>
                    <input type="checkbox" id="strictSchedToggle" class="switch" role="switch" aria-describedby="strictSchedHint" ${d.scheduled.enabled ? 'checked' : ''} ${schedLocked ? 'disabled' : ''}>
                </div>
                ${d.scheduled.enabled ? `<div class="strict-options">
                    <div class="form-group"><label for="strictDeadline">Deadline</label>
                    <select id="strictDeadline" ${schedLocked ? 'disabled' : ''}>${deadlines.map(m => `<option value="${m}" ${m === d.scheduled.deadline_minutes ? 'selected' : ''}>${esc(this.deadlineLabel(m))}</option>`).join('')}</select></div>
                    <div class="form-group"><span class="setting-label">Default plan</span>${this.plan(d.scheduled.default, 'default', schedLocked)}</div>
                    <div class="form-group"><span class="setting-label">Weekdays</span><div class="strict-days">${days}</div></div>
                </div>` : ''}
                ${this.blockedHtml(d, locked)}
                <div class="strict-actions"><button type="button" class="icon-btn btn-md btn-solid-primary btn-primary" id="strictSaveBtn" ${this.busy || !this.dirty || locked ? 'disabled' : ''}>Save break settings</button>
                ${this.dirty ? '<button type="button" class="icon-btn btn-md" id="strictResetBtn">Discard changes</button>' : ''}</div>
                <p class="setting-hint strict-feedback ${this.tone}" role="status">${esc(this.message)}</p>`;
        },
        list(path) { return path === 'default' ? this.draft.scheduled.default : this.draft.scheduled.days[+path.slice(3)].breaks; },
        change(fn) { fn(); this.dirty = true; this.message = ''; this.render(); },
        onInput(e) {
            const t = e.target, d = this.draft;
            if (!d) return;
            if (t.id === 'strictFlexToggle') return this.change(() => { d.flexible.enabled = t.checked; });
            if (t.id === 'strictSchedToggle') return this.change(() => { d.scheduled.enabled = t.checked; });
            if (t.id === 'strictFlexMinimum') return this.change(() => { d.flexible.minimum = Number(t.value); });
            // The minimum can never be longer than the maximum; it caps at the maximum.
            if (t.id === 'strictAllowance') return this.change(() => { d.allowance = Number(t.value); d.flexible.minimum = Math.min(d.flexible.minimum, d.allowance); });
            if (t.id === 'strictDeadline') return this.change(() => { d.scheduled.deadline_minutes = Number(t.value); });
            if (t.dataset.bday !== undefined) return this.change(() => { const row = (d.blocked.rows)[+t.dataset.bday], i = +t.dataset.bd; row.days = t.checked ? [...row.days, i].sort((a, b) => a - b) : row.days.filter(x => x !== i); });
            if (t.dataset.bpath !== undefined) { d.blocked.rows[+t.dataset.bpath].blocks[+t.dataset.bindex][t.dataset.bfield] = t.value; this.dirty = true; const b = document.getElementById('strictSaveBtn'); if (b) b.disabled = this.busy; return; }
            if (t.dataset.day) return this.change(() => { const day = d.scheduled.days[t.dataset.day]; day.mode = t.value; if (t.value !== 'custom') day.breaks = []; });
            if (t.dataset.path) { this.list(t.dataset.path)[+t.dataset.index][t.dataset.field] = t.value; this.dirty = true; const b = document.getElementById('strictSaveBtn'); if (b) b.disabled = this.busy; }
        },
        async onClick(e) {
            const t = e.target.closest('button');
            if (!t) return;
            if (t.dataset.baddRow) return this.change(() => { (this.draft.blocked ||= { rows: [] }).rows.push({ days: [], blocks: [{ start: '', end: '' }] }); });
            if (t.dataset.baddBlock !== undefined) return this.change(() => this.draft.blocked.rows[+t.dataset.baddBlock].blocks.push({ start: '', end: '' }));
            if (t.dataset.bremoveBlock !== undefined) return this.change(() => { const row = this.draft.blocked.rows[+t.dataset.bremoveBlock]; row.blocks.splice(+t.dataset.bindex, 1); if (!row.blocks.length) this.draft.blocked.rows.splice(+t.dataset.bremoveBlock, 1); });
            if (t.dataset.bremoveRow !== undefined) return this.change(() => this.draft.blocked.rows.splice(+t.dataset.bremoveRow, 1));
            if (t.dataset.add) return this.change(() => this.list(t.dataset.add).push({ start: '', end: '' }));
            if (t.dataset.remove) return this.change(() => this.list(t.dataset.remove).splice(+t.dataset.index, 1));
            if (t.id === 'strictResetBtn') { this.dirty = false; this.message = ''; return this.load(); }
            if (t.id === 'strictSaveBtn') return this.save();
        },
        async save() {
            const engine = this.engine();
            if (!engine?.saveStrict || this.busy) return;
            const clean = clone(this.draft), strip = list => list.filter(b => b.start || b.end);
            clean.scheduled.default = strip(clean.scheduled.default);
            for (const day of Object.values(clean.scheduled.days)) day.breaks = strip(day.breaks);
            // Phase 7.16: drop empty blocked periods and rows left with none.
            clean.blocked = { rows: (clean.blocked?.rows || []).map(r => ({ days: r.days, blocks: strip(r.blocks) })).filter(r => r.blocks.length) };
            if (tight(clean) && window.TaskitatorConfirm) {
                const ok = await window.TaskitatorConfirm({ title: 'Very few Flexible breaks', confirmLabel: 'Save anyway',
                    message: `${tightText(clean)} Flexible Strict Mode also needs ${clean.flexible.minimum} minutes between breaks.` });
                if (!ok) return;
            }
            this.busy = true; this.render();
            try {
                const view = await engine.saveStrict(clean, this.revision);
                this.dirty = false; this.view = view; this.draft = clone(view.strict.config); this.revision = view.strict.revision;
                this.tone = 'is-ok';
                this.message = view.strict.pending_from ? `Saved. Today keeps its current rules; these apply from ${view.strict.pending_from}.` : 'Saved. These rules apply today.';
            } catch (error) { this.tone = 'is-error'; this.message = error.message || 'Strict settings were not saved.'; }
            finally { this.busy = false; this.render(); }
        }
    };
    window.TaskitatorStrictBreaksUI = ui;
    if (typeof document !== 'undefined' && document.getElementById) {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => ui.init()); else ui.init();
    }
})();
// <<< MODULE_END: strict-breaks-ui.js >>>
// <<< MODULE_START: pro/pro-client.js >>>
// File: pro/pro-client.js
// Taskitator Pro Phase 2: Client library for Keyo activation, status, Claude Haiku 5.5 review,
// multi-file proof review, batch proof review, and BYOK mode toggle.

(function(global) {
    class ProClient {
        constructor(options = {}) {
            this.baseUrl = options.baseUrl || null;
            this.getToken = options.getToken || this.defaultTokenProvider;
            this.pendingAudits = new Map();
            this.pendingConfirmations = new Map();
        }

        async defaultTokenProvider() {
            if (global.TaskitatorAuth?.token) {
                return await global.TaskitatorAuth.token();
            }
            if (global.Clerk?.session) {
                try {
                    return await global.Clerk.session.getToken();
                } catch (e) {
                    console.warn('[ProClient] Failed to retrieve token from Clerk session:', e);
                }
            }
            if (global.TaskitatorAuth?.getToken) {
                try {
                    return await global.TaskitatorAuth.getToken();
                } catch (e) {
                    console.warn('[ProClient] Failed to retrieve token from TaskitatorAuth:', e);
                }
            }
            return localStorage.getItem('taskitator_session_token') || null;
        }

        async request(path, options = {}) {
            // Resolve at request time: auth-config may load after this client.
            const baseUrl = (this.baseUrl || global.TASKITATOR_AUTH_CONFIG?.workerUrl || '').trim().replace(/\/+$/, '');
            if (!baseUrl) {
                throw new Error('Taskitator Worker URL is missing. Reload the app and check auth-config.js.');
            }
            // Offline, every Pro request (AI reviews, credits, activation) is refused here.
            global.TaskitatorOffline?.assertOnline();
            const token = await this.getToken();
            if (!token) {
                throw new Error('Sign in to continue.');
            }

            const headers = {
                'Authorization': `Bearer ${token}`,
                'Content-Type': 'application/json',
                ...(options.headers || {})
            };

            let res;
            try {
                const call = fetch(`${baseUrl}${path}`, {
                    ...options,
                    headers,
                    cache: 'no-store'
                });
                // Phase 6.8: audits and reviews show "taking longer than usual" after 10 s.
                res = await (global.TaskitatorSlow?.isAiPath(path) ? global.TaskitatorSlow.track(call) : call);
            } catch (error) { throw (await global.TaskitatorOffline?.translate(error)) ?? error; }

            const data = await res.json().catch(() => ({}));
            if (res.ok) global.TaskitatorOffline?.noteConfirmed();

            if (!res.ok) {
                const err = new Error(data.error || `Pro API request failed with status ${res.status}`);
                err.status = res.status;
                err.code = data.code;
                err.details = data;
                throw err;
            }

            return data;
        }

        /**
         * Get Pro tier status and remaining daily/monthly credit balances.
         */
        async getStatus() {
            const offline=global.TaskitatorOffline;
            if(offline?.active){
                // Verified locally from the Worker-signed entitlement; fails closed (free) otherwise.
                const local=await offline.proStatus();
                if(typeof global.CustomEvent==='function')global.dispatchEvent(new global.CustomEvent('taskitator-pro-status',{detail:local}));
                return local;
            }
            const owner=global.Clerk?.session?.id;
            const data=await this.request('/pro/status', { method: 'GET' });
            if(owner!==global.Clerk?.session?.id)throw new Error('Your session changed. Retry the status check.');
            offline?.saveProToken(data?.isPro===true?data.offline_token:null,Number(data?.server_now));
            if(typeof global.CustomEvent==='function')global.dispatchEvent(new global.CustomEvent('taskitator-pro-status',{detail:data}));
            return data;
        }

        /**
         * Check active Pro entitlement for consecutive subtask creation.
         * Returns { allowed: boolean, status: string, message: string }
         */
        async checkConsecutiveEntitlement() {
            try {
                const owner = global.Clerk?.session?.id;
                const status = await this.getStatus();
                if (global.Clerk?.session?.id !== owner) throw new Error('Your session changed. Retry the Pro option.');
                if (status?.isPro === true && status.status === 'active' && (status.expires_at === null || (Number.isFinite(status.expires_at) && status.expires_at > Date.now()))) {
                    return { allowed: true, status: 'active', message: '', expires_at: status.expires_at ?? null };
                }
                const st = status?.status || 'free';
                if (st === 'expired' || st === 'revoked' || st === 'invalid') {
                    return {
                        allowed: false,
                        status: st,
                        message: 'Your Taskitator Pro license has expired or is inactive. Consecutive {num==X} auto-increment is a Pro convenience feature — your existing subtasks and numbering are preserved, and you can still add manual subtasks.'
                    };
                }
                return {
                    allowed: false,
                    status: 'free',
                    message: 'Consecutive {num==X} auto-increment is a Taskitator Pro feature. Ordinary manual subtask creation remains available.'
                };
            } catch (err) {
                return {
                    allowed: false,
                    status: 'error',
                    message: 'Could not verify Taskitator Pro status right now. Ordinary manual subtask creation remains available — please retry the Pro consecutive option in a moment.'
                };
            }
        }

        /**
         * Activate Pro using a Keyo license key.
         * @param {string} key - The Keyo license key
         */
        async activate(key) {
            if (!key || typeof key !== 'string') {
                throw new Error('Please enter a valid license key.');
            }
            return await this.request('/pro/activate', {
                method: 'POST',
                body: JSON.stringify({ key: key.trim() })
            });
        }

        /**
         * Toggle BYOK mode for Pro users (hosted limits do not reset).
         */
        async setUseByok(useByok) {
            return await this.request('/pro/byok', {
                method: 'POST',
                body: JSON.stringify({ use_byok: Boolean(useByok) })
            });
        }

        /**
         * Submit single or multi-file proof review to hosted Claude Haiku 5.5 gateway.
         */
        async reviewProof({ taskId, title, criteria, file, files, operationId, exemplar, submitterNote, test = false }) {
            if (!taskId) throw new Error('taskId is required for proof review.');
            if (!criteria) throw new Error('Criteria must be defined for AI-audited review.');

            const opId = operationId || ('op_'+Date.now().toString(36)+'_'+crypto.randomUUID().replaceAll('-',''));

            const payload = {
                task_id: taskId,
                task_title: title || 'Task',
                criteria,
                submitter_note: submitterNote || '',
                operation_id: opId,
                exemplar: exemplar || null
            };
            if (test) payload.test = true;

            if (Array.isArray(files) && files.length) {
                payload.files = files.map(f => ({
                    mime_type: f.mimeType || f.mime_type,
                    data: f.data || f.base64
                }));
            } else if (file) {
                payload.file = {
                    mime_type: file.mimeType || file.mime_type,
                    data: file.data || file.base64
                };
            }

            return await this.quotedReview(payload,false);
        }

        /**
         * Phase 2: Batch Proof Review across multiple selected tasks.
         * @param {Array<{id: string, title: string, criteria: string}>} tasks
         * @param {Array<{mimeType: string, data: string}>} files
         */
        async batchReview({ tasks, files, operationId }) {
            if (!Array.isArray(tasks) || !tasks.length) throw new Error('Please select at least one task for batch review.');
            if (!Array.isArray(files) || !files.length) throw new Error('Please attach at least one proof file for batch review.');

            const opId = operationId || ('op_'+Date.now().toString(36)+'_'+crypto.randomUUID().replaceAll('-',''));

            const status=await this.getStatus();
            if(!status.isPro||status.status!=='active')throw new Error('Batch Review is a Pro feature. You can still review tasks individually.');
            const batchPayload={
                tasks:tasks.map(t => ({id:t.id,title:t.title,criteria:t.criteria || t.resolved_criteria || '',exemplar:t.exemplar || null})),
                files:files.map(f => ({mime_type:f.mimeType || f.mime_type,data:f.data || f.base64})),
                operation_id:opId
            };
            return status.use_byok?this.personalReview({...batchPayload,batch:true}):this.quotedReview(batchPayload,true);
        }

        async prepareAudit() {
            const sync=global.SyncEngine;
            if(!sync?.isConfigured?.())throw new Error('Sign in and sync your Taskitator tasks before submitting proof.');
            if(sync.needsInitialPull())throw new Error('Sync this device once before submitting proof.');
            const revision=localStorage.getItem(sync.STORAGE_KEY_REVISION);
            const tasks=JSON.parse(localStorage.getItem('taskitator_tasks')||'[]');let changed=false;
            for(const task of tasks)if(task.status==='active'&&(task.ai_locked||task.require_ai_proof)&&!task.reference_id&&!task.reference_inline_data){
                const old=await global.ExemplarStore?.getExemplar(task.id);
                if(old?.inline_data){task.reference_inline_data=old.inline_data;changed=true;}
            }
            if(revision!==localStorage.getItem(sync.STORAGE_KEY_REVISION))throw new Error('Your tasks changed while preparing proof. Retry.');
            if(changed){localStorage.setItem('taskitator_tasks',JSON.stringify(tasks));sync.markLocalModified();}
            if(sync.isDirty()){
                const result=await sync.push();
                if(!result?.success || result.pending || sync.isDirty())throw new Error(result?.error||'Finish syncing your task changes before submitting proof.');
            }
        }
        async personalReview(payload) {
            await this.prepareAudit();
            const owner=global.Clerk?.session?.id;
            const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify({owner,payload,mode:'personal'})));
            const fingerprint='personal:'+Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
            const operation_id=this.pendingAudits.get(fingerprint)||('op_'+Date.now().toString(36)+'_'+crypto.randomUUID().replaceAll('-',''));
            this.pendingAudits.set(fingerprint,operation_id);
            try{
                const result=await this.request('/pro/ai/personal-review',{method:'POST',body:JSON.stringify({...payload,operation_id})});
                if(global.Clerk?.session?.id!==owner)throw new Error('Your session changed. Start a new review.');
                this.pendingAudits.delete(fingerprint);return result;
            }catch(error){if(error.status&&error.code!=='AUDIT_PENDING')this.pendingAudits.delete(fingerprint);throw error;}
        }
        async emergencyRequest(options) {
            const owner = global.Clerk?.session?.id;
            try {
                const state = await this.request('/emergency', options);
                if (global.Clerk?.session?.id !== owner) throw new Error('Your session changed. Reopen Emergency Bypass.');
                localStorage.setItem('taskitator_emergency_state', JSON.stringify(state));
                if (typeof global.CustomEvent === 'function') global.dispatchEvent(new global.CustomEvent('taskitator-emergency-updated'));
                return state;
            } catch (error) {
                if (error.status === 404) error.message = 'Emergency Bypass is unavailable on the server. Update the Taskitator Worker and try again.';
                throw error;
            }
        }
        async emergencyStatus() {
            // Read-only offline: show the last server answer. Activating a bypass needs the Worker.
            const offline=global.TaskitatorOffline;
            if(offline?.active){
                let cached=null;try{cached=JSON.parse(localStorage.getItem('taskitator_emergency_state')||'null');}catch{}
                if(cached)return cached;
                throw new offline.OfflineError('Emergency Bypass details load when you are back online.');
            }
            return this.emergencyRequest({method:'GET'});
        }
        async activateBypass() {
            return this.emergencyRequest({method:'POST',body:'{}'});
        }


        async quotedReview(payload,batch) {
            await this.prepareAudit();
            const owner = global.Clerk?.session?.id;
            const {operation_id:ignored,...input} = payload;
            const hashed = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify({owner,input,batch})));
            const fingerprint = Array.from(new Uint8Array(hashed),b=>b.toString(16).padStart(2,'0')).join('');
            payload = {...payload,operation_id:this.pendingAudits.get(fingerprint) || payload.operation_id};
            this.pendingAudits.set(fingerprint,payload.operation_id);
            try {
                const quote = await this.request('/pro/ai/quote', {method:'POST',body:JSON.stringify({...payload,batch})});
                if (global.Clerk?.session?.id !== owner) throw new Error('Your session changed. Start a new audit.');
                if (quote.completed) { this.pendingAudits.delete(fingerprint); return quote.result; }
                if (!Number.isFinite(quote.maximum_credits) || quote.maximum_credits <= 0 || !quote.quote_id)
                    throw new Error('Could not obtain a valid audit price. No paid audit was started.');
                const tasks = batch ? payload.tasks : [{id:payload.task_id,title:payload.task_title}];
                const names = new Map(tasks.map((task,index) => {
                    const title = typeof task.title === 'string' ? task.title.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,120) : '';
                    return [task.id,title || (batch ? `Task ${index+1}` : 'Task')];
                }));
                // Main figures are charged amounts (whole half-credit steps from the server).
                // Details show real, unrounded usage to four decimal places.
                const round1 = value => Number(Number(value || 0).toFixed(1)).toFixed(1);
                const round4 = value => Number(Number(value || 0).toFixed(4)).toFixed(4);
                const credits = value => Number(Number(value || 0).toFixed(4)).toString();
                const taskItems = quote.tasks.map((task,index) => ({
                    taskId: task.task_id,
                    title: names.get(task.task_id) || (batch ? `Task ${index+1}` : 'Task'),
                    credits: Number(task.credits || 0),
                    creditsFormatted: round4(task.credits),
                    creditsShort: credits(task.credits),
                    exemplar: Boolean(task.exemplar)
                }));
                let approved = false;
                if (typeof global.ProUI?.confirmReviewQuote === 'function') {
                    approved = await global.ProUI.confirmReviewQuote({
                        estimatedCredits: quote.estimated_credits,
                        maximumCredits: quote.maximum_credits,
                        estimatedDisplay: round1(quote.estimated_credits),
                        maximumDisplay: round1(quote.maximum_credits),
                        estimatedExact: round4(quote.estimated_credits_exact ?? quote.estimated_credits),
                        maximumExact: round4(quote.maximum_credits_exact ?? quote.maximum_credits),
                        tasks: taskItems
                    });
                }
                if (approved !== true) throw Object.assign(new Error('Audit cancelled. No paid review was started.'),{code:'AUDIT_CANCELLED'});
                if (global.Clerk?.session?.id !== owner) throw new Error('Your session changed. Start a new audit.');
                const result = await this.request(batch ? '/pro/ai/batch-review' : '/pro/ai/review',{
                    method:'POST',body:JSON.stringify({...payload,quote_id:quote.quote_id})});
                this.pendingAudits.delete(fingerprint); return result;
            } catch (error) {
                // A lost browser response may already have been billed. Keep that operation for the next retry.
                if ((error.status && error.code !== 'AUDIT_PENDING') || error.code === 'AUDIT_CANCELLED') this.pendingAudits.delete(fingerprint);
                throw error;
            }
        }

        /**
         * Phase 2: Confirm eligible batch completions with server attestation.
         */
        async batchConfirm({ jobId, taskIds, operationId, batch=true }) {
            await this.prepareAudit();
            if(!jobId || !Array.isArray(taskIds)||!taskIds.length)throw new Error('A review approval and selected tasks are required.');
            const sync=global.SyncEngine,revision=localStorage.getItem(sync.STORAGE_KEY_REVISION),owner=global.Clerk?.session?.id;
            const key=jobId+':'+[...taskIds].sort().join(',');
            const opId=operationId || this.pendingConfirmations.get(key) || ('confirm_'+crypto.randomUUID());
            this.pendingConfirmations.set(key,opId);
            const result=await this.request('/pro/ai/batch-confirm',{method:'POST',body:JSON.stringify({job_id:jobId,task_ids:taskIds,operation_id:opId,batch})});
            if(global.Clerk?.session?.id!==owner)throw new Error('Your session changed. Reopen your task list.');
            // Download the authoritative completion; concurrent drafts are preserved by the revision check.
            const downloaded=await sync.pull(null,{discardLocal:true,expectedRevision:revision});
            if(!downloaded?.success)throw new Error(downloaded?.error||'Completion was saved on the server. Sync to view it; keep any new local edits.');
            for(const id of result.confirmed_task_ids||[])await global.ExemplarStore?.deleteExemplar(id);
            return result;
        }

        /**
         * Phase 2.5: Check if a unique username is available.
         */
        async checkUsername(username) {
            if (!username) throw new Error('Username is required.');
            return await this.request(`/pro/username/check?username=${encodeURIComponent(username.trim())}`, {
                method: 'GET'
            });
        }

        /**
         * Phase 2.5: Set or update the account's unique username.
         */
        async setUsername(username) {
            if (!username) throw new Error('Username is required.');
            return await this.request('/pro/username', {
                method: 'POST',
                body: JSON.stringify({ username: username.trim() })
            });
        }

        /**
         * Phase 2.5: Get the account username profile.
         */
        async getUsernameProfile() {
            return await this.request('/pro/username/profile', { method: 'GET' });
        }

        /**
         * Phase 2.5: Resolve a username for login (pre-auth).
         */
        async resolveUsername(username) {
            const baseUrl = (this.baseUrl || global.TASKITATOR_AUTH_CONFIG?.workerUrl || '').trim().replace(/\/+$/, '');
            if (!baseUrl) throw new Error('Worker URL is missing.');
            const res = await fetch(`${baseUrl}/pro/username/resolve`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username: String(username || '').trim() })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                const err = new Error(data.error || 'Failed to resolve username.');
                err.status = res.status;
                err.disallow_google = data.disallow_google;
                throw err;
            }
            return data;
        }
    }

    global.ProClient = ProClient;
    global.TaskitatorPro = global.TaskitatorPro || new ProClient();

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = { ProClient };
    }
})(typeof window !== 'undefined' ? window : globalThis);

// <<< MODULE_END: pro/pro-client.js >>>
// <<< MODULE_START: pro/pro-ui.js >>>
// File: pro/pro-ui.js
// Taskitator Pro Phase 2: UI components for Settings page, BYOK toggle,
// multi-file proof review, and batch proof review.

(function(global) {
    function getClient() {
        return global.TaskitatorPro || (global.ProClient ? new global.ProClient() : null);
    }

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    // --- Phase 2: Batch Proof Review Modal & Trigger ---

    async function openBatchReviewModal(selectedIds = null) {
        const access=await getClient().checkConsecutiveEntitlement();
        if(!access.allowed){(window.TaskitatorNotify||alert)(access.status==='unavailable'?"Couldn't check your Pro status. Check your connection and try again.":'Batch review is a Pro feature. You can still review tasks one at a time.', access.status==='unavailable'?'error':'info');return;}
        if (document.getElementById('proBatchModalRoot')) return;

        let allTasks = [];
        try {
            allTasks = JSON.parse(localStorage.getItem('taskitator_tasks') || '[]');
        } catch {
            allTasks = [];
        }

        const batchStatus=await getClient().getStatus();
        const scope = Array.isArray(selectedIds) ? new Set(selectedIds) : null;
        const eligibleTasks = allTasks.filter(t => t.status === 'active' && (t.ai_locked || t.require_ai_proof) && (!scope || scope.has(t.id)));
        const preselect = Boolean(scope && eligibleTasks.length <= 20);

        const modal = document.createElement('div');
        modal.id = 'proBatchModalRoot';
        modal.className = 'pro-modal-backdrop';

        if (!eligibleTasks.length) {
            modal.innerHTML = `
                <div class="pro-modal-box">
                    <div class="pro-modal-header">
                        <h3 style="margin: 0;"><svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-bolt"></use></svg> Batch Proof Review</h3>
                        <button type="button" class="icon-btn" id="proBatchCloseBtn">✕</button>
                    </div>
                    <p style="color: #94a3b8; font-size: 0.95rem; margin: 20px 0;">
                        ${scope ? 'None of the selected tasks are active AI-audited tasks. Select an active task with' : 'No active AI-audited tasks found. Create a task with'} <em>Require AI Proof Verification</em> enabled first!
                    </p>
                    <div style="text-align: end;">
                        <button type="button" class="pro-btn" id="proBatchCancelBtn">Close</button>
                    </div>
                </div>
            `;
            document.body.appendChild(modal);
            document.getElementById('proBatchCloseBtn').addEventListener('click', () => modal.remove());
            document.getElementById('proBatchCancelBtn').addEventListener('click', () => modal.remove());
            return;
        }

        const taskRowsHtml = eligibleTasks.map(t => `
            <label class="pro-batch-task-row">
                <input type="checkbox" class="pro-batch-task-cb" value="${escapeHtml(t.id)}" ${preselect ? 'checked' : ''} data-title="${escapeHtml(t.title)}" data-criteria="${escapeHtml(t.proof_criteria || '')}" />
                <div style="flex: 1; min-width: 0;">
                    <div style="font-weight: 600; color: #f8fafc; font-size: 0.9rem;">${escapeHtml(t.title)}</div>
                    <div style="font-size: 0.78rem; color: #94a3b8; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                        Criteria: ${escapeHtml(t.proof_criteria || 'None specified')}
                    </div>
                </div>
            </label>
        `).join('');

        modal.innerHTML = `
            <div class="pro-modal-box pro-batch-box">
                <div class="pro-modal-header">
                    <h3 style="margin: 0; display: flex; align-items: center; gap: 8px;">
                        <span><svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-bolt"></use></svg></span> Batch Proof Review
                    </h3>
                    <button type="button" class="icon-btn" id="proBatchCloseBtn">✕</button>
                </div>
                <p style="font-size: 0.88rem; color: #94a3b8; margin: 8px 0 16px 0;">
                    ${scope ? 'Only your selected active AI-audited tasks are shown. ' : ''}Select up to 20 tasks and attach up to 5 proof files. ${batchStatus.use_byok ? 'Your selected personal provider reviews the evidence using your saved key. Provider charges apply; no hosted credits are used.' : 'You pay the real cost of the review, shared across the tasks. You can check the price before starting.'}
                </p>
                <p class="batch-cost-warning" role="note"><svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-warning"></use></svg> Reviewing several tasks together usually costs less than reviewing them one by one.</p>

                <div class="pro-batch-section-title">1. Select Target Tasks (<span id="proBatchSelectedCount">0</span> selected)</div>
                <div class="pro-batch-task-list">
                    ${taskRowsHtml}
                </div>

                <div class="pro-batch-section-title" style="margin-top: 16px;">2. Attach Evidence Files (up to 5 files, 8 MB per photo or 30 MB per PDF)</div>
                <div class="pro-batch-upload-area">
                    <input type="file" id="proBatchFileInput" multiple accept="image/jpeg,image/png,image/webp,application/pdf" style="display:none;" />
                    <button type="button" class="icon-btn" id="proBatchPickFilesBtn" style="gap: 6px;">
                        <svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-folder"></use></svg> <span>Select Evidence Files</span>
                    </button>
                    <div id="proBatchFileList" class="pro-batch-file-chips"></div>
                </div>

                <div id="proBatchResultsArea" style="display: none; margin-top: 20px;"></div>

                <div class="pro-modal-footer">
                    <div id="proBatchFeedback" style="font-size: 0.85rem; color: #f87171;"></div>
                    <div style="display: flex; gap: 10px;">
                        <button type="button" class="icon-btn" id="proBatchCancelBtn">Cancel</button>
                        <button type="button" class="pro-btn" id="proBatchSubmitBtn" disabled>Preview Batch Audit</button>
                    </div>
                </div>
            </div>
        `;

        document.body.appendChild(modal);

        const closeBtn = document.getElementById('proBatchCloseBtn');
        const cancelBtn = document.getElementById('proBatchCancelBtn');
        const submitBtn = document.getElementById('proBatchSubmitBtn');
        const pickBtn = document.getElementById('proBatchPickFilesBtn');
        const fileInput = document.getElementById('proBatchFileInput');
        const fileListDiv = document.getElementById('proBatchFileList');
        const countSpan = document.getElementById('proBatchSelectedCount');
        const feedback = document.getElementById('proBatchFeedback');
        const resultsArea = document.getElementById('proBatchResultsArea');

        const close = () => modal.remove();
        closeBtn.onclick = close;
        cancelBtn.onclick = close;

        const selectedTasks = preselect ? eligibleTasks.map(t => ({id:t.id, title:t.title, criteria:t.proof_criteria || ''})) : [];
        let stagedFiles = [];

        modal.querySelectorAll('.pro-batch-task-cb').forEach(cb => {
            cb.addEventListener('change', () => {
                const taskId = cb.value;
                const title = cb.dataset.title;
                const criteria = cb.dataset.criteria;
                if (cb.checked) {
                    if (selectedTasks.length >= 20) {
                        cb.checked = false;
                        feedback.textContent = 'Maximum 20 tasks per batch.';
                        return;
                    }
                    selectedTasks.push({ id: taskId, title, criteria });
                } else {
                    const idx = selectedTasks.findIndex(t => t.id === taskId);
                    if (idx !== -1) selectedTasks.splice(idx, 1);
                }
                countSpan.textContent = selectedTasks.length;
                updateSubmitState();
            });
        });

        countSpan.textContent = selectedTasks.length;
        updateSubmitState();

        pickBtn.onclick = () => fileInput.click();

        fileInput.addEventListener('change', () => {
            const files = [...stagedFiles, ...Array.from(fileInput.files)];
            fileInput.value = '';
            if (!files.length) return;
            const check = global.TaskitatorEngine.AuditEngine.validateProofFiles(files);
            if (!check.valid) {
                feedback.textContent = check.error;
                return;
            }
            stagedFiles = files;

            renderStagedFiles();
            updateSubmitState();
        });

        function renderStagedFiles() {
            fileListDiv.innerHTML = stagedFiles.map((f, i) => `
                <div class="pro-file-chip">
                    <span>${global.TaskitatorEngine.AuditEngine.isPdf(f) ? '<svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-receipt"></use></svg>' : '<svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-camera"></use></svg>'} ${escapeHtml(f.name)}</span>
                    <button type="button" class="pro-chip-del" data-index="${i}">✕</button>
                </div>
            `).join('');

            fileListDiv.querySelectorAll('.pro-chip-del').forEach(btn => {
                btn.onclick = () => {
                    const idx = Number(btn.dataset.index);
                    stagedFiles.splice(idx, 1);
                    renderStagedFiles();
                    updateSubmitState();
                };
            });
        }

        function updateSubmitState() {
            feedback.textContent = '';
            submitBtn.disabled = selectedTasks.length === 0 || stagedFiles.length === 0;
            if (selectedTasks.length > 0) {
                submitBtn.textContent = `Preview Batch Audit (${selectedTasks.length} tasks)`;
            } else {
                submitBtn.textContent = 'Run Batch Audit';
            }
        }

        submitBtn.onclick = async () => {
            submitBtn.disabled = true;
            submitBtn.textContent = 'Reviewing proof…';
            feedback.textContent = '';

            const client = getClient();
            try {
                const audit = global.TaskitatorEngine.AuditEngine;
                const provider = batchStatus.use_byok ? audit.selection().provider : 'claude';
                const files = [];
                for (const file of stagedFiles) files.push(await audit.encodeProofFile(file, provider));
                const res = await client.batchReview({ tasks: selectedTasks, files });

                renderBatchResults(res);
            } catch (err) {
                feedback.textContent = err.message || 'Batch audit failed.';
                submitBtn.disabled = false;
                submitBtn.textContent = `Preview Batch Audit (${selectedTasks.length} tasks)`;
            }
        };

        function renderBatchResults(result) {
            submitBtn.style.display = 'none';
            resultsArea.style.display = 'block';

            const tasks = result.tasks || [];
            const eligible = tasks.filter(t => t.status === 'eligible');

            let html = `
                <div class="pro-batch-section-title">3. Audit Results</div>
                <div class="pro-batch-results-list">
            `;

            tasks.forEach(t => {
                const isPass = t.status === 'eligible';
                const orig = selectedTasks.find(s => s.id === t.task_id);
                html += `
                    <div class="pro-result-row ${isPass ? 'pass' : 'fail'}">
                        <div style="font-weight: 600;">${isPass ? '✓ ELIGIBLE' : '✕ ' + t.status.toUpperCase()}: ${escapeHtml(orig?.title || t.task_id)}</div>
                        <div style="font-size: 0.8rem; margin-top: 4px; color: #cbd5e1;">${escapeHtml(t.reason || t.critique || '')}</div>
                    </div>
                `;
            });

            html += `</div>`;

            if (eligible.length > 0) {
                html += `
                    <div style="margin-top: 16px; text-align: end;">
                        <button type="button" class="pro-btn" id="proConfirmBatchBtn">
                            Confirm Completion for ${eligible.length} Eligible Task(s)
                        </button>
                    </div>
                `;
            }

            resultsArea.innerHTML = html;

            const confirmBtn = document.getElementById('proConfirmBatchBtn');
            if (confirmBtn) {
                confirmBtn.onclick = async () => {
                    confirmBtn.disabled = true;
                    confirmBtn.textContent = 'Confirming...';
                    try {
                        const client = getClient();
                        await client.batchConfirm({
                            jobId: result.job_id,
                            taskIds: eligible.map(e => e.task_id)
                        });

                        // batchConfirm downloads the server-authorized task snapshot.
                        modal.remove();
                        window.dispatchEvent(new Event('taskitator-batch-applied'));
                        if (typeof window.TaskitatorApp?.refresh === 'function') window.TaskitatorApp.refresh();
                        else location.reload();
                    } catch (e) {
                        feedback.textContent = e.message || 'Failed to confirm batch completion.';
                        confirmBtn.disabled = false;
                    }
                };
            }
        }
    }

    // --- Settings Tab: Pro Dashboard & BYOK Toggle ---

    function renderProSection(containerId = 'pro-settings-container') {
        const container = document.getElementById(containerId);
        if (!container) return;

        container.innerHTML = `
            <div class="pro-card" id="pro-card-root">
                <div class="pro-header">
                    <div class="pro-title-wrap">
                        <h3 style="margin: 0; font-size: 16px; font-weight: 600;"><svg class="tk-ic" aria-hidden="true" focusable="false"><use href="#ic-bonus"></use></svg> Taskitator Pro</h3>
                        <span class="pro-badge free" id="pro-status-badge">Checking…</span>
                    </div>
                    <span id="pro-expiry-label" style="font-size: 12px; color: #94a3b8;"></span>
                </div>

                <div id="pro-quota-container" style="display: none;">
                    <div class="pro-quota-grid">
                        <div class="pro-quota-card">
                            <div class="pro-quota-label">AI credits today</div>
                            <div class="pro-quota-val"><span id="pro-daily-remaining">--</span> / <span id="pro-daily-limit">--</span></div>
                            <div class="pro-quota-sub">Refills at midnight (Riyadh time)</div>
                            <div class="pro-progress-bar">
                                <div class="pro-progress-fill" id="pro-daily-fill" style="width: 0%;"></div>
                            </div>
                        </div>
                        <div class="pro-quota-card">
                            <div class="pro-quota-label">AI credits this 30-day cycle</div>
                            <div class="pro-quota-val"><span id="pro-monthly-remaining">--</span> / <span id="pro-monthly-limit">--</span></div>
                            <div class="pro-quota-sub" id="pro-monthly-reset">Refills every 30 days from your Pro activation</div>
                            <div class="pro-progress-bar">
                                <div class="pro-progress-fill" id="pro-monthly-fill" style="width: 0%;"></div>
                            </div>
                        </div>
                    </div>

                    <details class="pro-credit-help" id="pro-credit-help-details">
                        <summary id="pro-credit-help-title">What uses credits?</summary>
                        <div class="pro-credit-help-body">
                            <ul>
                                <li><strong>PDF pages:</strong> the AI reads every page, so a 10-page PDF costs more than a 1-page one.</li>
                                <li><strong>Photo size:</strong> big, high-resolution photos cost more than normal screenshots.</li>
                                <li><strong>Reference files:</strong> comparing your proof with a reference file costs double, since the AI checks both.</li>
                                <li><strong>Batch reviews:</strong> you pay the real cost of one combined review, which is usually less than reviewing tasks one by one.</li>
                                <li><strong>Price preview:</strong> before a review starts you see the estimate and the most it could cost. You only pay what was actually used. The rest comes back straight away.</li>
                                <li><strong>Rounding:</strong> every charge rounds up to the next half credit, so a tiny review costs 0.5. The exact usage is under “View details”.</li>
                            </ul>
                            <p>A finished review costs credits even if your proof is rejected. Cancelling at the price preview costs nothing.</p>
                        </div>
                    </details>
                    <div class="pro-byok-box">
                        <label class="pro-switch-wrap">
                            <input type="checkbox" id="proByokToggle" />
                            <span class="pro-switch-label"><strong>Use my own API key instead of credits.</strong> Your credits stay as they are if you switch back.</span>
                        </label>
                        <p class="pro-byok-note" id="pro-byok-note">Taskitator credit limits don't apply to your own API key on Pro. Your AI provider bills you directly for that usage.</p>
                    </div>
                </div>

                <div class="pro-limits-card is-loading" id="pro-free-limits" role="status" aria-live="polite" style="display: none;">
                    <span class="pro-limits-dot" aria-hidden="true"></span>
                    <div class="pro-limits-text">
                        <div class="pro-limits-title" id="pro-free-limits-title">Limits: Checking…</div>
                        <div class="pro-limits-sub" id="pro-free-limits-sub">Free accounts use AI with their own API key, within a daily and monthly allowance.</div>
                    </div>
                </div>

                <div class="pro-form" id="pro-activation-form">
                    <label for="pro-license-input" style="font-size: 13px; font-weight: 500; color: #cbd5e1;">Have a Keyo license key? Activate Pro here.</label>
                    <div class="pro-input-group">
                        <input type="text" class="pro-input" id="pro-license-input" placeholder="e.g. XXXX-XXXX-XXXX-XXXX" autocomplete="off" autocorrect="off" spellcheck="false" />
                        <button class="pro-btn" id="pro-activate-btn">Activate Pro</button>
                    </div>
                    <div class="pro-msg" id="pro-form-msg"></div>
                    <button type="button" class="pro-btn pro-contact-btn" id="pro-contact-btn" data-contact-email="info@mazendev.com" data-contact-subject="Taskitator Pro" style="margin-top: 10px; width: 100%;">Want pro? Contact developer now!</button>
                </div>

                <div class="pro-compare-link-row" style="margin-top: 14px; padding-top: 12px; border-top: 1px solid rgba(148, 163, 184, 0.2); display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
                    <span style="font-size: 0.82rem; color: #94a3b8;">Not sure what Pro adds?</span>
                    <a href="legal.html?view=compare" class="pro-compare-link" id="proComparePageLink" style="font-size: 0.84rem; font-weight: 600; color: #60a5fa; text-decoration: none;">Compare Free and Pro →</a>
                </div>
            </div>
        `;

        bindProEvents();
        refreshProStatus();
    }

    function bindProEvents() {
        const btn = document.getElementById('pro-activate-btn');
        const input = document.getElementById('pro-license-input');
        const byokToggle = document.getElementById('proByokToggle');

        if (btn && input) {
            btn.addEventListener('click', async () => {
                if (window.TaskitatorOffline?.active) { showMsg('Activating Pro needs an internet connection.', 'error'); return; }
                const key = input.value.trim();
                if (!key) {
                    showMsg('Enter your license key first.', 'error');
                    return;
                }

                const client = getClient();
                btn.disabled = true;
                btn.textContent = 'Activating…';
                btn.classList.add('is-loading');
                showMsg('', '');

                try {
                    const res = await client.activate(key);
                    showMsg(res.message || 'Pro is active. Enjoy!', 'success');
                    input.value = '';
                    await refreshProStatus();
                    window.TaskitatorTutorials?.proActivated();
                } catch (err) {
                    showMsg(err.message || 'That license key didn\'t work. Check it and try again.', 'error');
                } finally {
                    btn.disabled = false;
                    btn.classList.remove('is-loading');
                    btn.textContent = 'Activate Pro';
                }
            });
        }

        if (byokToggle) {
            byokToggle.addEventListener('change', async () => {
                const client = getClient();
                try {
                    await client.setUseByok(byokToggle.checked);
                    showMsg(byokToggle.checked ? 'Now using your own API key. Your credits are untouched.' : 'Now using Taskitator AI. No key needed.', 'success');
                    window.TaskitatorVault?.refresh?.().catch(() => {});
                } catch (err) {
                    showMsg(err.message || 'Couldn\'t switch modes. Try again.', 'error');
                    byokToggle.checked = !byokToggle.checked;
                }
            });
        }
    }

    function showMsg(text, type) {
        const msg = document.getElementById('pro-form-msg');
        if (!msg) return;
        if (!text) {
            msg.className = 'pro-msg';
            msg.textContent = '';
            msg.style.display = 'none';
            return;
        }
        msg.className = `pro-msg ${type}`;
        msg.textContent = text;
        msg.style.display = 'block';
    }

    const FREE_LIMIT_STATES = {
        available: {title: 'Limits: Available', sub: 'You have plenty of your Free personal-key AI allowance left.'},
        caution: {title: 'Limits: Caution', sub: 'Your Free personal-key AI allowance is running low.'},
        critical: {title: 'Limits: Critical', sub: 'Your Free personal-key AI allowance is almost used up.'}
    };

    function showFreeLimits(limits, error) {
        const card = document.getElementById('pro-free-limits');
        if (!card) return;
        const title = document.getElementById('pro-free-limits-title');
        const sub = document.getElementById('pro-free-limits-sub');
        card.style.display = 'flex';
        card.classList.remove('is-loading', 'is-available', 'is-caution', 'is-critical', 'is-unavailable');
        const view = limits && FREE_LIMIT_STATES[limits.state];
        if (error || !view) {
            card.classList.add('is-unavailable');
            if (title) title.textContent = 'Limits: Unavailable';
            if (sub) sub.textContent = 'Couldn\'t check your AI allowance right now. Refresh the page to try again.';
            return;
        }
        card.classList.add('is-' + limits.state);
        if (title) title.textContent = view.title;
        if (sub) sub.textContent = limits.exhausted ?
            'Your Free personal-key AI allowance is used up. It refills at midnight (Riyadh time) each day and on the 1st of each month.' :
            view.sub;
    }

    function hideFreeLimits() {
        const card = document.getElementById('pro-free-limits');
        if (card) card.style.display = 'none';
    }

    const formatCredits = value => {
        const n = Number(value);
        return Number.isFinite(n) ? String(Math.round(n * 10) / 10) : '--';
    };

    async function refreshProStatus() {
        const client = getClient();
        if (!client) return;

        const badge = document.getElementById('pro-status-badge');
        const expiry = document.getElementById('pro-expiry-label');
        const quotaBox = document.getElementById('pro-quota-container');
        const byokToggle = document.getElementById('proByokToggle');

        try {
            const data = await client.getStatus();
            const contactBtn = document.getElementById('pro-contact-btn');
            if (contactBtn) contactBtn.style.display = data.isPro ? 'none' : '';
            if (data.isPro) {
                hideFreeLimits();
                if (badge) {
                    badge.className = 'pro-badge active';
                    badge.textContent = 'PRO';
                }
                if (expiry) expiry.textContent = data.expires_at === null ? 'Lifetime license' :
                    `Valid through ${(window.TaskitatorI18n?.date(data.expires_at) ?? new Date(data.expires_at).toLocaleDateString())}`;
                if (quotaBox) quotaBox.style.display = 'block';

                if (byokToggle) byokToggle.checked = Boolean(data.use_byok);

                const dailyRem = document.getElementById('pro-daily-remaining');
                const dailyLim = document.getElementById('pro-daily-limit');
                const dailyFill = document.getElementById('pro-daily-fill');
                const monthlyRem = document.getElementById('pro-monthly-remaining');
                const monthlyLim = document.getElementById('pro-monthly-limit');
                const monthlyFill = document.getElementById('pro-monthly-fill');
                const monthlyReset = document.getElementById('pro-monthly-reset');

                if (data.credits) {
                    const pct = (remaining, limit) => limit > 0 ? Math.max(0, Math.min(100, Math.round((remaining / limit) * 100))) : 0;
                    if (dailyRem) dailyRem.textContent = formatCredits(data.credits.daily_remaining);
                    if (dailyLim) dailyLim.textContent = formatCredits(data.credits.daily_limit);
                    if (dailyFill) dailyFill.style.width = `${pct(data.credits.daily_remaining, data.credits.daily_limit)}%`;

                    if (monthlyRem) monthlyRem.textContent = formatCredits(data.credits.monthly_remaining);
                    if (monthlyLim) monthlyLim.textContent = formatCredits(data.credits.monthly_limit);
                    if (monthlyFill) monthlyFill.style.width = `${pct(data.credits.monthly_remaining, data.credits.monthly_limit)}%`;
                    if (monthlyReset && Number.isFinite(data.credits.monthly_resets_at)) {
                        monthlyReset.textContent = `Refills ${(window.TaskitatorI18n?.dateTime(data.credits.monthly_resets_at, {dateStyle: 'medium', timeStyle: 'short'}) ?? new Date(data.credits.monthly_resets_at).toLocaleString([], {dateStyle: 'medium', timeStyle: 'short'}))}`;
                    }
                    if (data.credits.daily_remaining <= 0 || data.credits.monthly_remaining <= 0) {
                        showMsg(data.credits.monthly_remaining <= 0 ?
                            'Your hosted credits for this 30-day cycle are used up. You can still review with your own API key.' :
                            'Your hosted credits for today are used up. They refill at midnight (Riyadh time), or use your own API key.', 'error');
                    }
                }
            } else {
                if (badge) {
                    badge.className = data.status === 'invalid_parameters' ? 'pro-badge expired' : 'pro-badge free';
                    badge.textContent = data.status === 'invalid_parameters' ? 'NEEDS SUPPORT' : 'FREE';
                }
                if (expiry) expiry.textContent = data.status === 'invalid_parameters' ?
                    (data.message || 'Your Pro license is missing its Taskitator allowance settings. Contact support.') :
                    data.status === 'verification_required' ?
                    'Enter your Keyo license key again to confirm it\'s yours.' :
                    ['revoked','invalid','expired'].includes(data.status) ? 'Your license couldn\'t be confirmed. Check it in Keyo, then activate again.' : '';
                if (quotaBox) quotaBox.style.display = 'none';
                showFreeLimits(data.limits, !data.limits);
            }
        } catch (err) {
            if (badge) {
                badge.className = 'pro-badge free';
                badge.textContent = 'CAN\'T CHECK';
            }
            if (expiry) expiry.textContent = err.message || 'Couldn\'t check your license. Refresh the page to try again.';
            if (quotaBox) quotaBox.style.display = 'none';
            showFreeLimits(null, true);
        }
    }

    function autoInit() {
        if (document.getElementById('pro-settings-container')) {
            renderProSection('pro-settings-container');
        }
    }

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', autoInit);
        } else {
            autoInit();
        }
        global.addEventListener('taskitator-auth-ready', autoInit);
    }

    let activeQuoteCancel = null;

    function confirmReviewQuote(summary) {
        return new Promise((resolve) => {
            const doc = global.document || (typeof document !== "undefined" ? document : null);
            const existing = doc?.getElementById?.('proReviewPriceDialog');
            if (typeof activeQuoteCancel === 'function') {
                activeQuoteCancel();
            } else if (existing) {
                if (typeof existing._cancelQuote === 'function') existing._cancelQuote();
                else existing.remove?.();
            }

            const previousActiveElement = doc?.activeElement || null;

            const round1 = v => Number(Number(v || 0).toFixed(1)).toFixed(1);
            const round4 = v => Number(Number(v || 0).toFixed(4)).toFixed(4);
            const est1 = summary.estimatedDisplay || round1(summary.estimatedCredits);
            const max1 = summary.maximumDisplay || round1(summary.maximumCredits);
            const tasks = Array.isArray(summary.tasks) ? summary.tasks : [];
            const taskRows = tasks.map((t, idx) => {
                const title = escapeHtml(t.title || `Task ${idx + 1}`);
                const c3 = escapeHtml(t.creditsFormatted || round4(t.credits));
                const exBadge = '';
                return `<li class="pro-quote-task-item"><span class="pro-quote-task-name">${title}</span>: up to <strong>${c3} credits</strong>${exBadge}</li>`;
            }).join('');

            const discountNote = '';

            const backdrop = doc.createElement('div');
            backdrop.id = 'proReviewPriceDialog';
            backdrop.className = 'pro-modal-backdrop pro-quote-dialog-backdrop';
            backdrop.tabIndex = -1;
            backdrop.setAttribute('role', 'dialog');
            backdrop.setAttribute('aria-modal', 'true');
            backdrop.setAttribute('aria-labelledby', 'proQuoteDialogTitle');

            backdrop.innerHTML = `
                <div class="pro-modal-box pro-quote-dialog-box">
                    <div class="pro-modal-header">
                        <h3 id="proQuoteDialogTitle" style="margin: 0; font-size: 1.05rem;">Review cost preview</h3>
                        <button type="button" class="icon-btn" id="proQuoteCloseBtn" aria-label="Cancel review">✕</button>
                    </div>
                    <div class="pro-quote-summary-grid">
                        <div class="pro-quote-metric">
                            <span class="pro-quote-metric-label">Estimated charge</span>
                            <strong class="pro-quote-metric-value" id="proQuoteEstimatedVal">${escapeHtml(est1)} credits</strong>
                        </div>
                        <div class="pro-quote-metric">
                            <span class="pro-quote-metric-label">Maximum temporary hold</span>
                            <strong class="pro-quote-metric-value" id="proQuoteMaximumVal">${escapeHtml(max1)} credits</strong>
                        </div>
                    </div>
                    <p class="pro-quote-policy-brief">
                        Charges round up to the next half credit. Unused held credits return to your balance immediately after the review finishes. A completed review is charged even when proof is rejected. Cancelling now starts no paid review.
                    </p>
                    ${Number(summary.estimatedCredits) > 2 ? `
                    <div class="pro-quote-policy-brief" role="note">
                        <strong>Tip to reduce review cost</strong>
                        Use batch review when tasks share the same proof. Trim extra pages or combine related photos onto fewer readable pages. Try smaller images, use a smaller reference exemplar (it is sent with every review), and check the new estimate before starting.
                    </div>` : ''}
                    <details class="pro-quote-details" id="proQuoteDetailsToggle">
                        <summary id="proQuoteDetailsSummary">View details</summary>
                        <div class="pro-quote-details-body">
                            <div class="pro-quote-exact-totals">
                                <span>Real estimated usage: <strong>${escapeHtml(summary.estimatedExact || round4(summary.estimatedCredits))} credits</strong></span>
                                <span>Real maximum usage: <strong>${escapeHtml(summary.maximumExact || round4(summary.maximumCredits))} credits</strong></span>
                            </div>
                            <ul class="pro-quote-task-list">
                                ${taskRows}
                            </ul>
                            ${discountNote}
                        </div>
                    </details>
                    <div class="pro-modal-footer pro-quote-actions">
                        <button type="button" class="icon-btn" id="proQuoteCancelBtn">Cancel</button>
                        <button type="button" class="pro-btn" id="proQuoteStartBtn">Start review</button>
                    </div>
                </div>
            `;

            // Mark background siblings inert while modal is open
            const siblingStates = [];
            if (doc?.body?.children) {
                for (const child of Array.from(doc.body.children)) {
                    if (child === backdrop) continue;
                    siblingStates.push({
                        el: child,
                        inert: Boolean(child.inert),
                        ariaHidden: child.getAttribute?.('aria-hidden') ?? null
                    });
                    child.inert = true;
                    child.setAttribute?.('aria-hidden', 'true');
                }
            }

            doc.body.appendChild(backdrop);

            const closeBtn = backdrop.querySelector('#proQuoteCloseBtn');
            const detailsSummary = backdrop.querySelector('#proQuoteDetailsSummary');
            const cancelBtn = backdrop.querySelector('#proQuoteCancelBtn');
            const startBtn = backdrop.querySelector('#proQuoteStartBtn');

            const getFocusableElements = () => {
                if (typeof backdrop.querySelectorAll === 'function') {
                    const list = Array.from(backdrop.querySelectorAll(
                        'button:not([disabled]), summary, [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
                    ));
                    if (list.length > 0) return list;
                }
                return [closeBtn, detailsSummary, cancelBtn, startBtn].filter(Boolean);
            };

            let settled = false;
            const handleKeydown = (e) => {
                if (settled || !e) return;
                if (e.key === 'Escape' || e.key === 'Esc') {
                    e.preventDefault?.();
                    e.stopPropagation?.();
                    finish(false);
                    return;
                }
                if (e.key === 'Tab') {
                    const focusables = getFocusableElements();
                    if (focusables.length === 0) {
                        e.preventDefault?.();
                        backdrop.focus?.();
                        return;
                    }
                    const first = focusables[0];
                    const last = focusables[focusables.length - 1];
                    const current = doc?.activeElement;
                    const idx = focusables.indexOf(current);
                    if (e.shiftKey) {
                        if (idx <= 0 || current === backdrop) {
                            e.preventDefault?.();
                            last?.focus?.();
                        }
                    } else {
                        if (idx === -1 || idx === focusables.length - 1) {
                            e.preventDefault?.();
                            first?.focus?.();
                        }
                    }
                }
            };

            const handleFocusIn = (e) => {
                if (settled || !e?.target) return;
                if (typeof backdrop.contains === 'function' && !backdrop.contains(e.target)) {
                    const focusables = getFocusableElements();
                    (focusables[0] || cancelBtn || startBtn || backdrop)?.focus?.();
                }
            };

            const finish = (decision) => {
                if (settled) return;
                settled = true;
                if (activeQuoteCancel === cancelCurrent) {
                    activeQuoteCancel = null;
                }
                doc?.removeEventListener?.('keydown', handleKeydown, true);
                doc?.removeEventListener?.('focusin', handleFocusIn, true);
                backdrop.removeEventListener?.('keydown', handleKeydown);
                for (const item of siblingStates) {
                    item.el.inert = item.inert;
                    if (item.ariaHidden === null) item.el.removeAttribute?.('aria-hidden');
                    else item.el.setAttribute?.('aria-hidden', item.ariaHidden);
                }
                backdrop.remove?.();
                if (previousActiveElement && typeof previousActiveElement.focus === 'function') {
                    try { previousActiveElement.focus(); } catch {}
                }
                resolve(decision);
            };

            const cancelCurrent = () => finish(false);
            activeQuoteCancel = cancelCurrent;
            backdrop._cancelQuote = cancelCurrent;

            doc?.addEventListener?.('keydown', handleKeydown, true);
            doc?.addEventListener?.('focusin', handleFocusIn, true);
            backdrop.addEventListener?.('keydown', handleKeydown);

            cancelBtn?.addEventListener?.('click', () => finish(false));
            closeBtn?.addEventListener?.('click', () => finish(false));
            startBtn?.addEventListener?.('click', () => finish(true));

            const initialFocus = cancelBtn || startBtn || closeBtn || getFocusableElements()[0] || backdrop;
            if (initialFocus && typeof initialFocus.focus === 'function') {
                try { initialFocus.focus(); } catch {}
            }
        });
    }

    global.ProUI = Object.assign(global.ProUI || {}, {
        confirmReviewQuote,
        renderProSection,
        refreshProStatus,
        openBatchReviewModal
    });
    global.renderProSection = renderProSection;
    global.refreshProStatus = refreshProStatus;
    global.openBatchReviewModal = openBatchReviewModal;
})(typeof window !== 'undefined' ? window : globalThis);

// <<< MODULE_END: pro/pro-ui.js >>>
// <<< MODULE_START: pro/profile-ui.js >>>
// Display-only Taskitator username. It is never used for identity or permissions.
(function (global) {
    'use strict';
    let bound = false, currentName = '', currentOwner = '', serial = 0;
    const button = () => document.getElementById('accountUsernameBtn');
    const owner = () => (global.Clerk?.user?.id || '') + ':' + (global.Clerk?.session?.id || '');
    function nameFor() { return currentOwner === owner() ? currentName : ''; }
    function paint(name) {
        const node = button(); if (!node) return;
        node.textContent = name ? '@' + name : 'Set username';
        node.title = name ? 'Edit Taskitator username: @' + name : 'Choose a unique Taskitator username';
        node.setAttribute('aria-label',node.title);
    }
    async function refresh() {
        const ticket = ++serial, startOwner = owner();
        if (currentOwner !== startOwner) { currentName = ''; paint(''); }
        if (!global.Clerk?.session || !global.TaskitatorPro) return;
        try {
            const result = await global.TaskitatorPro.getUsernameProfile();
            if (ticket !== serial || startOwner !== owner()) return;
            currentOwner = startOwner; currentName = result.username || ''; paint(currentName);
        } catch {
            // Keep a name only when it was verified for this account and session.
            if (ticket === serial && startOwner === owner()) paint(nameFor());
        }
    }
    function open() {
        if (document.getElementById('taskitatorUsernameDialog')) return;
        const user = global.Clerk?.user, session = global.Clerk?.session?.id;
        if (!user || !session) return;
        const dialog = document.createElement('dialog');
        dialog.id = 'taskitatorUsernameDialog';
        dialog.className = 'username-dialog';
        dialog.setAttribute('aria-labelledby', 'usernameDialogTitle');
        dialog.innerHTML = `
            <form id="taskitatorUsernameForm">
                <div class="username-dialog-header">
                    <h2 id="usernameDialogTitle">Your Taskitator username</h2>
                    <button type="button" class="icon-btn" id="usernameCloseBtn" aria-label="Close username editor">✕</button>
                </div>
                <p id="usernameHelp">Choose the name shown beside your task list. It follows your signed-in account across devices.</p>
                <label for="taskitatorUsernameInput">Username</label>
                <input id="taskitatorUsernameInput" name="username" type="text" required minlength="3" maxlength="20" autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="usernameHelp usernameFormat" autofocus>
                <p id="usernameFormat">3–20 letters, numbers or underscores. Names are unique without regard to letter case. This display name does not change how you sign in.</p>
                <p id="usernameFeedback" role="status" aria-live="polite"></p>
                <div class="username-dialog-actions">
                    <button type="button" class="icon-btn" id="usernameCancelBtn">Cancel</button>
                    <button type="submit" class="icon-btn" id="usernameSaveBtn">Save username</button>
                </div>
            </form>`;
        document.body.appendChild(dialog);
        const input = dialog.querySelector('#taskitatorUsernameInput');
        const feedback = dialog.querySelector('#usernameFeedback');
        const save = dialog.querySelector('#usernameSaveBtn');
        const cancel = dialog.querySelector('#usernameCancelBtn');
        const closeButton = dialog.querySelector('#usernameCloseBtn');
        const form = dialog.querySelector('#taskitatorUsernameForm');
        input.value = nameFor(user);
        let busy = false;
        const close = () => { if (!busy) dialog.close(); };
        closeButton.addEventListener('click', close);
        cancel.addEventListener('click', close);
        dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
        dialog.addEventListener('close', () => { dialog.remove(); button()?.focus(); });
        form.addEventListener('submit', async event => {
            event.preventDefault();
            if (busy) return;
            const name = input.value.trim().replace(/^@/, '');
            if (!/^[A-Za-z0-9_]{3,20}$/.test(name)) {
                feedback.textContent = 'Use 3–20 letters, numbers or underscores. Uppercase and lowercase versions count as the same username.';
                input.focus(); return;
            }
            busy = true; save.disabled = cancel.disabled = closeButton.disabled = input.disabled = true;
            save.textContent = 'Saving…'; feedback.textContent = '';
            try {
                if (global.Clerk?.user?.id !== user.id || global.Clerk?.session?.id !== session) throw new Error('Your account changed. Close this editor and try again.');
                const updated = await global.TaskitatorPro.setUsername(name);
                if (global.Clerk?.user?.id !== user.id || global.Clerk?.session?.id !== session) throw new Error('Your account changed. Reload to see the current username.');
                ++serial; currentOwner = owner(); currentName = updated.username; paint(currentName);
                busy = false;
                dialog.close();
            } catch (error) {
                feedback.textContent = error.errors?.[0]?.longMessage || error.message || 'Could not save your username. Try again.';
            } finally {
                busy = false; save.disabled = cancel.disabled = closeButton.disabled = input.disabled = false;
                save.textContent = 'Save username';
            }
        });
        dialog.showModal();
    }
    function initialize() {
        if (!button()) return;
        refresh();
        if (bound) return;
        bound = true;
        button().addEventListener('click', open);
        global.addEventListener('focus', async () => {
            const user = global.Clerk?.user;
            if (!user) return;
            refresh();
        });
    }
    global.TaskitatorProfile = {initialize, refresh};
    global.addEventListener('taskitator-auth-ready', initialize);
})(window);

// <<< MODULE_END: pro/profile-ui.js >>>


// <<< MODULE_START: pro/tier-ui.js >>>
// Cosmetic Free/Pro styling. Sets <html data-tier="pro|free"> (and data-expiring)
// from the server's Pro status, and draws the sidebar tier card. This never grants
// access to anything: every Pro feature is still checked on the server.
(function (global) {
    'use strict';
    const KEY = 'taskitator_tier_v1';
    const FRESH_MS = 15 * 60 * 1000;
    const WARN_DAYS = 7;
    const root = document.documentElement;
    let state = { tier: 'free', days: null, until: null, credits: null };

    const userId = () => global.Clerk?.user?.id || '';
    function readCache() {
        try {
            const c = JSON.parse(localStorage.getItem(KEY));
            return c && typeof c === 'object' ? c : null;
        } catch { return null; }
    }
    function fromStatus(data) {
        const active = data?.isPro === true && data.status === 'active' &&
            (data.expires_at === null || Number(data.expires_at) > Date.now());
        const exp = data?.expires_at === null || data?.expires_at === undefined ? null : Number(data.expires_at);
        return {
            tier: active ? 'pro' : 'free',
            until: active ? exp : null,
            days: active && exp !== null ? Math.max(0, Math.ceil((exp - Date.now()) / 86400000)) : null,
            credits: active && data.credits ? data.credits : null
        };
    }
    function el(tag, text, cls) {
        const n = document.createElement(tag);
        if (text !== undefined) n.textContent = text;
        if (cls) n.className = cls;
        return n;
    }
    function renderCard() {
        const drawer = document.getElementById('sidebarDrawer');
        if (!drawer) return;
        let card = drawer.querySelector('.tier-card');
        if (!card) { card = el('a', undefined, 'tier-card'); drawer.appendChild(card); }
        const pro = state.tier === 'pro';
        card.className = 'tier-card ' + (pro ? 'is-pro' : 'is-free');
        card.replaceChildren();
        if (pro) {
            card.href = 'settings.html#ai';
            {const t = el('strong'); if (window.TaskitatorIcons) t.insertAdjacentHTML('afterbegin', window.TaskitatorIcons.icon('star') + ' '); t.append(document.createTextNode('Taskitator Pro')); card.append(t);}
            card.append(el('span', state.until === null ? 'Lifetime license' : 'Valid through ' + (window.TaskitatorI18n?.date(state.until) ?? new Date(state.until).toLocaleDateString())));
            const c = state.credits;
            if (c && c.daily_limit > 0) {
                card.append(el('span', ' \u00B7 ' + c.daily_remaining + ' of ' + c.daily_limit + ' AI credits left today'));
                const bar = el('div', undefined, 'tier-bar'), fill = el('i');
                bar.append(fill); card.append(bar);
                requestAnimationFrame(() => { fill.style.width = Math.round((c.daily_remaining / c.daily_limit) * 100) + '%'; });
            }
        } else {
            card.href = 'legal.html?view=compare';
            {const t = el('strong'); if (window.TaskitatorIcons) t.insertAdjacentHTML('afterbegin', window.TaskitatorIcons.icon('star') + ' '); t.append(document.createTextNode('Upgrade to Pro')); card.append(t);}
            card.append(el('span', 'Batch reviews and more AI credits.'));
        }
    }
    function apply() {
        root.dataset.tier = state.tier;
        const expiring = state.tier === 'pro' && state.days !== null && state.days <= WARN_DAYS;
        if (expiring) root.dataset.expiring = '1'; else delete root.dataset.expiring;
        document.querySelectorAll('.tier-chip').forEach(c => { c.dataset.days = String(state.days ?? ''); });
        renderCard();
    }
    function handle(data) {
        state = fromStatus(data);
        try {
            localStorage.setItem(KEY, JSON.stringify({
                u: userId(), t: Date.now(), tier: state.tier, exp: state.until, credits: state.credits
            }));
        } catch {}
        apply();
    }
    function restore() {
        const c = readCache();
        if (c && c.tier === 'pro' && (c.exp === null || Number(c.exp) > Date.now())) {
            state = fromStatus({ isPro: true, status: 'active', expires_at: c.exp, credits: c.credits });
        }
    }
    async function refresh(force) {
        const client = global.TaskitatorPro;
        if (!client || !global.Clerk?.session) return;
        const c = readCache();
        if (!force && c && c.u === userId() && Date.now() - c.t < FRESH_MS) return;
        try { await client.getStatus(); } catch { /* keep the last known look */ }
    }

    global.addEventListener('taskitator-pro-status', e => handle(e.detail));
    global.addEventListener('taskitator-auth-ready', () => {
        const c = readCache();
        if (c && c.u && c.u !== userId()) {   // different account: drop the old look
            try { localStorage.removeItem(KEY); } catch {}
            state = { tier: 'free', days: null, until: null, credits: null };
            apply();
        }
        refresh(false);
    });
    global.TaskitatorTier = { get: () => ({ ...state }), refresh: () => refresh(true) };

    restore();
    root.dataset.tier = state.tier;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply);
    else apply();
})(window);
// <<< MODULE_END: pro/tier-ui.js >>>

// <<< MODULE_START: contact.js >>>
// Any [data-contact-email] button: copy the address (always works) and open the mail app via mailto.
(function (global) {
    async function copy(text) {
        try { await navigator.clipboard.writeText(text); return true; } catch {}
        try {
            const ta = document.createElement('textarea');
            ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
            document.body.appendChild(ta); ta.select();
            const ok = document.execCommand('copy'); ta.remove(); return ok;
        } catch { return false; }
    }
    document.addEventListener('click', async (e) => {
        const btn = e.target.closest?.('[data-contact-email]');
        if (!btn) return;
        e.preventDefault();
        const email = btn.getAttribute('data-contact-email');
        const subject = btn.getAttribute('data-contact-subject') || 'Taskitator';
        const copied = await copy(email);
        const a = document.createElement('a');
        a.href = 'mailto:' + email + '?subject=' + encodeURIComponent(subject);
        a.rel = 'noopener';
        document.body.appendChild(a); a.click(); a.remove();
        global.TaskitatorNotify?.(copied ? `Email copied: ${email}` : `Contact: ${email}`);
    });
})(window);
// <<< MODULE_END: contact.js >>>
