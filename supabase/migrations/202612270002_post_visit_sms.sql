begin;
alter table public.sms_settings add column thank_you boolean not null default false,add column review_url text not null default '';
alter table public.sms_queue drop constraint sms_queue_kind_check,add check(kind in ('confirmation','reminder','rescheduled','cancelled','thank_you'));
alter function public.sms_save_settings(jsonb,text,text) rename to sms_save_settings_original;
create function public.sms_save_settings(p_values jsonb,p_environment text,p_mode text) returns void language plpgsql security definer set search_path='' as $$
begin
 if coalesce(p_values->>'review_url','')<>'' and (p_values->>'review_url') !~ '^https://(g\.page|search\.google\.com|maps\.google\.com|www\.google\.com|google\.com|maps\.app\.goo\.gl)/' then raise exception 'invalid review URL';end if;
 perform public.sms_save_settings_original(p_values,p_environment,p_mode);
 update public.sms_settings set thank_you=coalesce((p_values->>'thank_you')::boolean,thank_you),review_url=coalesce(p_values->>'review_url',review_url) where singleton;
end $$;
create function public.sms_request_thank_you(p_id uuid,p_actor uuid) returns void language plpgsql security definer set search_path='' as $$
declare a public.appointments; s public.sms_settings; locale text;
begin
 if not exists(select from public.profiles where id=p_actor and role='admin') then raise exception 'forbidden';end if;
 select * into a from public.appointments where id=p_id for update;
 if not found then return;end if;
 select * into s from public.sms_settings where singleton;
 if a.status<>'completed' or not s.enabled or not s.thank_you or s.review_url='' or not public.sms_has_consent(a.id) then return;end if;
 select coalesce(c.preferred_locale,a.booking_locale,'de') into locale from public.customers c where c.id=a.customer_id;
 insert into public.sms_queue(appointment_id,customer_id,kind,locale,environment,delivery_mode,revision,appointment_start,scheduled_at,idempotency_key,created_by)
 values(a.id,a.customer_id,'thank_you',case when coalesce(locale,a.booking_locale)='en' then 'en' else 'de' end,s.environment,s.delivery_mode,a.sms_revision,a.start_at,now(),'thank_you:'||a.id,p_actor)
 on conflict(idempotency_key) do nothing;
end $$;
alter function public.sms_current(uuid,uuid) rename to sms_current_series;
create function public.sms_current(p_id uuid,p_claim uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare q public.sms_queue; a public.appointments; s public.sms_settings; locale text; result jsonb;
begin
 select * into q from public.sms_queue where id=p_id;
 if q.is_test then return public.sms_current_series(p_id,p_claim);end if;
 if q.kind<>'thank_you' then
 result:=public.sms_current_series(p_id,p_claim);
 if result is null then return null;end if;
 if q.is_test then return result;end if;
 select c.preferred_locale into locale from public.customers c where c.id=q.customer_id;
 if locale not in ('de','en') or locale is null then select booking_locale into locale from public.appointments where id=q.appointment_id;end if;
 return jsonb_set(result,'{locale}',to_jsonb(case when locale='en' then 'en' else 'de' end));
 end if;
 select * into a from public.appointments where id=q.appointment_id;
 select * into s from public.sms_settings where singleton;
 if q.status<>'PROCESSING' or q.claim_token is distinct from p_claim or q.lease_until<=now() or q.created_at<now()-interval '24 hours'
 or a.status<>'completed' or a.sms_revision<>q.revision or not s.enabled or not s.thank_you or s.review_url='' or not public.sms_has_consent(a.id)
 or q.environment<>s.environment or q.delivery_mode<>s.delivery_mode or q.created_at<s.activated_at then return null;end if;
 select coalesce(c.preferred_locale,a.booking_locale,'de') into locale from public.customers c where c.id=a.customer_id;
 return jsonb_build_object('phone',public.sms_recipient(a),'start',a.start_at,'locale',coalesce(locale,a.booking_locale,'de'));
end $$;
revoke all on function public.sms_save_settings(jsonb,text,text),public.sms_request_thank_you(uuid,uuid),public.sms_current(uuid,uuid) from public,anon,authenticated;
grant execute on function public.sms_save_settings(jsonb,text,text),public.sms_request_thank_you(uuid,uuid),public.sms_current(uuid,uuid) to service_role;
notify pgrst,'reload schema';
commit;
