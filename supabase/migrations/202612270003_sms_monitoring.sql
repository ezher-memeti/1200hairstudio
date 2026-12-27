begin;
alter table public.sms_queue add column message_redacted text,add column delivery_timeline jsonb not null default '[]';
create index sms_monitor_environment on public.sms_queue(environment,created_at desc,id desc);
create index sms_monitor_customer on public.sms_queue(customer_id,created_at desc,id desc);
create function public.sms_delivery_audit() returns trigger language plpgsql set search_path='' as $$
begin
 if (new.status,new.attempts,new.provider_error,new.actual_segments,new.actual_price) is distinct from (old.status,old.attempts,old.provider_error,old.actual_segments,old.actual_price) then
 new.delivery_timeline:=new.delivery_timeline||jsonb_build_array(jsonb_build_object('at',now(),'status',new.status,'attempt',new.attempts,'error',new.provider_error,'segments',new.actual_segments,'price',new.actual_price));
 end if;return new;
end $$;
create trigger sms_delivery_audit before update on public.sms_queue for each row execute function public.sms_delivery_audit();
alter function public.sms_dispatch_with_preference(uuid,uuid,text,integer,text) rename to sms_dispatch_preference_before_monitor;
create function public.sms_dispatch_with_preference(p_id uuid,p_claim uuid,p_phone text,p_segments integer,p_hash text,p_message text default null,p_locale text default null) returns text
language plpgsql security definer set search_path='' as $$
declare result text;
begin
 result:=public.sms_dispatch_preference_before_monitor(p_id,p_claim,p_phone,p_segments,p_hash);
 if result='authorized' then
 update public.sms_queue set locale=case when p_locale in ('en','de') then p_locale else locale end,message_redacted=left(regexp_replace(p_message,'https?://[^[:space:]]+','[link hidden]','g'),1600) where id=p_id;
 end if;return result;
end $$;
create view public.sms_monitor_rows with(security_invoker=true) as
select q.id,q.appointment_id,q.customer_id,q.recurring_booking_id,q.kind,q.locale,q.status,q.environment,q.delivery_mode,q.is_test,
 coalesce(c.full_name,a.customer_name,a.guest_name,'Guest') customer_name,coalesce(c.is_registered,false) is_registered,
 coalesce(q.phone,public.sms_phone_key(case when c.is_registered then c.phone else coalesce(a.customer_phone,a.guest_phone,c.phone) end)) phone,q.created_by,coalesce(actor_customer.full_name,case when q.created_by is null then 'System' else 'Admin' end) actor_name,
 a.start_at,q.created_at,q.scheduled_at,q.dispatch_at,q.processed_at,q.sent_at,q.delivered_at,q.attempts,q.max_attempts,q.provider_sid,q.provider_error,
 q.estimated_segments,q.actual_segments,q.actual_price,q.price_currency,q.series_summary,q.message_redacted,q.delivery_timeline,
 (q.status='FAILED' and q.dispatch_at is null and q.provider_sid is null and not q.is_test and q.attempts<6
 and (q.kind='reminder' or q.created_at>now()-interval '24 hours') and q.provider_error in ('management_lookup_failed','management_binding_failed','management_claim_changed')) can_retry
from public.sms_queue q left join public.appointments a on a.id=q.appointment_id
left join public.customers c on c.id=q.customer_id left join public.customers actor_customer on actor_customer.profile_id=q.created_by;
revoke all on public.sms_monitor_rows from public,anon,authenticated;
grant select on public.sms_monitor_rows to service_role;
create function public.sms_monitor(p_environment text,p_filters jsonb,p_page integer default 1,p_size integer default 20) returns jsonb
language sql stable security definer set search_path='' as $$
with filtered as materialized (
 select r.id,r.appointment_id,r.customer_id,r.recurring_booking_id,r.kind,r.locale,r.status,r.environment,r.delivery_mode,r.is_test,
 r.customer_name,r.is_registered,r.phone,r.created_by,r.actor_name,r.start_at,r.created_at,r.scheduled_at,r.dispatch_at,r.processed_at,r.sent_at,r.delivered_at,
 r.attempts,r.max_attempts,r.provider_error,r.estimated_segments,r.actual_segments,r.actual_price,r.price_currency,r.series_summary,r.can_retry
 from public.sms_monitor_rows r where r.environment=p_environment
 and (coalesce(p_filters->>'customer','')='' or r.customer_id::text=p_filters->>'customer')
 and (coalesce(p_filters->>'status','')='' or r.status=p_filters->>'status' or (p_filters->>'status'='PROBLEMS' and r.status in ('FAILED','UNDELIVERED')))
 and (coalesce(p_filters->>'kind','')='' or (p_filters->>'kind'='series' and r.series_summary is not null) or (p_filters->>'kind'='thank_you' and r.kind='thank_you') or (r.kind=p_filters->>'kind' and r.series_summary is null))
 and (coalesce(p_filters->>'language','')='' or r.locale=p_filters->>'language')
 and (coalesce(p_filters->>'from','')='' or r.created_at>=((p_filters->>'from')::date::timestamp at time zone 'Europe/Zurich'))
 and (coalesce(p_filters->>'to','')='' or r.created_at<(((p_filters->>'to')::date+1)::timestamp at time zone 'Europe/Zurich'))
 and (coalesce(p_filters->>'search','')='' or strpos(lower(r.customer_name),lower(p_filters->>'search'))>0 or
 regexp_replace(coalesce(r.phone,''),'[^0-9]','','g') like '%'||nullif(regexp_replace(coalesce(public.sms_phone_key(p_filters->>'search'),p_filters->>'search'),'[^0-9]','','g'),'')||'%'
 or r.id::text=p_filters->>'search' or r.appointment_id::text=p_filters->>'search')
), page as (select * from filtered order by created_at desc,id desc limit greatest(1,least(p_size,50)) offset greatest(0,p_page-1)*greatest(1,least(p_size,50))),
costs as (select price_currency,sum(actual_price) total from filtered where actual_price is not null and price_currency is not null group by price_currency)
select jsonb_build_object('items',coalesce((select jsonb_agg(to_jsonb(page)) from page),'[]'),'count',(select count(*) from filtered),
 'summary',(select jsonb_build_object('sent',count(*) filter(where status in ('SENT','DELIVERED','UNDELIVERED')),'delivered',count(*) filter(where status='DELIVERED'),
 'failed',count(*) filter(where status='FAILED'),'undelivered',count(*) filter(where status='UNDELIVERED'),'pending',count(*) filter(where status in ('PENDING','PROCESSING','QUEUED')),
 'skipped',count(*) filter(where status='SKIPPED'),'estimatedSegments',coalesce(sum(estimated_segments),0),'actualSegments',coalesce(sum(actual_segments),0),
 'unknownSegments',count(*) filter(where dispatch_at is not null and actual_segments is null),'unknownCosts',count(*) filter(where dispatch_at is not null and actual_price is null),
 'costs',coalesce((select jsonb_object_agg(price_currency,total) from costs),'{}')) from filtered))
