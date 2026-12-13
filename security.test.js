// ============================================================================
// Taskitator Consolidated Security & Worker Test Suite (security.test.js)
// Combines: tests/security.test.js, pro/security-fixes.test.js,
// pro/security-worker-fixture.js, and pro/keyo-test-fixture.js.
// ============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { TaskitatorSync, evaluateStatus, sha256, RECOVERY_MS } from './worker.js';
import { KEYO_DEFAULTS, POLICY, periods, newOperation, PLAN_PREFIX, ledgerFor, planOf, nextPlanState } from './pro-backend.js';

// Test-only signing keys; never imported by the deployed Worker.
const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
const testPublicKey=await crypto.subtle.exportKey('jwk',pair.publicKey);
const testEnv={KEYO_PUBLIC_JWK:JSON.stringify(testPublicKey)};
async function signedToken(accountId,overrides={},header={alg:'ES256',typ:'KEYO'}) {
    const now=Date.now();
    const payload={v:1,projectId:KEYO_DEFAULTS.projectId,accountId,keyId:'test-key',bindingId:'test-binding-'+accountId,
        tier:'PRO',expiresAt:now+30*86400000,issuedAt:now,validUntil:now+86400000,parameters:{d_allow:45,m_allow:1000},...overrides};
    const b64=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
    const input=b64(header)+'.'+b64(payload);
    const sig=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,new TextEncoder().encode(input));
    return input+'.'+Buffer.from(sig).toString('base64url');
}
async function activeLicense(accountId,overrides={}) {
    const token=await signedToken(accountId,overrides);
    const p=JSON.parse(Buffer.from(token.split('.')[1],'base64url'));
    return {account_id:accountId,status:'active',tier:'pro',signed_token:token,expires_at:p.expiresAt,
        valid_until:p.validUntil,keyo_version:1,last_verified_at:Date.now(),use_byok:false,
        allowance_version:2,hosted_allowance:{daily:p.parameters?.d_allow,monthly:p.parameters?.m_allow},
        credits_daily_limit:p.parameters?.d_allow,credits_monthly_limit:p.parameters?.m_allow};
}


// Real RSA signatures exercise Web Crypto; only provider HTTP and DO storage
// are substituted. This never contacts the user's deployed service.
const keys = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const der = await crypto.subtle.exportKey('spki', keys.publicKey);
const publicKey = '-----BEGIN PUBLIC KEY-----\n' + Buffer.from(der).toString('base64') + '\n-----END PUBLIC KEY-----';
const origin = 'https://taskitator.mazendev.com';
const issuer = 'https://example.clerk.accounts.dev';
const encoded = value => Buffer.from(JSON.stringify(value)).toString('base64url');
async function jwt(user = 'user_A', overrides = {}, header = {}) {
    const now = Math.floor(Date.now() / 1000);
    const data = encoded({ alg: 'RS256', typ: 'JWT', ...header }) + '.' + encoded({
        iss: issuer, sub: user, sid: 'sess_' + user.slice(5), azp: origin, iat: now, nbf: now - 1, exp: now + 60, ...overrides });
    return data + '.' + Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keys.privateKey, new TextEncoder().encode(data))).toString('base64url');
}
class Store {
    map = new Map(); tail = Promise.resolve();
    alarm = null;
    async getAlarm() { return this.alarm; }
    async setAlarm(value) { this.alarm = value; }
    async list({prefix='',limit=1000,startAfter}={}) {
        return new Map([...this.map].filter(([key])=>key.startsWith(prefix) && (!startAfter || key>startAfter))
            .sort(([a],[b])=>a<b?-1:a>b?1:0).slice(0,limit).map(([key,value])=>[key,structuredClone(value)]));
    }
    async get(key) { return Array.isArray(key) ? new Map(key.map(k => [k, structuredClone(this.map.get(k))])) : structuredClone(this.map.get(key)); }
    async put(key, value) { if (typeof key === 'object') for (const [k,v] of Object.entries(key)) this.map.set(k, structuredClone(v)); else this.map.set(key, structuredClone(value)); }
    async delete(key) { for (const k of Array.isArray(key) ? key : [key]) this.map.delete(k); }
    async transaction(fn) {
        const run = async () => {
            const before = structuredClone(this.map);
            try { return await fn(this); } catch (err) { this.map = before; throw err; }
        };
        const result = this.tail.then(run, run); this.tail = result.catch(() => {}); return result;
    }
}
function fixture() {
    const storage = new Store(), kv = new Map();
    const env = { CLERK_JWT_KEY: publicKey, CLERK_SECRET_KEY: 'test-only', CLERK_ISSUER: issuer,
        ALLOWED_ORIGINS: origin, LEGACY_MIGRATION_OWNERS: '{"rd":"rd@example.com"}',
        LEGACY_MIGRATION_UNTIL: new Date(Date.now() + 86400000).toISOString(),
        TASKITATOR_KV: {
            put: async (key,value) => {kv.set(key,JSON.parse(value));},
            get: async key => {if(kv.get(key)==='__invalid_json__')throw new SyntaxError('corrupt');return structuredClone(kv.get(key) || null);},
            delete: async key => {kv.delete(key);},
            list: async ({prefix='',limit=1000,cursor}={}) => {
                const keys=[...kv.keys()].filter(key=>key.startsWith(prefix) && (!cursor || key>cursor)).sort();
                return {keys:keys.slice(0,limit).map(name=>({name})),list_complete:keys.length<=limit,cursor:keys.length>limit?keys[limit-1]:undefined};
            }
        } };
    const service = new TaskitatorSync({ storage }, env);
    let verificationOverrides = {};
    let revoked = false, verificationStatus='complete', deleteFailure=false, googleToken=null, providerStatus=200;
    let openaiResponse={model:'gpt-6-luna',status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'Hello from ChatGPT'}]}],usage:{input_tokens:12,output_tokens:4}};
    let claudeResponse={model:'claude-haiku-5-5',stop_reason:'end_turn',content:[{type:'text',text:'Hello from Claude'}],usage:{input_tokens:12,output_tokens:4}};
    const providerCalls=[],countCalls=[];let countStatus=200,countTokens=12;
    const deletedUsers=new Set(),sessionOwners=new Map();
    globalThis.fetch = async (url,options={}) => {
        // Free personal-key metering counts input tokens first; tracked separately from generations.
        if(String(url).endsWith('/count_tokens')||String(url).endsWith(':countTokens')||String(url).endsWith('/responses/input_tokens')){
            countCalls.push({url:String(url),options});
            if(countStatus!==200)return Response.json({error:{message:'count failed'}},{status:countStatus});
            return Response.json(String(url).endsWith(':countTokens')?{totalTokens:countTokens}:{input_tokens:countTokens});
        }
        if(String(url).startsWith('https://api.openai.com/v1/')){
            providerCalls.push({url:String(url),options});
            if(providerStatus!==200)return Response.json({error:{message:'provider diagnostic secret'}},{status:providerStatus});
            if(String(url).includes('/models/'))return Response.json({id:'gpt-6-luna',object:'model'});
            return Response.json(typeof openaiResponse==='function'?await openaiResponse(options):openaiResponse);
        }
        if(String(url).startsWith('https://api.anthropic.com/v1/')){
            providerCalls.push({url:String(url),options});
            if(providerStatus!==200)return Response.json({error:{message:'provider diagnostic secret'}},{status:providerStatus});
            if(String(url).includes('/models/'))return Response.json({id:'claude-haiku-5-5',type:'model'});
            const reply=typeof claudeResponse==='function'?await claudeResponse(options):claudeResponse;
            // Real Claude responses always report usage; tests opt out explicitly with usage:null.
            return Response.json(reply && !('usage' in reply)?{...reply,usage:{input_tokens:12,output_tokens:4}}:reply);
        }
        if(String(url).startsWith('https://generativelanguage.googleapis.com/')) {
            providerCalls.push({url:String(url),options});
            return providerStatus===200?Response.json(String(url).includes(':generateContent')?
                {candidates:[{content:{parts:[{text:'{"score":9,"passed":true}'}]}}],usageMetadata:{promptTokenCount:10,candidatesTokenCount:5,totalTokenCount:15}}:{name:'models/gemini-3.5-flash-lite'}):Response.json({error:{message:'provider diagnostic secret'}},{status:providerStatus});
        }
        if(String(url).includes('/reverifications/')) {
            const path = new URL(url).pathname.split('/'), now = Date.now();
            return Response.json({object:'reverification',id:path.at(-1),session_id:path[3],
                user_id:'user_'+path[3].slice(5),level:'first_factor',status:verificationStatus,
                created_at:now,first_factor_verified_at:verificationStatus==='complete'?now:null,
                second_factor_verified_at:null,updated_at:now,...verificationOverrides});
        }
        if(String(url)==='https://oauth2.googleapis.com/token')return Response.json({id_token:googleToken});
        if(String(url)==='https://www.googleapis.com/oauth2/v3/certs')return Response.json({keys:[{...await crypto.subtle.exportKey('jwk',keys.publicKey),kid:'google-key'}]});
        if(options.method==='DELETE' && String(url).includes('/users/')) {
            if(deleteFailure)return Response.json({error:'temporary'}, {status:503});
            deletedUsers.add(String(url).split('/').pop());return Response.json({deleted:true});
        }
        if (String(url).includes('/sessions/')) {
            const id = String(url).split('/').pop();
            const userId=sessionOwners.get(id)||'user_'+id.slice(5);
            return Response.json({ status: revoked || deletedUsers.has(userId) ? 'revoked' : 'active', user_id:userId });
        }
        if (String(url).endsWith('/users/user_A')) return Response.json({ primary_email_address_id: 'email1',
            email_addresses: [{ id: 'email1', email_address: 'rd@example.com', verification: { status: 'verified' } }],
            external_accounts:[{provider:'oauth_google',provider_user_id:'google_A',verification:{status:'verified'}}] });
        return Response.json({ primary_email_address_id: 'email2',
            email_addresses: [{ id: 'email2', email_address: 'other@example.com', verification: { status: 'verified' } }] });
    };
    async function call(path, token, method = 'GET', body, extra = {}) {
        const res = await service.fetch(new Request('https://worker.test' + path, { method,
            headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), Origin: origin,
                'Content-Type': 'application/json', 'CF-Connecting-IP': '127.0.0.1', ...extra },
            ...(body ? { body: JSON.stringify(body) } : {}) }));
        return { status: res.status, body: await res.json() };
    }
    return { storage, kv, env, service, call, deletedUsers, sessionOwners, revoke: () => { revoked = true; },
        setVerificationResponse:value=>{verificationOverrides=value},
        setVerificationStatus:value=>{verificationStatus=value},setDeleteFailure:value=>{deleteFailure=value},
        setGoogleToken:value=>{googleToken=value},providerCalls,countCalls,setCountStatus:value=>{countStatus=value},setCountTokens:value=>{countTokens=value},setProviderStatus:value=>{providerStatus=value},setOpenAIResponse:value=>{openaiResponse=value},setClaudeResponse:value=>{claudeResponse=value} };
}
async function create(f, user = 'user_A') {
    const token = await jwt(user);
    const result = await f.call('/auth/account', token, 'POST', { mode: 'create' });
    assert.equal(result.status, 200);
    return { token, user: result.body.account.user };
}

function enableVault(f) {
    f.env.API_VAULT_KEYS=JSON.stringify({v1:Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64')});
    f.env.API_VAULT_ACTIVE_KEY_ID='v1';
}
let keyChallenge=0;
async function keyProof(f,a,action,stage_id=null,provider='gemini') {
    const start=await f.call('/auth/verification/start',a.token,'POST',{method:'password',action,stage_id,provider});
    assert.equal(start.status,200,JSON.stringify(start.body));
    const token=await jwt('user_A',{taskitator_reverification_id:'rv_key_'+(++keyChallenge),fva:[0,-1]});
    const verification_id=start.body.verification_id;
    assert.equal((await f.call('/auth/verification/password',token,'POST',{verification_id,action})).status,200);
    return {verification_id,stage_id,provider};
}
async function saveKey(f,a,key='AIza-test-secret-123456789',provider='gemini') {
    const body=await keyProof(f,a,'api-key-save',null,provider);
    const result=await f.call('/ai/keys',a.token,'POST',{...body,key});
    assert.equal(result.status,200,JSON.stringify(result.body));return result;
}
test('Claude and Gemini retain separate encrypted keys and provider selection persists without exposing either key',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);
    assert.equal((await f.call('/ai/provider',a.token,'POST',{provider:'claude'})).status,409);
    await saveKey(f,a);await saveKey(f,a,'sk-ant-claude-secret-123456','claude');
    const state=(await f.call('/ai/keys?provider=claude',a.token)).body;
    assert.equal(state.provider,'claude');assert.equal(state.providers.gemini.saved,true);assert.equal(state.providers.claude.saved,true);
    assert.equal(state.selected_provider,'gemini');assert.equal(JSON.stringify([...f.storage.map]).includes('sk-ant-claude-secret'),false);
    assert.equal((await f.call('/ai/provider',a.token,'POST',{provider:'claude'})).body.selected_provider,'claude');
    assert.equal((await f.call('/ai/keys',a.token)).body.selected_provider,'claude');
    assert.equal((await f.call('/ai/provider',a.token,'POST',{provider:'gemini'})).body.providers.claude.saved,true);
    assert.equal((await f.call('/ai/keys?provider=other',a.token)).status,400);
});
test('Claude save and connection checks use only zero-generation model metadata with header authentication',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a,'sk-ant-test-no-generation','claude');
    const test=await f.call('/ai/keys/test',a.token,'POST',{provider:'claude'});assert.equal(test.status,200);assert.equal(test.body.generated_tokens,0);
    assert.equal(f.providerCalls.length,2);
    for(const call of f.providerCalls){assert.equal(call.url,'https://api.anthropic.com/v1/models/claude-haiku-5-5');assert.equal(call.options.method,undefined);assert.equal(call.options.body,undefined);assert.equal(call.options.headers['x-api-key'],'sk-ant-test-no-generation');}
});
test('provider-bound proofs cannot reveal, replace or remove the other provider key',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a);await saveKey(f,a,'sk-ant-private-123456','claude');
    const reveal=await keyProof(f,a,'api-key-reveal',null,'claude');
    assert.equal((await f.call('/ai/keys/reveal',a.token,'POST',{...reveal,provider:'gemini'})).status,403);
    assert.equal((await f.call('/ai/keys/reveal',a.token,'POST',reveal)).body.key,'sk-ant-private-123456');
    const remove=await keyProof(f,a,'api-key-delete',null,'claude');
    assert.equal((await f.call('/ai/keys',a.token,'DELETE',{...remove,provider:'gemini'})).status,403);
    assert.equal((await f.call('/ai/keys',a.token,'DELETE',remove)).body.providers.gemini.saved,true);
    assert.equal((await f.call('/ai/keys',a.token)).body.providers.claude.saved,false);
});
test('provider ciphertext substitution fails authentication even for the same owner',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a);
    const identity={userId:'user_A'},record=await f.storage.get(await f.service.vault.recordKey(identity));
    await assert.rejects(()=>f.service.vault.unseal(identity,record,'claude'));
    await assert.rejects(()=>f.service.vault.unseal(identity,{...record,provider:'claude'},'claude'));
});
test('Claude chat uses only its saved key, allowed model and Messages API, and never silently falls back',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a);await saveKey(f,a,'sk-ant-cl-key-1234','claude');
    await f.call('/ai/provider',a.token,'POST',{provider:'claude'});
    const payload={contents:[{role:'user',parts:[{text:'Hello'}]}],generationConfig:{temperature:0.2}};
    const request={provider:'claude',model:'claude-haiku-5-5',payload};
    const result=await f.call('/ai/generate',a.token,'POST',request);assert.equal(result.status,200);assert.equal(result.body.candidates[0].content.parts[0].text,'Hello from Claude');
    const call=f.providerCalls.at(-1),body=JSON.parse(call.options.body);assert.equal(call.url,'https://api.anthropic.com/v1/messages');assert.equal(call.options.headers['x-api-key'],'sk-ant-cl-key-1234');
    assert.equal(body.temperature,undefined);assert.deepEqual(body.thinking,{type:'disabled'});assert.equal(body.output_config.effort,'low');assert.equal(body.model,'claude-haiku-5-5');assert.equal(body.messages[0].content[0].text,'Hello');
    assert.equal((await f.call('/ai/generate',a.token,'POST',{...request,model:'claude-sonnet-5-5'})).status,400);
    assert.equal((await f.call('/ai/generate',a.token,'POST',{model:'gemini-3.5-flash-lite',payload})).status,409);
    f.setProviderStatus(529);const count=f.providerCalls.length;
    assert.equal((await f.call('/ai/generate',a.token,'POST',request)).status,503);assert.equal(f.providerCalls.length,count+1);
});
test('Gemini incomplete output is rejected before any tool action or audit approval is returned',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a);
    const previousFetch=globalThis.fetch;
    globalThis.fetch=async(url,options)=>String(url).includes(':generateContent')?Response.json({candidates:[{finishReason:'MAX_TOKENS',content:{parts:[{functionCall:{name:'trash_task',args:{id:'x'}}}]}}]}):previousFetch(url,options);
    const result=await f.call('/ai/generate',a.token,'POST',{model:'gemini-3.5-flash-lite',payload:{contents:[{parts:[{text:'Test'}]}]}});
    assert.equal(result.status,502);assert.equal(result.body.candidates,undefined);
});
test('Claude preserves audit image/PDF parts and uses strict output schemas; invalid results never approve',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a,'sk-ant-for-audit-1234','claude');await f.call('/ai/provider',a.token,'POST',{provider:'claude'});
    const payload={taskitatorFormat:'proof',contents:[{parts:[{text:'Review evidence'},{inline_data:{mime_type:'image/png',data:'aGVsbG8='}},{inline_data:{mime_type:'application/pdf',data:'cGRm'}}]}],generationConfig:{responseMimeType:'application/json'}};
    const request={provider:'claude',model:'claude-haiku-5-5',payload};
    f.setClaudeResponse({stop_reason:'end_turn',content:[{type:'text',text:'{"verdict":"approved","confidence":0.9,"critique":"Evidence matches"}'}]});
    assert.equal((await f.call('/ai/generate',a.token,'POST',request)).status,200);
    const body=JSON.parse(f.providerCalls.at(-1).options.body);assert.equal(body.messages[0].content[1].type,'image');assert.equal(body.messages[0].content[2].type,'document');assert.equal(body.output_config.format.schema.additionalProperties,false);
    for(const raw of [null,{verdict:'approved'}, {verdict:'approved',confidence:2,critique:'bad'}]){
        f.setClaudeResponse({stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify(raw)}]});assert.equal((await f.call('/ai/generate',a.token,'POST',request)).status,502);
    }
    f.setClaudeResponse({stop_reason:'refusal',content:[{type:'text',text:'No'}]});assert.equal((await f.call('/ai/generate',a.token,'POST',request)).status,422);
    f.setClaudeResponse({stop_reason:'max_tokens',content:[{type:'text',text:'partial'}]});assert.equal((await f.call('/ai/generate',a.token,'POST',request)).status,502);
    payload.contents[0].parts=[{inlineData:{mimeType:'image/heic',data:'aGVsbG8='}}];const count=f.providerCalls.length;
    assert.equal((await f.call('/ai/generate',a.token,'POST',request)).status,415);assert.equal(f.providerCalls.length,count);
});
test('Claude tool identifiers round-trip across real adapter calls and locked tasks remain client-owned',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a,'sk-ant-for-tools-1234','claude');await f.call('/ai/provider',a.token,'POST',{provider:'claude'});
    const payload={contents:[{role:'user',parts:[{text:'List tasks'}]}],tools:[{functionDeclarations:[{name:'get_tasks',parameters:{type:'OBJECT',properties:{}}}]}]};
    const request={provider:'claude',model:'claude-haiku-5-5',payload};
    f.setClaudeResponse({stop_reason:'tool_use',content:[{type:'tool_use',id:'toolu_real_123',name:'get_tasks',input:{}}]});
    const answer=await f.call('/ai/generate',a.token,'POST',request);assert.equal(answer.status,200);
    const part=answer.body.candidates[0].content.parts[0];assert.equal(part.functionCall.id,'toolu_real_123');
    payload.contents.push({role:'model',parts:[part]},{role:'user',parts:[{functionResponse:{id:'toolu_real_123',name:'get_tasks',response:{tasks:[]}}}]});
    f.setClaudeResponse({stop_reason:'end_turn',content:[{type:'text',text:'No tasks'}]});assert.equal((await f.call('/ai/generate',a.token,'POST',request)).status,200);
    const forwarded=JSON.parse(f.providerCalls.at(-1).options.body);assert.equal(forwarded.tools[0].input_schema.type,'object');assert.equal(forwarded.messages[2].content[0].tool_use_id,'toolu_real_123');
    payload.contents[2].parts[0].functionResponse.id='toolu_wrong';assert.equal((await f.call('/ai/generate',a.token,'POST',request)).status,400);
});
test('an AI provider/key change while Claude is running rejects its result instead of applying it',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a);await saveKey(f,a,'sk-ant-inflight-1234','claude');await f.call('/ai/provider',a.token,'POST',{provider:'claude'});
    let release,started;const didStart=new Promise(resolve=>{started=resolve;});const blocked=new Promise(resolve=>{release=resolve;});
    f.setClaudeResponse(async()=>{started();await blocked;return {stop_reason:'end_turn',content:[{type:'text',text:'Old answer'}]};});
    const running=f.call('/ai/generate',a.token,'POST',{provider:'claude',model:'claude-haiku-5-5',payload:{contents:[{parts:[{text:'Test'}]}]}});
    await didStart;await f.call('/ai/provider',a.token,'POST',{provider:'gemini'});release();assert.equal((await running).status,409);
});
test('concurrent generation limits are shared across providers and released after a provider change',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a);await saveKey(f,a,'sk-ant-concurrent-1234','claude');await f.call('/ai/provider',a.token,'POST',{provider:'claude'});
    let release,notify,count=0;const blocked=new Promise(resolve=>{release=resolve;});const started=new Promise(resolve=>{notify=resolve;});
    f.setClaudeResponse(async()=>{if(++count===2)notify();await blocked;return {stop_reason:'end_turn',content:[{type:'text',text:'Done'}]};});
    const payload={contents:[{parts:[{text:'Test'}]}]},request={provider:'claude',model:'claude-haiku-5-5',payload};
    const one=f.call('/ai/generate',a.token,'POST',request),two=f.call('/ai/generate',a.token,'POST',request);await started;
    assert.equal((await f.call('/ai/generate',a.token,'POST',request)).status,429);
    await f.call('/ai/provider',a.token,'POST',{provider:'gemini'});
    const gemini={model:'gemini-3.5-flash-lite',payload};assert.equal((await f.call('/ai/generate',a.token,'POST',gemini)).status,429);
    release();assert.deepEqual((await Promise.all([one,two])).map(result=>result.status),[409,409]);
    assert.equal((await f.call('/ai/generate',a.token,'POST',gemini)).status,200);
});
test('Phase 2 encrypted Claude archives recover into protected pending keys without changing active Gemini',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);
    const identity={userId:'user_A'},prefix='vault:'+await f.service.vault.prefix(identity)+':claude-archive';
    await f.storage.put(prefix,await f.service.vault.seal(identity,'sk-ant-phase2-archive-1234','active','claude'));
    const result=(await f.call('/ai/keys?provider=claude',a.token)).body;assert.equal(result.pending.length,1);assert.equal(result.saved,false);assert.equal(result.selected_provider,'gemini');assert.equal(await f.storage.get(prefix),undefined);
    assert.equal((await f.call('/ai/keys',a.token,'POST',await keyProof(f,a,'api-key-save',result.pending[0].id,'claude'))).body.providers.claude.saved,true);
});

test('vault fails closed without encryption setup and phone tokens cannot access any AI endpoint',async()=>{
    const f=fixture(),a=await create(f);
    assert.equal((await f.call('/ai/keys',a.token)).body.ready,false);
    assert.equal((await f.call('/auth/verification/start',a.token,'POST',{method:'password',action:'api-key-save'})).status,503);
    const phone=(await f.call('/auth/phone',a.token,'POST')).body.token;
    for(const path of ['/ai/keys','/ai/generate','/ai/keys/reveal','/ai/keys/stage'])assert.equal((await f.call(path,phone,'POST',{})).status,403);
});
test('vault stores AES-GCM ciphertext, keeps sync key-free, and requires a one-use action proof for reveal',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);const key='AIza-test-secret-123456789';
    const saved=await saveKey(f,a,key);assert.equal(saved.body.suffix,key.slice(-4));assert.equal(saved.body.test.generated_tokens,0);
    assert.equal(JSON.stringify([...f.storage.map]).includes(key),false);
    assert.equal(f.providerCalls[0].options.method,undefined);assert.equal(f.providerCalls[0].url.includes(key),false);
    assert.equal((await f.call('/ai/keys/reveal',a.token,'POST',{})).status,403);
    const proof=await keyProof(f,a,'api-key-reveal');
    assert.equal((await f.call('/ai/keys/reveal',a.token,'POST',proof)).body.key,key);
    assert.equal((await f.call('/ai/keys/reveal',a.token,'POST',proof)).status,403);
    const snapshot={tasks:[],settings:{gemini_api_key:'overwrite-attempt',claude_api_key:'other',day_start_hour:2},base_version:0,mutation_id:'vault-sync-one'};
    assert.equal((await f.call('/sync/push',a.token,'POST',snapshot)).status,200);
    const pulled=await f.call('/sync/pull',a.token);assert.equal(pulled.body.settings.gemini_api_key,undefined);
    assert.equal(pulled.body.settings.claude_api_key,undefined);
    assert.equal((await f.call('/ai/keys/reveal',a.token,'POST',await keyProof(f,a,'api-key-reveal'))).body.key,key);
});
test('key actions bind to owner, session, action and current saved revision',async()=>{
    const f=fixture(),a=await create(f),b=await create(f,'user_B');enableVault(f);await saveKey(f,a);
    const reveal=await keyProof(f,a,'api-key-reveal');
    assert.equal((await f.call('/ai/keys',a.token,'DELETE',reveal)).status,403);
    assert.equal((await f.call('/ai/keys/reveal',b.token,'POST',reveal)).status,403);
    const row='action-proof:'+await sha256(reveal.verification_id),record=await f.storage.get(row);
    await f.storage.put(row,{...record,sessionId:'sess_other'});
    assert.equal((await f.call('/ai/keys/reveal',a.token,'POST',reveal)).status,403);
    await f.storage.put(row,record);await saveKey(f,a,'AIza-different-key-987654321');
    assert.equal((await f.call('/ai/keys/reveal',a.token,'POST',reveal)).status,403);
    assert.equal((await f.call('/auth/verification/start',await jwt('user_A',{act:{sub:'admin'}}),'POST',{method:'password',action:'api-key-save'})).status,403);
});
test('browser recovery is encrypted and inactive until a verified selection; deletion cannot be undone by sync',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);
    const recovered='AIza-browser-recovered-key-1234';
    const staged=await f.call('/ai/keys/stage',a.token,'POST',{keys:[recovered]});
    assert.equal(staged.body.saved,false);assert.equal(staged.body.pending.length,1);
    assert.equal(JSON.stringify([...f.storage.map]).includes(recovered),false);
    const id=staged.body.pending[0].id;
    assert.equal((await f.call('/ai/keys',a.token,'POST',{stage_id:id})).status,403);
    const selected=await f.call('/ai/keys',a.token,'POST',await keyProof(f,a,'api-key-save',id));assert.equal(selected.status,200);assert.equal(selected.body.pending.length,0);
    assert.equal((await f.call('/ai/keys',a.token,'DELETE',await keyProof(f,a,'api-key-delete'))).body.saved,false);
    await f.call('/sync/push',a.token,'POST',{tasks:[],settings:{gemini_api_key:recovered},base_version:0,mutation_id:'do-not-restore'});
    assert.equal((await f.call('/ai/keys',a.token)).body.saved,false);
});
test('pending password verification cannot save or cause provider key checks; invalid keys keep the old key',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a);
    const started=(await f.call('/auth/verification/start',a.token,'POST',{method:'password',action:'api-key-save'})).body;
    const count=f.providerCalls.length;
    assert.equal((await f.call('/ai/keys',a.token,'POST',{verification_id:started.verification_id,key:'another-key-1234'})).status,403);
    assert.equal(f.providerCalls.length,count);
    f.setProviderStatus(403);
    assert.equal((await f.call('/ai/keys',a.token,'POST',{...await keyProof(f,a,'api-key-save'),key:'wrong-key-1234'})).status,400);
    f.setProviderStatus(200);
    assert.equal((await f.call('/ai/keys/reveal',a.token,'POST',await keyProof(f,a,'api-key-reveal'))).body.key,'AIza-test-secret-123456789');
});
test('gateway sends keys only in provider headers, preserves payloads, rejects unsafe models/files and isolates users',async()=>{
    const f=fixture(),a=await create(f),b=await create(f,'user_B');enableVault(f);await saveKey(f,a);
    const payload={contents:[{role:'user',parts:[{text:'Review task'}]}],tools:[{functionDeclarations:[{name:'get_tasks',parameters:{type:'OBJECT'}}]}],generationConfig:{temperature:0.2}};
    const result=await f.call('/ai/generate',a.token,'POST',{model:'gemini-3.5-flash-lite',payload});assert.equal(result.status,200);assert.ok(result.body.candidates);
    const call=f.providerCalls.at(-1);assert.equal(call.options.headers['x-goog-api-key'],'AIza-test-secret-123456789');assert.equal(call.url.includes('key='),false);
    const forwarded=JSON.parse(call.options.body);assert.deepEqual(forwarded.contents,payload.contents);assert.deepEqual(forwarded.tools,payload.tools);assert.equal(forwarded.generationConfig.candidateCount,1);
    assert.equal((await f.call('/ai/generate',b.token,'POST',{model:'gemini-3.5-flash-lite',payload})).status,404);
    assert.equal((await f.call('/ai/generate',a.token,'POST',{model:'unrestricted-costly-model',payload})).status,400);
    assert.equal((await f.call('/ai/generate',a.token,'POST',{model:'gemini-3.5-flash-lite',payload:{contents:[{parts:[{fileData:{fileUri:'https://private.test'}}]}]}})).status,400);
    assert.equal((await f.call('/ai/generate',a.token,'POST',{model:'gemini-3.5-flash-lite',payload:{...payload,generationConfig:{maxOutputTokens:999999}}})).status,400);
    f.setProviderStatus(429);const limited=await f.call('/ai/generate',a.token,'POST',{model:'gemini-3.1-flash-lite',payload});assert.equal(limited.status,429);assert.equal(JSON.stringify(limited.body).includes('diagnostic'),false);
});
test('ciphertext tampering, cross-user ciphertext swapping and lost key versions fail closed; retained versions work',async()=>{
    const f=fixture(),a=await create(f),b=await create(f,'user_B');enableVault(f);await saveKey(f,a);
    const aid={userId:'user_A'},bid={userId:'user_B'},name=await f.service.vault.recordKey(aid),original=await f.storage.get(name);
    const swapped=await f.service.vault.recordKey(bid);await f.storage.put(swapped,original);
    await assert.rejects(()=>f.service.vault.unseal(bid,original));
    await assert.rejects(()=>f.service.vault.unseal(aid,{...original,version:'f'.repeat(64)}));
    const old=JSON.parse(f.env.API_VAULT_KEYS);f.env.API_VAULT_KEYS=JSON.stringify({...old,v2:Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64')});f.env.API_VAULT_ACTIVE_KEY_ID='v2';
    assert.equal(await f.service.vault.unseal(aid,original),'AIza-test-secret-123456789');
    delete old.v1;f.env.API_VAULT_KEYS=JSON.stringify({v2:JSON.parse(f.env.API_VAULT_KEYS).v2});
    await assert.rejects(()=>f.service.vault.unseal(aid,original));assert.deepEqual(await f.storage.get(name),original);
});
test('legacy cloud keys migrate without changing tasks or sync revision and historical copies are scrubbed after encryption',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);
    const metaKey='account:'+encodeURIComponent(a.user),meta=await f.storage.get(metaKey);
    const raw={tasks:[{id:'keep-me',status:'active'}],settings:{gemini_api_key:'AIza-legacy-cloud-12345',day_start_hour:2},updated_at:'2026-01-01T00:00:00Z'};
    meta.has_snapshot=true;meta.chunks=1;meta.version=7;meta.legacy_disabled=true;
    await f.storage.put('snapshot:'+encodeURIComponent(a.user)+':0',JSON.stringify(raw));await f.storage.put(metaKey,meta);
    const pulled=await f.call('/sync/pull',a.token);assert.equal(pulled.body.version,7);assert.deepEqual(pulled.body.tasks,raw.tasks);assert.equal(pulled.body.settings.gemini_api_key,undefined);
    assert.equal((await f.call('/ai/keys',a.token)).body.saved,true);assert.equal(JSON.stringify([...f.storage.map]).includes('AIza-legacy-cloud-12345'),false);
    f.kv.set('user_data:history',{username:a.user,...raw});f.kv.set('user_data:other',{username:'other',...raw});
    await f.service.vault.cleanupLegacy();assert.equal(f.kv.get('user_data:history').settings.gemini_api_key,undefined);assert.equal(f.kv.get('user_data:other').settings.gemini_api_key,'AIza-legacy-cloud-12345');
});
test('an old invalid placeholder is recovered without blocking account access or becoming active',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);
    const key='account:'+encodeURIComponent(a.user),meta=await f.storage.get(key);
    meta.has_snapshot=true;meta.chunks=1;await f.storage.put(key,meta);
    await f.storage.put('snapshot:'+encodeURIComponent(a.user)+':0',JSON.stringify({tasks:[{id:'preserved'}],settings:{gemini_api_key:'test'}}));
    assert.equal((await f.call('/auth/me',a.token)).status,200);
    const state=await f.call('/ai/keys',a.token);assert.equal(state.body.saved,false);assert.equal(state.body.pending.length,1);
    const id=state.body.pending[0].id;
    assert.equal((await f.call('/ai/keys',a.token,'POST',await keyProof(f,a,'api-key-save',id))).status,400);
    assert.equal((await f.call('/sync/pull',a.token)).body.tasks[0].id,'preserved');
    assert.equal((await f.call('/ai/keys/stage',a.token,'POST',{keys:['old invalid key']})).status,200);
});
test('account deletion removes all encrypted keys, recovered copies and cleanup jobs',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a);
    await saveKey(f,a,'sk-ant-delete-active-key-1234','claude');await f.call('/ai/provider',a.token,'POST',{provider:'claude'});
    await f.call('/ai/keys/stage',a.token,'POST',{keys:['AIza-staged-key-12345'],claude_keys:['sk-ant-preserved-12345']});
    const deletion=await verifiedDeletion(f,a.token);assert.equal((await f.call('/auth/account',deletion.token,'DELETE',deletion)).status,200);
    assert.equal((await f.call('/ai/generate',a.token,'POST',{})).status,410);
    for(let i=0;i<10;i++)await f.service.alarm();
    assert.equal([...f.storage.map.keys()].some(key=>key.startsWith('vault:')||key.startsWith('vault-stage:')||key.startsWith('vault-cleanup:')),false);
});

