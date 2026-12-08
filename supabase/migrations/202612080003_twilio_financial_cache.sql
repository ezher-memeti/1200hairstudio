-- OPERATOR-APPLIED ONLY. Normalized aggregate financial cache, no credentials/phones.
begin;
create table public.twilio_financial_cache(
 scope text not null,cache_key text not null,payload jsonb,fetched_at timestamptz,expires_at timestamptz,
 lease_token uuid,lease_until timestamptz,last_error text,
 primary key(scope,cache_key),check(length(scope)=64),check(length(cache_key)<200)
);
create index twilio_financial_expiry on public.twilio_financial_cache(expires_at);
alter table public.twilio_financial_cache enable row level security;
revoke all on public.twilio_financial_cache from public,anon,authenticated;
grant all on public.twilio_financial_cache to service_role;
create function public.twilio_finance_claim(p_scope text,p_key text,p_force boolean default false) returns uuid language plpgsql security definer set search_path='' as $$
declare r public.twilio_financial_cache%rowtype;token uuid;
begin
 delete from public.twilio_financial_cache where (scope,cache_key) in (select scope,cache_key from public.twilio_financial_cache where expires_at<now()-interval '45 days' and (lease_until is null or lease_until<now()) limit 100);
 insert into public.twilio_financial_cache(scope,cache_key) values(p_scope,p_key) on conflict do nothing;
 select * into r from public.twilio_financial_cache where scope=p_scope and cache_key=p_key for update;
 if (r.last_error is not null and r.expires_at>now()) or r.lease_until>now() or (r.expires_at>now() and not p_force) or (p_force and r.fetched_at>now()-interval '60 seconds') then return null;end if;
 token:=gen_random_uuid();update public.twilio_financial_cache set lease_token=token,lease_until=now()+interval '90 seconds' where scope=p_scope and cache_key=p_key;return token;
end $$;
create function public.twilio_finance_finish(p_scope text,p_key text,p_token uuid,p_payload jsonb,p_ttl integer,p_error text default null) returns void language plpgsql security definer set search_path='' as $$
begin
 if p_ttl not between 30 and 86400 or(p_error is not null and p_error !~ '^financial_[a-z_]{1,60}$') then raise exception 'invalid_cache_result';end if;
 update public.twilio_financial_cache set payload=coalesce(p_payload,payload),fetched_at=case when p_payload is not null then now() else fetched_at end,
 expires_at=now()+make_interval(secs=>p_ttl),last_error=p_error,lease_token=null,lease_until=null
 where scope=p_scope and cache_key=p_key and lease_token=p_token;
end $$;
revoke all on function public.twilio_finance_claim(text,text,boolean) from public,anon,authenticated;
revoke all on function public.twilio_finance_finish(text,text,uuid,jsonb,integer,text) from public,anon,authenticated;
grant execute on function public.twilio_finance_claim(text,text,boolean) to service_role;
grant execute on function public.twilio_finance_finish(text,text,uuid,jsonb,integer,text) to service_role;
create function public.twilio_finance_operations(p_start timestamptz,p_end timestamptz,p_environment text) returns jsonb language sql stable security definer set search_path='' as $$
 with selected as(select * from public.sms_queue where environment=p_environment and created_at>=p_start and created_at<p_end),live as(select * from selected where delivery_mode='live' and not is_test),costs as(select price_currency,sum(actual_price)::text cost,case when bool_and(coalesce(actual_segments,0)>0) then sum(actual_segments)::text else null end segments from live where actual_price is not null and price_currency is not null group by price_currency)
 select jsonb_build_object('live',(select count(*) from live where provider_sid is not null),'delivered',(select count(*) from live where status='DELIVERED'),'failed',(select count(*) from live where status in('FAILED','UNDELIVERED')),'pending',(select count(*) from live where status in('PENDING','PROCESSING','QUEUED','SENT','DELIVERY_UNKNOWN')),'segments',(select coalesce(sum(actual_segments),0) from live),'estimatedSegments',(select coalesce(sum(estimated_segments),0) from live),'unpriced',(select count(*) from live where provider_sid is not null and actual_price is null),'tests',(select count(*) from selected where is_test and delivery_mode='live'),'simulated',(select count(*) from selected where delivery_mode<>'live'),'costs',coalesce((select jsonb_object_agg(price_currency,cost) from costs),'{}'::jsonb),'pricedSegments',coalesce((select jsonb_object_agg(price_currency,segments) from costs),'{}'::jsonb))
$$;
revoke all on function public.twilio_finance_operations(timestamptz,timestamptz,text) from public,anon,authenticated;
grant execute on function public.twilio_finance_operations(timestamptz,timestamptz,text) to service_role;
notify pgrst,'reload schema';
commit;
