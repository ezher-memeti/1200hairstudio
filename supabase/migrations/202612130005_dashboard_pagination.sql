-- Incremental, operator-applied only. Read helpers; no data/policy changes.
begin;

-- Preserve the directory's legacy guest matching and exclusion of administrator identities.
create or replace function public.dashboard_customer_source()
returns table(directory_id text, customer jsonb, appointment jsonb)
language sql stable security definer set search_path='' as $$
with admins as materialized (
 select p.id, lower(btrim(u.email)) email from public.profiles p join auth.users u on u.id=p.id where p.role='admin'
), customers as materialized (
 select c.* from public.customers c where not exists(select 1 from admins x where x.id=c.profile_id or x.email=nullif(lower(btrim(c.email)),''))
), email_map as materialized (
 select distinct on(nullif(lower(btrim(email)),'')) nullif(lower(btrim(email)),'') email,id from customers where nullif(lower(btrim(email)),'') is not null order by nullif(lower(btrim(email)),''),created_at,id
), phone_map as materialized (
 select distinct on(regexp_replace(coalesce(phone,''),'\D','','g')) regexp_replace(coalesce(phone,''),'\D','','g') phone,id from customers where regexp_replace(coalesce(phone,''),'\D','','g')<>'' order by regexp_replace(coalesce(phone,''),'\D','','g'),created_at,id
), raw_appointments as (
 select a.id,a.customer_id,a.service_id,a.start_at,a.end_at,a.status,a.created_at,a.updated_at,a.guest_name,a.guest_email,a.guest_phone,
 to_jsonb(a)->>'customer_name' customer_name,to_jsonb(a)->>'customer_email' customer_email,to_jsonb(a)->>'customer_phone' customer_phone,to_jsonb(a)->>'booking_source' booking_source
 from public.appointments a
), appointments as materialized (
 select a.*, coalesce(nullif(lower(btrim(a.customer_email)),''),nullif(lower(btrim(a.guest_email)),'')) match_email,
 regexp_replace(coalesce(a.customer_phone,a.guest_phone,''),'\D','','g') match_phone
 from raw_appointments a
 where not exists(select 1 from admins x where x.email=nullif(lower(btrim(a.customer_email)),'') or x.email=nullif(lower(btrim(a.guest_email)),''))
 and not exists(select 1 from public.customers c join admins x on x.id=c.profile_id or x.email=nullif(lower(btrim(c.email)),'') where c.id=a.customer_id)
), mapped as materialized (
 select a.*, coalesce(a.customer_id::text,
 e.id::text,p.id::text,
 'legacy-guest:' || case
 when nullif(lower(btrim(coalesce(a.customer_email,a.guest_email))), '') is not null then 'email:'||lower(btrim(coalesce(a.customer_email,a.guest_email)))
 when a.match_phone<>'' then 'phone:'||a.match_phone
 when nullif(btrim(regexp_replace(coalesce(a.customer_name,a.guest_name,''),'\s+',' ','g')),'') is not null then 'name:'||lower(btrim(regexp_replace(coalesce(a.customer_name,a.guest_name,''),'\s+',' ','g')))
 else 'appointment:'||a.id::text end) key
 from appointments a left join email_map e on e.email=a.match_email left join phone_map p on p.phone=a.match_phone
), identities as (
 select c.id::text key, jsonb_build_object('id',c.id,'type',case when c.is_registered then 'registered' else 'guest' end,
 'full_name',c.full_name,'email',c.email,'phone',coalesce(c.phone,''),'notes',c.notes,
 'marketing_email_consent',c.marketing_email_consent,'marketing_email_consented_at',c.marketing_email_consented_at,
 'marketing_email_consent_source',c.marketing_email_consent_source,'marketing_email_unsubscribed_at',c.marketing_email_unsubscribed_at,
 'created_at',c.created_at,'updated_at',c.updated_at) data from customers c
 union all
 select m.key, jsonb_build_object('id',m.key,'type','guest','full_name',coalesce((array_agg(nullif(coalesce(m.customer_name,m.guest_name,''),'') order by m.start_at,m.id) filter(where nullif(coalesce(m.customer_name,m.guest_name,''),'') is not null))[1],(array_agg(coalesce(m.customer_name,m.guest_name,'Guest') order by m.start_at,m.id))[1]),
 'email',coalesce((array_agg(nullif(coalesce(m.customer_email,m.guest_email,''),'') order by m.start_at,m.id) filter(where nullif(coalesce(m.customer_email,m.guest_email,''),'') is not null))[1],''),
 'phone',coalesce((array_agg(nullif(coalesce(m.customer_phone,m.guest_phone,''),'') order by m.start_at,m.id) filter(where nullif(coalesce(m.customer_phone,m.guest_phone,''),'') is not null))[1],''),
 'notes',null,'marketing_email_consent',false,'marketing_email_consented_at',null,'marketing_email_consent_source',null,'marketing_email_unsubscribed_at',null,
 'created_at',(array_agg(m.created_at order by m.start_at,m.id))[1],'updated_at',(array_agg(m.updated_at order by m.start_at,m.id))[1])
 from mapped m where m.key like 'legacy-guest:%' group by m.key
)
select i.key,i.data,case when m.id is null then null else jsonb_build_object('id',m.id,'service_id',m.service_id,'service_name',coalesce(s.name,'Service'),
 'start_at',m.start_at,'end_at',m.end_at,'status',m.status,'booking_source',m.booking_source,'created_at',m.created_at) end
