-- Isolated project only. All scheduling, Work and audit fixtures roll back.
begin;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
do $test$
declare org uuid:=gen_random_uuid();actor uuid:=gen_random_uuid();colleague uuid:=gen_random_uuid();outsider uuid:=gen_random_uuid();
 member uuid:=gen_random_uuid();colleague_member uuid:=gen_random_uuid();role_id uuid;site uuid:=gen_random_uuid();
 plan uuid:=gen_random_uuid();single_plan uuid:=gen_random_uuid();legacy_plan uuid:=gen_random_uuid();bad_plan uuid:=gen_random_uuid();overflow_plan uuid:=gen_random_uuid();
 due timestamptz:='2026-01-01T10:15:00.123456Z';legacy_due timestamptz:='2026-01-02T10:15:00.123456Z';r jsonb;r2 jsonb;work_id uuid;legacy_work public.work_items%rowtype;before_work bigint;before_links bigint;
begin
 select id into strict role_id from public.roles where key='OWNER';
 insert into public.actors(id) values(actor),(colleague),(outsider);
 insert into public.organizations(id,name,created_by_actor_id) values(org,'CI rollback maintenance occurrences',actor);
 insert into public.memberships(id,organization_id,actor_id,role_id) values(member,org,actor,role_id),(colleague_member,org,colleague,role_id);
 insert into public.membership_roles(membership_id,role_id) values(member,role_id),(colleague_member,role_id) on conflict do nothing;
 insert into public.organization_capabilities(organization_id,capability_key,status) values(org,'MAINTENANCE','ENABLED');
 insert into public.sites(id,organization_id,name) values(site,org,'CI maintenance site');
 insert into public.maintenance_plans(id,organization_id,site_id,maintenance_type,recurrence,title,status,owner_id,due_at,created_by,last_actor_id)
 values(plan,org,site,'PREVENTIVE','{"intervalDays":30}','CI recurring equipment inspection','ACTIVE',actor,due,actor,actor);
 r:=public.schedule_maintenance_occurrence(org,actor,plan,due,'rollback-maintenance');work_id:=(r->'work'->>'id')::uuid;
 assert (r->'work'->>'due_at')::timestamptz=due,'Overdue deadlines retain original time and microseconds';
 assert r->'work'->>'assigned_actor_id'=actor::text,'A configured owner must not be silently removed';
 assert (r->'maintenancePlan'->>'due_at')::timestamptz=due+interval '720 hours','Advance one interval without discarding missed dates';
 assert (r->'maintenancePlan'->>'due_at')::timestamptz<now(),'Overdue backlog remains visible';
 r2:=public.schedule_maintenance_occurrence(org,colleague,plan,due,'retry-by-colleague');
 assert r2->'work'->>'id'=work_id::text and r2->>'created'='false','Another authorised colleague reuses the same occurrence';
 assert (select count(*)=1 from public.maintenance_work_occurrences where organization_id=org),'Retry adds no occurrence';
 begin
  perform public.schedule_maintenance_occurrence(org,outsider,plan,due);raise exception 'Expected active member guard';
 exception when raise_exception then if sqlerrm<>'MAINTENANCE_WORK_AUTHORITY_REQUIRED' then raise;end if;end;
 begin
  perform public.schedule_maintenance_occurrence(org,actor,gen_random_uuid(),due);raise exception 'Expected scoped plan lookup';
 exception when raise_exception then if sqlerrm<>'MAINTENANCE_PLAN_NOT_FOUND' then raise;end if;end;
 begin
  perform public.schedule_maintenance_occurrence(org,actor,plan,due+interval '1 day');raise exception 'Expected stale date guard';
 exception when raise_exception then if sqlerrm<>'MAINTENANCE_PLAN_CHANGED' then raise;end if;end;
 update public.organization_capabilities set status='DISABLED' where organization_id=org and capability_key='MAINTENANCE';
 begin
  perform public.schedule_maintenance_occurrence(org,actor,plan,due);raise exception 'Expected disabled capability guard';
 exception when raise_exception then if sqlerrm<>'CAPABILITY_NOT_ENABLED' then raise;end if;end;
 update public.organization_capabilities set status='ENABLED' where organization_id=org and capability_key='MAINTENANCE';
 update public.maintenance_plans set status='PAUSED' where organization_id=org and id=plan;
 r2:=public.schedule_maintenance_occurrence(org,actor,plan,due);assert r2->'work'->>'id'=work_id::text,'Paused plans retain receipts for already-created work';
 begin
  perform public.schedule_maintenance_occurrence(org,actor,plan,due+interval '720 hours');raise exception 'Expected paused plan guard';
 exception when raise_exception then if sqlerrm<>'MAINTENANCE_PLAN_NOT_ACTIVE' then raise;end if;end;
 update public.maintenance_plans set status='ACTIVE' where organization_id=org and id=plan;
 update public.memberships set status='SUSPENDED' where id=member;
 begin
  perform public.schedule_maintenance_occurrence(org,colleague,plan,due+interval '720 hours');raise exception 'Expected active owner guard';
 exception when raise_exception then if sqlerrm<>'ASSIGNED_ACTOR_NOT_ACTIVE_MEMBER' then raise;end if;end;
 begin
  perform public.schedule_maintenance_occurrence(org,actor,plan,due);raise exception 'Expected current membership guard';
 exception when raise_exception then if sqlerrm<>'MAINTENANCE_WORK_AUTHORITY_REQUIRED' then raise;end if;end;
 update public.memberships set status='ACTIVE' where id=member;
 r2:=public.schedule_maintenance_occurrence(org,colleague,plan,due+interval '720 hours');assert r2->'work'->>'id'<>work_id::text,'The next deliberately chosen occurrence has its own work';
 assert (select count(*)=2 from public.maintenance_work_occurrences where organization_id=org),'Exactly two occurrence links';
 -- Unsupported recurrence settings cannot silently become one-time work.
 update public.maintenance_plans set recurrence='{"weekly":true}' where id=plan;
 begin
  perform public.schedule_maintenance_occurrence(org,actor,plan,(select due_at from public.maintenance_plans where id=plan));raise exception 'Expected unsupported recurrence guard';
 exception when raise_exception then if sqlerrm<>'MAINTENANCE_RECURRENCE_INVALID' then raise;end if;end;
 update public.maintenance_plans set recurrence='{"intervalDays":30}' where id=plan;
 -- One-time plans use the same handoff and keep their target date.
 insert into public.maintenance_plans(id,organization_id,site_id,maintenance_type,recurrence,title,status,owner_id,due_at,created_by,last_actor_id)
 values(single_plan,org,site,'CORRECTIVE','{}','CI one-time repair','ACTIVE',actor,due,actor,actor);
 r:=public.schedule_maintenance_occurrence(org,actor,single_plan,due);
 assert (r->'maintenancePlan'->>'due_at')::timestamptz=due and r->'occurrence'->>'next_due_at' is null,'One-time work retains its deadline without inventing a recurrence';
 r2:=public.schedule_maintenance_occurrence(org,colleague,single_plan,due);assert r2->'work'->>'id'=r->'work'->>'id','One-time retries reuse the same task';
 -- Compatible old-key work is retained, including its historically recorded deadline.
 insert into public.maintenance_plans(id,organization_id,site_id,maintenance_type,recurrence,title,status,owner_id,due_at,created_by,last_actor_id)
 values(legacy_plan,org,site,'PREVENTIVE','{"intervalDays":30}','CI legacy inspection','ACTIVE',actor,legacy_due,actor,actor);
 select * into legacy_work from public.create_independent_work_item(org,actor,'Maintenance: CI legacy inspection · 2026-01-02','VISIT_SITE','NORMAL',
 'Scheduled from maintenance plan '||legacy_plan::text||'. Planned for 2026-01-02.',null,site,null,actor,legacy_due+interval '1 minute','maintenance-plan:'||legacy_plan::text||':2026-01-02');
 r:=public.schedule_maintenance_occurrence(org,colleague,legacy_plan,legacy_due);
 assert r->'work'->>'id'=legacy_work.id::text and r->'occurrence'->>'adopted_legacy'='true','Compatible legacy tasks are not duplicated';
 assert (r->'work'->>'due_at')::timestamptz=legacy_due+interval '1 minute','Do not rewrite previously recorded task dates';
 -- Unrelated source-key collisions do not advance a plan or claim the task.
 insert into public.maintenance_plans(id,organization_id,site_id,maintenance_type,recurrence,title,status,owner_id,due_at,created_by,last_actor_id)
 values(bad_plan,org,site,'PREVENTIVE','{"intervalDays":30}','CI source conflict','ACTIVE',actor,due,actor,actor);
 perform public.create_independent_work_item(org,actor,'Unrelated generic task','VISIT_SITE','NORMAL',null,null,site,null,actor,due,'maintenance-plan:'||bad_plan::text||':2026-01-01');
 begin
  perform public.schedule_maintenance_occurrence(org,actor,bad_plan,due);raise exception 'Expected reserved source conflict';
 exception when raise_exception then if sqlerrm<>'MAINTENANCE_WORK_SOURCE_CONFLICT' then raise;end if;end;
 assert not exists(select 1 from public.maintenance_work_occurrences where organization_id=org and maintenance_plan_id=bad_plan),'Conflict creates no source link';
 assert (select due_at=due from public.maintenance_plans where id=bad_plan),'Conflict does not advance the plan';
 -- A failure after Work creation must roll back the task and its events as well.
 insert into public.maintenance_plans(id,organization_id,site_id,maintenance_type,recurrence,title,status,owner_id,due_at,created_by,last_actor_id)
 values(overflow_plan,org,site,'PREVENTIVE','{"intervalDays":365}','CI rollback after creation','ACTIVE',actor,'294276-12-31T00:00:00Z',actor,actor);
 select count(*) into before_work from public.work_items where organization_id=org;
 select count(*) into before_links from public.maintenance_work_occurrences where organization_id=org;
 begin
  perform public.schedule_maintenance_occurrence(org,actor,overflow_plan,'294276-12-31T00:00:00Z');raise exception 'Expected timestamp overflow after task creation';
 exception when datetime_field_overflow then null;end;
 assert (select count(*)=before_work from public.work_items where organization_id=org),'Failed advancement leaves no task';
 assert (select count(*)=before_links from public.maintenance_work_occurrences where organization_id=org),'Failed advancement leaves no occurrence';
 assert not has_table_privilege('authenticated','public.maintenance_work_occurrences','SELECT'),'No direct browser read';
 assert not has_table_privilege('service_role','public.maintenance_work_occurrences','UPDATE') and not has_table_privilege('service_role','public.maintenance_work_occurrences','TRUNCATE'),'Service grants cannot rewrite occurrence history';
 assert not has_function_privilege('authenticated','public.schedule_maintenance_occurrence(uuid,uuid,uuid,timestamptz,text)','EXECUTE'),'Browser cannot impersonate scheduling actors';
end;
$test$;
rollback;