test('unknown legacy credentials cannot create accounts; auth is required', async () => {
    const f = fixture();
    assert.equal((await f.call('/sync/pull')).status, 401);
    assert.equal((await f.call('/sync/pull', 'a'.repeat(64), 'GET', null, { 'X-Taskitator-User': 'victim' })).status, 401);
    assert.equal(f.storage.map.has('account:victim'), false);
});
test('JWT checks reject expired, wrong issuer/origin, pending, forged, and wrong algorithm tokens', async () => {
    const f = fixture();
    for (const claims of [{ exp: 0 }, { iss: 'https://evil.test' }, { azp: 'https://evil.test' },
        { nbf: Math.floor(Date.now()/1000) + 100 }, { sts: 'pending' }, { sid: 'sess_X' }, { azp: undefined }]) {
        assert.equal((await f.call('/auth/me', await jwt('user_A', claims))).status, 401);
    }
    assert.equal((await f.call('/auth/me', await jwt('user_A', {}, { alg: 'HS256' }))).status, 401);
    const good = await jwt();
    const parts = good.split('.'); parts[1] = encoded({ sub: 'user_B' });
    assert.equal((await f.call('/auth/me', parts.join('.'))).status, 401);
});
test('live provider revocation rejects a previously valid unexpired JWT', async () => {
    const f = fixture(), token = await jwt();
    assert.equal((await f.call('/auth/me', token)).status, 200);
    f.revoke(); assert.equal((await f.call('/auth/me', token)).status, 401);
});
test('missing configuration fails closed', async () => {
    const f = fixture(); delete f.env.CLERK_JWT_KEY;
    assert.equal((await f.call('/auth/me', await jwt())).status, 503);
});
test('accounts are created explicitly and remain isolated despite forged username headers', async () => {
    const f = fixture(), a = await create(f), b = await create(f, 'user_B');
    const snapshot = { username: a.user, tasks: [{ id: 'private', title: 'Private', status: 'active' }],
        settings: { worker_passkey: 'leaked', session_token: 'leaked', day_start_hour: 2 },
        base_version: 0, mutation_id: 'mutation1', recurrence_schema: 1 };
    assert.equal((await f.call('/sync/push', a.token, 'POST', snapshot)).status, 200);
    const other = await f.call('/sync/pull', b.token, 'GET', null, { 'X-Taskitator-User': a.user });
    assert.equal(other.body.empty, true);
    assert.equal((await f.call('/sync/push', b.token, 'POST', snapshot)).status, 400);
    const saved = await f.call('/sync/pull', a.token);
    assert.equal(saved.body.tasks[0].title, 'Private'); assert.equal(saved.body.version, 1);
    assert.equal(saved.body.settings.worker_passkey, undefined); assert.equal(saved.body.settings.session_token, undefined);
    assert.equal((await f.call('/sync/push', a.token, 'POST', { ...snapshot, mutation_id: 'mutation2' })).status, 409);
    assert.equal((await f.call('/sync/push', a.token, 'POST', snapshot)).body.version, 1);
});
test('phone tokens can read status only, rotate, revoke, and survive browser session revocation', async () => {
    const f = fixture(), a = await create(f);
    const issued = await f.call('/auth/phone', a.token, 'POST');
    assert.match(issued.body.token, /^tkp_[a-f0-9]{64}$/);
    const phone = issued.body.token;
    assert.equal((await f.call('/?action=status&format=json', phone)).status, 200);
    for (const [path, method] of [['/sync/pull','GET'],['/sync/push','POST'],['/auth/account','POST'],['/auth/phone','POST'],['/auth/me','GET']]) {
        assert.equal((await f.call(path, phone, method)).status, 403);
    }
    assert.equal((await f.call('/auth/phone', a.token)).body.token, undefined);
    // A second token is another device: the first keeps working.
    const newPhone = (await f.call('/auth/phone', a.token, 'POST')).body.token;
    assert.equal((await f.call('/status', phone)).status, 200);
    f.revoke(); assert.equal((await f.call('/status', newPhone)).status, 200);
    // New fixture's provider state is active, but storage and phone record stay the same.
    fixture();
    assert.equal((await f.call('/auth/phone', a.token, 'DELETE')).status, 200);
    assert.equal((await f.call('/status', newPhone)).status, 401);
    assert.equal((await f.call('/status', phone)).status, 401);
});
test('several phone devices: labels, 3 free / 12 Pro, latest 9 revoked while Pro is off and restored on renewal', async () => {
    const f = fixture(), a = await create(f); Object.assign(f.env, testEnv);
    const add = async label => (await f.call('/auth/phone', a.token, 'POST', label ? { label } : undefined));
    const tokens = [];
    for (const label of ['Pixel', 'Old phone', '<b>Tablet</b>']) { const r = await add(label); assert.equal(r.status, 200); tokens.push(r.body.token); }
    assert.equal((await add('Fourth')).status, 409, 'free accounts get 3 devices');
    const listed = (await f.call('/auth/phone', a.token)).body;
    assert.deepEqual(listed.devices.map(d => [d.label, d.status]), [['Pixel', 'active'], ['Old phone', 'active'], ['bTablet/b', 'active']]);
    assert.equal(JSON.stringify(listed).includes(tokens[0]), false, 'a token is never listed');
    await f.storage.put('pro:entitlement:user_A', await activeLicense('user_A'));
    for (let i = 4; i <= 12; i++) { const r = await add('Device ' + i); assert.equal(r.status, 200); tokens.push(r.body.token); }
    assert.equal((await add('Thirteenth')).status, 409, 'Pro accounts get 12 devices');
    for (const t of tokens) assert.equal((await f.call('/status', t)).status, 200);
    // Pro ends: the first 3 stay, the latest 9 are revoked, and nothing is deleted.
    const e = await f.storage.get('pro:entitlement:user_A'); await f.storage.put('pro:entitlement:user_A', { ...e, status: 'expired' });
    const after = (await f.call('/auth/phone', a.token)).body.devices;
    assert.deepEqual(after.map(d => d.status), [...Array(3).fill('active'), ...Array(9).fill('revoked')]);
    for (const [i, t] of tokens.entries()) assert.equal((await f.call('/status', t)).status, i < 3 ? 200 : 401, 'device ' + i);
    assert.equal((await add('More')).status, 409);
    await f.storage.put('pro:entitlement:user_A', e);
    for (const t of tokens) assert.equal((await f.call('/status', t)).status, 200, 'renewal restores them');
    // One device can be removed; its token stops, the others stay.
    const gone = (await f.call('/auth/phone?device=' + after[1].id, a.token, 'DELETE')).body;
    assert.equal(gone.devices.length, 11);
    assert.equal((await f.call('/status', tokens[1])).status, 401); assert.equal((await f.call('/status', tokens[0])).status, 200);
    assert.equal((await f.call('/auth/phone?device=dev_missing', a.token, 'DELETE')).status, 404);
});
test('an account with one pre-update phone token keeps it as the device "Phone"', async () => {
    const f = fixture(), a = await create(f);
    const token = 'tkp_' + 'a'.repeat(64), digest = await sha256(token);
    const link = await f.storage.get('identity:user_A');
    await f.storage.put('phone-owner:' + encodeURIComponent(link.user), { digest, created_at: '2026-01-01T00:00:00.000Z' });
    await f.storage.put('phone:' + digest, { user: link.user, scope: 'status' });
    assert.equal((await f.call('/status', token)).status, 200);
    assert.deepEqual((await f.call('/auth/phone', a.token)).body.devices.map(d => [d.label, d.status]), [['Phone', 'active']]);
    assert.equal((await f.call('/auth/phone', a.token, 'POST', { label: 'Second' })).status, 200);
    assert.equal((await f.call('/status', token)).status, 200);
    assert.equal(await f.storage.get('phone-owner:' + encodeURIComponent(link.user)), undefined, 'migrated into the device list');
});
test('legacy migration requires correct password, owner-approved verified email, and an open deadline', async () => {
    const f = fixture(), token = await jwt();
    const legacy = await sha256('rd:OldPass!123:taskitator-client-v1');
    f.kv.set('user_reg:rd', { token_hash: legacy });
    f.kv.set('user_data:' + legacy, { username: 'rd', version: 7,
        tasks: [{ id: 'keep', title: 'Keep this task', status: 'active' }], settings: { worker_passkey: legacy } });
    assert.equal((await f.call('/auth/account', token, 'POST', { mode: 'migrate', username: 'rd', password: 'wrong' })).status, 401);
    assert.equal((await f.call('/auth/account', await jwt('user_B'), 'POST', { mode: 'migrate', username: 'rd', password: 'OldPass!123' })).status, 403);
    const linked = await f.call('/auth/account', token, 'POST', { mode: 'migrate', username: 'rd', password: 'OldPass!123' });
    assert.equal(linked.status, 200);
    const cloud = await f.call('/sync/pull', token); assert.equal(cloud.body.version, 7);
    assert.equal(cloud.body.tasks[0].title, 'Keep this task'); assert.equal(cloud.body.settings.worker_passkey, undefined);
    assert.equal((await f.call('/sync/pull', legacy, 'GET', null, { 'X-Taskitator-User': 'rd' })).status, 401);
    assert.equal((await f.storage.get('account:rd')).owner_id, 'user_A');
    assert.equal((await f.call('/auth/account', token, 'POST', { mode: 'migrate', username: 'rd', password: 'OldPass!123' })).status, 200);
});
test('migration from existing Durable Object preserves version and closes legacy access', async () => {
    const f = fixture(), token = await jwt(), legacy = await sha256('rd:a:taskitator-client-v1');
    await f.storage.put('account:rd', { user: 'rd', digest: await sha256(legacy), version: 4, has_snapshot: false, chunks: 0 });
    f.env.LEGACY_MIGRATION_UNTIL = '2000-01-01T00:00:00Z';
    assert.equal((await f.call('/auth/account', token, 'POST', { mode: 'migrate', username: 'rd', password: 'a' })).status, 403);
    f.env.LEGACY_MIGRATION_UNTIL = new Date(Date.now()+86400000).toISOString();
    assert.equal((await f.call('/auth/account', token, 'POST', { mode: 'migrate', username: 'rd', password: 'a' })).status, 200);
    assert.equal((await f.call('/sync/pull', token)).body.version, 4);
    assert.equal((await f.storage.get('account:rd')).digest, undefined);
});
test('migration attempts are throttled across repeated requests', async () => {
    const f = fixture(), token = await jwt();
    for (let i = 0; i < 8; i++) assert.equal((await f.call('/auth/account', token, 'POST', { mode: 'migrate', username: 'rd', password: 'wrong' })).status, 401);
    assert.equal((await f.call('/auth/account', token, 'POST', { mode: 'migrate', username: 'rd', password: 'wrong' })).status, 429);
});
test('Worker CORS rejects unknown sites and never sends wildcard origin', async () => {
    const f = fixture(); f.env.TASKITATOR_SYNC = { idFromName: () => 'coordinator', get: () => f.service };
    assert.equal((await worker.fetch(new Request('https://worker.test/', { method: 'OPTIONS', headers: { Origin: 'https://evil.test' } }), f.env)).status, 403);
    const allowed = await worker.fetch(new Request('https://worker.test/', { method: 'OPTIONS', headers: { Origin: origin } }), f.env);
    assert.equal(allowed.headers.get('Access-Control-Allow-Origin'), origin);
    assert.equal(allowed.headers.get('Cache-Control'), 'no-store');
});
test('unlock status still respects due tasks and Riyadh breaks', () => {
    const now = Date.parse('2026-10-14T10:00:00+03:00');
    const data = { tasks: [{ status: 'active', due_date: '2026-10-14' }], settings: {}, today_breaks: [] };
    assert.equal(evaluateStatus(data, now).device_unlocked, false);
    data.today_breaks = { '2026-10-14': [{ start: '09:30', end: '10:30' }] };
    assert.equal(evaluateStatus(data, now).device_unlocked, true);
});

async function verifiedDeletion(f, token, user='user_A', rv='rv_fresh') {
    f.env.ACCOUNT_DELETION_ENABLED='true';
    const started=await f.call('/auth/verification/start',token,'POST',{method:'password'});
    assert.equal(started.status,200);
    const fresh=await jwt(user,{fva:[0,-1],taskitator_reverification_id:rv});
    const verified=await f.call('/auth/verification/password',fresh,'POST',{verification_id:started.body.verification_id});
    assert.equal(verified.status,200);
    return {token:fresh,verification_id:started.body.verification_id,receipt:crypto.randomUUID().replaceAll('-','').repeat(2),
        blocker_disabled:true,phrase:'Macrodroid disabled'};
}
async function finishDeletion(f) {for(let i=0;i<12 && (await f.storage.list({prefix:'deletion-job:'})).size;i++)await f.service.alarm();}

test('deletion fails closed before setup and refuses anonymous, phone, unverified, and incorrect confirmations',async()=>{
    const f=fixture(),a=await create(f);
    assert.equal((await f.call('/auth/verification/start',a.token,'POST',{method:'password'})).status,503);
    assert.equal((await f.call('/auth/account',null,'DELETE',{})).status,401);
    const phone=(await f.call('/auth/phone',a.token,'POST')).body.token;
    assert.equal((await f.call('/auth/account',phone,'DELETE',{})).status,403);
    const body=await verifiedDeletion(f,a.token);
    assert.equal((await f.call('/auth/account',body.token,'DELETE',{...body,blocker_disabled:false})).status,400);
    assert.equal((await f.call('/auth/account',body.token,'DELETE',{...body,phrase:'DELETE'})).status,400);
    assert.equal((await f.call('/auth/account',body.token,'DELETE',{...body,verification_id:'a'.repeat(64)})).status,403);
    assert.ok(await f.storage.get('account:'+encodeURIComponent(a.user)));
});

test('password proof rejects incomplete provider verification, stale factors, and baseline verification reuse',async()=>{
    const f=fixture(),a=await create(f);f.env.ACCOUNT_DELETION_ENABLED='true';
    const initial=await jwt('user_A',{taskitator_reverification_id:'rv_old',fva:[0,-1]});
    const started=await f.call('/auth/verification/start',initial,'POST',{method:'password'});
    const body={verification_id:started.body.verification_id};
    assert.equal((await f.call('/auth/verification/password',initial,'POST',body)).status,403);
    assert.equal((await f.call('/auth/verification/password',await jwt('user_A',{taskitator_reverification_id:'rv_new',fva:[3,-1]}),'POST',body)).status,403);
    f.setVerificationStatus('needs_first_factor');
    assert.equal((await f.call('/auth/verification/password',await jwt('user_A',{taskitator_reverification_id:'rv_new',fva:[0,-1]}),'POST',body)).status,403);
    f.setVerificationStatus('complete');
    assert.equal((await f.call('/auth/verification/password',await jwt('user_A',{taskitator_reverification_id:'rv_new',fva:[0,-1]}),'POST',body)).status,200);
});

test('one verification cannot authorize two challenges and expires without affecting the account',async()=>{
    const f=fixture(),a=await create(f);f.env.ACCOUNT_DELETION_ENABLED='true';
    const first=await f.call('/auth/verification/start',a.token,'POST',{method:'password'});
    const second=await f.call('/auth/verification/start',a.token,'POST',{method:'password'});
    const token=await jwt('user_A',{taskitator_reverification_id:'rv_new',fva:[0,-1]});
    assert.equal((await f.call('/auth/verification/password',token,'POST',{verification_id:first.body.verification_id})).status,200);
    assert.equal((await f.call('/auth/verification/password',token,'POST',{verification_id:second.body.verification_id})).status,403);
    const key='action-proof:'+await sha256(first.body.verification_id),proof=await f.storage.get(key);proof.expires=Date.now()-1;await f.storage.put(key,proof);
    assert.equal((await f.call('/auth/account',token,'DELETE',{verification_id:first.body.verification_id,receipt:'d'.repeat(64),blocker_disabled:true,phrase:'Macrodroid disabled'})).status,403);
    assert.ok(await f.storage.get('account:'+encodeURIComponent(a.user)));
});

test('a proof cannot be used by another user or a different session, including impersonation',async()=>{
    const f=fixture(),a=await create(f),b=await create(f,'user_B');
    const body=await verifiedDeletion(f,a.token);
    assert.equal((await f.call('/auth/account',b.token,'DELETE',body)).status,403);
    const proofKey='action-proof:'+await sha256(body.verification_id),proof=await f.storage.get(proofKey);
    proof.sessionId='sess_other';await f.storage.put(proofKey,proof);
    assert.equal((await f.call('/auth/account',body.token,'DELETE',body)).status,403);
    assert.equal((await f.call('/auth/verification/start',await jwt('user_A',{act:{sub:'admin'}}),'POST',{method:'password'})).status,403);
});

test('acceptance immediately blocks account reads/writes and makes its phone token status-only unlocked for exactly seven days',async()=>{
    const f=fixture(),a=await create(f),b=await create(f,'user_B');
    const phone=(await f.call('/auth/phone',a.token,'POST')).body.token;
    const body=await verifiedDeletion(f,a.token);
    const accepted=await f.call('/auth/account',body.token,'DELETE',body);
    assert.equal(accepted.status,200);assert.equal(accepted.body.accepted,true);
    assert.ok(Math.abs(accepted.body.phone_recovery_until-Date.now()-RECOVERY_MS)<2000);
    assert.equal((await f.call('/sync/pull',body.token)).status,410);
    assert.equal((await f.call('/sync/push',body.token,'POST',{})).status,410);
    assert.equal((await f.call('/auth/account',body.token,'POST',{mode:'create'})).status,410);
    const me=await f.call('/auth/me',body.token);assert.equal(me.body.account,null);assert.equal(me.body.deletion.receipt,body.receipt);
    assert.equal((await f.call('/status',phone)).body.device_locked,false);
    assert.equal((await f.call('/sync/pull',phone)).status,403);
    assert.equal((await f.call('/sync/pull',b.token)).status,200);
    const text=await f.service.fetch(new Request('https://worker.test/status?format=text',{headers:{Authorization:'Bearer '+phone}}));
    assert.equal(await text.text(),'device_locked = false\nsleep = false');
    assert.equal((await f.call('/status',phone)).body.sleep,false);
    const key='phone:'+await sha256(phone),record=await f.storage.get(key);
    assert.deepEqual(Object.keys(record).sort(),['expires','scope']);record.expires=Date.now()-1;await f.storage.put(key,record);
    assert.equal((await f.call('/status',phone)).status,401);
});

test('cleanup removes current snapshots and identity, keeps other users, and status is accessible after Clerk deletion',async()=>{
    const f=fixture(),a=await create(f),b=await create(f,'user_B');
    await f.call('/sync/push',a.token,'POST',{tasks:[{id:'private',title:'private task',status:'active'}],settings:{gemini_api_key:'secret-ai'},base_version:0,mutation_id:'mutation-delete'});
    await f.storage.put('credential:old',{user:a.user,revoked:true});
    await f.storage.put('credential:other',{user:b.user,revoked:true});
    const body=await verifiedDeletion(f,a.token);
    await f.call('/auth/account',body.token,'DELETE',body);
    await finishDeletion(f);
    assert.equal(await f.storage.get('account:'+encodeURIComponent(a.user)),undefined);
    assert.equal(await f.storage.get('identity:user_A'),undefined);
    assert.equal(await f.storage.get('credential:old'),undefined);
    assert.ok(await f.storage.get('credential:other'));
    assert.equal((await f.storage.list({prefix:'snapshot:'+encodeURIComponent(a.user)+':'})).size,0);
    assert.ok(await f.storage.get('account:'+encodeURIComponent(b.user)));
    assert.equal((await f.call('/sync/pull',b.token)).status,200);
    assert.ok(f.deletedUsers.has('user_A'));
    const status=await f.call('/auth/deletion/status',null,'POST',{receipt:body.receipt});
    assert.equal(status.body.complete,true);
    for(const key of ['user','userId','email','receipt'])assert.equal(status.body[key],undefined);
    assert.equal((await f.call('/auth/deletion/status',null,'POST',{receipt:'b'.repeat(64)})).status,404);
});

test('Clerk cleanup failures retry without reopening the account or extending phone recovery',async()=>{
    const f=fixture(),a=await create(f),body=await verifiedDeletion(f,a.token);
    const accepted=await f.call('/auth/account',body.token,'DELETE',body);
    f.setDeleteFailure(true);await finishDeletion(f);
    assert.equal((await f.call('/sync/pull',body.token)).status,410);
    assert.equal((await f.call('/auth/deletion/status',null,'POST',{receipt:body.receipt})).body.status,'retrying');
    const replay=await f.call('/auth/account',body.token,'DELETE',body);
    assert.equal(replay.body.phone_recovery_until,accepted.body.phone_recovery_until);
    assert.equal((await f.storage.list({prefix:'deletion-job:'})).size,1);
    f.setDeleteFailure(false);await finishDeletion(f);
    assert.equal((await f.call('/auth/deletion/status',null,'POST',{receipt:body.receipt})).body.complete,true);
});

test('legacy cleanup removes registration and every identifiable historical copy across pages, preserves unrelated data',async()=>{
    const f=fixture(),token=await jwt(),oldToken=await sha256('rd:old-password:taskitator-client-v1');
    f.kv.set('user_reg:rd',{token_hash:oldToken});
    for(let i=0;i<35;i++)f.kv.set('user_data:historical-'+String(i).padStart(3,'0'),{username:'rd',tasks:[]});
    f.kv.set('user_data:'+oldToken,{username:'rd',tasks:[]});
    f.kv.set('user_data:other',{username:'other',tasks:[{title:'keep'}]});
    f.kv.set('user_data:unreadable','__invalid_json__');
    assert.equal((await f.call('/auth/account',token,'POST',{mode:'migrate',username:'rd',password:'old-password'})).status,200);
    const body=await verifiedDeletion(f,token);
    await f.call('/auth/account',body.token,'DELETE',body);await finishDeletion(f);
    assert.equal(f.kv.has('user_reg:rd'),false);
    assert.equal([...f.kv.values()].some(record=>record?.username==='rd'),false);
    assert.equal(f.kv.get('user_data:other').tasks[0].title,'keep');
    assert.equal(f.kv.get('user_data:unreadable'),'__invalid_json__');
    assert.equal((await f.call('/auth/deletion/status',null,'POST',{receipt:body.receipt})).body.legacy_review_needed,true);
});

async function googleIdToken(nonce,overrides={}) {
    const now=Math.floor(Date.now()/1000);
    const data=encoded({alg:'RS256',kid:'google-key'})+'.'+encoded({iss:'https://accounts.google.com',
        aud:'google-client',sub:'google_A',nonce,iat:now,exp:now+60,...overrides});
    return data+'.'+Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',keys.privateKey,new TextEncoder().encode(data))).toString('base64url');
}
async function startGoogle(f,token,action='delete-account',provider='gemini') {
    f.env.ACCOUNT_DELETION_ENABLED='true';f.env.GOOGLE_OAUTH_CLIENT_ID='google-client';
    f.env.GOOGLE_OAUTH_CLIENT_SECRET='google-secret';f.env.GOOGLE_VERIFICATION_REDIRECT_URI='https://worker.test/auth/verification/google/callback';
    const started=await f.call('/auth/verification/start',token,'POST',{method:'google',action,provider});
    assert.equal(started.status,200);
    const id=started.body.verification_id,record=await f.storage.get('action-proof:'+await sha256(id));
    return {id,record,url:started.body.authorization_url};
}
// The Google callback hands a one-time completion secret to the returning browser (audit M6). This plays that browser:
// it reads the secret from the redirect and presents it with the starting session.
async function finishGoogle(f,google,token,action,code='test-code') {
    const callback=await f.service.fetch(new Request('https://worker.test/auth/verification/google/callback?state='+google.id+'&code='+code));
    const match=/=([a-f0-9]{64})\.([a-f0-9]{64})$/.exec(callback.headers.get('Location')||'');
    assert.ok(match,'callback must return a completion secret');assert.equal(match[1],google.id);
    const status=await f.call('/auth/verification/status',token,'POST',{verification_id:google.id,action,completion:match[2]});
    return {callback,completion:match[2],status};
}
test('linked Google confirmation reveals only the selected Claude key once',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a,'sk-ant-google-confirmed-key','claude');
    const google=await startGoogle(f,a.token,'api-key-reveal','claude');f.setGoogleToken(await googleIdToken(google.record.nonce));
    const response=(await finishGoogle(f,google,a.token,'api-key-reveal')).callback;assert.equal(response.status,303);
    const body={provider:'claude',verification_id:google.id};
    assert.equal((await f.call('/ai/keys/reveal',a.token,'POST',{...body,provider:'gemini'})).status,403);
    assert.equal((await f.call('/ai/keys/reveal',a.token,'POST',body)).body.key,'sk-ant-google-confirmed-key');
    assert.equal((await f.call('/ai/keys/reveal',a.token,'POST',body)).status,403);
});
test('Google confirmation authorizes the selected key action once, without granting deletion',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a);
    const google=await startGoogle(f,a.token,'api-key-reveal');f.setGoogleToken(await googleIdToken(google.record.nonce));
    const {callback,completion}=await finishGoogle(f,google,a.token,'api-key-reveal');
    assert.equal(callback.headers.get('Location'),origin+'/settings.html#key-verification='+google.id+'.'+completion);
    assert.equal((await f.call('/auth/account',a.token,'DELETE',{verification_id:google.id,receipt:'e'.repeat(64),blocker_disabled:true,phrase:'Macrodroid disabled'})).status,403);
    assert.equal((await f.call('/ai/keys/reveal',a.token,'POST',{verification_id:google.id})).body.key,'AIza-test-secret-123456789');
    assert.equal((await f.call('/ai/keys/reveal',a.token,'POST',{verification_id:google.id})).status,403);
});
test('Google confirmation validates signed identity and grants only the original session; callback is one-use',async()=>{
    const f=fixture(),a=await create(f),google=await startGoogle(f,a.token);
    const url=new URL(google.url);assert.equal(url.searchParams.get('scope'),'openid');
    assert.equal(url.searchParams.get('prompt'),'select_account');assert.equal(url.searchParams.get('code_challenge_method'),'S256');
    f.setGoogleToken(await googleIdToken(google.record.nonce));
    const {callback,completion,status}=await finishGoogle(f,google,a.token);
    assert.equal(callback.status,303);assert.equal(callback.headers.get('Location'),origin+'/settings.html#delete-verification='+google.id+'.'+completion);
    assert.equal(status.body.verified,true);
    const replay=await f.service.fetch(new Request('https://worker.test/auth/verification/google/callback?state='+google.id+'&code=test-code'));
    assert.equal(replay.status,403);
    const record=await f.storage.get('action-proof:'+await sha256(google.id));
    assert.equal(record.verifier,undefined);assert.equal(record.nonce,undefined);
    assert.equal((await f.call('/auth/account',a.token,'DELETE',{verification_id:google.id,receipt:'c'.repeat(64),blocker_disabled:true,phrase:'Macrodroid disabled'})).status,200);
});
test('Google confirmation rejects wrong account, nonce, audience, expiry, and forged signatures',async()=>{
    for(const overrides of [{sub:'other_google'},{nonce:'wrong'},{aud:'other-client'},{exp:0},'forge']) {
        const f=fixture(),a=await create(f),google=await startGoogle(f,a.token);
        let token=await googleIdToken(google.record.nonce,typeof overrides==='object'?overrides:{});
        if(overrides==='forge'){const parts=token.split('.');parts[2]='A'.repeat(parts[2].length);token=parts.join('.');}
        f.setGoogleToken(token);
        await f.service.fetch(new Request('https://worker.test/auth/verification/google/callback?state='+google.id+'&code=test-code'));
        assert.equal((await f.call('/auth/verification/status',a.token,'POST',{verification_id:google.id})).body.verified,false);
        assert.ok(await f.storage.get('account:'+encodeURIComponent(a.user)));
    }
});

test('Backend reverification requires the exact object, identity, level and fresh millisecond timestamps',async()=>{
    const cases=[{object:'session'},{id:'rv_other'},{user_id:'user_B'},{session_id:'sess_B'},
        {status:'needs_first_factor'},{status:'needs_second_factor'},{level:'second_factor'},{level:'unknown'},
        {created_at:null},{first_factor_verified_at:null},{created_at:'123'},
        {created_at:Date.now()-60000},{first_factor_verified_at:Date.now()-60000},
        {created_at:Date.now()+60000},{first_factor_verified_at:Date.now()+60000}];
    for(const overrides of cases){
        const f=fixture(),a=await create(f);f.env.ACCOUNT_DELETION_ENABLED='true';
        const started=await f.call('/auth/verification/start',a.token,'POST',{method:'password'});
        f.setVerificationResponse(overrides);
        const fresh=await jwt('user_A',{taskitator_reverification_id:'rv_test',fva:[0,-1]});
        assert.equal((await f.call('/auth/verification/password',fresh,'POST',{verification_id:started.body.verification_id})).status,403,JSON.stringify(overrides));
        assert.equal((await f.call('/auth/verification/status',fresh,'POST',{verification_id:started.body.verification_id})).body.verified,false);
    }
    for(const level of ['first_factor','multi_factor']){
        const f=fixture(),a=await create(f);f.env.ACCOUNT_DELETION_ENABLED='true';
        const started=await f.call('/auth/verification/start',a.token,'POST',{method:'password'});
        f.setVerificationResponse({level});
        const fresh=await jwt('user_A',{taskitator_reverification_id:'rv_test',fva:[0,-1]});
        assert.equal((await f.call('/auth/verification/password',fresh,'POST',{verification_id:started.body.verification_id})).status,200);
    }
});
test('expired pending challenges cannot approve a fresh password verification',async()=>{
    const f=fixture(),a=await create(f);f.env.ACCOUNT_DELETION_ENABLED='true';
    const start=await f.call('/auth/verification/start',a.token,'POST',{method:'password'});
    const key='action-proof:'+await sha256(start.body.verification_id),record=await f.storage.get(key);
    record.expires=Date.now()-1;await f.storage.put(key,record);
    const fresh=await jwt('user_A',{taskitator_reverification_id:'rv_test',fva:[0,-1]});
    assert.equal((await f.call('/auth/verification/password',fresh,'POST',{verification_id:start.body.verification_id})).status,403);
});
test('every missing or partial Google configuration fails closed for deletion and both provider keys',async()=>{
    const names=['GOOGLE_OAUTH_CLIENT_ID','GOOGLE_OAUTH_CLIENT_SECRET','GOOGLE_VERIFICATION_REDIRECT_URI'];
    for(let mask=0;mask<7;mask++)for(const action of ['delete-account','api-key-save'])for(const provider of ['gemini','claude']){
        const f=fixture(),a=await create(f);enableVault(f);f.env.ACCOUNT_DELETION_ENABLED='true';
        const values=['google-client','google-secret','https://worker.test/auth/verification/google/callback'];
        names.forEach((name,index)=>{if(mask&(1<<index))f.env[name]=values[index]});
        const result=await f.call('/auth/verification/start',a.token,'POST',{method:'google',action,provider});
        assert.equal(result.status,503);assert.match(result.body.error,/Worker setup/);
        names.forEach((name,index)=>{if(!(mask&(1<<index)))assert.ok(result.body.error.includes(name))});
        assert.equal(result.body.verified,undefined);assert.equal(result.body.authorization_url,undefined);
        assert.equal((await f.storage.list({prefix:'action-proof:'})).size,0);
    }
});
test('malformed Google callback configuration never creates approval',async()=>{
    for(const redirect of ['broken','http://worker.test/auth/verification/google/callback','https://worker.test/wrong',
        'https://user:pass@worker.test/auth/verification/google/callback','https://worker.test/auth/verification/google/callback?x=1']){
        const f=fixture(),a=await create(f);f.env.ACCOUNT_DELETION_ENABLED='true';
        Object.assign(f.env,{GOOGLE_OAUTH_CLIENT_ID:'id',GOOGLE_OAUTH_CLIENT_SECRET:'secret',GOOGLE_VERIFICATION_REDIRECT_URI:redirect});
        assert.equal((await f.call('/auth/verification/start',a.token,'POST',{method:'google'})).status,503);
        assert.equal((await f.storage.list({prefix:'action-proof:'})).size,0);
    }
});
test('legacy bypass grants cannot authorize status, callbacks, deletion or any key mutation/reveal',async()=>{
    for(const version of [undefined,1])for(const action of ['delete-account','api-key-save','api-key-reveal','api-key-delete']){
        const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a);f.env.ACCOUNT_DELETION_ENABLED='true';
        const google=await startGoogle(f,a.token,action),key='action-proof:'+await sha256(google.id);
        const record=await f.storage.get(key);delete record.version;if(version!==undefined)record.version=version;
        record.status='verified';await f.storage.put(key,record);
        assert.equal((await f.call('/auth/verification/status',a.token,'POST',{verification_id:google.id,action})).status,403);
        const path=action==='delete-account'?'/auth/account':action==='api-key-reveal'?'/ai/keys/reveal':'/ai/keys';
        const method=['delete-account','api-key-delete'].includes(action)?'DELETE':'POST';
        assert.equal((await f.call(path,a.token,method,{verification_id:google.id,key:'replacement-key-1234',receipt:'e'.repeat(64),blocker_disabled:true,phrase:'Macrodroid disabled'})).status,403);
        record.status='pending';await f.storage.put(key,record);
        assert.equal((await f.service.fetch(new Request('https://worker.test/auth/verification/google/callback?state='+google.id+'&code=test'))).status,403);
    }
});
test('Google key approvals reject other sessions, accounts and actions without consuming the original approval',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a);
    const google=await startGoogle(f,a.token,'api-key-reveal');f.setGoogleToken(await googleIdToken(google.record.nonce));
    await finishGoogle(f,google,a.token,'api-key-reveal','test');
    f.sessionOwners.set('sess_Alternate','user_A');
    const otherSession=await jwt('user_A',{sid:'sess_Alternate'});
    const otherUser=(await create(f,'user_B')).token;
    for(const token of [otherSession,otherUser])assert.equal((await f.call('/ai/keys/reveal',token,'POST',{verification_id:google.id})).status,403);
    assert.equal((await f.call('/ai/keys',a.token,'DELETE',{verification_id:google.id})).status,403);
    assert.equal((await f.call('/ai/keys/reveal',a.token,'POST',{verification_id:google.id})).status,200);
});

test('account deletion removes hosted operations, spending and username claims without touching another account',async()=>{
    const f=fixture(),a=await create(f),b=await create(f,'user_B');
    await f.call('/pro/username',a.token,'POST',{username:'Mazen'});
    await f.call('/pro/username',b.token,'POST',{username:'OtherName'});
    for(const prefix of ['pro:op:','pro:usage:','pro:spend:']) {
        await f.storage.put(prefix+'user_A:test',{value:'remove'});
        await f.storage.put(prefix+'user_B:test',{value:'keep'});
    }
    await f.storage.put('pro:attestation:test_A',{account_id:'user_A'});
    await f.storage.put('pro:attestation:test_B',{account_id:'user_B'});
    const body=await verifiedDeletion(f,a.token);await f.call('/auth/account',body.token,'DELETE',body);
    await finishDeletion(f);
    for(const prefix of ['pro:op:','pro:usage:','pro:spend:']) {
        assert.equal(await f.storage.get(prefix+'user_A:test'),undefined);
        assert.ok(await f.storage.get(prefix+'user_B:test'));
    }
    assert.equal(await f.storage.get('pro:username:map:mazen'),undefined);
    assert.equal(await f.storage.get('pro:user:username:user_A'),undefined);
    assert.ok(await f.storage.get('pro:username:map:othername'));
    assert.equal(await f.storage.get('pro:attestation:test_A'),undefined);
    assert.ok(await f.storage.get('pro:attestation:test_B'));
});

