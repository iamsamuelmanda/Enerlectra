-- Independent, immutable commissioning acceptance. Test execution and acceptance
-- must be performed by different organisation actors.
create table if not exists public.commissioning_acceptances (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null,
 commissioning_run_id uuid not null,
 accepted_by uuid not null,
 acceptance_statement text not null check(length(btrim(acceptance_statement)) between 1 and 2000),
 evidence jsonb not null check(jsonb_typeof(evidence)='array' and jsonb_array_length(evidence)>0),
 accepted_at timestamptz not null default now(),
 unique(organization_id,commissioning_run_id),
 unique(organization_id,id),
 foreign key(organization_id,commissioning_run_id)
  references public.commissioning_runs(organization_id,id) on delete restrict,
 foreign key(organization_id,accepted_by)
  references public.memberships(organization_id,actor_id) on delete restrict
);
alter table public.commissioning_acceptances enable row level security;
alter table public.commissioning_acceptances force row level security;
drop policy if exists commissioning_acceptances_service_only on public.commissioning_acceptances;
create policy commissioning_acceptances_service_only on public.commissioning_acceptances
 for all to service_role using(true) with check(true);
revoke all on public.commissioning_acceptances from anon,authenticated;
grant select,insert on public.commissioning_acceptances to service_role;
create or replace function public.reject_commissioning_acceptance_mutation() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin raise exception 'COMMISSIONING_ACCEPTANCE_IMMUTABLE'; end $$;
drop trigger if exists commissioning_acceptances_append_only on public.commissioning_acceptances;
create trigger commissioning_acceptances_append_only before update or delete on public.commissioning_acceptances
 for each row execute function public.reject_commissioning_acceptance_mutation();
revoke update,delete,truncate on public.commissioning_acceptances from service_role;

create or replace function public.accept_commissioning_run(
 p_organization_id uuid,p_run_id uuid,p_actor_id uuid,
 p_acceptance_statement text,p_evidence jsonb
) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare v_run public.commissioning_runs%rowtype; v_required_count integer; v_failed_count integer; v_test_performed_by_actor boolean; v_acceptance public.commissioning_acceptances%rowtype;
begin
 if p_organization_id is null or p_run_id is null or p_actor_id is null
  or length(btrim(coalesce(p_acceptance_statement,''))) not between 1 and 2000
  or jsonb_typeof(coalesce(p_evidence,'null'::jsonb))<>'array'
  or jsonb_array_length(coalesce(p_evidence,'[]'::jsonb))=0
  or exists(select 1 from jsonb_array_elements(coalesce(p_evidence,'[]'::jsonb)) as evidence_item(value)
    where jsonb_typeof(evidence_item.value)<>'object' or nullif(btrim(evidence_item.value->>'type'),'') is null or nullif(btrim(evidence_item.value->>'reference'),'') is null)
 then raise exception 'COMMISSIONING_ACCEPTANCE_INVALID'; end if;

 select * into v_run from public.commissioning_runs
  where organization_id=p_organization_id and id=p_run_id for update;
 if not found then raise exception 'COMMISSIONING_RUN_NOT_FOUND'; end if;
 if v_run.status<>'PASSED' then raise exception 'COMMISSIONING_RUN_NOT_READY_FOR_ACCEPTANCE'; end if;

 select count(*) into v_required_count from public.commissioning_test_results
  where organization_id=p_organization_id and commissioning_run_id=p_run_id and is_required;
 if v_required_count=0 then raise exception 'COMMISSIONING_REQUIRED_TESTS_MISSING'; end if;
 select count(*) into v_failed_count from public.commissioning_test_results
  where organization_id=p_organization_id and commissioning_run_id=p_run_id and is_required and result<>'PASS';
 if v_failed_count>0 then raise exception 'COMMISSIONING_REQUIRED_TESTS_NOT_PASSED'; end if;
 select exists(select 1 from public.commissioning_test_results
  where organization_id=p_organization_id and commissioning_run_id=p_run_id and performed_by=p_actor_id)
  into v_test_performed_by_actor;
 if v_test_performed_by_actor then raise exception 'COMMISSIONING_ACCEPTOR_MUST_BE_INDEPENDENT'; end if;

 insert into public.commissioning_acceptances(organization_id,commissioning_run_id,accepted_by,acceptance_statement,evidence)
 values(p_organization_id,p_run_id,p_actor_id,btrim(p_acceptance_statement),p_evidence)
 returning * into v_acceptance;
 update public.commissioning_runs set status='ACCEPTED',
  outcome=btrim(p_acceptance_statement),evidence=p_evidence,last_actor_id=p_actor_id,
  resolved_at=now(),updated_at=now()
 where organization_id=p_organization_id and id=p_run_id returning * into v_run;
 return jsonb_build_object('acceptance',to_jsonb(v_acceptance),'run',to_jsonb(v_run));
end $$;
revoke all on function public.accept_commissioning_run(uuid,uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.accept_commissioning_run(uuid,uuid,uuid,text,jsonb) to service_role;
