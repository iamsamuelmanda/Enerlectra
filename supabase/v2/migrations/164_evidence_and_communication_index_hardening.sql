-- 164: remove a redundant contact index and cover evidence actor foreign keys.
-- Keep the canonical organisation-scoped customer index created by migration 161.
drop index if exists public.communication_contacts_customer_idx;

create index if not exists evidence_documents_uploaded_by_actor_idx
  on public.evidence_documents(uploaded_by_actor_id);

create index if not exists evidence_document_reviews_org_reviewer_idx
  on public.evidence_document_reviews(organization_id,reviewed_by_actor_id);