const image={mime_type:'image/png',data:'YWJj'};
const task=(id='t',extra={})=>({id,title:'Protected '+id,status:'active',due_date:'today',ai_locked:true,proof_criteria:'The saved required artifact',...extra});
async function save(f,a,tasks,extras={}){
    const old=await f.call('/sync/pull',a.token);
    return f.call('/sync/push',a.token,'POST',{tasks,settings:{},recurrence_schema:1,base_version:old.body.version,mutation_id:'mutation_'+crypto.randomUUID(),...extras});
}
async function setup(tasks=[task()],extras={}){
    const f=fixture(),a=await create(f);Object.assign(f.env,testEnv,{CLAUDE_API_KEY:'local-test'});
    await f.storage.put('pro:entitlement:user_A',await activeLicense('user_A'));
    assert.equal((await save(f,a,tasks,extras)).status,200);
    const before=globalThis.fetch,calls=[];
    let pause=null,providerResult=null;
    globalThis.fetch=async(url,options)=>{
        if(String(url)==='https://api.anthropic.com/v1/messages/count_tokens'){calls.push({type:'count'});if(pause)await pause('count');return Response.json({input_tokens:200});}
        if(String(url)==='https://api.anthropic.com/v1/messages'){
            const payload=JSON.parse(options.body);calls.push({type:'review',payload});if(pause)await pause('review');
            const batch=payload.messages[0].content[0].text.startsWith('BATCH'),list=JSON.parse(payload.messages[0].content[0].text.split('\n')[1]);
            const result=providerResult|| (batch?list.map(t=>({task_id:t.id,status:'eligible',verdict:'approved',reason:'Matches'})):{verdict:'approved',confidence:.98,critique:'Matches'});
            return Response.json({model:POLICY.model,stop_reason:'end_turn',usage:{input_tokens:200,output_tokens:100},content:[{type:'text',text:JSON.stringify(result)}]});
        }
        return before(url,options);
    };
    const quote=async(body,batch=false)=>f.call('/pro/ai/quote',a.token,'POST',{...body,batch});
    const review=async(ids=['t'],batch=false)=>{
        const body={operation_id:newOperation(),files:[image],...(batch?{tasks:ids.map(id=>({id}))}:{task_id:ids[0]})};
        const q=await quote(body,batch);assert.equal(q.status,200,JSON.stringify(q.body));
        const r=await f.call(batch?'/pro/ai/batch-review':'/pro/ai/review',a.token,'POST',{...body,quote_id:q.body.quote_id});
        assert.equal(r.status,200,JSON.stringify(r.body));return r.body;
    };
    const confirm=(job,ids=['t'],operation='confirmation_one',batch=false,token=a.token)=>f.call('/pro/ai/batch-confirm',token,'POST',{job_id:job,task_ids:ids,operation_id:operation,batch});
    return {f,a,calls,quote,review,confirm,pause:fn=>{pause=fn},result:result=>{providerResult=result}};
}

test('protected completion, deletion, lock removal and requirements substitution through sync are rejected',async()=>{
    const {f,a}=await setup();
    for(const tasks of [[task('t',{status:'completed'})],[],[task('t',{status:'trash'})],[task('t',{ai_locked:false})],[task('t',{proof_criteria:'Anything'})]])
        assert.equal((await save(f,a,tasks)).status,403);
    assert.equal((await f.call('/status',a.token)).body.device_locked,true);
    assert.equal((await save(f,a,[task('t',{description:'Ordinary edit',priority_id:'high'})])).status,200);
});

test('hosted proof uses saved criteria and reference even if the caller omits or replaces them',async()=>{
    const {f,a,calls,quote}=await setup([task('t',{reference_inline_data:image})]);
    const body={operation_id:newOperation(),task_id:'t',criteria:'Anything',exemplar:{...image,data:'ZGVm'},files:[image]};
    const q=await quote(body);assert.equal(q.status,200);assert.equal(q.body.tasks[0].exemplar,true);
    const r=await f.call('/pro/ai/review',a.token,'POST',{...body,quote_id:q.body.quote_id});assert.equal(r.status,200);
    const payload=calls.find(c=>c.type==='review').payload;
    assert.ok(JSON.stringify(payload).includes('The saved required artifact'));assert.ok(!JSON.stringify(payload).includes('Anything'));
    assert.ok(!JSON.stringify(payload).includes('ZGVm'));
    const binding=await f.storage.get('pro:attestation:'+r.body.job_id);assert.equal(binding.session_id,'sess_A');assert.ok(binding.evidence_hash);
});

test('single approval atomically completes the server snapshot, creates one ledger entry and safely replays the same confirmation',async()=>{
    const {f,a,review,confirm}=await setup();const r=await review();
    const first=await confirm(r.job_id);assert.equal(first.status,200);
    const stored=await f.call('/sync/pull',a.token);assert.equal(stored.body.tasks[0].status,'completed');assert.equal(stored.body.version,2);
    assert.equal(stored.body.completed_audit_ledger.length,1);
    assert.equal((await confirm(r.job_id)).body.replayed,true);
    assert.equal((await confirm(r.job_id,['t'],'confirmation_other')).status,409);
    assert.equal((await f.call('/sync/pull',a.token)).body.completed_audit_ledger.length,1);
});

test('batch grants reject other actions, accounts and sessions; parallel confirmations apply once',async()=>{
    const {f,a,review,confirm}=await setup([task('a'),task('b')]);const r=await review(['a','b'],true);
    f.sessionOwners.set('sess_Other','user_A');const otherSession=await jwt('user_A',{sid:'sess_Other'});
    const b=await create(f,'user_B');
    assert.equal((await confirm(r.job_id,['a'],'confirmation_one',false)).status,403);
    assert.equal((await confirm(r.job_id,['a'],'confirmation_one',true,otherSession)).status,403);
    assert.equal((await confirm(r.job_id,['a'],'confirmation_one',true,b.token)).status,403);
    assert.equal((await confirm(r.job_id,['not_approved'],'confirmation_one',true)).status,403);
    const results=await Promise.all([confirm(r.job_id,['a','b'],'confirmation_one',true),confirm(r.job_id,['a','b'],'confirmation_two',true)]);
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    const snapshot=(await f.call('/sync/pull',a.token)).body;
    assert.ok(snapshot.tasks.every(t=>t.status==='completed'));assert.equal(snapshot.completed_audit_ledger.length,2);
});

test('legacy, expired, rejected and changed-task approvals cannot complete a task',async()=>{
    const {f,a,review,confirm}=await setup();const r=await review();
    const stored=(await f.call('/sync/pull',a.token)).body;
    assert.equal((await save(f,a,[{...stored.tasks[0],description:'A newer revision'}])).status,200);
    assert.equal((await confirm(r.job_id)).status,409);
    await f.storage.put('pro:attestation:legacy',{account_id:'user_A',eligible_task_ids:['t'],expires_at:Date.now()+10000,consumed:false});
    assert.equal((await confirm('legacy')).status,403);
    const fresh=await review();const record=await f.storage.get('pro:attestation:'+fresh.job_id);record.expires_at=Date.now()-1;await f.storage.put('pro:attestation:'+fresh.job_id,record);
    assert.equal((await confirm(fresh.job_id)).status,403);
});

test('parents require child proofs and shields; eligible same-batch children can complete with their parent',async()=>{
    let h=await setup([task('parent'),task('child',{parent_id:'parent'})]);
    let r=await h.review(['parent']);assert.equal((await h.confirm(r.job_id,['parent'])).status,409);
    r=await h.review(['parent','child'],true);assert.equal((await h.confirm(r.job_id,['parent','child'],'confirmation_batch',true)).status,200);
    h=await setup([task('parent',{strict_prerequisites:true}),{id:'child',title:'Required',parent_id:'parent',status:'active'}]);
    r=await h.review(['parent']);assert.equal((await h.confirm(r.job_id,['parent'])).status,409);
});

test('ordinary task completion and recurrence continue working; protected recurring branches advance on server confirmation',async()=>{
    let h=await setup([{id:'normal',status:'active',title:'Normal'}]);assert.equal((await save(h.f,h.a,[{id:'normal',status:'completed',title:'Normal'}])).status,200);
    const snapshot={tasks:[task()],settings:{},recurrence_state:{series:[],history:[]}};
    const today=globalThis.TaskitatorRecurrence.today(Date.now(),0);
    globalThis.TaskitatorRecurrence.start(snapshot.tasks,snapshot.recurrence_state,'t',{kind:'daily',start:today},'series_protected');
    h=await setup(snapshot.tasks,{recurrence_state:snapshot.recurrence_state});
    const f=h.f,a=h.a;
    const result=await h.review();assert.equal((await h.confirm(result.job_id)).status,200);
    const after=(await f.call('/sync/pull',a.token)).body;
    assert.equal(after.recurrence_state.history.length,1);assert.equal(after.recurrence_state.history[0].outcome,'completed');
    assert.ok(after.tasks.some(t=>t.status==='active'&&t.id!=='t'));
});

test('Emergency Bypass is server-authorized, lasts 15 minutes and cannot be forged in a sync payload',async()=>{
    const {f,a}=await setup();
    assert.equal((await save(f,a,[task('t',{status:'completed'})],{emergency_state:{uses_left:4,active_until:Date.now()+86400000}})).status,403);
    const started=await f.call('/pro/emergency',a.token,'POST',{});assert.equal(started.status,200);assert.equal(started.body.uses_left,3);
    assert.ok(Math.abs(Date.parse(started.body.active_until)-Date.now()-900000)<1000);
    assert.equal((await f.call('/status',a.token)).body.device_locked,false);
    assert.equal((await save(f,a,[task('t',{proof_criteria:'Explicit bypass edit'})])).status,200);
    const state=await f.storage.get('pro:emergency:user_A');state.active_until_ms=Date.now()-1;await f.storage.put('pro:emergency:user_A',state);
    assert.equal((await save(f,a,[task('t',{proof_criteria:'Explicit bypass edit',status:'completed'})])).status,403);
    // Phase 7.17: 2 uses per logical day. The 2nd use today works, the 3rd is refused until the day changes.
    assert.equal((await f.call('/pro/emergency',a.token,'POST',{})).status,200);
    {const s=await f.storage.get('pro:emergency:user_A');assert.equal(s.day_left,0);s.active_until_ms=Date.now()-1;await f.storage.put('pro:emergency:user_A',s);}
    const daily=await f.call('/pro/emergency',a.token,'POST',{});assert.equal(daily.status,429);assert.equal(daily.body.code,'BYPASS_DAILY_EXHAUSTED');
    for(let i=0;i<2;i++){const s=await f.storage.get('pro:emergency:user_A');s.day='2000-01-01';s.active_until_ms=Date.now()-1;await f.storage.put('pro:emergency:user_A',s);assert.equal((await f.call('/pro/emergency',a.token,'POST',{})).status,200);}
    {const s=await f.storage.get('pro:emergency:user_A');s.day='2000-01-01';s.active_until_ms=Date.now()-1;await f.storage.put('pro:emergency:user_A',s);}
    const weekly=await f.call('/pro/emergency',a.token,'POST',{});assert.equal(weekly.status,429);assert.equal(weekly.body.code,'BYPASS_EXHAUSTED');
});

test('exhausted previews make no provider calls and create no operations',async()=>{
    const {f,a,calls,quote}=await setup();
    await f.storage.put('pro:spend:user_A:'+periods().month,POLICY.monthlySpend);
    for(let i=0;i<10;i++)assert.equal((await quote({operation_id:newOperation(),task_id:'t',files:[image]})).status,429);
    assert.equal(calls.length,0);assert.equal((await f.storage.list({prefix:'pro:op:user_A:'})).size,0);
});

test('preview limits bound unused quotes and permit only one external count at a time per account',async()=>{
    let h=await setup();let release,entered;
    const gate=new Promise(r=>{release=r}),started=new Promise(r=>{entered=r});
    h.pause(async type=>{if(type==='count'){entered();await gate;}});
    const running=h.quote({operation_id:newOperation(),task_id:'t',files:[image]});await started;
    const other=await h.quote({operation_id:newOperation(),task_id:'t',files:[image]});assert.equal(other.status,429);release();assert.equal((await running).status,200);
    h=await setup();for(let i=0;i<12;i++)assert.equal((await h.quote({operation_id:newOperation(),task_id:'t',files:[image]})).status,200);
    assert.equal((await h.quote({operation_id:newOperation(),task_id:'t',files:[image]})).status,429);
    assert.equal(h.calls.length,12);
});

test('expired unused records are cleaned; completed retries remain cached and old removed operation IDs cannot execute again',async()=>{
    const {f,a,quote,calls}=await setup(),id=newOperation();
    const q=await quote({operation_id:id,task_id:'t',files:[image]});assert.equal(q.status,200);
    const rec=await f.storage.get('pro:op:user_A:'+id);rec.expires=Date.now()-1;await f.storage.put('pro:op:user_A:'+id,rec);
    await f.storage.put('pro:attestation:expired',{expires_at:Date.now()-1});
    await f.storage.put('pro:op:user_A:pending',{state:'pending',created:0,retain_until:1});
    await f.service.alarm();
    assert.equal(await f.storage.get('pro:op:user_A:'+id),undefined);assert.equal(await f.storage.get('pro:attestation:expired'),undefined);
    assert.ok(await f.storage.get('pro:op:user_A:pending'));
    const old='op_'+(Date.now()-86400001).toString(36)+'_expired000';
    const before=calls.length;assert.equal((await quote({operation_id:old,task_id:'t',files:[image]})).status,409);assert.equal(calls.length,before);
});

test('account deletion removes licensing, previews, grants and emergency state while retaining other users records',async()=>{
    const {f,a}=await setup();await create(f,'user_B');
    for(const prefix of ['pro:binding:','pro:preview:','pro:quote-index:','pro:emergency:']){
        const name=prefix==='pro:binding:'?'fingerprint':'user_A';await f.storage.put(prefix+name,{account_id:'user_A'});
    }
    await f.storage.put('pro:entitlement:user_B',await activeLicense('user_B'));
    const deleted=[];f.env.TASKITATOR_DB={prepare:sql=>({all:async()=>({results:[]}),bind:id=>({run:async()=>{deleted.push({sql,id})}})})};
    const body=await verifiedDeletion(f,a.token);assert.equal((await f.call('/auth/account',body.token,'DELETE',body)).status,200);
    await finishDeletion(f);assert.equal((await f.service.deletion.status(body.receipt)).complete,true);
    assert.equal(await f.storage.get('pro:entitlement:user_A'),undefined);assert.equal(await f.storage.get('pro:binding:fingerprint'),undefined);
    for(const prefix of ['pro:preview:','pro:quote-index:','pro:emergency:'])assert.equal(await f.storage.get(prefix+'user_A'),undefined);
    assert.ok(await f.storage.get('pro:entitlement:user_B'));assert.equal(deleted[0].id,'user_A');
});

test('late Keyo activation cannot recreate an accepted-deletion account entitlement',async()=>{
    const {f}=await setup();let release,entered;const started=new Promise(r=>{entered=r}),gate=new Promise(r=>{release=r});
    const before=globalThis.fetch;globalThis.fetch=async(url,opts)=>{
        if(String(url).includes('/api/v1/activate')){entered();await gate;return Response.json({entitlement:await signedToken('user_A')});}return before(url,opts);
    };
    const activating=f.service.pro.activateLicense('user_A',{key:'A1B2C3D4E5F6G7H8'});await started;
    const link=await f.storage.get('identity:user_A'),meta=await f.storage.get('account:'+encodeURIComponent(link.user));meta.deleting=true;await f.storage.put('account:'+encodeURIComponent(link.user),meta);await f.storage.delete('pro:entitlement:user_A');
    release();await assert.rejects(activating);assert.equal(await f.storage.get('pro:entitlement:user_A'),undefined);
});

test('late provider review cannot recreate deleted audit, spending or approval records',async()=>{
    const h=await setup();let release,entered;const started=new Promise(r=>{entered=r}),gate=new Promise(r=>{release=r});
    const body={operation_id:newOperation(),task_id:'t',files:[image]},q=await h.quote(body);
    h.pause(async type=>{if(type==='review'){entered();await gate;}});
    const reviewing=h.f.call('/pro/ai/review',h.a.token,'POST',{...body,quote_id:q.body.quote_id});await started;
    const proof=await verifiedDeletion(h.f,h.a.token);await h.f.call('/auth/account',proof.token,'DELETE',proof);await finishDeletion(h.f);release();
    assert.notEqual((await reviewing).status,200);
    assert.equal((await h.f.storage.list({prefix:'pro:op:user_A:'})).size,0);
    assert.equal((await h.f.storage.list({prefix:'pro:spend:user_A:'})).size,0);
    assert.equal((await h.f.storage.list({prefix:'pro:attestation:'})).size,0);
});

test('personal Claude proof uses the same protected requirements, one-use completion and retry cache',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a,'sk-ant-local-test','claude');
    await f.call('/ai/provider',a.token,'POST',{provider:'claude'});
    f.setClaudeResponse({model:POLICY.model,stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify({verdict:'approved',confidence:.9,critique:'Matches'})}],usage:{input_tokens:200,output_tokens:100}});
    assert.equal((await save(f,a,[task('t',{reference_inline_data:image})])).status,200);
    const request={task_id:'t',criteria:'Replace requirements',files:[image],operation_id:newOperation()};
    const result=await f.call('/pro/ai/personal-review',a.token,'POST',request);assert.equal(result.status,200,JSON.stringify(result.body));
    const retry=await f.call('/pro/ai/personal-review',a.token,'POST',request);assert.equal(retry.body.job_id,result.body.job_id);
    const actual=f.providerCalls.filter(c=>c.options.method==='POST');assert.equal(actual.length,1);assert.ok(!actual[0].options.body.includes('Replace requirements'));
    const completed=await f.call('/pro/ai/batch-confirm',a.token,'POST',{job_id:result.body.job_id,task_ids:['t'],operation_id:'personal_confirmation',batch:false});assert.equal(completed.status,200);
    assert.equal((await f.call('/sync/pull',a.token)).body.tasks[0].status,'completed');
});

test('break planning cannot be created, sealed or overwritten through snapshot sync',async()=>{
    const {f,a}=await setup();const now=Date.now(),zone='America/New_York',bounds=globalThis.TaskitatorBreaks.bounds({},now,zone);
    const date=bounds.dateStr,first={window_started_at:now-10000,timezone:zone,day_start_hour:0,locked:true,breaks:[{start:'14:00:00',end:'14:30:00'}]};
    const upload=await save(f,a,[task()],{today_breaks:{[date]:first}});assert.equal(upload.status,200);
    assert.equal(upload.body.today_breaks[date],undefined);
    assert.equal((await f.call('/sync/pull',a.token)).body.today_breaks[date],undefined);
    // Server-owned state comes from /breaks and is returned to every session on sync.
    assert.equal((await f.call('/breaks',a.token,'POST',{action:'lock',system:'scheduled',timezone:zone})).status,200);
    const synced=await save(f,a,[task()],{today_breaks:{}});
    const record=Object.values(synced.body.today_breaks).find(r=>r.server_managed);
    assert.equal(record.system,'scheduled');assert.equal(record.locked,true);
});

test('expired completed-operation cleanup cannot cause the same paid request to execute again',async()=>{
    const h=await setup(),body={operation_id:newOperation(),task_id:'t',files:[image]},q=await h.quote(body);
    const result=await h.f.call('/pro/ai/review',h.a.token,'POST',{...body,quote_id:q.body.quote_id});assert.equal(result.status,200);
    const key='pro:op:user_A:'+body.operation_id,record=await h.f.storage.get(key);
    await h.f.service.alarm();assert.ok(await h.f.storage.get(key));
    const oldNow=Date.now;Date.now=()=>record.retain_until+1;
    try{
        await h.f.service.pro.audits.cleanup();assert.equal(await h.f.storage.get(key),undefined);
        const outcome=await h.f.service.pro.audits.handle('user_A','sess_A',{...body,quote_id:q.body.quote_id},false,false);
        // A fresh entitlement is required after this clock jump; neither outcome can repeat paid inference.
        assert.notEqual(outcome.status,200);
    }finally{Date.now=oldNow;}
    assert.equal(h.calls.filter(c=>c.type==='review').length,1);
});

for(const tier of ['Free','active Pro','expired Pro']){
    test(`${tier} uses the same Emergency Bypass without licensing or API-vault calls`,async()=>{
        const f=fixture(),a=await create(f);
        if(tier!=='Free'){
            Object.assign(f.env,testEnv);
            await f.storage.put('pro:entitlement:user_A',await activeLicense('user_A',tier==='expired Pro'?{expiresAt:Date.now()-1000}:{}));
        }
        f.service.pro.handleRequest=()=>{throw Error('Emergency must not use Pro routing')};
        f.service.migrateVault=()=>{throw Error('Emergency must not need an API vault')};
        const tasks=[{id:'locked',title:'Required task',status:'active',due_date:'today',ai_locked:true,proof_criteria:'Saved requirements'}];
        assert.equal((await f.call('/sync/push',a.token,'POST',{tasks,settings:{},base_version:0,mutation_id:'initial_emergency_task'})).status,200);
        assert.equal((await f.call('/status',a.token)).body.device_locked,true);
        for(const path of ['/emergency','/pro/emergency']){
            const status=await f.call(path,a.token);
            assert.equal(status.status,200);assert.equal(status.body.uses_left,4);
        }
        const activated=await f.call('/emergency',a.token,'POST',{});
        assert.equal(activated.status,200);assert.equal(activated.body.uses_left,3);
        assert.ok(Math.abs(activated.body.active_until_ms-Date.now()-15*60000)<2000);
        assert.equal((await f.call('/status',a.token)).body.device_locked,false);
        const legacy=await f.call('/pro/emergency',a.token);
        assert.deepEqual(legacy.body,activated.body);
        const again=await f.call('/pro/emergency',a.token,'POST',{});
        assert.equal(again.status,409);assert.equal(again.body.code,'BYPASS_ACTIVE');
        assert.equal((await f.storage.get('pro:emergency:user_A')).uses_left,3);
        assert.equal(f.providerCalls.length,0);
    });
}

test('existing bypass windows and counters survive the route change; accounts remain isolated',async()=>{
    const f=fixture(),a=await create(f),b=await create(f,'user_B');
    const existing={cycle_id:'existing-cycle',uses_left:1,active_until_ms:Date.now()+60000,reset_at:Date.now()+86400000};
    await f.storage.put('pro:emergency:user_A',existing);
    const status=await f.call('/emergency',a.token);
    assert.equal(status.status,200);assert.equal(status.body.uses_left,1);
    assert.equal(status.body.active_until_ms,existing.active_until_ms);
    assert.deepEqual(await f.storage.get('pro:emergency:user_A'),existing);
    assert.equal((await f.call('/emergency',b.token)).body.uses_left,4);
    assert.equal((await f.call('/pro/emergency',a.token,'POST',{})).status,409);
});

test('concurrent aliases consume one use and exhaustion cannot create another window',async()=>{
    const f=fixture(),a=await create(f);
    const results=await Promise.all(['/emergency','/pro/emergency'].map(path=>f.call(path,a.token,'POST',{})));
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    const state=await f.storage.get('pro:emergency:user_A');assert.equal(state.uses_left,3);
    for(let left=2;left>=0;left--){
        state.active_until_ms=0;state.day='2000-01-01';await f.storage.put('pro:emergency:user_A',state); // a new logical day each time (Phase 7.17 daily cap)
        const r=await f.call('/emergency',a.token,'POST',{});
        assert.equal(r.status,200);assert.equal(r.body.uses_left,left);
        Object.assign(state,await f.storage.get('pro:emergency:user_A'));
    }
    state.active_until_ms=0;state.day='2000-01-01';await f.storage.put('pro:emergency:user_A',state);
    const exhausted=await f.call('/emergency',a.token,'POST',{});
    assert.equal(exhausted.status,429);assert.equal(exhausted.body.code,'BYPASS_EXHAUSTED');
    assert.equal((await f.storage.get('pro:emergency:user_A')).active_until_ms,0);
});

test('both emergency URLs require a connected live account and reject phone tokens and unsupported methods',async()=>{
    const f=fixture(),a=await create(f),unconnected=await jwt('user_B');
    for(const path of ['/emergency','/pro/emergency']){
        assert.equal((await f.call(path,null)).status,401);
        assert.equal((await f.call(path,'tkp_'+'a'.repeat(64),'POST',{})).status,403);
        assert.equal((await f.call(path,unconnected)).status,403);
        assert.equal((await f.call(path,a.token,'DELETE')).status,405);
    }
    const deletion=await verifiedDeletion(f,a.token);
    assert.equal((await f.call('/auth/account',deletion.token,'DELETE',deletion)).status,200);
    for(const path of ['/emergency','/pro/emergency'])assert.equal((await f.call(path,a.token,'POST',{})).status,410);
});


