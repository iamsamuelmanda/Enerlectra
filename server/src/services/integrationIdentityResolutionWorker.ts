import type { SupabaseClient } from '@supabase/supabase-js';
import {
  classifyCustomerIdentityMatches,
  normalizeIdentityEmail,
  normalizeIdentityPhone,
  scoreCustomerIdentityCandidates,
} from './integrationIdentityResolution.js';

type IdentityJob = { id: string; organization_id: string; source_record_id: string; source_payload_hash: string; attempt_count: number; lease_token?: string };
type EntityType = 'CUSTOMER' | 'ASSET' | 'SITE';

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}
function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
function normalizedToken(value: unknown): string | null {
  const raw = text(value);
  if (!raw) return null;
  const normalized = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return normalized.length >= 3 ? normalized : null;
}
function normalizedAddress(value: unknown): string | null {
  const raw = text(value);
  return raw ? raw.toLowerCase().replace(/[^a-z0-9]/g, '') : null;
}

async function writeFenced(db: SupabaseClient, job: IdentityJob, action: string, value: Record<string, unknown> = {}) {
  const { error, data } = await db.rpc('identity_job_write_fenced', {
    p_job_id: job.id, p_organization_id: job.organization_id, p_source_record_id: job.source_record_id,
    p_payload_hash: job.source_payload_hash, p_lease_token: job.lease_token, p_action: action, p_value: value,
  });
  if (error || data !== true) throw new Error('IDENTITY_LEASE_LOST');
}
async function createOpenCase(db: SupabaseClient, job: IdentityJob, input: {
  organizationId: string;
  sourceRecordId: string;
  conflictKey: string;
  conflictKind: 'IDENTITY_AMBIGUITY' | 'FIELD_VALUE_MISMATCH' | 'MAPPING_REQUIRED';
  sourceValue: Record<string, unknown>;
  canonicalValue: Record<string, unknown>;
  canonicalEntityType?: EntityType;
  canonicalEntityId?: string;
  evidence: Record<string, unknown>;
}) {
  if (job.lease_token) return writeFenced(db, job, 'CASE', { ...input, entityType: input.canonicalEntityType ?? (input.canonicalEntityId ? 'CUSTOMER' : null) });
  const update = {
    canonical_entity_type: input.canonicalEntityType ?? (input.canonicalEntityId ? 'CUSTOMER' : null),
    conflict_kind: input.conflictKind,
    canonical_entity_id: input.canonicalEntityId ?? null,
    source_value: input.sourceValue,
    canonical_value: input.canonicalValue,
    evidence: input.evidence,
    updated_at: new Date().toISOString(),
  };
  const { data: existing, error: lookupError } = await db.from('integration_reconciliation_cases')
    .select('id')
    .eq('organization_id', input.organizationId)
    .eq('source_record_id', input.sourceRecordId)
    .eq('conflict_key', input.conflictKey)
    .in('status', ['OPEN', 'IN_REVIEW'])
    .limit(1);
  if (lookupError) throw new Error('IDENTITY_RECONCILIATION_LOOKUP_FAILED');
  if (existing?.length) {
    const { error } = await db.from('integration_reconciliation_cases').update(update)
      .eq('organization_id', input.organizationId).eq('id', existing[0].id);
    if (error) throw new Error('IDENTITY_RECONCILIATION_REFRESH_FAILED');
    return;
  }
  const { error } = await db.from('integration_reconciliation_cases').insert({
    organization_id: input.organizationId,
    source_record_id: input.sourceRecordId,
    conflict_key: input.conflictKey,
    conflict_kind: input.conflictKind,
    ...update,
    status: 'OPEN',
  });
  if (error && error.code !== '23505') throw new Error('IDENTITY_RECONCILIATION_CREATE_FAILED');
}

async function loadSourceAndLinks(db: SupabaseClient, job: IdentityJob) {
  const { data: source, error: sourceError } = await db.from('integration_source_records')
    .select('id,entity_type,current_normalized,current_payload_hash,connection_id')
    .eq('organization_id', job.organization_id).eq('id', job.source_record_id).maybeSingle();
  if (sourceError) throw new Error('IDENTITY_SOURCE_RECORD_LOOKUP_FAILED');
  if (!source) return { source: null, links: [] as any[] };
  const { data: links, error: linksError } = await db.from('integration_identity_links')
    .select('id,canonical_entity_type,canonical_entity_id,status,evidence')
    .eq('organization_id', job.organization_id).eq('source_record_id', job.source_record_id);
  if (linksError) throw new Error('IDENTITY_LINK_LOOKUP_FAILED');
  return { source, links: links ?? [] };
}

