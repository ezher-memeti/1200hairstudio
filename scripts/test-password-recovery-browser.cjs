// Actual Next/SDK against a synthetic local Auth/PostgREST API. No real email or user.
const assert=require('node:assert/strict'),http=require('node:http'),crypto=require('node:crypto'),{spawn}=require('node:child_process');
const engines=require(process.env.PLAYWRIGHT_MODULE_PATH||'playwright');
const origin='http://127.0.0.1:3059',apiOrigin='http://127.0.0.1:3099',buildDir=process.env.RECOVERY_BUILD_DIR;
assert(buildDir,'Set RECOVERY_BUILD_DIR to an isolated synthetic-config build');
const development=process.env.RECOVERY_DEVELOPMENT==='1';
const uid='00000000-0000-4000-8000-000000000001',otherUid='00000000-0000-4000-8000-000000000009';
const email='synthetic@example.invalid',password='NewSyntheticPassword123!';
let users=new Map(),sessions=new Map(),proofs=new Map(),codes=new Map(),cooldowns=new Map(),failures=new Map(),recovers=0,verifications=0,updates=0,logins=0,apiError,providerFail=false,passwordError=null;
function user(id){return{id,aud:'authenticated',role:'authenticated',email:id===uid?email:'other@example.invalid',factors:[],app_metadata:{provider:'email',providers:['email']},user_metadata:{},created_at:new Date().toISOString()};}
function session(id){const sid=crypto.randomUUID(),jwt=[{alg:'HS256',typ:'JWT'},{sub:id,session_id:sid,exp:Math.floor(Date.now()/1000)+3600,iat:Math.floor(Date.now()/1000),role:'authenticated',aud:'authenticated'}].map(v=>Buffer.from(JSON.stringify(v)).toString('base64url')).join('.')+'.c3ludGhldGlj';const value={access_token:jwt,refresh_token:'synthetic-'+sid,expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,token_type:'bearer',user:user(id)};sessions.set(jwt,value);return value;}
const api=http.createServer(async(req,res)=>{try{
 const url=new URL(req.url,apiOrigin);res.setHeader('Content-Type','application/json');res.setHeader('X-Supabase-Api-Version','2024-01-01');res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Access-Control-Allow-Headers',req.headers['access-control-request-headers']||'authorization,apikey,x-client-info,content-type,x-supabase-api-version');res.setHeader('Access-Control-Allow-Methods','GET,POST,PUT,PATCH,OPTIONS');
 if(req.method==='OPTIONS'){res.end('{}');return;}
 const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString()):{};
 const result=(data,status=200)=>{res.statusCode=status;res.end(JSON.stringify(data));};
 const authSession=sessions.get((req.headers.authorization||'').replace(/^Bearer /,''));
 if(url.pathname==='/rest/v1/rpc/consume_auth_form_budget')return result(0);
 if(url.pathname==='/rest/v1/rpc/auth_form_account_exists')return result(body.p_email===email);
 if(url.pathname==='/rest/v1/rpc/recovery_otp_budget'){
  const key=body.p_email_hash;
  if(body.p_action==='send'){
   if((cooldowns.get(key)||0)>Date.now())return result({retryAfterSeconds:60,remainingAttempts:0});
   cooldowns.set(key,Date.now()+60000);return result({retryAfterSeconds:0,remainingAttempts:0});
  }
  const n=failures.get(key)||0;if(n>=5)return result({retryAfterSeconds:900,remainingAttempts:0});failures.set(key,n+1);return result({retryAfterSeconds:0,remainingAttempts:4-n});
 }
 if(url.pathname==='/rest/v1/rpc/store_recovery_authorization'){
  for(const record of proofs.values())if(record.user_id===body.p_user_id){record.consumed_at=new Date().toISOString();record.encrypted_session=null;}
  proofs.set(body.p_hash,{token_hash:body.p_hash,user_id:body.p_user_id,session_id:body.p_session_id,encrypted_session:body.p_encrypted_session,expires_at:new Date(Date.now()+600000).toISOString(),consumed_at:null});failures.delete(body.p_email_hash);return result(null);
 }
 if(url.pathname==='/rest/v1/rpc/claim_recovery_authorization'){
  const record=proofs.get(body.p_hash);if(!record||record.consumed_at||Date.parse(record.expires_at)<=Date.now())return result([]);const copy={...record};record.consumed_at=new Date().toISOString();record.encrypted_session=null;record.update_lease_until=new Date(Date.now()+90000).toISOString();return result([copy]);
 }
 if(url.pathname==='/rest/v1/auth_recovery_authorizations'){
  const hash=url.searchParams.get('token_hash')?.slice(3),record=proofs.get(hash);
  if(req.method==='PATCH'){
   if(body.token_hash){if(!record?.consumed_at||Date.parse(record.expires_at)<=Date.now()||Date.parse(record.update_lease_until)<=Date.now())return result([]);proofs.delete(hash);Object.assign(record,body);proofs.set(body.token_hash,record);return result([record]);}
   if(record)Object.assign(record,body);return result(null);
  }
  return result(record?[record]:[]);
 }
 if(url.pathname==='/auth/v1/recover'){
  assert.equal(body.email,email);assert(!body.code_challenge&&!url.searchParams.has('redirect_to'),'OTP has no PKCE or recovery URL');recovers++;
  if(providerFail)return result({code:'unexpected_failure',msg:'Synthetic email failure'},500);
  codes.set(email,{token:recovers%2?'012345':'001234',used:false,expired:false});return result({});
 }
 if(url.pathname==='/auth/v1/verify'){
  verifications++;assert.equal(body.type,'recovery');const code=codes.get(body.email);
  if(!code||code.used||code.expired||code.token!==body.token)return result({code:'otp_expired',msg:'Synthetic invalid/expired/used OTP'},403);
  code.used=true;return result(session(uid));
 }
 if(url.pathname==='/auth/v1/token'){
  assert.equal(url.searchParams.get('grant_type'),'password','no authorization code exchange is allowed');
  if(body.email!==email||body.password!==users.get(uid))return result({code:'invalid_credentials',msg:'Synthetic invalid credentials'},400);
  logins++;return result(session(uid));
 }
 if(url.pathname==='/auth/v1/user'){
  if(!authSession)return result({code:'session_not_found',msg:'Synthetic missing session'},401);
  if(req.method==='PUT'){if(passwordError){const code=passwordError;passwordError=null;return result({code,msg:'Synthetic password policy rejection'},422);}assert.equal(authSession.user.id,uid,'other logged-in account must not receive update');assert.equal(body.password,password);users.set(uid,body.password);updates++;}
  return result(authSession.user);
 }
 if(url.pathname==='/auth/v1/logout'){
  if(authSession)for(const [key,value] of sessions)if(url.searchParams.get('scope')==='global'?value.user.id===authSession.user.id:key===authSession.access_token)sessions.delete(key);
  return result({});
 }
 if(url.pathname==='/rest/v1/profiles')return result([{role:'customer'}]); // Account-locale persistence is outside this OTP fixture.
 return result([]);
}catch(error){apiError=error;res.statusCode=500;res.end(JSON.stringify({message:'Synthetic assertion failure'}));}});
let browser,child;const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function context(){const c=await browser.newContext(process.env.RECOVERY_MOBILE==='1'?{viewport:{width:390,height:844},isMobile:true,hasTouch:true}:{});await c.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin===origin&&/^\/(de|en)\/account$/.test(url.pathname)&&route.request().isNavigationRequest())return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Synthetic login landing</title>'});return[origin,apiOrigin].includes(url.origin)?route.continue():route.abort();});return c;}
const post=(c,path,data)=>c.request.post(origin+path,{headers:{origin,'x-auth-form':'1'},data});
(async()=>{await new Promise(resolve=>api.listen(3099,'127.0.0.1',resolve));browser=await engines[process.env.RECOVERY_BROWSER||'chromium'].launch({headless:true});
 for(const mode of development?['live']:['live','coming_soon','under_construction']){
  child=spawn(process.execPath,[require.resolve('next/dist/bin/next'),development?'dev':'start','-p','3059'],{cwd:buildDir,env:{...process.env,APP_SITE_MODE:mode,NEXT_PUBLIC_SUPABASE_URL:apiOrigin,NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:'synthetic-anon',SUPABASE_SERVICE_ROLE_KEY:'synthetic-service',AUTH_RECOVERY_OTP_ENABLED:'true',AUTH_RECOVERY_ENCRYPTION_KEY:Buffer.alloc(32,1).toString('base64')},stdio:'ignore'});
  for(let i=0;i<180;i++){try{const r=await fetch(origin+'/en/forgot-password');if(r.ok)break;}catch{}await delay(500);}
  for(const locale of ['de','en']){
   proofs.clear();codes.clear();cooldowns.clear();failures.clear();users.set(uid,'OldSyntheticPassword123!');providerFail=false;const t=require('../messages/'+locale+'.json').recoveryOtp;
   const a=await context(),b=await context(),page=await a.newPage(),other=await b.newPage();let stage='email';const errors=[],failed=[];for(const target of [page,other])target.on('requestfailed',r=>{const u=new URL(r.url());if([origin,apiOrigin].includes(u.origin))failed.push({path:u.pathname,stage,method:r.method()})});page.on('pageerror',e=>errors.push({message:e.message,stage}));other.on('pageerror',e=>errors.push({message:e.message,stage}));
   await page.goto(`${origin}/${locale}/forgot-password`);await page.getByLabel(t.emailLabel,{exact:true}).fill('missing@example.invalid');await page.getByRole('button',{name:t.send,exact:true}).click();await page.getByRole('alert').filter({hasText:t.accountNotFound}).waitFor();
   await page.getByLabel(t.emailLabel,{exact:true}).fill('  '+email.toUpperCase()+'  ');await page.getByRole('button',{name:t.send,exact:true}).click();await page.getByLabel(t.codeLabel,{exact:true}).waitFor();
   assert((await a.cookies()).every(cookie=>!cookie.name.includes('code-verifier')));const sent=recovers;
   assert.equal((await post(a,'/api/auth/forgot-password',{email,locale})).status(),429);assert.equal(recovers,sent);
   await page.reload();await page.getByLabel(t.codeLabel,{exact:true}).waitFor();
   // Existing unrelated login remains unchanged throughout isolated recovery.
   const ordinary=session(otherUid),ordinaryValue='base64-'+Buffer.from(JSON.stringify(ordinary)).toString('base64url');await b.addCookies([{name:'sb-127-auth-token',value:ordinaryValue,url:origin,sameSite:'Lax'}]);
   await other.goto(`${origin}/${locale}/forgot-password`);await other.getByLabel(t.emailLabel,{exact:true}).fill(email);await other.getByRole('button',{name:t.alreadyHaveCode,exact:true}).click();const codeInput=other.getByLabel(t.codeLabel,{exact:true});await codeInput.waitFor();assert.equal(await codeInput.getAttribute('autocomplete'),'one-time-code');assert.equal(await codeInput.getAttribute('inputmode'),'numeric');
   await codeInput.fill('999999');await other.getByRole('button',{name:t.verify,exact:true}).click();await other.getByRole('alert').waitFor();assert(!proofs.size);
   stage='verification';const token=codes.get(email).token;await codeInput.fill(token);assert((await codeInput.inputValue()).startsWith('0'));await other.getByRole('button',{name:t.verify,exact:true}).click();await other.getByLabel(t.newPassword,{exact:true}).waitFor();
   assert((await b.cookies()).some(cookie=>cookie.name==='1200-recovery'&&cookie.httpOnly&&cookie.sameSite==='Strict'));
   assert((await b.cookies()).some(cookie=>cookie.name==='sb-127-auth-token'&&cookie.value===ordinaryValue));
   assert.equal((await post(a,'/api/auth/recovery/password',{locale,email,password,confirmPassword:password})).status(),401,'requesting device without verified authorization cannot update');
   assert.equal((await post(a,'/api/auth/recovery/verify',{locale,email,token})).status(),400,'consumed code rejected on another browser');
   await other.reload();await other.getByLabel(t.newPassword,{exact:true}).waitFor();
   await other.getByLabel(t.newPassword,{exact:true}).fill(password);await other.getByLabel(t.confirmPassword,{exact:true}).fill('DifferentSynthetic123!');await other.getByRole('button',{name:t.update,exact:true}).click();await other.getByRole('alert').filter({hasText:t.mismatch}).waitFor();
   stage='recoverable password validation';
   for(const [code,key]of [['same_password','samePassword'],['weak_password','weakPassword']]){
    const expiry=[...proofs.values()].find(r=>!r.consumed_at).expires_at;passwordError=code;
    await other.getByLabel(t.newPassword,{exact:true}).fill(password);await other.getByLabel(t.confirmPassword,{exact:true}).fill(password);await other.getByRole('button',{name:t.update,exact:true}).click();
    await other.getByRole('alert').filter({hasText:t[key]}).waitFor();assert(await other.getByLabel(t.newPassword,{exact:true}).isVisible());
    assert.equal([...proofs.values()].find(r=>!r.consumed_at).expires_at,expiry);await other.reload();await other.getByLabel(t.newPassword,{exact:true}).waitFor();
   }
   await other.getByLabel(t.newPassword,{exact:true}).fill(password);
   stage='password update';const before=updates;await other.getByLabel(t.confirmPassword,{exact:true}).fill(password);await other.locator('form').evaluate(form=>{form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});await other.waitForURL(`**/${locale}/login?reset=success`);assert.equal(updates,before+1);assert((await b.cookies()).every(cookie=>cookie.name!=='1200-recovery'));assert((await b.cookies()).some(cookie=>cookie.name==='sb-127-auth-token'&&cookie.value===ordinaryValue));
   assert.equal((await post(b,'/api/auth/recovery/password',{locale,email,password,confirmPassword:password})).status(),401);
   // Explicit login with the new password uses the existing login form/SDK.
   stage='login';await other.locator('input[type=email]').fill(email);await other.locator('input[type=password]').fill('OldSyntheticPassword123!');await other.locator('form button[type=submit]').click();await other.locator('form .text-error').waitFor();const beforeLogin=logins;await other.locator('input[type=password]').fill(password);await other.locator('form button[type=submit]').click();await other.waitForURL(url=>url.pathname.endsWith('/account'));assert.equal(logins,beforeLogin+1);
   // Backend lockout survives page reloads, new browsers, and resending.
   stage='lockout';const c=await context(),locked=await c.newPage();await locked.goto(`${origin}/${locale}/forgot-password`);await locked.getByLabel(t.emailLabel,{exact:true}).fill(email);await locked.getByRole('button',{name:t.alreadyHaveCode,exact:true}).click();failures.clear();
   for(let i=0;i<5;i++){const response=await post(c,'/api/auth/recovery/verify',{locale,email,token:'999999'});assert.equal(response.status(),i===4?429:400);}
   const prior=verifications;await locked.reload();await locked.getByLabel(t.codeLabel,{exact:true}).waitFor();assert.equal((await post(c,'/api/auth/recovery/verify',{locale,email,token})).status(),429);assert.equal(verifications,prior);
   failures.clear();cooldowns.clear();const resend=await post(c,'/api/auth/forgot-password',{locale,email});assert.equal(resend.status(),200);assert.notEqual(codes.get(email).token,token);assert.equal((await post(c,'/api/auth/recovery/verify',{locale,email,token})).status(),400,'old code after resend rejected by synthetic provider');codes.get(email).expired=true;assert.equal((await post(c,'/api/auth/recovery/verify',{locale,email,token:codes.get(email).token})).status(),400);
   stage='legacy redirect';await locked.goto(`${origin}/${locale}/reset-password?code=synthetic-old-link`);await locked.waitForURL(url=>url.pathname===`/${locale}/forgot-password`&&!url.search&&!url.hash);assert.equal(new URL(locked.url()).search,'');
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);assert.deepEqual(errors,[],JSON.stringify({errors,failed}));assert.equal(apiError,undefined);await a.close();await b.close();await c.close();
   console.log(`PASS ${development?'development':mode}/${locale}: isolated native OTP request/verification, leading zeros/autofill, cross-browser recovery, refresh, existing other login, password validation/update, duplicate/replay rejection, new/old login passwords, lockout, resend/expiry, legacy redirect and no overflow. Synthetic Auth/DB only.`);
  }
  child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));child=null;
 }
})().catch(error=>{console.error(error.message);process.exitCode=1;}).finally(async()=>{await browser?.close();child?.kill('SIGTERM');await new Promise(resolve=>api.close(resolve));});
