-- 151: tenant-scoped party and relationship foundation.
-- Additive compatibility layer: existing customers and operational customer_id
-- references remain authoritative until capability consumers migrate deliberately.

create table public.parties (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  party_kind text not null check (party_kind in ('PERSON','ORGANIZATION','UNCLASSIFIED')),
  display_name text not null check (length(btrim(display_name)) between 1 and 200),
  email text,
  phone text,
  external_ref text,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, external_ref)
);

create index parties_org_name_idx on public.parties (organization_id, lower(display_name));
create index parties_org_email_idx on public.parties (organization_id, lower(email)) where email is not null;
create index parties_org_phone_idx on public.parties (organization_id, phone) where phone is not null;

create table public.party_relationship_types (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  key text not null check (key = upper(key) and length(key) between 2 and 64),
  label text not null check (length(btrim(label)) between 1 and 100),
  description text,
  is_active boolean not null default true,
  is_system_default boolean not null default false,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, key)
);

create table public.party_relationships (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  party_id uuid not null,
  relationship_type_id uuid not null,
  status text not null default 'ACTIVE' check (status in ('ACTIVE','INACTIVE','ENDED')),
  valid_from timestamptz not null default now(),
  valid_to timestamptz,
  notes text,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, party_id) references public.parties(organization_id, id) on delete cascade,
  foreign key (organization_id, relationship_type_id) references public.party_relationship_types(organization_id, id),
  check (valid_to is null or valid_to > valid_from),
  check ((status = 'ENDED') = (valid_to is not null))
);

create index party_relationships_party_idx on public.party_relationships (organization_id, party_id, status);
create index party_relationships_type_idx on public.party_relationships (organization_id, relationship_type_id, status);

create table public.party_associations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  from_party_id uuid not null,
  to_party_id uuid not null,
  association_type text not null check (length(btrim(association_type)) between 1 and 64),
  status text not null default 'ACTIVE' check (status in ('ACTIVE','INACTIVE','ENDED')),
  valid_from timestamptz not null default now(),
  valid_to timestamptz,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, from_party_id) references public.parties(organization_id, id) on delete cascade,
  foreign key (organization_id, to_party_id) references public.parties(organization_id, id) on delete cascade,
  check (from_party_id <> to_party_id),
  check (valid_to is null or valid_to > valid_from),
  check ((status = 'ENDED') = (valid_to is not null))
);

create index party_associations_from_idx on public.party_associations (organization_id, from_party_id, status);
create index party_associations_to_idx on public.party_associations (organization_id, to_party_id, status);

-- Engagements describe a bounded interaction. Capability-owned records (quotes,
-- contracts, installations, work, payments, service cases) remain in their own
-- tables and are linked in a later, explicitly typed integration.
create table public.party_engagements (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  primary_party_id uuid not null,
  engagement_type text not null check (length(btrim(engagement_type)) between 1 and 64),
  status text not null default 'OPEN' check (status in ('OPEN','IN_PROGRESS','COMPLETED','CANCELLED')),
  subject text not null check (length(btrim(subject)) between 1 and 200),
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, primary_party_id) references public.parties(organization_id, id),
  check (ended_at is null or ended_at >= started_at),
  check ((status in ('COMPLETED','CANCELLED')) = (ended_at is not null))
);

create table public.party_engagement_participants (
  organization_id uuid not null,
  engagement_id uuid not null,
  party_id uuid not null,
  participant_role text not null check (length(btrim(participant_role)) between 1 and 64),
  created_at timestamptz not null default now(),
  primary key (organization_id, engagement_id, party_id, participant_role),
  foreign key (organization_id, engagement_id) references public.party_engagements(organization_id, id) on delete cascade,
  foreign key (organization_id, party_id) references public.parties(organization_id, id) on delete cascade
);

create index party_engagements_party_idx on public.party_engagements (organization_id, primary_party_id, status);
create index party_engagement_participants_party_idx on public.party_engagement_participants (organization_id, party_id);

-- One legacy customer maps to one party. Keep customer_id and all existing FKs.
alter table public.customers add column party_id uuid;
insert into public.parties (organization_id, party_kind, display_name, email, phone, external_ref, metadata)
select c.organization_id, 'UNCLASSIFIED', c.name, c.email, c.phone,
       case when c.external_ref is null then null else 'legacy-customer:' || c.external_ref end,
       jsonb_build_object('source', 'legacy_customers', 'legacy_customer_id', c.id)
from public.customers c
where not exists (
  select 1 from public.parties p
  where p.organization_id = c.organization_id
    and p.metadata->>'legacy_customer_id' = c.id::text
);

update public.customers c
set party_id = p.id
from public.parties p
where p.organization_id = c.organization_id
  and p.metadata->>'legacy_customer_id' = c.id::text
  and c.party_id is null;