async function supersedeProposals(db: SupabaseClient, job: IdentityJob) {
  if (job.lease_token) return writeFenced(db, job, 'SUPERSEDE');
  const { error } = await db.from('integration_identity_links')
    .update({ status: 'SUPERSEDED', updated_at: new Date().toISOString() })
    .eq('organization_id', job.organization_id).eq('source_record_id', job.source_record_id)
    .in('status', ['PROPOSED', 'REVIEW']);
  if (error) throw new Error('IDENTITY_PROPOSAL_SUPERSEDE_FAILED');
}

async function proposeLink(db: SupabaseClient, job: IdentityJob, input: {
  entityType: EntityType;
  canonicalEntityId: string;
  method: 'EXTERNAL_ID' | 'VERIFIED_EMAIL' | 'VERIFIED_PHONE' | 'COMPOSITE';
  confidence: number;
  evidence: Record<string, unknown>;
}) {
  if (job.lease_token) return writeFenced(db, job, 'PROPOSE', input);
  const { error } = await db.from('integration_identity_links').upsert({
    organization_id: job.organization_id,
    source_record_id: job.source_record_id,
    canonical_entity_type: input.entityType,
    canonical_entity_id: input.canonicalEntityId,
    match_method: input.method,
    confidence: input.confidence,
    status: 'PROPOSED',
    evidence: { ...input.evidence, requiresHumanConfirmation: true },
  }, { onConflict: 'organization_id,source_record_id,canonical_entity_type,canonical_entity_id' });
  if (error) throw new Error('IDENTITY_PROPOSAL_PERSIST_FAILED');
}

async function processCustomerJob(db: SupabaseClient, job: IdentityJob, source: any, links: any[]) {
  const normalized = record(source.current_normalized);
  const email = normalizeIdentityEmail(normalized.email ?? normalized.emailAddress ?? normalized.email_address);
  const phone = normalizeIdentityPhone(normalized.phoneE164 ?? normalized.phone_e164 ?? normalized.phone);
  const rejected = links.some((link) => link.status === 'REJECTED' && record(link.evidence).sourcePayloadHash === source.current_payload_hash);
  if (rejected) return;
  const confirmed = links.find((link) => link.status === 'CONFIRMED' && link.canonical_entity_type === 'CUSTOMER');
  if (confirmed) {
    const { data: canonical, error } = await db.from('customers').select('id,email,phone')
      .eq('organization_id', job.organization_id).eq('id', confirmed.canonical_entity_id).maybeSingle();
    if (error) throw new Error('IDENTITY_CANONICAL_LOOKUP_FAILED');
    if (canonical) {
      for (const field of ['email', 'phone'] as const) {
        const sourceValue = field === 'email' ? email : phone;
        const canonicalValue = field === 'email' ? normalizeIdentityEmail(canonical.email) : normalizeIdentityPhone(canonical.phone);
        if (sourceValue && canonicalValue && sourceValue !== canonicalValue) {
          await createOpenCase(db, job, {
            organizationId: job.organization_id, sourceRecordId: job.source_record_id,
            conflictKey: 'customer.' + field, conflictKind: 'FIELD_VALUE_MISMATCH',
            canonicalEntityType: 'CUSTOMER', canonicalEntityId: String(canonical.id),
            sourceValue: { [field]: sourceValue }, canonicalValue: { [field]: canonicalValue },
            evidence: { sourcePayloadHash: source.current_payload_hash, detection: 'confirmed_identity_field_comparison' },
          });
        }
      }
    }
    return;
  }
  await supersedeProposals(db, job);
  if (!email && !phone) {
    await createOpenCase(db, job, {
      organizationId: job.organization_id, sourceRecordId: job.source_record_id,
      conflictKey: 'customer.identity', conflictKind: 'MAPPING_REQUIRED', canonicalEntityType: 'CUSTOMER',
      sourceValue: { email, phone }, canonicalValue: { candidates: [] },
      evidence: { sourcePayloadHash: source.current_payload_hash, reason: 'NO_VERIFIABLE_IDENTITY_FIELDS' },
    });
    return;
  }
  const { data: candidates, error } = await db.rpc('find_customer_identity_candidates', {
    p_organization_id: job.organization_id, p_email: email, p_phone: phone,
  });
  if (error) throw new Error('IDENTITY_CANDIDATE_LOOKUP_FAILED');
  const matches = scoreCustomerIdentityCandidates({ email, phoneE164: phone }, candidates ?? []);
  const classification = classifyCustomerIdentityMatches(matches);
  if (classification.outcome === 'AMBIGUOUS') {
    await createOpenCase(db, job, {
      organizationId: job.organization_id, sourceRecordId: job.source_record_id,
      conflictKey: 'customer.identity', conflictKind: 'IDENTITY_AMBIGUITY', canonicalEntityType: 'CUSTOMER',
      sourceValue: { email, phone },
      canonicalValue: { candidates: matches.map(match => ({ id: match.candidate.id, confidence: match.confidence, method: match.method })) },
      evidence: { sourcePayloadHash: source.current_payload_hash, candidateCount: matches.length },
    });
    return;
  }
  if (classification.outcome === 'UNMATCHED') {
    await createOpenCase(db, job, {
      organizationId: job.organization_id, sourceRecordId: job.source_record_id,
      conflictKey: 'customer.identity', conflictKind: 'MAPPING_REQUIRED', canonicalEntityType: 'CUSTOMER',
      sourceValue: { email, phone }, canonicalValue: { candidates: [] },
      evidence: { sourcePayloadHash: source.current_payload_hash, reason: 'NO_EXACT_CANONICAL_CUSTOMER_MATCH' },
    });
    return;
  }
  if (classification.outcome === 'PROPOSED' && classification.match) {
    const match = classification.match;
    await proposeLink(db, job, {
      entityType: 'CUSTOMER', canonicalEntityId: String(match.candidate.id), method: match.method,
      confidence: match.confidence,
      evidence: { ...match.evidence, sourcePayloadHash: source.current_payload_hash },
    });
  }
}

