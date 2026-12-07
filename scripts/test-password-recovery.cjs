// Synthetic Auth/DB only. Never load credentials or send email.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
const root=path.resolve(__dirname,'..');
function load(file,mocks={}){const module={exports:{}};new Function('require','module','exports',ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText)(name=>name==='server-only'?{}:Object.hasOwn(mocks,name)?mocks[name]:name.startsWith('@/')?load('src/'+name.slice(2)+'.ts',mocks):name.startsWith('.')?load(path.join(path.dirname(file),name+'.ts'),mocks):require(name),module,module.exports);return module.exports;}
process.env.AUTH_RECOVERY_ENCRYPTION_KEY=Buffer.alloc(32,1).toString('base64');process.env.AUTH_RECOVERY_OTP_ENABLED='true';process.env.SUPABASE_SERVICE_ROLE_KEY='synthetic-service-only';
const crypto=load('src/lib/auth/recovery-session.ts');
const uid='00000000-0000-4000-8000-000000000001',sid='00000000-0000-4000-8000-000000000002';
const jwt=id=>[{}, {sub:uid,session_id:id}].map(v=>Buffer.from(JSON.stringify(v)).toString('base64url')).join('.')+'.synthetic';
const session={access_token:jwt(sid),refresh_token:'synthetic-refresh',email:'synthetic@example.invalid'};
let records,otpError,mfa,budget,dbError,updateError,revocationError,cleanupError,calls,currentUser,sessionId,updateHook;
function reset(){records=new Map();otpError=null;mfa=false;budget={retryAfterSeconds:0,remainingAttempts:4};dbError=null;updateError=null;revocationError=null;cleanupError=false;calls=[];currentUser=uid;sessionId=sid;updateHook=null;}
const auth={verifyOtp:async args=>{calls.push(['verify',args]);return{data:otpError?{user:null,session:null}:{user:{id:uid,email:'synthetic@example.invalid'},session},error:otpError};},mfa:{listFactors:async()=>({data:{all:mfa?[{status:'verified'}]:[]},error:null})},setSession:async()=>({data:{session:{...session,access_token:jwt(sessionId)}},error:null}),getUser:async()=>({data:{user:{id:currentUser,email:'synthetic@example.invalid'}},error:null}),updateUser:async args=>{calls.push(['update',args]);if(updateHook)updateHook();return {data:{user:updateError?null:{id:currentUser}},error:updateError}},signOut:async args=>{calls.push(['logout',args]);return{error:revocationError}}};
const db={rpc:async(name,args)=>{
 calls.push([name,args]);if(dbError)return{data:null,error:dbError};
 if(name==='recovery_otp_budget')return{data:budget,error:null};
 if(name==='store_recovery_authorization'){records.set(args.p_hash,{user_id:args.p_user_id,session_id:args.p_session_id,encrypted_session:args.p_encrypted_session,expires_at:new Date(Date.now()+600000).toISOString(),consumed_at:null});return{error:null};}
 if(name==='claim_recovery_authorization'){const r=records.get(args.p_hash);if(!r||r.consumed_at||Date.parse(r.expires_at)<=Date.now())return{data:[],error:null};const copy={...r};r.consumed_at=new Date().toISOString();r.encrypted_session=null;r.update_lease_until=new Date(Date.now()+90000).toISOString();return{data:[copy],error:null};}
 throw Error('Unexpected RPC');
},from:()=>({
 select:()=>({eq:(_key,hash)=>({maybeSingle:async()=>({data:records.get(hash)??null,error:dbError})})}),
 update:values=>({eq:(_key,hash)=>{
  if(!values.token_hash)return(async()=>{if(cleanupError)throw Error("synthetic cleanup failure");return{error:null}})();
  const filters=[];const query={not:()=>query,gt:(key,value)=>{filters.push([key,value]);return query},select:()=>query,maybeSingle:async()=>{
   if(cleanupError)throw Error("synthetic rotation failure");const row=records.get(hash);
   if(!row?.consumed_at||filters.some(([key,value])=>!(row[key]>value)))return{data:null,error:null};
   records.delete(hash);Object.assign(row,values);records.set(values.token_hash,row);return{data:{token_hash:values.token_hash},error:null};
  }};return query;
 }})
})};
const {handleRecovery}=load('src/lib/auth/recovery-handler.ts',{'@/lib/supabase/admin':{createAdminClient:()=>db},'@/lib/supabase/server':{},'./recovery-session':{...crypto,recoveryClient:()=>({auth})}});
function req(body,cookie='',origin='https://1200hairstudio.ch'){return new Request('https://1200hairstudio.ch/api/auth/recovery/verify',{method:'POST',headers:{'Content-Type':'application/json','x-auth-form':'1',origin,cookie},body:JSON.stringify({locale:'en',...body})});}
async function verify(){const response=await handleRecovery(req({email:' SYNTHETIC@EXAMPLE.INVALID ',token:'012345'}),'verify');assert.equal(response.status,200);const cookie=response.headers.get('set-cookie');assert(cookie.includes('HttpOnly'));assert(cookie.includes('Secure'));assert(cookie.includes('SameSite=strict'));assert(cookie.includes('Max-Age=600'));assert(cookie.includes('Path=/'));assert(!cookie.includes('Domain='));return cookie.split(';')[0];}
const original={warn:console.warn,error:console.error},logs=[];console.warn=(...args)=>logs.push(args);console.error=(...args)=>logs.push(args);
(async()=>{try{
 reset();const encoded=crypto.encryptRecovery(session);assert(!encoded.includes(session.refresh_token));assert.deepEqual(crypto.decryptRecovery(encoded),session);assert.throws(()=>crypto.decryptRecovery(encoded.slice(0,-4)+'AAAA'));
 for(const locale of ['en','de']){reset();const response=await handleRecovery(req({locale,email:'synthetic@example.invalid',token:'012345'}),'verify');assert.equal(response.status,200);assert.equal(calls.find(c=>c[0]==='verify')[1].token,'012345');assert.equal(calls.find(c=>c[0]==='verify')[1].type,'recovery');assert(!JSON.stringify(await response.json()).includes('synthetic-refresh'));}
 reset();let staleStatus=await handleRecovery(req({email:session.email}),'status');assert.equal(staleStatus.headers.get('set-cookie'),null,'a delayed status response cannot erase a later verification cookie');let cookie=await verify();assert.equal(calls.find(c=>c[0]==='verify')[1].email,'synthetic@example.invalid');
 let response=await handleRecovery(req({email:session.email},cookie),'status');assert.equal((await response.json()).code,'verified');const mismatch=await handleRecovery(req({email:'other@example.invalid'},cookie),'status');assert.equal((await mismatch.json()).code,'verification_required');assert.equal(mismatch.headers.get('set-cookie'),null);
 response=await handleRecovery(req({email:session.email,password:'short',confirmPassword:'short'},cookie),'password');assert.equal(response.status,400);assert(!calls.some(c=>c[0]==='claim_recovery_authorization'));
 response=await handleRecovery(req({email:session.email,password:'SyntheticPassword123!',confirmPassword:'Different123!'},cookie),'password');assert.equal((await response.json()).code,'password_mismatch');
 const good={email:session.email,password:'SyntheticPassword123!',confirmPassword:'SyntheticPassword123!'};
 const results=await Promise.all([handleRecovery(req(good,cookie),'password'),handleRecovery(req(good,cookie),'password')]);assert.equal(results.filter(r=>r.status===200).length,1);assert.equal(calls.filter(c=>c[0]==='update').length,1);assert(calls.some(c=>c[0]==='logout'&&c[1].scope==='global'));
 assert.equal((await handleRecovery(req(good,cookie),'password')).status,401,'replay rejected');
 reset();response=await handleRecovery(req(good,'sb-project-auth-token=ordinary-session'),'password');assert.equal(response.status,401);assert(!calls.some(c=>c[0]==='update'),'ordinary authenticated cookie cannot authorize recovery');
 for(const binding of ['user','session']){reset();cookie=await verify();if(binding==='user')currentUser='another-user';else sessionId='00000000-0000-4000-8000-000000000003';response=await handleRecovery(req(good,cookie),'password');assert.equal(response.status,401);assert(!calls.some(c=>c[0]==='update'));}
 reset();cookie=await verify();for(const row of records.values())row.expires_at=new Date(0).toISOString();assert.equal((await handleRecovery(req(good,cookie),'password')).status,401);
 reset();cookie=await verify();response=await handleRecovery(req({},cookie),'cancel');assert.equal(response.status,200);assert.equal((await handleRecovery(req(good,cookie),'password')).status,401);
 for(const code of ['otp_expired','invalid_credentials']){reset();otpError={code,status:400,message:'private-secret-marker'};response=await handleRecovery(req({email:'synthetic@example.invalid',token:'012345'}),'verify');assert.equal(response.status,400);assert(!calls.some(c=>c[0]==='store_recovery_authorization'));}
 reset();otpError={status:0,message:'private-secret-marker'};response=await handleRecovery(req({email:'synthetic@example.invalid',token:'012345'}),'verify');assert.equal((await response.json()).code,'unavailable','transport failures are not invalid OTPs');
 reset();otpError={code:'otp_expired',status:400};budget.remainingAttempts=0;response=await handleRecovery(req({email:'synthetic@example.invalid',token:'012345'}),'verify');assert.equal(response.status,429);assert.equal((await response.json()).retryAfterSeconds,900);
 reset();budget.retryAfterSeconds=899;response=await handleRecovery(req({email:'synthetic@example.invalid',token:'012345'}),'verify');assert.equal(response.status,429);assert(!calls.some(c=>c[0]==='verify'));
 reset();mfa=true;response=await handleRecovery(req({email:'synthetic@example.invalid',token:'012345'}),'verify');assert.equal((await response.json()).code,'mfa_required');assert(!calls.some(c=>c[0]==='store_recovery_authorization'));
 reset();dbError={code:'PGRST202',message:'private-secret-marker'};assert.equal((await handleRecovery(req({email:'synthetic@example.invalid',token:'012345'}),'verify')).status,503);
 reset();cookie=await verify();cleanupError=true;revocationError={status:500,message:'private-secret-marker'};response=await handleRecovery(req(good,cookie),'password');assert.equal((await response.json()).code,'password_updated','cleanup failures cannot misreport confirmed password success');
 reset();cookie=await verify();response=await handleRecovery(req({...good,email:'other@example.invalid'},cookie),'password');assert.equal(response.status,401);assert(!calls.some(c=>c[0]==='update'),'another recovery tab must not update the wrong account');
 reset();cookie=await verify();mfa=true;response=await handleRecovery(req(good,cookie),'password');assert.equal((await response.json()).code,'mfa_required');assert(!calls.some(c=>c[0]==='update'));
 for(const code of ['same_password','weak_password']){
  reset();cookie=await verify();const originalExpiry=[...records.values()][0].expires_at;
  updateError={code,status:422,message:'private-secret-marker'};
  response=await handleRecovery(req(good,cookie),'password');assert.equal(response.status,400);assert.equal((await response.json()).code,code);
  const retryCookie=response.headers.get('set-cookie').split(';')[0];assert.notEqual(retryCookie,cookie);
  assert.equal([...records.values()][0].expires_at,originalExpiry,'retry cannot extend authorization');
  assert(!calls.some(c=>c[0]==='logout'),'validation must not revoke the verified session');
  assert.equal((await handleRecovery(req({email:session.email},retryCookie),'status')).status,200);
  assert.equal((await handleRecovery(req(good,cookie),'password')).status,401,'old nonce cannot replay');
  updateError=null;assert.equal((await handleRecovery(req(good,retryCookie),'password')).status,200,'corrected password succeeds without OTP');
  assert.equal((await handleRecovery(req(good,retryCookie),'password')).status,401);
 }
 for(const field of ['expires_at','update_lease_until']){
  reset();cookie=await verify();updateError={code:'same_password',status:422};updateHook=()=>{for(const row of records.values())row[field]=new Date(0).toISOString()};
  response=await handleRecovery(req(good,cookie),'password');assert.equal(response.status,401,'expired authorization/lease cannot be restored');assert(calls.some(c=>c[0]==='logout'));
 }
 reset();cookie=await verify();updateError={code:'same_password',status:422};
 const rejected=await Promise.all([handleRecovery(req(good,cookie),'password'),handleRecovery(req(good,cookie),'password')]);assert.equal(rejected.filter(r=>r.status===400).length,1);assert.equal(calls.filter(c=>c[0]==='update').length,1,'concurrent validation requests cannot both mutate');
 for(const code of ['validation_failed','session_expired','unexpected_failure']){
  reset();cookie=await verify();updateError={code,status:400};assert.equal((await handleRecovery(req(good,cookie),'password')).status,502);assert.equal((await handleRecovery(req(good,cookie),'password')).status,401);
 }
 reset();cookie=await verify();updateError={code:'same_password',status:422};cleanupError=true;assert.equal((await handleRecovery(req(good,cookie),'password')).status,503);assert(calls.some(c=>c[0]==='logout'));assert.equal((await handleRecovery(req(good,cookie),'password')).status,401);
 reset();cookie=await verify();updateError={status:500,message:'private-secret-marker'};response=await handleRecovery(req(good,cookie),'password');assert.equal((await response.json()).code,'password_update_failed');assert.equal((await handleRecovery(req(good,cookie),'password')).status,401);
 reset();assert.equal((await handleRecovery(req({email:'bad',token:'012345'}),'verify')).status,400);assert.equal((await handleRecovery(req({email:'synthetic@example.invalid',token:'12345'}),'verify')).status,400);assert.equal((await handleRecovery(req({},'','https://evil.invalid'),'status')).status,400);assert.equal(calls.length,0);
 process.env.AUTH_RECOVERY_OTP_ENABLED='false';assert.equal((await handleRecovery(req({}),'status')).status,503);process.env.AUTH_RECOVERY_OTP_ENABLED='true';
 assert(!JSON.stringify(logs).includes('private-secret-marker'));assert(!JSON.stringify(logs).includes('012345'));assert(!JSON.stringify(logs).includes('SyntheticPassword123!'));
 for(const locale of ['en','de']){const text=require('../messages/'+locale+'.json').recoveryOtp;assert(text.invalidOrExpired&&text.passwordUpdated);}
 console.log('PASS native recovery OTP handler: leading zeros, isolated session, encryption, HttpOnly proof, session/user binding, expiry/replay/concurrency, same/weak-password nonce rotation without expiry extension, expired-lease rejection, five-attempt lockout response, CSRF, MFA fail-closed, provider/database failure, cancellation and ordinary-session rejection. Mocked provider/DB; no real messages/accounts.');
 }finally{Object.assign(console,original);}})().catch(error=>{console.error(error);process.exitCode=1;});
