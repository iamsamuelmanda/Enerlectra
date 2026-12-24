-- Keep every attempt as evidence. A later required pass clears only the same check.
create or replace function public.commissioning_has_unresolved_failure(p_org uuid,p_run uuid)
returns boolean language sql stable security invoker set search_path=pg_catalog as $$
 select exists (
   select 1 from public.commissioning_test_results failed
   where failed.organization_id=p_org and failed.commissioning_run_id=p_run
     and failed.is_required and failed.result <> 'PASS'
     and not exists (
       select 1 from public.commissioning_test_results passed
       where passed.organization_id=failed.organization_id
         and passed.commissioning_run_id=failed.commissioning_run_id
         and passed.test_code=failed.test_code and passed.is_required
         and passed.result='PASS' and passed.performed_at>failed.performed_at
     )
 );
$$;
revoke all on function public.commissioning_has_unresolved_failure(uuid,uuid) from public,anon,authenticated;
grant execute on function public.commissioning_has_unresolved_failure(uuid,uuid) to service_role;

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
 insert into public.commissioning_test_results(organization_id,commissioning_run_id,test_code,test_name,result,is_required,measured_value,acceptance_criteria,evidence,performed_by,performed_at)
 values(p_organization_id,p_run_id,btrim(p_test_code),btrim(p_test_name),p_result,p_is_required,p_measured_value,coalesce(p_acceptance_criteria,'{}'::jsonb),p_evidence,p_actor_id,clock_timestamp())
 returning * into v_test;
 if p_finalize then
  select count(*) into v_required_count from public.commissioning_test_results
    where organization_id=p_organization_id and commissioning_run_id=p_run_id and is_required;
  if v_required_count=0 then
   raise exception 'COMMISSIONING_REQUIRED_TESTS_MISSING';
  end if;
  select public.commissioning_has_unresolved_failure(p_organization_id,p_run_id) into v_failed;
  update public.commissioning_runs set status=case when v_failed then 'FAILED' else 'PASSED' end,
    outcome=case when v_failed then 'One or more required commissioning checks failed' else 'All recorded required commissioning checks passed' end,
    last_actor_id=p_actor_id,updated_at=now()
   where organization_id=p_organization_id and id=p_run_id returning * into v_run;
 end if;
 return jsonb_build_object('test',to_jsonb(v_test),'runStatus',v_run.status,'finalized',p_finalize);
end $$;
revoke all on function public.record_commissioning_test(uuid,uuid,uuid,text,text,text,boolean,jsonb,jsonb,jsonb,boolean) from public,anon,authenticated;
grant execute on function public.record_commissioning_test(uuid,uuid,uuid,text,text,text,boolean,jsonb,jsonb,jsonb,boolean) to service_role;

create or replace function public.accept_commissioning_run(
 p_organization_id uuid,p_run_id uuid,p_actor_id uuid,
 p_acceptance_statement text,p_evidence jsonb
) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare v_run public.commissioning_runs%rowtype; v_required_count integer; v_test_performed_by_actor boolean; v_acceptance public.commissioning_acceptances%rowtype;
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
 if public.commissioning_has_unresolved_failure(p_organization_id,p_run_id) then raise exception 'COMMISSIONING_REQUIRED_TESTS_NOT_PASSED'; end if;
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
