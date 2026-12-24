-- Isolated test database only; every fixture is rolled back.
begin;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
do $test$
declare org uuid:=gen_random_uuid(); actor uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid(); member uuid:=gen_random_uuid(); role_id uuid;
 contract uuid:=gen_random_uuid(); action_id uuid:=gen_random_uuid(); other_action uuid:=gen_random_uuid();
 item public.work_items%rowtype; again public.work_items%rowtype; due timestamptz:=date_trunc('day',now())-interval '2 days';
begin
 select id into strict role_id from public.roles where key='OWNER';
 insert into public.actors(id) values(actor),(outsider);
 insert into public.organizations(id,name,created_by_actor_id) values(org,'CI rollback contract work',actor);
 insert into public.memberships(id,organization_id,actor_id,role_id) values(member,org,actor,role_id);
 insert into public.membership_roles(membership_id,role_id) values(member,role_id) on conflict do nothing;
 insert into public.organization_capabilities(organization_id,capability_key,status) values(org,'CONTRACT_MANAGEMENT','ENABLED');
 insert into public.contracts(id,organization_id,created_by,title,contract_type,status,obligations)
 values(contract,org,actor,'CI agreement','SERVICE','ACTIVE',jsonb_build_array(jsonb_build_object('id',action_id,'title','Agreed site review','status','OPEN','ownerId',actor,'dueAt',to_char(due,'YYYY-MM-DD'))));
 select * into item from public.create_contract_action_work(org,actor,contract,action_id);
 select * into again from public.create_contract_action_work(org,actor,contract,action_id);
 assert item.id=again.id,'Repeated handoff must reopen the same task';
 assert item.due_at=due and item.priority='HIGH' and item.assigned_actor_id=actor,'Overdue deadline and saved owner must survive';
 assert (select count(*)=1 from public.contract_action_work_links where organization_id=org),'A durable source link must exist';
 assert (select count(*)=1 from public.work_items where organization_id=org),'No duplicate task';
 begin
  perform public.create_contract_action_work(org,outsider,contract,action_id);raise exception 'Expected authority guard';
 exception when raise_exception then if sqlerrm<>'CONTRACT_WORK_AUTHORITY_REQUIRED' then raise;end if;end;
 update public.organization_capabilities set status='DISABLED' where organization_id=org;
 begin
  perform public.create_contract_action_work(org,actor,contract,action_id);raise exception 'Expected activation guard';
 exception when raise_exception then if sqlerrm<>'CAPABILITY_NOT_ENABLED' then raise;end if;end;
 update public.organization_capabilities set status='ENABLED' where organization_id=org;
 select * into again from public.transition_independent_work_item(org,actor,item.id,'IN_PROGRESS',null,null);
 select * into again from public.transition_independent_work_item(org,actor,item.id,'COMPLETED','The agreed site review has been completed with recorded observations.',null);
 assert again.status='COMPLETED','Existing Work execution must remain usable';
 assert (select obligations->0->>'status'='OPEN' from public.contracts where id=contract),'Task completion is not contract fulfilment';
 select * into again from public.create_contract_action_work(org,actor,contract,action_id);
 assert again.status='COMPLETED','Reopening must return current task status';
 assert (select count(*)>0 from public.work_item_evidence where work_item_id=item.id),'Existing completion evidence ledger must be used';
 update public.contracts set obligations=obligations||jsonb_build_array(jsonb_build_object('id',other_action,'title','Cancelled action','status','CANCELLED')) where id=contract;
 begin
  perform public.create_contract_action_work(org,actor,contract,other_action);raise exception 'Expected terminal guard';
 exception when raise_exception then if sqlerrm<>'CONTRACT_ACTION_TERMINAL' then raise;end if;end;
 -- Adopt a task from the previous UI without producing a second task.
 update public.contracts set obligations=obligations||jsonb_build_array(jsonb_build_object('id',gen_random_uuid(),'title','Legacy action','status','OPEN')) where id=contract;
 select (obligations->2->>'id')::uuid into other_action from public.contracts where id=contract;
 select * into item from public.create_independent_work_item(org,actor,'Contract action: Legacy action','INVESTIGATE','NORMAL',
  'Follow up on contract action '||other_action::text||' for agreement '||contract::text||'.',null,null,null,null,null,'contract-action-followup:'||other_action::text,null);
 select * into again from public.create_contract_action_work(org,actor,contract,other_action);
 assert again.id=item.id and (select count(*)=2 from public.work_items where organization_id=org),'Legacy handoff must reuse its task';
 update public.contracts set status='TERMINATED' where id=contract;
 select * into again from public.create_contract_action_work(org,actor,contract,other_action);
 assert again.id=item.id,'Ended agreements retain access to existing work';
 assert not has_function_privilege('authenticated','public.create_contract_action_work(uuid,uuid,uuid,uuid,text)','EXECUTE'),'RPC must remain service-only';
 assert not has_table_privilege('authenticated','public.contract_action_work_links','SELECT'),'Links must use permission checked API';
 perform set_config('enerlectra.contract_work_acceptance','idempotency, persisted source, overdue date, assignment, authority, activation, existing work execution/evidence, independent agreement status, terminal action and service-only access passed',true);
end;
$test$;
select current_setting('enerlectra.contract_work_acceptance') as verified;
rollback;
