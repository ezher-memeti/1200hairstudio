-- Incremental route relocation only. Apply before deploying the relocated UI.
-- Keep legacy paths for old deployments and in-flight OAuth states.
-- CREATE OR REPLACE preserves the existing function identity, owner and grants.
-- No integration rows, credentials, states, jobs, mappings or scheduler are changed.
begin;
create or replace function public.gc_begin_oauth(p_environment text,p_admin uuid,p_session text,p_hash text,p_verifier text,p_return text) returns jsonb
language plpgsql security definer set search_path='' as $$ declare i public.google_calendar_integrations;begin
 if not exists(select 1 from public.profiles where id=p_admin and role='admin') or p_return not in ('/de/admin/settings/integrations','/en/admin/settings/integrations','/de/admin/site-settings/integrations','/en/admin/site-settings/integrations') then raise exception 'forbidden';end if;
 perform pg_advisory_xact_lock(hashtextextended('gc:'||p_environment,0));
 if (select count(*) from public.google_calendar_oauth_states where admin_user_id=p_admin and created_at>now()-interval '10 minutes')>=3 then raise exception 'rate_limited';end if;
 select * into i from public.google_calendar_integrations where environment=p_environment order by created_at desc limit 1 for update;
 if i.id is null then insert into public.google_calendar_integrations(environment,connected_by) values(p_environment,p_admin) returning * into i;end if;
 if exists(select 1 from public.google_calendar_sync_jobs where integration_id=i.id and status='processing' and lease_expires_at>now()) then raise exception 'draining';end if;
 update public.google_calendar_integrations set status='connecting',sync_enabled=false,epoch=epoch+1,connected_by=p_admin,updated_at=now() where id=i.id returning * into i;
 insert into public.google_calendar_oauth_states(state_hash,integration_id,admin_user_id,session_hash,environment,encrypted_verifier,epoch,return_path)
 values(p_hash,i.id,p_admin,p_session,p_environment,p_verifier,i.epoch,p_return);
 delete from public.google_calendar_oauth_states where expires_at<now()-interval '1 day';
 return to_jsonb(i);
 end $$;
commit;