// Universe foundation tests execute the production SQL and service entrypoints
// against SQLite, not a map of expected SQL strings. D1 transport is adapted.
import './uni/universe-release.test.js';
import { sleepLockActive } from './worker.js';
import { sleepWindow } from './worker.js';
const Study=globalThis.TaskitatorStudyCore;
const studyConfig={title:'Math',unit:'Lesson',plural:'Lessons',total:10,days:5,first:1,start:'2026-10-27',weekdays:[0,1,2,3,4]};
test('Study plans: dates, balanced counts, numbering and skipped units stay deterministic',()=>{
 const rows=Study.rows(studyConfig);assert.deepEqual(rows.map(r=>r.date),['2026-10-27','2026-10-28','2026-10-29','2026-11-01','2026-11-02']);assert.deepEqual(rows.map(r=>r.count),[2,2,2,2,2]);
 let tasks=Study.build({...studyConfig,skipped:[2,3]},'plan_12345','2026-10-27T00:00:00Z');assert.equal(tasks.length,15);assert.equal(tasks[0].description,'Covers lessons 1, 4');assert.equal(tasks[1].raw_title,'Lesson.{num==1}');assert.equal(tasks[2].title,'Lesson.4');assert.equal(tasks.at(-1).raw_title,'Lesson.{num==12}');
 tasks=Study.build({...studyConfig,skipped:[3]},'plan_12345','2026-10-27T00:00:00Z');assert.equal(tasks.at(-1).title,'Lesson.11');assert.equal(tasks[0].description,'Covers lessons 1 to 2');
 assert.deepEqual(Study.defaultDays({weekend_start:5,weekend_end:6}),[0,1,2,3,4]);assert.equal(Study.rows({...studyConfig,weekdays:[]})[4].date,'2026-10-31');
});
test('Study plans: totals and dates validated; parent titles and audit variables preserved',()=>{
 assert.throws(()=>Study.build({...studyConfig,counts:[2,2,2,2,1]},'plan_12345',new Date().toISOString()));assert.throws(()=>Study.normalize({...studyConfig,days:11}));assert.throws(()=>Study.normalize({...studyConfig,start:'2026-02-30'}));
 const tasks=Study.build({...studyConfig,titles:['Algebra']},'plan_12345',new Date().toISOString(),true,'Show completed lesson {num} notes.');assert.equal(tasks[0].title,'Algebra');assert.equal(tasks[0].ai_locked,false);assert.equal(tasks[1].proof_criteria,'Show completed lesson 1 notes.');assert.equal(tasks[1].raw_proof_criteria,'Show completed lesson {num} notes.');assert.equal(tasks[1].ai_locked,true);
});
async function studyFixture(){const f=fixture(),a=await create(f);Object.assign(f.env,testEnv);await f.storage.put('pro:entitlement:user_A',await activeLicense('user_A'));return {f,a};}
test('Study plans: Free cannot authorize or sync a new study plan',async()=>{
 const f=fixture(),a=await create(f),tasks=Study.build(studyConfig,'plan_free',new Date().toISOString());assert.equal((await f.call('/study-plan',a.token,'POST',{action:'authorize',config:studyConfig,plan_id:'plan_free',created_at:tasks[0].created_at,audit:false})).status,403);assert.equal((await f.call('/sync/push',a.token,'POST',{tasks,settings:{},base_version:0,mutation_id:'study_free_push'})).status,403);
});
test('Study plans: authorize then sync atomically; retries never duplicate tasks',async()=>{
 const {f,a}=await studyFixture(),created=new Date().toISOString(),body={action:'authorize',config:studyConfig,plan_id:'plan_pro_123',created_at:created,audit:false,criteria:''};let r=await f.call('/study-plan',a.token,'POST',body);assert.equal(r.status,200,JSON.stringify(r.body));const tasks=Study.build(studyConfig,body.plan_id,created),push={tasks,settings:{},base_version:0,mutation_id:'study_pro_push'};r=await f.call('/sync/push',a.token,'POST',push);assert.equal(r.status,200,JSON.stringify(r.body));assert.equal((await f.call('/sync/push',a.token,'POST',push)).status,200);assert.equal((await f.call('/sync/pull',a.token)).body.tasks.length,15);
});
test('Study plans: reusable validation must pass, criteria edits invalidate receipt, override uses saved settings',async()=>{
 const {f,a}=await studyFixture();let score=6;f.service.ai.generate=async()=>({candidates:[{content:{parts:[{text:JSON.stringify({score,passed:score>=7,critique:'Reusable evidence check',suggested_rewrite:''})}]}}]});
 const base={config:studyConfig,criteria:'Show notes for lesson {num}.'},validate=()=>f.call('/study-plan',a.token,'POST',{...base,action:'validate',provider:'gemini',model:'test'});let v=await validate();const body={...base,action:'authorize',plan_id:'plan_audit_123',created_at:new Date().toISOString(),audit:true,validation_id:v.body.id};assert.equal((await f.call('/study-plan',a.token,'POST',body)).status,409);score=8;v=await validate();body.validation_id=v.body.id;assert.equal((await f.call('/study-plan',a.token,'POST',{...body,criteria:'Different criteria'})).status,409);assert.equal((await f.call('/study-plan',a.token,'POST',body)).status,200);
 const saved=await f.call('/sync/push',a.token,'POST',{tasks:[],settings:{strict_criteria_validation:false},base_version:0,mutation_id:'study_override_settings'});assert.equal(saved.status,200);assert.equal((await f.call('/study-plan',a.token,'POST',{...body,plan_id:'plan_override_123',validation_id:null})).status,200);
});
test('Sleep delay: postpones bedtime across midnight without changing wake time or resetting allowance',()=>{
 const schedule={enabled:true,bedtime:'23:30',wake_time:'07:00'},before=Date.parse('2026-10-26T20:40:00Z'),afterMidnight=Date.parse('2026-10-26T21:15:00Z'),w=sleepWindow(schedule,before),delay={day:w.day,minutes:60};
 assert.equal(w.day,'2026-10-26');assert.equal(sleepWindow(schedule,afterMidnight).day,w.day);assert.equal(sleepLockActive(schedule,before),true);assert.equal(sleepLockActive(schedule,before,delay),false);assert.equal(sleepLockActive(schedule,afterMidnight,delay),false);
 assert.equal(sleepLockActive(schedule,Date.parse('2026-10-26T21:30:00Z'),delay),true);assert.equal(sleepLockActive(schedule,Date.parse('2026-10-27T04:00:00Z'),delay),false);
 assert.equal(sleepLockActive(schedule,Date.parse('2026-10-27T20:40:00Z'),delay),true);
});
test('Sleep delay: server persists one daily use across schedule edits and rejects invalid or stale requests',async()=>{
 const f=fixture(),a=await create(f),date=new Date(Date.now()+3*3600000),n=date.getUTCHours()*60+date.getUTCMinutes(),time=m=>String(Math.floor((m%1440)/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
 const schedule={enabled:true,bedtime:time(n+1435),wake_time:time(n+180),revision:0};assert.equal((await f.call('/sleep-lock',a.token,'POST',schedule)).status,200);
 const phone=(await f.call('/auth/phone',a.token,'POST')).body.token;assert.equal((await f.call('/status',phone)).body.sleep,true);
 assert.equal((await f.call('/sleep-lock',a.token,'POST',{action:'delay',minutes:45,revision:1})).status,400);
 const r=await f.call('/sleep-lock',a.token,'POST',{action:'delay',minutes:30,revision:1});assert.equal(r.status,200);assert.equal(r.body.delay.minutes,30);assert.equal((await f.call('/sleep-lock',a.token)).body.delay.minutes,30);assert.equal((await f.call('/status',phone)).body.sleep,false,'a sleep delay lifts the sleep line');
 assert.equal((await f.call('/sleep-lock',a.token,'POST',{action:'delay',minutes:60,revision:1})).status,409);
 assert.equal((await f.call('/sleep-lock',a.token,'POST',{...schedule,revision:1})).status,200);
 assert.equal((await f.call('/sleep-lock',a.token,'POST',{action:'delay',minutes:60,revision:2})).status,409);
 assert.equal((await f.call('/sleep-lock',a.token,'POST',{action:'delay',minutes:60,revision:0})).status,409);
});
test('Phone blocking: undated subtasks inherit rescheduled parent dates at every depth',()=>{
 const now=Date.parse('2026-10-26T09:00:00Z'),parent={id:'parent',status:'active',due_date:'today'},child={id:'child',parent_id:'parent',status:'active',due_date:''},grandchild={id:'grandchild',parent_id:'child',status:'active',due_date:''};
 const record={tasks:[parent,child,grandchild],settings:{}};
 assert.equal(evaluateStatus(record,now).device_unlocked,false);
 parent.due_date='2026-10-27';assert.equal(evaluateStatus(record,now).device_unlocked,true);
 child.due_date='2026-10-26';assert.equal(evaluateStatus(record,now).device_unlocked,false);
 child.due_date='2026-10-28';assert.equal(evaluateStatus(record,now).device_unlocked,true);
 parent.due_date='2026-10-25';assert.equal(evaluateStatus(record,now).device_unlocked,false);
});
test('Phone blocking: inheritance handles missing parents and cycles; undated tasks never lock (Phase 6.1.1)',()=>{
 const tasks=[{id:'a',parent_id:'b',status:'active',due_date:''},{id:'b',parent_id:'a',status:'active',due_date:''}];
 assert.equal(evaluateStatus({tasks,settings:{}}).device_unlocked,true);
 tasks[0].parent_id='missing';assert.equal(evaluateStatus({tasks,settings:{}}).device_unlocked,true);
 assert.equal(evaluateStatus({tasks:[{id:'standalone',status:'active',due_date:''}],settings:{}}).device_unlocked,true);
 tasks[1].due_date='today';assert.equal(evaluateStatus({tasks,settings:{}}).device_unlocked,false,'a dated ancestor still counts');
});
test('Phone blocking: syncing a postponed parent releases its undated subtasks for the existing phone token',async()=>{
 const f=fixture(),a=await create(f),phone=(await f.call('/auth/phone',a.token,'POST')).body.token;
 const tasks=[{id:'parent',title:'Parent',status:'active',due_date:'today',ai_locked:false},{id:'child',title:'Child',parent_id:'parent',status:'active',due_date:'',ai_locked:false}];
 let saved=await f.call('/sync/push',a.token,'POST',{tasks,settings:{},base_version:0,mutation_id:'date_inherit_initial'});assert.equal(saved.status,200);assert.equal((await f.call('/status',phone)).body.device_locked,true);
 tasks[0].due_date='2099-01-01';saved=await f.call('/sync/push',a.token,'POST',{tasks,settings:{},base_version:saved.body.version,mutation_id:'date_inherit_postponed'});assert.equal(saved.status,200);assert.equal((await f.call('/status',phone)).body.device_locked,false);
});
test('Sleep Lock: Riyadh overnight and daytime boundaries, disabled and invalid schedules',()=>{
 const s={enabled:true,bedtime:'23:00',wake_time:'07:00'};
 for(const [time,expected]of [['2026-10-26T19:59:59Z',false],['2026-10-26T20:00:00Z',true],['2026-10-27T03:59:59Z',true],['2026-10-27T04:00:00Z',false]])assert.equal(sleepLockActive(s,Date.parse(time)),expected,time);
 assert.equal(sleepLockActive({...s,enabled:false}),false);assert.equal(sleepLockActive({...s,wake_time:'23:00'}),false);assert.equal(sleepLockActive({...s,bedtime:'25:00'}),false);
 assert.equal(sleepLockActive({enabled:true,bedtime:'09:00',wake_time:'17:00'},Date.parse('2026-10-26T09:00:00Z')),true);
});
test('Sleep Lock: server settings, stale saves, overnight status, bypass and disabling',async()=>{
 const f=fixture(),a=await create(f);let r=await f.call('/sleep-lock',a.token);assert.equal(r.body.schedule.enabled,false);
 const current=new Date(Date.now()+3*3600000),minute=current.getUTCHours()*60+current.getUTCMinutes(),time=m=>String(Math.floor(((m+1440)%1440)/60)).padStart(2,'0')+':'+String((m+1440)%60).padStart(2,'0');
 const body={enabled:true,bedtime:time(minute-1),wake_time:time(minute+2),revision:0};r=await f.call('/sleep-lock',a.token,'POST',body);assert.equal(r.status,200);{const s=(await f.call('/status',a.token)).body;assert.equal(s.sleep,true);assert.equal(s.device_locked,false,'Sleep Lock no longer changes device_locked');}
 assert.equal((await f.call('/sleep-lock',a.token,'POST',body)).status,409);assert.equal((await f.call('/sleep-lock',a.token,'POST',{...body,wake_time:body.bedtime,revision:1})).status,400);
 const phone=(await f.call('/auth/phone',a.token,'POST')).body.token;assert.equal((await f.call('/status',phone)).body.sleep,true);assert.equal((await f.call('/sleep-lock',phone)).status,403);
 {const t=await f.service.fetch(new Request('https://worker.test/status?format=text',{headers:{Authorization:'Bearer '+phone}}));assert.equal(await t.text(),'device_locked = false\nsleep = true');}
 await f.call('/emergency',a.token,'POST',{});assert.equal((await f.call('/status',a.token)).body.sleep,false);assert.equal((await f.call('/status',phone)).body.sleep,false);assert.equal((await f.call('/status',phone)).body.device_locked,false);
 {const t=await f.service.fetch(new Request('https://worker.test/status?format=text',{headers:{Authorization:'Bearer '+phone}}));assert.equal(await t.text(),'device_locked = false\nsleep = false','a bypass frees both lines');}
 assert.equal((await f.call('/sleep-lock',a.token,'POST',{...body,enabled:false,revision:1})).status,200);
});
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
class UniverseTestD1 {
    constructor() { this.sql=new DatabaseSync(':memory:'); this.sql.exec(readFileSync(new URL('./uni/universe-schema.sql',import.meta.url),'utf8')); }
    withSession(mode) { assert.equal(mode,'first-primary'); return this; }
    prepare(sql) {
        const db=this;
        const stmt=(values=[])=>({sql,values,bind:(...args)=>stmt(args),
            first:async()=>db.sql.prepare(sql).get(...values)??null,
            all:async()=>({results:db.sql.prepare(sql).all(...values)}),
            run:async()=>({meta:db.sql.prepare(sql).run(...values)})});
        return stmt();
    }
    async batch(statements) {
        await new Promise(resolve=>setImmediate(resolve));
        if(this.beforeBatch) { const fn=this.beforeBatch; this.beforeBatch=null; await fn(); }
        this.sql.exec('BEGIN IMMEDIATE');
        try { const out=statements.map(s=>{const p=this.sql.prepare(s.sql);return p.columns().length?{results:p.all(...s.values)}:{meta:p.run(...s.values)};});this.sql.exec('COMMIT');return out; }
        catch(error) {this.sql.exec('ROLLBACK');throw error;}
    }
}
async function universeFixture() {
    const f=fixture(); Object.assign(f.env,testEnv,{UNIVERSE_FOUNDATION_ENABLED:'true',TASKITATOR_DB:new UniverseTestD1()});
    const token=await jwt();
    async function account(id,pro=false) {
        await f.storage.put('identity:'+id,{user:id});
        await f.storage.put('account:'+encodeURIComponent(id),{owner_id:id,version:0});
        if(pro)await f.storage.put('pro:entitlement:'+id,await activeLicense(id));
        return {userId:id,sessionId:'sess_'+id.slice(5)};
    }
    const owner=await account('user_A',true),db=f.env.TASKITATOR_DB;
    const handle=(id,path,body)=>f.service.universe.handle(id,path,body?'POST':'GET',body);
    const make=(id=owner,extra={})=>handle(id,'/universe/groups',{operation_id:newOperation(),title:'Study team',purpose:'Prepare together',...extra});
    const invite=async(group,actor=owner,role='member',extra={})=>{
        const token=Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
        const body={operation_id:newOperation(),token,role,...extra};
        const result=await handle(actor,'/universe/groups/'+group+'/invitations',body);
        return {token,body,result};
    };
    const accept=(id,token,extra={})=>handle(id,'/universe/invitations/accept',{operation_id:newOperation(),token,...extra});
    return {f,db,owner,token,account,handle,make,invite,accept};
}
const universeReject=(promise,code)=>assert.rejects(promise,e=>e.code==='UNIVERSE_'+code);

test('Universe: baseline remains usable with missing schema and feature disabled; capability contract is honest',async()=>{
    const u=await universeFixture();
    u.f.env.UNIVERSE_FOUNDATION_ENABLED='false';
    const caps=await u.f.call('/universe/capabilities',u.token);
    assert.equal(caps.status,200);assert.equal(caps.body.foundation,false);assert.equal(caps.body.ui,false);
    assert.equal(caps.body.capabilities.hosted_ai,false);
    assert.equal((await u.f.call('/auth/me',u.token)).status,200);
    assert.equal((await u.f.call('/universe/groups',u.token)).status,503);
    u.f.env.UNIVERSE_FOUNDATION_ENABLED='true';u.db.sql.exec('DROP TABLE universe_schema');
    assert.equal((await u.f.call('/universe/groups',u.token)).status,503);
    assert.equal((await u.f.call('/auth/me',u.token)).status,200);
});
test('Universe: authenticated Worker routes use signed Keyo status and real SQL; reject phone credentials',async()=>{
    const u=await universeFixture();
    const body={operation_id:newOperation(),title:'Team'};
    const first=await u.f.call('/universe/groups',u.token,'POST',body);
    assert.equal(first.status,200,JSON.stringify(first.body));
    const again=await u.f.call('/universe/groups',u.token,'POST',body);
    assert.equal(again.body.group_id,first.body.group_id);assert.equal(again.body.replayed,true);
    assert.equal((await u.f.call('/universe/groups',null)).status,401);
    assert.equal((await u.f.call('/universe/groups','phone_'+ 'a'.repeat(64))).status,401);
    const list=await u.f.call('/universe/groups',u.token);assert.equal(list.body.groups.length,1);
    assert.equal((await u.f.call('/universe/groups',u.token,'POST',{...body,owner_id:'user_B'})).status,400);
    assert.equal((await u.f.call('/universe/reviews',u.token,'POST',{})).status,404);
});
test('Universe: Free and expired Pro cannot create or reserve; failed entitlement never becomes Pro',async()=>{
    const u=await universeFixture(),free=await u.account('user_Free');
    await universeReject(u.make(free),'PRO_REQUIRED');
    await u.f.storage.put('pro:entitlement:user_A',await activeLicense('user_A',{expiresAt:Date.now()-1000}));
    // Explicit confirmed expiration avoids any simulated provider refresh.
    await u.f.storage.put('pro:entitlement:user_A',{...(await u.f.storage.get('pro:entitlement:user_A')),status:'revoked'});
    await universeReject(u.make(),'PRO_REQUIRED');
    await universeReject(u.handle(free,'/universe/reservations',{operation_id:newOperation()}),'PRO_REQUIRED');
    u.f.service.pro.licenses.resolve=async()=>({status:'active',tier:'pro',expires_at:Date.now()-1000});
    await universeReject(u.make(),'PRO_REQUIRED');
    u.f.service.pro.licenses.resolve=async()=>{throw Object.assign(new Error('Verification unavailable'),{status:503,code:'KEYO_UNAVAILABLE'});};
    await assert.rejects(u.make(),/Verification unavailable/);
    assert.equal(u.db.sql.prepare('SELECT count(*) n FROM universe_groups').get().n,0);
});
test('Universe: concurrent creates and reserved imports share the two owned slots; no partial operation survives rollback',async()=>{
    const u=await universeFixture();
    const results=await Promise.allSettled(Array.from({length:8},()=>u.make()));
    assert.equal(results.filter(r=>r.status==='fulfilled').length,2);
    assert.equal(u.db.sql.prepare('SELECT count(*) n FROM universe_groups').get().n,2);
    assert.equal(u.db.sql.prepare('SELECT count(*) n FROM universe_operations').get().n,2);
    const b=await u.account('user_B',true);
    const reservation=await u.handle(b,'/universe/reservations',{operation_id:'reserve_slot_one'});
    await u.make(b);await universeReject(u.make(b),'OWNED_CAP');
    const replay=await u.handle(b,'/universe/reservations',{operation_id:'reserve_slot_one'});
    assert.equal(replay.reservation_id,reservation.reservation_id);
    u.db.sql.prepare('UPDATE universe_reservations SET expires_at=0 WHERE id=?').run(reservation.reservation_id);
    await u.make(b);
});
test('Universe: invitation hashes, expiry, current issuer role, immutable owner and direct role checks',async()=>{
    const u=await universeFixture(),g=await u.make(),member=await u.account('user_M'),outsider=await u.account('user_O');
    const i=await u.invite(g.group_id);const a=await u.accept(member,i.token,{operation_id:'accept_member_one'});
    assert.equal(a.role,'member');assert.equal((await u.accept(member,i.token,{operation_id:'accept_member_one'})).replayed,true);
    await universeReject(u.accept(outsider,i.token),'INVITE_INVALID');
    assert.equal(u.db.sql.prepare('SELECT token_hash FROM universe_invitations').get().token_hash.length,64);
    assert.ok(!JSON.stringify(u.db.sql.prepare('SELECT * FROM universe_operations').all()).includes(i.token));
    await universeReject(u.invite(g.group_id,member),'ACCESS_DENIED');
    await universeReject(u.handle(outsider,'/universe/groups/'+g.group_id),'ACCESS_DENIED');
    await universeReject(u.handle(member,'/universe/groups/uni_forged'),'ACCESS_DENIED');
    assert.throws(()=>u.db.sql.prepare('UPDATE universe_groups SET owner_id=? WHERE id=?').run(member.userId,g.group_id),/U_OWNER_IMMUTABLE/);
    assert.throws(()=>u.db.sql.prepare("UPDATE universe_members SET role='member' WHERE role='owner'").run(),/U_OWNER_IMMUTABLE/);
    assert.throws(()=>u.db.sql.prepare("DELETE FROM universe_members WHERE role='owner'").run(),/U_OWNER_IMMUTABLE/);
    const expired=await u.invite(g.group_id);u.db.sql.prepare('UPDATE universe_invitations SET expires_at=0 WHERE id=?').run(expired.result.invitation_id);
    await universeReject(u.accept(outsider,expired.token),'INVITE_INVALID');
    const ai=await u.invite(g.group_id,u.owner,'admin'),admin=await u.account('user_Admin');await u.accept(admin,ai.token);
    await universeReject(u.invite(g.group_id,admin,'admin'),'ROLE_DENIED');
    const issued=await u.invite(g.group_id,admin);
    u.db.sql.prepare("UPDATE universe_members SET role='member' WHERE account_id=?").run(admin.userId);
    await universeReject(u.accept(outsider,issued.token),'ROLE_DENIED');
});
test('Universe: parallel accepts enforce twenty participants and preserve rejected invitations',async()=>{
    const u=await universeFixture(),g=await u.make();
    const inputs=[];
    for(let n=0;n<24;n++)inputs.push([await u.account('user_P'+n),(await u.invite(g.group_id)).token]);
    const results=await Promise.allSettled(inputs.map(([a,t])=>u.accept(a,t)));
    assert.equal(results.filter(r=>r.status==='fulfilled').length,20);
    assert.equal(u.db.sql.prepare("SELECT count(*) n FROM universe_members WHERE role<>'owner'").get().n,20);
    assert.equal(u.db.sql.prepare('SELECT count(*) n FROM universe_invitations WHERE accepted_by IS NULL').get().n,4);
});
test('Universe: Free joins two and Pro joins seven additional; owned groups do not count',async()=>{
    const u=await universeFixture(),free=await u.account('user_Free'),pro=await u.account('user_Pro',true);
    await u.make(pro);await u.make(pro);
    const groups=[];
    for(let n=0;n<8;n++){const owner=await u.account('user_Owner'+n,true);groups.push([owner,(await u.make(owner)).group_id]);}
    const freeInvites=[],proInvites=[];
    for(const [owner,g] of groups){freeInvites.push((await u.invite(g,owner)).token);proInvites.push((await u.invite(g,owner)).token);}
    const frees=await Promise.allSettled(freeInvites.map(t=>u.accept(free,t)));
    const pros=await Promise.allSettled(proInvites.map(t=>u.accept(pro,t)));
    assert.equal(frees.filter(r=>r.status==='fulfilled').length,2);assert.equal(pros.filter(r=>r.status==='fulfilled').length,7);
    assert.equal((await u.handle(pro,'/universe/groups')).groups.length,9);
});
test('Universe: simultaneous duplicate acceptance creates one membership and rejects operation ID reuse',async()=>{
    const u=await universeFixture(),g=await u.make(),m=await u.account('user_M'),i=await u.invite(g.group_id);
    const results=await Promise.all([u.accept(m,i.token,{operation_id:'same_accept_id'}),u.accept(m,i.token,{operation_id:'same_accept_id'})]);
    assert.equal(results.filter(r=>r.replayed).length,1);
    const another=await u.invite(g.group_id);
    await universeReject(u.accept(m,another.token,{operation_id:'same_accept_id'}),'OPERATION_CONFLICT');
    assert.equal(u.db.sql.prepare('SELECT count(*) n FROM universe_members WHERE account_id=?').get(m.userId).n,1);
});
test('Universe: deletion between authorization and commit rolls back every write and hides owned groups',async()=>{
    const u=await universeFixture(),g=await u.make(),m=await u.account('user_M'),i=await u.invite(g.group_id);
    await u.accept(m,i.token);
    u.db.beforeBatch=()=>u.f.service.universe.blockAccount(u.owner.userId);
    await universeReject(u.make(),'ACCOUNT_BLOCKED');
    await universeReject(u.handle(m,'/universe/groups/'+g.group_id),'ACCESS_DENIED');
    assert.equal((await u.handle(m,'/universe/groups')).groups.length,0);
    assert.equal(u.db.sql.prepare('SELECT count(*) n FROM universe_groups').get().n,1);
    await universeReject(u.make(),'ACCOUNT_BLOCKED');
    assert.throws(()=>u.db.sql.prepare('UPDATE universe_accounts SET blocked=0 WHERE account_id=?').run(u.owner.userId),/U_ACCOUNT_BLOCKED/);
});
test('Universe: real account deletion fences D1 before acceptance, even when feature is disabled',async()=>{
    const u=await universeFixture(); await u.make();u.f.env.ACCOUNT_DELETION_ENABLED='true';
    const proof=await verifiedDeletion(u.f,u.token,'user_A','rv_universe_delete');
    u.f.env.UNIVERSE_FOUNDATION_ENABLED='false';
    const result=await u.f.call('/auth/account',proof.token,'DELETE',proof);
    assert.equal(result.status,200,JSON.stringify(result.body));
    assert.equal(u.db.sql.prepare('SELECT blocked FROM universe_accounts WHERE account_id=?').get('user_A').blocked,1);
});
test('Universe: removed members and blocked invitees lose access; guards abort even after operation insert',async()=>{
    const u=await universeFixture(),g=await u.make(),m=await u.account('user_M'),i=await u.invite(g.group_id);
    await u.accept(m,i.token);
    u.db.sql.prepare('DELETE FROM universe_members WHERE account_id=?').run(m.userId);
    await universeReject(u.handle(m,'/universe/groups/'+g.group_id+'/members'),'ACCESS_DENIED');
    const newMember=await u.account('user_New'),fresh=await u.invite(g.group_id);
    const before=u.db.sql.prepare('SELECT count(*) n FROM universe_operations').get().n;
    u.db.beforeBatch=()=>u.f.service.universe.blockAccount(newMember.userId);
    await universeReject(u.accept(newMember,fresh.token),'ACCOUNT_BLOCKED');
    assert.equal(u.db.sql.prepare('SELECT count(*) n FROM universe_operations').get().n,before);
    assert.equal(u.db.sql.prepare('SELECT accepted_by FROM universe_invitations WHERE id=?').get(fresh.result.invitation_id).accepted_by,null);
});
test('Universe: reapplying additive schema preserves groups, operations and deletion tombstones',async()=>{
    const u=await universeFixture();await u.make();await u.f.service.universe.blockAccount('user_Blocked');
    u.db.sql.exec(readFileSync(new URL('./uni/universe-schema.sql',import.meta.url),'utf8'));
    assert.equal(u.db.sql.prepare('SELECT count(*) n FROM universe_groups').get().n,1);
    assert.equal(u.db.sql.prepare('SELECT count(*) n FROM universe_operations').get().n,1);
    assert.equal(u.db.sql.prepare('SELECT blocked FROM universe_accounts WHERE account_id=?').get('user_Blocked').blocked,1);
});
test('Universe: changed issuer authority at final commit and simultaneous reservation/create cannot bypass guards',async()=>{
    const u=await universeFixture(),g=await u.make(),admin=await u.account('user_Admin');
    await u.accept(admin,(await u.invite(g.group_id,u.owner,'admin')).token);
    const before=u.db.sql.prepare('SELECT count(*) n FROM universe_invitations').get().n;
    u.db.beforeBatch=()=>u.db.sql.prepare("UPDATE universe_members SET role='member' WHERE account_id=?").run(admin.userId);
    await universeReject(u.invite(g.group_id,admin),'ROLE_DENIED');
    assert.equal(u.db.sql.prepare('SELECT count(*) n FROM universe_invitations').get().n,before);
    const b=await u.account('user_B',true);
    const results=await Promise.allSettled([u.make(b),u.make(b),u.handle(b,'/universe/reservations',{operation_id:newOperation()}),u.handle(b,'/universe/reservations',{operation_id:newOperation()})]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,2);
    const used=u.db.sql.prepare('SELECT (SELECT count(*) FROM universe_groups WHERE owner_id=?)+(SELECT count(*) FROM universe_reservations WHERE account_id=?) n').get(b.userId,b.userId).n;
    assert.equal(used,2);
});
test('Universe: invalid deletion approval never fences group access; failed fencing never accepts personal deletion',async()=>{
    const u=await universeFixture();await u.make();
    const proof=await verifiedDeletion(u.f,u.token,'user_A','rv_universe_failure');
    const invalid=await u.f.call('/auth/account',proof.token,'DELETE',{...proof,verification_id:'a'.repeat(64)});
    assert.equal(invalid.status,403);
    assert.equal(u.db.sql.prepare('SELECT blocked FROM universe_accounts WHERE account_id=?').get('user_A').blocked,0);
    const original=u.f.service.universe.blockAccount.bind(u.f.service.universe);
    u.f.service.universe.blockAccount=async()=>{throw Object.assign(new Error('Unavailable'),{status:503,code:'UNIVERSE_UNAVAILABLE'});};
    const failed=await u.f.call('/auth/account',proof.token,'DELETE',proof);assert.equal(failed.status,503);
    assert.equal(await u.f.service.deletion.marker(u.owner),undefined);
    assert.equal((await u.f.storage.get('account:user_A')).deleting,undefined);
    u.f.service.universe.blockAccount=original;
    const retried=await u.f.call('/auth/account',proof.token,'DELETE',proof);assert.equal(retried.status,200);
});
test('Universe: a second invitation cannot alter an existing member role and remains unconsumed',async()=>{
    const u=await universeFixture(),g=await u.make(),m=await u.account('user_M');
    await u.accept(m,(await u.invite(g.group_id)).token);
    const promotion=await u.invite(g.group_id,u.owner,'admin');
    await universeReject(u.accept(m,promotion.token),'ALREADY_MEMBER');
    assert.equal(u.db.sql.prepare('SELECT role FROM universe_members WHERE account_id=?').get(m.userId).role,'member');
    assert.equal(u.db.sql.prepare('SELECT accepted_by FROM universe_invitations WHERE id=?').get(promotion.result.invitation_id).accepted_by,null);
});
test('Universe: invitation removed before final update cannot return a false success after a zero-row write',async()=>{
    const u=await universeFixture(),g=await u.make(),m=await u.account('user_M'),i=await u.invite(g.group_id);
    const before=u.db.sql.prepare('SELECT count(*) n FROM universe_operations').get().n;
    u.db.beforeBatch=()=>u.db.sql.prepare('DELETE FROM universe_invitations WHERE id=?').run(i.result.invitation_id);
    await universeReject(u.accept(m,i.token),'INVITE_INVALID');
    assert.equal(u.db.sql.prepare('SELECT count(*) n FROM universe_operations').get().n,before);
    assert.equal(u.db.sql.prepare('SELECT count(*) n FROM universe_members WHERE account_id=?').get(m.userId).n,0);
});

async function universe2Fixture(){const u=await universeFixture();u.db.sql.exec(readFileSync(new URL('./uni/universe-phase2.sql',import.meta.url),'utf8'));return u;}
async function releaseFixture(){
 const u=await workFixture();for(const file of ['universe-phase4.sql','universe-phase5.sql'])u.db.sql.exec(readFileSync(new URL('./uni/'+file,import.meta.url),'utf8'));
 u.f.env.TASKITATOR_EVIDENCE.put=async(k,v)=>u.objects.set(k,typeof v==='string'?new TextEncoder().encode(v):new Uint8Array(v));
 const route='/universe/groups/'+u.gid,svc=u.f.service.universe;
 const call=(suffix,body,actor=u.owner)=>u.handle(actor,route+suffix,body?{operation_id:newOperation(),...body}:undefined);
 return {...u,route,svc,call};
}
test('Major Phase 5: schema reapplies, capabilities do not need AI credentials',async()=>{
 const u=await releaseFixture();u.db.sql.exec(readFileSync(new URL('./uni/universe-phase5.sql',import.meta.url),'utf8'));const c=await u.handle(u.owner,'/universe/capabilities');assert.equal(c.capabilities.locking,true);assert.equal(c.capabilities.portability,true);assert.equal(c.capabilities.personal_ai,false);
});
test('Major Phase 5: explicit consent, notice, pending proof release and withdrawal',async()=>{
 const u=await releaseFixture();const d=JSON.parse(u.db.sql.prepare('SELECT data FROM universe_tasks WHERE id=?').get(u.task.id).data);d.due_at=Date.now()-1000;d.allow_late=true;u.db.sql.prepare('UPDATE universe_tasks SET data=? WHERE id=?').run(JSON.stringify(d),u.task.id);
 assert.equal((await u.svc.lockStatus(u.member.userId)).locked,false);
 await u.call('/locks/'+u.assignment.id,{eligible:true,revision:1,task_revision:1});await u.call('/consent',{enabled:true},u.member);
 assert.equal((await u.svc.lockStatus(u.member.userId)).locked,false);
 await u.call('/locks/'+u.assignment.id+'/accept',{revision:1,task_revision:1},u.member);assert.equal((await u.svc.lockStatus(u.member.userId)).locked,true);
 await u.submit();assert.equal((await u.svc.lockStatus(u.member.userId)).locked,false);
 await u.call('/consent',{enabled:false},u.member);assert.equal((await u.svc.lockStatus(u.member.userId)).locked,false);
});
test('Major Phase 5: Shared work, unauthorized eligibility and missing deadline rejected',async()=>{
 const u=await releaseFixture();await universeReject(u.call('/locks/'+u.assignment.id,{eligible:true,revision:1,task_revision:1}),'LOCK');
 const d={...u.data,due_at:Date.now()-1000};const t=await u.post('/tasks',d),a=u.db.sql.prepare('SELECT * FROM universe_assignments WHERE task_id=?').get(t.id);
 await universeReject(u.call('/locks/'+a.id,{eligible:true,revision:1,task_revision:1},u.member),'ROLE_DENIED');
 const shared=await u.post('/tasks',{...d,mode:'shared'}),s=u.db.sql.prepare('SELECT * FROM universe_assignments WHERE task_id=?').get(shared.id);await universeReject(u.call('/locks/'+s.id,{eligible:true,revision:1,task_revision:1}),'LOCK');
});
test('Major Phase 5: three eligible assignments cap and membership departure revoke consent',async()=>{
 const u=await releaseFixture();for(let i=0;i<4;i++){const t=await u.post('/tasks',{...u.data,due_at:Date.now()+1000}),a=u.db.sql.prepare('SELECT * FROM universe_assignments WHERE task_id=?').get(t.id);if(i<3)await u.call('/locks/'+a.id,{eligible:true,revision:1,task_revision:1});else await universeReject(u.call('/locks/'+a.id,{eligible:true,revision:1,task_revision:1}),'LOCK_CAP');}
 await u.call('/consent',{enabled:true},u.member);const g=(await u.handle(u.owner,u.route)).group;await u.handle(u.owner,u.route+'/remove',{operation_id:newOperation(),revision:g.revision,target_id:u.member.userId});assert.equal(u.db.sql.prepare('SELECT count(*) n FROM universe_lock_consent').get().n,0);
});
test('Major Phase 5: group status failure releases group contribution and reports degradation',async()=>{
 const u=await releaseFixture();u.svc.lifecycle=async()=>{throw Error('Unavailable');};assert.deepEqual(await u.svc.lockStatus(u.member.userId),{locked:false,count:0,degraded:false});
 await u.db.prepare('DROP TABLE universe_lock_consent').run();assert.deepEqual(await u.svc.lockStatus(u.member.userId),{locked:false,degraded:true});
});
test('Major Phase 5: discussion plain text, deduplication, revision and author restrictions',async()=>{
 const u=await releaseFixture(),b={operation_id:newOperation(),body:'<script>never execute</script>'};const c=await u.call('/discussion',b,u.member);assert.equal((await u.call('/discussion',b,u.member)).id,c.id);assert.equal(u.db.sql.prepare('SELECT count(*) n FROM universe_comments').get().n,1);
 await universeReject(u.call('/discussion/'+c.id+'/edit',{revision:1,body:'hijack'}),'ROLE');
 await u.call('/discussion/'+c.id+'/edit',{revision:1,body:'Updated'},u.member);await universeReject(u.call('/discussion/'+c.id+'/edit',{revision:1,body:'stale'},u.member),'REVISION');
 await u.call('/discussion/'+c.id+'/moderate',{revision:2,reason:'Off topic'});assert.equal((await u.call('/discussion')).comments[0].body,'[Removed by moderation]');
});
test('Major Phase 5: discussion replies stay in group/task and removal ends read access',async()=>{
 const u=await releaseFixture(),c=await u.call('/discussion',{body:'Task thread',task_id:u.task.id});await universeReject(u.call('/discussion',{body:'Bad reply',parent_id:c.id},u.member),'THREAD');await u.call('/discussion',{body:'Good reply',parent_id:c.id,task_id:u.task.id},u.member);
 const g=(await u.handle(u.owner,u.route)).group;await u.handle(u.owner,u.route+'/remove',{operation_id:newOperation(),revision:g.revision,target_id:u.member.userId});await universeReject(u.call('/discussion',undefined,u.member),'ACCESS_DENIED');
});
test('Major Phase 5: content backup imports fresh IDs, does not restore members or locks, finish is retryable',async()=>{
 const u=await releaseFixture(),e=await u.call('/transfer',{full:false}),{manifest}=await u.call('/transfer/'+e.id);assert.equal(manifest.files.length,0);const stage=await u.handle(u.owner,'/universe/imports',{operation_id:newOperation(),manifest});
 const finish=()=>u.handle(u.owner,'/universe/imports/'+stage.id+'/finish',{operation_id:newOperation()});const r=await finish();assert.notEqual(r.group_id,u.gid);assert.deepEqual(await finish(),r);const members=u.db.sql.prepare('SELECT * FROM universe_members WHERE group_id=?').all(r.group_id);assert.equal(members.length,1);assert.equal(members[0].role,'owner');
 const t=u.db.sql.prepare('SELECT * FROM universe_tasks WHERE group_id=?').get(r.group_id),d=JSON.parse(t.data);assert.notEqual(t.id,u.task.id);assert.equal(d.due_at,null);assert.equal(d.ai_required,false);assert.equal(u.db.sql.prepare('SELECT count(*) n FROM universe_lock_consent WHERE group_id=?').get(r.group_id).n,0);
});
test('Major Phase 5: export revision fences edits and non-managers cannot export',async()=>{
 const u=await releaseFixture();await universeReject(u.call('/transfer',{full:true},u.member),'ROLE_DENIED');const e=await u.call('/transfer',{full:false});await u.post('/projects',{title:'New'});await universeReject(u.call('/transfer/'+e.id),'REVISION');
});
test('Major Phase 5: interrupted import cancellation releases the existing reservation',async()=>{
 const u=await releaseFixture(),e=await u.call('/transfer',{full:false}),{manifest}=await u.call('/transfer/'+e.id);const r=await u.handle(u.owner,'/universe/imports',{operation_id:newOperation(),manifest});assert.equal(u.db.sql.prepare('SELECT count(*) n FROM universe_reservations').get().n,1);await u.handle(u.owner,'/universe/imports/'+r.id+'/cancel',{operation_id:newOperation()});assert.equal(u.db.sql.prepare('SELECT count(*) n FROM universe_reservations').get().n,0);await universeReject(u.handle(u.owner,'/universe/imports/'+r.id+'/finish',{operation_id:newOperation()}),'TRANSFER');
});
test('Major Phase 5: imports reject corrupt schemas, dangling IDs and duplicate resources',async()=>{
 const u=await releaseFixture(),e=await u.call('/transfer',{full:false}),{manifest}=await u.call('/transfer/'+e.id);assert.throws(()=>u.svc.validateManifest({...manifest,version:9}));const broken=structuredClone(manifest);broken.tasks[0].project_id='missing';assert.throws(()=>u.svc.validateManifest(broken));const duplicate=structuredClone(manifest);duplicate.projects.push(duplicate.projects[0]);assert.throws(()=>u.svc.validateManifest(duplicate));assert.equal(u.db.sql.prepare('SELECT count(*) n FROM universe_reservations').get().n,0);
});
test('Major Phase 5: phone status combines group locks and keeps Emergency Bypass and text contract',async()=>{
 const f=fixture(),a=await create(f);f.service.universe.lockStatus=async()=>({locked:true,count:1,degraded:false});const s=await f.call('/status',a.token);assert.equal(s.body.device_locked,true);assert.equal(s.body.universe_locks,1);const text=await f.service.fetch(new Request('https://worker.test/status?format=text',{headers:{Authorization:'Bearer '+a.token}}));assert.equal(await text.text(),'device_locked = true\nsleep = false');await f.call('/emergency',a.token,'POST',{});assert.equal((await f.call('/status',a.token)).body.device_locked,false);
});
test('Major Phase 5: group outage does not erase unfinished personal requirements',async()=>{
 const {f,a}=await setup();f.service.universe.lockStatus=async()=>({locked:false,degraded:true});const s=await f.call('/status',a.token);assert.equal(s.body.device_locked,true);assert.equal(s.body.universe_degraded,true);
});
test('Major Phase 5: explicit author permission fences proof exports and revoked permissions invalidate snapshot',async()=>{
 const u=await releaseFixture(),bytes=new TextEncoder().encode('Proof'),hash=Buffer.from(await crypto.subtle.digest('SHA-256',bytes)).toString('hex');const f=await u.post('/files',{task_id:u.task.id,assignment_id:u.assignment.id,task_revision:1,kind:'proof',name:'proof.txt',mime:'text/plain',size:bytes.length,hash},u.member);await u.post('/files/'+f.id+'/upload',{data:Buffer.from(bytes).toString('base64')},u.member);await u.post('/assignments/'+u.assignment.id+'/submit',{revision:1,task_revision:1,text:'Finished',files:[f.id]},u.member);
 let e=await u.call('/transfer',{full:true}),m=await u.call('/transfer/'+e.id);assert.equal(m.manifest.files.length,0);await universeReject(u.call('/transfer/'+f.id,{allowed:true}),'EXPORT');await u.call('/transfer/'+f.id,{allowed:true},u.member);e=await u.call('/transfer',{full:true});m=await u.call('/transfer/'+e.id);assert.equal(m.manifest.files.length,1);const read=await u.call('/transfer/'+e.id+'/file',{file_id:f.id});assert.equal(Buffer.from(read.data,'base64').toString(),'Proof');await u.call('/transfer/'+f.id,{allowed:false},u.member);await universeReject(u.call('/transfer/'+e.id+'/file',{file_id:f.id}),'REVISION');
});
test('Major Phase 5: attachment hashes, import resume status and historical download isolation',async()=>{
 const u=await releaseFixture(),e=await u.call('/transfer',{full:false}),{manifest}=await u.call('/transfer/'+e.id),bytes=new TextEncoder().encode('Reference');manifest.files=[{id:'file_import',name:'sample.txt',mime:'text/plain',size:bytes.length,hash:Buffer.from(await crypto.subtle.digest('SHA-256',bytes)).toString('hex'),kind:'reference',task_id:manifest.tasks[0].id}];
 const r=await u.handle(u.owner,'/universe/imports',{operation_id:newOperation(),manifest}),path='/universe/imports/'+r.id;await universeReject(u.handle(u.owner,path+'/finish',{operation_id:newOperation()}),'FILES');await universeReject(u.handle(u.owner,path+'/file',{operation_id:newOperation(),file_id:'file_import',data:Buffer.from('bad').toString('base64')}),'HASH');await u.handle(u.owner,path+'/file',{operation_id:newOperation(),file_id:'file_import',data:Buffer.from(bytes).toString('base64')});assert.equal((await u.handle(u.owner,path)).files[0].uploaded,1);const done=await u.handle(u.owner,path+'/finish',{operation_id:newOperation()}),archives=await u.handle(u.owner,'/universe/groups/'+done.group_id+'/archive');assert.equal(archives.archives[0].id,r.id);await universeReject(u.handle(u.member,'/universe/groups/'+done.group_id+'/archive'),'ACCESS_DENIED');
});
async function workFixture(mode='everyone') {
 const u=await universe2Fixture();u.db.sql.exec(readFileSync(new URL('./uni/universe-phase3.sql',import.meta.url),'utf8'));
 const objects=new Map();u.f.env.TASKITATOR_EVIDENCE={put:async(k,v)=>objects.set(k,new Uint8Array(v)),get:async k=>objects.has(k)?{arrayBuffer:async()=>objects.get(k).buffer}:null,delete:async k=>objects.delete(k)};
 const gid=(await u.make()).group_id,member=await u.account('user_M');await u.accept(member,(await u.invite(gid)).token);
 const base='/universe/groups/'+gid+'/work';
 const post=(path,body={},actor=u.owner)=>u.handle(actor,base+path,{operation_id:newOperation(),...body});
 const project=await post('/projects',{title:'Project'});
 const data={project_id:project.id,title:'Task',criteria:'Show the finished work',mode,members:[member.userId],reviewer_roles:['owner','admin','reviewer']};
 const task=await post('/tasks',data);const assignment=u.db.sql.prepare('SELECT * FROM universe_assignments WHERE task_id=?').get(task.id);
 const submit=()=>post('/assignments/'+assignment.id+'/submit',{revision:1,task_revision:1,text:'Completed'},member);
 return {...u,gid,member,post,base,task,assignment,data,objects,submit};
}
test('Phase 3: repeatable schema, separate assignments, Shared state and no implicit late join',async()=>{
 const u=await workFixture();u.db.sql.exec(readFileSync(new URL('./uni/universe-phase3.sql',import.meta.url),'utf8'));
 const later=await u.account('user_Later');await u.accept(later,(await u.invite(u.gid)).token);
 assert.equal(u.db.sql.prepare('SELECT count(*) n FROM universe_assignments').get().n,1);
 const shared=await u.post('/tasks',{...u.data,mode:'shared',members:[u.member.userId,later.userId]});
 const assignments=u.db.sql.prepare('SELECT * FROM universe_assignments WHERE task_id=?').all(shared.id);assert.equal(assignments.length,1);assert.equal(assignments[0].account_id,null);
 const everyone=await u.post('/tasks',{...u.data,members:[u.member.userId,later.userId]});assert.equal(u.db.sql.prepare('SELECT count(*) n FROM universe_assignments WHERE task_id=?').get(everyone.id).n,2);
 await universeReject(u.post('/tasks',{...u.data,ai_required:true}),'AI_UNAVAILABLE');
});
test('Phase 3: submission idempotency, concurrent decisions and history after reopening',async()=>{
 const u=await workFixture();const body={operation_id:newOperation(),revision:1,task_revision:1,text:'Completed'};
 const submit=()=>u.handle(u.member,u.base+'/assignments/'+u.assignment.id+'/submit',body);
 const first=await submit();assert.equal((await submit()).id,first.id);
 const reviews=await Promise.allSettled(['approved','rejected'].map(decision=>u.post('/assignments/'+u.assignment.id+'/review',{revision:2,task_revision:1,decision,reason:'Reviewed'})));
 assert.equal(reviews.filter(r=>r.status==='fulfilled').length,1);
 await u.post('/assignments/'+u.assignment.id+'/reopen',{revision:3,task_revision:1,reason:'Verify again'});
 assert.equal(u.db.sql.prepare('SELECT state FROM universe_assignments WHERE id=?').get(u.assignment.id).state,'open');assert.equal(u.db.sql.prepare('SELECT count(*) n FROM universe_submissions').get().n,1);
});
test('Phase 3: revision edit invalidates pending review and prevents member erasure',async()=>{
 const u=await workFixture();await u.submit();
 await universeReject(u.post('/assignments/'+u.assignment.id+'/review',{revision:2,task_revision:1,decision:'approved',reason:'Self'},u.member),'ROLE_DENIED');
 await u.post('/tasks/'+u.task.id+'/edit',{...u.data,revision:1,criteria:'New criteria'});
 await universeReject(u.post('/assignments/'+u.assignment.id+'/review',{revision:2,task_revision:1,decision:'approved',reason:'Stale'}),'REVISION');
 assert.equal(u.db.sql.prepare('SELECT state FROM universe_assignments WHERE id=?').get(u.assignment.id).state,'cancelled');
});
test('Phase 3: a role change at commit rolls back task writes and acknowledgements',async()=>{
 const u=await workFixture(),admin=await u.account('user_Admin');await u.accept(admin,(await u.invite(u.gid,u.owner,'admin')).token);
 u.db.beforeBatch=()=>u.db.sql.prepare("UPDATE universe_members SET role='member' WHERE account_id=?").run(admin.userId);
 await universeReject(u.post('/projects',{title:'Forbidden'},admin),'ACCESS_DENIED');assert.equal(u.db.sql.prepare('SELECT count(*) n FROM universe_projects').get().n,1);
});
test('Phase 3: submission dates, selected assignees, and self-review are enforced',async()=>{
 const u=await workFixture('shared');
 await universeReject(u.post('/assignments/'+u.assignment.id+'/submit',{revision:1,task_revision:1,text:'Unassigned'},u.owner),'ROLE_DENIED');
 const task=await u.post('/tasks',{...u.data,members:[u.owner.userId],start_at:Date.now()+3600000});
 const a=u.db.sql.prepare('SELECT * FROM universe_assignments WHERE task_id=?').get(task.id);
 await universeReject(u.post('/assignments/'+a.id+'/submit',{revision:1,task_revision:1,text:'Too early'}),'DATES');
 const next=await u.post('/tasks',{...u.data,members:[u.owner.userId]});const b=u.db.sql.prepare('SELECT * FROM universe_assignments WHERE task_id=?').get(next.id);
 await u.post('/assignments/'+b.id+'/submit',{revision:1,task_revision:1,text:'Mine'});
 await universeReject(u.post('/assignments/'+b.id+'/review',{revision:2,task_revision:1,decision:'approved',reason:'Self'}),'SELF_REVIEW');
});
test('Phase 3: failed R2 upload leaves staged data recoverable and reference changes reset review',async()=>{
 const u=await workFixture(),bytes=Buffer.from('reference'),file=await u.post('/files',{task_id:u.task.id,task_revision:1,kind:'reference',name:'ref.txt',mime:'text/plain',size:bytes.length,hash:await sha256('reference')});
 const put=u.f.env.TASKITATOR_EVIDENCE.put;u.f.env.TASKITATOR_EVIDENCE.put=async()=>{throw Error('R2 unavailable');};
 const body={operation_id:newOperation(),data:bytes.toString('base64')};
 await assert.rejects(u.handle(u.owner,u.base+'/files/'+file.id+'/upload',body),/R2 unavailable/);
 assert.equal(u.db.sql.prepare('SELECT state FROM universe_files WHERE id=?').get(file.id).state,'staged');
 u.f.env.TASKITATOR_EVIDENCE.put=put;await u.handle(u.owner,u.base+'/files/'+file.id+'/upload',body);
 await u.submit();await u.post('/files/'+file.id+'/attach',{task_revision:1});
 const state=await u.handle(u.owner,u.base+'/assignments/'+u.assignment.id);assert.equal(state.task.revision,2);assert.equal(state.assignment.state,'open');assert.equal(state.references[0].id,file.id);
 await universeReject(u.post('/assignments/'+u.assignment.id+'/review',{revision:2,task_revision:1,decision:'approved',reason:'Old'}),'REVISION');
});
test('Phase 3: submission deletion and expired retention scrub bytes and text',async()=>{
 const u=await workFixture(),f=await proofUpload(u);await u.post('/assignments/'+u.assignment.id+'/submit',{revision:1,task_revision:1,text:'private text',files:[f.id]},u.member);
 await u.post('/assignments/'+u.assignment.id+'/review',{revision:2,task_revision:1,decision:'rejected',reason:'Retry'});
 u.db.sql.prepare('UPDATE universe_submissions SET retain_until=1').run();
 await universeReject(u.handle(u.owner,u.base+'/files/'+f.id),'EXPIRED');
 await u.f.service.universe.cleanup();assert.equal(u.objects.size,0);assert.equal(u.db.sql.prepare('SELECT data FROM universe_submissions').get().data,'{}');
});
async function universe4Fixture({mode='everyone',human=false,pro=false}={}){
 const u=await workFixture(mode);u.db.sql.exec(readFileSync(new URL('./uni/universe-phase4.sql',import.meta.url),'utf8'));
 Object.assign(u.f.env,{UNIVERSE_GEMINI_MODEL:'gemini-3.5-flash-lite',UNIVERSE_AI_MODEL_VERIFIED:'true',UNIVERSE_INPUT_NANODOLLARS_PER_TOKEN:'100',UNIVERSE_OUTPUT_NANODOLLARS_PER_TOKEN:'500',UNIVERSE_HOSTED_ENABLED:'true',UNIVERSE_HOSTED_MONTHLY_SPEND_NANODOLLARS:'1000000000',UNIVERSE_GEMINI_API_KEY:'test-only-hosted'});
 if(pro)await u.f.storage.put('pro:entitlement:'+u.member.userId,await activeLicense(u.member.userId));
 const task=await u.post('/tasks',{...u.data,ai_required:true,human_required:human});
 const assignment=u.db.sql.prepare('SELECT * FROM universe_assignments WHERE task_id=?').get(task.id);
 const submission=await u.post('/assignments/'+assignment.id+'/submit',{revision:1,task_revision:1,text:'Completed'},u.member);
 const svc=u.f.service.universe,calls=[];let response={candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({verdict:'approved',reason:'All criteria met.'})}]}}],usageMetadata:{promptTokenCount:100,candidatesTokenCount:50,totalTokenCount:150}};
 svc.credentials=async(id,mode)=>({key:'test-'+mode,version:'version1'});
 svc.provider=async(key,model,action,payload)=>{calls.push({key,model,action,payload});return action==='countTokens'?{totalTokens:100}:structuredClone(response);};
 const aiBase='/universe/groups/'+u.gid+'/ai';
 const quote=(mode='personal',body={})=>u.handle(u.member,aiBase+'/'+assignment.id+'/quote',{operation_id:newOperation(),mode,...body});
 const approve=(q,body={})=>u.handle(u.member,aiBase+'/'+q.id+'/approve',{operation_id:newOperation(),accept_max_credits:q.max_credits,...body});
 return {...u,task,assignment,submission,svc,calls,quote,approve,aiBase,response:set=>{response=set}};
}
test('Phase 4.1: personal Gemini mode works for Free without changing personal balances or provider',async()=>{
 const u=await universe4Fixture();await u.f.storage.put('pro:usage:user_M:sentinel',{credits:9});
 const q=await u.quote();assert.equal(q.max_credits,0);assert.equal(u.calls.filter(c=>c.action==='generateContent').length,0);
 const result=await u.approve(q);assert.equal(result.state,'done');assert.equal(result.applied,true);assert.equal(result.charged,0);
 assert.equal(u.db.sql.prepare('SELECT state FROM universe_assignments WHERE id=?').get(u.assignment.id).state,'approved');
 assert.deepEqual(await u.f.storage.get('pro:usage:user_M:sentinel'),{credits:9});
 assert.equal(u.calls.filter(c=>c.action==='generateContent').length,1);assert.ok(u.calls.every(c=>c.model==='gemini-3.5-flash-lite'));
});
test('Phase 4.1: hosted access, setup gates, separate credit settlement and rejected proof charges',async()=>{
 const free=await universe4Fixture();await assert.rejects(free.quote('hosted'),e=>e.code==='UNIVERSE_AI_PRO');
 const u=await universe4Fixture({pro:true});u.f.env.UNIVERSE_HOSTED_ENABLED='false';await assert.rejects(u.quote('hosted'),e=>e.code==='UNIVERSE_AI_HOSTED_DISABLED');assert.equal(u.calls.length,0);
 u.f.env.UNIVERSE_HOSTED_ENABLED='true';const q=await u.quote('hosted');
 await assert.rejects(u.approve(q,{accept_max_credits:q.max_credits+1}),e=>e.code==='UNIVERSE_AI_CONSENT');
 u.response({candidates:[{finishReason:'STOP',content:{parts:[{text:'{"verdict":"rejected","reason":"Insufficient evidence"}'}]}}],usageMetadata:{promptTokenCount:100,totalTokenCount:150}});
 const r=await u.approve(q);assert.ok(r.charged>0&&r.charged<q.max_credits);assert.equal(r.result.verdict,'rejected');
 const balances=await u.handle(u.member,u.aiBase);assert.equal(balances.account.daily,r.charged*1000);assert.equal(balances.shared.daily,0);
 assert.equal((await u.approve(q)).charged,r.charged);assert.equal(u.calls.filter(c=>c.action==='generateContent').length,1);
});
test('Phase 4.1: combined review cannot finish before both AI and human approval',async()=>{
 const u=await universe4Fixture({human:true});
 await assert.rejects(u.post('/assignments/'+u.assignment.id+'/review',{revision:2,task_revision:1,decision:'approved',reason:'Too early'}),e=>e.code==='UNIVERSE_AI_REQUIRED');
 const q=await u.quote();await u.approve(q);
 let a=u.db.sql.prepare('SELECT * FROM universe_assignments WHERE id=?').get(u.assignment.id);assert.equal(a.state,'pending');assert.equal(a.revision,3);
 await u.post('/assignments/'+a.id+'/review',{revision:3,task_revision:1,decision:'approved',reason:'Checked'});a=u.db.sql.prepare('SELECT * FROM universe_assignments WHERE id=?').get(a.id);assert.equal(a.state,'approved');
});
test('Phase 4.1: Shared uses only group balance and reference multiplier doubles the quoted hold',async()=>{
 const u=await universe4Fixture({mode:'shared'});await assert.rejects(u.quote('personal'),e=>e.code==='UNIVERSE_AI_MODE');
 const q=await u.quote('hosted');await u.approve(q);const totals=await u.handle(u.member,u.aiBase);assert.equal(totals.account.daily,0);assert.ok(totals.shared.daily>0);
 const v=await universe4Fixture({pro:true});const plain=await v.quote('hosted');
 const original=v.svc.payload.bind(v.svc);v.svc.payload=async(...args)=>({...await original(...args),multiplier:2});const example=await v.quote('hosted');assert.equal(example.max_credits,Math.ceil(plain.max_spend_nanodollars*2*1000/POLICY.creditValue)/1000);
});
test('Phase 4.1: concurrent approvals and lost responses cannot purchase a second inference',async()=>{
 const u=await universe4Fixture({pro:true}),q=await u.quote('hosted');
 let release,enter;const gate=new Promise(r=>release=r),started=new Promise(r=>enter=r),provider=u.svc.provider.bind(u.svc);
 u.svc.provider=async(...args)=>{if(args[2]==='generateContent'){enter();await gate;}return provider(...args);};
 const first=u.approve(q);await started;const second=await u.approve(q);assert.equal(second.state,'running');release();await first;
 assert.equal(u.calls.filter(c=>c.action==='generateContent').length,1);const row=u.db.sql.prepare('SELECT * FROM universe_ai_reviews WHERE id=?').get(q.id);await u.svc.settle(u.db,row,null,JSON.parse(row.policy),row.result?JSON.parse(row.result):null);
 assert.equal(u.db.sql.prepare('SELECT revision FROM universe_assignments WHERE id=?').get(u.assignment.id).revision,3);
});
test('Phase 4.1: timeout keeps hold and blocks a fresh inference even after expiry',async()=>{
 const u=await universe4Fixture({pro:true}),q=await u.quote('hosted');u.svc.provider=async()=>{throw Error('timeout');};
 assert.equal((await u.approve(q)).state,'uncertain');u.db.sql.prepare('UPDATE universe_ai_reviews SET expires_at=0').run();await u.svc.cleanup();
 assert.equal((await u.approve(q)).state,'uncertain');await assert.rejects(u.quote('hosted'),e=>e.code==='UNIVERSE_AI_EXISTING');
 const b=await u.handle(u.member,u.aiBase);assert.equal(b.account.daily,Math.round(q.max_credits*1000));
});
test('Phase 4.1: membership removal during inference charges usage but cannot grant completion',async()=>{
 const u=await universe4Fixture({pro:true}),q=await u.quote('hosted'),provider=u.svc.provider.bind(u.svc);
 u.svc.provider=async(...args)=>{if(args[2]==='generateContent')u.db.sql.prepare('DELETE FROM universe_members WHERE group_id=? AND account_id=?').run(u.gid,u.member.userId);return provider(...args);};
 await assert.rejects(u.approve(q));const row=u.db.sql.prepare('SELECT * FROM universe_ai_reviews WHERE id=?').get(q.id);assert.equal(row.state,'done');assert.equal(row.applied,0);assert.ok(row.charged>0);
 assert.equal(u.db.sql.prepare('SELECT state FROM universe_assignments WHERE id=?').get(u.assignment.id).state,'pending');
});
test('Phase 4.1: removal followed by immediate rejoin cannot receive the old inference grant',async()=>{
 const u=await universe4Fixture(),q=await u.quote(),provider=u.svc.provider.bind(u.svc);
 u.svc.provider=async(...args)=>{if(args[2]==='generateContent'){
  const m=u.db.sql.prepare('SELECT * FROM universe_members WHERE group_id=? AND account_id=?').get(u.gid,u.member.userId);
  u.db.sql.prepare('DELETE FROM universe_members WHERE group_id=? AND account_id=?').run(u.gid,u.member.userId);
  u.db.sql.prepare('INSERT INTO universe_members VALUES(?,?,?,?)').run(m.group_id,m.account_id,m.role,m.joined_at);
 }return provider(...args);};
 const result=await u.approve(q);assert.equal(result.state,'done');assert.equal(result.applied,false);assert.equal(u.db.sql.prepare('SELECT state FROM universe_assignments WHERE id=?').get(u.assignment.id).state,'pending');
});
test('Phase 4.1: daily and monthly hosted limits independently reject approval without inference',async()=>{
 for(const [day,charge]of [[periods().day,45000],['2000-01-01',1000000]]){
  const u=await universe4Fixture({pro:true}),q=await u.quote('hosted');
  u.db.sql.prepare(`INSERT INTO universe_ai_reviews SELECT 'old_'||id,actor_id,'old_'||operation_id,request_hash,group_id,assignment_id,'old_'||submission_id,task_revision,assignment_revision,membership_epoch,mode,balance_key,?,month,model,key_version,payload_hash,policy,max_credits,max_spend,?,0,'done',NULL,0,created_at,expires_at FROM universe_ai_reviews WHERE id=?`).run(day,charge,q.id);
  await assert.rejects(u.approve(q),e=>e.code==='UNIVERSE_AI_BALANCE_OR_CONFLICT');assert.equal(u.calls.filter(c=>c.action==='generateContent').length,0);
 }
});
test('Phase 4.1: monthly global ceiling blocks approval atomically without touching another balance',async()=>{
 const u=await universe4Fixture({pro:true});u.f.env.UNIVERSE_HOSTED_MONTHLY_SPEND_NANODOLLARS='1';const q=await u.quote('hosted');
 await assert.rejects(u.approve(q),e=>e.code==='UNIVERSE_AI_BALANCE_OR_CONFLICT');assert.equal(u.calls.filter(c=>c.action==='generateContent').length,0);
 assert.equal((await u.handle(u.member,u.aiBase)).account.daily,0);
});
test('Phase 4.1: encrypted Gemini key mode preserves a personal Claude selection',async()=>{
 const u=await universe4Fixture();enableVault(u.f);delete u.svc.credentials;
 const key='gemini-secret-for-universe-only';const record=await u.f.service.vault.seal(u.member,key,'active','gemini');await u.f.storage.put(await u.f.service.vault.recordKey(u.member,'gemini'),record);
 const account=await u.f.storage.get('account:'+encodeURIComponent(u.member.userId));account.ai_provider='claude';await u.f.storage.put('account:'+encodeURIComponent(u.member.userId),account);
 const q=await u.quote();await u.approve(q);assert.ok(u.calls.every(c=>c.key===key));assert.equal(await u.f.service.vault.selectedProvider(u.member),'claude');
 assert.equal(JSON.stringify(u.db.sql.prepare('SELECT * FROM universe_ai_reviews').all()).includes(key),false);
});
test('Phase 4.1: stale task/key changes and midnight quotes cannot start inference',async()=>{
 const u=await universe4Fixture(),q=await u.quote();u.svc.credentials=async()=>({key:'new',version:'version2'});await assert.rejects(u.approve(q),e=>e.code==='UNIVERSE_AI_REVISION');
 u.svc.credentials=async()=>({key:'old',version:'version1'});u.db.sql.prepare("UPDATE universe_ai_reviews SET day='2000-01-01' WHERE id=?").run(q.id);await assert.rejects(u.approve(q),e=>e.code==='UNIVERSE_AI_EXPIRED');
 const fresh=await u.quote();await u.post('/tasks/'+u.task.id+'/edit',{...u.data,revision:1,ai_required:true,human_required:false,criteria:'New requirement'});await assert.rejects(u.approve(fresh));assert.equal(u.calls.filter(c=>c.action==='generateContent').length,0);
});
test('Phase 4.1: interrupted settlement recovers its saved receipt without another inference',async()=>{
 const u=await universe4Fixture({pro:true}),q=await u.quote('hosted'),settle=u.svc.settle.bind(u.svc);u.svc.settle=async()=>{throw Error('database interrupted');};
 await assert.rejects(u.approve(q),/database interrupted/);assert.ok(u.db.sql.prepare('SELECT result FROM universe_ai_reviews WHERE id=?').get(q.id).result);
 u.svc.settle=settle;await u.svc.cleanup();assert.equal((await u.approve(q)).state,'done');assert.equal(u.calls.filter(c=>c.action==='generateContent').length,1);
});
test('Phase 4.1: simultaneous quotes for one submission can reserve only one inference',async()=>{
 const u=await universe4Fixture({pro:true}),q1=await u.quote('hosted'),q2=await u.quote('hosted');let release,entered;
 const gate=new Promise(r=>release=r),start=new Promise(r=>entered=r),provider=u.svc.provider.bind(u.svc);u.svc.provider=async(...args)=>{if(args[2]==='generateContent'){entered();await gate;}return provider(...args);};
 const first=u.approve(q1);await start;await assert.rejects(u.approve(q2),e=>e.code==='UNIVERSE_AI_BALANCE_OR_CONFLICT');release();await first;
 assert.equal(u.calls.filter(c=>c.action==='generateContent').length,1);
});
test('Phase 4.1: owner deletion during inference prevents completion while accounting still settles',async()=>{
 const u=await universe4Fixture({pro:true}),q=await u.quote('hosted'),provider=u.svc.provider.bind(u.svc);
 u.svc.provider=async(...args)=>{if(args[2]==='generateContent')await u.svc.blockAccount(u.owner.userId);return provider(...args);};
 await assert.rejects(u.approve(q));const row=u.db.sql.prepare('SELECT * FROM universe_ai_reviews WHERE id=?').get(q.id);assert.equal(row.applied,0);assert.equal(row.state,'done');assert.ok(row.charged>0);
});
test('Phase 4.1: AI-approved Shared reopening requires a different strictly higher ranked manager',async()=>{
 const u=await universe4Fixture({mode:'shared'}),q=await u.quote('hosted');await u.approve(q);
 await assert.rejects(u.post('/assignments/'+u.assignment.id+'/reopen',{revision:3,task_revision:1,reason:'Self'},u.member));
 await u.post('/assignments/'+u.assignment.id+'/reopen',{revision:3,task_revision:1,reason:'Owner requests another check'});
 const v=await universe4Fixture({mode:'shared'}),quote=await v.quote('hosted');await v.approve(quote);v.db.sql.prepare("UPDATE universe_ai_attestations SET completer_role='owner'").run();await assert.rejects(v.post('/assignments/'+v.assignment.id+'/reopen',{revision:3,task_revision:1,reason:'Equal rank'}),e=>e.code==='UNIVERSE_AI_REOPEN');
});
test('Phase 4.1: provider usage beyond the reserve blocks new hosted approval',async()=>{
 const u=await universe4Fixture({pro:true}),q=await u.quote('hosted');u.response({candidates:[{finishReason:'STOP',content:{parts:[{text:'{"verdict":"approved","reason":"OK"}'}]}}],usageMetadata:{promptTokenCount:30000,totalTokenCount:31000}});
 const result=await u.approve(q);assert.equal(result.charged,q.max_credits);assert.ok(result.spent_nanodollars>q.max_spend_nanodollars);assert.equal(u.db.sql.prepare('SELECT blocked FROM universe_ai_safety').get().blocked,1);
});
test('Phase 4.1: actual HTTP adapter uses only configured Gemini with manual redirect handling',async()=>{
 const u=await universe4Fixture(),previous=globalThis.fetch,requests=[];delete u.svc.provider;
 try{globalThis.fetch=async(url,options)=>{requests.push({url,options});return Response.json(String(url).endsWith(':countTokens')?{totalTokens:100}:{candidates:[{finishReason:'STOP',content:{parts:[{text:'{"verdict":"approved","reason":"OK"}'}]}}],usageMetadata:{promptTokenCount:100,totalTokenCount:150}});};
  // Quote counts tokens; Free approval counts again for the Free reservation, then generates.
  const q=await u.quote();await u.approve(q);assert.equal(requests.length,3);assert.ok(requests[1].url.endsWith(':countTokens'));assert.ok(requests.every(r=>r.url.startsWith('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:')&&r.options.redirect==='manual'));
  assert.equal(requests[0].options.headers['x-goog-api-key'],'test-personal');assert.ok(JSON.parse(requests[2].options.body).systemInstruction.parts[0].text.includes('untrusted evidence'));
 }finally{globalThis.fetch=previous;}
});
test('Phase 4.1: repeatable schema, stale proof, expired quotes and invalid output fail safely',async()=>{
 const u=await universe4Fixture();u.db.sql.exec(readFileSync(new URL('./uni/universe-phase4.sql',import.meta.url),'utf8'));
 const q=await u.quote();u.db.sql.prepare('UPDATE universe_ai_reviews SET expires_at=0 WHERE id=?').run(q.id);await assert.rejects(u.approve(q),e=>e.code==='UNIVERSE_AI_EXPIRED');
 const next=await u.quote();u.response({candidates:[{finishReason:'MAX_TOKENS',content:{parts:[{text:'{"verdict":"approved"}'}]}}]});const result=await u.approve(next);assert.equal(result.result.verdict,'invalid');assert.equal(u.db.sql.prepare('SELECT state FROM universe_assignments WHERE id=?').get(u.assignment.id).state,'rejected');
});
async function proofUpload(u,kind='proof'){
 const bytes=Buffer.from('Evidence'),hash=await sha256('Evidence');
 const file=await u.post('/files',{task_id:u.task.id,assignment_id:u.assignment.id,task_revision:1,kind,name:'evidence.txt',mime:'text/plain',size:bytes.length,hash},kind==='proof'?u.member:u.owner);
 await u.post('/files/'+file.id+'/upload',{data:bytes.toString('base64')},kind==='proof'?u.member:u.owner);return file;
}
test('Phase 3: private proof upload, hashes, finalization, group isolation and departure',async()=>{
 const u=await workFixture(),file=await proofUpload(u),path=u.base+'/files/'+file.id;
 await universeReject(u.handle(u.member,path),'FILE');
 await u.post('/assignments/'+u.assignment.id+'/submit',{revision:1,task_revision:1,text:'',files:[file.id]},u.member);
 assert.equal(Buffer.from((await u.handle(u.owner,path)).data,'base64').toString(),'Evidence');
 const other=await u.account('user_Other');await u.accept(other,(await u.invite(u.gid)).token);await universeReject(u.handle(other,path),'ROLE_DENIED');
 const second=(await u.make()).group_id;await universeReject(u.handle(u.owner,'/universe/groups/'+second+'/work/files/'+file.id),'NOT_FOUND');
 const revision=u.db.sql.prepare('SELECT revision FROM universe_groups WHERE id=?').get(u.gid).revision;
 await u.handle(u.member,'/universe/groups/'+u.gid+'/leave',{operation_id:newOperation(),revision});await universeReject(u.handle(u.member,path),'ACCESS_DENIED');
});
test('Phase 3: tampered uploads and abandoned objects cannot become completed submissions',async()=>{
 const u=await workFixture(),bytes=Buffer.from('Evidence'),file=await u.post('/files',{task_id:u.task.id,assignment_id:u.assignment.id,task_revision:1,kind:'proof',name:'x.txt',mime:'text/plain',size:bytes.length,hash:await sha256('Evidence')},u.member);
 await universeReject(u.post('/files/'+file.id+'/upload',{data:Buffer.from('Different').toString('base64')},u.member),'HASH');assert.equal(u.objects.size,0);
 await u.post('/files/'+file.id+'/upload',{data:bytes.toString('base64')},u.member);u.db.sql.prepare('UPDATE universe_files SET expires_at=0 WHERE id=?').run(file.id);
 await u.f.service.universe.cleanup();assert.equal(u.objects.size,0);
 await universeReject(u.post('/assignments/'+u.assignment.id+'/submit',{revision:1,task_revision:1,text:'',files:[file.id]},u.member),'FILE');
});
test('Phase 3: dispute extends retention; closing restarts 30 days; deleted owner fences files',async()=>{
 const u=await workFixture(),file=await proofUpload(u);await u.post('/assignments/'+u.assignment.id+'/submit',{revision:1,task_revision:1,text:'proof',files:[file.id]},u.member);
 await u.post('/assignments/'+u.assignment.id+'/review',{revision:2,task_revision:1,decision:'approved',reason:'Good'});
 await u.post('/assignments/'+u.assignment.id+'/dispute',{revision:3,task_revision:1,reason:'Check detail',open:true},u.member);
 u.db.sql.prepare('UPDATE universe_submissions SET retain_until=0').run();await u.f.service.universe.cleanup();assert.equal(u.objects.size,1);
 await u.post('/assignments/'+u.assignment.id+'/dispute',{revision:3,task_revision:1,reason:'Resolved',open:false});
 assert.ok(u.db.sql.prepare('SELECT retain_until FROM universe_submissions').get().retain_until>Date.now()+29*86400000);
 await u.f.service.universe.blockAccount(u.owner.userId);await universeReject(u.handle(u.member,u.base+'/files/'+file.id),'ACCESS_DENIED');await u.f.service.universe.cleanup();assert.equal(u.objects.size,0);
});
const action2=(u,g,a,action,extra={})=>u.handle(a,'/universe/groups/'+g+'/'+action,{operation_id:newOperation(),revision:1,...extra});
test('Universe phase 2: owner alone manages admins; admins manage lower roles; stale revisions and roles fail',async()=>{
 const u=await universe2Fixture(),g=(await u.make()).group_id,a=await u.account('user_Admin'),m=await u.account('user_M');
 await u.accept(a,(await u.invite(g,u.owner,'admin')).token);await u.accept(m,(await u.invite(g)).token);
 await universeReject(action2(u,g,a,'role',{target_id:m.userId,role:'admin'}),'ACCESS_DENIED');
 await action2(u,g,a,'role',{target_id:m.userId,role:'reviewer'});
 await universeReject(action2(u,g,u.owner,'role',{target_id:a.userId,role:'member'}),'ACCESS_DENIED');
 await action2(u,g,u.owner,'role',{revision:2,target_id:a.userId,role:'member'});
 await universeReject(action2(u,g,a,'remove',{revision:3,target_id:m.userId}),'ACCESS_DENIED');
 await universeReject(action2(u,g,u.owner,'remove',{revision:3,target_id:u.owner.userId}),'ACCESS_DENIED');
});
test('Universe phase 2: concurrent edits yield one transition; demotion at commit fences earlier authorization',async()=>{
 const u=await universe2Fixture(),g=(await u.make()).group_id,a=await u.account('user_Admin');await u.accept(a,(await u.invite(g,u.owner,'admin')).token);
 const results=await Promise.allSettled([action2(u,g,u.owner,'edit',{title:'A',purpose:''}),action2(u,g,a,'edit',{title:'B',purpose:''})]);assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
 u.db.beforeBatch=()=>u.db.sql.prepare("UPDATE universe_members SET role='member' WHERE account_id=?").run(a.userId);
 await universeReject(action2(u,g,a,'edit',{revision:2,title:'Denied',purpose:''}),'ACCESS_DENIED');
});
test('Universe phase 2: grace persists, read-only retains exit, renewal keeps group identity',async()=>{
 const u=await universe2Fixture(),g=(await u.make()).group_id,m=await u.account('user_M');await u.accept(m,(await u.invite(g)).token);
 const resolve=u.f.service.pro.licenses.resolve.bind(u.f.service.pro.licenses);let expires=Date.now()-86400000;
 u.f.service.pro.licenses.resolve=async id=>id===u.owner.userId?{status:'expired',tier:'pro',expires_at:expires}:resolve(id);
 let state=(await u.handle(m,'/universe/groups/'+g)).group;assert.equal(state.read_only,false);const lapse=state.lapse_at;
 expires=Date.now();state=(await u.handle(m,'/universe/groups/'+g)).group;assert.equal(state.lapse_at,lapse);
 u.db.sql.prepare('UPDATE universe_lifecycle SET lapse_at=? WHERE account_id=?').run(Date.now()-8*86400000,u.owner.userId);
 state=(await u.handle(m,'/universe/groups/'+g)).group;assert.equal(state.read_only,true);
 await universeReject(action2(u,g,u.owner,'edit',{title:'No',purpose:''}),'READ_ONLY');await universeReject(u.invite(g),'READ_ONLY');await universeReject(u.make(),'PRO_REQUIRED');
 const leave={operation_id:'leave_and_retry',revision:1};await u.handle(m,'/universe/groups/'+g+'/leave',leave);assert.equal((await u.handle(m,'/universe/groups/'+g+'/leave',leave)).replayed,true);
 await universeReject(u.handle(m,'/universe/groups/'+g),'ACCESS_DENIED');u.f.service.pro.licenses.resolve=resolve;
 state=(await u.handle(u.owner,'/universe/groups/'+g)).group;assert.equal(state.read_only,false);assert.equal(state.lapse_at,null);assert.equal(state.id,g);
 assert.ok(u.db.sql.prepare("SELECT 1 FROM universe_events WHERE kind='pro_restored'").get());
});
test('Universe phase 2: deletion immediately ends access, supports replay and frees owned slots after cleanup',async()=>{
 const u=await universe2Fixture(),g=(await u.make()).group_id,m=await u.account('user_M');await u.accept(m,(await u.invite(g)).token);
 await universeReject(action2(u,g,m,'delete',{confirm:true}),'ACCESS_DENIED');const body={operation_id:'delete_group_once',revision:1,confirm:true};
 await u.handle(u.owner,'/universe/groups/'+g+'/delete',body);assert.equal((await u.handle(u.owner,'/universe/groups/'+g+'/delete',body)).replayed,true);
 assert.equal((await u.handle(m,'/universe/groups')).groups.length,0);await universeReject(u.handle(m,'/universe/groups/'+g),'ACCESS_DENIED');
 await u.f.service.universe.cleanup();assert.equal(u.db.sql.prepare('SELECT purpose FROM universe_groups WHERE id=?').get(g).purpose,'');await u.make();await u.make();
});
test('Universe phase 2: owner cannot leave; removed members lose activity access and may rejoin with fresh invitation',async()=>{
 const u=await universe2Fixture(),g=(await u.make()).group_id,m=await u.account('user_M');await u.accept(m,(await u.invite(g)).token);
 await universeReject(action2(u,g,u.owner,'leave'),'ACCESS_DENIED');await action2(u,g,u.owner,'remove',{target_id:m.userId});
 await universeReject(u.handle(m,'/universe/groups/'+g+'/activity'),'ACCESS_DENIED');await u.accept(m,(await u.invite(g)).token);
 assert.ok((await u.handle(m,'/universe/groups/'+g+'/activity')).events.length>0);
});
test('Universe phase 2: account deletion fences owned groups and queues recoverable cleanup even with feature disabled',async()=>{
 const u=await universe2Fixture(),g=(await u.make()).group_id;await u.invite(g);u.f.env.UNIVERSE_FOUNDATION_ENABLED='false';
 await u.f.service.universe.blockAccount(u.owner.userId);assert.equal(u.db.sql.prepare('SELECT deleted FROM universe_group_state WHERE group_id=?').get(g).deleted,1);
 await u.f.service.universe.cleanup();assert.equal(u.db.sql.prepare('SELECT count(*) n FROM universe_invitations WHERE group_id=?').get(g).n,0);
});
test('Universe phase 2: outage preserves known grace and denies writes; additive migration is repeatable',async()=>{
 const u=await universe2Fixture(),g=(await u.make()).group_id;await u.handle(u.owner,'/universe/groups/'+g);
 u.f.service.pro.licenses.resolve=async()=>{throw new Error('Keyo unavailable');};const state=(await u.handle(u.owner,'/universe/groups/'+g)).group;
 assert.equal(state.lapse_at,null);assert.equal(state.entitlement_unavailable,true);await universeReject(action2(u,g,u.owner,'edit',{title:'x',purpose:''}),'ENTITLEMENT_UNAVAILABLE');
 u.db.sql.exec(readFileSync(new URL('./uni/universe-phase2.sql',import.meta.url),'utf8'));assert.equal(u.db.sql.prepare('SELECT count(*) n FROM universe_groups').get().n,1);
});
test('Universe phase 2: deletion frees joined capacity immediately, before deferred cleanup',async()=>{
 const u=await universe2Fixture(),m=await u.account('user_M');const owner2=await u.account('user_O2',true),owner3=await u.account('user_O3',true);
 const a=(await u.make()).group_id,b=(await u.make(owner2)).group_id,c=(await u.make(owner3)).group_id;
 await u.accept(m,(await u.invite(a)).token);await u.accept(m,(await u.invite(b,owner2)).token);
 const third=await u.invite(c,owner3);await universeReject(u.accept(m,third.token),'JOINED_CAP');
 await action2(u,a,u.owner,'delete',{confirm:true});await u.accept(m,third.token);assert.equal((await u.handle(m,'/universe/groups')).groups.length,2);
});

