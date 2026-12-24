-- 160: a candidate receives one terminal human decision; retries must reuse its idempotency key.
create unique index evidence_document_reviews_one_decision_per_candidate
  on public.evidence_document_reviews(organization_id,candidate_id);
