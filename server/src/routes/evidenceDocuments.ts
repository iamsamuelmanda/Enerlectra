import crypto from 'node:crypto';
import path from 'node:path';
import { Router, type Request } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { createAgentPlan, createAgentRun } from '../services/agentRuntimeStore.js';

const BUCKET = 'organization-evidence';
const MAX_BYTES = 20 * 1024 * 1024;
const MIME_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);
const EXTENSIONS: Record<string,string> = {
  'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png',
  'text/csv': '.csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
};

export function sanitizeEvidenceFilename(value: unknown): string {
  if (typeof value !== 'string') return '';
  return path.basename(value.replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0,255);
}
export function validateEvidenceUpload(input: { filename: unknown; mimeType: unknown; byteSize: unknown }) {
  const filename = sanitizeEvidenceFilename(input.filename);
  const mimeType = typeof input.mimeType === 'string' ? input.mimeType.toLowerCase().trim() : '';
  const byteSize = Number(input.byteSize);
  if (!filename) return { ok:false as const, code:'INVALID_FILENAME' };
  if (!MIME_TYPES.has(mimeType)) return { ok:false as const, code:'UNSUPPORTED_FILE_TYPE' };
  if (!Number.isSafeInteger(byteSize) || byteSize < 1 || byteSize > MAX_BYTES) return { ok:false as const, code:'INVALID_FILE_SIZE' };
  const extension = path.extname(filename).toLowerCase();
  if (extension !== EXTENSIONS[mimeType]) return { ok:false as const, code:'FILE_EXTENSION_MISMATCH' };
  return { ok:true as const, filename, mimeType, byteSize };
}

export function validateEvidenceContent(mimeType: string, bytes: Buffer): boolean {
  if (mimeType === 'text/csv') return validateCsvBytes(bytes);
  if (mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') return validateXlsxArchive(bytes);
  return false;
}

function validateCsvBytes(bytes: Buffer): boolean {
  if (bytes.length === 0 || bytes.includes(0)) return false;
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return false; }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let quoted = false, fieldStart = true, fields = 1, rows = 1, hasValue = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') i++;
        else quoted = false;
      }
      continue;
    }
    if (ch === '"' && fieldStart) { quoted = true; fieldStart = false; hasValue = true; continue; }
    if (ch === ',' || ch === '\t') { fields++; fieldStart = true; continue; }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      rows++; fields = 1; fieldStart = true; continue;
    }
    if (ch === '"' || ch.charCodeAt(0) < 0x20 && ch !== '\t') return false;
    fieldStart = false; hasValue = true;
    if (fields > 512 || rows > 100000) return false;
  }
  return !quoted && hasValue && fields <= 512 && rows <= 100000;
}

function validateXlsxArchive(bytes: Buffer): boolean {
  // Inspect ZIP central-directory metadata without decompressing untrusted entries.
  const minEocd = Math.max(0, bytes.length - 65557);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= minEocd; i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0 || eocd + 22 > bytes.length) return false;
  const disk = bytes.readUInt16LE(eocd + 4), centralDisk = bytes.readUInt16LE(eocd + 6);
  const diskEntries = bytes.readUInt16LE(eocd + 8), entries = bytes.readUInt16LE(eocd + 10);
  const centralSize = bytes.readUInt32LE(eocd + 12), centralOffset = bytes.readUInt32LE(eocd + 16);
  const commentLength = bytes.readUInt16LE(eocd + 20);
  if (disk || centralDisk || diskEntries !== entries || entries < 2 || entries > 2048 ||
      eocd + 22 + commentLength !== bytes.length || centralOffset + centralSize > eocd) return false;
  let cursor = centralOffset, totalExpanded = 0;
  const names = new Set<string>();
  for (let i = 0; i < entries; i++) {
    if (cursor + 46 > bytes.length || bytes.readUInt32LE(cursor) !== 0x02014b50) return false;
    const flags = bytes.readUInt16LE(cursor + 8), compressed = bytes.readUInt32LE(cursor + 20);
    const expanded = bytes.readUInt32LE(cursor + 24), nameLength = bytes.readUInt16LE(cursor + 28);
    const extraLength = bytes.readUInt16LE(cursor + 30), entryComment = bytes.readUInt16LE(cursor + 32);
    const localOffset = bytes.readUInt32LE(cursor + 42);
    const end = cursor + 46 + nameLength + extraLength + entryComment;
    if (end > bytes.length || flags & 1 || localOffset >= centralOffset || !nameLength) return false;
    const name = bytes.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    if (name.startsWith('/') || name.split('/').includes('..') || name.includes('\\') || names.has(name)) return false;
    names.add(name);
    totalExpanded += expanded;
    if (totalExpanded > 32 * 1024 * 1024 || expanded > 0 && (compressed === 0 || expanded / compressed > 100)) return false;
    cursor = end;
  }
  return cursor === centralOffset + centralSize && names.has('[Content_Types].xml') &&
    names.has('xl/workbook.xml') && ![...names].some(name => /(^|\/)vbaProject\.bin$/i.test(name));
}

