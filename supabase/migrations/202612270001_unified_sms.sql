begin;
create function public.sms_managed_preference(p_id uuid,p_enabled boolean) returns boolean
language sql security definer set search_path='' as $$
 select public.sms_apply_preference(a.customer_id,public.sms_recipient(a),p_enabled) from public.appointments a where a.id=p_id
$$;
revoke all on function public.sms_managed_preference(uuid,boolean) from public,anon,authenticated;
grant execute on function public.sms_managed_preference(uuid,boolean) to service_role;
alter function public.sms_dispatch_with_preference(uuid,uuid,text,integer,text) rename to sms_dispatch_preference_original;
create function public.sms_dispatch_with_preference(p_id uuid,p_claim uuid,p_phone text,p_segments integer,p_hash text) returns text
language plpgsql security definer set search_path='' as $$
declare result text;
begin
 result:=public.sms_dispatch_preference_original(p_id,p_claim,p_phone,p_segments,p_hash);
 if result='authorized' then
 update public.sms_queue q set management_primary_hash=a.manage_token_hash from public.appointments a where q.id=p_id and a.id=q.appointment_id;
 end if;
 return result;
end $$;
revoke all on function public.sms_dispatch_with_preference(uuid,uuid,text,integer,text) from public,anon,authenticated;
grant execute on function public.sms_dispatch_with_preference(uuid,uuid,text,integer,text) to service_role;
notify pgrst,'reload schema';
commit;