async function processAssetJob(db: SupabaseClient, job: IdentityJob, source: any, links: any[]) {
  const normalized = record(source.current_normalized);
  const serialRaw = text(normalized.serialNumber ?? normalized.serial_number ?? normalized.serial ?? normalized.serialNo);
  const serial = normalizedToken(serialRaw);
  const rejected = links.some((link) => link.status === 'REJECTED' && record(link.evidence).sourcePayloadHash === source.current_payload_hash);
  if (rejected) return;
  const confirmed = links.find((link) => link.status === 'CONFIRMED' && link.canonical_entity_type === 'ASSET');
  if (confirmed) {
    const { data: canonical, error } = await db.from('assets').select('id,serial_number')
      .eq('organization_id', job.organization_id).eq('id', confirmed.canonical_entity_id).maybeSingle();
    if (error) throw new Error('IDENTITY_CANONICAL_LOOKUP_FAILED');
    if (canonical && serial && normalizedToken(canonical.serial_number) && serial !== normalizedToken(canonical.serial_number)) {
      await createOpenCase(db, job, {
        organizationId: job.organization_id, sourceRecordId: job.source_record_id,
        conflictKey: 'asset.serial_number', conflictKind: 'FIELD_VALUE_MISMATCH',
        canonicalEntityType: 'ASSET', canonicalEntityId: String(canonical.id),
        sourceValue: { serial_number: serialRaw }, canonicalValue: { serial_number: canonical.serial_number },
        evidence: { sourcePayloadHash: source.current_payload_hash, detection: 'confirmed_asset_serial_comparison' },
      });
    }
    return;
  }
  await supersedeProposals(db, job);
  if (!serial) {
    await createOpenCase(db, job, {
      organizationId: job.organization_id, sourceRecordId: job.source_record_id,
      conflictKey: 'asset.identity', conflictKind: 'MAPPING_REQUIRED', canonicalEntityType: 'ASSET',
      sourceValue: { serial_number: serialRaw }, canonicalValue: { candidates: [] },
      evidence: { sourcePayloadHash: source.current_payload_hash, reason: 'NO_VERIFIABLE_SERIAL_NUMBER' },
    });
    return;
  }
  const { data: candidates, error } = await db.rpc('find_asset_identity_candidates', {
    p_organization_id: job.organization_id, p_serial_number: serialRaw,
  });
  if (error) throw new Error('IDENTITY_CANDIDATE_LOOKUP_FAILED');
  if ((candidates ?? []).length > 1) {
    await createOpenCase(db, job, {
      organizationId: job.organization_id, sourceRecordId: job.source_record_id,
      conflictKey: 'asset.identity', conflictKind: 'IDENTITY_AMBIGUITY', canonicalEntityType: 'ASSET',
      sourceValue: { serial_number: serialRaw },
      canonicalValue: { candidates: candidates.map((candidate: any) => ({ id: candidate.id, serial_number: candidate.serial_number })) },
      evidence: { sourcePayloadHash: source.current_payload_hash, candidateCount: candidates.length, signal: 'NORMALIZED_SERIAL_NUMBER' },
    });
  } else if ((candidates ?? []).length === 1) {
    await proposeLink(db, job, {
      entityType: 'ASSET', canonicalEntityId: String(candidates[0].id), method: 'EXTERNAL_ID',
      confidence: 0.995,
      evidence: { signal: 'NORMALIZED_SERIAL_NUMBER', sourceSerial: serial, canonicalSerial: normalizedToken(candidates[0].serial_number), sourcePayloadHash: source.current_payload_hash },
    });
  } else {
    await createOpenCase(db, job, {
      organizationId: job.organization_id, sourceRecordId: job.source_record_id,
      conflictKey: 'asset.identity', conflictKind: 'MAPPING_REQUIRED', canonicalEntityType: 'ASSET',
      sourceValue: { serial_number: serialRaw }, canonicalValue: { candidates: [] },
      evidence: { sourcePayloadHash: source.current_payload_hash, reason: 'NO_EXACT_CANONICAL_ASSET_MATCH' },
    });
  }
}

