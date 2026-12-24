-- V2 migration 186: durable, one-to-one handoff from a monitoring alert to work.
create table public.monitoring_alert_work_links (
  organization_id uuid not null,
  monitoring_alert_id uuid not null,
  work_item_id uuid not null,
  created_by_actor_id uuid not null references public.actors(id) on delete restrict,
  created_at timestamptz not null default now(),
  primary key (organization_id, monitoring_alert_id),
  unique (organization_id, work_item_id),
  foreign key (organization_id, monitoring_alert_id)
    references public.monitoring_alerts(organization_id, id) on delete cascade,
  foreign key (organization_id, work_item_id)
    references public.work_items(organization_id, id) on delete cascade
);

create index monitoring_alert_work_links_work_item_idx
  on public.monitoring_alert_work_links (organization_id, work_item_id);

alter table public.monitoring_alert_work_links enable row level security;
revoke all on public.monitoring_alert_work_links from public, anon, authenticated;
grant select, insert on public.monitoring_alert_work_links to service_role;

create or replace function public.create_monitoring_alert_followup_work(
  p_organization_id uuid,
  p_actor_id uuid,
  p_alert_id uuid,
  p_correlation_id text default null
) returns setof public.work_items
language plpgsql security invoker set search_path = '' as $function$
declare
  v_alert public.monitoring_alerts%rowtype;
  v_work public.work_items%rowtype;
  v_due_at timestamptz;
begin
  if p_organization_id is null or p_actor_id is null or p_alert_id is null then
    raise exception 'ORGANIZATION_ACTOR_AND_ALERT_REQUIRED';
  end if;

  select * into v_alert
    from public.monitoring_alerts
    where organization_id = p_organization_id and id = p_alert_id
    for update;
  if not found then raise exception 'MONITORING_ALERT_NOT_FOUND'; end if;

  select w.* into v_work
    from public.monitoring_alert_work_links l
    join public.work_items w on w.organization_id = l.organization_id and w.id = l.work_item_id
    where l.organization_id = p_organization_id and l.monitoring_alert_id = p_alert_id;
  if found then return next v_work; return; end if;

  v_due_at := case when v_alert.due_at > pg_catalog.now() then v_alert.due_at else null end;
  select * into v_work from public.create_independent_work_item(
    p_organization_id, p_actor_id,
    pg_catalog.left('Follow up: ' || v_alert.title, 250),
    'INVESTIGATE',
    case when v_alert.severity in ('CRITICAL','HIGH') then 'URGENT'
      when v_alert.severity = 'MEDIUM' then 'HIGH' else 'NORMAL' end,
    'Created from monitoring alert ' || v_alert.id::text || ' (' || v_alert.alert_code || ').',
    null, v_alert.site_id, v_alert.asset_id, null, v_due_at,
    'monitoring-alert-followup:' || v_alert.id::text, p_correlation_id
  );

  insert into public.monitoring_alert_work_links (
    organization_id, monitoring_alert_id, work_item_id, created_by_actor_id
  ) values (p_organization_id, p_alert_id, v_work.id, p_actor_id);

  return next v_work;
end;
$function$;

revoke execute on function public.create_monitoring_alert_followup_work(uuid,uuid,uuid,text)
  from public, anon, authenticated;
grant execute on function public.create_monitoring_alert_followup_work(uuid,uuid,uuid,text)
  to service_role;