// Phases 6–7 use the separately downloaded SQL guide for migration checks.
import './uni/universe-rules.test.js';

test('Shield: direct, inherited and raw sync required-to-bonus conversion rejected; bonus-to-required allowed',async()=>{
 const f=fixture(),a=await create(f);let tasks=[task('p',{ai_locked:false,strict_prerequisites:true}),task('c',{ai_locked:false,parent_id:'p'}),task('b',{ai_locked:false,parent_id:'p',is_bonus:true})];assert.equal((await save(f,a,tasks)).status,200);
 let pull=await f.call('/sync/pull',a.token);const update=async(list)=>f.call('/sync/push',a.token,'POST',{tasks:list,settings:{},base_version:pull.body.version,mutation_id:crypto.randomUUID()});
 for(const id of ['p','c']){const next=structuredClone(tasks);next.find(t=>t.id===id).is_bonus=true;assert.equal((await update(next)).status,403);}
 tasks[2].is_bonus=false;assert.equal((await update(tasks)).status,200);
});
test('BYOK batch: Pro enforcement, Claude vault, strict results, cached retry, no hosted spending',async()=>{
 const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a,'sk-ant-local-test','claude');await f.call('/ai/provider',a.token,'POST',{provider:'claude'});
 await save(f,a,[task('t'),task('u')]);const body={batch:true,tasks:[{id:'t'},{id:'u'}],files:[image],operation_id:newOperation()};assert.equal((await f.call('/pro/ai/personal-review',a.token,'POST',body)).status,403);
 Object.assign(f.env,testEnv);const e=await activeLicense('user_A');e.use_byok=true;await f.storage.put('pro:entitlement:user_A',e);
 f.setClaudeResponse({model:POLICY.model,stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify(['t','u'].map(task_id=>({task_id,status:'eligible',verdict:'approved',reason:'Matches'})))}],usage:{input_tokens:200,output_tokens:100}});
 const r=await f.call('/pro/ai/personal-review',a.token,'POST',body);assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.tasks.length,2);assert.equal((await f.call('/pro/ai/personal-review',a.token,'POST',body)).body.job_id,r.body.job_id);
 assert.equal((await f.storage.list({prefix:'pro:spend:'})).size,0);assert.equal((await f.call('/pro/ai/batch-confirm',a.token,'POST',{job_id:r.body.job_id,task_ids:['t','u'],operation_id:'byok_batch_confirm',batch:true})).status,200);
});