async function processSiteJob(db: SupabaseClient, job: IdentityJob, source: any, links: any[]) {
  const normalized = record(source.current_normalized);
  const name = text(normalized.name ?? normalized.siteName ?? normalized.site_name);
  const address = text(normalized.address ?? normalized.siteAddress ?? normalized.site_address);
  const rejected = links.some((link) => link.status === 'REJECTED' && record(link.evidence).sourcePayloadHash === source.current_payload_hash);
  if (rejected) return;
  const confirmed = links.find((link) => link.status === 'CONFIRMED' && link.canonical_entity_type === 'SITE');
  if (confirmed) {
    const { data: canonical, error } = await db.from('sites').select('id,name,address')
      .eq('organization_id', job.organization_id).eq('id', confirmed.canonical_entity_id).maybeSingle();
    if (error) throw new Error('IDENTITY_CANONICAL_LOOKUP_FAILED');
    if (canonical) {
      for (const field of ['name', 'address'] as const) {
        const sourceValue = field === 'name' ? name : address;
        const canonicalValue = field === 'name' ? text(canonical.name) : text(canonical.address);
        const equal = field === 'name'
          ? sourceValue?.toLowerCase() === canonicalValue?.toLowerCase()
          : normalizedAddress(sourceValue) === normalizedAddress(canonicalValue);
        if (sourceValue && canonicalValue && !equal) {
          await createOpenCase(db, job, {
            organizationId: job.organization_id, sourceRecordId: job.source_record_id,
            conflictKey: 'site.' + field, conflictKind: 'FIELD_VALUE_MISMATCH',
            canonicalEntityType: 'SITE', canonicalEntityId: String(canonical.id),
            sourceValue: { [field]: sourceValue }, canonicalValue: { [field]: canonicalValue },
            evidence: { sourcePayloadHash: source.current_payload_hash, detection: 'confirmed_site_field_comparison' },
          });
        }
      }
    }
    return;
  }
  await supersedeProposals(db, job);
  if (!name || !address) {
    await createOpenCase(db, job, {
      organizationId: job.organization_id, sourceRecordId: job.source_record_id,
      conflictKey: 'site.identity', conflictKind: 'MAPPING_REQUIRED', canonicalEntityType: 'SITE',
      sourceValue: { name, address }, canonicalValue: { candidates: [] },
      evidence: { sourcePayloadHash: source.current_payload_hash, reason: 'SITE_NAME_AND_ADDRESS_REQUIRED' },
    });
    return;
  }
  const { data: candidates, error } = await db.rpc('find_site_identity_candidates', {
    p_organization_id: job.organization_id, p_name: name, p_address: address,
  });
  if (error) throw new Error('IDENTITY_CANDIDATE_LOOKUP_FAILED');
  if ((candidates ?? []).length > 1) {
    await createOpenCase(db, job, {
      organizationId: job.organization_id, sourceRecordId: job.source_record_id,
      conflictKey: 'site.identity', conflictKind: 'IDENTITY_AMBIGUITY', canonicalEntityType: 'SITE',
      sourceValue: { name, address },
      canonicalValue: { candidates: candidates.map((candidate: any) => ({ id: candidate.id, name: candidate.name, address: candidate.address })) },
      evidence: { sourcePayloadHash: source.current_payload_hash, candidateCount: candidates.length, signal: 'EXACT_NAME_AND_ADDRESS' },
    });
  } else if ((candidates ?? []).length === 1) {
    await proposeLink(db, job, {
      entityType: 'SITE', canonicalEntityId: String(candidates[0].id), method: 'COMPOSITE',
      confidence: 0.98,
      evidence: { signal: 'EXACT_NAME_AND_ADDRESS', sourcePayloadHash: source.current_payload_hash },
    });
  } else {
    await createOpenCase(db, job, {
      organizationId: job.organization_id, sourceRecordId: job.source_record_id,
      conflictKey: 'site.identity', conflictKind: 'MAPPING_REQUIRED', canonicalEntityType: 'SITE',
      sourceValue: { name, address }, canonicalValue: { candidates: [] },
      evidence: { sourcePayloadHash: source.current_payload_hash, reason: 'NO_EXACT_CANONICAL_SITE_MATCH' },
    });
  }
}

