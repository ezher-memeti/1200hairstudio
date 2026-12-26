begin;
-- One scoped credential per real SMS delivery. Rotate/revoke the primary
-- credential and the stored binding immediately ceases to resolve.
alter table public.sms_queue add column management_alias_hash text unique,
  add column management_primary_hash text;

create function public.sms_bind_management_link(p_id uuid,p_claim uuid,p_primary text,p_alias text)
returns boolean language sql security definer set search_path='' as $$
 with bound as (
  update public.sms_queue q set management_alias_hash=p_alias,management_primary_hash=p_primary
  from public.appointments a where q.id=p_id and q.claim_token=p_claim and q.status='PROCESSING'
  and q.lease_until>now() and q.dispatch_at is null and not q.is_test and q.kind<>'cancelled'
  and a.id=q.appointment_id and a.manage_token_hash=p_primary and a.status='confirmed'
  and a.end_at>now() and a.sms_revision=q.revision and public.sms_has_consent(a.id)
  and p_alias ~ '^[0-9a-f]{64}$' and p_primary ~ '^[0-9a-f]{64}$' returning q.id
 ) select exists(select from bound)
$$;

create function public.sms_recover_confirmation(p_id uuid) returns boolean
language sql security definer set search_path='' as $$
 with recovered as (
  update public.sms_queue q set status='PENDING',provider_error=null,processed_at=null,
    claim_token=null,lease_until=null,available_at=now(),updated_at=now()
  from public.appointments a,public.sms_settings s
  where q.id=p_id and q.appointment_id=a.id and s.singleton and s.enabled and s.confirmation
  and s.environment=q.environment and s.delivery_mode=q.delivery_mode and q.created_at>=s.activated_at
  and q.kind='confirmation' and q.status='SKIPPED' and q.provider_error='management_link_unavailable'
  and q.dispatch_at is null and q.provider_sid is null and not q.is_test and q.attempts<q.max_attempts
  and a.recurring_booking_id is null and a.status='confirmed' and a.start_at>now()
  and a.manage_token_hash ~ '^[0-9a-f]{64}$'
  and a.sms_confirmation_requested and public.sms_has_consent(a.id)
  and a.sms_revision=q.revision and a.start_at=q.appointment_start
  and least(q.created_at,a.created_at)>now()-interval '24 hours'
  and not exists(select from public.sms_queue other where other.appointment_id=a.id
    and other.kind='confirmation' and other.id<>q.id and not other.is_test
    and (other.dispatch_at is not null or other.provider_sid is not null or other.status in ('PENDING','PROCESSING','DELIVERY_UNKNOWN','QUEUED','SENT','DELIVERED')))
  returning q.id
 ) select exists(select from recovered)
$$;
revoke all on function public.sms_bind_management_link(uuid,uuid,text,text), public.sms_recover_confirmation(uuid) from public,anon,authenticated;
grant execute on function public.sms_bind_management_link(uuid,uuid,text,text), public.sms_recover_confirmation(uuid) to service_role;

-- Existing sms_current checks this switch again at dispatch, including claims
-- already taken. Ordinary reminder/reschedule/cancellation policies still apply.
update public.appointments set sms_confirmation_requested=false
where recurring_booking_id is not null and sms_confirmation_requested;
update public.sms_queue q set status='CANCELLED', provider_error='recurring_confirmation',updated_at=now()
from public.appointments a where a.id=q.appointment_id and a.recurring_booking_id is not null
and q.kind='confirmation' and not q.is_test and q.status='PENDING';
create function public.sms_series_confirmation_off() returns trigger language plpgsql as $$
begin new.sms_confirmation_requested:=false;return new;end $$;
create trigger sms_series_confirmation_off before insert or update of recurring_booking_id,sms_confirmation_requested on public.appointments
for each row when(new.recurring_booking_id is not null) execute function public.sms_series_confirmation_off();
notify pgrst,'reload schema';
commit;
