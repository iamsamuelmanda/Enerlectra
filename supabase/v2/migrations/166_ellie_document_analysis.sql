-- 166: persist version-linked automatic Ellie document interpretation.
create table if not exists public.evidence_document_analyses (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  evidence_document_id uuid not null,
  extraction_id uuid not null,
  status text not null check (status in ('PENDING','COMPLETED','FAILED')),
  provider text not null check (length(btrim(provider)) between 1 and 100),
  model text not null check (length(btrim(model)) between 1 and 200),
  analysis jsonb not null check (jsonb_typeof(analysis) = 'object'),
  analyzed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (organization_id,id),
  unique (organization_id,extraction_id),
  foreign key (organization_id,evidence_document_id)
    references public.evidence_documents(organization_id,id) on delete cascade,
  foreign key (organization_id,extraction_id)
    references public.evidence_document_extractions(organization_id,id) on delete cascade
);
create index if not exists evidence_document_analyses_latest_idx
  on public.evidence_document_analyses(organization_id,evidence_document_id,analyzed_at desc);
alter table public.evidence_document_analyses enable row level security;
create policy evidence_document_analyses_read on public.evidence_document_analyses
  for select to authenticated using (
    private.is_active_member(organization_id)
    and private.has_org_permission(organization_id,'observation.read')
  );
revoke all on public.evidence_document_analyses from anon,public,authenticated;
grant select on public.evidence_document_analyses to authenticated;
grant select,insert,update on public.evidence_document_analyses to service_role;
