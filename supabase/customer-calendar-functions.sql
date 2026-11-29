-- INCREMENTAL / OPERATOR ONLY. The seven owner-managed tables must already exist.
-- No external HTTP is called by appointment triggers. No existing administrator functions/triggers are altered.
BEGIN;
-- Bind persisted grants/feeds to the verified profile as well as the customer ID.
-- A customer row can be reassigned: never let a new profile inherit an old Google grant/feed.
ALTER TABLE public.customer_calendar_integrations ADD COLUMN IF NOT EXISTS bound_profile_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL;
ALTER TABLE public.customer_calendar_subscriptions ADD COLUMN IF NOT EXISTS bound_profile_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL;
-- Global configuration fencing + durable HMAC replay guard; no new tables.
ALTER TABLE public.customer_calendar_settings ADD COLUMN IF NOT EXISTS epoch bigint NOT NULL DEFAULT 1;
ALTER TABLE public.customer_calendar_settings ADD COLUMN IF NOT EXISTS last_wake_seconds bigint NOT NULL DEFAULT 0;
-- Distributed customer action budgets + fairness across integrations.
ALTER TABLE public.customer_calendar_integrations ADD COLUMN IF NOT EXISTS action_window timestamptz;
ALTER TABLE public.customer_calendar_integrations ADD COLUMN IF NOT EXISTS action_count integer NOT NULL DEFAULT 0;
ALTER TABLE public.customer_calendar_integrations ADD COLUMN IF NOT EXISTS last_claimed_at timestamptz;
-- Feed-wide monotonic version; avoids timestamp rounding and post-2038 sequence overflow.
ALTER TABLE public.customer_calendar_subscriptions ADD COLUMN IF NOT EXISTS revision bigint NOT NULL DEFAULT 1;
CREATE OR REPLACE FUNCTION public.cc_eligible(p_customer uuid) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.customers c JOIN public.profiles p ON p.id=c.profile_id JOIN auth.users u ON u.id=p.id
 WHERE c.id=p_customer AND c.is_registered AND p.role='customer' AND u.deleted_at IS NULL AND u.email_confirmed_at IS NOT NULL
 AND (SELECT count(*) FROM public.customers x WHERE x.profile_id=c.profile_id)=1);
