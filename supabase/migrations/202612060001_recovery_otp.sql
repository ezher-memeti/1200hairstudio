-- Apply manually AFTER 202611250003_auth_form_validation.sql. No hosted execution by tooling.
begin;
create table public.auth_recovery_authorizations (
 token_hash text primary key check(token_hash ~ '^[a-f0-9]{64}$'),
 user_id uuid not null references auth.users(id) on delete cascade,
 session_id uuid not null,
 encrypted_session text,
 expires_at timestamptz not null default now()+interval '10 minutes',
 consumed_at timestamptz,
 update_lease_until timestamptz,
 created_at timestamptz not null default now()
);
create index auth_recovery_expiry on public.auth_recovery_authorizations(expires_at);
alter table public.auth_recovery_authorizations enable row level security;
revoke all on public.auth_recovery_authorizations from public,anon,authenticated;
grant all on public.auth_recovery_authorizations to service_role;

-- Existing form budgets stay unchanged. Additional atomic account/client budgets
-- reserve verification attempts BEFORE Auth is called, including concurrent requests.
create function public.recovery_otp_budget(p_action text,p_client_hash text,p_email_hash text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare n integer; until_at timestamptz; wait_seconds integer; k text;
begin
 if p_action not in ('send','verify') or p_action is null or p_client_hash is null or p_email_hash is null
 or p_client_hash !~ '^[a-f0-9]{64}$' or p_email_hash !~ '^[a-f0-9]{64}$' then raise exception 'invalid_budget'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('recovery:'||p_email_hash,1206));
 if p_action='send' then
  k:='otp:send:'||p_email_hash;
  insert into public.auth_form_limits as b(key,attempts,expires_at) values(k,1,now()+interval '60 seconds')
  on conflict(key) do update set attempts=1,expires_at=now()+interval '60 seconds' where b.expires_at<=now()
  returning expires_at into until_at;
  if until_at is null then select expires_at into until_at from public.auth_form_limits where key=k;
   return jsonb_build_object('retryAfterSeconds',greatest(1,ceil(extract(epoch from until_at-now()))::integer),'remainingAttempts',0); end if;
  return jsonb_build_object('retryAfterSeconds',0,'remainingAttempts',0);
 end if;
 wait_seconds:=public.consume_auth_form_bucket('otp:verify:global',100);
 if wait_seconds=0 then wait_seconds:=public.consume_auth_form_bucket('otp:verify:client:'||p_client_hash,20); end if;
 if wait_seconds>0 then return jsonb_build_object('retryAfterSeconds',wait_seconds,'remainingAttempts',0); end if;
 k:='otp:verify:email:'||p_email_hash;
 select attempts,expires_at into n,until_at from public.auth_form_limits where key=k for update;
 if found and until_at>now() and n>=5 then
  return jsonb_build_object('retryAfterSeconds',greatest(1,ceil(extract(epoch from until_at-now()))::integer),'remainingAttempts',0);
 end if;
 insert into public.auth_form_limits as b(key,attempts,expires_at) values(k,1,now()+interval '15 minutes')
 on conflict(key) do update set
 attempts=case when b.expires_at<=now() then 1 else b.attempts+1 end,
 expires_at=case when b.expires_at<=now() or b.attempts=4 then now()+interval '15 minutes' else b.expires_at end
 returning attempts into n;
 return jsonb_build_object('retryAfterSeconds',0,'remainingAttempts',5-n);
end $$;

create function public.store_recovery_authorization(p_hash text,p_user_id uuid,p_session_id uuid,p_encrypted_session text,p_email_hash text)
returns void language plpgsql security definer set search_path='' as $$
begin
 if p_hash !~ '^[a-f0-9]{64}$' or p_email_hash !~ '^[a-f0-9]{64}$' or p_encrypted_session is null then raise exception 'invalid_authorization'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,1207));
 if exists(select 1 from public.auth_recovery_authorizations where user_id=p_user_id and update_lease_until>now()) then
  raise exception using errcode='55P03',message='recovery_in_progress';
 end if;
 update public.auth_recovery_authorizations set consumed_at=now(),encrypted_session=null where user_id=p_user_id and consumed_at is null;
 delete from public.auth_recovery_authorizations where token_hash in
 (select token_hash from public.auth_recovery_authorizations where expires_at<=now() order by expires_at limit 200);
 insert into public.auth_recovery_authorizations(token_hash,user_id,session_id,encrypted_session) values(p_hash,p_user_id,p_session_id,p_encrypted_session);
 delete from public.auth_form_limits where key='otp:verify:email:'||p_email_hash;
end $$;

-- Claim before the provider mutation: no concurrent/retried request can use the
-- same authorization twice. Transport uncertainty requires a fresh verification.
create function public.claim_recovery_authorization(p_hash text)
returns table(user_id uuid,session_id uuid,encrypted_session text)
language plpgsql security definer set search_path='' as $$
declare r public.auth_recovery_authorizations%rowtype; owner_id uuid;
begin
 select a.user_id into owner_id from public.auth_recovery_authorizations a where a.token_hash=p_hash;
 if not found then return; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(owner_id::text,1207));
 select a.* into r from public.auth_recovery_authorizations a where a.token_hash=p_hash and a.consumed_at is null and a.expires_at>now() for update;
 if not found then return; end if;
 -- Revoked native sessions must not authorize an update, even while their old
 -- JWT has not expired. This is read-only access to Supabase's Auth schema.
 if not exists(select 1 from auth.sessions s where s.id=r.session_id and s.user_id=r.user_id and (s.not_after is null or s.not_after>now())) then return; end if;
 if exists(select 1 from public.auth_recovery_authorizations a where a.user_id=r.user_id and a.update_lease_until>now()) then return; end if;
 update public.auth_recovery_authorizations a set consumed_at=now(),encrypted_session=null,update_lease_until=now()+interval '90 seconds'  where a.token_hash=p_hash;
 return query select r.user_id,r.session_id,r.encrypted_session;
end $$;
revoke all on function public.recovery_otp_budget(text,text,text),public.store_recovery_authorization(text,uuid,uuid,text,text),public.claim_recovery_authorization(text) from public,anon,authenticated;
grant execute on function public.recovery_otp_budget(text,text,text),public.store_recovery_authorization(text,uuid,uuid,text,text),public.claim_recovery_authorization(text) to service_role;
commit;