from identities i left join mapped m on m.key=i.key left join public.services s on s.id=m.service_id;
$$;

create or replace function public.dashboard_customer_directory(p_filters jsonb default '{}',p_page integer default 1,p_size integer default 20,p_customer text default null)
returns jsonb language sql stable security definer set search_path='' as $$
with source as materialized (select * from public.dashboard_customer_source()),
grouped as (
 select directory_id,customer,
 count(appointment) total,
 count(*) filter(where appointment->>'status'='completed') visits,
 count(*) filter(where appointment->>'status'='cancelled') cancellations,
 count(*) filter(where appointment->>'status'='no_show') no_shows,
 count(*) filter(where appointment->>'status'='confirmed' and (appointment->>'start_at')::timestamptz>now()) upcoming_count,
 max((appointment->>'start_at')::timestamptz) newest,
 (array_agg(appointment order by (appointment->>'start_at')::timestamptz,appointment->>'id') filter(where appointment->>'status'='confirmed' and (appointment->>'end_at')::timestamptz>=now()))[1] upcoming,
 (array_agg(appointment order by (appointment->>'start_at')::timestamptz desc,appointment->>'id' desc) filter(where appointment->>'status'='completed' and (appointment->>'end_at')::timestamptz<now()))[1] last_past,
 (array_agg(appointment order by (appointment->>'start_at')::timestamptz desc,appointment->>'id' desc) filter(where appointment->>'status'='completed'))[1] last_completed,
 (array_agg(appointment order by (appointment->>'start_at')::timestamptz,appointment->>'id') filter(where appointment->>'status'='confirmed' and (appointment->>'start_at')::timestamptz>now()))[1] next_confirmed
 from source group by directory_id,customer
), favorites as (
 select distinct on(directory_id) directory_id,appointment->>'service_name' favorite from source where appointment->>'status'='completed'
 group by directory_id,appointment->>'service_name' order by directory_id,count(*) desc,appointment->>'service_name'
), metrics as (
 select g.*,f.favorite,case when g.last_completed is null then null else greatest(0,(now() at time zone 'Europe/Zurich')::date-((g.last_completed->>'start_at')::timestamptz at time zone 'Europe/Zurich')::date) end days
 from grouped g left join favorites f using(directory_id)
), classified as (
 select m.*,case when visits=0 then case when next_confirmed is null then 'prospect' else 'new' end
 when next_confirmed is null and days>120 then 'inactive' when next_confirmed is null and days>60 then 'at_risk'
 when visits=1 then 'new' when visits<=4 then 'returning' else 'regular' end customer_status from metrics m
), filtered as materialized (
 select * from classified c where (p_customer is null or directory_id=p_customer)
 and (coalesce(p_filters->>'query','')='' or strpos(lower(coalesce(customer->>'full_name','')||' '||coalesce(customer->>'email','')||' '||coalesce(customer->>'phone','')),lower(btrim(p_filters->>'query')))>0)
 and (coalesce(p_filters->>'filter','all')='all' or customer->>'type'=p_filters->>'filter')
 and (coalesce(p_filters->>'statusFilter','all')='all' or customer_status=p_filters->>'statusFilter')
 and (coalesce(p_filters->>'appointmentFilter','all')='all' or (p_filters->>'appointmentFilter'='upcoming' and next_confirmed is not null) or (p_filters->>'appointmentFilter'='none' and next_confirmed is null))
 and (coalesce(p_filters->>'recencyFilter','all')='all' or (p_filters->>'recencyFilter'='120_plus' and days>=120) or (p_filters->>'recencyFilter' in ('30','60','90') and days<= (p_filters->>'recencyFilter')::integer))
 and (coalesce(p_filters->>'visitFilter','all')='all' or (p_filters->>'visitFilter'='0_1' and visits<=1) or (p_filters->>'visitFilter'='2_4' and visits between 2 and 4) or (p_filters->>'visitFilter'='5_plus' and visits>=5))
 and (coalesce(p_filters->>'noShowFilter','all')='all' or (p_filters->>'noShowFilter' in ('1','2','3') and no_shows>=(p_filters->>'noShowFilter')::integer))
 and (coalesce(p_filters->>'favoriteServiceFilter','all')='all' or favorite=p_filters->>'favoriteServiceFilter')
), bounds as (
 select count(*) total,case when p_size in(10,20,50) then p_size else 20 end size from filtered
), paging as (
 select *,greatest(1,least(greatest(1,p_page),ceil(total::numeric/size)::integer)) page from bounds
), selected as (
 select c.* from filtered c order by
 case when p_filters->>'sort'='newest' then greatest((customer->>'created_at')::timestamptz,newest) end desc nulls last,
 case when p_filters->>'sort'='most_visits' then visits end desc,
 case when p_filters->>'sort'='most_no_shows' then no_shows end desc,
 case when p_filters->>'sort'='last_visit' then (last_past->>'start_at')::timestamptz end desc nulls last,
 case when p_filters->>'sort'='next_appointment' then (upcoming->>'start_at')::timestamptz end nulls last,
 customer->>'full_name',directory_id limit(select size from paging) offset(select (page-1)*size from paging)
)
select jsonb_build_object('page',p.page,'pageSize',p.size,'total',p.total,
 'summary',jsonb_build_object('totalCustomers',p.total,'withUpcoming',(select count(*) from filtered where upcoming is not null),'newThisMonth',(select count(*) from filtered where left(customer->>'created_at',7)=to_char(now() at time zone 'Europe/Zurich','YYYY-MM'))),
 'items',coalesce((select jsonb_agg(customer||jsonb_build_object('total_appointments',total,'updated_at',greatest((customer->>'updated_at')::timestamptz,newest),
 'upcoming_appointment',upcoming,'last_appointment',last_past,'appointment_history','[]'::jsonb,
 'insights',jsonb_build_object('status',customer_status,'totalBookings',total,'completedVisits',visits,'cancelledAppointments',cancellations,'noShows',no_shows,'lastCompletedAppointment',last_completed,'nextConfirmedAppointment',next_confirmed,'daysSinceLastCompleted',days,'favoriteService',favorite),
 'statistics',jsonb_build_object('totalBookings',total,'completedVisits',visits,'upcomingCount',upcoming_count,'cancellations',cancellations,'noShows',no_shows,'lastVisit',last_past,'nextVisit',next_confirmed,'favoriteService',favorite))) from selected),'[]'::jsonb)) from paging p;