$$;
CREATE OR REPLACE FUNCTION public.cc_owner(p_user uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE result uuid;BEGIN
 SELECT c.id INTO result FROM public.customers c WHERE c.profile_id=p_user AND public.cc_eligible(c.id);
 IF result IS NULL THEN RAISE EXCEPTION 'forbidden';END IF;RETURN result;END $$;
CREATE OR REPLACE FUNCTION public.cc_touch() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN IF TG_TABLE_NAME='customer_calendar_settings' THEN IF(NEW.enabled,NEW.google_enabled,NEW.apple_enabled,NEW.reminder_minutes,NEW.updated_by,NEW.epoch) IS NOT DISTINCT FROM(OLD.enabled,OLD.google_enabled,OLD.apple_enabled,OLD.reminder_minutes,OLD.updated_by,OLD.epoch) THEN NEW.updated_at:=OLD.updated_at;RETURN NEW;END IF;END IF;IF TG_TABLE_NAME='customer_calendar_subscriptions' THEN IF (NEW.customer_id,NEW.environment,NEW.token_hash,NEW.encrypted_token,NEW.encryption_key_version,NEW.active,NEW.revoked_at,NEW.revision,NEW.bound_profile_id) IS NOT DISTINCT FROM (OLD.customer_id,OLD.environment,OLD.token_hash,OLD.encrypted_token,OLD.encryption_key_version,OLD.active,OLD.revoked_at,OLD.revision,OLD.bound_profile_id) THEN NEW.updated_at:=OLD.updated_at;RETURN NEW;END IF;END IF;NEW.updated_at:=clock_timestamp();RETURN NEW;END $$;
DO $$ DECLARE t text;BEGIN
 FOREACH t IN ARRAY ARRAY['settings','integrations','credentials','event_mappings','sync_jobs','subscriptions'] LOOP
 EXECUTE format('DROP TRIGGER IF EXISTS cc_updated_at ON public.%I','customer_calendar_'||t);
 EXECUTE format('CREATE TRIGGER cc_updated_at BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.cc_touch()','customer_calendar_'||t);
 END LOOP;END $$;
CREATE OR REPLACE FUNCTION public.cc_enqueue(p_integration uuid,p_appointment uuid,p_operation text DEFAULT 'reconcile') RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 INSERT INTO public.customer_calendar_sync_jobs AS j(integration_id,appointment_id,operation) VALUES(p_integration,p_appointment,p_operation)
 ON CONFLICT(integration_id,appointment_id) DO UPDATE SET revision=j.revision+1,operation=excluded.operation,
 status=CASE WHEN j.status='processing' THEN 'processing' ELSE 'pending' END,attempts=CASE WHEN j.status='processing' THEN j.attempts ELSE 0 END,available_at=now(),last_error_code=NULL;
$$;
CREATE OR REPLACE FUNCTION public.cc_appointment_changed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE a uuid;old_customer uuid;new_customer uuid;i record;BEGIN
 IF TG_OP='UPDATE' AND (NEW.start_at,NEW.end_at,NEW.status,NEW.service_id,NEW.customer_id,NEW.booking_reference) IS NOT DISTINCT FROM (OLD.start_at,OLD.end_at,OLD.status,OLD.service_id,OLD.customer_id,OLD.booking_reference) THEN RETURN NEW;END IF;
 IF TG_OP<>'INSERT' THEN old_customer:=OLD.customer_id;END IF;IF TG_OP<>'DELETE' THEN new_customer:=NEW.customer_id;END IF;
 a:=CASE WHEN TG_OP='DELETE' THEN OLD.id ELSE NEW.id END;
 FOR i IN SELECT g.id FROM public.customer_calendar_integrations g WHERE g.environment='production' AND g.status NOT IN ('disconnected','connecting') AND (g.customer_id=old_customer OR g.customer_id=new_customer OR EXISTS(SELECT 1 FROM public.customer_calendar_event_mappings m WHERE m.integration_id=g.id AND m.appointment_id=a)) LOOP
 PERFORM public.cc_enqueue(i.id,a,CASE WHEN TG_OP='DELETE' THEN 'delete' ELSE 'reconcile' END);END LOOP;
 UPDATE public.customer_calendar_subscriptions SET revision=revision+1 WHERE environment='production' AND active AND customer_id IN(old_customer,new_customer);
 IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;
 EXCEPTION WHEN OTHERS THEN RAISE WARNING 'Customer calendar enqueue unavailable (SQLSTATE %)',SQLSTATE;IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;END $$;
DROP TRIGGER IF EXISTS cc_appointment_changed ON public.appointments;
CREATE TRIGGER cc_appointment_changed AFTER INSERT OR UPDATE OR DELETE ON public.appointments FOR EACH ROW EXECUTE FUNCTION public.cc_appointment_changed();
CREATE OR REPLACE FUNCTION public.cc_display_changed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE i record;a record;BEGIN
 IF TG_TABLE_NAME='services' THEN IF(NEW.name,NEW.name_de) IS NOT DISTINCT FROM(OLD.name,OLD.name_de) THEN RETURN NEW;END IF;
 ELSE IF(NEW.profile_id,NEW.is_registered,NEW.preferred_locale) IS NOT DISTINCT FROM(OLD.profile_id,OLD.is_registered,OLD.preferred_locale) THEN RETURN NEW;END IF;END IF;
 IF TG_TABLE_NAME='customers' THEN
  IF NEW.profile_id IS DISTINCT FROM OLD.profile_id OR NOT public.cc_eligible(NEW.id) THEN
   UPDATE public.customer_calendar_integrations SET sync_enabled=false,epoch=epoch+1,status='disconnected',last_error_code='eligibility' WHERE customer_id=NEW.id AND status<>'disconnected';
   UPDATE public.customer_calendar_subscriptions SET active=false,revoked_at=now(),encrypted_token=NULL,encryption_key_version=NULL,revision=revision+1 WHERE customer_id=NEW.id AND active;
  END IF;
 END IF;
 FOR i IN SELECT * FROM public.customer_calendar_integrations WHERE environment='production' AND status NOT IN ('disconnected','connecting') LOOP
  IF TG_TABLE_NAME='customers' AND i.customer_id<>NEW.id THEN CONTINUE;END IF;
  FOR a IN SELECT p.id FROM public.appointments p WHERE p.customer_id=i.customer_id AND (TG_TABLE_NAME='customers' OR p.service_id=NEW.id) AND (p.start_at>=date_trunc('day',now() AT TIME ZONE 'Europe/Zurich') AT TIME ZONE 'Europe/Zurich' OR EXISTS(SELECT 1 FROM public.customer_calendar_event_mappings m WHERE m.integration_id=i.id AND m.appointment_id=p.id)) LOOP PERFORM public.cc_enqueue(i.id,a.id);END LOOP;
 END LOOP;
 UPDATE public.customer_calendar_subscriptions s SET revision=revision+1 WHERE s.environment='production' AND s.active AND (TG_TABLE_NAME='customers' AND s.customer_id=NEW.id OR TG_TABLE_NAME='services' AND EXISTS(SELECT 1 FROM public.appointments x WHERE x.customer_id=s.customer_id AND x.service_id=NEW.id));
 RETURN NEW;
 EXCEPTION WHEN OTHERS THEN RAISE WARNING 'Customer calendar display enqueue unavailable (SQLSTATE %)',SQLSTATE;RETURN NEW;END $$;
DROP TRIGGER IF EXISTS cc_service_changed ON public.services;
CREATE TRIGGER cc_service_changed AFTER UPDATE OF name,name_de ON public.services FOR EACH ROW EXECUTE FUNCTION public.cc_display_changed();
DROP TRIGGER IF EXISTS cc_customer_changed ON public.customers;
CREATE TRIGGER cc_customer_changed AFTER UPDATE OF profile_id,is_registered,preferred_locale ON public.customers FOR EACH ROW EXECUTE FUNCTION public.cc_display_changed();
CREATE OR REPLACE FUNCTION public.cc_begin_oauth(p_environment text,p_user uuid,p_session text,p_hash text,p_verifier text,p_nonce text,p_return text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE c uuid;i public.customer_calendar_integrations;BEGIN
 c:=public.cc_owner(p_user);
 IF p_return NOT IN('/en/account','/de/account') THEN RAISE EXCEPTION 'forbidden';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('cc:'||p_environment||':'||c,0));
 IF NOT EXISTS(SELECT 1 FROM public.customer_calendar_settings WHERE environment=p_environment AND enabled AND google_enabled) THEN RAISE EXCEPTION 'disabled';END IF;
 IF (SELECT count(*) FROM public.customer_calendar_oauth_states WHERE customer_id=c AND created_at>now()-interval '10 minutes')>=3 THEN RAISE EXCEPTION 'rate_limited';END IF;
 SELECT * INTO i FROM public.customer_calendar_integrations WHERE customer_id=c AND environment=p_environment ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
 IF i.id IS NOT NULL AND i.bound_profile_id IS DISTINCT FROM p_user THEN
 UPDATE public.customer_calendar_integrations SET status='disconnected',sync_enabled=false,epoch=epoch+1 WHERE id=i.id;
 DELETE FROM public.customer_calendar_credentials WHERE integration_id=i.id;i.id:=NULL;END IF;
 IF i.id IS NULL THEN INSERT INTO public.customer_calendar_integrations(customer_id,environment,bound_profile_id) VALUES(c,p_environment,p_user) RETURNING * INTO i;END IF;
 IF EXISTS(SELECT 1 FROM public.customer_calendar_sync_jobs WHERE integration_id=i.id AND status='processing' AND lease_expires_at>now()) THEN RAISE EXCEPTION 'draining';END IF;
 UPDATE public.customer_calendar_integrations SET status='connecting',sync_enabled=false,epoch=epoch+1 WHERE id=i.id RETURNING * INTO i;
 INSERT INTO public.customer_calendar_oauth_states(state_hash,integration_id,customer_id,authenticated_user_id,session_hash,environment,encrypted_verifier,nonce_hash,epoch,return_path) VALUES(p_hash,i.id,c,p_user,p_session,p_environment,p_verifier,p_nonce,i.epoch,p_return);
 DELETE FROM public.customer_calendar_oauth_states WHERE expires_at<now()-interval '1 day';RETURN to_jsonb(i);END $$;
CREATE OR REPLACE FUNCTION public.cc_consume_oauth(p_hash text,p_user uuid,p_session text,p_environment text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE c uuid;s public.customer_calendar_oauth_states;BEGIN
 c:=public.cc_owner(p_user);
 UPDATE public.customer_calendar_oauth_states SET consumed_at=now() WHERE state_hash=p_hash AND customer_id=c AND authenticated_user_id=p_user AND session_hash=p_session AND environment=p_environment AND consumed_at IS NULL AND expires_at>now() RETURNING * INTO s;
 IF s.state_hash IS NULL OR NOT EXISTS(SELECT 1 FROM public.customer_calendar_integrations i WHERE i.id=s.integration_id AND i.customer_id=c AND i.bound_profile_id=p_user AND i.environment=p_environment AND i.epoch=s.epoch AND i.status='connecting') OR NOT EXISTS(SELECT 1 FROM public.customer_calendar_settings WHERE environment=p_environment AND enabled AND google_enabled) THEN RETURN NULL;END IF;RETURN to_jsonb(s);END $$;
CREATE OR REPLACE FUNCTION public.cc_save_credentials(p_id uuid,p_user uuid,p_environment text,p_epoch bigint,p_sub text,p_email text,p_client text,p_token text,p_version text,p_scopes text[]) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE c uuid;i public.customer_calendar_integrations;BEGIN
 c:=public.cc_owner(p_user);SELECT * INTO i FROM public.customer_calendar_integrations WHERE id=p_id AND customer_id=c AND bound_profile_id=p_user AND environment=p_environment FOR UPDATE;
 IF i.id IS NULL OR i.epoch<>p_epoch OR i.status<>'connecting' THEN RAISE EXCEPTION 'stale_connection';END IF;
 IF i.google_account_identifier IS NOT NULL AND (i.google_account_identifier<>p_sub OR i.oauth_client_hash IS DISTINCT FROM p_client) THEN RAISE EXCEPTION 'wrong_account';END IF;
 IF p_token IS NULL OR p_token='' OR p_sub IS NULL OR p_sub='' THEN RAISE EXCEPTION 'missing_refresh_token';END IF;
 INSERT INTO public.customer_calendar_credentials(integration_id,encrypted_refresh_token,encryption_key_version,granted_scopes) VALUES(p_id,p_token,p_version,p_scopes) ON CONFLICT(integration_id) DO UPDATE SET encrypted_refresh_token=excluded.encrypted_refresh_token,encryption_key_version=excluded.encryption_key_version,granted_scopes=excluded.granted_scopes;
 UPDATE public.customer_calendar_integrations SET google_account_identifier=p_sub,google_account_email=p_email,oauth_client_hash=p_client,last_error_code=NULL WHERE id=p_id;END $$;
CREATE OR REPLACE FUNCTION public.cc_provision_claim(p_id uuid,p_user uuid,p_environment text,p_epoch bigint) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN
 UPDATE public.customer_calendar_integrations SET provision_state='uncertain' WHERE id=p_id AND customer_id=public.cc_owner(p_user) AND bound_profile_id=p_user AND environment=p_environment AND epoch=p_epoch AND status='connecting' AND provision_state='none' AND google_calendar_id IS NULL;RETURN FOUND;END $$;
CREATE OR REPLACE FUNCTION public.cc_scan_one(p_id uuid,p_environment text,p_test_ids uuid[] DEFAULT '{}',p_force boolean DEFAULT false) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE i public.customer_calendar_integrations;a record;n integer:=0;last_id uuid;BEGIN
 SELECT * INTO i FROM public.customer_calendar_integrations WHERE id=p_id AND environment=p_environment FOR UPDATE;
 IF i.id IS NULL OR NOT i.sync_enabled OR i.status<>'connected' OR i.bound_profile_id IS DISTINCT FROM(SELECT profile_id FROM public.customers WHERE id=i.customer_id) OR NOT public.cc_eligible(i.customer_id) OR NOT EXISTS(SELECT 1 FROM public.customer_calendar_settings WHERE environment=p_environment AND enabled AND google_enabled) THEN RETURN 0;END IF;
 IF NOT p_force AND i.scan_cursor IS NULL AND i.last_scan_at>now()-interval '15 minutes' THEN RETURN 0;END IF;
 FOR a IN SELECT x.id FROM(SELECT p.id FROM public.appointments p WHERE p.customer_id=i.customer_id AND p.status IN('confirmed','completed','no_show') AND p.start_at>=date_trunc('day',now() AT TIME ZONE 'Europe/Zurich') AT TIME ZONE 'Europe/Zurich'
 UNION SELECT m.appointment_id FROM public.customer_calendar_event_mappings m LEFT JOIN public.appointments p ON p.id=m.appointment_id WHERE m.integration_id=i.id AND(p.id IS NULL OR p.customer_id IS DISTINCT FROM i.customer_id OR p.status NOT IN('confirmed','completed','no_show') OR p.start_at>=date_trunc('day',now() AT TIME ZONE 'Europe/Zurich') AT TIME ZONE 'Europe/Zurich'))x
 WHERE(p_environment='production' OR x.id=ANY(p_test_ids)) AND(i.scan_cursor IS NULL OR x.id>i.scan_cursor) AND NOT EXISTS(SELECT 1 FROM public.customer_calendar_sync_jobs j WHERE j.integration_id=i.id AND j.appointment_id=x.id AND j.status IN('pending','processing','failed')) ORDER BY x.id LIMIT 200 LOOP
 PERFORM public.cc_enqueue(i.id,a.id);n:=n+1;last_id:=a.id;END LOOP;
 UPDATE public.customer_calendar_integrations SET scan_cursor=CASE WHEN n=200 THEN last_id ELSE NULL END,last_scan_at=CASE WHEN n<200 THEN now() ELSE last_scan_at END WHERE id=i.id;RETURN n;END $$;
CREATE OR REPLACE FUNCTION public.cc_set_calendar(p_id uuid,p_user uuid,p_environment text,p_epoch bigint,p_calendar text,p_test_ids uuid[] DEFAULT '{}') RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN
 UPDATE public.customer_calendar_integrations SET google_calendar_id=p_calendar,provision_state='ready',status='connected',sync_enabled=true,last_error_code=NULL,connected_at=now(),last_scan_at=NULL,scan_cursor=NULL WHERE id=p_id AND customer_id=public.cc_owner(p_user) AND bound_profile_id=p_user AND environment=p_environment AND epoch=p_epoch AND status IN('connecting','error','reconnect_required','paused') AND EXISTS(SELECT 1 FROM public.customer_calendar_settings WHERE environment=p_environment AND enabled AND google_enabled);
 IF NOT FOUND THEN RETURN false;END IF;
 UPDATE public.customer_calendar_sync_jobs SET status='pending',attempts=0,available_at=now(),last_error_code=NULL WHERE integration_id=p_id AND status='failed';
 PERFORM public.cc_scan_one(p_id,p_environment,p_test_ids,true);RETURN true;END $$;
CREATE OR REPLACE FUNCTION public.cc_problem(p_id uuid,p_environment text,p_epoch bigint,p_code text,p_pause boolean DEFAULT false) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN
 IF p_code NOT IN('authorization','calendar_missing','ownership_conflict','configuration','provisioning_unknown','repeated_failure') THEN RAISE EXCEPTION 'invalid_error';END IF;
 UPDATE public.customer_calendar_integrations SET last_error_code=p_code,status=CASE WHEN p_pause THEN 'reconnect_required' ELSE status END,sync_enabled=CASE WHEN p_pause THEN false ELSE sync_enabled END,epoch=CASE WHEN p_pause THEN epoch+1 ELSE epoch END WHERE id=p_id AND environment=p_environment AND epoch=p_epoch;END $$;
CREATE OR REPLACE FUNCTION public.cc_control(p_user uuid,p_environment text,p_action text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE i public.customer_calendar_integrations;c uuid;BEGIN
 c:=public.cc_owner(p_user);SELECT * INTO i FROM public.customer_calendar_integrations WHERE customer_id=c AND bound_profile_id=p_user AND environment=p_environment ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
 IF i.id IS NULL THEN RAISE EXCEPTION 'not_connected';END IF;
 IF i.action_window>now()-interval '1 minute' AND i.action_count>=10 THEN RAISE EXCEPTION 'rate_limited';END IF;
 UPDATE public.customer_calendar_integrations SET action_count=CASE WHEN action_window>now()-interval '1 minute' THEN action_count+1 ELSE 1 END,action_window=CASE WHEN action_window>now()-interval '1 minute' THEN action_window ELSE now() END WHERE id=i.id;
 IF p_action='disconnect' THEN
  UPDATE public.customer_calendar_integrations SET sync_enabled=false,epoch=epoch+1,status='paused' WHERE id=i.id;
  UPDATE public.customer_calendar_sync_jobs SET status='superseded',locked_by=NULL,lease_expires_at=NULL WHERE integration_id=i.id AND status='processing' AND lease_expires_at<now();
  IF EXISTS(SELECT 1 FROM public.customer_calendar_sync_jobs WHERE integration_id=i.id AND status='processing') THEN RETURN 'draining';END IF;
  DELETE FROM public.customer_calendar_credentials WHERE integration_id=i.id;
  UPDATE public.customer_calendar_integrations SET status='disconnected',disconnected_at=now() WHERE id=i.id;
  UPDATE public.customer_calendar_sync_jobs SET status='superseded' WHERE integration_id=i.id AND status IN('pending','processing');RETURN 'disconnected';
 ELSIF p_action='replace' THEN
  IF i.sync_enabled OR EXISTS(SELECT 1 FROM public.customer_calendar_sync_jobs WHERE integration_id=i.id AND status='processing' AND lease_expires_at>now()) THEN RETURN 'draining';END IF;
  UPDATE public.customer_calendar_event_mappings SET event_generation=event_generation+1,sync_status='pending',external_deleted_at=now() WHERE integration_id=i.id;
  UPDATE public.customer_calendar_integrations SET google_calendar_id=NULL,provision_state='none',status='connecting',epoch=epoch+1,scan_cursor=NULL,last_scan_at=NULL WHERE id=i.id;
 ELSIF p_action='resume' THEN
  IF i.provision_state<>'ready' OR NOT EXISTS(SELECT 1 FROM public.customer_calendar_credentials WHERE integration_id=i.id) OR NOT EXISTS(SELECT 1 FROM public.customer_calendar_settings WHERE environment=p_environment AND enabled AND google_enabled) THEN RAISE EXCEPTION 'disabled';END IF;
  UPDATE public.customer_calendar_integrations SET status='connected',sync_enabled=true,epoch=epoch+1,last_scan_at=NULL,scan_cursor=NULL WHERE id=i.id;
 ELSIF p_action='recover' THEN NULL;
 ELSE RAISE EXCEPTION 'invalid_request';END IF;RETURN 'ok';END $$;
CREATE OR REPLACE FUNCTION public.cc_wake(p_environment text,p_seconds bigint) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN
 IF abs(extract(epoch FROM clock_timestamp())-p_seconds)>90 THEN RETURN false;END IF;
 UPDATE public.customer_calendar_settings SET last_wake_seconds=p_seconds WHERE environment=p_environment AND last_wake_seconds<p_seconds;RETURN FOUND;END $$;
CREATE OR REPLACE FUNCTION public.cc_admin_settings(p_user uuid,p_environment text,p_enabled boolean,p_google boolean,p_apple boolean,p_reminder integer) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE s public.customer_calendar_settings;BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_user AND role='admin') THEN RAISE EXCEPTION 'forbidden';END IF;
 IF p_reminder NOT IN(0,60,120,720,1440,2880) OR p_enabled IS NULL OR p_google IS NULL OR p_apple IS NULL THEN RAISE EXCEPTION 'invalid_request';END IF;
 INSERT INTO public.customer_calendar_settings(environment) VALUES(p_environment) ON CONFLICT(environment) DO NOTHING;
 SELECT * INTO s FROM public.customer_calendar_settings WHERE environment=p_environment FOR UPDATE;
 IF(s.enabled,s.google_enabled,s.apple_enabled,s.reminder_minutes) IS NOT DISTINCT FROM(p_enabled,p_google,p_apple,p_reminder) THEN RETURN;END IF;
 UPDATE public.customer_calendar_settings SET enabled=p_enabled,google_enabled=p_google,apple_enabled=p_apple,reminder_minutes=p_reminder,updated_by=p_user,epoch=epoch+1 WHERE id=s.id;
 UPDATE public.customer_calendar_integrations SET epoch=epoch+1,last_scan_at=NULL,scan_cursor=NULL WHERE environment=p_environment;
 -- Explicit new reminder/provider configuration starts a fresh bounded reconciliation attempt.
 UPDATE public.customer_calendar_sync_jobs j SET status='pending',attempts=0,revision=revision+1,available_at=now(),last_error_code=NULL FROM public.customer_calendar_integrations i WHERE j.integration_id=i.id AND i.environment=p_environment AND j.status='failed';END $$;
CREATE OR REPLACE FUNCTION public.cc_admin_retry(p_user uuid,p_environment text) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE n integer;BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_user AND role='admin') THEN RAISE EXCEPTION 'forbidden';END IF;
 UPDATE public.customer_calendar_sync_jobs j SET status='pending',attempts=0,available_at=now(),last_error_code=NULL FROM public.customer_calendar_integrations i WHERE i.id=j.integration_id AND i.environment=p_environment AND j.status='failed';GET DIAGNOSTICS n=ROW_COUNT;RETURN n;END $$;
CREATE OR REPLACE FUNCTION public.cc_reconcile(p_environment text,p_customers uuid[] DEFAULT '{}',p_appointments uuid[] DEFAULT '{}') RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE i record;n integer:=0;BEGIN
 FOR i IN SELECT g.id FROM public.customer_calendar_integrations g WHERE g.environment=p_environment AND g.status='connected' AND g.sync_enabled AND(p_environment='production' OR g.customer_id=ANY(p_customers)) AND(g.last_scan_at IS NULL OR g.last_scan_at<now()-interval '15 minutes' OR g.scan_cursor IS NOT NULL) ORDER BY g.last_scan_at NULLS FIRST,g.id LIMIT 20 FOR UPDATE SKIP LOCKED LOOP n:=n+public.cc_scan_one(i.id,p_environment,p_appointments);END LOOP;
 -- Bounded cleanup retains mappings and deletion metadata, removes only old completed jobs/states.
 DELETE FROM public.customer_calendar_sync_jobs WHERE id IN(SELECT j.id FROM public.customer_calendar_sync_jobs j JOIN public.customer_calendar_integrations g ON g.id=j.integration_id WHERE g.environment=p_environment AND j.status='completed' AND j.completed_at<now()-interval '30 days' LIMIT 200);
 DELETE FROM public.customer_calendar_oauth_states WHERE state_hash IN(SELECT state_hash FROM public.customer_calendar_oauth_states WHERE environment=p_environment AND expires_at<now()-interval '1 day' LIMIT 200);
 FOR i IN SELECT g.id FROM public.customer_calendar_integrations g LEFT JOIN public.customers c ON c.id=g.customer_id WHERE g.environment=p_environment AND g.status<>'disconnected' AND(NOT public.cc_eligible(g.customer_id) OR g.bound_profile_id IS DISTINCT FROM c.profile_id) LIMIT 20 FOR UPDATE OF g SKIP LOCKED LOOP
 UPDATE public.customer_calendar_integrations SET status='disconnected',sync_enabled=false,epoch=epoch+1 WHERE id=i.id;
 UPDATE public.customer_calendar_sync_jobs SET status='superseded',locked_by=NULL,lease_expires_at=NULL WHERE integration_id=i.id AND(status IN('pending','failed') OR status='processing' AND lease_expires_at<now());END LOOP;
 DELETE FROM public.customer_calendar_credentials WHERE integration_id IN(SELECT g.id FROM public.customer_calendar_integrations g LEFT JOIN public.customers c ON c.id=g.customer_id WHERE g.environment=p_environment AND(NOT public.cc_eligible(g.customer_id) OR g.bound_profile_id IS DISTINCT FROM c.profile_id) LIMIT 20);
 RETURN n;END $$;
CREATE OR REPLACE FUNCTION public.cc_claim(p_environment text,p_customers uuid[] DEFAULT '{}',p_appointments uuid[] DEFAULT '{}') RETURNS SETOF public.customer_calendar_sync_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE i record;j public.customer_calendar_sync_jobs;n integer:=0;scanned integer:=0;BEGIN
 PERFORM 1 FROM public.customer_calendar_settings WHERE environment=p_environment AND enabled AND google_enabled FOR SHARE;IF NOT FOUND THEN RETURN;END IF;
 UPDATE public.customer_calendar_sync_jobs SET status=CASE WHEN attempts>=max_attempts THEN 'failed' ELSE 'pending' END,locked_by=NULL,lease_expires_at=NULL,last_error_code='lease_expired' WHERE id IN(SELECT q.id FROM public.customer_calendar_sync_jobs q JOIN public.customer_calendar_integrations g ON g.id=q.integration_id WHERE g.environment=p_environment AND q.status='processing' AND q.lease_expires_at<now() LIMIT 100);
 WHILE n<4 AND scanned<8 LOOP
 scanned:=scanned+1;SELECT g.* INTO i FROM public.customer_calendar_integrations g JOIN public.customers c ON c.id=g.customer_id WHERE g.environment=p_environment AND g.status='connected' AND g.sync_enabled AND g.bound_profile_id=c.profile_id AND public.cc_eligible(g.customer_id) AND(p_environment='production' OR g.customer_id=ANY(p_customers)) AND EXISTS(SELECT 1 FROM public.customer_calendar_sync_jobs q WHERE q.integration_id=g.id AND q.status='pending' AND q.available_at<=now() AND q.attempts<q.max_attempts AND(p_environment='production' OR q.appointment_id=ANY(p_appointments))) ORDER BY g.last_claimed_at NULLS FIRST,g.id LIMIT 1 FOR UPDATE OF g SKIP LOCKED;IF i.id IS NULL THEN EXIT;END IF;
  SELECT * INTO j FROM public.customer_calendar_sync_jobs WHERE integration_id=i.id AND status='pending' AND available_at<=now() AND attempts<max_attempts AND(p_environment='production' OR appointment_id=ANY(p_appointments)) ORDER BY available_at,id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF j.id IS NOT NULL THEN UPDATE public.customer_calendar_sync_jobs SET status='processing',attempts=attempts+1,locked_at=now(),locked_by=gen_random_uuid(),lease_expires_at=now()+interval '3 minutes' WHERE id=j.id RETURNING * INTO j;UPDATE public.customer_calendar_integrations SET last_claimed_at=clock_timestamp() WHERE id=i.id;n:=n+1;RETURN NEXT j;END IF;
 END LOOP;END $$;
CREATE OR REPLACE FUNCTION public.cc_job_valid(p_job uuid,p_lock uuid,p_environment text,p_epoch bigint,p_settings_epoch bigint,p_revision bigint,p_kind text DEFAULT 'read') RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.customer_calendar_sync_jobs j JOIN public.customer_calendar_integrations i ON i.id=j.integration_id JOIN public.customer_calendar_settings s ON s.environment=i.environment JOIN public.customers c ON c.id=i.customer_id LEFT JOIN public.appointments a ON a.id=j.appointment_id
 WHERE j.id=p_job AND j.locked_by=p_lock AND j.status='processing' AND j.revision=p_revision AND j.lease_expires_at>now() AND i.environment=p_environment AND i.epoch=p_epoch AND s.epoch=p_settings_epoch AND s.enabled AND s.google_enabled AND i.sync_enabled AND i.status='connected' AND i.bound_profile_id=c.profile_id AND public.cc_eligible(i.customer_id)
 AND(p_kind='read' OR(p_kind='upsert' AND a.customer_id=i.customer_id AND a.status IN('confirmed','completed','no_show')) OR(p_kind='delete' AND(a.id IS NULL OR a.customer_id IS DISTINCT FROM i.customer_id OR a.status NOT IN('confirmed','completed','no_show')))));
