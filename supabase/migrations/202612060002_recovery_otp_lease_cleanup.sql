-- Apply after 202612060001. Metadata-only hardening; no existing rows are changed
-- by installation. Preserve in-flight leases even after authorization expiry.
begin;
create or replace function public.store_recovery_authorization(p_hash text,p_user_id uuid,p_session_id uuid,p_encrypted_session text,p_email_hash text)
returns void language plpgsql security definer set search_path='' as $$
begin
 if p_hash !~ '^[a-f0-9]{64}$' or p_email_hash !~ '^[a-f0-9]{64}$' or p_encrypted_session is null then raise exception 'invalid_authorization'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,1207));
 if exists(select 1 from public.auth_recovery_authorizations where user_id=p_user_id and update_lease_until>now()) then
  raise exception using errcode='55P03',message='recovery_in_progress';
 end if;
 update public.auth_recovery_authorizations set consumed_at=now(),encrypted_session=null where user_id=p_user_id and consumed_at is null;
 delete from public.auth_recovery_authorizations where token_hash in
 (select token_hash from public.auth_recovery_authorizations where expires_at<=now() and (update_lease_until is null or update_lease_until<=now()) order by expires_at limit 200);
 insert into public.auth_recovery_authorizations(token_hash,user_id,session_id,encrypted_session) values(p_hash,p_user_id,p_session_id,p_encrypted_session);
 delete from public.auth_form_limits where key='otp:verify:email:'||p_email_hash;
end $$;

revoke all on function public.store_recovery_authorization(text,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.store_recovery_authorization(text,uuid,uuid,text,text) to service_role;
commit;