$$;

create or replace function public.dashboard_customer_workspace(p_customer text,p_kind text default 'history',p_page integer default 1,p_size integer default 20)
returns jsonb language sql stable security definer set search_path='' as $$
with source as materialized (select * from public.dashboard_customer_source() where directory_id=p_customer),
items as (
 select appointment->>'id' id,(appointment->>'start_at')::timestamptz at,appointment data from source
 where appointment is not null and ((p_kind='history' and (appointment->>'end_at')::timestamptz<=now()) or (p_kind='upcoming' and appointment->>'status'='confirmed' and (appointment->>'start_at')::timestamptz>now()))
 union all
 select 'customer-'||p_customer,(customer->>'created_at')::timestamptz,jsonb_build_object('id','customer-'||p_customer,'timestamp',customer->>'created_at','title','Customer created','detail',case when customer->>'type'='registered' then 'Registered' else 'Guest' end) from source where p_kind='activity' group by customer
 union all
 select 'booked-'||(appointment->>'id'),(appointment->>'created_at')::timestamptz,jsonb_build_object('id','booked-'||(appointment->>'id'),'timestamp',appointment->>'created_at','title','Appointment booked','detail',appointment->>'service_name') from source where p_kind='activity' and appointment is not null
 union all
 select 'status-'||(appointment->>'id'),(appointment->>'start_at')::timestamptz,jsonb_build_object('id','status-'||(appointment->>'id'),'timestamp',appointment->>'start_at','title',case appointment->>'status' when 'completed' then 'Appointment completed' when 'cancelled' then 'Appointment cancelled' else 'Appointment marked no-show' end,'detail',appointment->>'service_name') from source where p_kind='activity' and appointment->>'status' in('completed','cancelled','no_show')
 union all
 select e.id,e.at,jsonb_build_object('id',e.id,'timestamp',e.at,'title',e.title,'detail',coalesce(s.name,'Service'))
 from public.recurring_bookings r left join public.services s on s.id=r.service_id
 cross join lateral(values ('series-created-'||r.id::text,r.created_at,'Regular booking created'),('series-removed-'||r.id::text,r.cancelled_at,'Regular booking removed'),('series-paused-'||r.id::text,r.paused_at,'Regular booking paused')) e(id,at,title)
 where p_kind='activity' and r.customer_id::text=p_customer and e.at is not null and exists(select 1 from source)
), bounds as (select count(*) total,case when p_size in(10,20,50) then p_size else 20 end size from items),
paging as (select *,greatest(1,least(greatest(1,p_page),ceil(total::numeric/size)::integer)) page from bounds),
selected as (select * from items order by case when p_kind='upcoming' then at end,case when p_kind<>'upcoming' then at end desc,id limit(select size from paging) offset(select (page-1)*size from paging))
select jsonb_build_object('page',page,'pageSize',size,'total',total,'items',coalesce((select jsonb_agg(data) from selected),'[]'::jsonb)) from paging;
$$;

