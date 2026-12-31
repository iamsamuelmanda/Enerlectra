-- Unnumbered candidate; preserves legacy Node RPC signatures, no provider calls.
create schema if not exists private;
create table if not exists private.runtime_schedule (
  job text primary key check(job in ('PAYGO_TOKEN_WATCH','ELLIE_OPERATIONAL_LEARNING')),
  due_at timestamptz not null default now(),
  last_success_at timestamptz
);
revoke all on table private.runtime_schedule from public,anon,authenticated,service_role;
create or replace function public.paygo_watch_unserved_payments(p_minutes integer default 15)
returns integer language plpgsql security definer set search_path = '' as $$
declare opened integer;
begin
 -- Transaction lock reaches all Node/Worker callers using the same canonical RPC.
 perform pg_catalog.pg_advisory_xact_lock(2036721981,1);
 opened := private.paygo_open_unserved_payment_cases(p_minutes,now());
 return opened;
end $$;
create or replace function public.ellie_learn_from_operations(p_limit integer default 10)
returns jsonb language plpgsql security definer set search_path = '' set row_security = off as $$
declare r record; v_out jsonb := '[]'::jsonb; v_result jsonb;
begin
  perform pg_catalog.pg_advisory_xact_lock(2036721981,2);
  for r in
    select o.id from public.organizations o
    where o.status = 'ACTIVE'
      and not exists (select 1 from public.ellie_learning_runs lr where lr.organization_id = o.id and lr.started_at > now() - interval '1 hour')
    order by (select max(lr.started_at) from public.ellie_learning_runs lr where lr.organization_id = o.id) nulls first
    limit least(greatest(coalesce(p_limit, 10), 1), 50)
  loop
    v_result := private.ellie_learn_for_organization(r.id, 'SCHEDULED');
    v_result := v_result || jsonb_build_object('pulseProposals', private.ellie_pulse_watch(r.id));
    v_out := v_out || (jsonb_build_object('organizationId', r.id) || v_result);
  end loop;
  return v_out;
end;
$$;

revoke all on function public.paygo_watch_unserved_payments(integer),public.ellie_learn_from_operations(integer) from public,anon,authenticated;
grant execute on function public.paygo_watch_unserved_payments(integer),public.ellie_learn_from_operations(integer) to service_role;
create or replace function public.run_runtime_schedule(p_job text,p_minutes integer default 15,p_limit integer default 5)
returns jsonb language plpgsql security definer set search_path='' as $$
declare due timestamptz; answer jsonb; every interval;
begin
 if p_job is null or p_job not in ('PAYGO_TOKEN_WATCH','ELLIE_OPERATIONAL_LEARNING') then raise exception 'SCHEDULE_JOB_INVALID'; end if;
 insert into private.runtime_schedule(job) values(p_job) on conflict do nothing;
 select due_at into due from private.runtime_schedule where job=p_job for update;
 if due > clock_timestamp() then return jsonb_build_object('ran',false); end if;
 if p_job='PAYGO_TOKEN_WATCH' then
  answer := jsonb_build_object('opened',public.paygo_watch_unserved_payments(p_minutes));
  every := interval '2 minutes';
 else
  answer := public.ellie_learn_from_operations(p_limit);
  every := interval '5 minutes';
 end if;
 update private.runtime_schedule set due_at=clock_timestamp()+every,last_success_at=clock_timestamp() where job=p_job;
 return jsonb_build_object('ran',true,'result',answer);
end $$;
revoke all on function public.run_runtime_schedule(text,integer,integer) from public,anon,authenticated;
grant execute on function public.run_runtime_schedule(text,integer,integer) to service_role;
