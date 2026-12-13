-- OPERATOR ONLY. Requires 202612130002. No appointments/events/mappings are rewritten.
BEGIN;
ALTER TABLE public.google_calendar_integrations ADD COLUMN incremental_epoch bigint,ADD COLUMN incremental_token uuid,ADD COLUMN incremental_until timestamptz,ADD COLUMN last_incremental_at timestamptz;
ALTER TABLE public.customer_calendar_integrations ADD COLUMN incremental_epoch bigint,ADD COLUMN incremental_token uuid,ADD COLUMN incremental_until timestamptz,ADD COLUMN last_incremental_at timestamptz;
CREATE FUNCTION public.calendar_sync_access(p_kind text,p_id uuid,p_environment text,p_user uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE i jsonb;
BEGIN
 IF p_kind='admin' THEN
  SELECT to_jsonb(g) INTO i FROM public.google_calendar_integrations g WHERE g.id=p_id AND g.environment=p_environment;
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_user AND role='admin') THEN RAISE EXCEPTION 'forbidden';END IF;
 ELSIF p_kind='customer' THEN
  SELECT to_jsonb(g) INTO i FROM public.customer_calendar_integrations g WHERE g.id=p_id AND g.environment=p_environment AND g.customer_id=public.cc_owner(p_user) AND g.bound_profile_id=p_user;
  IF NOT EXISTS(SELECT 1 FROM public.customer_calendar_settings WHERE environment=p_environment AND enabled AND google_enabled) THEN RAISE EXCEPTION 'disabled';END IF;
 ELSE RAISE EXCEPTION 'forbidden';END IF;
 IF i IS NULL OR i->>'status'<>'connected' OR NOT (i->>'sync_enabled')::boolean OR i->>'google_calendar_id' IS NULL THEN RAISE EXCEPTION 'paused';END IF;
 RETURN i;