alter table public.customers alter column party_id set not null;
alter table public.customers
  add constraint customers_party_tenant_fk
  foreign key (organization_id, party_id)
  references public.parties(organization_id, id);
create unique index customers_org_party_uq on public.customers (organization_id, party_id);

-- Tenant-configurable relationship roles; defaults are data, not application enums.
insert into public.party_relationship_types (organization_id, key, label, is_system_default)
select o.id, defaults.key, defaults.label, true
from public.organizations o
cross join (values
  ('CUSTOMER','Customer'), ('CLIENT','Client'), ('PROSPECT','Prospect'),
  ('SUPPLIER','Supplier'), ('PARTNER','Partner'), ('SUBSCRIBER','Subscriber'),
  ('SITE_OWNER','Site owner'), ('PAYER','Payer'), ('END_USER','End user'),
  ('CONTRACTING_PARTY','Contracting party'), ('INSTALLER','Installer')
) as defaults(key, label)
on conflict (organization_id, key) do nothing;

insert into public.permissions (key, description) values
  ('relationship.read', 'Read parties, relationships, associations and engagements.'),
  ('relationship.write', 'Create and manage parties, relationships, associations and engagements.')
on conflict (key) do nothing;

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r cross join public.permissions p
where r.key = 'OWNER' and p.key in ('relationship.read','relationship.write')
on conflict do nothing;

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r join public.permissions p
  on p.key in ('relationship.read','relationship.write')
where r.key = 'OPERATOR'
on conflict do nothing;

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r join public.permissions p on p.key = 'relationship.read'
where r.key in ('TECHNICIAN','FINANCE','VIEWER')
on conflict do nothing;

create trigger parties_set_updated_at before update on public.parties
for each row execute function public.set_updated_at();
create trigger party_relationship_types_set_updated_at before update on public.party_relationship_types
for each row execute function public.set_updated_at();
create trigger party_relationships_set_updated_at before update on public.party_relationships
for each row execute function public.set_updated_at();
create trigger party_associations_set_updated_at before update on public.party_associations
for each row execute function public.set_updated_at();
create trigger party_engagements_set_updated_at before update on public.party_engagements
for each row execute function public.set_updated_at();

alter table public.parties enable row level security;
alter table public.parties force row level security;
alter table public.party_relationship_types enable row level security;
alter table public.party_relationship_types force row level security;
alter table public.party_relationships enable row level security;
alter table public.party_relationships force row level security;
alter table public.party_associations enable row level security;
alter table public.party_associations force row level security;
alter table public.party_engagements enable row level security;
alter table public.party_engagements force row level security;
alter table public.party_engagement_participants enable row level security;
alter table public.party_engagement_participants force row level security;

create policy parties_select on public.parties for select to authenticated
using (private.has_org_permission(organization_id, 'relationship.read'));
create policy parties_insert on public.parties for insert to authenticated
with check (private.has_org_permission(organization_id, 'relationship.write'));
create policy parties_update on public.parties for update to authenticated
using (private.has_org_permission(organization_id, 'relationship.write'))
with check (private.has_org_permission(organization_id, 'relationship.write'));

create policy party_relationship_types_select on public.party_relationship_types for select to authenticated
using (private.has_org_permission(organization_id, 'relationship.read'));
create policy party_relationship_types_insert on public.party_relationship_types for insert to authenticated
with check (private.has_org_permission(organization_id, 'relationship.write'));
create policy party_relationship_types_update on public.party_relationship_types for update to authenticated
using (private.has_org_permission(organization_id, 'relationship.write'))
with check (private.has_org_permission(organization_id, 'relationship.write'));

create policy party_relationships_select on public.party_relationships for select to authenticated
using (private.has_org_permission(organization_id, 'relationship.read'));
create policy party_relationships_insert on public.party_relationships for insert to authenticated
with check (private.has_org_permission(organization_id, 'relationship.write'));
create policy party_relationships_update on public.party_relationships for update to authenticated
using (private.has_org_permission(organization_id, 'relationship.write'))
with check (private.has_org_permission(organization_id, 'relationship.write'));

create policy party_associations_select on public.party_associations for select to authenticated
using (private.has_org_permission(organization_id, 'relationship.read'));
create policy party_associations_insert on public.party_associations for insert to authenticated
with check (private.has_org_permission(organization_id, 'relationship.write'));
create policy party_associations_update on public.party_associations for update to authenticated
using (private.has_org_permission(organization_id, 'relationship.write'))
with check (private.has_org_permission(organization_id, 'relationship.write'));

create policy party_engagements_select on public.party_engagements for select to authenticated
using (private.has_org_permission(organization_id, 'relationship.read'));
create policy party_engagements_insert on public.party_engagements for insert to authenticated
with check (private.has_org_permission(organization_id, 'relationship.write'));
create policy party_engagements_update on public.party_engagements for update to authenticated
using (private.has_org_permission(organization_id, 'relationship.write'))
with check (private.has_org_permission(organization_id, 'relationship.write'));