-- Joined global name/email search, with no preselected/capped customer ID list.
create or replace function public.dashboard_email_history(p_search text default '',p_customer text default '',p_types text[] default null,p_status text default 'all')
returns setof public.customer_email_logs language sql stable security definer set search_path='' as $$
 select l.* from public.customer_email_logs l left join public.customers c on c.id=l.customer_id
 where (p_customer='' or l.customer_id::text=p_customer) and (p_types is null or l.email_type::text=any(p_types))
 and (p_status='all' or l.status::text=p_status)
 and (btrim(p_search)='' or strpos(lower(coalesce(l.recipient_email,'')),lower(btrim(p_search)))>0 or strpos(lower(coalesce(c.full_name,'')),lower(btrim(p_search)))>0);
$$;

revoke all on function public.dashboard_customer_source() from public,anon,authenticated;
revoke all on function public.dashboard_customer_directory(jsonb,integer,integer,text) from public,anon,authenticated;
revoke all on function public.dashboard_email_history(text,text,text[],text) from public,anon,authenticated;
grant execute on function public.dashboard_customer_source() to service_role;
grant execute on function public.dashboard_customer_directory(jsonb,integer,integer,text) to service_role;
grant execute on function public.dashboard_email_history(text,text,text[],text) to service_role;
revoke all on function public.dashboard_customer_workspace(text,text,integer,integer) from public,anon,authenticated;
grant execute on function public.dashboard_customer_workspace(text,text,integer,integer) to service_role;
create or replace function public.dashboard_loyalty(p_customer uuid,p_visits_page integer default 1,p_visits_size integer default 20,p_rewards_page integer default 1,p_rewards_size integer default 20,p_history boolean default true)
returns jsonb language sql stable security definer set search_path='' as $$
with config as (select coalesce((select to_jsonb(s) from public.loyalty_settings s limit 1),'{}'::jsonb) data),
visits as materialized (select v.*,a.start_at,s.name service_name from public.loyalty_visits v left join public.appointments a on a.id=v.appointment_id and a.customer_id=p_customer left join public.services s on s.id=a.service_id where v.customer_id=p_customer),
rewards as materialized (select r.*,case when r.status='available' and r.expires_at<=now() then 'expired' else r.status end effective_status from public.loyalty_rewards r where r.customer_id=p_customer),
metrics as (select greatest(1,coalesce((data->>'visits_required')::integer,10)) required,greatest(1,coalesce((select max(reward_cycle) from visits),1)) cycle from config),
counts as (select m.*,least(m.required,(select count(*) from visits where is_eligible and reward_cycle=m.cycle)) eligible,
 (select count(*) from visits) visit_total,(select count(*) from visits where is_eligible) eligible_total,(select count(*) from rewards) reward_total,
 case when p_visits_size in(10,20,50) then p_visits_size else 20 end vs,case when p_rewards_size in(10,20,50) then p_rewards_size else 20 end rs from metrics m),
