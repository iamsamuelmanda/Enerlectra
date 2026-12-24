-- 159: enforce immutable evidence originals and one-way extraction/review transitions.

create or replace function public.guard_evidence_document_update()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
begin
  if new.id is distinct from old.id
     or new.organization_id is distinct from old.organization_id
     or new.uploaded_by_actor_id is distinct from old.uploaded_by_actor_id
     or new.original_filename is distinct from old.original_filename
     or new.storage_bucket is distinct from old.storage_bucket
     or new.storage_path is distinct from old.storage_path
     or new.mime_type is distinct from old.mime_type
     or new.byte_size is distinct from old.byte_size then
    raise exception 'EVIDENCE_DOCUMENT_ORIGINAL_METADATA_IMMUTABLE';
  end if;

  if old.sha256 is not null and new.sha256 is distinct from old.sha256 then
    raise exception 'EVIDENCE_DOCUMENT_HASH_IMMUTABLE';
  end if;
  if old.uploaded_at is not null and new.uploaded_at is distinct from old.uploaded_at then
    raise exception 'EVIDENCE_DOCUMENT_UPLOAD_TIME_IMMUTABLE';
  end if;

  if new.status is distinct from old.status and not (
    (old.status = 'PENDING_UPLOAD' and new.status in ('STORED','REJECTED','FAILED'))
    or (old.status = 'STORED' and new.status in ('EXTRACTION_QUEUED','REVIEW_REQUIRED','FAILED'))
    or (old.status = 'EXTRACTION_QUEUED' and new.status in ('REVIEW_REQUIRED','FAILED'))
    or (old.status = 'REVIEW_REQUIRED' and new.status in ('EXTRACTION_QUEUED','FAILED','APPROVED'))
    or (old.status = 'FAILED' and new.status = 'EXTRACTION_QUEUED')
  ) then
    raise exception 'EVIDENCE_DOCUMENT_STATUS_TRANSITION_INVALID';
  end if;
  return new;
end;
$$;

create trigger evidence_documents_update_guard
before update on public.evidence_documents
for each row execute function public.guard_evidence_document_update();

create or replace function public.guard_evidence_extraction_update()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
begin
  if old.status <> 'PROCESSING'
     or new.id is distinct from old.id
     or new.organization_id is distinct from old.organization_id
     or new.evidence_document_id is distinct from old.evidence_document_id
     or new.extraction_version is distinct from old.extraction_version
     or new.started_at is distinct from old.started_at
     or new.created_at is distinct from old.created_at
     or new.status not in ('EXTRACTED','REVIEW_REQUIRED','FAILED') then
    raise exception 'EVIDENCE_EXTRACTION_VERSION_IMMUTABLE';
  end if;
  return new;
end;
$$;

create trigger evidence_document_extractions_transition_guard
before update on public.evidence_document_extractions
for each row execute function public.guard_evidence_extraction_update();

create or replace function public.guard_evidence_candidate_review_transition()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
begin
  if old.review_status <> 'PENDING'
     or new.id is distinct from old.id
     or new.organization_id is distinct from old.organization_id
     or new.evidence_document_id is distinct from old.evidence_document_id
     or new.extraction_id is distinct from old.extraction_id
     or new.candidate_key is distinct from old.candidate_key
     or new.candidate_type is distinct from old.candidate_type
     or new.field_key is distinct from old.field_key
     or new.field_value is distinct from old.field_value
     or new.source_locator is distinct from old.source_locator
     or new.confidence is distinct from old.confidence
     or new.review_status not in ('ACCEPTED','REJECTED','CORRECTED') then
    raise exception 'EVIDENCE_CANDIDATE_CONTENT_IMMUTABLE';
  end if;
  return new;
end;
$$;

create trigger evidence_document_candidates_review_guard
before update on public.evidence_document_candidates
for each row execute function public.guard_evidence_candidate_review_transition();

revoke all on function public.guard_evidence_document_update() from public,anon,authenticated;
revoke all on function public.guard_evidence_extraction_update() from public,anon,authenticated;
revoke all on function public.guard_evidence_candidate_review_transition() from public,anon,authenticated;
