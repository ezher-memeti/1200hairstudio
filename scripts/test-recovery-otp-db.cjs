// In-memory Postgres only: never load or contact hosted Supabase.
const assert=require('node:assert/strict'),fs=require('node:fs'),{createHash}=require('node:crypto');
const {PGlite}=require(process.env.PGLITE_MODULE||'@electric-sql/pglite');
(async()=>{
 const db=new PGlite(),q=async(sql,args=[])=>(await db.query(sql,args)).rows,h=value=>createHash('sha256').update(value).digest('hex');
 await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,deleted_at timestamptz);create table auth.sessions(id uuid primary key,user_id uuid,not_after timestamptz);`);
 await db.exec(fs.readFileSync('supabase/migrations/202611250003_auth_form_validation.sql','utf8'));
 await db.exec(fs.readFileSync('supabase/migrations/202612060001_recovery_otp.sql','utf8'));
 await db.exec(fs.readFileSync('supabase/migrations/202612060002_recovery_otp_lease_cleanup.sql','utf8'));
 const budget=async(action,client='client',email='email')=>(await q('select recovery_otp_budget($1,$2,$3) value',[action,h(client),h(email)]))[0].value;
 assert.equal((await budget('send')).retryAfterSeconds,0);
 assert((await budget('send','other-browser')).retryAfterSeconds>0,'cooldown spans browsers');
 await db.exec("update auth_form_limits set expires_at=now()-interval '1 second' where key like 'otp:send:%'");assert.equal((await budget('send')).retryAfterSeconds,0);
 for(let i=0;i<5;i++){const result=await budget('verify','client-'+i);assert.equal(result.retryAfterSeconds,0);assert.equal(result.remainingAttempts,4-i);}
 let locked=await budget('verify','new-browser');assert(locked.retryAfterSeconds>=899,'fifth reservation starts full 15-minute lock');
 await budget('send','new-browser');assert((await budget('verify','another-browser')).retryAfterSeconds>0,'resending does not reset lock');
 await db.exec("update auth_form_limits set expires_at=now()-interval '1 second' where key like 'otp:verify:email:%'");assert.equal((await budget('verify')).remainingAttempts,4);
 await db.exec('truncate auth_form_limits');for(let i=0;i<20;i++)assert.equal((await budget('verify','same-client','email-'+i)).retryAfterSeconds,0);assert((await budget('verify','same-client','next-email')).retryAfterSeconds>0);
 const uid='00000000-0000-4000-8000-000000000001',sid='00000000-0000-4000-8000-000000000002';await q('insert into auth.users(id,email) values($1,$2)',[uid,'synthetic@example.invalid']);
 await q('insert into auth.sessions(id,user_id) values($1,$2)',[sid,uid]);
 const store=async(name)=>q('select store_recovery_authorization($1,$2,$3,$4,$5)',[h(name),uid,sid,'synthetic-ciphertext',h('email')]);
 await store('revoked');await q('delete from auth.sessions where id=$1',[sid]);assert.equal((await q('select * from claim_recovery_authorization($1)',[h('revoked')])).length,0,'revoked native session cannot authorize an update');await q('insert into auth.sessions(id,user_id) values($1,$2)',[sid,uid]);
 await store('first');await store('second');assert.equal((await q('select * from claim_recovery_authorization($1)',[h('first')])).length,0,'new proof revokes earlier authorization');
 const claims=await Promise.all([q('select * from claim_recovery_authorization($1)',[h('second')]),q('select * from claim_recovery_authorization($1)',[h('second')])]);assert.equal(claims.flat().length,1,'atomic single use');
 assert.equal((await q('select encrypted_session from auth_recovery_authorizations where token_hash=$1',[h('second')]))[0].encrypted_session,null,'secrets erased at claim');
 // The server performs this conditional nonce rotation only for an explicit
 // provider password-policy rejection, never for an uncertain mutation result.
 const originalExpiry=(await q('select expires_at from auth_recovery_authorizations where token_hash=$1',[h('second')]))[0].expires_at;
 const rotate=()=>q(`update auth_recovery_authorizations set token_hash=$2,consumed_at=null,update_lease_until=null,encrypted_session=$3 where token_hash=$1 and consumed_at is not null and expires_at>now() and update_lease_until>now() returning expires_at`,[h('second'),h('retry'),'synthetic-refreshed-ciphertext']);
 assert.equal((await rotate()).length,1);assert.equal((await rotate()).length,0,'rotation cannot replay');
 assert.equal((await q('select * from claim_recovery_authorization($1)',[h('second')])).length,0,'old nonce remains unusable');
 assert.deepEqual((await q('select expires_at from auth_recovery_authorizations where token_hash=$1',[h('retry')]))[0].expires_at,originalExpiry,'rotation preserves original expiry');
 assert.equal((await q('select * from claim_recovery_authorization($1)',[h('retry')])).length,1,'retry can claim once');
 await q('update auth_recovery_authorizations set token_hash=$2 where token_hash=$1',[h('retry'),h('second')]);
 const other='00000000-0000-4000-8000-000000000009';await q('insert into auth.users(id,email) values($1,$2)',[other,'other@example.invalid']);
 await q("update auth_recovery_authorizations set expires_at=now()-interval '1 second' where token_hash=$1",[h('second')]);
 await q('select store_recovery_authorization($1,$2,$3,$4,$5)',[h('other'),other,sid,'synthetic-ciphertext',h('other-email')]);
 assert.equal((await q('select * from auth_recovery_authorizations where token_hash=$1',[h('second')])).length,1,'another user cleanup must preserve the in-flight lease after authorization expiry');
 await assert.rejects(store('third'),'per-user update lease blocks a second authorization during in-flight update');
 await q('update auth_recovery_authorizations set update_lease_until=null where user_id=$1',[uid]);await store('third');
 await q("update auth_recovery_authorizations set expires_at=now()-interval '1 second' where token_hash=$1",[h('third')]);assert.equal((await q('select * from claim_recovery_authorization($1)',[h('third')])).length,0);
 for(const role of ['anon','authenticated']){await db.exec('set role '+role);await assert.rejects(q('select * from auth_recovery_authorizations'));await assert.rejects(q('select recovery_otp_budget($1,$2,$3)',['verify',h('c'),h('e')]));await assert.rejects(q('select * from claim_recovery_authorization($1)',[h('third')]));await db.exec('reset role');}
 await db.exec('set role service_role');assert.equal((await budget('send','service','other')).retryAfterSeconds,0);await db.exec('reset role');
 await q('delete from auth.users where id=$1',[uid]);assert.equal((await q('select * from auth_recovery_authorizations where user_id=$1',[uid])).length,0,'account deletion cascades');assert.equal((await q('select * from auth_recovery_authorizations where user_id=$1',[other])).length,1,'unrelated user authorization remains');
 await db.close();console.log('PASS isolated PostgreSQL: 60s cross-browser cooldown, five reservations/15m lock, resend isolation, client limit, private grants, atomic consume, authorization expiry/replacement, ciphertext erasure, per-user update lease and account deletion. Not hosted RLS evidence.');
})().catch(error=>{console.error(error);process.exitCode=1});