function bearer(req: Request) {
  const value = req.headers.authorization;
  return typeof value === 'string' && value.startsWith('Bearer ') ? value.slice(7).trim() : '';
}
export function createEvidenceDocumentsRouter(db: SupabaseClient): Router {
  const router = Router();
  const resolver = createTenantContextResolver(db);
  async function tenant(req: Request) {
    return resolver.resolve({
      accessToken: bearer(req),
      organizationId: req.header('x-organization-id') || undefined,
      correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
      requestId: req.header('x-request-id') || crypto.randomUUID(),
      source: 'api',
    });
  }
  function tenantError(error: unknown, res: any) {
    if (!(error instanceof TenantContextError)) return false;
    res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error:error.message, code:error.code });
    return true;
  }

  async function queueEvidenceExtraction(organizationId: string, actorId: string, document: {
    id: string; sha256: string;
  }, retryIdempotencyKey?: string) {
    const retryDigest = retryIdempotencyKey
      ? crypto.createHash('sha256').update(retryIdempotencyKey).digest('hex') : '';
    const runResult = await createAgentRun(db, {
      organizationId, requestedByActorId: actorId,
      agentKey: 'evidence-extractor',
      objective: 'Extract and prepare reviewable evidence from document ' + document.id,
      idempotencyKey: 'evidence-extract:' + document.id + ':' + document.sha256 + (retryDigest ? ':retry:' + retryDigest : ''),
      input: { documentId: document.id },
      availableAt: new Date(Date.now() + 30_000).toISOString(),
      maxAttempts: 5,
    });
    if (!runResult.duplicate) {
      try {
        const stepCount = await createAgentPlan(db, {
          runId: runResult.run.id, organizationId,
          steps: [{
            stepKey: 'extract-original', sequenceNumber: 0,
            stepType: 'EXTRACT_EVIDENCE_DOCUMENT', input: { documentId: document.id }, maxAttempts: 5,
          }],
        });
        if (stepCount !== 1) throw new Error('EVIDENCE_EXTRACTION_PLAN_INVALID');
        const { error } = await db.from('agent_runs').update({ available_at: new Date().toISOString() })
          .eq('organization_id', organizationId).eq('id', runResult.run.id).eq('status', 'QUEUED');
        if (error) throw new Error('EVIDENCE_EXTRACTION_RUN_RELEASE_FAILED');
      } catch (error) {
        await db.from('agent_runs').update({
          status: 'FAILED', error_code: 'EVIDENCE_EXTRACTION_PLAN_FAILED',
          finished_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        }).eq('organization_id', organizationId).eq('id', runResult.run.id).eq('status', 'QUEUED');
        throw error;
      }
    }
    const { error: statusError } = await db.from('evidence_documents').update({ status: 'EXTRACTION_QUEUED' })
      .eq('organization_id', organizationId).eq('id', document.id).in('status', ['STORED','EXTRACTION_QUEUED']);
    if (statusError) throw new Error('EVIDENCE_DOCUMENT_QUEUE_STATUS_FAILED');
    return { runId: runResult.run.id, duplicate: runResult.duplicate };
  }

  router.get('/', async (req,res) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('observation.read')) return res.status(403).json({error:'Forbidden',permission:'observation.read'});
      const {data,error} = await db.from('evidence_documents')
        .select('id,original_filename,mime_type,byte_size,sha256,status,classification,source_metadata,uploaded_at,created_at')
        .eq('organization_id',t.organizationId).order('created_at',{ascending:false}).limit(100);
      if(error) throw error;
      return res.json({documents:data??[],organizationId:t.organizationId});
    } catch(error) {
      if(tenantError(error,res)) return;
      return res.status(500).json({error:'Could not load evidence documents',code:'EVIDENCE_LIST_FAILED'});
    }
  });

  router.post('/upload-intents', async (req,res) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('observation.write')) return res.status(403).json({error:'Forbidden',permission:'observation.write'});
      const checked = validateEvidenceUpload({filename:req.body?.filename,mimeType:req.body?.mimeType,byteSize:req.body?.byteSize});
      if(!checked.ok) return res.status(400).json({error:checked.code,code:checked.code});
      const id = crypto.randomUUID();
      const objectPath = t.organizationId + '/' + id + EXTENSIONS[checked.mimeType];
      const {data:document,error:insertError} = await db.from('evidence_documents').insert({
        id,organization_id:t.organizationId,uploaded_by_actor_id:t.actorId,
        original_filename:checked.filename,storage_bucket:BUCKET,storage_path:objectPath,
        mime_type:checked.mimeType,byte_size:checked.byteSize,status:'PENDING_UPLOAD',
      }).select('id').single();
      if(insertError) throw insertError;
      const {data:grant,error:grantError} = await db.storage.from(BUCKET).createSignedUploadUrl(objectPath,{upsert:false});
      if(grantError) {
        // Keep the failed intent as an auditable record; do not rely on DELETE grants.
        await db.from('evidence_documents').update({status:'FAILED',source_metadata:{uploadIntentError:'SIGNED_UPLOAD_URL_CREATION_FAILED'}})
          .eq('id',id).eq('organization_id',t.organizationId).eq('status','PENDING_UPLOAD');
        throw grantError;
      }
      return res.status(201).json({documentId:document.id,path:grant.path,token:grant.token,bucket:BUCKET});
    } catch(error) {
      if(tenantError(error,res)) return;
      return res.status(500).json({error:'Could not create evidence upload authorization',code:'EVIDENCE_UPLOAD_INTENT_FAILED'});
    }
  });

  router.post('/:id/complete', async (req,res) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('observation.write')) return res.status(403).json({error:'Forbidden',permission:'observation.write'});
      const {data:document,error:lookupError} = await db.from('evidence_documents')
        .select('id,storage_path,mime_type,byte_size,status,sha256,uploaded_at,original_filename')
        .eq('id',req.params.id).eq('organization_id',t.organizationId).maybeSingle();
      if(lookupError) throw lookupError;
      if(!document) return res.status(404).json({error:'Evidence document not found'});
      if(document.status !== 'PENDING_UPLOAD') {
        if(document.sha256 && ['STORED','EXTRACTION_QUEUED'].includes(document.status)) {
          const queued = await queueEvidenceExtraction(t.organizationId, t.actorId, { id: document.id, sha256: document.sha256 });
          const { data:latest, error:latestError } = await db.from('evidence_documents')
            .select('id,original_filename,mime_type,byte_size,sha256,status,uploaded_at')
            .eq('organization_id',t.organizationId).eq('id',document.id).maybeSingle();
          if(latestError) throw latestError;
          return res.status(202).json({document:latest,extractionRunId:queued.runId,alreadyCompleted:true});
        }
        if(document.sha256 && ['EXTRACTED','REVIEW_REQUIRED','APPROVED'].includes(document.status)) {
          return res.json({document:{id:document.id,original_filename:document.original_filename,mime_type:document.mime_type,byte_size:document.byte_size,sha256:document.sha256,status:document.status,uploaded_at:document.uploaded_at},alreadyCompleted:true});
        }
        return res.status(409).json({error:'Upload is not pending',code:'UPLOAD_NOT_PENDING'});
      }
      const {data:file,error:downloadError} = await db.storage.from(BUCKET).download(document.storage_path);
      if(downloadError || !file) return res.status(409).json({error:'Uploaded object is not available yet',code:'UPLOAD_NOT_FOUND'});
      const bytes = Buffer.from(await file.arrayBuffer());
      if(bytes.length !== document.byte_size || bytes.length > MAX_BYTES) return res.status(400).json({error:'Uploaded file size does not match authorization',code:'UPLOAD_SIZE_MISMATCH'});
      const signatureOk = document.mime_type === 'application/pdf' ? bytes.subarray(0,5).toString() === '%PDF-'
        : document.mime_type === 'image/jpeg' ? bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
        : document.mime_type === 'image/png' ? bytes.length >= 24 && bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) && bytes.subarray(12,16).toString() === 'IHDR'
        : document.mime_type === 'text/csv' ? validateCsvBytes(bytes)
        : document.mime_type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ? validateXlsxArchive(bytes)
        : false;
      if(!signatureOk) {
        await db.storage.from(BUCKET).remove([document.storage_path]);
        await db.from('evidence_documents').update({status:'REJECTED'}).eq('id',document.id).eq('organization_id',t.organizationId);
        return res.status(400).json({error:'File signature does not match declared type',code:'FILE_SIGNATURE_MISMATCH'});
      }
      const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
      const {data:updated,error:updateError} = await db.from('evidence_documents').update({
        sha256,status:'STORED',uploaded_at:new Date().toISOString(),updated_at:new Date().toISOString(),
      }).eq('id',document.id).eq('organization_id',t.organizationId).eq('status','PENDING_UPLOAD')
        .select('id,original_filename,mime_type,byte_size,sha256,status,uploaded_at').single();
      if(updateError) {
        // Another completion request may have won the conditional transition.
        const {data:latest,error:latestError}=await db.from('evidence_documents')
          .select('id,original_filename,mime_type,byte_size,sha256,status,uploaded_at')
          .eq('id',document.id).eq('organization_id',t.organizationId).maybeSingle();
        if(latestError) throw latestError;
        if(latest?.sha256 && ['STORED','EXTRACTION_QUEUED','EXTRACTED','REVIEW_REQUIRED','APPROVED'].includes(latest.status)) {
          return res.json({document:latest,alreadyCompleted:true});
        }
        throw updateError;
      }
      const queued = await queueEvidenceExtraction(t.organizationId, t.actorId, { id: updated.id, sha256: updated.sha256 });
      const { data:queuedDocument, error:queuedDocumentError } = await db.from('evidence_documents')
        .select('id,original_filename,mime_type,byte_size,sha256,status,uploaded_at')
        .eq('organization_id',t.organizationId).eq('id',updated.id).maybeSingle();
      if(queuedDocumentError) throw queuedDocumentError;
      return res.status(202).json({document:queuedDocument ?? updated,extractionRunId:queued.runId});
    } catch(error) {
      if(tenantError(error,res)) return;
      return res.status(500).json({error:'Could not finalize evidence upload',code:'EVIDENCE_UPLOAD_FINALIZE_FAILED'});
    }
  });

  router.post('/:id/extractions/retry', async (req,res) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('observation.write')) return res.status(403).json({error:'Forbidden',permission:'observation.write'});
      const retryIdempotencyKey = String(req.header('idempotency-key') || req.body?.idempotencyKey || '');
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/.test(retryIdempotencyKey)) {
        return res.status(400).json({error:'A valid idempotency key is required',code:'EVIDENCE_RETRY_IDEMPOTENCY_REQUIRED'});
      }
      const {data:document,error:documentError} = await db.from('evidence_documents')
        .select('id,sha256,status').eq('organization_id',t.organizationId).eq('id',req.params.id).maybeSingle();
      if(documentError) throw documentError;
      if(!document) return res.status(404).json({error:'Evidence document not found'});
      if(!document.sha256) return res.status(409).json({error:'The original upload has no verified integrity hash',code:'EVIDENCE_RETRY_HASH_REQUIRED'});
      const retryDigest = crypto.createHash('sha256').update(retryIdempotencyKey).digest('hex');
      const runKey = 'evidence-extract:' + document.id + ':' + document.sha256 + ':retry:' + retryDigest;
      const {data:existingRun,error:existingRunError} = await db.from('agent_runs')
        .select('id,status').eq('organization_id',t.organizationId).eq('idempotency_key',runKey).maybeSingle();
      if(existingRunError) throw existingRunError;
      if(existingRun) return res.status(202).json({extractionRunId:existingRun.id,runStatus:existingRun.status,alreadyQueued:true});
      if(document.status !== 'FAILED') {
        return res.status(409).json({error:'Only failed evidence extraction can be retried',code:'EVIDENCE_RETRY_NOT_AVAILABLE'});
      }
      const {data:claimed,error:claimError} = await db.from('evidence_documents').update({status:'STORED',updated_at:new Date().toISOString()})
        .eq('organization_id',t.organizationId).eq('id',document.id).eq('status','FAILED')
        .select('id,sha256').maybeSingle();
      if(claimError) throw claimError;
      if(!claimed) {
        const {data:retryRun,error:retryRunError} = await db.from('agent_runs')
          .select('id,status').eq('organization_id',t.organizationId).eq('idempotency_key',runKey).maybeSingle();
        if(retryRunError) throw retryRunError;
        if(retryRun) return res.status(202).json({extractionRunId:retryRun.id,runStatus:retryRun.status,alreadyQueued:true});
        return res.status(409).json({error:'Evidence extraction is already being retried',code:'EVIDENCE_RETRY_ALREADY_CLAIMED'});
      }
      try {
        const queued = await queueEvidenceExtraction(t.organizationId,t.actorId,{id:claimed.id,sha256:claimed.sha256},retryIdempotencyKey);
        const {data:latest,error:latestError} = await db.from('evidence_documents')
          .select('id,original_filename,mime_type,byte_size,sha256,status,uploaded_at')
          .eq('organization_id',t.organizationId).eq('id',document.id).maybeSingle();
        if(latestError) throw latestError;
        return res.status(202).json({document:latest,extractionRunId:queued.runId,alreadyQueued:queued.duplicate});
      } catch(error) {
        await db.from('evidence_documents').update({status:'FAILED',updated_at:new Date().toISOString()})
          .eq('organization_id',t.organizationId).eq('id',document.id).eq('status','STORED');
        throw error;
      }
    } catch(error) {
      if(tenantError(error,res)) return;
      return res.status(500).json({error:'Could not retry evidence extraction',code:'EVIDENCE_EXTRACTION_RETRY_FAILED'});
    }
  });

  router.get('/:id/extractions/latest', async (req,res) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('observation.read')) return res.status(403).json({error:'Forbidden',permission:'observation.read'});
      const {data:document,error:documentError} = await db.from('evidence_documents')
        .select('id,status').eq('organization_id',t.organizationId).eq('id',req.params.id).maybeSingle();
      if(documentError) throw documentError;
      if(!document) return res.status(404).json({error:'Evidence document not found'});
      const {data:extraction,error:extractionError} = await db.from('evidence_document_extractions')
        .select('id,evidence_document_id,extraction_version,parser_key,parser_version,status,extracted_text,extraction_metadata,page_count,error_code,started_at,completed_at,created_at')
        .eq('organization_id',t.organizationId).eq('evidence_document_id',document.id)
        .order('extraction_version',{ascending:false}).limit(1).maybeSingle();
      if(extractionError) throw extractionError;
      if(!extraction) return res.json({extraction:null,candidates:[]});
      const {data:candidates,error:candidateError} = await db.from('evidence_document_candidates')
        .select('id,candidate_type,field_key,field_value,source_locator,confidence,review_status,reviewed_at,created_at')
        .eq('organization_id',t.organizationId).eq('evidence_document_id',document.id)
        .eq('extraction_id',extraction.id).order('created_at',{ascending:true}).limit(1000);
      if(candidateError) throw candidateError;
      return res.json({extraction,candidates:candidates??[]});
    } catch(error) {
      if(tenantError(error,res)) return;
      return res.status(500).json({error:'Could not load evidence extraction',code:'EVIDENCE_EXTRACTION_READ_FAILED'});
    }
  });

  router.post('/:id/candidates/:candidateId/review', async (req,res) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('observation.write')) return res.status(403).json({error:'Forbidden',permission:'observation.write'});
      const decision = req.body?.decision;
      if(!['ACCEPT','REJECT','CORRECT'].includes(decision)) return res.status(400).json({error:'Invalid review decision',code:'EVIDENCE_REVIEW_DECISION_INVALID'});
      const idempotencyKey = String(req.header('idempotency-key') || req.body?.idempotencyKey || '');
      if(!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/.test(idempotencyKey)) {
        return res.status(400).json({error:'A valid idempotency key is required',code:'EVIDENCE_REVIEW_IDEMPOTENCY_REQUIRED'});
      }
      const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim() : '';
      if(notes.length > 2000) return res.status(400).json({error:'Review notes are too long',code:'EVIDENCE_REVIEW_NOTES_TOO_LONG'});
      const correctionValue = req.body?.correctionValue;
      if(decision === 'CORRECT' && (correctionValue === undefined || correctionValue === null)) {
        return res.status(400).json({error:'Correction value is required',code:'EVIDENCE_REVIEW_CORRECTION_REQUIRED'});
      }
      const {data:document,error:documentError} = await db.from('evidence_documents')
        .select('id,uploaded_at').eq('organization_id',t.organizationId).eq('id',req.params.id).maybeSingle();
      if(documentError) throw documentError;
      if(!document) return res.status(404).json({error:'Evidence document not found'});
      const {data:candidate,error:candidateError} = await db.from('evidence_document_candidates')
        .select('id,evidence_document_id,extraction_id,candidate_type,field_key,field_value,source_locator,review_status')
        .eq('organization_id',t.organizationId).eq('evidence_document_id',document.id)
        .eq('id',req.params.candidateId).maybeSingle();
      if(candidateError) throw candidateError;
      if(!candidate) return res.status(404).json({error:'Evidence candidate not found'});
      const {data:existingReview,error:existingReviewError} = await db.from('evidence_document_reviews')
        .select('id,decision,correction_value,created_at')
        .eq('organization_id',t.organizationId).eq('candidate_id',candidate.id)
        .eq('idempotency_key',idempotencyKey).maybeSingle();
      if(existingReviewError) throw existingReviewError;
      let review = existingReview;
      if(!review) {
        if(candidate.review_status !== 'PENDING') return res.status(409).json({error:'Candidate has already been reviewed',code:'EVIDENCE_CANDIDATE_ALREADY_REVIEWED'});
        const {data:created,error:createError} = await db.from('evidence_document_reviews').insert({
          organization_id:t.organizationId,candidate_id:candidate.id,reviewed_by_actor_id:t.actorId,
          decision,correction_value:decision==='CORRECT'?correctionValue:null,notes:notes||null,idempotency_key:idempotencyKey,
        }).select('id,decision,correction_value,created_at').single();
        if(createError?.code === '23505') {
          const {data:retryReview,error:retryError} = await db.from('evidence_document_reviews')
            .select('id,decision,correction_value,created_at')
            .eq('organization_id',t.organizationId).eq('candidate_id',candidate.id)
            .eq('idempotency_key',idempotencyKey).maybeSingle();
          if(retryError) throw retryError;
          if(!retryReview) {
            const {data:winningReview,error:winningError} = await db.from('evidence_document_reviews')
              .select('id,decision,correction_value,created_at')
              .eq('organization_id',t.organizationId).eq('candidate_id',candidate.id).maybeSingle();
            if(winningError) throw winningError;
            if(winningReview) return res.status(409).json({error:'Candidate was reviewed by another request',code:'EVIDENCE_CANDIDATE_ALREADY_REVIEWED'});
          }
          review = retryReview;
        } else {
          if(createError) throw createError;
          review = created;
        }
      }
      if(!review) throw new Error('EVIDENCE_REVIEW_PERSISTENCE_FAILED');
      if(review.decision !== decision || (decision==='CORRECT' && JSON.stringify(review.correction_value) !== JSON.stringify(correctionValue))) {
        return res.status(409).json({error:'Idempotency key was used for a different review payload',code:'EVIDENCE_REVIEW_IDEMPOTENCY_CONFLICT'});
      }
      const nextStatus = decision==='ACCEPT'?'ACCEPTED':decision==='CORRECT'?'CORRECTED':'REJECTED';
      if(candidate.review_status === 'PENDING') {
        const {error:updateError} = await db.from('evidence_document_candidates')
          .update({review_status:nextStatus,reviewed_at:new Date().toISOString(),updated_at:new Date().toISOString()})
          .eq('organization_id',t.organizationId).eq('id',candidate.id).eq('review_status','PENDING');
        if(updateError) throw updateError;
      }
      let observationId: string | null = null;
      if(decision !== 'REJECT') {
        const {data:priorObservation,error:priorError} = await db.from('observations')
          .select('id').eq('organization_id',t.organizationId)
          .contains('provenance',{evidence_review_id:review.id}).maybeSingle();
        if(priorError) throw priorError;
        if(priorObservation) observationId = priorObservation.id;
        else {
          const acceptedValue = decision==='CORRECT'?review.correction_value:candidate.field_value;
          const {data:observation,error:observationError} = await db.from('observations').insert({
            organization_id:t.organizationId,actor_id:t.actorId,source:'evidence_document',
            observation_type:'DOCUMENT_CLAIM_REVIEWED',observed_at:document.uploaded_at??new Date().toISOString(),
            received_at:new Date().toISOString(),
            value:{candidateType:candidate.candidate_type,fieldKey:candidate.field_key,claim:acceptedValue},
            provenance:{evidence_document_id:document.id,extraction_id:candidate.extraction_id,
              evidence_candidate_id:candidate.id,evidence_review_id:review.id,
              source_locator:candidate.source_locator,epistemic_status:'reported',review_decision:decision},
          }).select('id').single();
          if(observationError) throw observationError;
          observationId = observation.id;
        }
      }
      return res.status(201).json({review,reviewStatus:nextStatus,observationId});
    } catch(error) {
      if(tenantError(error,res)) return;
      return res.status(500).json({error:'Could not record evidence review',code:'EVIDENCE_REVIEW_FAILED'});
    }
  });

  router.get('/:id/download', async (req,res) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('observation.read')) return res.status(403).json({error:'Forbidden',permission:'observation.read'});
      const {data:document,error} = await db.from('evidence_documents').select('storage_path,status')
        .eq('id',req.params.id).eq('organization_id',t.organizationId).maybeSingle();
      if(error) throw error;
      if(!document || document.status === 'PENDING_UPLOAD' || document.status === 'REJECTED') return res.status(404).json({error:'Evidence document not found'});
      const {data:grant,error:grantError} = await db.storage.from(BUCKET).createSignedUrl(document.storage_path,60);
      if(grantError) throw grantError;
      return res.json({url:grant.signedUrl,expiresInSeconds:60});
    } catch(error) {
      if(tenantError(error,res)) return;
      return res.status(500).json({error:'Could not authorize evidence download',code:'EVIDENCE_DOWNLOAD_FAILED'});
    }
  });
  return router;
}