$$;
create function public.sms_monitor_detail(p_id uuid,p_environment text) returns jsonb language sql stable security definer set search_path='' as $$
 select to_jsonb(r) from public.sms_monitor_rows r where id=p_id and environment=p_environment
$$;
create function public.sms_monitor_retry(p_id uuid,p_actor uuid,p_environment text) returns boolean language plpgsql security definer set search_path='' as $$
declare q public.sms_queue; token uuid:=gen_random_uuid(); eligible jsonb;
begin
 if not exists(select from public.profiles where id=p_actor and role='admin') then raise exception 'forbidden';end if;
 select * into q from public.sms_queue where id=p_id and environment=p_environment for update;
 if not found or (select can_retry from public.sms_monitor_rows where id=p_id) is not true then return false;end if;
 if exists(select from public.sms_queue other where other.id<>q.id and not other.is_test and other.kind=q.kind and other.revision=q.revision
 and (other.appointment_id=q.appointment_id or (q.recurring_booking_id is not null and other.recurring_booking_id=q.recurring_booking_id))
 and (other.dispatch_at is not null or other.provider_sid is not null or other.status in ('PENDING','PROCESSING','DELIVERY_UNKNOWN'))) then return false;end if;
 update public.sms_queue set status='PROCESSING',claim_token=token,lease_until=now()+interval '1 minute' where id=p_id;
 eligible:=public.sms_current(p_id,token);
 update public.sms_queue set status=case when eligible is null then 'FAILED' else 'PENDING' end,claim_token=null,lease_until=null,
 available_at=now(),max_attempts=case when eligible is not null then greatest(max_attempts,least(6,attempts+1)) else max_attempts end,updated_at=now(),delivery_timeline=delivery_timeline||jsonb_build_array(jsonb_build_object('at',now(),'action','manual_retry','actor',p_actor,'eligible',eligible is not null)) where id=p_id;
 return eligible is not null;
end $$;
revoke all on function public.sms_delivery_audit(),public.sms_dispatch_with_preference(uuid,uuid,text,integer,text,text,text),public.sms_monitor(text,jsonb,integer,integer),public.sms_monitor_detail(uuid,text),public.sms_monitor_retry(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.sms_dispatch_with_preference(uuid,uuid,text,integer,text,text,text),public.sms_monitor(text,jsonb,integer,integer),public.sms_monitor_detail(uuid,text),public.sms_monitor_retry(uuid,uuid,text) to service_role;
CREATE OR REPLACE FUNCTION public.sms_claim_pricing(p_environment text) RETURNS TABLE(id uuid,provider_sid text,pricing_claim uuid)
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 RETURN QUERY WITH due AS(
 SELECT q.id FROM public.sms_queue q JOIN public.sms_settings s ON s.singleton
 WHERE s.enabled AND s.environment=p_environment AND s.delivery_mode='live' AND q.environment=s.environment AND q.delivery_mode='live'
 AND q.created_at>=s.activated_at AND q.created_at>now()-interval '7 days' AND q.provider_sid ~ '^SM[0-9a-fA-F]{32}$'
 AND q.dispatch_at IS NOT NULL AND (q.actual_price IS NULL OR q.actual_segments IS NULL OR q.status IN ('QUEUED','SENT')) AND q.pricing_next_attempt_at<=now()
 AND(q.pricing_lease_until IS NULL OR q.pricing_lease_until<now())
 ORDER BY q.pricing_next_attempt_at,q.id LIMIT 4 FOR UPDATE OF q SKIP LOCKED)
 UPDATE public.sms_queue q SET pricing_claim=gen_random_uuid(),pricing_lease_until=now()+interval '2 minutes',
 pricing_attempts=q.pricing_attempts+1,
 pricing_next_attempt_at=now()+make_interval(secs=>least(86400,300*(2^least(q.pricing_attempts,9))::integer))
 FROM due WHERE q.id=due.id RETURNING q.id,q.provider_sid,q.pricing_claim;
END $$;

notify pgrst,'reload schema';
commit;
