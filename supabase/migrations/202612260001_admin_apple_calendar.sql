-- One private link per administrator and deployment. No Google or customer state.
begin;
create table public.admin_calendar_subscriptions (
  profile_id uuid not null references public.profiles(id) on delete cascade,
  environment text not null,
  id uuid unique not null,
  token_hash text unique not null check (token_hash ~ '^[0-9a-f]{64}$'),
  encrypted_token text not null,
  locale text not null check (locale in ('en','de')),
  confirmed boolean not null default false,
  primary key (profile_id, environment)
);
alter table public.admin_calendar_subscriptions enable row level security;
revoke all on public.admin_calendar_subscriptions from public, anon, authenticated, service_role;

-- Demotion permanently invalidates links, even if the role is later restored.
create function public.drop_admin_calendar_links() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.admin_calendar_subscriptions where profile_id = old.id;
  return new;
end $$;
revoke all on function public.drop_admin_calendar_links() from public, anon, authenticated;
create trigger revoke_admin_calendar after update of role on public.profiles
for each row when (old.role = 'admin' and new.role is distinct from old.role)
execute function public.drop_admin_calendar_links();

create function public.admin_calendar_subscription(
  p_user uuid, p_environment text, p_action text, p_expected uuid default null,
  p_id uuid default null, p_hash text default null, p_cipher text default null, p_locale text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare sub public.admin_calendar_subscriptions;
begin
  -- Serialize changes with each other and with profile role changes.
  perform 1 from public.profiles where id=p_user and role='admin' for update;
  if not found then return null; end if;
  select * into sub from public.admin_calendar_subscriptions
    where profile_id=p_user and environment=p_environment;
  if p_action in ('confirm-apple','rotate','revoke') and
     (sub.id is null or sub.id is distinct from p_expected) then
    return jsonb_build_object('code','stale_connection');
  end if;
  if p_action in ('rotate','revoke') then
    delete from public.admin_calendar_subscriptions where id=sub.id;
    sub := null;
  end if;
  if p_action in ('apple','rotate') and sub.id is null then
    insert into public.admin_calendar_subscriptions(profile_id,environment,id,token_hash,encrypted_token,locale)
      values(p_user,p_environment,p_id,p_hash,p_cipher,p_locale) returning * into sub;
  elsif p_action='confirm-apple' then
    update public.admin_calendar_subscriptions set confirmed=true where id=sub.id returning * into sub;
  end if;
  return jsonb_build_object('id',sub.id,'confirmed',coalesce(sub.confirmed,false),
    'cipher',case when p_action in ('apple','rotate') then sub.encrypted_token end);
end $$;

-- One consistent snapshot, including guests, independent of PostgREST row limits.
create function public.admin_calendar_feed(p_environment text,p_hash text,p_test_ids uuid[])
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('locale',s.locale,'appointments',coalesce((
    select jsonb_agg(jsonb_build_object(
      'id',a.id,'start_at',a.start_at,'end_at',a.end_at,'updated_at',a.updated_at,
      'status',a.status,'booking_reference',a.booking_reference,
      'service',coalesce(case when s.locale='de' then nullif(trim(v.name_de),'') end,v.name,'1200 HAIRSTUDIO')
    ) order by a.start_at,a.id)
    from public.appointments a left join public.services v on v.id=a.service_id
    where a.status in ('confirmed','completed','no_show')
      and (s.environment='production' or a.id=any(p_test_ids))
  ),'[]'::jsonb))
  from public.admin_calendar_subscriptions s
  join public.profiles p on p.id=s.profile_id and p.role='admin'
  join auth.users u on u.id=p.id and u.deleted_at is null
    and (u.banned_until is null or u.banned_until <= now())
  where s.environment=p_environment and s.token_hash=p_hash
$$;
revoke all on function public.admin_calendar_subscription(uuid,text,text,uuid,uuid,text,text,text),
  public.admin_calendar_feed(text,text,uuid[]) from public, anon, authenticated;
grant execute on function public.admin_calendar_subscription(uuid,text,text,uuid,uuid,text,text,text),
  public.admin_calendar_feed(text,text,uuid[]) to service_role;
commit;