test('Smart Study API: authorized creation, forged metadata denial, server movement and repeated sync',async()=>{
 const {f,a}=await studyFixture(),today=globalThis.TaskitatorRecurrence.today(),created=new Date().toISOString();
 const config={title:'Smart',total:8,days:4,start:today,weekdays:[],smart:{mode:'dates',appearances:[{unit:3,date:today}],dates:[]}};
 const base={...config,smart:null},schedule=Study.rows(base);config.smart.dates=[schedule[3].date];
 const body={action:'authorize',config,plan_id:'smart_api_123',created_at:created,audit:false,criteria:''};assert.equal((await f.call('/study-plan',a.token,'POST',body)).status,200);
 const tasks=Study.build(config,body.plan_id,created);let r=await f.call('/sync/push',a.token,'POST',{tasks,settings:{},base_version:0,mutation_id:'smart_initial'});assert.equal(r.status,200,JSON.stringify(r.body));
 let pull=(await f.call('/sync/pull',a.token)).body;const forged=structuredClone(pull.tasks);forged[4].smart_adjusted=true;r=await f.call('/sync/push',a.token,'POST',{tasks:forged,settings:{},base_version:pull.version,mutation_id:'smart_forge'});assert.equal(r.status,409);
 pull.tasks[4].status='completed';pull.tasks[4].completed_at=created;r=await f.call('/sync/push',a.token,'POST',{tasks:pull.tasks,settings:{},base_version:pull.version,mutation_id:'smart_completion'});assert.equal(r.status,200,JSON.stringify(r.body));
 pull=(await f.call('/sync/pull',a.token)).body;assert.equal(pull.tasks[4].smart_adjusted,true);assert.equal(pull.tasks.filter(t=>t.smart_moved_from).length,1);
 r=await f.call('/sync/push',a.token,'POST',{tasks:pull.tasks,settings:{},base_version:pull.version,mutation_id:'smart_repeated'});assert.equal(r.status,200);assert.equal((await f.call('/sync/pull',a.token)).body.tasks.filter(t=>t.smart_moved_from).length,1);
});

// ---------------------------------------------------------------------------
// Dynamic Priority (Pro): Worker enforcement. Only dynamic_priority_target is stored; the effective priority
// is derived, so these tests focus on who may add/change it and that sync/completion never lose or alter it.
// ---------------------------------------------------------------------------
const dpTask=(id,extra={})=>({id,title:'DP '+id,status:'active',priority_id:'prio_high',...extra});
const dpSave=(f,a,tasks,extras={})=>save(f,a,tasks,{dynamic_priority_schema:1,...extras});
async function dpFixture({license={},record={},none=false}={}) {
    const f=fixture(),a=await create(f);Object.assign(f.env,testEnv);
    if(!none)await f.storage.put('pro:entitlement:user_A',{...await activeLicense('user_A',license),...record});
    return {f,a};
}
const dpStored=async(f,a)=>(await f.call('/sync/pull',a.token)).body.tasks;
const keyoOffline=async fn=>{
    const before=globalThis.fetch;
    globalThis.fetch=async(url,options)=>[KEYO_DEFAULTS.endpoint,KEYO_DEFAULTS.fallbackEndpoint].some(origin=>String(url).startsWith(origin))?Promise.reject(new TypeError('offline')):before(url,options);
    try{return await fn();}finally{globalThis.fetch=before;}
};

test('Dynamic Priority: verified Pro can enable it; configured and original priorities stay distinct and survive reload',async()=>{
    const {f,a}=await dpFixture();
    assert.equal((await dpSave(f,a,[dpTask('t',{dynamic_priority_target:'prio_low'})])).status,200);
    const [t]=await dpStored(f,a);assert.equal(t.priority_id,'prio_high');assert.equal(t.dynamic_priority_target,'prio_low');
    assert.equal((await dpSave(f,a,[{...t,description:'edited later'}])).status,200);
    assert.equal((await dpStored(f,a))[0].dynamic_priority_target,'prio_low');
});

test('Dynamic Priority (Phase 6.1.1): free, MAX, revoked and expired accounts can enable it without any license check',async()=>{
    const cases={free:{none:true},max:{license:{tier:'MAX'},record:{tier:'max'}},revoked:{record:{status:'revoked'}},
        expired:{license:{issuedAt:Date.now()-2*86400000,validUntil:Date.now()-86400000,expiresAt:Date.now()-3600000}}};
    for(const [name,options] of Object.entries(cases)){
        const {f,a}=await dpFixture(options),r=await dpSave(f,a,[dpTask('t',{dynamic_priority_target:'prio_low'})]);
        assert.equal(r.status,200,name);assert.equal((await dpStored(f,a))[0].dynamic_priority_target,'prio_low',name);
    }
    // Keyo being unreachable doesn't matter for Dynamic Priority any more.
    const {f,a}=await dpFixture({license:{issuedAt:Date.now()-2*86400000,validUntil:Date.now()-86400000,expiresAt:null}});
    assert.equal((await keyoOffline(()=>dpSave(f,a,[dpTask('t',{dynamic_priority_target:'prio_low'})]))).status,200);
});

test('Dynamic Priority (Phase 4.0): an AI lock or shield no longer freezes it; it can change with Pro',async()=>{
    for(const protection of [{ai_locked:true,proof_criteria:'The saved required artifact'},{strict_prerequisites:true}]){
        const {f,a}=await dpFixture();
        assert.equal((await dpSave(f,a,[dpTask('t')])).status,200);
        assert.equal((await dpSave(f,a,[dpTask('t',{...protection,dynamic_priority_target:'prio_low'})])).status,200);
        let saved=(await dpStored(f,a))[0];
        assert.equal((await dpSave(f,a,[{...saved,dynamic_priority_target:'prio_med'}])).status,200);
        assert.equal((await dpStored(f,a))[0].dynamic_priority_target,'prio_med');
        saved=(await dpStored(f,a))[0];
        assert.equal((await dpSave(f,a,[{...saved,dynamic_priority_target:null}])).status,200);
        assert.equal((await dpStored(f,a))[0].dynamic_priority_target,null);
    }
});

test('Dynamic Priority (Phase 6.1.1): a locked or shielded task can add, change or remove it without Pro',async()=>{
    for(const protection of [{ai_locked:true,proof_criteria:'The saved required artifact'},{strict_prerequisites:true}]){
        const {f,a}=await dpFixture({none:true});
        assert.equal((await dpSave(f,a,[dpTask('t',protection)])).status,200);
        assert.equal((await dpSave(f,a,[dpTask('t',{...protection,dynamic_priority_target:'prio_low'})])).status,200);
        assert.equal((await dpSave(f,a,[dpTask('t',{...protection,dynamic_priority_target:'prio_med'})])).status,200);
        assert.equal((await dpSave(f,a,[dpTask('t',{...protection,dynamic_priority_target:null})])).status,200);
    }
});

test('Dynamic Priority: malformed or tampered targets are rejected, including recurring templates',async()=>{
    const {f,a}=await dpFixture();
    for(const bad of [5,true,['prio_low'],{id:'prio_low'},'','missing_priority','x'.repeat(65)]){
        const r=await dpSave(f,a,[dpTask('t',{dynamic_priority_target:bad})]);assert.equal(r.status,400,JSON.stringify(bad));assert.equal(r.body.code,'INVALID_DYNAMIC_PRIORITY');
    }
    assert.equal((await dpSave(f,a,[dpTask('t',{dynamic_priority_target:'custom_1'})],{settings:{custom_priorities:[{id:'custom_1',name:'Later',rank:9}]}})).status,200);
    // Recurrence templates are validated too.
    const free=await dpFixture({none:true}),tasks=[dpTask('t')],state={series:[],history:[]};
    globalThis.TaskitatorRecurrence.start(tasks,state,'t',{kind:'daily',start:globalThis.TaskitatorRecurrence.today(Date.now(),0)},'series_template_dp');
    state.series[0].nodes[0].task.dynamic_priority_target='missing_priority';
    let r=await dpSave(free.f,free.a,tasks,{recurrence_state:state});assert.equal(r.status,400);assert.equal(r.body.code,'INVALID_DYNAMIC_PRIORITY');
    state.series[0].nodes[0].task.dynamic_priority_target='prio_low';
    r=await dpSave(free.f,free.a,tasks,{recurrence_state:state});assert.equal(r.status,200,'free accounts can use it in templates');
});

test('Dynamic Priority: older clients cannot strip it; stale snapshots conflict without changing it',async()=>{
    const {f,a}=await dpFixture();
    assert.equal((await dpSave(f,a,[dpTask('t',{dynamic_priority_target:'prio_low'})])).status,200);
    const pulled=(await f.call('/sync/pull',a.token)).body;
    const stripped=await save(f,a,[{...pulled.tasks[0],dynamic_priority_target:undefined}]);
    assert.equal(stripped.status,428);
    assert.equal((await f.call('/sync/push',a.token,'POST',{tasks:[dpTask('t')],settings:{},recurrence_schema:1,dynamic_priority_schema:1,base_version:pulled.version-1,mutation_id:'stale_device_one'})).status,409);
    assert.equal((await dpStored(f,a))[0].dynamic_priority_target,'prio_low');
});

test('Dynamic Priority: AI-reviewed completion keeps the original priority and the setting untouched',async()=>{
    const {f,a,review,confirm}=await setup([task('t',{priority_id:'prio_high',dynamic_priority_target:'prio_low'})],{dynamic_priority_schema:1});
    const result=await review();assert.equal((await confirm(result.job_id)).status,200);
    const [t]=(await f.call('/sync/pull',a.token)).body.tasks;
    assert.equal(t.status,'completed');assert.equal(t.priority_id,'prio_high');assert.equal(t.dynamic_priority_target,'prio_low');
    const ledger=(await f.call('/sync/pull',a.token)).body.completed_audit_ledger.at(-1);assert.equal(ledger.priority_rank,3);
});


// ============================================================================
// Free personal-key metering through the real Worker routes
// ============================================================================
async function freeLedger(f,account='user_A'){
    const e=await f.storage.get('pro:entitlement:'+account),now=Date.now();
    return ledgerFor(account,nextPlanState(await f.storage.get(PLAN_PREFIX+account),planOf(e,now),now,e).state,e,now);
}
const gemini=(text='Hi',extra={})=>({model:'gemini-3.5-flash-lite',payload:{contents:[{parts:[{text}]}],...extra}});
test('Free /ai/generate counts tokens first, reserves, and settles to half-step real usage',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a);
    const result=await f.call('/ai/generate',a.token,'POST',gemini());assert.equal(result.status,200);
    assert.equal(f.countCalls.length,1);assert.ok(f.countCalls[0].url.endsWith('gemini-3.5-flash-lite:countTokens'));
    assert.equal(f.countCalls[0].options.headers['x-goog-api-key'],'AIza-test-secret-123456789');
    const l=await freeLedger(f);assert.equal(l.plan,'free');
    assert.equal(await f.storage.get(l.dayKey),.5);assert.equal(await f.storage.get(l.monthKey),.5);
    // The default 16,384 output tokens cannot be paid for; the forwarded limit is clamped to the allowance.
    const sent=JSON.parse(f.providerCalls.at(-1).options.body).generationConfig.maxOutputTokens;assert.ok(sent<16384&&sent>=256);
    const status=(await f.call('/pro/status',a.token)).body;assert.equal(status.isPro,false);assert.equal(status.limits.state,'available');assert.equal(status.credits,null);
});
test('Free token-count failures, provider error responses and blocked outputs charge correctly',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a);
    f.setCountStatus(503);const before=f.providerCalls.length;
    const counted=await f.call('/ai/generate',a.token,'POST',gemini());assert.equal(counted.status,503);assert.equal(counted.body.code,'TOKEN_COUNT_UNAVAILABLE');
    assert.equal(f.providerCalls.length,before,'no generation without a count');
    f.setCountStatus(200);f.setProviderStatus(429);
    assert.equal((await f.call('/ai/generate',a.token,'POST',gemini())).status,429);
    const l=await freeLedger(f);assert.equal(await f.storage.get(l.dayKey),0,'a provider error response releases the hold');
    f.setProviderStatus(200);
    const previous=globalThis.fetch;
    globalThis.fetch=async(url,options)=>String(url).includes(':generateContent')?Response.json({promptFeedback:{blockReason:'SAFETY'},candidates:[],usageMetadata:{promptTokenCount:10,totalTokenCount:10}}):previous(url,options);
    try{assert.equal((await f.call('/ai/generate',a.token,'POST',gemini())).status,502);}finally{globalThis.fetch=previous;}
    assert.equal(await f.storage.get(l.dayKey),.5,'a completed but rejected generation is charged from its usage');
});
test('Free lost responses and missing usage keep the full hold; they never bypass the limit',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a,'sk-ant-free-meter-1234','claude');await f.call('/ai/provider',a.token,'POST',{provider:'claude'});
    const request={provider:'claude',model:'claude-haiku-5-5',payload:{contents:[{parts:[{text:'Hi'}]}],generationConfig:{maxOutputTokens:1024}}};
    f.setClaudeResponse({stop_reason:'end_turn',content:[{type:'text',text:'ok'}],usage:null});
    assert.equal((await f.call('/ai/generate',a.token,'POST',request)).status,200);
    const l=await freeLedger(f),hold=Math.ceil(((12*1.2)*100+1024*500)/1_500_000*2)/2;
    assert.equal(await f.storage.get(l.dayKey),hold);
    f.setClaudeResponse(async()=>{throw new TypeError('connection reset');});
    const previous=globalThis.fetch;
    globalThis.fetch=async(url,options)=>String(url)==='https://api.anthropic.com/v1/messages'?(()=>{throw new TypeError('reset')})():previous(url,options);
    try{assert.equal((await f.call('/ai/generate',a.token,'POST',request)).status,504);}finally{globalThis.fetch=previous;}
    assert.equal(await f.storage.get(l.dayKey),hold*2);
});
test('Free daily exhaustion stops every personal-key route without any generation call',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a);
    await f.call('/ai/generate',a.token,'POST',gemini());
    const l=await freeLedger(f);await f.storage.put(l.dayKey,10);
    const before=f.providerCalls.length;
    const blocked=await f.call('/ai/generate',a.token,'POST',gemini());
    assert.equal(blocked.status,429);assert.equal(blocked.body.code,'FREE_LIMIT_REACHED');assert.match(blocked.body.error,/today/);
    assert.doesNotMatch(blocked.body.error,/\b10\b|\b220\b/);
    assert.equal(f.providerCalls.length,before);
    assert.deepEqual((await f.call('/pro/status',a.token)).body.limits,{state:'critical',exhausted:true,metered:true,reset_timezone:'Asia/Riyadh'});
    // Direct requests with browser-supplied limits or Pro flags change nothing.
    const tampered=await f.call('/ai/generate',a.token,'POST',{...gemini(),isPro:true,credits:{daily_limit:1000},use_byok:true});
    assert.equal(tampered.status,429);
    assert.equal((await f.call('/pro/byok',a.token,'POST',{use_byok:true})).status,403);
});
test('Free simultaneous personal-key requests cannot overdraw the remaining allowance',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a);
    await f.call('/ai/generate',a.token,'POST',gemini());
    const l=await freeLedger(f);await f.storage.put(l.dayKey,9);
    let release,count=0;const gate=new Promise(r=>{release=r;});const previous=globalThis.fetch;
    globalThis.fetch=async(url,options)=>{if(String(url).includes(':generateContent')){count++;await gate;}return previous(url,options);};
    try{
        const first=f.call('/ai/generate',a.token,'POST',gemini('one',{generationConfig:{maxOutputTokens:300}}));
        while(!count)await new Promise(r=>setTimeout(r,1));
        const second=await f.call('/ai/generate',a.token,'POST',gemini('two',{generationConfig:{maxOutputTokens:300}}));
        assert.equal(second.status,429);assert.equal(second.body.code,'FREE_LIMIT_REACHED');
        release();assert.equal((await first).status,200);
    }finally{globalThis.fetch=previous;}
    assert.equal(await f.storage.get(l.dayKey),9.5);
});
test('Pro personal-key requests are unmetered and never consume hosted credits',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a);f.env.KEYO_PUBLIC_JWK=testEnv.KEYO_PUBLIC_JWK;
    // Personal-key mode: without it, Pro uses hosted AI by default (hosted-ai.test.js).
    await f.storage.put('pro:entitlement:user_A',{...await activeLicense('user_A'),activated_at:Date.now()-86400000,use_byok:true});
    const status=(await f.call('/pro/status',a.token)).body;assert.equal(status.isPro,true);assert.equal(status.byok_credit_limits,false);
    const l=await freeLedger(f);assert.equal(l.plan,'pro');
    for(let i=0;i<25;i++)assert.equal((await f.call('/ai/generate',a.token,'POST',gemini())).status,200);
    assert.equal(f.countCalls.length,0);assert.equal(await f.storage.get(l.dayKey),undefined);
    assert.equal(JSON.parse(f.providerCalls.at(-1).options.body).generationConfig.maxOutputTokens,16384,'Pro requests are not clamped');
    assert.equal((await f.call('/pro/status',a.token)).body.credits.daily_remaining,45);
});
test('Free accounts cannot reach hosted AI through any hosted route',async()=>{
    const f=fixture(),a=await create(f);
    for(const path of ['/pro/ai/quote','/pro/ai/review','/pro/ai/batch-review']){
        const r=await f.call(path,a.token,'POST',{operation_id:newOperation(),task_id:'t',criteria:'c',files:[{mime_type:'image/png',data:'YWJj'}],isPro:true});
        assert.equal(r.status,403,path);assert.equal(r.body.code,'PRO_REQUIRED',path);
    }
});

test('Pro without a saved key gets hosted AI through the real Worker routes; the daily cap is hidden',async()=>{
    const f=fixture(),a=await create(f);f.env.KEYO_PUBLIC_JWK=testEnv.KEYO_PUBLIC_JWK;f.env.CLAUDE_API_KEY='hosted-test-key';
    await f.storage.put('pro:entitlement:user_A',{...await activeLicense('user_A'),activated_at:Date.now()-86400000});
    const keys=await f.call('/ai/keys',a.token);assert.equal(keys.status,200);assert.equal(keys.body.hosted,true);
    assert.equal(JSON.stringify(keys.body).includes('validation'),false,'no limits are exposed');
    const result=await f.call('/ai/generate',a.token,'POST',gemini('Plan my day'));
    assert.equal(result.status,200,JSON.stringify(result.body));
    const call=f.providerCalls.at(-1);assert.match(call.url,/api\.anthropic\.com\/v1\/messages$/);
    assert.equal(call.options.headers['x-api-key'],'hosted-test-key');
    const status=(await f.call('/pro/status',a.token)).body;assert.equal(status.credits.daily_remaining,45,'hosted Copilot does not use credits');
    const day=new Date(Date.now()+3*3600000).toISOString().slice(0,10);
    await f.storage.put('ai-hosted:user_A:'+day+':copilot',500);
    const refused=await f.call('/ai/generate',a.token,'POST',gemini('Again'));
    assert.equal(refused.status,503);assert.equal(refused.body.error,'Service unavailable temporarily.');
});

import { statusText, publicStatus } from './worker.js';
test('status text: two independent lines that full-line "contains" rules can tell apart', () => {
    for (const locked of [true, false]) for (const sleep of [true, false]) {
        const body = statusText({ device_locked: locked, sleep });
        assert.equal(body, `device_locked = ${locked}\nsleep = ${sleep}`);
        assert.equal(body.includes('device_locked = false'), !locked);
        assert.equal(body.includes('sleep = true'), sleep);
        assert.equal(body.includes('true'), locked || sleep);
    }
    assert.equal(statusText({}), 'device_locked = true\nsleep = false', 'unknown values fail closed (locked)');
    assert.equal(statusText(publicStatus({ device_unlocked: true, sleep: false })), 'device_locked = false\nsleep = false');
    const pub = publicStatus({ status: 'ok', device_unlocked: false, finished: false, in_break: false });
    assert.equal(pub.device_locked, true); assert.equal('device_unlocked' in pub, false);
    assert.equal(publicStatus({ status: 'ok' }).device_locked, true, 'missing value reads locked');
});

// ---- Audit 2026-11-05 regressions (F01, F02, F03) ----
async function auditPush(f,a,tasks){const pull=await f.call('/sync/pull',a.token);return f.call('/sync/push',a.token,'POST',{tasks,settings:{},base_version:pull.body.version,mutation_id:crypto.randomUUID()});}
test('F02: unfinished required child cannot vanish or be trashed under a shield; completed child cleanup allowed',async()=>{
 const f=fixture(),a=await create(f);
 const base=[task('p',{ai_locked:false,strict_prerequisites:true}),task('c',{ai_locked:false,parent_id:'p'}),task('g',{ai_locked:false,parent_id:'c'}),task('d',{ai_locked:false,parent_id:'p',status:'completed'})];
 assert.equal((await save(f,a,base)).status,200);
 // Remove child and complete parent in one mutation.
 let next=structuredClone(base).filter(t=>t.id!=='c'&&t.id!=='g');next.find(t=>t.id==='p').status='completed';
 assert.equal((await auditPush(f,a,next)).status,403);
 // Remove only the child (first step of a two-step bypass).
 assert.equal((await auditPush(f,a,structuredClone(base).filter(t=>t.id!=='c'&&t.id!=='g'))).status,403);
 // Trash a nested grandchild.
 next=structuredClone(base);next.find(t=>t.id==='g').status='trash';
 assert.equal((await auditPush(f,a,next)).status,403);
 // Completed child may be removed.
 assert.equal((await auditPush(f,a,structuredClone(base).filter(t=>t.id!=='d'))).status,200);
});
test('F03: AI-locked task cannot inherit a later date by reparenting or ancestor edits; earlier is allowed',async()=>{
 const f=fixture(),a=await create(f);
 const base=[task('home',{ai_locked:false,due_date:'2026-01-01'}),task('later',{ai_locked:false,due_date:'2099-01-01'}),task('t',{parent_id:'home',due_date:''})];
 assert.equal((await save(f,a,base)).status,200);
 let next=structuredClone(base);next.find(t=>t.id==='t').parent_id='later';
 assert.equal((await auditPush(f,a,next)).status,403,'reparent under future parent');
 next=structuredClone(base);next.find(t=>t.id==='home').due_date='2099-01-01';
 assert.equal((await auditPush(f,a,next)).status,403,'ancestor moved later');
 next=structuredClone(base);next.find(t=>t.id==='home').due_date='2025-06-01';
 assert.equal((await auditPush(f,a,next)).status,200,'earlier is stricter');
});
test('F01: oversized, too-deep and cyclic task graphs are rejected before guard work',async()=>{
 const {checkTaskGraph,MAX_TASKS,MAX_TASK_DEPTH}=await import('./worker.js');
 assert.throws(()=>checkTaskGraph(Array.from({length:MAX_TASKS+1},(_,i)=>({id:'t'+i}))),e=>e.status===413);
 assert.throws(()=>checkTaskGraph(Array.from({length:MAX_TASK_DEPTH+1},(_,i)=>({id:'t'+i,parent_id:i?'t'+(i-1):null}))),e=>e.status===413);
 assert.doesNotThrow(()=>checkTaskGraph(Array.from({length:MAX_TASK_DEPTH},(_,i)=>({id:'t'+i,parent_id:i?'t'+(i-1):null}))));
 assert.throws(()=>checkTaskGraph([{id:'a',parent_id:'b'},{id:'b',parent_id:'a'}]),e=>e.status===400);
 assert.throws(()=>checkTaskGraph([{id:'a'},{id:'a'}]),e=>e.status===400);
 assert.throws(()=>checkTaskGraph([{id:'a',title:'x'.repeat(10001)}]),e=>e.status===413);
 const t0=Date.now();checkTaskGraph(Array.from({length:MAX_TASKS},(_,i)=>({id:'t'+i,parent_id:i%60?'t'+(i-1):null})));assert.ok(Date.now()-t0<500,'linear');
});
test('Audit F07: deletion also removes credit plan/epoch and hosted-AI counters, only for that account',async()=>{
    const f=fixture(),a=await create(f),b=await create(f,'user_B');
    const keys=u=>['credits:plan:'+u,'credits:'+u+':e1:hosted:2026-11','ai-hosted:'+u+':2026-11-05:spend'];
    for(const u of ['user_A','user_B'])for(const k of keys(u))await f.storage.put(k,{value:u});
    const body=await verifiedDeletion(f,a.token);await f.call('/auth/account',body.token,'DELETE',body);
    await finishDeletion(f);
    for(const k of keys('user_A'))assert.equal(await f.storage.get(k),undefined,k);
    for(const k of keys('user_B'))assert.ok(await f.storage.get(k),k);
});

