-- Append-only relationship revisions on an agreement. People remain in parties;
-- the rows here never grant a membership, permission, or authority to send.
create table public.agreement_operating_relationships (
 organization_id uuid not null,
 contract_id uuid not null,
 role_key text not null check(role_key in ('PAYER','SERVICE_CONTACT','END_USER')),
 revision integer not null check(revision > 0),
 party_id uuid,
 party_label text,
 evidence_reference text not null check(length(btrim(evidence_reference)) between 1 and 300),
 recorded_by uuid not null,
 recorded_at timestamptz not null default clock_timestamp(),
 primary key(organization_id,contract_id,role_key,revision),
 foreign key(organization_id,contract_id) references public.contracts(organization_id,id) on delete cascade,
 foreign key(organization_id,party_id) references public.parties(organization_id,id),
 check((party_id is null and party_label is null) or (party_id is not null and nullif(btrim(party_label),'') is not null))
);
-- Narrow exact-match lookup for open service records.
create index contracts_active_operating_context_idx
 on public.contracts(organization_id,customer_id,site_id)
 where status='ACTIVE' and customer_id is not null and site_id is not null;
alter table public.agreement_operating_relationships enable row level security;
alter table public.agreement_operating_relationships force row level security;
revoke all on public.agreement_operating_relationships from public,anon,authenticated,service_role;
grant select,insert on public.agreement_operating_relationships to service_role;
create policy service_relationship_read on public.agreement_operating_relationships for select to service_role using(true);
create policy service_relationship_append on public.agreement_operating_relationships for insert to service_role with check(true);

create function public.record_agreement_operating_relationship(
 p_org uuid,p_contract uuid,p_actor uuid,p_role text,p_party uuid,p_evidence text,p_expected_revision integer
) returns public.agreement_operating_relationships
language plpgsql security invoker set search_path='' as $$
declare
 current_row public.agreement_operating_relationships%rowtype;
 saved public.agreement_operating_relationships%rowtype;
 party_name text;
 contract_status text;
 agreement_found boolean;
 required_permission text;
begin
 if p_role is null or p_role not in ('PAYER','SERVICE_CONTACT','END_USER')
    or p_expected_revision is null or p_expected_revision < 0 or p_expected_revision >= 2147483647
    or coalesce(length(btrim(p_evidence)),0) not between 1 and 300 then
  raise exception 'AGREEMENT_RELATIONSHIP_INVALID';
 end if;
 -- Serialize this agreement first: changes to membership, grants or the
 -- capability that commit while this lock is pending must be observed below.
 select status into contract_status from public.contracts where organization_id=p_org and id=p_contract for update;
 agreement_found := found;
 -- Keep the verified scope and each grant stable until the revision commits.
 -- The Service API resolves the caller before invoking this service-only RPC;
 -- these are the same authoritative relationships at the transactional boundary.
 perform 1 from public.organizations o
 join public.memberships m on m.organization_id=o.id
 join public.actors a on a.id=m.actor_id
 where o.id=p_org and o.status='ACTIVE' and m.status='ACTIVE'
  and a.id=p_actor and a.status='ACTIVE' and a.actor_type='HUMAN' and a.auth_user_id is not null
 for share of o,m,a;
 if not found then raise exception 'AGREEMENT_RELATIONSHIP_AUTHORITY_REQUIRED' using errcode='42501'; end if;
 foreach required_permission in array array['organization.manage','customer.read','relationship.read','relationship.write'] loop
  perform 1 from public.memberships m
  join public.membership_roles mr on mr.membership_id=m.id
  join public.role_permissions rp on rp.role_id=mr.role_id
  join public.permissions p on p.id=rp.permission_id
  where m.organization_id=p_org and m.actor_id=p_actor and m.status='ACTIVE' and p.key=required_permission
  for share of m,mr,rp,p;
  if not found then raise exception 'AGREEMENT_RELATIONSHIP_AUTHORITY_REQUIRED' using errcode='42501'; end if;
 end loop;
 perform 1 from public.organization_capabilities c
 where c.organization_id=p_org and c.capability_key='CONTRACT_MANAGEMENT' and c.status='ENABLED'
 for share of c;
 if not found then raise exception 'AGREEMENT_RELATIONSHIP_DISABLED'; end if;
 if not agreement_found then raise exception 'AGREEMENT_RELATIONSHIP_NOT_FOUND'; end if;
 if contract_status in ('EXPIRED','TERMINATED') then raise exception 'AGREEMENT_RELATIONSHIP_LOCKED'; end if;
 select * into current_row from public.agreement_operating_relationships
 where organization_id=p_org and contract_id=p_contract and role_key=p_role
 order by revision desc limit 1;
 -- Idempotent retry after a lost response, but never publish older evidence over a concurrent edit.
 if current_row.revision is not null and current_row.party_id is not distinct from p_party
    and current_row.evidence_reference=btrim(p_evidence)
    and p_expected_revision in (current_row.revision,current_row.revision-1) then return current_row; end if;
 if coalesce(current_row.revision,0)<>p_expected_revision then raise exception 'AGREEMENT_RELATIONSHIP_CONFLICT'; end if;
 if p_party is not null then
  select display_name into party_name from public.parties where organization_id=p_org and id=p_party;
  if not found then raise exception 'AGREEMENT_RELATIONSHIP_PARTY_NOT_FOUND'; end if;
 end if;
 insert into public.agreement_operating_relationships
  (organization_id,contract_id,role_key,revision,party_id,party_label,evidence_reference,recorded_by)
 values(p_org,p_contract,p_role,p_expected_revision+1,p_party,party_name,btrim(p_evidence),p_actor)
 returning * into saved;
 return saved;
end;
$$;
revoke all on function public.record_agreement_operating_relationship(uuid,uuid,uuid,text,uuid,text,integer) from public,anon,authenticated;
grant execute on function public.record_agreement_operating_relationship(uuid,uuid,uuid,text,uuid,text,integer) to service_role;
