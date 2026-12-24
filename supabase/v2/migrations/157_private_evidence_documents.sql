-- 157: private, tenant-scoped operational evidence documents.
-- Idempotent so an isolated database with a pre-existing equivalent schema can
-- be reconciled and recorded without dropping stored documents or objects.

create table if not exists public.evidence_documents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  uploaded_by_actor_id uuid not null references public.actors(id),
  original_filename text not null check (length(original_filename) between 1 and 255),
  storage_bucket text not null default 'organization-evidence',
  storage_path text not null unique,
  mime_type text not null check (mime_type in ('application/pdf','image/jpeg','image/png','text/csv','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')),
  byte_size bigint not null check (byte_size between 1 and 20971520),
  sha256 text,
  status text not null default 'PENDING_UPLOAD' check (status in ('PENDING_UPLOAD','STORED','EXTRACTION_QUEUED','EXTRACTED','REVIEW_REQUIRED','APPROVED','REJECTED','FAILED')),
  classification text not null default 'UNCLASSIFIED',
  source_metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(source_metadata) = 'object'),
  uploaded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id,id),
  unique (organization_id,storage_path)
);

create index if not exists evidence_documents_org_status_idx
  on public.evidence_documents(organization_id,status,created_at desc);
create index if not exists evidence_documents_org_hash_idx
  on public.evidence_documents(organization_id,sha256) where sha256 is not null;

alter table public.evidence_documents enable row level security;
drop policy if exists evidence_documents_read on public.evidence_documents;
create policy evidence_documents_read on public.evidence_documents for select to authenticated
 using (private.is_active_member(organization_id) and private.has_org_permission(organization_id,'observation.read'));

-- All writes go through the authenticated, tenant-resolving API using service role.
-- Clients can never rewrite document provenance, hashes, storage paths or status.
revoke all on public.evidence_documents from anon, public, authenticated;
grant select on public.evidence_documents to authenticated;
grant select,insert,update on public.evidence_documents to service_role;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('organization-evidence','organization-evidence',false,20971520,
  array['application/pdf','image/jpeg','image/png','text/csv','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'])
on conflict (id) do update set public=false,file_size_limit=20971520,
 allowed_mime_types=excluded.allowed_mime_types;

drop policy if exists organization_evidence_read on storage.objects;
drop policy if exists organization_evidence_insert on storage.objects;
create policy organization_evidence_read on storage.objects for select to authenticated
 using (bucket_id='organization-evidence'
   and private.is_active_member((storage.foldername(name))[1]::uuid)
   and private.has_org_permission((storage.foldername(name))[1]::uuid,'observation.read'));
create policy organization_evidence_insert on storage.objects for insert to authenticated
 with check (bucket_id='organization-evidence'
   and private.is_active_member((storage.foldername(name))[1]::uuid)
   and private.has_org_permission((storage.foldername(name))[1]::uuid,'observation.write'));
-- No UPDATE policy: stored originals are immutable. Replacement means a new versioned document.
