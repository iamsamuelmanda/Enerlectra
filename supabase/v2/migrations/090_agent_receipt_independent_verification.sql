-- 090: append-only association between successful execution receipts and independent verification.
create unique index if not exists verifications_organization_id_id_uq
  on public.verifications(organization_id,id);

create table public.agent_execution_receipt_verifications (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null,
 receipt_id uuid not null,
 verification_id uuid not null,
 linked_at timestamptz not null default now(),
 unique(organization_id,id),
 unique(organization_id,receipt_id),
 unique(organization_id,verification_id),
 constraint agent_receipt_verifications_receipt_fk
  foreign key(organization_id,receipt_id)
  references public.agent_execution_receipts(organization_id,id) on delete restrict,
 constraint agent_receipt_verifications_verification_fk
  foreign key(organization_id,verification_id)
  references public.verifications(organization_id,id) on delete restrict
);

alter table public.agent_execution_receipt_verifications enable row level security;
alter table public.agent_execution_receipt_verifications force row level security;
create policy agent_receipt_verifications_service_only
 on public.agent_execution_receipt_verifications for all to service_role
 using(true) with check(true);
revoke all on public.agent_execution_receipt_verifications from anon,authenticated;
grant all on public.agent_execution_receipt_verifications to service_role;

create trigger agent_receipt_verifications_append_only
 before update or delete on public.agent_execution_receipt_verifications
 for each row execute function public.reject_agent_evidence_mutation();
revoke truncate on public.agent_execution_receipt_verifications from service_role;

create or replace function public.link_agent_execution_receipt_verification(
 p_organization_id uuid,p_receipt_id uuid,p_verification_id uuid,p_verified_by_actor_id uuid
)
returns text
language plpgsql security invoker set search_path=pg_catalog,public
as $$
declare
 v_receipt public.agent_execution_receipts%rowtype;
 v_verification public.verifications%rowtype;
 v_action public.actions%rowtype;
 v_existing public.agent_execution_receipt_verifications%rowtype;
begin
 if p_organization_id is null or p_receipt_id is null or p_verification_id is null or p_verified_by_actor_id is null then
  raise exception 'AGENT_RECEIPT_VERIFICATION_IDENTITIES_REQUIRED';
 end if;

 select * into v_receipt from public.agent_execution_receipts
  where id=p_receipt_id and organization_id=p_organization_id;
 if not found then raise exception 'AGENT_EXECUTION_RECEIPT_NOT_FOUND'; end if;
 if v_receipt.receipt_type<>'SYSTEM_ACTION_SUCCEEDED' then raise exception 'AGENT_RECEIPT_NOT_SUCCESSFUL'; end if;

 select * into v_verification from public.verifications
  where id=p_verification_id and organization_id=p_organization_id;
 if not found then raise exception 'AGENT_RECEIPT_VERIFICATION_NOT_FOUND'; end if;
 if v_verification.status<>'VERIFIED' or v_verification.action_id is distinct from v_receipt.action_id
  or v_verification.verified_by_actor_id is distinct from p_verified_by_actor_id
  or (v_verification.observation_id is null and v_verification.event_id is null) then
  raise exception 'AGENT_RECEIPT_INDEPENDENT_VERIFICATION_REQUIRED';
 end if;

 if v_verification.observation_id is not null and not exists(
  select 1 from public.observations o where o.id=v_verification.observation_id and o.organization_id=p_organization_id
 ) then raise exception 'AGENT_RECEIPT_VERIFICATION_EVIDENCE_TENANT_MISMATCH'; end if;
 if v_verification.event_id is not null and not exists(
  select 1 from public.events e where e.id=v_verification.event_id and e.organization_id=p_organization_id
 ) then raise exception 'AGENT_RECEIPT_VERIFICATION_EVIDENCE_TENANT_MISMATCH'; end if;

 select * into v_action from public.actions
  where id=v_receipt.action_id and organization_id=p_organization_id;
 if not found or v_action.status<>'SUCCEEDED' then raise exception 'AGENT_RECEIPT_ACTION_NOT_SUCCESSFUL'; end if;
 if p_verified_by_actor_id in (v_action.requested_by_actor_id,v_action.authorized_by_actor_id) then
  raise exception 'AGENT_RECEIPT_VERIFIER_NOT_INDEPENDENT';
 end if;
 if not exists(
  select 1 from public.memberships m
   join public.actors a on a.id=m.actor_id
   join public.membership_roles mr on mr.membership_id=m.id
   join public.role_permissions rp on rp.role_id=mr.role_id
   join public.permissions p on p.id=rp.permission_id
  where m.organization_id=p_organization_id and m.actor_id=p_verified_by_actor_id
   and m.status='ACTIVE' and a.status='ACTIVE' and p.key='verification.write'
 ) then raise exception 'AGENT_RECEIPT_VERIFIER_NOT_AUTHORIZED'; end if;

 select * into v_existing from public.agent_execution_receipt_verifications
  where organization_id=p_organization_id and receipt_id=p_receipt_id;
 if found then
  if v_existing.verification_id=p_verification_id then return 'ALREADY_LINKED'; end if;
  raise exception 'AGENT_RECEIPT_ALREADY_LINKED_TO_DIFFERENT_VERIFICATION';
 end if;

 insert into public.agent_execution_receipt_verifications(organization_id,receipt_id,verification_id)
 values(p_organization_id,p_receipt_id,p_verification_id);
 return 'LINKED';
end;
$$;

revoke all on function public.link_agent_execution_receipt_verification(uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.link_agent_execution_receipt_verification(uuid,uuid,uuid,uuid) to service_role;