$$;
CREATE OR REPLACE FUNCTION public.cc_finish(p_job uuid,p_lock uuid,p_revision bigint,p_error text DEFAULT NULL,p_retry_seconds integer DEFAULT NULL) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE j public.customer_calendar_sync_jobs;result text;BEGIN
 SELECT * INTO j FROM public.customer_calendar_sync_jobs WHERE id=p_job AND locked_by=p_lock AND status='processing' FOR UPDATE;IF j.id IS NULL THEN RETURN 'stale';END IF;
 IF NOT EXISTS(SELECT 1 FROM public.customer_calendar_integrations i JOIN public.customers c ON c.id=i.customer_id WHERE i.id=j.integration_id AND i.status<>'disconnected' AND i.bound_profile_id=c.profile_id AND public.cc_eligible(c.id)) THEN UPDATE public.customer_calendar_sync_jobs SET status='superseded',locked_by=NULL,lease_expires_at=NULL WHERE id=j.id;RETURN 'superseded';END IF;
 UPDATE public.customer_calendar_sync_jobs SET status=CASE WHEN j.revision<>p_revision OR p_error='stopped' THEN 'pending' WHEN p_error IS NULL THEN 'completed' WHEN p_retry_seconds IS NOT NULL AND j.attempts<j.max_attempts THEN 'pending' ELSE 'failed' END,attempts=CASE WHEN j.revision<>p_revision OR p_error='stopped' THEN 0 ELSE attempts END,available_at=CASE WHEN j.revision<>p_revision OR p_error='stopped' THEN now() ELSE now()+make_interval(secs=>least(86400,greatest(0,coalesce(p_retry_seconds,0)))) END,last_error_code=CASE WHEN j.revision<>p_revision THEN NULL ELSE p_error END,locked_by=NULL,lease_expires_at=NULL,completed_at=CASE WHEN p_error IS NULL AND j.revision=p_revision THEN now() ELSE NULL END WHERE id=j.id RETURNING status INTO result;RETURN result;END $$;
