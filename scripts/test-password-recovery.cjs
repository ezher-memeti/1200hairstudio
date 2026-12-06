// Synthetic auth only: never calls Supabase or changes an account.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
function load(file, mocks={}) {
  const module = {exports:{}};
  const code = ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  new Function('require','module','exports',code)(name=>Object.hasOwn(mocks,name)?mocks[name]:name.startsWith('@/')?load('src/'+name.slice(2)+'.ts',mocks):require(name),module,module.exports);
  return module.exports;
}
const {observePasswordRecovery,cleanRecoveryUrl,monitorPasswordRecovery,recoveryFailureReason}=load('src/lib/auth/recovery.ts');
const session={access_token:'synthetic-session',user:{id:'synthetic-user'}};
function fixture(suffix='?code=synthetic') {
  let listener, resolve, reject, unsubscribed=false, cleared=0;
  const listeners=new Set();
  const pending=new Promise((a,b)=>{resolve=a;reject=b});
  const states=[];
  const auth={onAuthStateChange(callback){listeners.add(callback);listener=(...args)=>listeners.forEach(fn=>fn(...args));return {data:{subscription:{unsubscribe(){unsubscribed=true;listeners.delete(callback)}}}}},initialize(){return Promise.resolve({error:null})},getSession(){assert(listener,'subscribe before session lookup');return pending}};
  const cleanup=observePasswordRecovery(auth,new URL('https://1200hairstudio.ch/en/reset-password'+suffix),state=>states.push(state),()=>cleared++);
  return {states,cleanup,emit:(event,s=session)=>listener(event,s),resolve:(s=session,error=null)=>resolve({data:{session:s},error}),reject:()=>reject(Error('synthetic')),unsubscribed:()=>unsubscribed,cleared:()=>cleared};
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));
(async()=>{
  for(const fail of [false,true]) {
    const f=fixture();f.emit('PASSWORD_RECOVERY');if(fail)f.reject();else f.resolve();await flush();
    assert.deepEqual(f.states,['ready'],'session completion cannot overwrite verified recovery');f.cleanup();
  }
  for(const suffix of ['', '?type=recovery', '?code=synthetic-invalid', '#error=access_denied&error_code=otp_expired', '?error_code=otp_expired']) {
    const f=fixture(suffix);f.emit('SIGNED_IN');f.resolve();await flush();assert.deepEqual(f.states,['invalid']);f.cleanup();
  }
  for(const suffix of ['?error=access_denied','#error_code=otp_expired']) {
    const f=fixture(suffix);f.emit('PASSWORD_RECOVERY');f.resolve();await flush();assert.deepEqual(f.states,['invalid']);f.cleanup();
  }
  const replaced=fixture();replaced.emit('PASSWORD_RECOVERY');replaced.resolve();await flush();replaced.emit('SIGNED_IN');assert.equal(replaced.states.at(-1),'ready','same-session SIGNED_IN after URL cleanup retains recovery');replaced.emit('SIGNED_IN',{...session,access_token:'different-session'});assert.equal(replaced.states.at(-1),'invalid','a different sign-in invalidates reset authorization');replaced.cleanup();
  const implicit=fixture('#type=recovery&access_token=synthetic');implicit.resolve();await flush();assert.deepEqual(implicit.states,['ready']);implicit.cleanup();
  const missing=fixture();missing.resolve(null);await flush();assert.deepEqual(missing.states,['invalid']);missing.cleanup();
  const unmounted=fixture();unmounted.cleanup();unmounted.emit('PASSWORD_RECOVERY');unmounted.resolve();await flush();assert.deepEqual(unmounted.states,[]);assert(unmounted.unsubscribed());
  const late=fixture();late.resolve(null);await flush();late.emit('PASSWORD_RECOVERY');assert.deepEqual(late.states,['invalid','ready']);late.emit('SIGNED_OUT',null);assert.equal(late.states.at(-1),'invalid');late.cleanup();
  assert.equal(cleanRecoveryUrl(new URL('https://1200hairstudio.ch/de/reset-password?code=synthetic&type=recovery&error_description=private&flow_id=synthetic#access_token=synthetic')),'/de/reset-password');
  // No next/redirect parameter is ever used as a navigation target.
  assert.equal(new URL('https://1200hairstudio.ch'+cleanRecoveryUrl(new URL('https://1200hairstudio.ch/en/reset-password?next=https://evil.invalid'))).origin,'https://1200hairstudio.ch');
  // The browser singleton can initialize before the reset component subscribes.
  // A stored ordinary session must never be mistaken for this proof.
  for(const event of ['PASSWORD_RECOVERY','SIGNED_IN']) {
    const listeners=new Set();
    const auth={onAuthStateChange(fn){listeners.add(fn);return {data:{subscription:{unsubscribe(){listeners.delete(fn)}}}}},initialize:async()=>({error:null}),getSession:async()=>({data:{session},error:null})};
    monitorPasswordRecovery(auth);
    listeners.forEach(fn=>fn(event,session));
    const states=[];const cleanup=observePasswordRecovery(auth,new URL('https://1200hairstudio.ch/en/reset-password?code=synthetic'),s=>states.push(s),()=>{});
    await flush();assert.deepEqual(states,[event==='PASSWORD_RECOVERY'?'ready':'invalid']);cleanup();
  }
  for(const [code,expected] of [['otp_expired','expired_or_consumed'],['flow_state_not_found','expired_or_consumed'],['pkce_code_verifier_not_found','missing_pkce_verifier'],['bad_code_verifier','code_exchange_failed']]) assert.equal(recoveryFailureReason({code,message:'private'}),expected);
  // Reproduce stale-session cleanup with session + fixed, chunked and per-flow
  // verifier cookies. Only the expired session may be removed.
  {
    const {NextRequest}=require('next/server');
    const {updateSession}=load('src/lib/supabase/middleware.ts',{'@supabase/ssr':{createServerClient:(_url,_key,options)=>({auth:{getUser:async()=>{options.cookies.setAll([{name:'sb-project-auth-token-code-verifier',value:'',options:{maxAge:0,path:'/'}}]);return {data:{user:null},error:{code:'refresh_token_not_found'}}}}})}});
    const request=new NextRequest('https://1200hairstudio.ch/en/reset-password?code=synthetic',{headers:{cookie:'sb-project-auth-token=stale; sb-project-auth-token-code-verifier=synthetic; sb-project-auth-token-code-verifier.0=synthetic; sb-project-auth-token-code-verifier-flow-slot=synthetic'}});
    const response=await updateSession(request);
    assert.equal(response.cookies.get('sb-project-auth-token').maxAge,0);
    for(const name of ['sb-project-auth-token-code-verifier','sb-project-auth-token-code-verifier.0','sb-project-auth-token-code-verifier-flow-slot']) {assert(request.cookies.has(name));assert(!response.cookies.has(name));}
  }
  // Exact reported lifecycle: code -> successful recovery -> clean URL ->
  // same-session visibility SIGNED_IN -> component remount without a code.
  {
    const callbacks=new Set();let current=session, cleaned=false;
    const auth={onAuthStateChange(fn){callbacks.add(fn);return {data:{subscription:{unsubscribe(){callbacks.delete(fn)}}}}},initialize:async()=>({error:null}),getSession:async()=>({data:{session:current},error:null})};
    const states=[];const first=observePasswordRecovery(auth,new URL('http://localhost:3000/en/reset-password?code=synthetic'),s=>states.push(s),()=>{cleaned=true});
    callbacks.forEach(fn=>fn('PASSWORD_RECOVERY',session));await flush();assert(cleaned);assert.equal(states.at(-1),'ready');
    callbacks.forEach(fn=>fn('SIGNED_IN',session));assert.equal(states.at(-1),'ready');first();
    const remount=[];const second=observePasswordRecovery(auth,new URL('http://localhost:3000/en/reset-password'),s=>remount.push(s),()=>{});await flush();assert.deepEqual(remount,['ready']);
    current={...session,access_token:'another-session'};callbacks.forEach(fn=>fn('SIGNED_IN',current));assert.equal(remount.at(-1),'invalid');second();
  }
  // Actual installed Auth SDK, empty storage and a fetch that cannot contact
  // any network: neither an unauthenticated update nor missing-verifier code
  // may reach the provider.
  {
    let calls=0;
    const client=require('@supabase/supabase-js').createClient('http://127.0.0.1:3099','synthetic-anon',{auth:{flowType:'pkce',persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{fetch:async()=>{calls++;throw Error('Network forbidden')}}});
    const update=await client.auth.updateUser({password:'SyntheticPassword123!'});
    assert(update.error,'unauthorized password update rejected');
    const exchange=await client.auth.exchangeCodeForSession('synthetic');
    assert.equal(recoveryFailureReason(exchange.error),'missing_pkce_verifier');
    assert.equal(calls,0,'neither unauthorized operation may make a provider request');
  }
  const old=process.env.NEXT_PUBLIC_SITE_URL;
  process.env.NEXT_PUBLIC_SITE_URL='https://1200hairstudio.ch/';
  const {getResetPasswordRedirectUrl}=load('src/lib/auth/url.ts');
  for(const locale of ['de','en'])assert.equal(getResetPasswordRedirectUrl(locale),`https://1200hairstudio.ch/${locale}/reset-password`);
  assert.equal(getResetPasswordRedirectUrl('//evil.invalid'),'https://1200hairstudio.ch/de/reset-password');
  if(old===undefined)delete process.env.NEXT_PUBLIC_SITE_URL;else process.env.NEXT_PUBLIC_SITE_URL=old;
  const config=fs.readFileSync(path.join(root,'supabase/config.toml'),'utf8');
  const redirects=JSON.parse(config.match(/^additional_redirect_urls = (.+)$/m)[1]);
  for(const hostname of ['localhost','127.0.0.1'])for(const locale of ['de','en'])assert(redirects.includes(`http://${hostname}:3000/${locale}/reset-password`));
  for(const locale of ['de','en']){
    const messages=require(`../messages/${locale}.json`).ui;
    assert(messages.m7d1e596bfc26);assert(messages.m7e33bf6bb1fb);
  }
  const {NextRequest,NextResponse}=require('next/server');
  const originalMode=process.env.APP_SITE_MODE;
  try {
    const {middleware}=load('src/middleware.ts',{'server-only':{},'@/lib/supabase/middleware':{updateSession:async(_request,response)=>response??NextResponse.next()}});
    for(const mode of ['live','coming_soon','under_construction'])for(const locale of ['de','en']) {
      process.env.APP_SITE_MODE=mode;
      const response=await middleware(new NextRequest(`https://1200hairstudio.ch/${locale}/reset-password?code=synthetic`, {headers:{cookie:`1200_locale=${locale==='en'?'de':'en'}`}}));
      assert.equal(response.status,200);
      assert.equal(response.headers.get('location'),null);
      assert.equal(response.headers.get('x-middleware-request-x-next-intl-locale'),locale,'explicit recovery locale overrides a stale language cookie');
      assert.equal(response.headers.get('x-middleware-rewrite'),'https://1200hairstudio.ch/reset-password?code=synthetic');
    }
  } finally {if(originalMode===undefined)delete process.env.APP_SITE_MODE;else process.env.APP_SITE_MODE=originalMode;}
  const envKeys=['NODE_ENV','VERCEL_ENV','NEXT_PUBLIC_VERCEL_ENV','NEXT_PUBLIC_SITE_URL'];
  const envBefore=Object.fromEntries(envKeys.map(key=>[key,process.env[key]]));
  try {
    process.env.NODE_ENV='production';process.env.VERCEL_ENV='production';delete process.env.NEXT_PUBLIC_VERCEL_ENV;
    process.env.NEXT_PUBLIC_SITE_URL='https://www.1200hairstudio.ch';
    const requested=getResetPasswordRedirectUrl('en');
    const hostedAllowlist=new Set(['https://www.1200hairstudio.ch/de/reset-password','https://www.1200hairstudio.ch/en/reset-password']);
    assert.equal(requested,'https://1200hairstudio.ch/en/reset-password');
    assert(!hostedAllowlist.has(requested),'observed www-only allowlist rejects the actual application destination');
    // Supabase's documented rejected-redirect fallback loses the path before Vercel sees it.
    const fallback=new URL(hostedAllowlist.has(requested)?requested:'https://www.1200hairstudio.ch');
    fallback.searchParams.set('code','synthetic');fallback.hostname='1200hairstudio.ch';
    const {middleware}=load('src/middleware.ts',{'server-only':{},'@/lib/supabase/middleware':{updateSession:async(_r,response)=>response??NextResponse.next()}});
    const landing=await middleware(new NextRequest(fallback,{headers:{cookie:'1200_locale=en'}}));
    const location=new URL(landing.headers.get('location'));
    assert.equal(location.origin,'https://1200hairstudio.ch');assert.equal(location.pathname,'/en');assert(location.searchParams.has('code'));
    for(const locale of ['de','en']){
      const allowed=getResetPasswordRedirectUrl(locale);hostedAllowlist.add(allowed);
      assert(hostedAllowlist.has(allowed));
      const valid=await middleware(new NextRequest(allowed+'?code=synthetic'));
      assert.equal(valid.headers.get('location'),null);assert.equal(new URL(valid.headers.get('x-middleware-rewrite')).pathname,'/reset-password');
    }
  } finally {for(const key of envKeys){if(envBefore[key]===undefined)delete process.env[key];else process.env[key]=envBefore[key];}}
  console.log('PASS observed www-only configuration mismatch and documented provider fallback chain; corrected canonical paths reach the existing reset route. Mocked fallback, no hosted mutation.');
  console.log('PASS recovery event race, invalid/expired/reused and missing-session states, implicit compatibility, unsubscribe, sign-out, URL cleanup and canonical localized destinations. Mocked auth only.');
})().catch(error=>{console.error(error);process.exitCode=1});