paging as (select *,greatest(1,least(greatest(1,p_visits_page),ceil(visit_total::numeric/vs)::integer)) vp,greatest(1,least(greatest(1,p_rewards_page),ceil(reward_total::numeric/rs)::integer)) rp from counts),
selected_visits as (select * from visits order by coalesce(start_at,created_at) desc,id desc limit(case when p_history then (select vs from paging) else 0 end) offset(select (vp-1)*vs from paging)),
selected_rewards as (select * from rewards order by earned_at desc,id desc limit(case when p_history then (select rs from paging) else 0 end) offset(select (rp-1)*rs from paging)),
reward_objects as (select id,earned_at,effective_status,jsonb_build_object('id',id,'rewardType',reward_type,'rewardValue',reward_value,'status',effective_status,'earnedAt',earned_at,'expiresAt',expires_at,'redeemedAt',redeemed_at,'redeemedAppointmentId',redeemed_appointment_id) data from rewards)
select jsonb_build_object('isEnabled',coalesce((data->>'is_enabled')::boolean,false),'visitsRequired',required,'configuredRewardType',case when data->>'reward_type' in('fixed_discount','percentage','free_service') then data->>'reward_type' else 'fixed_discount' end,
 'configuredRewardValue',data->'reward_value','rewardExpiryDays',data->'reward_expiry_days','rewardVisitCountsTowardNext',coalesce((data->>'reward_visit_counts_toward_next')::boolean,false),
 'eligibleVisitsInCurrentCycle',eligible,'visitsRemaining',greatest(0,required-eligible),'progressPercent',least(100,100.0*eligible/required),
 'eligibleVisitsTotal',eligible_total,'availableRewards',(select count(*) from rewards where effective_status='available'),'earnedRewards',reward_total,'redeemedRewards',(select count(*) from rewards where effective_status='redeemed'),
 'availableReward',(select data from reward_objects where effective_status='available' order by earned_at desc,id desc limit 1),
 'oldestAvailableReward',(select data from reward_objects where effective_status='available' order by earned_at,id limit 1),
 'visitPage',jsonb_build_object('page',vp,'pageSize',vs,'total',visit_total),'rewardPage',jsonb_build_object('page',rp,'pageSize',rs,'total',reward_total),
 'visits',coalesce((select jsonb_agg(jsonb_build_object('id',id,'appointmentId',appointment_id,'appointmentStartAt',start_at,'serviceName',service_name,'isEligible',is_eligible,'rewardCycle',reward_cycle,'createdAt',created_at)) from selected_visits),'[]'::jsonb),
 'rewards',coalesce((select jsonb_agg(o.data order by s.earned_at desc,s.id desc) from selected_rewards s join reward_objects o using(id)),'[]'::jsonb)) from config cross join paging;
$$;
create or replace function public.dashboard_admin_loyalty(p_customers uuid[])
returns jsonb language sql stable security definer set search_path='' as $$
select coalesce(jsonb_object_agg(id::text,jsonb_build_object('is_enabled',data->'isEnabled','visits_required',data->'visitsRequired','eligible_visits',data->'eligibleVisitsInCurrentCycle','visits_remaining',data->'visitsRemaining','progress_percent',data->'progressPercent',
 'available_reward',case when data->'oldestAvailableReward' is null or data->'oldestAvailableReward'='null'::jsonb then null else jsonb_build_object('reward_type',data->'oldestAvailableReward'->'rewardType','reward_value',data->'oldestAvailableReward'->'rewardValue') end)),'{}'::jsonb)