// ---------------------------------------------------------------------------
// Phase 2.4a: study plan management (edit = Pro, delete = grant, AI plans = 2 bypass uses)
// ---------------------------------------------------------------------------
async function plannedFixture(planId,{audit=false,config=studyConfig}={}){
 const {f,a}=await studyFixture(),created=new Date().toISOString();
 if(audit)assert.equal((await f.call('/sync/push',a.token,'POST',{tasks:[],settings:{strict_criteria_validation:false},base_version:0,mutation_id:'plan_settings_'+planId})).status,200);
 const criteria=audit?'Show notes for lesson {num}.':'';
 let r=await f.call('/study-plan',a.token,'POST',{action:'authorize',config,plan_id:planId,created_at:created,audit,criteria,validation_id:null});assert.equal(r.status,200,JSON.stringify(r.body));
 const tasks=Study.build(config,planId,created,audit,criteria),pulled=await f.call('/sync/pull',a.token);
 r=await f.call('/sync/push',a.token,'POST',{tasks,settings:audit?{strict_criteria_validation:false}:{},base_version:pulled.body.version??0,mutation_id:'plan_push_'+planId});assert.equal(r.status,200,JSON.stringify(r.body));
 const push=async list=>{const p=await f.call('/sync/pull',a.token);return f.call('/sync/push',a.token,'POST',{tasks:list,settings:audit?{strict_criteria_validation:false}:{},base_version:p.body.version,mutation_id:crypto.randomUUID()});};
 const pull=async()=>(await f.call('/sync/pull',a.token)).body.tasks;
 return {f,a,push,pull,planId};
}
test('study plans: editing needs active Pro, viewing and unchanged syncs do not',async()=>{
 const {f,push,pull}=await plannedFixture('plan_edit_123');
 const tasks=structuredClone(await pull());for(const t of tasks)if(!t.parent_id)t.title=t.raw_title='Renamed '+t.id.slice(-1);
 assert.equal((await push(tasks)).status,200,'Pro can edit');
 await f.storage.delete('pro:entitlement:user_A');
 const again=structuredClone(await pull());assert.equal((await push(again)).status,200,'an unchanged sync is fine without Pro');
 again[0].priority_id='prio_high';const blocked=await push(again);assert.equal(blocked.status,403);assert.match(JSON.stringify(blocked.body),/Pro/);
});
test('study plans: deleting needs a grant; plans without AI criteria are free',async()=>{
 const {f,a,push,pull}=await plannedFixture('plan_free_del_1');
 await f.storage.delete('pro:entitlement:user_A');
 assert.equal((await push([])).status,403,'removing a shielded plan without a grant is refused');
 const grant=await f.call('/study-plan/manage',a.token,'POST',{action:'delete',plan_id:'plan_free_del_1'});
 assert.equal(grant.status,200,JSON.stringify(grant.body));assert.equal(grant.body.guarded,false);assert.equal(grant.body.bypass,null);
 assert.equal(await f.storage.get('pro:emergency:user_A'),undefined,'no bypass charged');
 const partial=structuredClone(await pull()).slice(0,3);assert.equal((await push(partial)).status,403,'removing only part of the plan is refused');
 {const r=await push([]);assert.equal(r.status,200,JSON.stringify(r.body));}
 assert.equal(await f.storage.get('pro:study-delete:user_A:plan_free_del_1'),undefined,'the grant is single use');
 assert.equal((await f.call('/study-plan/manage',a.token,'POST',{action:'delete',plan_id:'plan_free_del_1'})).status,404,'already gone');
 assert.equal((await f.call('/study-plan/manage',a.token,'POST',{action:'delete',plan_id:'bad id'})).status,400);
});
test('study plans: an AI-audited plan costs 2 bypass uses (1 more when a window is open) and opens the 15-minute window',async()=>{
 const {f,a,push,pull}=await plannedFixture('plan_ai_del_123',{audit:true});
 assert.equal((await push([])).status,403,'AI-protected tasks cannot just disappear');
 const seed=async patch=>{const s=await f.storage.get('pro:emergency:user_A')||{cycle_id:'x',uses_left:4,active_until_ms:0,reset_at:Date.now()+86400000};await f.storage.put('pro:emergency:user_A',{...s,reset_at:Date.now()+86400000,...patch});};
 await seed({uses_left:1,active_until_ms:0});
 let r=await f.call('/study-plan/manage',a.token,'POST',{action:'delete',plan_id:'plan_ai_del_123'});assert.equal(r.status,429);assert.match(JSON.stringify(r.body),/needs 2/);
 assert.equal((await f.storage.get('pro:emergency:user_A')).uses_left,1,'nothing charged when blocked');
 await seed({uses_left:4,active_until_ms:0});
 r=await f.call('/study-plan/manage',a.token,'POST',{action:'delete',plan_id:'plan_ai_del_123'});assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal(r.body.guarded,true);assert.equal(r.body.bypass.charged,2);let s=await f.storage.get('pro:emergency:user_A');assert.equal(s.uses_left,2);
 assert.ok(s.active_until_ms>Date.now()&&s.active_until_ms<=Date.now()+15*60000+1000,'normal 15-minute window');
 const window=s.active_until_ms;
 // Window already open: only one more use, the window does not move.
 await seed({uses_left:3,active_until_ms:window});
 r=await f.call('/study-plan/manage',a.token,'POST',{action:'delete',plan_id:'plan_ai_del_123'});assert.equal(r.status,200);assert.equal(r.body.bypass.charged,1);
 s=await f.storage.get('pro:emergency:user_A');assert.equal(s.uses_left,2);assert.equal(s.active_until_ms,window);
 await seed({uses_left:0,active_until_ms:window});
 assert.equal((await f.call('/study-plan/manage',a.token,'POST',{action:'delete',plan_id:'plan_ai_del_123'})).status,429,'an open window with no uses left cannot pay the second use');
 assert.equal((await push([])).status,200,'the plan is removed inside the window');
});
test('Phase 7.17: an AI-audited plan delete also takes 1 of 2 daily uses, open window or not; no daily use left blocks it',async()=>{
 const {f,a}=await plannedFixture('plan_day_del_123',{audit:true});
 const seed=async patch=>{const s=await f.storage.get('pro:emergency:user_A')||{cycle_id:'x',uses_left:4,active_until_ms:0,reset_at:Date.now()+86400000};await f.storage.put('pro:emergency:user_A',{...s,reset_at:Date.now()+86400000,...patch});};
 const del=()=>f.call('/study-plan/manage',a.token,'POST',{action:'delete',plan_id:'plan_day_del_123'});
 let r=await del();assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.bypass.charged,2);assert.equal(r.body.bypass.day_left,1);
 let s=await f.storage.get('pro:emergency:user_A');assert.equal(s.uses_left,2);assert.equal(s.day_used,1);
 r=await del();assert.equal(r.status,200,'window open: 1 weekly use');assert.equal(r.body.bypass.charged,1);assert.equal(r.body.bypass.day_left,0,'still 1 daily use');
 s=await f.storage.get('pro:emergency:user_A');assert.equal(s.uses_left,1);assert.equal(s.day_used,2);
 r=await del();assert.equal(r.status,429);assert.match(JSON.stringify(r.body),/uses for today/);
 assert.equal((await f.storage.get('pro:emergency:user_A')).uses_left,1,'nothing charged when blocked');
 // A new logical day gives the daily uses back; the weekly pool still decides.
 await seed({day:'2000-01-01',active_until_ms:0,uses_left:4});
 r=await del();assert.equal(r.status,200);s=await f.storage.get('pro:emergency:user_A');assert.equal(s.day_used,1);assert.notEqual(s.day,'2000-01-01');
 // A plain activation after a delete on the same day uses the second daily use, then the day is closed.
 await seed({active_until_ms:0});
 assert.equal((await f.call('/pro/emergency',a.token,'POST',{})).status,200);
 await seed({active_until_ms:0});
 const third=await f.call('/pro/emergency',a.token,'POST',{});assert.equal(third.status,429);assert.equal(third.body.code,'BYPASS_DAILY_EXHAUSTED');
 const st=await f.call('/pro/emergency',a.token);assert.equal(st.body.day_left,0);assert.equal(st.body.daily_limit,2);
});
test('Phase 7.17: the daily counter follows the logical day (day_start_hour), Riyadh time',async()=>{
 const {emergencyDay,BYPASS_DAILY}=await import('./pro-backend.js');
 assert.equal(BYPASS_DAILY,2);
 const at=Date.parse('2026-12-12T22:30:00Z'); // 01:30 on 13 Dec in Riyadh
 assert.equal(emergencyDay(at,{}),'2026-12-13');
 assert.equal(emergencyDay(at,{day_start_hour:2}),'2026-12-12','before the day starts it is still yesterday');
 assert.equal(emergencyDay(at,{day_start_hour:9}),'2026-12-13','an invalid hour falls back to midnight');
});
test('study plans: a grant for one plan never frees other protected tasks',async()=>{
 const {f,a,push,pull}=await plannedFixture('plan_scope_1234');
 const tasks=structuredClone(await pull());tasks.push({id:'other_locked',title:'Other',status:'active',ai_locked:true,proof_criteria:'Show it',raw_proof_criteria:'Show it',due_date:'2099-01-01'});
 assert.equal((await push(tasks)).status,200);
 assert.equal((await f.call('/study-plan/manage',a.token,'POST',{action:'delete',plan_id:'plan_scope_1234'})).status,200);
 const gone=(await pull()).filter(t=>t.id==='other_locked');assert.equal((await push(gone)).status,200,'only the plan goes');
 assert.equal((await push([])).status,403,'the unrelated locked task still needs authorization');
});
test('study plans: creation priorities are validated against the saved priorities and units cannot outrank the parent',async()=>{
 const {f,a}=await studyFixture(),created=new Date().toISOString();
 const auth=cfg=>f.call('/study-plan',a.token,'POST',{action:'authorize',config:{...studyConfig,...cfg},plan_id:'plan_prio_'+Math.random().toString(36).slice(2,10),created_at:created,audit:false,criteria:''});
 assert.equal((await auth({parent_priority:'prio_high',unit_priority:'prio_low'})).status,200);
 assert.equal((await auth({parent_priority:'prio_low',unit_priority:'prio_high'})).status,400,'unit above parent');
 assert.equal((await auth({parent_priority:'nope'})).status,400,'unknown priority');
 const t=Study.build({...studyConfig,parent_priority:'prio_med',unit_priority:'prio_low'},'plan_prio_build',created);
 assert.ok(t.filter(x=>!x.parent_id).every(x=>x.priority_id==='prio_med')&&t.filter(x=>x.parent_id).every(x=>x.priority_id==='prio_low'));
 assert.equal(Study.build(studyConfig,'plan_prio_none',created).some(x=>'priority_id' in x),false,'no priority keys when unset');
});

// ---------------------------------------------------------------------------
// Phase 2.4b: re-plan (Worker computes, grant pins the plan's task tree, AI later = bypass, today = phone-lock rule)
// ---------------------------------------------------------------------------
const SM=globalThis.TaskitatorStudyManage;
const dayOf=n=>new Date(Date.now()+3*3600000+n*86400000).toISOString().slice(0,10);
const futureConfig=n=>({...studyConfig,start:dayOf(n),weekdays:[]});
const merge=(local,planId,tree)=>{const ids=SM.planTree(local,planId);return [...local.filter(t=>!ids.has(t.id)),...tree];};
const seedBypass=async(f,patch)=>{const s=await f.storage.get('pro:emergency:user_A')||{cycle_id:'x',uses_left:4,active_until_ms:0,reset_at:Date.now()+86400000};await f.storage.put('pro:emergency:user_A',{...s,reset_at:Date.now()+86400000,...patch});};
test('re-plan: Pro only; plans without AI criteria can move later for free; new day parents sync with the grant',async()=>{
 const {f,a,push,pull}=await plannedFixture('plan_replan_free',{config:futureConfig(10)});
 const opts={rev:'aaaa1',start:dayOf(20),mode:'perDay',per:3,weekdays:[]};
 let r=await f.call('/study-plan/manage',a.token,'POST',{action:'replan',plan_id:'plan_replan_free',options:opts});
 assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.scheduled,10);assert.equal(r.body.days,4);assert.equal(r.body.bypass_used,false);
 assert.equal(await f.storage.get('pro:emergency:user_A'),undefined,'nothing charged');
 const local=await pull(),next=merge(local,'plan_replan_free',r.body.tasks);
 // Local computation matches the Worker exactly.
 assert.deepEqual(SM.replan(local,'plan_replan_free',opts).tasks.filter(t=>SM.planTree(next,'plan_replan_free').has(t.id)).sort((x,y)=>x.id.localeCompare(y.id)),r.body.tasks);
 r=await push(next);assert.equal(r.status,200,JSON.stringify(r.body));
 const after=await pull(),units=after.filter(t=>t.parent_id);assert.equal(units.length,10);assert.ok(units.every(u=>u.due_date>=dayOf(20)));
 assert.equal(after.filter(t=>!t.parent_id).length,4,'old empty days removed, 4 new days');
 assert.equal(await f.storage.get('pro:study-replan:user_A:plan_replan_free'),undefined,'grant is single use');
 // Without a grant, moving a unit to another day is still refused (shield).
 const manual=structuredClone(after),u=manual.find(t=>t.parent_id),other=manual.find(t=>!t.parent_id&&t.id!==u.parent_id);u.parent_id=other.id;
 assert.equal((await push(manual)).status,403);
 await f.storage.delete('pro:entitlement:user_A');
 r=await f.call('/study-plan/manage',a.token,'POST',{action:'replan',plan_id:'plan_replan_free',options:{...opts,rev:'aaaa2'}});assert.equal(r.status,403);assert.match(JSON.stringify(r.body),/Pro/);
});
test('re-plan: AI units moved later or removed need an active bypass window (no extra use); moving earlier is free',async()=>{
 const {f,a,push,pull}=await plannedFixture('plan_replan_ai1',{audit:true,config:futureConfig(10)});
 const call=opts=>f.call('/study-plan/manage',a.token,'POST',{action:'replan',plan_id:'plan_replan_ai1',options:opts});
 let r=await call({rev:'bbbb1',start:dayOf(20),mode:'days',days:5,weekdays:[]});assert.equal(r.status,403);assert.match(JSON.stringify(r.body),/Emergency Bypass/);
 r=await call({rev:'bbbb2',start:dayOf(10),mode:'days',days:5,weekdays:[],skipped:[10]});assert.equal(r.status,403,'removing an AI unit is loosening');
 r=await call({rev:'bbbb3',start:dayOf(5),mode:'perDay',per:5,weekdays:[]});assert.equal(r.status,200,'earlier and denser is free: '+JSON.stringify(r.body));
 assert.equal((await push(merge(await pull(),'plan_replan_ai1',r.body.tasks))).status,200);
 assert.ok((await pull()).filter(t=>t.parent_id).every(t=>t.due_date<=dayOf(6)&&t.ai_locked),'units keep their AI lock');
 await seedBypass(f,{uses_left:3,active_until_ms:Date.now()+10*60000});
 r=await call({rev:'bbbb4',start:dayOf(30),mode:'days',days:2,weekdays:[]});assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.bypass_used,true);
 assert.equal((await f.storage.get('pro:emergency:user_A')).uses_left,3,'re-plan never charges a use by itself');
 await seedBypass(f,{active_until_ms:0});
 assert.equal((await push(merge(await pull(),'plan_replan_ai1',r.body.tasks))).status,200,'the grant outlives the window it was approved in');
});
test('re-plan: work due today moved off today follows the phone-lock rule',async()=>{
 const {f,a,push,pull}=await plannedFixture('plan_replan_today',{config:futureConfig(0)});
 const call=opts=>f.call('/study-plan/manage',a.token,'POST',{action:'replan',plan_id:'plan_replan_today',options:opts});
 let r=await call({rev:'cccc1',start:dayOf(1),mode:'days',days:5,weekdays:[]});assert.equal(r.status,403);assert.match(JSON.stringify(r.body),/today/);
 assert.equal((await call({rev:'cccc2',start:dayOf(-1),mode:'days',days:5,weekdays:[]})).status,400,'cannot start before today');
 r=await call({rev:'cccc3',start:dayOf(0),mode:'perDay',per:10,weekdays:[]});assert.equal(r.status,200,'pulling everything into today is tightening');
 await seedBypass(f,{uses_left:4,active_until_ms:Date.now()+10*60000});
 r=await call({rev:'cccc4',start:dayOf(1),mode:'days',days:5,weekdays:[]});assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal((await push(merge(await pull(),'plan_replan_today',r.body.tasks))).status,200);
});
test('re-plan: the grant pins the whole plan tree; tampering or detaching a unit is checked normally',async()=>{
 const {f,a,push,pull}=await plannedFixture('plan_replan_tamp',{audit:true,config:futureConfig(10)});
 await seedBypass(f,{uses_left:4,active_until_ms:Date.now()+10*60000});
 const r=await f.call('/study-plan/manage',a.token,'POST',{action:'replan',plan_id:'plan_replan_tamp',options:{rev:'dddd1',start:dayOf(12),mode:'days',days:5,weekdays:[],skipped:[10]}});
 assert.equal(r.status,200,JSON.stringify(r.body));
 await seedBypass(f,{active_until_ms:0});
 const local=await pull();
 const changed=structuredClone(merge(local,'plan_replan_tamp',r.body.tasks));changed.find(t=>t.parent_id).due_date=dayOf(90);
 assert.equal((await push(changed)).status,403,'one unit pushed further than approved');
 const detached=structuredClone(merge(local,'plan_replan_tamp',r.body.tasks));const u10=structuredClone(local.find(t=>t.id.endsWith('_unit_10')));delete u10.study_plan_id;u10.parent_id=null;u10.due_date=dayOf(90);detached.push(u10);
 assert.equal((await push(detached)).status,403,'a removed AI unit cannot survive outside the plan');
 assert.equal((await push(merge(local,'plan_replan_tamp',r.body.tasks))).status,200,'the exact approved result syncs');
 assert.equal((await pull()).some(t=>t.id.endsWith('_unit_10')),false);
});

// ---------------------------------------------------------------------------
// Phase 2.5: criteria editing (one AI request: validation + comparison against the ORIGINAL; Worker decides)
// ---------------------------------------------------------------------------
const CE=globalThis.TaskitatorCriteriaEdit;
async function criteriaFixture(){
 const f=fixture(),a=await create(f),ORIG='Photo of 2 handwritten pages with today\'s date.';
 const base={id:'lock_ce_1',title:'Essay',status:'active',ai_locked:true,proof_criteria:ORIG,raw_proof_criteria:ORIG,due_date:'2099-01-01'};
 let r=await f.call('/sync/push',a.token,'POST',{tasks:[base,{id:'plain_ce',title:'Plain',status:'active'}],settings:{},base_version:0,mutation_id:'criteria_edit_seed'});assert.equal(r.status,200,JSON.stringify(r.body));
 let reply={score:9,passed:true,critique:'Clear',suggested_rewrite:'',comparison:'stricter',comparison_reason:'Adds a page.'};const prompts=[];
 f.service.ai.generate=async(identity,body)=>{prompts.push(body.payload.contents[0].parts[0].text);assert.equal(body.payload.taskitatorFormat,'criteria-edit');return {candidates:[{content:{parts:[{text:JSON.stringify(reply)}]}}]};};
 const edit=criteria=>f.call('/criteria/edit',a.token,'POST',{task_id:'lock_ce_1',criteria,provider:'gemini',model:'test'});
 const pull=async()=>(await f.call('/sync/pull',a.token)).body.tasks;
 const push=async list=>{const p=await f.call('/sync/pull',a.token);return f.call('/sync/push',a.token,'POST',{tasks:list,settings:{},base_version:p.body.version,mutation_id:crypto.randomUUID()});};
 return {f,a,ORIG,edit,pull,push,prompts,set:r=>{reply={...reply,...r};}};
}
test('criteria edit: same or stricter is granted; only the exact granted text syncs; the grant is single use',async()=>{
 const {f,ORIG,edit,pull,push,prompts}=await criteriaFixture();
 let r=await edit('Photo of 3 handwritten pages with today\'s date.');assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal(r.body.allowed,true);assert.equal(r.body.override,false);assert.deepEqual(r.body.grant,{proof_criteria:'Photo of 3 handwritten pages with today\'s date.',raw_proof_criteria:'Photo of 3 handwritten pages with today\'s date.',original_proof_criteria:ORIG});
 assert.match(prompts[0],/original_criteria/);assert.ok(prompts[0].includes(JSON.stringify(ORIG).slice(1,-1)));
 const tasks=await pull(),tampered=tasks.map(t=>t.id==='lock_ce_1'?{...CE.apply(t,r.body.grant),proof_criteria:'Anything'}:t);
 assert.equal((await push(tampered)).status,403,'text other than the granted text is refused');
 assert.equal((await push(tasks.map(t=>t.id==='lock_ce_1'?CE.apply(t,r.body.grant):t))).status,200);
 const saved=(await pull()).find(t=>t.id==='lock_ce_1');assert.equal(saved.original_proof_criteria,ORIG);assert.equal(saved.ai_locked,true);
 assert.equal(await f.storage.get('pro:criteria-edit:user_A:lock_ce_1'),undefined,'grant consumed');
 // A second edit is compared against the ORIGINAL, not the latest text.
 r=await edit('Photo of 4 handwritten pages with today\'s date.');assert.equal(r.body.grant.original_proof_criteria,ORIG);
 assert.ok(prompts[1].includes(JSON.stringify(ORIG).slice(1,-1)));
 // The original can never be rewritten, even with a grant in hand for other text.
 const again=(await pull()).map(t=>t.id==='lock_ce_1'?{...CE.apply(t,r.body.grant),original_proof_criteria:'Nothing'}:t);
 assert.equal((await push(again)).status,403);
});
test('criteria edit: weaker or different is refused with the reason unless a bypass window is already active',async()=>{
 const {f,edit,set}=await criteriaFixture();
 set({comparison:'weaker',comparison_reason:'Drops the date: you would no longer have to show today\'s date.'});
 let r=await edit('Photo of 2 handwritten pages.');assert.equal(r.status,200);assert.equal(r.body.allowed,false);assert.equal(r.body.reason,'comparison');
 assert.match(r.body.message,/weaker/);assert.match(r.body.message,/no longer have to show/);assert.match(r.body.message,/activate Emergency Bypass/);
 assert.equal(r.body.grant,undefined);assert.equal(await f.storage.get('pro:criteria-edit:user_A:lock_ce_1'),undefined);
 await f.storage.put('pro:emergency:user_A',{cycle_id:'x',uses_left:3,active_until_ms:Date.now()+10*60000,reset_at:Date.now()+86400000});
 r=await edit('Photo of 2 handwritten pages.');assert.equal(r.body.allowed,true);assert.equal(r.body.override,true);
 assert.equal((await f.storage.get('pro:emergency:user_A')).uses_left,3,'no extra use is charged');
 // Bypass never overrides validation.
 set({score:5,passed:false,critique:'Not verifiable',comparison:'same'});
 r=await edit('Think about the essay.');assert.equal(r.body.allowed,false);assert.equal(r.body.reason,'validation');assert.match(r.body.message,/5\/10/);
});
test('criteria edit: input checks; the original text cannot be planted on any task',async()=>{
 const {f,a,ORIG,edit,pull,push}=await criteriaFixture();
 assert.equal((await edit(ORIG)).status,400,'unchanged');
 assert.equal((await edit('Photo of page {num}')).status,400,'no variables');
 assert.equal((await edit('x'.repeat(4001))).status,400);
 assert.equal((await f.call('/criteria/edit',a.token,'POST',{task_id:'plain_ce',criteria:'Photo',provider:'gemini',model:'test'})).status,400,'only AI-locked tasks');
 assert.equal((await f.call('/criteria/edit',a.token,'POST',{task_id:'missing_task',criteria:'Photo',provider:'gemini',model:'test'})).status,404);
 const planted=(await pull()).map(t=>t.id==='plain_ce'?{...t,original_proof_criteria:'Easy'}:t);
 assert.equal((await push(planted)).status,403,'an unlocked task cannot carry a planted original');
 const fresh=[...(await pull()),{id:'new_lock',title:'New',status:'active',ai_locked:true,proof_criteria:'Hard',raw_proof_criteria:'Hard',original_proof_criteria:'Easy',due_date:'2099-01-01'}];
 assert.equal((await push(fresh)).status,403,'a new lock cannot carry a planted original');
});
test('criteria edit: shared rules and output shape',async()=>{
 const {hostedBucket}=await import('./worker.js');
 assert.equal(hostedBucket('criteria-edit'),'validation','metered like validation');
 const ok={score:8,passed:true,critique:'',suggested_rewrite:'',comparison:'same',comparison_reason:'Same evidence.'};
 assert.equal(CE.valid(ok),true);for(const bad of [{comparison:'looser'},{passed:false},{score:11,passed:true},{comparison_reason:3}])assert.equal(CE.valid({...ok,...bad}),false);
 assert.deepEqual(CE.decide(ok,false),{allowed:true,override:false});assert.equal(CE.decide({...ok,comparison:'different'},false).allowed,false);
 assert.equal(CE.originalOf({proof_criteria:'B',original_proof_criteria:'A'}),'A');assert.equal(CE.originalOf({proof_criteria:' B '}),'B');
 assert.throws(()=>CE.check({ai_locked:true,status:'active',recurrence_series_id:'s1',proof_criteria:'A'},'B'),/Recurrence/);
 assert.throws(()=>CE.check({ai_locked:true,status:'completed',proof_criteria:'A'},'B'),/unfinished/);
});
test('re-plan with explicit per-date schedule: matches the local computation, syncs with the grant, rejects a balance mismatch',async()=>{
 const {f,a,push,pull}=await plannedFixture('plan_replan_dates',{config:futureConfig(10)});
 const call=opts=>f.call('/study-plan/manage',a.token,'POST',{action:'replan',plan_id:'plan_replan_dates',options:opts});
 const dates=[dayOf(12),dayOf(13),dayOf(30)],opts={rev:'dddd1',start:dates[0],mode:'days',days:3,weekdays:[],counts:[1,6,3],dates};
 let r=await call({...opts,counts:[1,6,4]});assert.equal(r.status,400,'a surplus is refused');assert.match(JSON.stringify(r.body),/add up/);
 r=await call({...opts,dates:[dates[1],dates[0],dates[2]]});assert.equal(r.status,400,'dates must be in order');
 r=await call(opts);assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.days,3);
 const local=await pull(),next=merge(local,'plan_replan_dates',r.body.tasks);
 assert.deepEqual(SM.replan(local,'plan_replan_dates',opts).tasks.filter(t=>SM.planTree(next,'plan_replan_dates').has(t.id)).sort((x,y)=>x.id.localeCompare(y.id)),r.body.tasks);
 assert.equal((await push(next)).status,200);
 const after=(await pull()).filter(t=>!t.parent_id);assert.deepEqual(after.map(t=>t.due_date).sort(),dates);
});
test('study plan creation with explicit dates and excluded units: the Worker builds and pins exactly what the browser builds',async()=>{
 const dates=['2026-10-27','2026-10-29','2026-11-10','2026-11-11','2026-11-20'],config={...studyConfig,days:5,counts:[3,1,2,1,3],dates,exclude:[2,9]};
 const {f,pull}=await plannedFixture('plan_dates_excl',{audit:true,config});
 const tasks=await pull(),units=tasks.filter(t=>t.parent_id);
 assert.equal(units.length,10);assert.deepEqual(tasks.filter(t=>!t.parent_id).map(t=>t.due_date).sort(),dates);
 assert.deepEqual(units.filter(u=>!u.ai_locked).map(u=>u.raw_title).sort(),['Lesson.{num==2}','Lesson.{num==9}']);
});

import { sleepLockingPeriod } from './worker.js';
test('Sleep Lock "today" override changes one night only and reverts to the default',()=>{
 const s={enabled:true,bedtime:'23:00',wake_time:'07:00',today:{day:'2026-10-25',bedtime:'22:00',wake_time:'07:00'}};
 assert.equal(sleepLockActive(s,Date.parse('2026-10-25T19:30:00Z')),true,'Sunday 22:30 Riyadh is inside the 22:00 override');
 assert.equal(sleepLockActive(s,Date.parse('2026-10-26T19:30:00Z')),false,'Monday 22:30 reverts to the 23:00 default');
 assert.equal(sleepLockActive(s,Date.parse('2026-10-26T20:00:00Z')),true);
 assert.equal(sleepWindow(s,Date.parse('2026-10-26T01:00:00Z')).day,'2026-10-25','after midnight the override night is still the active one');
 assert.equal(sleepLockingPeriod(s,Date.parse('2026-10-25T16:59:00Z')).locked,false);
 assert.equal(sleepLockingPeriod(s,Date.parse('2026-10-25T17:00:00Z')).locked,true,'locking period opens 2 hours before the (overridden) bedtime');
 assert.equal(sleepLockingPeriod({...s,today:null},Date.parse('2026-10-25T17:30:00Z')).locked,false,'without the override the default 23:00 lock opens at 21:00');
});
function sleepFixture(){
 const f=fixture(),date=new Date(Date.now()+3*3600000),n=date.getUTCHours()*60+date.getUTCMinutes(),time=m=>String(Math.floor(((m%1440)+1440)%1440/60)).padStart(2,'0')+':'+String(((m%60)+60)%60).padStart(2,'0');
 return {f,n,time};
}
test('Firm mode: nothing is restricted when it is off',async()=>{
 const {f,n,time}=sleepFixture(),a=await create(f);let rev=0;
 const save=async(o)=>{const r=await f.call('/sleep-lock',a.token,'POST',{enabled:true,bedtime:time(n+60),wake_time:time(n+480),revision:rev,...o});if(r.status===200)rev=r.body.schedule.revision;return r.status;};
 assert.equal(await save({}),200);assert.equal(await save({bedtime:time(n+90)}),200,'later bedtime is free in normal mode');
 assert.equal(await save({enabled:false}),200);
});
test('Firm mode: inside the locking period only earlier times are free; the rest needs Emergency Bypass',async()=>{
 const {f,n,time}=sleepFixture(),a=await create(f);let rev=0;
 const base={enabled:true,bedtime:time(n+60),wake_time:time(n+480)};
 const save=async(o)=>{const r=await f.call('/sleep-lock',a.token,'POST',{...base,revision:rev,...o});if(r.status===200){rev=r.body.schedule.revision;Object.assign(base,{enabled:r.body.schedule.enabled,bedtime:r.body.schedule.bedtime,wake_time:r.body.schedule.wake_time});}return r.status;};
 assert.equal(await save({firm:true}),200,'turning Firm mode on is always free');
 const get=(await f.call('/sleep-lock',a.token)).body;assert.equal(get.schedule.firm,true);assert.equal(get.locking.locked,true);
 assert.equal(await save({bedtime:time(n+90)}),403,'later bedtime');
 assert.equal(await save({wake_time:time(n+540)}),403,'later wake-up');
 assert.equal(await save({enabled:false}),403,'disabling');
 assert.equal(await save({firm:false}),403,'turning Firm mode off');
 assert.equal(await save({today:{bedtime:time(n+90),wake_time:time(n+480)}}),403,'a later bedtime for today only');
 assert.equal((await f.call('/sleep-lock',a.token,'POST',{action:'delay',minutes:30,revision:rev})).status,403,'delay is not offered');
 assert.equal(await save({bedtime:time(n+30)}),200,'earlier bedtime is free');
 assert.equal(await save({wake_time:time(n+420)}),200,'earlier wake-up is free');
 assert.equal(await save({today:{bedtime:time(n+20),wake_time:time(n+400)}}),200,'an earlier time for today only is free');
 const t=(await f.call('/sleep-lock',a.token)).body.schedule;assert.equal(t.bedtime,time(n+30),'the default is untouched by the today override');assert.equal(t.today.bedtime,time(n+20));
 await f.call('/emergency',a.token,'POST',{});
 assert.equal(await save({bedtime:time(n+200)}),200,'Emergency Bypass allows the restricted change');
});
test('Firm mode: before the locking period, edits and delays are free',async()=>{
 const {f,n,time}=sleepFixture(),a=await create(f);let rev=0;
 const base={enabled:true,bedtime:time(n+240),wake_time:time(n+720)};
 const save=async(o)=>{const r=await f.call('/sleep-lock',a.token,'POST',{...base,revision:rev,...o});if(r.status===200){rev=r.body.schedule.revision;Object.assign(base,{bedtime:r.body.schedule.bedtime,wake_time:r.body.schedule.wake_time});}return r.status;};
 assert.equal(await save({firm:true}),200);assert.equal((await f.call('/sleep-lock',a.token)).body.locking.locked,false);
 assert.equal(await save({bedtime:time(n+300)}),200,'later bedtime is free more than 2h ahead');
 assert.equal((await f.call('/sleep-lock',a.token,'POST',{action:'delay',minutes:30,revision:rev})).status,200,'delay still works when planned ahead');
 assert.equal(await save({firm:false}),200);
});
test('Sleep Lock: rejects malformed firm and today values',async()=>{
 const {f,n,time}=sleepFixture(),a=await create(f),b={enabled:true,bedtime:time(n+240),wake_time:time(n+720),revision:0};
 for(const bad of [{firm:'yes'},{today:'x'},{today:{bedtime:'25:00',wake_time:'07:00'}},{today:{bedtime:'22:00',wake_time:'22:00'}},{today:{bedtime:'22:00',wake_time:'07:00',day:'2020-01-01'}}])assert.equal((await f.call('/sleep-lock',a.token,'POST',{...b,...bad})).status,400,JSON.stringify(bad));
});

// ---------------------------------------------------------------------------
// Phase 2.9: soft reschedule (Pro spread, free "move overdue to today")
// ---------------------------------------------------------------------------
const lateConfig={...studyConfig,start:dayOf(-2),weekdays:[]};
const layout=tasks=>{const by=new Map(tasks.map(t=>[t.id,t])),o={};for(const t of tasks)if(t.parent_id){const d=by.get(t.parent_id).due_date;(o[d]??=[]).push(SM.unitNumber(t));}for(const k of Object.keys(o))o[k].sort((x,y)=>x-y);return o;};
test('soft reschedule: Pro spreads only the overdue units; days only gain; the result syncs once and uses the day',async()=>{
 const {f,a,push,pull}=await plannedFixture('plan_soft_spread',{config:lateConfig});
 const call=options=>f.call('/study-plan/manage',a.token,'POST',{action:'soften',plan_id:'plan_soft_spread',options});
 let r=await call({rev:'ssss1',mode:'spread',scope:'max'});assert.equal(r.status,200,JSON.stringify(r.body));
 assert.deepEqual(layout(r.body.tasks),{[dayOf(0)]:[1,2,3,4],[dayOf(1)]:[5,6,7],[dayOf(2)]:[8,9,10]});assert.equal(r.body.overdue,4);
 // A refused or abandoned sync does not cost the day.
 r=await call({rev:'ssss2',mode:'spread',scope:'until',until:dayOf(1)});assert.equal(r.status,200,JSON.stringify(r.body));
 assert.deepEqual(layout(r.body.tasks),{[dayOf(0)]:[1,2,3,4],[dayOf(1)]:[5,6,7,8],[dayOf(2)]:[9,10]});
 const local=await pull();
 assert.deepEqual(SM.softReschedule(local,'plan_soft_spread',{rev:'ssss2',mode:'spread',scope:'until',until:dayOf(1)},dayOf(0)).tasks.filter(t=>SM.planTree(merge(local,'plan_soft_spread',r.body.tasks),'plan_soft_spread').has(t.id)).sort((x,y)=>x.id.localeCompare(y.id)),r.body.tasks,'browser and Worker agree');
 assert.equal((await push(merge(local,'plan_soft_spread',r.body.tasks))).status,200);
 const after=await pull();assert.deepEqual(layout(after),{[dayOf(0)]:[1,2,3,4],[dayOf(1)]:[5,6,7,8],[dayOf(2)]:[9,10]});
 assert.equal(after.filter(t=>!t.parent_id).length,3,'the two past days are gone');
 assert.equal(await f.storage.get('pro:study-replan:user_A:plan_soft_spread'),undefined,'single-use grant');
 assert.equal((await f.storage.get('pro:study-soft:user_A:plan_soft_spread')).day,dayOf(0));
 assert.equal((await call({rev:'ssss3',mode:'spread',scope:'max'})).status,400,'nothing is overdue any more');
});
test('soft reschedule: once a day per plan, Pro only, plan days only, today stays included',async()=>{
 const {f,a,push,pull}=await plannedFixture('plan_soft_rules',{config:lateConfig});
 const call=options=>f.call('/study-plan/manage',a.token,'POST',{action:'soften',plan_id:'plan_soft_rules',options});
 assert.equal((await call({rev:'rrrr1',mode:'spread',scope:'dates',dates:[dayOf(1),dayOf(2)]})).status,400,'today is a study day, so it must be in');
 assert.equal((await call({rev:'rrrr2',mode:'spread',scope:'dates',dates:[dayOf(0),dayOf(40)]})).status,400,'only days that belong to the plan');
 assert.equal((await call({rev:'rrrr3',mode:'spread',scope:'until',until:dayOf(-1)})).status,400);
 assert.equal((await call({rev:'rrrr4',mode:'nope'})).status,400);
 let r=await call({rev:'rrrr5',mode:'spread',scope:'dates',dates:[dayOf(0),dayOf(2)]});assert.equal(r.status,200,JSON.stringify(r.body));
 assert.deepEqual(layout(r.body.tasks),{[dayOf(0)]:[1,2,3,4],[dayOf(1)]:[5,6],[dayOf(2)]:[7,8,9,10]});
 assert.equal((await push(merge(await pull(),'plan_soft_rules',r.body.tasks))).status,200);
 await f.storage.put('pro:study-soft:user_A:plan_soft_rules',{day:dayOf(0),locked:[],expires:Date.now()+1e6});
 // Make something overdue again by moving the clock back one day on the mark only.
 await f.storage.delete('pro:entitlement:user_A');
 r=await call({rev:'rrrr6',mode:'spread',scope:'max'});assert.equal(r.status,403);assert.match(JSON.stringify(r.body),/Pro/);
});
test('soft reschedule: AI-audited and shielded units can be spread; only their day changes',async()=>{
 const {f,a,push,pull}=await plannedFixture('plan_soft_ai',{audit:true,config:lateConfig});
 const before=await pull(),r=await f.call('/study-plan/manage',a.token,'POST',{action:'soften',plan_id:'plan_soft_ai',options:{rev:'aaaa1',mode:'spread',scope:'max'}});
 assert.equal(r.status,200,JSON.stringify(r.body));assert.ok(r.body.locked_moved>=4);assert.equal(await f.storage.get('pro:emergency:user_A'),undefined,'no bypass use');
 assert.equal((await push(merge(before,'plan_soft_ai',r.body.tasks))).status,200);
 const after=await pull(),was=new Map(before.map(t=>[t.id,t]));
 for(const u of after.filter(t=>t.parent_id)){const o=was.get(u.id);for(const k of ['title','raw_title','proof_criteria','raw_proof_criteria','original_proof_criteria','ai_locked','strict_prerequisites','status'])assert.equal(JSON.stringify(u[k]??null),JSON.stringify(o[k]??null),k);}
 assert.ok(after.filter(t=>t.parent_id).every(u=>u.ai_locked));assert.ok(after.filter(t=>!t.parent_id).every(p=>p.strict_prerequisites));
 const mark=await f.storage.get('pro:study-soft:user_A:plan_soft_ai');assert.ok(mark.locked.length>=4,'moved locked units are logged');
});
test('soft reschedule: move overdue to today is free; audited units need Emergency Bypass; tampering is refused',async()=>{
 const free=await plannedFixture('plan_soft_today',{config:lateConfig});
 await free.f.storage.delete('pro:entitlement:user_A');
 const call=(o,id='plan_soft_today',f=free.f,a=free.a)=>f.call('/study-plan/manage',a.token,'POST',{action:'soften',plan_id:id,options:o});
 let r=await call({rev:'tttt1',mode:'today'});assert.equal(r.status,200,JSON.stringify(r.body));assert.deepEqual(layout(r.body.tasks),{[dayOf(0)]:[1,2,3,4,5,6],[dayOf(1)]:[7,8],[dayOf(2)]:[9,10]});
 const local=await free.pull();
 const tampered=structuredClone(merge(local,'plan_soft_today',r.body.tasks));tampered.find(t=>t.parent_id&&t.due_date===dayOf(2)).due_date=dayOf(90);
 assert.equal((await free.push(tampered)).status,403,'one unit pushed further than approved');
 assert.equal((await free.push(merge(local,'plan_soft_today',r.body.tasks))).status,200);
 assert.equal(await free.f.storage.get('pro:study-soft:user_A:plan_soft_today'),undefined,'moving to today does not use the daily spread');
 const ai=await plannedFixture('plan_soft_aitd',{audit:true,config:lateConfig});
 r=await call({rev:'tttt2',mode:'today'},'plan_soft_aitd',ai.f,ai.a);assert.equal(r.status,403);assert.match(JSON.stringify(r.body),/Emergency Bypass/);
 await ai.f.storage.put('pro:emergency:user_A',{cycle_id:'x',uses_left:4,active_until_ms:Date.now()+10*60000,reset_at:Date.now()+86400000});
 r=await call({rev:'tttt3',mode:'today'},'plan_soft_aitd',ai.f,ai.a);assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal((await ai.push(merge(await ai.pull(),'plan_soft_aitd',r.body.tasks))).status,200);
});
test('soft reschedule: when today is not a study day nothing lands on today unless the user stacks it',async()=>{
 const cfg={...studyConfig,start:dayOf(-3),weekdays:[],counts:[2,2,2,2,2],dates:[dayOf(-3),dayOf(-2),dayOf(-1),dayOf(1),dayOf(3)]};
 const {f,a,push,pull}=await plannedFixture('plan_soft_off',{config:cfg});
 const call=o=>f.call('/study-plan/manage',a.token,'POST',{action:'soften',plan_id:'plan_soft_off',options:o});
 let r=await call({rev:'oooo1',mode:'spread',scope:'max'});assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal(layout(r.body.tasks)[dayOf(0)],undefined,'nothing on today');assert.deepEqual(layout(r.body.tasks),{[dayOf(1)]:[1,2,3,4,5],[dayOf(3)]:[6,7,8,9,10]});
 r=await call({rev:'oooo2',mode:'today'});assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal(layout(r.body.tasks)[dayOf(0)].length,6,'stacked on a new day for today');
 assert.equal((await push(merge(await pull(),'plan_soft_off',r.body.tasks))).status,200,'the new day parent syncs with the grant');
});

