-- Typed commissioning checks and atomic acceptance gate.
create table if not exists public.commissioning_test_results (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null,
 commissioning_run_id uuid not null,
 test_code text not null check(length(btrim(test_code)) between 1 and 100),
 test_name text not null check(length(btrim(test_name)) between 1 and 200),
 result text not null check(result in ('PASS','FAIL','NOT_APPLICABLE')),
 is_required boolean not null default true,
 measured_value jsonb,
 acceptance_criteria jsonb not null default '{}'::jsonb check(jsonb_typeof(acceptance_criteria)='object'),
 evidence jsonb not null check(jsonb_typeof(evidence)='array' and jsonb_array_length(evidence)>0),
 performed_by uuid not null,
 performed_at timestamptz not null default now(),
 unique(organization_id,id),
 foreign key(organization_id,commissioning_run_id)
  references public.commissioning_runs(organization_id,id) on delete restrict
);
create index if not exists commissioning_test_results_run_idx
 on public.commissioning_test_results(organization_id,commissioning_run_id,performed_at);
alter table public.commissioning_test_results enable row level security;
alter table public.commissioning_test_results force row level security;
drop policy if exists commissioning_test_results_service_only on public.commissioning_test_results;
create policy commissioning_test_results_service_only on public.commissioning_test_results
 for all to service_role using(true) with check(true);
revoke all on public.commissioning_test_results from anon,authenticated;
grant all on public.commissioning_test_results to service_role;
create or replace function public.reject_commissioning_test_mutation() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin raise exception 'COMMISSIONING_TEST_RESULT_IMMUTABLE'; end $$;
drop trigger if exists commissioning_test_results_append_only on public.commissioning_test_results;
create trigger commissioning_test_results_append_only before update or delete on public.commissioning_test_results
 for each row execute function public.reject_commissioning_test_mutation();
revoke update,delete,truncate on public.commissioning_test_results from service_role;

create or replace function public.record_commissioning_test(
 p_organization_id uuid,p_run_id uuid,p_actor_id uuid,p_test_code text,p_test_name text,
 p_result text,p_is_required boolean,p_measured_value jsonb,p_acceptance_criteria jsonb,
 p_evidence jsonb,p_finalize boolean
) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare v_run public.commissioning_runs%rowtype; v_test public.commissioning_test_results%rowtype;
 v_failed boolean; v_required_count integer;
begin
 if p_organization_id is null or p_run_id is null or p_actor_id is null
  or length(btrim(coalesce(p_test_code,''))) not between 1 and 100
  or length(btrim(coalesce(p_test_name,''))) not between 1 and 200
  or p_result is null or p_result not in ('PASS','FAIL','NOT_APPLICABLE')
  or p_is_required is null or p_finalize is null
  or (p_is_required and p_result='NOT_APPLICABLE')
  or jsonb_typeof(coalesce(p_acceptance_criteria,'{}'::jsonb))<>'object'
  or jsonb_typeof(coalesce(p_evidence,'null'::jsonb))<>'array'
  or jsonb_array_length(coalesce(p_evidence,'[]'::jsonb))=0 then
  if p_is_required and p_result='NOT_APPLICABLE' then
   raise exception 'COMMISSIONING_REQUIRED_TEST_CANNOT_BE_NOT_APPLICABLE';
  end if;
  raise exception 'COMMISSIONING_TEST_INVALID';
 end if;
 select * into v_run from public.commissioning_runs
  where organization_id=p_organization_id and id=p_run_id for update;
 if not found then raise exception 'COMMISSIONING_RUN_NOT_FOUND'; end if;
 if v_run.status not in ('IN_PROGRESS','REQUIRES_RETEST') then
  raise exception 'COMMISSIONING_RUN_NOT_EXECUTABLE';
 end if;
 insert into public.commissioning_test_results(organization_id,commissioning_run_id,test_code,test_name,result,is_required,measured_value,acceptance_criteria,evidence,performed_by)
 values(p_organization_id,p_run_id,btrim(p_test_code),btrim(p_test_name),p_result,p_is_required,p_measured_value,coalesce(p_acceptance_criteria,'{}'::jsonb),p_evidence,p_actor_id)
 returning * into v_test;
 if p_finalize then
  select count(*) into v_required_count from public.commissioning_test_results
    where organization_id=p_organization_id and commissioning_run_id=p_run_id and is_required;
  if v_required_count=0 then
   raise exception 'COMMISSIONING_REQUIRED_TESTS_MISSING';
  end if;
  select exists(select 1 from public.commissioning_test_results
    where organization_id=p_organization_id and commissioning_run_id=p_run_id
      and is_required and result='FAIL') into v_failed;
  update public.commissioning_runs set status=case when v_failed then 'FAILED' else 'PASSED' end,
    outcome=case when v_failed then 'One or more required commissioning checks failed' else 'All recorded required commissioning checks passed' end,
    last_actor_id=p_actor_id,updated_at=now()
   where organization_id=p_organization_id and id=p_run_id returning * into v_run;
 end if;
 return jsonb_build_object('test',to_jsonb(v_test),'runStatus',v_run.status,'finalized',p_finalize);
end $$;
revoke all on function public.record_commissioning_test(uuid,uuid,uuid,text,text,text,boolean,jsonb,jsonb,jsonb,boolean) from public,anon,authenticated;
grant execute on function public.record_commissioning_test(uuid,uuid,uuid,text,text,text,boolean,jsonb,jsonb,jsonb,boolean) to service_role;