from (select id,public.dashboard_loyalty(id,1,20,1,20,false) data from unnest(p_customers) id) s;
$$;
revoke all on function public.dashboard_loyalty(uuid,integer,integer,integer,integer,boolean) from public,anon,authenticated;
revoke all on function public.dashboard_admin_loyalty(uuid[]) from public,anon,authenticated;
grant execute on function public.dashboard_loyalty(uuid,integer,integer,integer,integer,boolean) to service_role;
grant execute on function public.dashboard_admin_loyalty(uuid[]) to service_role;

create or replace function public.dashboard_register_summary(p_session uuid,p_methods text[])
returns jsonb language sql stable security definer set search_path='' as $$
with session as (select * from public.register_sessions where id=p_session),
payments as materialized (select p.*,coalesce((to_jsonb(p)->>'tip_amount')::numeric,0) tip from public.payments p where p.register_session_id=p_session and p.status='completed'),
methods as (select m method,coalesce(sum(round(p.amount*100)) filter(where p.transaction_type='payment'),0)/100 paid,
 coalesce(sum(round(p.tip*100)) filter(where p.transaction_type='payment'),0)/100 tips,
 coalesce(sum(round(p.amount*100)) filter(where p.transaction_type='refund'),0)/100 refunds
 from unnest(array(select distinct unnest(p_methods||array['cash']))) m left join payments p on p.payment_method::text=m group by m),
movement as (select coalesce(sum(round(amount*100)) filter(where type='deposit'),0)/100 deposits,coalesce(sum(round(amount*100)) filter(where type='withdrawal'),0)/100 withdrawals from public.register_movements where register_session_id=p_session),
breakdown as (select round(s.opening_cash,2) opening,coalesce(m.paid,0)-coalesce(m.tips,0) cash_paid,coalesce(m.tips,0) cash_tips,coalesce(m.refunds,0) cash_refunds,v.*,
 round(s.opening_cash,2)+coalesce(m.paid,0)+v.deposits-v.withdrawals-coalesce(m.refunds,0) expected from session s cross join movement v left join methods m on m.method='cash')
select jsonb_build_object('session',to_jsonb(s),'openedByLabel','Admin · '||left(s.opened_by::text,8),'closedByLabel',case when s.closed_by is null then null else 'Admin · '||left(s.closed_by::text,8) end,
 'expectedCash',case when s.status='closed' and s.expected_cash is not null then round(s.expected_cash,2) else b.expected end,'activity','[]'::jsonb,
 'breakdown',jsonb_build_object('openingCash',b.opening,'cashPayments',b.cash_paid,'cashTips',b.cash_tips,'cashRefunds',b.cash_refunds,'deposits',b.deposits,'withdrawals',b.withdrawals,'calculatedExpectedCash',b.expected,
 'paymentMethods',coalesce((select jsonb_agg(jsonb_build_object('method',m.method,'payments',m.paid-m.tips,'tips',m.tips,'refunds',m.refunds) order by array_position(p_methods,m.method)) from methods m where m.method=any(p_methods)),'[]'::jsonb))) from session s cross join breakdown b;
$$;
create or replace function public.dashboard_register_sessions(p_filters jsonb default '{}',p_page integer default 1,p_size integer default 20,p_methods text[] default array['cash'])
returns jsonb language sql stable security definer set search_path='' as $$
with filtered as materialized (select s.* from public.register_sessions s where status='closed'
 and (coalesce(p_filters->>'from','')='' or (s.opened_at at time zone 'Europe/Zurich')::date >= (p_filters->>'from')::date)
 and (coalesce(p_filters->>'to','')='' or (s.opened_at at time zone 'Europe/Zurich')::date <= (p_filters->>'to')::date)
 and (coalesce(p_filters->>'admin','')='' or strpos(lower('Admin · '||left(s.opened_by::text,8)),lower(p_filters->>'admin'))>0)
 and (coalesce(p_filters->>'status','all')='all' or (p_filters->>'status'='balanced' and coalesce(s.difference,0)=0) or (p_filters->>'status'='discrepancy' and coalesce(s.difference,0)<>0))),