END $$;
CREATE FUNCTION public.calendar_sync_begin(p_kind text,p_id uuid,p_environment text,p_user uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE i jsonb;t text;token uuid;pending integer;failed integer;
BEGIN
 t:=CASE p_kind WHEN 'admin' THEN 'google_calendar_integrations' WHEN 'customer' THEN 'customer_calendar_integrations' ELSE NULL END;
 IF t IS NULL THEN RAISE EXCEPTION 'forbidden';END IF;
 EXECUTE format('SELECT to_jsonb(g) FROM public.%I g WHERE id=$1 FOR UPDATE',t) INTO i USING p_id;
 i:=public.calendar_sync_access(p_kind,p_id,p_environment,p_user);
 IF (i->>'incremental_epoch')::bigint=(i->>'epoch')::bigint AND ((i->>'incremental_until')::timestamptz>now() OR (i->>'last_incremental_at')::timestamptz>now()-interval '30 seconds') THEN
 EXECUTE format('SELECT count(*)::integer FROM public.%I WHERE integration_id=$1 AND status IN(''pending'',''processing'')',CASE p_kind WHEN 'admin' THEN 'google_calendar_sync_jobs' ELSE 'customer_calendar_sync_jobs' END) INTO pending USING p_id;
 EXECUTE format('SELECT count(*)::integer FROM public.%I WHERE integration_id=$1 AND status=''failed''',CASE p_kind WHEN 'admin' THEN 'google_calendar_sync_jobs' ELSE 'customer_calendar_sync_jobs' END) INTO failed USING p_id;
 RETURN jsonb_build_object('failed',failed,'coalesced',true,'pending',pending,'checking',coalesce((i->>'incremental_until')::timestamptz>now(),false));END IF;
 IF (i->>'action_window')::timestamptz>now()-interval '1 minute' AND (i->>'action_count')::integer>=10 THEN RAISE EXCEPTION 'rate_limited';END IF;
 token:=gen_random_uuid();
 EXECUTE format('UPDATE public.%I SET incremental_epoch=epoch,incremental_token=$2,incremental_until=now()+interval ''60 seconds'',action_count=CASE WHEN action_window>now()-interval ''1 minute'' THEN action_count+1 ELSE 1 END,action_window=CASE WHEN action_window>now()-interval ''1 minute'' THEN action_window ELSE now() END WHERE id=$1',t) USING p_id,token;
 RETURN jsonb_build_object('coalesced',false,'token',token,'epoch',(i->>'epoch')::bigint);
END $$;
CREATE FUNCTION public.calendar_sync_snapshot(p_kind text,p_id uuid,p_environment text,p_user uuid,p_token uuid,p_epoch bigint,p_cursor uuid DEFAULT NULL,p_test_ids uuid[] DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE i jsonb;prefix text;result jsonb;
BEGIN
 i:=public.calendar_sync_access(p_kind,p_id,p_environment,p_user);
 IF p_token IS NULL OR p_epoch IS NULL OR i->>'incremental_token' IS DISTINCT FROM p_token::text OR coalesce((i->>'incremental_until')::timestamptz<=now(),true) OR (i->>'epoch')::bigint<>p_epoch THEN RAISE EXCEPTION 'stale_connection';END IF;
 prefix:=CASE p_kind WHEN 'admin' THEN 'google_calendar' ELSE 'customer_calendar' END;
 EXECUTE format($q$
 WITH ids AS(
 SELECT a.id FROM public.appointments a WHERE a.status IN('confirmed','completed','no_show') AND a.start_at>=date_trunc('day',now() AT TIME ZONE 'Europe/Zurich') AT TIME ZONE 'Europe/Zurich' AND ($2::uuid IS NULL OR a.customer_id=$2)
 UNION SELECT m.appointment_id FROM public.%1$I m WHERE m.integration_id=$1 AND m.sync_status<>'deleted'
 UNION SELECT j.appointment_id FROM public.%2$I j WHERE j.integration_id=$1 AND j.status='failed'
 ), page AS(SELECT id FROM ids WHERE ($3::uuid IS NULL OR id>$3) AND ($4='production' OR id=ANY($5)) ORDER BY id LIMIT 200)
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,
 'appointment',CASE WHEN a.id IS NULL THEN NULL ELSE jsonb_build_object('id',a.id,'customer_id',a.customer_id,'service_id',a.service_id,'start_at',a.start_at,'end_at',a.end_at,'status',a.status,'customer_name',a.customer_name,'guest_name',a.guest_name,'booking_reference',a.booking_reference,'created_at',a.created_at,'updated_at',a.updated_at) END,
 'service',jsonb_build_object('name',s.name,'name_de',s.name_de),
 'customer',jsonb_build_object('full_name',c.full_name,'preferred_locale',c.preferred_locale),
 'mapping',to_jsonb(m),'job',CASE WHEN j.id IS NULL THEN NULL ELSE jsonb_build_object('status',j.status,'error',j.last_error_code) END) ORDER BY x.id),'[]'::jsonb)
 FROM page x LEFT JOIN public.appointments a ON a.id=x.id LEFT JOIN public.services s ON s.id=a.service_id LEFT JOIN public.customers c ON c.id=a.customer_id
 LEFT JOIN public.%1$I m ON m.appointment_id=x.id AND m.integration_id=$1
 LEFT JOIN public.%2$I j ON j.appointment_id=x.id AND j.integration_id=$1
 $q$,prefix||'_event_mappings',prefix||'_sync_jobs') INTO result USING p_id,CASE WHEN p_kind='customer' THEN (i->>'customer_id')::uuid ELSE NULL END,p_cursor,p_environment,p_test_ids;
 RETURN result;
