// Synthetic fixtures and mocked SDK/database only. No .env or external network requests.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
function loader(mocks={}) {
 const cache={};return function load(file){file=path.resolve(file);if(cache[file])return cache[file].exports;const mod={exports:{}};cache[file]=mod;
 const source=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true,resolveJsonModule:true}}).outputText;
 new Function('require','module','exports',source)(name=>{
 if(name==='server-only')return{};if(Object.hasOwn(mocks,name))return mocks[name];
 if(name.startsWith('@/')||name.startsWith('.')) {let target=name.startsWith('@/')?path.resolve('src',name.slice(2)):path.resolve(path.dirname(file),name);if(target.endsWith('.json'))return require(target);return load(target+'.ts');}
 return require(name);},mod,mod.exports);return mod.exports;};
}
const id='11111111-1111-4111-8111-111111111111',session='33333333-3333-4333-8333-333333333333';
const origin='https://1200hairstudio.ch',pathRoot='/api/admin/integrations/google-calendar';
let user={id},role='admin',cookie='',stored=null,integration=null,tokenResult={},verifiedSub='google-sub',verifiedNonce='',saved=0,created=0,claimed=false,consumed=false,args=null,prior=null,denyClaim=false,problems=[];
const config={clientId:'calendar-client',clientSecret:'synthetic',origin,redirect:origin+pathRoot+'/callback',environment:'production',keyVersion:'v1',testIds:[]};
process.env.GOOGLE_CALENDAR_TOKEN_ENCRYPTION_KEY=Buffer.alloc(32,7).toString('base64');
const base=loader(),crypto=base('src/lib/google-calendar/crypto.ts'),{digest,CALENDAR_SCOPE}=base('src/lib/google-calendar/config.ts');
const rpc=async(db,name,a)=>{
 if(name==='gc_begin_oauth'){stored={integration_id:id,epoch:2,return_path:a.p_return,encrypted_verifier:a.p_verifier,stateHash:a.p_hash,session:a.p_session};integration={id,environment:'production',epoch:2,status:'connecting',google_account_identifier:null,oauth_client_hash:null,google_calendar_id:null};consumed=false;return integration;}
 if(name==='gc_consume_oauth'){if(consumed||a.p_hash!==stored?.stateHash||a.p_session!==stored?.session)return null;consumed=true;return stored;}
 if(name==='gc_save_credentials'){saved++;assert.equal(crypto.decrypt(a.p_token,`token:production:${id}`),'synthetic-refresh');assert.equal(a.p_sub,verifiedSub);return;}
 if(name==='gc_provision_claim'){if(claimed||denyClaim)return false;claimed=true;return true;}
 if(name==='gc_set_calendar')return true;
 if(name==='gc_problem'){problems.push(a);return;}
 throw new Error('unexpected RPC '+name);
};
const client={generateCodeVerifierAsync:async()=>({codeVerifier:'synthetic-verifier',codeChallenge:'synthetic-challenge'}),generateAuthUrl:a=>{args=a;return'https://accounts.google.com/o/oauth2/v2/auth?state='+a.state;},getToken:async a=>{assert.equal(a.codeVerifier,'synthetic-verifier');return{tokens:tokenResult};},verifyIdToken:async a=>{assert.equal(a.audience,config.clientId);return{getPayload:()=>({sub:verifiedSub,nonce:verifiedNonce})};}};
class Provider {async createCalendar(){created++;return'synthetic@group.calendar.google.com';}async validateCalendar(){return;}}
const auth=loader({'@/lib/auth/customer':{getCurrentUserRole:async()=>({user,role})},'@/lib/supabase/admin':{createAdminClient:()=>({})},'@/lib/supabase/server':{createClient:async()=>({auth:{getSession:async()=>({data:{session:{user:{id},access_token:'header.'+Buffer.from(JSON.stringify({sub:id,session_id:session})).toString('base64url')+'.signature'}},error:null})}})},'next/headers':{cookies:async()=>({get:()=>({value:cookie})})},'./config':{configuration:()=>config,CALENDAR_SCOPE,digest},'./store':{rpc,integrationFor:async()=>integration,credentialFor:async()=>prior},'./provider':{...base('src/lib/google-calendar/provider.ts'),oauthClient:()=>client,CalendarProvider:Provider}})('src/lib/google-calendar/oauth.ts');
const connect=()=>auth.calendarConnect(new Request(origin+pathRoot+'/connect?locale=en',{headers:{referer:origin+'/en/admin/settings/integrations'}}));
const callback=()=>auth.calendarCallback(new Request(origin+pathRoot+'/callback?state='+encodeURIComponent(cookie)+'&code=synthetic-code'));
const reset=async()=>{claimed=false;denyClaim=false;prior=null;verifiedSub='google-sub';const response=await connect();assert.equal(response.status,307);cookie=args.state;verifiedNonce=digest(cookie);tokenResult={refresh_token:'synthetic-refresh',id_token:'synthetic-id-token',scope:CALENDAR_SCOPE+' openid'};return response;};
(async()=>{
 user=null;assert.equal((await connect()).status,401);user={id};role='customer';assert.equal((await connect()).status,403);assert.equal((await callback()).status,403);role='admin';
 assert.equal((await auth.calendarConnect(new Request(origin+pathRoot+'/connect?locale=en',{headers:{referer:'https://evil.invalid'}}))).status,409);
 let response=await reset();const c=response.headers.get('set-cookie');for(const part of ['HttpOnly','Secure','SameSite=lax','Max-Age=600','Path='+pathRoot+'/callback'])assert.ok(c.toLowerCase().includes(part.toLowerCase()));
 assert.equal(args.access_type,'offline');assert.equal(args.prompt,'consent select_account');assert.deepEqual(args.scope,[CALENDAR_SCOPE,'openid']);assert.equal(args.code_challenge_method,'S256');assert.equal(args.include_granted_scopes,false);assert.notEqual(stored.encrypted_verifier,'synthetic-verifier');
 response=await callback();assert.ok(response.headers.get('location').endsWith('/en/admin/settings/integrations?calendar=connected'));assert.equal(saved,1);assert.equal(created,1);assert.ok(response.headers.get('set-cookie').includes('Max-Age=0'));
 response=await callback();assert.ok(response.headers.get('location').includes('calendar=invalid_state'));assert.equal(saved,1);
 await reset();cookie='invalid';response=await callback();assert.ok(response.headers.get('location').includes('calendar=invalid_state'));
 await reset();verifiedNonce='wrong';response=await callback();assert.ok(response.headers.get('location').includes('calendar=authorization'));
 await reset();delete tokenResult.refresh_token;response=await callback();assert.ok(response.headers.get('location').includes('calendar=missing_refresh_token'));assert.equal(saved,1);
 await reset();delete tokenResult.refresh_token;integration.google_account_identifier=verifiedSub;integration.oauth_client_hash=digest(config.clientId);prior=crypto.encrypt('synthetic-refresh',`token:production:${id}`);response=await callback();assert.ok(response.headers.get('location').includes('calendar=connected'));assert.equal(saved,2);
 await reset();integration.google_account_identifier='different-google-sub';integration.oauth_client_hash=digest(config.clientId);response=await callback();assert.ok(response.headers.get('location').includes('calendar=wrong_account'));assert.equal(saved,2);assert.equal(problems.at(-1).p_epoch,2);assert.equal(problems.at(-1).p_pause,true);
 await reset();response=await auth.calendarCallback(new Request(origin+pathRoot+'/callback?state='+cookie+'&error=access_denied'));assert.ok(response.headers.get('location').includes('calendar=authorization'));assert.equal(problems.at(-1).p_code,'authorization');assert.equal(problems.at(-1).p_epoch,2);assert.equal(saved,2);
 await reset();denyClaim=true;const count=created;response=await callback();assert.ok(response.headers.get('location').includes('calendar=provisioning_unknown'));assert.equal(created,count);
 // A pre-deployment OAuth state returning to the legacy page normalizes to the new localized page.
 await reset();stored.return_path='/de/admin/site-settings/integrations';integration.google_calendar_id='synthetic@group.calendar.google.com';response=await callback();assert.ok(response.headers.get('location').endsWith('/de/admin/settings/integrations?calendar=connected'));
 await reset();stored.return_path='https://evil.invalid';response=await callback();assert.ok(response.headers.get('location').includes('calendar=invalid_state'));
 denyClaim=true;
 // Interrupted provisioning cannot make another calendar. Recovery validates the known ID and marker through provider.
 await assert.rejects(auth.setupCalendar({},config,integration,new Provider()),e=>e.code==='provisioning_unknown');assert.equal(created,count);
 await auth.setupCalendar({},config,integration,new Provider(),'synthetic@group.calendar.google.com');assert.equal(created,count);
 console.log('PASS mocked OAuth authorization, admin/session binding, PKCE, secure state cookie, nonce verification, locale return, callback replay/invalid state, missing refresh token, verified same-account reuse, wrong-account rejection, interrupted calendar provisioning and manual recovery.');
})().catch(e=>{console.error(e);process.exitCode=1;});