bounds as (select count(*) total,case when p_size in(10,20,50) then p_size else 20 end size from filtered),
paging as (select *,greatest(1,least(greatest(1,p_page),ceil(total::numeric/size)::integer)) page from bounds),
selected as (select * from filtered order by opened_at desc,id desc limit(select size from paging) offset(select (page-1)*size from paging))
select jsonb_build_object('page',page,'pageSize',size,'total',total,'items',coalesce((select jsonb_agg(public.dashboard_register_summary(id,p_methods) order by opened_at desc,id desc) from selected),'[]'::jsonb)) from paging;
$$;
create or replace function public.dashboard_register_activity(p_session uuid,p_page integer default 1,p_size integer default 20)
returns jsonb language sql stable security definer set search_path='' as $$
with session as (select * from public.register_sessions where id=p_session),
items as (
 select 'opened-'||s.id::text id,s.opened_at at,'opened'::text kind,'Register opened' title,s.opening_note description,round(s.opening_cash,2) amount,'cash'::text method,'Admin · '||left(s.opened_by::text,8) admin,
 null::uuid appointment_id,null::timestamptz appointment_at,null::uuid customer_id,null::text customer_name,null::numeric expected,null::numeric actual,null::numeric difference from session s
 union all
 select 'payment-'||p.id::text,p.paid_at,p.transaction_type::text,coalesce(v.name,case when p.transaction_type='refund' then 'Refund' else 'Appointment payment' end),p.notes,case when p.transaction_type='refund' then -round(p.amount,2) else round(p.amount,2) end,p.payment_method::text,null,p.appointment_id,a.start_at,a.customer_id,coalesce(a.customer_name,a.guest_name),null,null,null from public.payments p join session s on s.id=p.register_session_id left join public.appointments a on a.id=p.appointment_id left join public.services v on v.id=a.service_id where p.status='completed'
 union all
 select 'movement-'||m.id::text,m.created_at,m.type::text,case when m.type='deposit' then 'Deposit' else 'Withdrawal' end,m.note,case when m.type='deposit' then round(m.amount,2) else -round(m.amount,2) end,'cash','Admin · '||left(m.created_by::text,8),null,null,null,null,null,null,null from public.register_movements m join session s on s.id=m.register_session_id
 union all
 select 'closed-'||s.id::text,s.closed_at,'closed','Register closed',s.closing_note,round(s.actual_cash,2),'cash',case when s.closed_by is null then null else 'Admin · '||left(s.closed_by::text,8) end,null,null,null,null,round(s.expected_cash,2),round(s.actual_cash,2),round(s.difference,2) from session s where closed_at is not null
),bounds as(select count(*) total,case when p_size in(10,20,50) then p_size else 20 end size from items),paging as(select *,greatest(1,least(greatest(1,p_page),ceil(total::numeric/size)::integer)) page from bounds),
selected as(select * from items order by at,case kind when 'opened' then 0 when 'payment' then 1 when 'refund' then 1 when 'deposit' then 2 when 'withdrawal' then 2 else 3 end,id limit(select size from paging) offset(select (page-1)*size from paging))
select jsonb_build_object('page',page,'pageSize',size,'total',total,'items',coalesce((select jsonb_agg(jsonb_build_object('id',id,'at',at,'kind',kind,'title',title,'description',description,'amount',amount,'paymentMethod',method,'adminLabel',admin,'appointmentId',appointment_id,'appointmentAt',appointment_at,'customerId',customer_id,'customerName',customer_name,'expectedCash',expected,'actualCash',actual,'difference',difference)) from selected),'[]'::jsonb)) from paging;
$$;
revoke all on function public.dashboard_register_summary(uuid,text[]) from public,anon,authenticated;
revoke all on function public.dashboard_register_sessions(jsonb,integer,integer,text[]) from public,anon,authenticated;
revoke all on function public.dashboard_register_activity(uuid,integer,integer) from public,anon,authenticated;
grant execute on function public.dashboard_register_summary(uuid,text[]) to service_role;
grant execute on function public.dashboard_register_sessions(jsonb,integer,integer,text[]) to service_role;
grant execute on function public.dashboard_register_activity(uuid,integer,integer) to service_role;

notify pgrst,'reload schema';
commit;