CREATE OR REPLACE FUNCTION public.cc_subscription(p_user uuid,p_environment text,p_id uuid,p_hash text,p_cipher text,p_version text,p_rotate boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE c uuid;s public.customer_calendar_subscriptions;BEGIN
 c:=public.cc_owner(p_user);PERFORM pg_advisory_xact_lock(hashtextextended('cc-sub:'||p_environment||':'||c,0));
 IF NOT EXISTS(SELECT 1 FROM public.customer_calendar_settings WHERE environment=p_environment AND enabled AND apple_enabled) THEN RAISE EXCEPTION 'disabled';END IF;
 SELECT * INTO s FROM public.customer_calendar_subscriptions WHERE customer_id=c AND bound_profile_id=p_user AND environment=p_environment AND active FOR UPDATE;
 IF s.id IS NOT NULL AND NOT p_rotate THEN RETURN to_jsonb(s);END IF;
 IF(SELECT count(*) FROM public.customer_calendar_subscriptions WHERE customer_id=c AND created_at>now()-interval '1 hour')>=6 THEN RAISE EXCEPTION 'rate_limited';END IF;
 UPDATE public.customer_calendar_subscriptions SET active=false,revoked_at=now(),encrypted_token=NULL,encryption_key_version=NULL,revision=revision+1 WHERE customer_id=c AND environment=p_environment AND active;
 INSERT INTO public.customer_calendar_subscriptions(id,customer_id,bound_profile_id,environment,token_hash,encrypted_token,encryption_key_version) VALUES(p_id,c,p_user,p_environment,p_hash,p_cipher,p_version) RETURNING * INTO s;RETURN to_jsonb(s);END $$;
CREATE OR REPLACE FUNCTION public.cc_revoke_subscription(p_user uuid,p_environment text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE c uuid;BEGIN
 c:=public.cc_owner(p_user);UPDATE public.customer_calendar_subscriptions SET active=false,revoked_at=now(),encrypted_token=NULL,encryption_key_version=NULL,revision=revision+1 WHERE customer_id=c AND bound_profile_id=p_user AND environment=p_environment AND active;END $$;
CREATE OR REPLACE FUNCTION public.cc_feed_owner(p_hash text,p_environment text,p_customers uuid[] DEFAULT '{}') RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE s public.customer_calendar_subscriptions;c public.customers;cfg public.customer_calendar_settings;BEGIN
 SELECT * INTO cfg FROM public.customer_calendar_settings WHERE environment=p_environment AND enabled AND apple_enabled;IF cfg.id IS NULL THEN RETURN NULL;END IF;
 SELECT * INTO s FROM public.customer_calendar_subscriptions WHERE token_hash=p_hash AND environment=p_environment AND active AND revoked_at IS NULL;
 IF s.id IS NULL OR NOT public.cc_eligible(s.customer_id) OR(p_environment<>'production' AND NOT s.customer_id=ANY(p_customers)) THEN RETURN NULL;END IF;
 SELECT * INTO c FROM public.customers WHERE id=s.customer_id AND profile_id=s.bound_profile_id;IF c.id IS NULL THEN RETURN NULL;END IF;
 UPDATE public.customer_calendar_subscriptions SET last_accessed_at=now() WHERE id=s.id;
 RETURN jsonb_build_object('customer_id',c.id,'locale',CASE WHEN c.preferred_locale='en' THEN 'en' ELSE 'de' END,'subscription_updated_at',s.updated_at,'settings_updated_at',cfg.updated_at,'revision',s.revision+cfg.epoch,'reminder_minutes',cfg.reminder_minutes);END $$;
CREATE OR REPLACE FUNCTION public.cc_prepare_account_delete(p_user uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE c record;BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_user AND role='customer') THEN RAISE EXCEPTION 'forbidden';END IF;
 FOR c IN SELECT id FROM public.customers WHERE profile_id=p_user LOOP
  PERFORM 1 FROM public.customer_calendar_integrations WHERE customer_id=c.id FOR UPDATE;
  UPDATE public.customer_calendar_integrations SET sync_enabled=false,epoch=epoch+1,status='paused' WHERE customer_id=c.id AND status<>'disconnected';
  UPDATE public.customer_calendar_subscriptions SET active=false,revoked_at=now(),encrypted_token=NULL,encryption_key_version=NULL,revision=revision+1 WHERE customer_id=c.id AND active;
 END LOOP;
 IF EXISTS(SELECT 1 FROM public.customer_calendar_sync_jobs j JOIN public.customer_calendar_integrations i ON i.id=j.integration_id JOIN public.customers owner ON owner.id=i.customer_id WHERE owner.profile_id=p_user AND j.status='processing' AND j.lease_expires_at>now()) THEN RETURN 'draining';END IF;
 RETURN 'ready';END $$;
CREATE OR REPLACE FUNCTION public.cc_admin_status(p_user uuid,p_environment text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE s public.customer_calendar_settings;BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_user AND role='admin') THEN RAISE EXCEPTION 'forbidden';END IF;
 SELECT * INTO s FROM public.customer_calendar_settings WHERE environment=p_environment;
 RETURN jsonb_build_object('settings',CASE WHEN s.id IS NULL THEN NULL ELSE jsonb_build_object('enabled',s.enabled,'googleEnabled',s.google_enabled,'appleEnabled',s.apple_enabled,'reminderMinutes',s.reminder_minutes) END,
 'googleCount',(SELECT count(*) FROM public.customer_calendar_integrations i JOIN public.customers c ON c.id=i.customer_id WHERE i.environment=p_environment AND i.status IN('connected','paused') AND i.bound_profile_id=c.profile_id AND public.cc_eligible(c.id)),
 'appleCount',(SELECT count(*) FROM public.customer_calendar_subscriptions a JOIN public.customers c ON c.id=a.customer_id WHERE a.environment=p_environment AND a.active AND a.bound_profile_id=c.profile_id AND public.cc_eligible(c.id)),
 'pending',(SELECT count(*) FROM public.customer_calendar_sync_jobs j JOIN public.customer_calendar_integrations i ON i.id=j.integration_id WHERE i.environment=p_environment AND j.status IN('pending','processing')),
 'failed',(SELECT count(*) FROM public.customer_calendar_sync_jobs j JOIN public.customer_calendar_integrations i ON i.id=j.integration_id WHERE i.environment=p_environment AND j.status='failed'));END $$;
-- Existing profiles/appointments/business rules and their RLS remain unchanged.
-- All privileged functions are service-role only. Internal trigger/queue helpers are not RPC grants.
DO $$ DECLARE f record;BEGIN
 FOR f IN SELECT p.oid::regprocedure signature,p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname LIKE 'cc\_%' ESCAPE '\' LOOP
 EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated',f.signature);
 IF f.proname NOT IN('cc_enqueue','cc_appointment_changed','cc_display_changed','cc_touch') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role',f.signature);END IF;
 END LOOP;END $$;
COMMIT;