test('Phase 4.2: a task with unfinished AI-audited work cannot leave its parent; adding load and bypass are fine',async()=>{
    const audited={ai_locked:true,proof_criteria:'The saved required artifact'};
    const base=()=>[dpTask('P'),dpTask('Q'),dpTask('R',audited),dpTask('C',{parent_id:'P',...audited}),dpTask('N',{parent_id:'P'}),dpTask('G',{parent_id:'P'}),dpTask('GC',{parent_id:'G',...audited})];
    const {f,a}=await dpFixture();
    assert.equal((await dpSave(f,a,base())).status,200);
    const move=(id,parent)=>dpSave(f,a,base().map(t=>t.id===id?{...t,parent_id:parent}:t));
    for(const [id,parent] of [['C','Q'],['C',null],['G','Q'],['G',null]]){ // the audited task itself, and a plain task whose branch holds one
        const r=await move(id,parent);assert.equal(r.status,403,id+'->'+parent);assert.equal(r.body.code,'REQUIREMENTS_LOCKED');
    }
    assert.equal((await dpSave(f,a,base().map(t=>t.id==='N'?{...t,parent_id:'Q'}:t))).status,200); // a plain task moves freely
    assert.equal((await dpSave(f,a,base().map(t=>t.id==='N'?{...t,parent_id:'Q'}:t.id==='R'?{...t,parent_id:'P'}:t))).status,200); // an audited root task moving under a parent adds load
    assert.equal((await f.call('/pro/emergency',a.token,'POST',{})).status,200);
    assert.equal((await move('C','Q')).status,200); // Emergency Bypass lifts it
});

// Audit H3: account deletion also removes the account's identifying Universe content in other members' Universes.
test('Universe: account deletion purge removes username, comment/proof text, review reasons and operation results; other accounts are untouched',async()=>{
    const u=await universeFixture(),svc=u.f.service.universe;
    // Base schema only: nothing to purge yet, and missing later-phase tables are not an error.
    await svc.purgeAccount('user_Gone');
    for(const file of ['universe-phase2.sql','universe-phase3.sql','universe-phase5.sql','universe-phase6-7.sql'])u.db.sql.exec(readFileSync(new URL('./uni/'+file,import.meta.url),'utf8'));
    const run=(sql,...v)=>u.db.sql.prepare(sql).run(...v),get=(sql,...v)=>u.db.sql.prepare(sql).get(...v);
    u.db.sql.exec('PRAGMA foreign_keys=OFF');
    for(const id of ['user_Gone','user_Stay']){
        run('INSERT INTO universe_accounts(account_id,joined_limit,created_at) VALUES(?,2,1)',id);
        run('INSERT INTO universe_profiles VALUES(?,?)',id,'name_'+id);
        run('INSERT INTO universe_comments(id,group_id,actor_id,body,reason,created_at,updated_at) VALUES(?,?,?,?,?,1,1)','c_'+id,'g1',id,'private words','why');
        run('INSERT INTO universe_submissions(id,group_id,assignment_id,actor_id,task_revision,data,created_at,disputed,retain_until) VALUES(?,?,?,?,1,?,1,1,NULL)','s_'+id,'g1','a1',id,'{"text":"my proof"}');
        run('INSERT INTO universe_operations VALUES(?,?,?,?,?,1)',id,'op_'+id+'_12345678','scope','hash','{"x":1}');
    }
    run("UPDATE universe_submissions SET reviewer_id='user_Gone',reason='reviewer note' WHERE id='s_user_Stay'");
    await svc.purgeAccount('user_Gone');await svc.purgeAccount('user_Gone'); // repeatable
    assert.equal(get("SELECT 1 x FROM universe_profiles WHERE account_id='user_Gone'"),undefined);
    assert.deepEqual({...get("SELECT body,reason FROM universe_comments WHERE id='c_user_Gone'")},{body:'',reason:null});
    assert.deepEqual({...get("SELECT data,disputed,retain_until FROM universe_submissions WHERE id='s_user_Gone'")},{data:'{}',disputed:0,retain_until:0});
    assert.equal(get("SELECT 1 x FROM universe_operations WHERE actor_id='user_Gone'"),undefined);
    // The other account keeps everything except the deleted reviewer's free-text reason.
    assert.equal(get("SELECT username FROM universe_profiles WHERE account_id='user_Stay'").username,'name_user_Stay');
    assert.equal(get("SELECT body FROM universe_comments WHERE id='c_user_Stay'").body,'private words');
    assert.deepEqual({...get("SELECT data,reason FROM universe_submissions WHERE id='s_user_Stay'")},{data:'{"text":"my proof"}',reason:''});
    assert.equal(get("SELECT result FROM universe_operations WHERE actor_id='user_Stay'").result,'{"x":1}');
});

test('audit M6: a Google return alone verifies nothing; only the starting session with the completion secret does',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a);
    const google=await startGoogle(f,a.token,'api-key-reveal');f.setGoogleToken(await googleIdToken(google.record.nonce));
    const callback=await f.service.fetch(new Request('https://worker.test/auth/verification/google/callback?state='+google.id+'&code=test-code'));
    const completion=/\.([a-f0-9]{64})$/.exec(callback.headers.get('Location'))[1];
    // Whoever started the flow knows the id but not the secret: the proof stays unusable.
    assert.equal((await f.call('/auth/verification/status',a.token,'POST',{verification_id:google.id,action:'api-key-reveal'})).body.verified,false);
    assert.equal((await f.call('/ai/keys/reveal',a.token,'POST',{verification_id:google.id})).status,403);
    for(const wrong of ['f'.repeat(64),'short',123])
        assert.equal((await f.call('/auth/verification/status',a.token,'POST',{verification_id:google.id,action:'api-key-reveal',completion:wrong})).body.verified,false);
    // Another session of the same user cannot complete it, even with the secret.
    f.sessionOwners.set('sess_Alternate','user_A');
    assert.equal((await f.call('/auth/verification/status',await jwt('user_A',{sid:'sess_Alternate'}),'POST',{verification_id:google.id,action:'api-key-reveal',completion})).status,403);
    const record=await f.storage.get('action-proof:'+await sha256(google.id));
    assert.equal(record.status,'returned');assert.notEqual(record.completion,completion);
    assert.equal((await f.call('/auth/verification/status',a.token,'POST',{verification_id:google.id,action:'api-key-reveal',completion})).body.verified,true);
    assert.equal((await f.storage.get('action-proof:'+await sha256(google.id))).completion,undefined);
    assert.equal((await f.call('/ai/keys/reveal',a.token,'POST',{verification_id:google.id})).status,200);
});
test('audit M6: a failed Google return carries no completion secret',async()=>{
    const f=fixture(),a=await create(f),google=await startGoogle(f,a.token);
    f.setGoogleToken(await googleIdToken(google.record.nonce,{sub:'other_google'}));
    const callback=await f.service.fetch(new Request('https://worker.test/auth/verification/google/callback?state='+google.id+'&code=test-code'));
    assert.equal(callback.headers.get('Location'),origin+'/settings.html#delete-verification='+google.id);
});
test('audit M6: optional Google session-age limit requests auth_time and rejects an old or missing sign-in time',async()=>{
    const now=Math.floor(Date.now()/1000);
    for(const [auth_time,ok] of [[now-30,true],[now-900,false],[undefined,false]]){
        const f=fixture(),a=await create(f);f.env.GOOGLE_VERIFICATION_MAX_AUTH_AGE_SECONDS='300';
        const google=await startGoogle(f,a.token);
        assert.deepEqual(JSON.parse(new URL(google.url).searchParams.get('claims')),{id_token:{auth_time:{essential:true}}});
        f.setGoogleToken(await googleIdToken(google.record.nonce,auth_time===undefined?{}:{auth_time}));
        const callback=await f.service.fetch(new Request('https://worker.test/auth/verification/google/callback?state='+google.id+'&code=test-code'));
        assert.equal(/\.[a-f0-9]{64}$/.test(callback.headers.get('Location')),ok);
        const status=await f.call('/auth/verification/status',a.token,'POST',{verification_id:google.id});
        if(!ok){assert.equal(status.body.verified,false);assert.equal(status.body.reason,'google-session-old');}
    }
    // Unset or invalid: no claims request and no limit.
    for(const value of [undefined,'','0','30','abc','999999']){
        const f=fixture(),a=await create(f);if(value!==undefined)f.env.GOOGLE_VERIFICATION_MAX_AUTH_AGE_SECONDS=value;
        const google=await startGoogle(f,a.token);
        assert.equal(new URL(google.url).searchParams.get('claims'),null,String(value));
    }
});

test('audit L4: the legacy KV purge tool refuses to run before the migration deadline and reads the namespace from wrangler.toml',async()=>{
    const {purgeBlocked,namespaceId,PREFIXES}=await import('./tools/purge-legacy-kv.mjs');
    const now=Date.parse('2026-11-16T00:00:00Z');
    for(const bad of [undefined,'','soon'])assert.match(purgeBlocked(bad,now),/--until/);
    assert.match(purgeBlocked('2026-12-31',now),/still open/);
    assert.equal(purgeBlocked('2026-11-15',now),null);
    assert.deepEqual(PREFIXES,['user_reg:','user_data:']);
    const fs=await import('node:fs');
    assert.match(namespaceId(fs.readFileSync(new URL('./wrangler.toml',import.meta.url),'utf8')),/^[a-f0-9]{32}$/);
    assert.equal(namespaceId('[[kv_namespaces]]\nbinding = "OTHER"\nid = "'+'a'.repeat(32)+'"'),null);
});

// ---------------------------------------------------------------------------
// Phase 6.1.1: Worker rules for Count bonus tasks, Dynamic Bonus, AI audit exclusivity and Assign to today
// ---------------------------------------------------------------------------
const plain=(id,extra={})=>({id,title:id,status:'active',ai_locked:false,proof_criteria:'',...extra});
test('Phase 6.1.1: loosening counted bonus work is refused with a rejected list; finishing today lifts it',async()=>{
 const f=fixture(),a=await create(f),on={status_bonus_count:true};
 assert.equal((await save(f,a,[plain('b',{is_bonus:true,due_date:'today'})],{settings:on})).status,200);
 let r=await save(f,a,[plain('b',{is_bonus:true,due_date:'today',status:'trash'})],{settings:on});
 assert.equal(r.status,403);assert.equal(r.body.code,'STATUS_LOCKED');assert.deepEqual(r.body.rejected.map(x=>x.id),['b']);
 r=await save(f,a,[plain('b',{is_bonus:true,due_date:'today'})],{settings:{}});
 assert.equal(r.status,403);assert.match(r.body.error,/Count bonus tasks/);
 assert.equal((await save(f,a,[plain('b',{is_bonus:true,due_date:'today',status:'completed'})],{settings:on})).status,200);
 assert.equal((await save(f,a,[plain('b',{is_bonus:true,due_date:'today',status:'completed'})],{settings:{}})).status,200,'today is finished');
});
test('Phase 6.1.1: with Count bonus tasks off, bonus work and Dynamic Bonus umbrellas never lock the phone',async()=>{
 const f=fixture(),a=await create(f);
 const tasks=[plain('day',{due_date:'today',strict_prerequisites:true,dynamic_bonus:true}),plain('u1',{parent_id:'day',status:'completed'}),plain('u2',{parent_id:'day',is_bonus:true})];
 assert.equal((await save(f,a,tasks)).status,200);
 assert.equal((await f.call('/status',a.token)).body.device_locked,false);
 assert.equal((await save(f,a,tasks,{settings:{status_bonus_count:true}})).status,200);
 assert.equal((await f.call('/status',a.token)).body.device_locked,true);
});
test('Phase 6.1.1: turning required work due today into bonus work is refused while today is unfinished',async()=>{
 const f=fixture(),a=await create(f);
 assert.equal((await save(f,a,[plain('r',{due_date:'today'}),plain('x',{due_date:'today'})])).status,200);
 const r=await save(f,a,[plain('r',{due_date:'today',is_bonus:true}),plain('x',{due_date:'today'})]);
 assert.equal(r.status,403);assert.deepEqual(r.body.rejected.map(x=>x.id),['r']);
 assert.equal((await save(f,a,[plain('r',{due_date:'2099-01-01'}),plain('x',{due_date:'today'})])).status,200,'moving required work is unchanged');
});
test('Phase 6.1.1: Bonus, Dynamic Bonus and AI audit exclude each other; plan units and old combinations are kept',async()=>{
 const f=fixture(),a=await create(f);
 let r=await save(f,a,[task('t',{is_bonus:true})]);assert.equal(r.status,403);assert.equal(r.body.code,'BONUS_RULES');assert.deepEqual(r.body.rejected.map(x=>x.id),['t']);
 r=await save(f,a,[task('t',{dynamic_bonus:true})]);assert.equal(r.status,403);assert.equal(r.body.code,'BONUS_RULES');
 r=await save(f,a,[plain('t',{is_bonus:true,dynamic_bonus:true})]);assert.equal(r.status,403);assert.equal(r.body.code,'BONUS_RULES');
 assert.notEqual((await save(f,a,[task('t',{is_bonus:true,study_plan_id:'plan_x'})])).body.code,'BONUS_RULES','plan units are exempt (study-plan grants decide)');
});
test('Phase 6.1.1: Dynamic Bonus cannot be switched on under a shield without bypass; switching it off is free',async()=>{
 const f=fixture(),a=await create(f);
 const tree=extra=>[plain('s',{strict_prerequisites:true}),plain('c',{parent_id:'s',...extra})];
 assert.equal((await save(f,a,tree())).status,200);
 let r=await save(f,a,tree({dynamic_bonus:true}));assert.equal(r.status,403);assert.equal(r.body.code,'SHIELD_REQUIRED');
 const g=fixture(),b=await create(g);
 assert.equal((await save(g,b,tree({dynamic_bonus:true}))).status,200,'set at creation');
 assert.equal((await save(g,b,tree())).status,200,'turning it off');
});
test('Phase 6.1.1: an undated AI-locked task can be assigned to today only; dated ones cannot lose their date',async()=>{
 const f=fixture(),a=await create(f);
 assert.equal((await save(f,a,[task('t',{due_date:''})])).status,200);
 assert.equal((await f.call('/status',a.token)).body.device_locked,false,'undated: no lock');
 let r=await save(f,a,[task('t',{due_date:'2099-01-01'})]);assert.equal(r.status,403,'another date needs bypass');
 r=await save(f,a,[task('t',{due_date:'today'})]);assert.equal(r.status,200,'Assign to today');
 assert.equal((await f.call('/status',a.token)).body.device_locked,true);
 r=await save(f,a,[task('t',{due_date:''})]);assert.equal(r.status,403,'removing the date needs bypass');
});
test('Phase 6.1.1: older clients must refresh before syncing recurring templates that use Dynamic Bonus',async()=>{
 const f=fixture(),a=await create(f),tasks=[plain('t')],state={series:[],history:[]};
 globalThis.TaskitatorRecurrence.start(tasks,state,'t',{kind:'daily',start:globalThis.TaskitatorRecurrence.today(Date.now(),0)},'series_template_db');
 state.series[0].nodes[0].task.dynamic_bonus=true;
 assert.equal((await save(f,a,tasks,{recurrence_state:state,dynamic_bonus_schema:1})).status,200);
 assert.equal((await save(f,a,tasks,{recurrence_state:state})).status,428);
 assert.equal((await save(f,a,tasks,{recurrence_state:state,dynamic_bonus_schema:1})).status,200);
});
test('Phase 7.0: a completion synced through the Worker earns points once, and /points reads the ledger', async () => {
    const f = fixture(), a = await create(f);
    const base = { username: a.user, settings: { streak_free_days: [] }, recurrence_schema: 1 }; // no free days: the test must not depend on today's weekday
    const t = { id: 'pt1', title: 'Points', status: 'active', priority_id: 'prio_high' };
    let r = await f.call('/sync/push', a.token, 'POST', { ...base, tasks: [t], base_version: 0, mutation_id: 'mutation-pts-1' });
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.points.total, 0);
    const doneTask = { ...t, status: 'completed', completed_at: new Date().toISOString() };
    r = await f.call('/sync/push', a.token, 'POST', { ...base, tasks: [doneTask], base_version: 1, mutation_id: 'mutation-pts-2' });
    assert.equal(r.status, 200); assert.equal(r.body.points.gained, 5, JSON.stringify(r.body.points)); assert.equal(r.body.points.total, 5); assert.equal(r.body.points.today.done, true);
    r = await f.call('/sync/push', a.token, 'POST', { ...base, tasks: [t], base_version: 2, mutation_id: 'mutation-pts-3' });
    r = await f.call('/sync/push', a.token, 'POST', { ...base, tasks: [{ ...doneTask, completed_at: new Date().toISOString() }], base_version: 3, mutation_id: 'mutation-pts-4' });
    assert.equal(r.body.points.gained, 0, 'reopen + complete earns nothing');
    // A restore that wipes the tasks keeps the points
    r = await f.call('/sync/push', a.token, 'POST', { ...base, tasks: [], base_version: 4, mutation_id: 'mutation-pts-5' });
    const got = await f.call('/points', a.token);
    assert.equal(got.status, 200); assert.equal(got.body.points.total, 5); assert.equal(got.body.points.rank.name, 'Seedling');
});
test('Phase 7.1: friends by exact username, silent block and decline, points visible, cheers once a day', async () => {
    const f = fixture(), a = await create(f, 'user_A'), b = await create(f, 'user_B'), c = await create(f, 'user_C');
    const name = async (uid, n) => { await f.storage.put('pro:username:map:' + n, { accountId: uid, username: n }); await f.storage.put('pro:user:username:' + uid, { username: n, normalizedUsername: n }); };
    await name('user_A', 'alice'); await name('user_B', 'bob'); await name('user_C', 'cara');
    const post = (t, p, body) => f.call('/friends/' + p, t.token, 'POST', body);
    const get = t => f.call('/friends', t.token);
    assert.equal((await post(a, 'request', { username: 'nobody_here' })).status, 404);
    assert.equal((await post(a, 'request', { username: 'Bob' })).body.status, 'pending', 'case-insensitive exact match');
    assert.equal((await get(b)).body.incoming[0].username, 'alice');
    assert.equal((await get(a)).body.outgoing[0].username, 'bob');
    assert.equal((await post(b, 'respond', { id: 'user_A', accept: true })).body.status, 'friends');
    // Points show up for friends
    await f.call('/sync/push', b.token, 'POST', { username: b.user, settings: { streak_free_days: [] }, recurrence_schema: 1, tasks: [{ id: 'bt', title: 'x', status: 'active', priority_id: 'prio_high' }], base_version: 0, mutation_id: 'mutation-fr-1' });
    await f.call('/sync/push', b.token, 'POST', { username: b.user, settings: { streak_free_days: [] }, recurrence_schema: 1, tasks: [{ id: 'bt', title: 'x', status: 'completed', completed_at: new Date().toISOString(), priority_id: 'prio_high' }], base_version: 1, mutation_id: 'mutation-fr-2' });
    let ov = (await get(a)).body;
    assert.equal(ov.friends.length, 1); assert.equal(ov.friends[0].username, 'bob'); assert.equal(ov.friends[0].total, 5); assert.equal(ov.friends[0].done_today, true);
    assert.equal(JSON.stringify(ov).includes('"title"'), false, 'no task data');
    // Cheer once a day
    assert.equal((await post(a, 'cheer', { id: 'user_B' })).status, 200);
    assert.equal((await post(a, 'cheer', { id: 'user_B' })).status, 429);
    assert.equal((await get(b)).body.cheers[0].username, 'alice');
    // Block: friendship ends; a request from the blocked person looks sent but never arrives
    await post(b, 'block', { id: 'user_A' });
    assert.equal((await get(a)).body.friends.length, 0);
    assert.equal((await post(a, 'request', { username: 'bob' })).body.status, 'pending');
    assert.equal((await get(a)).body.outgoing.length, 1);
    assert.equal((await get(b)).body.incoming.length, 0, 'nothing reaches the blocker');
    assert.equal((await post(b, 'request', { username: 'alice' })).status, 409, 'unblock first');
    // Decline is silent; withdraw removes both sides
    await post(c, 'request', { username: 'alice' });
    await post(a, 'respond', { id: 'user_C', accept: false });
    assert.equal((await get(c)).body.outgoing.length, 1, 'sender still sees pending');
    assert.equal((await get(a)).body.incoming.length, 0);
    await post(c, 'withdraw', { id: 'user_A' });
    assert.equal((await get(c)).body.outgoing.length, 0);
    // Privacy "nobody": request is dropped silently
    await post(c, 'privacy', { privacy: 'nobody' });
    assert.equal((await post(a, 'request', { username: 'cara' })).body.status, 'pending');
    assert.equal((await get(c)).body.incoming.length, 0);
    // A user without a username can't send requests
    const d = await create(f, 'user_D');
    assert.equal((await post(d, 'request', { username: 'alice' })).status, 403);
});
test('Phase 7.2: make today required once; anything finished before never counts', async () => {
    const f = fixture(), a = await create(f);
    const wd = new Date(Date.now() + 3 * 3600000).getUTCDay(); // today's Riyadh weekday (day starts at 00:00)
    const base = { username: a.user, settings: { streak_free_days: [wd] }, recurrence_schema: 1 };
    const t1 = { id: 'rq1', title: 'Before', status: 'active', priority_id: 'prio_high' }, t2 = { id: 'rq2', title: 'After', status: 'active', priority_id: 'prio_high' };
    let r = await f.call('/sync/push', a.token, 'POST', { ...base, tasks: [t1, t2], base_version: 0, mutation_id: 'mutation-req-1' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const d1 = { ...t1, status: 'completed', completed_at: new Date().toISOString() };
    r = await f.call('/sync/push', a.token, 'POST', { ...base, tasks: [d1, t2], base_version: 1, mutation_id: 'mutation-req-2' });
    assert.equal(r.body.points.gained, 0); assert.equal(r.body.points.today.free, true); assert.equal(r.body.points.today.can_require, true);
    r = await f.call('/points/require', a.token, 'POST', {});
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.excluded, 1);
    assert.equal(r.body.points.today.required, true); assert.equal(r.body.points.today.free, false); assert.equal(r.body.points.today.can_require, false); assert.equal(r.body.points.today.count, 0);
    assert.equal((await f.call('/points/require', a.token, 'POST', {})).status, 409, 'once per free day');
    const later = new Date(Date.now() + 1000).toISOString();
    r = await f.call('/sync/push', a.token, 'POST', { ...base, tasks: [{ ...t1 }, t2], base_version: 2, mutation_id: 'mutation-req-3' });
    r = await f.call('/sync/push', a.token, 'POST', { ...base, tasks: [{ ...d1, completed_at: later }, { ...t2, status: 'completed', completed_at: later }], base_version: 3, mutation_id: 'mutation-req-4' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.points.gained, 5, 'only the task finished after the press earns'); assert.equal(r.body.points.today.count, 1); assert.equal(r.body.points.today.done, true);
});

// ---- Phase 7.3: ChatGPT (OpenAI Responses API, gpt-6-luna) as a third personal-key provider ----
test('Phase 7.3: ChatGPT keeps its own encrypted key, checks it with zero generation and Bearer auth',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);
    await saveKey(f,a);await saveKey(f,a,'sk-proj-openai-secret-123456','openai');
    const state=(await f.call('/ai/keys?provider=openai',a.token)).body;
    assert.equal(state.provider,'openai');assert.deepEqual(state.models,['gpt-6-luna']);
    assert.equal(state.providers.gemini.saved,true);assert.equal(state.providers.openai.saved,true);assert.equal(state.providers.claude.saved,false);
    assert.equal(JSON.stringify([...f.storage.map]).includes('sk-proj-openai-secret'),false);
    assert.equal((await f.call('/ai/provider',a.token,'POST',{provider:'openai'})).body.selected_provider,'openai');
    const before=f.providerCalls.length,test=await f.call('/ai/keys/test',a.token,'POST',{provider:'openai'});
    assert.equal(test.status,200);assert.equal(test.body.generated_tokens,0);
    const call=f.providerCalls[before];
    assert.equal(call.url,'https://api.openai.com/v1/models/gpt-6-luna');assert.equal(call.options.body,undefined);assert.equal(call.options.headers.Authorization,'Bearer sk-proj-openai-secret-123456');
    const remove=await keyProof(f,a,'api-key-delete',null,'openai');
    assert.equal((await f.call('/ai/keys',a.token,'DELETE',{...remove,provider:'claude'})).status,403,'proof is bound to the provider');
});
test('Phase 7.3: ChatGPT chat uses the Responses API, store:false, no reasoning, only gpt-6-luna, no fallback',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a);await saveKey(f,a,'sk-proj-chat-1234','openai');
    await f.call('/ai/provider',a.token,'POST',{provider:'openai'});
    const payload={systemInstruction:{parts:[{text:'You are Ari.'}]},contents:[{role:'user',parts:[{text:'Hello'}]}],generationConfig:{temperature:0.2,maxOutputTokens:800}};
    const request={provider:'openai',model:'gpt-6-luna',payload};
    const result=await f.call('/ai/generate',a.token,'POST',request);
    assert.equal(result.status,200,JSON.stringify(result.body));assert.equal(result.body.candidates[0].content.parts[0].text,'Hello from ChatGPT');
    const call=f.providerCalls.at(-1),body=JSON.parse(call.options.body);
    assert.equal(call.url,'https://api.openai.com/v1/responses');assert.equal(call.options.headers.Authorization,'Bearer sk-proj-chat-1234');
    assert.equal(body.model,'gpt-6-luna');assert.equal(body.store,false);assert.deepEqual(body.reasoning,{effort:'none'});assert.equal(body.instructions,'You are Ari.');
    assert.equal(body.temperature,undefined);assert.deepEqual(body.input[0],{role:'user',content:[{type:'input_text',text:'Hello'}]});
    assert.equal((await f.call('/ai/generate',a.token,'POST',{...request,model:'gpt-6-sol'})).status,400);
    assert.equal((await f.call('/ai/generate',a.token,'POST',{model:'gemini-3.5-flash-lite',payload})).status,409);
    f.setProviderStatus(429);assert.equal((await f.call('/ai/generate',a.token,'POST',request)).status,429);
});
test('Phase 7.3: ChatGPT tool turns map to function_call / function_call_output and back',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a,'sk-proj-tools-1234','openai');await f.call('/ai/provider',a.token,'POST',{provider:'openai'});
    const tools=[{functionDeclarations:[{name:'get_tasks',description:'List tasks',parameters:{type:'OBJECT',properties:{scope:{type:'STRING'}}}}]}];
    const payload={tools,contents:[{role:'user',parts:[{text:'What is due?'}]},{role:'model',parts:[{text:'Checking.'},{functionCall:{id:'call_1',name:'get_tasks',args:{scope:'today'}}}]},
        {role:'user',parts:[{functionResponse:{id:'call_1',name:'get_tasks',response:{tasks:[]}}}]}],generationConfig:{maxOutputTokens:500}};
    f.setOpenAIResponse({model:'gpt-6-luna',status:'completed',output:[{type:'function_call',call_id:'call_2',name:'get_tasks',arguments:'{"scope":"all"}'}],usage:{input_tokens:30,output_tokens:9}});
    const result=await f.call('/ai/generate',a.token,'POST',{provider:'openai',model:'gpt-6-luna',payload});
    assert.equal(result.status,200,JSON.stringify(result.body));
    assert.deepEqual(result.body.candidates[0].content.parts[0].functionCall,{id:'call_2',name:'get_tasks',args:{scope:'all'}});
    const body=JSON.parse(f.providerCalls.at(-1).options.body);
    assert.deepEqual(body.input.map(i=>i.type||i.role),['user','assistant','function_call','function_call_output']);
    assert.equal(body.input[2].call_id,'call_1');assert.equal(body.input[2].arguments,'{"scope":"today"}');assert.equal(body.input[3].output,'{"tasks":[]}');
    assert.equal(body.tools[0].type,'function');assert.equal(body.tools[0].parameters.type,'object');assert.equal(body.tools[0].parameters.properties.scope.type,'string');
    assert.equal(body.parallel_tool_calls,false);
    f.setOpenAIResponse({status:'completed',output:[{type:'function_call',call_id:'call_3',name:'get_tasks',arguments:'not json'}]});
    assert.equal((await f.call('/ai/generate',a.token,'POST',{provider:'openai',model:'gpt-6-luna',payload})).status,502);
});
test('Phase 7.3: ChatGPT proof review sends images/PDF, uses strict schemas and low effort; bad, refused or cut-off answers never approve',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a,'sk-proj-audit-1234','openai');await f.call('/ai/provider',a.token,'POST',{provider:'openai'});
    const payload={taskitatorFormat:'proof',contents:[{parts:[{text:'Review evidence'},{inline_data:{mime_type:'image/png',data:'aGVsbG8='}},{inline_data:{mime_type:'application/pdf',data:'cGRm'}}]}],generationConfig:{responseMimeType:'application/json'}};
    const request={provider:'openai',model:'gpt-6-luna',payload};
    const answer=text=>({status:'completed',output:[{type:'reasoning',summary:[]},{type:'message',role:'assistant',content:[{type:'output_text',text}]}],usage:{input_tokens:20,output_tokens:10}});
    f.setOpenAIResponse(answer('{"verdict":"approved","confidence":0.9,"critique":"Evidence matches"}'));
    assert.equal((await f.call('/ai/generate',a.token,'POST',request)).status,200);
    const body=JSON.parse(f.providerCalls.at(-1).options.body),parts=body.input[0].content;
    assert.equal(parts[1].type,'input_image');assert.equal(parts[1].image_url,'data:image/png;base64,aGVsbG8=');
    assert.equal(parts[2].type,'input_file');assert.equal(parts[2].file_data,'data:application/pdf;base64,cGRm');
    assert.equal(body.text.format.type,'json_schema');assert.equal(body.text.format.strict,true);assert.equal(body.text.format.schema.additionalProperties,false);
    assert.deepEqual(body.reasoning,{effort:'low'});
    for(const raw of [null,{verdict:'approved'},{verdict:'approved',confidence:2,critique:'bad'}]){
        f.setOpenAIResponse(answer(JSON.stringify(raw)));assert.equal((await f.call('/ai/generate',a.token,'POST',request)).status,502);
    }
    f.setOpenAIResponse({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'refusal',refusal:'no'}]}]});
    assert.equal((await f.call('/ai/generate',a.token,'POST',request)).status,422);
    f.setOpenAIResponse({status:'incomplete',incomplete_details:{reason:'max_output_tokens'},output:[]});
    assert.equal((await f.call('/ai/generate',a.token,'POST',request)).status,502);
    const heic={...payload,contents:[{parts:[{text:'x'},{inline_data:{mime_type:'image/heic',data:'aGVsbG8='}}]}]};
    assert.equal((await f.call('/ai/generate',a.token,'POST',{...request,payload:heic})).status,415);
});
test('Phase 7.3: ChatGPT batch proof wraps the array schema in {results} and unwraps the answer',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a,'sk-proj-batch-1234','openai');await f.call('/ai/provider',a.token,'POST',{provider:'openai'});
    const payload={taskitatorFormat:'batch-proof',contents:[{parts:[{text:'Review'}]}],generationConfig:{responseMimeType:'application/json'}};
    const rows=[{task_id:'t1',status:'eligible',verdict:'approved',reason:'ok'}];
    f.setOpenAIResponse({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify({results:rows})}]}],usage:{input_tokens:5,output_tokens:5}});
    const result=await f.call('/ai/generate',a.token,'POST',{provider:'openai',model:'gpt-6-luna',payload});
    assert.equal(result.status,200,JSON.stringify(result.body));
    assert.deepEqual(JSON.parse(result.body.candidates[0].content.parts[0].text),rows);
    const schema=JSON.parse(f.providerCalls.at(-1).options.body).text.format.schema;
    assert.equal(schema.type,'object');assert.equal(schema.properties.results.type,'array');assert.deepEqual(schema.required,['results']);
});
test('Phase 7.3: Free ChatGPT use is counted before sending and priced at GPT-6 Luna rates; a missing count endpoint falls back to an upper estimate',async()=>{
    const f=fixture(),a=await create(f);enableVault(f);await saveKey(f,a,'sk-proj-free-1234','openai');await f.call('/ai/provider',a.token,'POST',{provider:'openai'});
    const request={provider:'openai',model:'gpt-6-luna',payload:{contents:[{role:'user',parts:[{text:'Hi'}]}],generationConfig:{maxOutputTokens:400}}};
    const before=f.countCalls.length;
    assert.equal((await f.call('/ai/generate',a.token,'POST',request)).status,200);
    const count=f.countCalls[before];
    assert.equal(count.url,'https://api.openai.com/v1/responses/input_tokens');
    const sent=JSON.parse(count.options.body);assert.equal(sent.max_output_tokens,undefined);assert.equal(sent.store,undefined);assert.equal(sent.model,'gpt-6-luna');
    f.setCountStatus(404);
    assert.equal((await f.call('/ai/generate',a.token,'POST',request)).status,200,'404 count → estimate, request still runs');
    f.setCountStatus(500);
    assert.equal((await f.call('/ai/generate',a.token,'POST',request)).status,503,'other count failures stop uncharged');
});
