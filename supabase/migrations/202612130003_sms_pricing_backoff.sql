-- OPERATOR ONLY. Independent provider-price retry clock; never requeues/resends SMS.
BEGIN;
ALTER TABLE public.sms_queue
 ADD COLUMN pricing_attempts integer NOT NULL DEFAULT 0 CHECK(pricing_attempts>=0),
 ADD COLUMN pricing_next_attempt_at timestamptz NOT NULL DEFAULT now(),
 ADD COLUMN pricing_claim uuid,
 ADD COLUMN pricing_lease_until timestamptz,
 ADD COLUMN pricing_error text CHECK(pricing_error IN('missing_price','provider_failure'));
CREATE INDEX sms_pricing_due ON public.sms_queue(environment,pricing_next_attempt_at)
 WHERE delivery_mode='live' AND provider_sid IS NOT NULL AND actual_price IS NULL;
CREATE FUNCTION public.sms_claim_pricing(p_environment text) RETURNS TABLE(id uuid,provider_sid text,pricing_claim uuid)
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 RETURN QUERY WITH due AS(
 SELECT q.id FROM public.sms_queue q JOIN public.sms_settings s ON s.singleton
 WHERE s.enabled AND s.environment=p_environment AND s.delivery_mode='live' AND q.environment=s.environment AND q.delivery_mode='live'
 AND q.created_at>=s.activated_at AND q.created_at>now()-interval '7 days' AND q.provider_sid ~ '^SM[0-9a-fA-F]{32}$'
 AND q.dispatch_at IS NOT NULL AND q.actual_price IS NULL AND q.pricing_next_attempt_at<=now()
 AND(q.pricing_lease_until IS NULL OR q.pricing_lease_until<now())
 ORDER BY q.pricing_next_attempt_at,q.id LIMIT 4 FOR UPDATE OF q SKIP LOCKED)
 UPDATE public.sms_queue q SET pricing_claim=gen_random_uuid(),pricing_lease_until=now()+interval '2 minutes',
 pricing_attempts=q.pricing_attempts+1,
 pricing_next_attempt_at=now()+make_interval(secs=>least(86400,300*(2^least(q.pricing_attempts,9))::integer))
 FROM due WHERE q.id=due.id RETURNING q.id,q.provider_sid,q.pricing_claim;
END $$;
CREATE FUNCTION public.sms_finish_pricing(p_id uuid,p_claim uuid,p_error text DEFAULT NULL) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF p_error IS NOT NULL AND p_error NOT IN('missing_price','provider_failure') THEN RAISE EXCEPTION 'invalid_error';END IF;
 UPDATE public.sms_queue SET pricing_claim=NULL,pricing_lease_until=NULL,pricing_error=p_error WHERE id=p_id AND pricing_claim=p_claim;
END $$;
REVOKE ALL ON FUNCTION public.sms_claim_pricing(text),public.sms_finish_pricing(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.sms_claim_pricing(text),public.sms_finish_pricing(uuid,uuid,text) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