END $$;
CREATE FUNCTION public.calendar_sync_apply(p_kind text,p_id uuid,p_environment text,p_user uuid,p_token uuid,p_epoch bigint,p_items jsonb DEFAULT '[]',p_finish boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE i jsonb;t text;prefix text;item jsonb;m jsonb;j jsonb;queued integer:=0;pending integer;failed integer;ready boolean;
BEGIN
 t:=CASE p_kind WHEN 'admin' THEN 'google_calendar_integrations' WHEN 'customer' THEN 'customer_calendar_integrations' ELSE NULL END;
 IF t IS NULL OR p_items IS NULL OR jsonb_typeof(p_items)<>'array' OR jsonb_array_length(p_items)>200 THEN RAISE EXCEPTION 'invalid_request';END IF;
 EXECUTE format('SELECT to_jsonb(g) FROM public.%I g WHERE id=$1 FOR UPDATE',t) INTO i USING p_id;
 i:=public.calendar_sync_access(p_kind,p_id,p_environment,p_user);
 IF p_token IS NULL OR p_epoch IS NULL OR i->>'incremental_token' IS DISTINCT FROM p_token::text OR coalesce((i->>'incremental_until')::timestamptz<=now(),true) OR (i->>'epoch')::bigint<>p_epoch THEN RAISE EXCEPTION 'stale_connection';END IF;
 prefix:=CASE p_kind WHEN 'admin' THEN 'google_calendar' ELSE 'customer_calendar' END;
 FOR item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
  -- Snapshot compare-and-set: never invalidate an in-flight/newer result or reset backoff.
  EXECUTE format('SELECT to_jsonb(j) FROM public.%I j WHERE integration_id=$1 AND appointment_id=$2 FOR UPDATE',prefix||'_sync_jobs') INTO j USING p_id,(item->>'id')::uuid;
  IF j->>'status' IN('pending','processing') THEN CONTINUE;END IF;
  IF j->>'status'='failed' AND coalesce(j->>'last_error_code','') NOT IN('network','provider','rate_limited','conflict','lease_expired','stopped') THEN CONTINUE;END IF;
  EXECUTE format('SELECT to_jsonb(m) FROM public.%I m WHERE integration_id=$1 AND appointment_id=$2',prefix||'_event_mappings') INTO m USING p_id,(item->>'id')::uuid;
  IF m->>'last_synced_payload_hash' IS DISTINCT FROM item->>'observedHash' OR m->>'sync_status' IS DISTINCT FROM item->>'observedStatus' OR m->>'google_calendar_id' IS DISTINCT FROM item->>'observedCalendar' THEN CONTINUE;END IF;
  IF item->>'operation'='delete' THEN
   IF m IS NULL OR m->>'sync_status'='deleted' THEN CONTINUE;END IF;
  ELSIF item->>'operation'='reconcile' THEN
   IF m->>'sync_status'='synced' AND m->>'google_calendar_id'=i->>'google_calendar_id' AND m->>'last_synced_payload_hash'=item->>'desiredHash' AND j->>'status' IS DISTINCT FROM 'failed' THEN CONTINUE;END IF;
  ELSE RAISE EXCEPTION 'invalid_request';END IF;
  IF p_kind='admin' THEN PERFORM public.gc_enqueue(p_id,(item->>'id')::uuid,item->>'operation');
  ELSE PERFORM public.cc_enqueue(p_id,(item->>'id')::uuid,item->>'operation');END IF;
  -- Eligible failed jobs need an external read even if a former hash matches.
  IF j->>'status'='failed' THEN EXECUTE format('UPDATE public.%I SET verify_external=true WHERE integration_id=$1 AND appointment_id=$2',prefix||'_sync_jobs') USING p_id,(item->>'id')::uuid;END IF;
  queued:=queued+1;
 END LOOP;
 EXECUTE format('SELECT count(*)::integer,coalesce(bool_or((status=''pending'' AND available_at<=now() AND attempts<max_attempts) OR (status=''processing'' AND lease_expires_at<now())),false) FROM public.%I WHERE integration_id=$1 AND status IN(''pending'',''processing'')',prefix||'_sync_jobs') INTO pending,ready USING p_id;
 EXECUTE format('SELECT count(*)::integer FROM public.%I WHERE integration_id=$1 AND status=''failed''',prefix||'_sync_jobs') INTO failed USING p_id;
 IF p_finish THEN
  EXECUTE format('UPDATE public.%I SET last_incremental_at=now(),incremental_until=NULL,incremental_token=NULL WHERE id=$1',t) USING p_id;
  IF ready THEN PERFORM public.calendar_request_wake(p_kind);END IF;
 END IF;
 RETURN jsonb_build_object('queued',queued,'pending',pending,'failed',failed);
END $$;
-- Customer daily consistency scans must bypass event-driven payload-hash shortcuts.
CREATE OR REPLACE FUNCTION public.cc_scan_one(p_id uuid,p_environment text,p_test_ids uuid[] DEFAULT '{}',p_force boolean DEFAULT false) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ DECLARE i public.customer_calendar_integrations;a record;n integer:=0;last_id uuid;BEGIN
 SELECT * INTO i FROM public.customer_calendar_integrations WHERE id=p_id AND environment=p_environment FOR UPDATE;
 IF i.id IS NULL OR NOT i.sync_enabled OR i.status<>'connected' OR i.bound_profile_id IS DISTINCT FROM(SELECT profile_id FROM public.customers WHERE id=i.customer_id) OR NOT public.cc_eligible(i.customer_id) OR NOT EXISTS(SELECT 1 FROM public.customer_calendar_settings WHERE environment=p_environment AND enabled AND google_enabled) THEN RETURN 0;END IF;
 IF NOT p_force AND i.scan_cursor IS NULL AND i.last_scan_at>now()-make_interval(secs=>i.reconcile_interval_seconds) THEN RETURN 0;END IF;
 FOR a IN SELECT x.id FROM(SELECT p.id FROM public.appointments p WHERE p.customer_id=i.customer_id AND p.status IN('confirmed','completed','no_show') AND p.start_at>=date_trunc('day',now() AT TIME ZONE 'Europe/Zurich') AT TIME ZONE 'Europe/Zurich'
 UNION SELECT m.appointment_id FROM public.customer_calendar_event_mappings m LEFT JOIN public.appointments p ON p.id=m.appointment_id WHERE m.integration_id=i.id AND m.sync_status<>'deleted' AND(p.id IS NULL OR p.customer_id IS DISTINCT FROM i.customer_id OR p.status NOT IN('confirmed','completed','no_show') OR p.start_at>=date_trunc('day',now() AT TIME ZONE 'Europe/Zurich') AT TIME ZONE 'Europe/Zurich'))x
 WHERE(p_environment='production' OR x.id=ANY(p_test_ids)) AND(i.scan_cursor IS NULL OR x.id>i.scan_cursor) AND NOT EXISTS(SELECT 1 FROM public.customer_calendar_sync_jobs j WHERE j.integration_id=i.id AND j.appointment_id=x.id AND j.status IN('pending','processing','failed')) ORDER BY x.id LIMIT 200 LOOP
 PERFORM public.cc_enqueue(i.id,a.id);
 UPDATE public.customer_calendar_sync_jobs SET verify_external=true WHERE integration_id=i.id AND appointment_id=a.id;n:=n+1;last_id:=a.id;END LOOP;
 UPDATE public.customer_calendar_integrations SET scan_cursor=CASE WHEN n=200 THEN last_id ELSE NULL END,last_scan_at=CASE WHEN n<200 THEN now() ELSE last_scan_at END WHERE id=i.id;RETURN n;END $$;
REVOKE ALL ON FUNCTION public.calendar_sync_access(text,uuid,text,uuid),public.calendar_sync_begin(text,uuid,text,uuid),public.calendar_sync_snapshot(text,uuid,text,uuid,uuid,bigint,uuid,uuid[]),public.calendar_sync_apply(text,uuid,text,uuid,uuid,bigint,jsonb,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.calendar_sync_begin(text,uuid,text,uuid),public.calendar_sync_snapshot(text,uuid,text,uuid,uuid,bigint,uuid,uuid[]),public.calendar_sync_apply(text,uuid,text,uuid,uuid,bigint,jsonb,boolean) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