create policy party_engagement_participants_select on public.party_engagement_participants for select to authenticated
using (private.has_org_permission(organization_id, 'relationship.read'));
create policy party_engagement_participants_insert on public.party_engagement_participants for insert to authenticated
with check (private.has_org_permission(organization_id, 'relationship.write'));
create policy party_engagement_participants_update on public.party_engagement_participants for update to authenticated
using (private.has_org_permission(organization_id, 'relationship.write'))
with check (private.has_org_permission(organization_id, 'relationship.write'));

grant select, insert, update on public.parties, public.party_relationship_types,
  public.party_relationships, public.party_associations, public.party_engagements,
  public.party_engagement_participants to authenticated;


-- Preserve the customer API/import contract after party_id becomes mandatory.
-- This trigger is intentionally narrow: customer rows remain the compatibility
-- surface while every insert/update keeps its linked party synchronized.
create or replace function public.sync_customer_party()
returns trigger
language plpgsql
security definer
set search_path = ''
set row_security = off
as $function$
declare
  v_party_id uuid;
begin
  if tg_op = 'INSERT' then
    insert into public.parties (
      organization_id, party_kind, display_name, email, phone, external_ref, metadata
    ) values (
      new.organization_id, 'UNCLASSIFIED', new.name, new.email, new.phone,
      case when new.external_ref is null then null else 'legacy-customer:' || new.external_ref end,
      pg_catalog.jsonb_build_object('source','customers','legacy_customer_id',new.id)
    ) returning id into v_party_id;
    new.party_id := v_party_id;
    return new;
  end if;

  if new.party_id is null then
    raise exception 'CUSTOMER_PARTY_LINK_REQUIRED';
  end if;

  update public.parties
  set display_name = new.name,
      email = new.email,
      phone = new.phone,
      external_ref = case when new.external_ref is null then null else 'legacy-customer:' || new.external_ref end,
      updated_at = pg_catalog.now()
  where id = new.party_id
    and organization_id = new.organization_id
    and metadata->>'legacy_customer_id' = new.id::text;

  if not found then
    raise exception 'CUSTOMER_PARTY_LINK_INVALID';
  end if;
  return new;
end;
$function$;

drop trigger if exists customers_sync_party on public.customers;
create trigger customers_sync_party
before insert or update of name,email,phone,external_ref,party_id
on public.customers
for each row execute function public.sync_customer_party();

revoke all on function public.sync_customer_party() from public, anon, authenticated;

-- Future organizations receive the same tenant-configurable relationship defaults.
-- Existing organizations were seeded above; this trigger keeps new tenants usable.
create or replace function public.seed_party_relationship_types_for_organization()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  insert into public.party_relationship_types (organization_id, key, label, is_system_default)
  values
    (new.id, 'CUSTOMER', 'Customer', true),
    (new.id, 'CLIENT', 'Client', true),
    (new.id, 'PROSPECT', 'Prospect', true),
    (new.id, 'SUPPLIER', 'Supplier', true),
    (new.id, 'PARTNER', 'Partner', true),
    (new.id, 'SUBSCRIBER', 'Subscriber', true),
    (new.id, 'SITE_OWNER', 'Site owner', true),
    (new.id, 'PAYER', 'Payer', true),
    (new.id, 'END_USER', 'End user', true),
    (new.id, 'CONTRACTING_PARTY', 'Contracting party', true),
    (new.id, 'INSTALLER', 'Installer', true)
  on conflict (organization_id, key) do nothing;
  return new;
end;
$function$;

revoke all on function public.seed_party_relationship_types_for_organization() from public, anon, authenticated;

create trigger organizations_seed_party_relationship_types
after insert on public.organizations
for each row execute function public.seed_party_relationship_types_for_organization();

-- Keep RLS permission checks aligned with the canonical multi-role membership
-- model. The historical helper read memberships.role_id, which is now only a
-- compatibility pointer; authorization must use every active membership_roles
-- assignment just like the server TenantContext resolver.
create or replace function private.has_org_permission(
  p_organization_id uuid,
  p_permission_key text
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from public.memberships m
    join public.actors a on a.id = m.actor_id
    join public.membership_roles mr on mr.membership_id = m.id
    join public.role_permissions rp on rp.role_id = mr.role_id
    join public.permissions p on p.id = rp.permission_id
    where a.auth_user_id = auth.uid()
      and a.status = 'ACTIVE'
      and m.organization_id = p_organization_id
      and m.status = 'ACTIVE'
      and p.key = p_permission_key
  )
$function$;

revoke all on function private.has_org_permission(uuid,text) from public, anon, authenticated;
grant execute on function private.has_org_permission(uuid,text) to authenticated;
