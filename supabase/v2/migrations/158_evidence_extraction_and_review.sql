-- 158: versioned extraction output and append-only human review.
-- Original evidence objects remain immutable. Extraction output is derived,
-- versioned, tenant-bound data; accepted claims are promoted separately.

revoke select on public.evidence_documents from authenticated;

create table public.evidence_document_extractions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  evidence_document_id uuid not null,
  extraction_version integer not null check (extraction_version > 0),
  parser_key text not null check (length(btrim(parser_key)) between 1 and 100),
  parser_version text not null check (length(btrim(parser_version)) between 1 and 100),
  status text not null check (status in ('PROCESSING','EXTRACTED','REVIEW_REQUIRED','FAILED')),
  extracted_text text not null default '',
  extraction_metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(extraction_metadata) = 'object'),
  page_count integer check (page_count is null or page_count >= 0),
  error_code text,
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (organization_id,id),
  unique (organization_id,evidence_document_id,extraction_version),
  foreign key (organization_id,evidence_document_id)
    references public.evidence_documents(organization_id,id) on delete cascade
);
create index evidence_document_extractions_latest_idx
  on public.evidence_document_extractions(organization_id,evidence_document_id,extraction_version desc);

create table public.evidence_document_candidates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  evidence_document_id uuid not null,
  extraction_id uuid not null,
  candidate_key text not null check (length(btrim(candidate_key)) between 1 and 200),
  candidate_type text not null check (length(btrim(candidate_type)) between 1 and 100),
  field_key text,
  field_value jsonb not null,
  source_locator jsonb not null default '{}'::jsonb check (jsonb_typeof(source_locator) = 'object'),
  confidence numeric(5,4) check (confidence is null or confidence between 0 and 1),
  review_status text not null default 'PENDING' check (review_status in ('PENDING','ACCEPTED','REJECTED','CORRECTED')),
  reviewed_at timestamptz,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (organization_id,id),
  unique (organization_id,extraction_id,candidate_key),
  foreign key (organization_id,evidence_document_id)
    references public.evidence_documents(organization_id,id) on delete cascade,
  foreign key (organization_id,extraction_id)
    references public.evidence_document_extractions(organization_id,id) on delete cascade
);
create index evidence_document_candidates_review_idx
  on public.evidence_document_candidates(organization_id,evidence_document_id,review_status,created_at);

create table public.evidence_document_reviews (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  candidate_id uuid not null,
  reviewed_by_actor_id uuid not null,
  decision text not null check (decision in ('ACCEPT','REJECT','CORRECT')),
  correction_value jsonb,
  notes text,
  idempotency_key text not null check (length(btrim(idempotency_key)) between 1 and 200),
  created_at timestamptz not null default now(),
  unique (organization_id,id),
  unique (organization_id,candidate_id,idempotency_key),
  foreign key (organization_id,candidate_id)
    references public.evidence_document_candidates(organization_id,id) on delete cascade,
  foreign key (organization_id,reviewed_by_actor_id)
    references public.memberships(organization_id,actor_id) on delete restrict,
  check ((decision = 'CORRECT' and correction_value is not null) or decision <> 'CORRECT')
);
create index evidence_document_reviews_candidate_idx
  on public.evidence_document_reviews(organization_id,candidate_id,created_at desc);

create or replace function public.reject_evidence_review_mutation()
returns trigger language plpgsql security invoker set search_path=pg_catalog,public
as $$ begin raise exception 'EVIDENCE_REVIEW_IS_APPEND_ONLY'; end; $$;
create trigger evidence_document_reviews_append_only
before update or delete on public.evidence_document_reviews
for each row execute function public.reject_evidence_review_mutation();
revoke all on function public.reject_evidence_review_mutation() from public,anon,authenticated;

alter table public.evidence_document_extractions enable row level security;
alter table public.evidence_document_candidates enable row level security;
alter table public.evidence_document_reviews enable row level security;

create policy evidence_document_extractions_read on public.evidence_document_extractions
for select to authenticated using (
  private.is_active_member(organization_id)
  and private.has_org_permission(organization_id,'observation.read')
);
create policy evidence_document_candidates_read on public.evidence_document_candidates
for select to authenticated using (
  private.is_active_member(organization_id)
  and private.has_org_permission(organization_id,'observation.read')
);
create policy evidence_document_reviews_read on public.evidence_document_reviews
for select to authenticated using (
  private.is_active_member(organization_id)
  and private.has_org_permission(organization_id,'observation.read')
);

revoke all on public.evidence_document_extractions from anon,public,authenticated;
revoke all on public.evidence_document_candidates from anon,public,authenticated;
revoke all on public.evidence_document_reviews from anon,public,authenticated;
grant select,insert,update on public.evidence_document_extractions to service_role;
grant select,insert,update on public.evidence_document_candidates to service_role;
grant select,insert on public.evidence_document_reviews to service_role;