async function processIdentityJob(db: SupabaseClient, job: IdentityJob): Promise<void> {
  const { source, links } = await loadSourceAndLinks(db, job);
  if (!source) return;
  if (String(source.current_payload_hash ?? '') !== job.source_payload_hash) return;
  if (source.entity_type === 'CUSTOMER') return processCustomerJob(db, job, source, links);
  if (source.entity_type === 'ASSET') return processAssetJob(db, job, source, links);
  if (source.entity_type === 'SITE') return processSiteJob(db, job, source, links);
}

export async function processPendingIntegrationIdentityJobs(db: SupabaseClient, organizationId?: string, limit = 50, fenced = process.env.IDENTITY_JOB_FENCED_ENABLED === 'true') {
  const { data, error } = await db.rpc(fenced ? 'claim_identity_jobs_fenced' : 'claim_integration_identity_resolution_jobs', {
    p_organization_id: organizationId ?? null,
    p_limit: Math.max(1, Math.min(limit, 100)),
  });
  if (error) throw new Error('IDENTITY_JOB_CLAIM_FAILED');
  const jobs = (data ?? []) as IdentityJob[];
  let completed = 0;
  let failed = 0;
  for (const job of jobs) {
    try {
      if (fenced && !job.lease_token) throw new Error('IDENTITY_LEASE_LOST');
      await processIdentityJob(db, job);
      if (job.lease_token) { await writeFenced(db, job, 'COMPLETE'); completed += 1; continue; }
      const { error: finishError } = await db.from('integration_identity_resolution_jobs')
        .update({ status: 'COMPLETED', completed_at: new Date().toISOString(), locked_at: null, error_code: null, updated_at: new Date().toISOString() })
        .eq('organization_id', job.organization_id).eq('id', job.id)
        .eq('source_payload_hash', job.source_payload_hash).eq('status', 'PROCESSING');
      if (finishError) throw new Error('IDENTITY_JOB_FINALIZE_FAILED');
      completed += 1;
    } catch (error) {
      const code = error instanceof Error && /^[A-Z0-9_]{3,80}$/.test(error.message)
        ? error.message : 'IDENTITY_RESOLUTION_FAILED';
      if (fenced || job.lease_token) {
        if (job.lease_token) await writeFenced(db, job, 'FAIL', { code }).catch(() => undefined);
        failed += 1; continue;
      }
      await db.from('integration_identity_resolution_jobs').update({
        status: job.attempt_count >= 8 ? 'DEAD' : 'FAILED',
        available_at: new Date(Date.now() + Math.min(60_000 * (2 ** Math.max(0, job.attempt_count - 1)), 3_600_000)).toISOString(),
        locked_at: null,
        error_code: code,
        updated_at: new Date().toISOString(),
      }).eq('organization_id', job.organization_id).eq('id', job.id)
        .eq('source_payload_hash', job.source_payload_hash).eq('status', 'PROCESSING');
      failed += 1;
    }
  }
  return { claimed: jobs.length, completed, failed };
}
