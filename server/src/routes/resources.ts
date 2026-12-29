import crypto from 'node:crypto';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { recordAudit } from '../services/audit.js';
import {resourceSearchFilter,resourceSearchOptions,resourcePage} from '../services/resourceSearch.js';
import { computeGoogleRoute } from '../services/googleRoutes.js';
import {normalizeCustomerFields} from '../services/customerFields.js';
import {customerImportBatchId,customerImportFailure,normalizeCustomerImportRow} from '../services/customerImport.js';
import { CUSTOMER_OCR_ALLOWED_TYPES, CUSTOMER_OCR_MAX_BYTES, CustomerPhotoOcrError, extractCustomerTextFromPhoto } from '../services/customerPhotoOcr.js';
import { fieldVisitAssigneeScope } from '../services/fieldVisitAccess.js';
import { loadEquipmentLifecycle } from '../services/equipmentLifecycle.js';

const OPERATION_HISTORY_SOURCES: Array<{ key:string; table:string; field?:string; customerField?:string; assetField?:string; eventField?:string; permission:string }> = [
  { key:'CUSTOMER_MANAGEMENT', table:'customer_relationship_operations', customerField:'customer_id', permission:'customer.read' },
  { key:'SITE_MANAGEMENT', table:'site_inspections', field:'site_id', permission:'site.read' },
  { key:'INSTALLATION', table:'installation_orders', field:'site_id', customerField:'customer_id', permission:'site.read' },
  { key:'COMMISSIONING', table:'commissioning_runs', field:'site_id', permission:'site.read' },
  { key:'WARRANTY', table:'warranty_claims', field:'site_id', customerField:'customer_id', assetField:'asset_id', permission:'customer.read' },
  { key:'MAINTENANCE', table:'maintenance_plans', field:'site_id', assetField:'asset_id', permission:'site.read' },
  { key:'FIELD_SERVICE', table:'field_service_orders', field:'site_id', customerField:'customer_id', assetField:'asset_id', permission:'site.read' },
  { key:'CUSTOMER_SUPPORT', table:'customer_support_cases', field:'site_id', customerField:'customer_id', assetField:'asset_id', permission:'customer.read' },
  { key:'REMOTE_SERVICE', table:'remote_service_sessions', field:'site_id', assetField:'asset_id', permission:'site.read' },
  { key:'MONITORING', table:'monitoring_alerts', field:'site_id', assetField:'asset_id', eventField:'observed_at', permission:'situation.read' },
  { key:'CONTRACT_MANAGEMENT', table:'contracts', field:'site_id', customerField:'customer_id', permission:'customer.read' },
];

function bearer(req: Request): string {
  const value = req.headers.authorization;
  return typeof value === 'string' && value.startsWith('Bearer ') ? value.slice(7).trim() : '';
}

function normalizeCustomerGroups(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > 20 || value.some(item => typeof item !== 'string' || !item.trim() || item.trim().length > 80)) return null;
  return [...new Set(value.map(item => (item as string).trim()))];
}

export function createResourcesRouter(db: SupabaseClient): Router {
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

  router.get('/customers', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('customer.read')) return res.status(403).json({ error: 'Forbidden', permission: 'customer.read' });
      const rawPage = Number.parseInt(String(req.query.page ?? '1'), 10);
      const rawPageSize = Number.parseInt(String(req.query.pageSize ?? '50'), 10);
      const page = Number.isFinite(rawPage) ? Math.max(1, rawPage) : 1;
      const pageSize = Number.isFinite(rawPageSize) ? Math.min(100, Math.max(1, rawPageSize)) : 50;
      const search = typeof req.query.search === 'string'
        ? req.query.search.trim().replace(/\s+/g, ' ').slice(0, 100)
        : '';
      const group = typeof req.query.group === 'string' ? req.query.group.trim() : '';
      if (typeof req.query.group === 'string' && (!group || group.length > 80)) return res.status(400).json({ error: 'Customer group must contain 1–80 characters', code: 'INVALID_CUSTOMER_GROUP' });
      const lookup=resourceSearchOptions({recordId:req.query.recordId});
      if(!lookup)return res.status(400).json({error:'Choose a valid customer.',code:'RESOURCE_SEARCH_INVALID'});
      const customerQuery=(head=false)=>{
        let query=db.from('customers').select('id,organization_id,party_id,external_ref,name,phone,email,status,metadata,created_at,updated_at',{count:'exact',head}).eq('organization_id', t.organizationId);
        if(lookup.recordId)query=query.eq('id',lookup.recordId);
        if(search)query=query.or(resourceSearchFilter(['name','email','phone'],search));
        if(group)query=query.contains('metadata', { customerGroups: [group] });
        return query;
      };
      const {data,total:count}=await resourcePage(customerQuery().order('created_at',{ascending:false}).order('id',{ascending:false}),()=>customerQuery(true),page,pageSize);
      return res.json({
        customers: data ?? [],
        organizationId: t.organizationId,
        canWrite: t.permissions.includes('customer.write'),
        page,
        pageSize,
        total: count ?? 0,
        totalPages: Math.ceil((count ?? 0) / pageSize),
      });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: 'Failed to load customers' });
    }
  });

  router.post('/customers', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('customer.write')) return res.status(403).json({ error: 'Forbidden', permission: 'customer.write' });
      const b = req.body ?? {};
      const fields = normalizeCustomerFields(b);
      if (fields.problem) return res.status(400).json({ error: fields.problem.message, code: fields.problem.code });
      if (Object.hasOwn(b, 'customerGroups') && !normalizeCustomerGroups(b.customerGroups)) return res.status(400).json({ error: 'Customer groups must contain up to 20 names of 1–80 characters', code: 'INVALID_CUSTOMER_GROUPS' });
      const metadata = typeof b.metadata === 'object' && b.metadata !== null && !Array.isArray(b.metadata) ? b.metadata : {};
      const { data, error } = await db.from('customers').insert({
        organization_id: t.organizationId,
        external_ref: fields.externalRef || null,
        name: fields.name,
        phone: fields.phone || null,
        email: fields.email || null,
        status: 'ACTIVE',
        metadata: Object.hasOwn(b, 'customerGroups') ? { ...metadata, customerGroups: normalizeCustomerGroups(b.customerGroups) } : metadata,
      }).select('id,organization_id,party_id,external_ref,name,phone,email,status,metadata,created_at,updated_at').single();
      if (error) throw error;
      return res.status(201).json({ success: true, customer: data, organizationId: t.organizationId });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      if (error && typeof error === 'object' && 'code' in error && error.code === '23505') return res.status(409).json({ error: 'A customer already uses this reference. Open that customer or enter a different reference.', code: 'CUSTOMER_REFERENCE_CONFLICT' });
      return res.status(500).json({ error: 'Could not save this customer. Try again.' });
    }
  });

  router.patch('/customers/:customerId/groups', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('customer.write')) return res.status(403).json({ error: 'Forbidden', permission: 'customer.write' });
      const customerId = req.params.customerId;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(customerId)) return res.status(400).json({ error: 'Invalid customer ID', code: 'INVALID_CUSTOMER_ID' });
      const groups = normalizeCustomerGroups(req.body?.groups);
      if (!groups) return res.status(400).json({ error: 'Customer groups must contain up to 20 names of 1–80 characters', code: 'INVALID_CUSTOMER_GROUPS' });
      const { data: current, error: readError } = await db.from('customers').select('id,metadata,updated_at').eq('id', customerId).eq('organization_id', t.organizationId).maybeSingle();
      if (readError) throw readError;
      if (!current) return res.status(404).json({ error: 'Customer not found' });
      const metadata = current.metadata && typeof current.metadata === 'object' && !Array.isArray(current.metadata) ? current.metadata : {};
      const { data, error } = await db.from('customers').update({ metadata: { ...metadata, customerGroups: groups } })
        .eq('id', customerId).eq('organization_id', t.organizationId).eq('updated_at', current.updated_at)
        .select('id,organization_id,external_ref,name,phone,email,status,metadata,created_at,updated_at').maybeSingle();
      if (error) throw error;
      if (!data) return res.status(409).json({ error: 'Customer details changed. Reload and try again.', code: 'CUSTOMER_GROUPS_CONCURRENT_UPDATE' });
      await recordAudit(db, { organizationId:t.organizationId,actorId:t.actorId,action:'CUSTOMER_GROUPS_UPDATED',resourceType:'CUSTOMER',resourceId:customerId,outcome:'SUCCESS',correlationId:t.correlationId,requestId:t.requestId,source:t.source,sourceIp:t.sourceIp,userAgent:t.userAgent,metadata:{groups} });
      return res.json({ success:true,customer:data,organizationId:t.organizationId });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: 'Failed to update customer groups', code: 'CUSTOMER_GROUPS_UPDATE_FAILED' });
    }
  });

  // Customer lifecycle updates are tenant-scoped and audited. This route
  // deliberately exposes stable customer semantics rather than industry-specific stages.
  router.patch('/customers/:customerId', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('customer.write')) return res.status(403).json({ error: 'Forbidden', permission: 'customer.write' });
      const customerId = req.params.customerId;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(customerId)) {
        return res.status(400).json({ error: 'Invalid customer ID', code: 'INVALID_CUSTOMER_ID' });
      }
      const body = req.body ?? {};
      const allowed = new Set(['name', 'phone', 'email', 'externalRef', 'status', 'metadata']);
      if (!Object.keys(body).length || Object.keys(body).some(key => !allowed.has(key))) {
        return res.status(400).json({ error: 'Provide supported customer fields only', code: 'INVALID_CUSTOMER_UPDATE' });
      }
      const patch: Record<string, unknown> = {};
      if (Object.hasOwn(body, 'name')) {
        if (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 200) return res.status(400).json({ error: 'Customer name must contain 1–200 characters', code: 'INVALID_CUSTOMER_NAME' });
        patch.name = body.name.trim();
      }
      if (Object.hasOwn(body, 'phone')) {
        if (body.phone !== null && (typeof body.phone !== 'string' || body.phone.trim().length > 80)) return res.status(400).json({ error: 'Phone must be text of at most 80 characters or null', code: 'INVALID_CUSTOMER_PHONE' });
        patch.phone = typeof body.phone === 'string' ? body.phone.trim() || null : null;
      }
      if (Object.hasOwn(body, 'email')) {
        if (body.email !== null && (typeof body.email !== 'string' || body.email.trim().length > 320 || body.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email.trim()))) return res.status(400).json({ error: 'Email address is invalid', code: 'INVALID_CUSTOMER_EMAIL' });
        patch.email = typeof body.email === 'string' ? body.email.trim().toLowerCase() || null : null;
      }
      if (Object.hasOwn(body, 'externalRef')) {
        if (body.externalRef !== null && (typeof body.externalRef !== 'string' || body.externalRef.trim().length > 200)) return res.status(400).json({ error: 'External reference must be at most 200 characters or null', code: 'INVALID_CUSTOMER_REFERENCE' });
        patch.external_ref = typeof body.externalRef === 'string' ? body.externalRef.trim() || null : null;
      }
      if (Object.hasOwn(body, 'status')) {
        if (!['ACTIVE', 'INACTIVE', 'ARCHIVED'].includes(body.status)) return res.status(400).json({ error: 'Unsupported customer status', code: 'INVALID_CUSTOMER_STATUS' });
        patch.status = body.status;
      }
      if (Object.hasOwn(body, 'metadata')) {
        if (!body.metadata || typeof body.metadata !== 'object' || Array.isArray(body.metadata)) return res.status(400).json({ error: 'Metadata must be an object', code: 'INVALID_CUSTOMER_METADATA' });
        patch.metadata = body.metadata;
      }
      const { data, error } = await db.from('customers').update(patch)
        .eq('id', customerId).eq('organization_id', t.organizationId)
        .select('id,organization_id,external_ref,name,phone,email,status,metadata,created_at,updated_at').maybeSingle();
      if (error) {
        if (error.code === '23505') return res.status(409).json({ error: 'A customer with this external reference already exists', code: 'CUSTOMER_REFERENCE_CONFLICT' });
        throw error;
      }
      if (!data) return res.status(404).json({ error: 'Customer not found' });
      await recordAudit(db, {
        organizationId: t.organizationId, actorId: t.actorId,
        action: 'CUSTOMER_UPDATED', resourceType: 'CUSTOMER', resourceId: customerId,
        outcome: 'SUCCESS', correlationId: t.correlationId, requestId: t.requestId,
        source: t.source, sourceIp: t.sourceIp, userAgent: t.userAgent,
        metadata: { changedFields: Object.keys(patch), resultingStatus: data.status },
      });
      return res.json({ success: true, customer: data, organizationId: t.organizationId });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: 'Failed to update customer', code: 'CUSTOMER_UPDATE_FAILED' });
    }
  });

  router.post('/customers/import/preview', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('customer.write')) return res.status(403).json({ error: 'Forbidden', permission: 'customer.write' });
      if (!t.permissions.includes('customer.read')) return res.status(403).json({ error: 'Access to customer records is required to preview or import this file.', permission: 'customer.read' });
      const rows = req.body?.rows;
      if (!Array.isArray(rows) || rows.length < 1 || rows.length > 250) return res.status(400).json({ error: 'Import must contain between 1 and 250 rows', code: 'INVALID_IMPORT_SIZE' });
      const normalized = rows.map(normalizeCustomerImportRow);
      const invalid = normalized.find(row => row.problem);
      if (invalid?.problem) return res.status(400).json({ error: `Customer row ${invalid.rowIndex + 1}: ${invalid.problem.message}`, code: invalid.problem.code, rowIndex: invalid.rowIndex });
      const { data, error } = await db.rpc('preview_customer_import', {
        p_organization_id: t.organizationId, p_actor_id: t.actorId,
        p_rows: normalized.map(({problem, ...row}) => row),
      });
      if (error) throw error;
      if (!data || !Array.isArray(data.rows) || data.rows.length !== rows.length || !Number.isInteger(data.duplicateCount)) throw new Error('CUSTOMER_IMPORT_PREVIEW_RESULT_INVALID');
      // A name alone never counts as the same customer, but the person importing should see it.
      const unmatched = new Set(normalized.filter((_, index) => !data.rows.find((item: any) => item?.rowIndex === index)?.duplicate).map(row => row.name.trim()).filter(Boolean));
      const names = [...unmatched], sameName = new Map<string, { id: string; name: string; email: string | null; phone: string | null }>();
      for (let start = 0; start < names.length; start += 40) {
        const { data: found, error: nameError } = await db.from('customers').select('id,name,email,phone')
          .eq('organization_id', t.organizationId).in('name', names.slice(start, start + 40));
        if (nameError) throw nameError;
        for (const customer of (found ?? []) as any[]) if (!sameName.has(customer.name)) sameName.set(customer.name, { id: customer.id, name: customer.name, email: customer.email ?? null, phone: customer.phone ?? null });
      }
      return res.json({
        organizationId: t.organizationId, duplicateCount: data.duplicateCount,
        rows: data.rows.map((item: any) => ({ ...item, nameMatch: item?.duplicate ? null : sameName.get(normalized[item?.rowIndex]?.name.trim() ?? '') ?? null })),
      });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      const failure = customerImportFailure(error);
      if (failure) return res.status(failure.status).json({ error: failure.error, code: failure.code });
      return res.status(500).json({ error: 'Could not check this customer file. Try again.', code: 'CUSTOMER_IMPORT_PREVIEW_FAILED' });
    }
  });

  router.post('/customers/import', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('customer.write')) return res.status(403).json({ error: 'Forbidden', permission: 'customer.write' });
      if (!t.permissions.includes('customer.read')) return res.status(403).json({ error: 'Access to customer records is required to preview or import this file.', permission: 'customer.read' });
      const batchId = customerImportBatchId(req.body?.batchId);
      const rows = req.body?.rows;
      if (!batchId || !Array.isArray(rows) || rows.length < 1 || rows.length > 250) return res.status(400).json({ error: 'Choose a valid import batch with 1 to 250 customer rows.', code: 'INVALID_IMPORT_BATCH' });
      // The same rows always use the same batch, so a repeat returns the first run's results.
      // Rows saved before this request are reported as such, not as newly saved.
      const { data: earlier, error: earlierError } = await db.from('customer_import_records').select('row_key,created_at')
        .eq('organization_id', t.organizationId).eq('batch_id', batchId);
      if (earlierError) throw earlierError;
      const earlierRows = new Map(((earlier ?? []) as any[]).map(record => [record.row_key, record.created_at]));
      const results: Array<{ rowIndex: number; status: string; [key: string]: unknown }> = [];
      for (let index = 0; index < rows.length; index++) {
        const row = normalizeCustomerImportRow(rows[index], index);
        if (row.problem) {
          results.push({ rowIndex: index, status: 'INVALID', message: row.problem.message });
          continue;
        }
        const { data, error } = await db.rpc('import_customer_record', {
          p_organization_id: t.organizationId, p_actor_id: t.actorId, p_batch_id: batchId, p_row_key: `${batchId}:${index}`,
          p_name: row.name, p_email: row.email || null, p_phone: row.phone || null, p_external_ref: row.externalRef || null,
          p_duplicate_mode: row.duplicateMode, p_correlation_id: t.correlationId,
        });
        if (error) throw error;
        const item = Array.isArray(data) ? data[0] : data;
        if (!item || !['IMPORTED', 'DUPLICATE_SKIPPED'].includes(item.result_status)) throw new Error('CUSTOMER_IMPORT_RESULT_INVALID');
        results.push({ rowIndex: index, status: item.result_status, customerId: item.customer_id, duplicateCustomerId: item.duplicate_customer_id });
      }
      return res.json({
        success: true, organizationId: t.organizationId, batchId, results,
        imported: results.filter(row => row.status === 'IMPORTED').length,
        skipped: results.filter(row => row.status === 'DUPLICATE_SKIPPED').length,
        invalid: results.filter(row => row.status === 'INVALID').length,
        savedEarlier: results.filter(row => row.status === 'IMPORTED' && earlierRows.has(`${batchId}:${row.rowIndex}`)).length,
        checkedEarlier: results.filter(row => earlierRows.has(`${batchId}:${row.rowIndex}`)).length,
        earlierRunAt: [...earlierRows.values()].sort()[0] ?? null,
      });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      const failure = customerImportFailure(error);
      if (failure) return res.status(failure.status).json({ error: failure.error, code: failure.code });
      return res.status(500).json({ error: 'Import paused. Retry the same file and batch to check the saved rows.', code: 'CUSTOMER_IMPORT_FAILED' });
    }
  });

  // Authenticate and authorize before accepting the photo bytes.
  const authorizeCustomerOcr = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('customer.write')) { res.status(403).json({ error: 'Forbidden', permission: 'customer.write' }); return; }
      if (!t.permissions.includes('customer.read')) { res.status(403).json({ error: 'Access to customer records is required.', permission: 'customer.read' }); return; }
      res.locals.customerOcrOrganizationId = t.organizationId;
      next();
    } catch (error) {
      if (error instanceof TenantContextError) { res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code }); return; }
      res.status(500).json({ error: 'Could not verify access to customer records.' });
    }
  };
  const customerOcrImageUpload = (req: Request, res: Response, next: NextFunction) => {
    express.raw({
      type: [...CUSTOMER_OCR_ALLOWED_TYPES],
      limit: CUSTOMER_OCR_MAX_BYTES,
      inflate: false,
    })(req, res, (err: unknown) => {
      if (!err) { next(); return; }
      const status = typeof (err as { status?: unknown })?.status === 'number' ? (err as { status: number }).status : 400;
      const code = status === 413 ? 'CUSTOMER_OCR_IMAGE_TOO_LARGE' : 'CUSTOMER_OCR_UNSUPPORTED_IMAGE';
      res.status(status).json({
        error: status === 413
          ? 'This photo is too large. Choose an image under 6 MB or crop closer to the list.'
          : 'Take or choose a JPEG, PNG or WebP photo.',
        code,
      });
    });
  };

  router.post('/customers/import/ocr', authorizeCustomerOcr, customerOcrImageUpload, async (req, res) => {
    try {
      if (!Buffer.isBuffer(req.body)) {
        return res.status(400).json({ error: 'Take or choose a JPEG, PNG or WebP photo of your customer list.', code: 'CUSTOMER_OCR_IMAGE_REQUIRED' });
      }
      const extracted = await extractCustomerTextFromPhoto(req.body);
      return res.json({
        organizationId: res.locals.customerOcrOrganizationId,
        text: extracted.text,
        confidence: extracted.confidence,
        lineCount: extracted.lineCount,
      });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      if (error instanceof CustomerPhotoOcrError) return res.status(error.status).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: 'Could not read text from this photo. Try again in clearer light.', code: 'CUSTOMER_OCR_FAILED' });
    }
  });

  router.post('/customers/:customerId/observations/manual-communication', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('observation.write')) return res.status(403).json({ error: 'Forbidden', permission: 'observation.write' });
      const body = req.body ?? {};
      const channel = body.channel === 'WHATSAPP_MESSENGER' ? 'WHATSAPP_MESSENGER' : '';
      const outcome = typeof body.outcome === 'string' && ['CONTACTED','NO_ANSWER','FOLLOW_UP_REQUIRED','CUSTOMER_REPLIED'].includes(body.outcome) ? body.outcome : '';
      const note = typeof body.note === 'string' ? body.note.trim() : '';
      const observedAt = typeof body.observedAt === 'string' && !Number.isNaN(Date.parse(body.observedAt)) ? new Date(body.observedAt).toISOString() : new Date().toISOString();
      if (!channel || !outcome || note.length > 2000) return res.status(400).json({ error: 'Provide a supported channel, outcome and note of at most 2,000 characters', code: 'INVALID_MANUAL_COMMUNICATION' });
      const { data: customer, error: customerError } = await db.from('customers').select('id').eq('id', req.params.customerId).eq('organization_id', t.organizationId).maybeSingle();
      if (customerError) throw customerError;
      if (!customer) return res.status(404).json({ error: 'Customer not found in organization' });
      const { data, error } = await db.from('observations').insert({
        organization_id: t.organizationId, actor_id: t.actorId, customer_id: customer.id,
        source: 'WHATSAPP_MESSENGER_MANUAL', observation_type: 'COMMUNICATION_INTERACTION',
        observed_at: observedAt, received_at: new Date().toISOString(),
        value: { channel, outcome, note, capture_kind: 'MANUAL_STAFF_ASSERTION' },
        provenance: { capture_method: 'MANUAL', recorded_by_actor_id: t.actorId, recorded_by_organization_member: true, provider_authenticated: false, synchronized: false, external_message_content: false },
        correlation_id: t.correlationId,
      }).select('id,organization_id,actor_id,customer_id,source,observation_type,observed_at,received_at,value,provenance').single();
      if (error) throw error;
      return res.status(201).json({ success: true, observation: data, organizationId: t.organizationId });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: 'Could not record manual communication', code: 'MANUAL_COMMUNICATION_CAPTURE_FAILED' });
    }
  });

  router.get('/customers/:customerId/overview', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('customer.read')) return res.status(403).json({ error: 'Forbidden', permission: 'customer.read' });
      const customerId = req.params.customerId;
      const { data: customer, error: customerError } = await db.from('customers')
        .select('id,organization_id,external_ref,name,phone,email,status,metadata,created_at,updated_at,party_id')
        .eq('id', customerId).eq('organization_id', t.organizationId).maybeSingle();
      if (customerError) throw customerError;
      if (!customer) return res.status(404).json({ error: 'Customer not found' });

      const requests: Array<PromiseLike<{ key: string; data: any[] }>> = [];
      const empty = (key: string) => Promise.resolve({ key, data: [] as any[] });
      if (t.permissions.includes('site.read')) requests.push(db.from('sites')
        .select('id,name,address,status,created_at').eq('organization_id', t.organizationId).eq('customer_id', customerId)
        .order('created_at', { ascending: false }).limit(50)
        .then(({ data, error }) => { if (error) throw error; return { key: 'sites', data: data ?? [] }; }));
      else requests.push(empty('sites'));
      if (t.permissions.includes('asset.read')) requests.push(db.from('assets')
        .select('id,site_id,asset_type,manufacturer,model,serial_number,status,installed_at,created_at').eq('organization_id', t.organizationId).eq('customer_id', customerId)
        .order('created_at', { ascending: false }).limit(100)
        .then(({ data, error }) => { if (error) throw error; return { key: 'assets', data: data ?? [] }; }));
      else requests.push(empty('assets'));
      if (t.permissions.includes('situation.read')) requests.push(db.from('situations')
        .select('id,situation_type,status,severity,title,summary,site_id,asset_id,opened_at,resolved_at,updated_at').eq('organization_id', t.organizationId).eq('customer_id', customerId)
        .order('opened_at', { ascending: false }).limit(100)
        .then(({ data, error }) => { if (error) throw error; return { key: 'situations', data: data ?? [] }; }));
      else requests.push(empty('situations'));
      if (t.permissions.includes('work.read')) requests.push(db.from('work_items')
        .select('id,situation_id,work_type,status,priority,title,description,site_id,asset_id,assigned_actor_id,due_at,completed_at,created_at,updated_at').eq('organization_id', t.organizationId).eq('customer_id', customerId)
        .order('created_at', { ascending: false }).limit(100)
        .then(({ data, error }) => { if (error) throw error; return { key: 'work', data: data ?? [] }; }));
      else requests.push(empty('work'));
      if (t.permissions.includes('observation.read')) requests.push(db.from('observations')
        .select('id,source,observation_type,observed_at,received_at,value,provenance').eq('organization_id', t.organizationId).eq('customer_id', customerId)
        .order('received_at', { ascending: false }).limit(100)
        .then(({ data, error }) => { if (error) throw error; return { key: 'observations', data: data ?? [] }; }));
      else requests.push(empty('observations'));
      // Read native records from their owning domains; never create a second history store.
      const operationSources = OPERATION_HISTORY_SOURCES.filter(source =>
        source.customerField && t.permissions.includes(source.permission) && t.operatingContext.capabilities.includes(source.key));
      requests.push(Promise.all(operationSources.map(async source => {
        let query: any = db.from(source.table).select('id,title,status,created_at,updated_at,due_at')
          .eq('organization_id', t.organizationId).eq(source.customerField!, customerId);
        const visitScope = source.key === 'FIELD_SERVICE' ? fieldVisitAssigneeScope(t) : null;
        if (visitScope) query = query.eq('assigned_to', visitScope);
        const { data, error } = await query.order('updated_at', { ascending: false }).limit(50);
        if (error) throw error;
        return (data ?? []).map(row => ({ id:row.id, source:source.key, title:row.title, status:row.status,
          occurredAt:row.updated_at || row.created_at, dueAt:row.due_at ?? null }));
      })).then(groups => ({ key:'operations', data:groups.flat() })));
      const related = await Promise.all(requests);
      const result = Object.fromEntries(related.map(item => [item.key, item.data]));
      const [areas, notes] = await Promise.all([customerAreaSummaries(db, t, customerId), customerNotes(db, t, customer.party_id)]);
      return res.json({
        customer,
        sites: result.sites,
        assets: result.assets,
        situations: result.situations,
        work: result.work,
        observations: result.observations,
        operations: result.operations.sort((a,b) => Date.parse(b.occurredAt)-Date.parse(a.occurredAt)).slice(0,250),
        // What this business does decides what a customer's page shows: only work areas it has switched on.
        workAreas: t.operatingContext.capabilities,
        businessModels: Array.isArray(t.operatingContext.profileConfiguration?.business_models) ? t.operatingContext.profileConfiguration.business_models : [],
        areas,
        notes,
        permissions: {
          customerWrite: t.permissions.includes('customer.write'),
          startWarrantyClaim: t.operatingContext.capabilities.includes('WARRANTY') && t.permissions.includes('work.execute'),
          sites: t.permissions.includes('site.read'),
          assets: t.permissions.includes('asset.read'),
          situations: t.permissions.includes('situation.read'),
          work: t.permissions.includes('work.read'),
          observations: t.permissions.includes('observation.read'),
        },
        organizationId: t.organizationId,
      });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: 'Failed to load customer overview' });
    }
  });

  router.get('/sites', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('site.read')) return res.status(403).json({ error: 'Forbidden', permission: 'site.read' });
      const options=resourceSearchOptions(req.query);
      if(!options||options.siteId)return res.status(400).json({error:'Check the search and page details.',code:'RESOURCE_SEARCH_INVALID'});
      const base=(head=false)=>{
        let query=db.from('sites').select('id,organization_id,customer_id,name,address,latitude,longitude,status,metadata,created_at,updated_at',options.paged?{count:'exact',head}:undefined).eq('organization_id',t.organizationId);
        if(options.recordId)query=query.eq('id',options.recordId);
        if(options.search)query=query.or(resourceSearchFilter(['name', 'address'],options.search));

        return query;
      };
      if(!options.paged){
        const {data,error}=await base().order('created_at',{ascending:false}).order('id',{ascending:false}).limit(100);
        if(error)throw error;
        return res.json({sites:data??[],organizationId:t.organizationId,canWrite:t.permissions.includes('site.write')});
      }
      const result=await resourcePage(base().order('created_at',{ascending:false}).order('id',{ascending:false}),()=>base(true),options.page,options.pageSize);
      return res.json({sites:result.data,organizationId:t.organizationId,canWrite:t.permissions.includes('site.write'),page:options.page,pageSize:options.pageSize,total:result.total,totalPages:Math.ceil(result.total/options.pageSize)});
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: 'Failed to load sites' });
    }
  });

  router.post('/sites', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('site.write')) return res.status(403).json({ error: 'Forbidden', permission: 'site.write' });
      const b = req.body ?? {};
      if (typeof b.name !== 'string' || !b.name.trim()) return res.status(400).json({ error: 'Site name is required' });
      const hasLatitude = typeof b.latitude === 'number';
      const hasLongitude = typeof b.longitude === 'number';
      if (hasLatitude !== hasLongitude || (hasLatitude && (!Number.isFinite(b.latitude) || b.latitude < -90 || b.latitude > 90 || !Number.isFinite(b.longitude) || b.longitude < -180 || b.longitude > 180))) {
        return res.status(400).json({ error: 'Enter both valid coordinates, or leave both blank', code: 'INVALID_SITE_COORDINATES' });
      }

      if (b.customerId) {
        const { data: customer, error } = await db.from('customers').select('id').eq('id', b.customerId).eq('organization_id', t.organizationId).maybeSingle();
        if (error) throw error;
        if (!customer) return res.status(404).json({ error: 'Customer not found in organization' });
      }

      const { data, error } = await db.from('sites').insert({
        organization_id: t.organizationId,
        customer_id: b.customerId ?? null,
        name: b.name.trim(),
        address: typeof b.address === 'string' ? b.address.trim() || null : null,
        latitude: typeof b.latitude === 'number' ? b.latitude : null,
        longitude: typeof b.longitude === 'number' ? b.longitude : null,
        status: 'ACTIVE',
        metadata: typeof b.metadata === 'object' && b.metadata !== null ? b.metadata : {},
      }).select('id,organization_id,customer_id,name,address,latitude,longitude,status,metadata,created_at,updated_at').single();
      if (error) throw error;
      return res.status(201).json({ success: true, site: data, organizationId: t.organizationId });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to create site' });
    }
  });

  router.patch('/sites/:siteId', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('site.write')) return res.status(403).json({ error: 'Forbidden', permission: 'site.write' });
      const siteId = req.params.siteId;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(siteId)) return res.status(400).json({ error: 'Invalid site ID', code: 'INVALID_SITE_ID' });
      const body = req.body ?? {};
      const allowed = new Set(['name','address','status']);
      if (!body || typeof body !== 'object' || Array.isArray(body) || !Object.keys(body).length || Object.keys(body).some(key => !allowed.has(key))) return res.status(400).json({ error: 'Provide supported site fields only', code: 'INVALID_SITE_UPDATE' });
      const patch: Record<string, unknown> = {};
      if (Object.hasOwn(body, 'name')) {
        if (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 200) return res.status(400).json({ error: 'Site name must contain 1–200 characters', code: 'INVALID_SITE_NAME' });
        patch.name = body.name.trim();
      }
      if (Object.hasOwn(body, 'address')) {
        if (body.address !== null && (typeof body.address !== 'string' || body.address.trim().length > 500)) return res.status(400).json({ error: 'Address must contain at most 500 characters or be empty', code: 'INVALID_SITE_ADDRESS' });
        patch.address = typeof body.address === 'string' ? body.address.trim() || null : null;
      }
      if (Object.hasOwn(body, 'status')) {
        if (!['ACTIVE','INACTIVE','ARCHIVED'].includes(body.status)) return res.status(400).json({ error: 'Unsupported site status', code: 'INVALID_SITE_STATUS' });
        patch.status = body.status;
      }
      const { data, error } = await db.from('sites').update(patch).eq('id', siteId).eq('organization_id', t.organizationId)
        .select('id,organization_id,customer_id,name,address,latitude,longitude,status,metadata,created_at,updated_at').maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ error: 'Site not found' });
      await recordAudit(db, { organizationId:t.organizationId,actorId:t.actorId,action:'SITE_UPDATED',resourceType:'SITE',resourceId:siteId,outcome:'SUCCESS',correlationId:t.correlationId,requestId:t.requestId,source:t.source,sourceIp:t.sourceIp,userAgent:t.userAgent,metadata:{changedFields:Object.keys(patch),resultingStatus:data.status} });
      return res.json({ success:true,site:data,organizationId:t.organizationId });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: 'Failed to update site', code: 'SITE_UPDATE_FAILED' });
    }
  });

  router.put('/sites/:siteId/location', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('site.write')) return res.status(403).json({ error: 'Forbidden', permission: 'site.write' });
      const siteId = req.params.siteId;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(siteId)) {
        return res.status(400).json({ error: 'Invalid site ID', code: 'INVALID_SITE_ID' });
      }
      const { latitude, longitude } = req.body ?? {};
      if (typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
          typeof longitude !== 'number' || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
        return res.status(400).json({ error: 'Enter valid decimal-degree coordinates', code: 'INVALID_SITE_COORDINATES' });
      }
      const { data, error } = await db.from('sites').update({ latitude, longitude })
        .eq('id', siteId).eq('organization_id', t.organizationId)
        .select('id,organization_id,name,latitude,longitude').maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
      return res.json({ site: data, organizationId: t.organizationId });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: 'Could not save site coordinates' });
    }
  });

  router.post('/sites/route', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('site.read')) return res.status(403).json({ error: 'Forbidden', permission: 'site.read' });
      const { originSiteId, destinationSiteId } = req.body ?? {};
      const isUuid = (value: unknown): value is string => typeof value === 'string'
        && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
      if (!isUuid(originSiteId) || !isUuid(destinationSiteId) || originSiteId === destinationSiteId) {
        return res.status(400).json({ error: 'Choose two different sites', code: 'INVALID_SITE_ROUTE' });
      }

      const { data, error } = await db.from('sites')
        .select('id,latitude,longitude')
        .eq('organization_id', t.organizationId)
        .in('id', [originSiteId, destinationSiteId]);
      if (error) throw error;
      if (!Array.isArray(data) || data.length !== 2) return res.status(404).json({ error: 'One or both sites were not found', code: 'SITE_NOT_FOUND' });
      const origin = data.find((site: any) => site.id === originSiteId);
      const destination = data.find((site: any) => site.id === destinationSiteId);
      const validCoordinates = (site: any) => typeof site?.latitude === 'number' && Number.isFinite(site.latitude)
        && site.latitude >= -90 && site.latitude <= 90
        && typeof site?.longitude === 'number' && Number.isFinite(site.longitude)
        && site.longitude >= -180 && site.longitude <= 180;
      if (!validCoordinates(origin) || !validCoordinates(destination)) {
        return res.status(422).json({ error: 'Add valid coordinates to both sites before planning travel', code: 'SITE_COORDINATES_REQUIRED' });
      }

      try {
        const route = await computeGoogleRoute(
          { latitude: origin.latitude, longitude: origin.longitude },
          { latitude: destination.latitude, longitude: destination.longitude },
        );
        return res.json({ route, organizationId: t.organizationId });
      } catch (error) {
        const knownCodes = new Set([
          'GOOGLE_MAPS_NOT_CONFIGURED',
          'GOOGLE_MAPS_API_ACCESS_DENIED',
          'GOOGLE_MAPS_RATE_LIMITED',
          'GOOGLE_MAPS_PROVIDER_UNAVAILABLE',
          'GOOGLE_MAPS_ROUTE_UNAVAILABLE',
        ]);
        const candidate = error instanceof Error ? error.message : '';
        const code = knownCodes.has(candidate) ? candidate : 'GOOGLE_MAPS_PROVIDER_UNAVAILABLE';
        const status = code === 'GOOGLE_MAPS_NOT_CONFIGURED' ? 503 : code === 'GOOGLE_MAPS_RATE_LIMITED' ? 429 : 502;
        return res.status(status).json({ error: 'Google Maps could not calculate this route', code });
      }
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: 'Failed to calculate site route' });
    }
  });

  router.get('/assets', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('asset.read')) return res.status(403).json({ error: 'Forbidden', permission: 'asset.read' });
      const options=resourceSearchOptions(req.query);
      if(!options)return res.status(400).json({error:'Check the search and page details.',code:'RESOURCE_SEARCH_INVALID'});
      const base=(head=false)=>{
        let query=db.from('assets').select('id,organization_id,site_id,customer_id,asset_type,manufacturer,model,serial_number,status,installed_at,metadata,created_at,updated_at',options.paged?{count:'exact',head}:undefined).eq('organization_id',t.organizationId);
        if(options.recordId)query=query.eq('id',options.recordId);
        if(options.search)query=query.or(resourceSearchFilter(['asset_type', 'manufacturer', 'model', 'serial_number'],options.search));
        if(options.siteId)query=query.eq('site_id',options.siteId);
        return query;
      };
      if(!options.paged){
        const {data,error}=await base().order('created_at',{ascending:false}).order('id',{ascending:false}).limit(100);
        if(error)throw error;
        return res.json({assets:data??[],organizationId:t.organizationId,canWrite:t.permissions.includes('asset.write')});
      }
      const result=await resourcePage(base().order('created_at',{ascending:false}).order('id',{ascending:false}),()=>base(true),options.page,options.pageSize);
      return res.json({assets:result.data,organizationId:t.organizationId,canWrite:t.permissions.includes('asset.write'),page:options.page,pageSize:options.pageSize,total:result.total,totalPages:Math.ceil(result.total/options.pageSize)});
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: 'Failed to load assets' });
    }
  });

  router.post('/assets', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('asset.write')) return res.status(403).json({ error: 'Forbidden', permission: 'asset.write' });
      const b = req.body ?? {};
      if (typeof b.assetType !== 'string' || !b.assetType.trim()) return res.status(400).json({ error: 'Asset type is required' });

      if (b.customerId) {
        const { data: customer, error } = await db.from('customers').select('id').eq('id', b.customerId).eq('organization_id', t.organizationId).maybeSingle();
        if (error) throw error;
        if (!customer) return res.status(404).json({ error: 'Customer not found in organization' });
      }

      if (b.siteId) {
        const { data: site, error } = await db.from('sites').select('id,customer_id').eq('id', b.siteId).eq('organization_id', t.organizationId).maybeSingle();
        if (error) throw error;
        if (!site) return res.status(404).json({ error: 'Site not found in organization' });
        if (b.customerId && site.customer_id && site.customer_id !== b.customerId) return res.status(409).json({ error: 'Site belongs to a different customer' });
      }

      const { data, error } = await db.from('assets').insert({
        organization_id: t.organizationId,
        site_id: b.siteId ?? null,
        customer_id: b.customerId ?? null,
        asset_type: b.assetType.trim(),
        manufacturer: typeof b.manufacturer === 'string' ? b.manufacturer.trim() || null : null,
        model: typeof b.model === 'string' ? b.model.trim() || null : null,
        serial_number: typeof b.serialNumber === 'string' ? b.serialNumber.trim() || null : null,
        status: 'ACTIVE',
        installed_at: b.installedAt ?? null,
        metadata: typeof b.metadata === 'object' && b.metadata !== null ? b.metadata : {},
      }).select('id,organization_id,site_id,customer_id,asset_type,manufacturer,model,serial_number,status,installed_at,metadata,created_at,updated_at').single();
      if (error) throw error;
      return res.status(201).json({ success: true, asset: data, organizationId: t.organizationId });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to create asset' });
    }
  });

  router.patch('/assets/:assetId', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('asset.write')) return res.status(403).json({ error: 'Forbidden', permission: 'asset.write' });
      const assetId = req.params.assetId;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(assetId)) return res.status(400).json({ error: 'Invalid asset ID', code: 'INVALID_ASSET_ID' });
      const body = req.body ?? {};
      const allowed = new Set(['assetType','manufacturer','model','serialNumber','status','customerId','siteId','installedAt']);
      if (!body || typeof body !== 'object' || Array.isArray(body) || !Object.keys(body).length || Object.keys(body).some(key => !allowed.has(key))) return res.status(400).json({ error: 'Provide supported equipment fields only', code: 'INVALID_ASSET_UPDATE' });
      const { data: current, error: currentError } = await db.from('assets').select('id,site_id,customer_id').eq('id',assetId).eq('organization_id',t.organizationId).maybeSingle();
      if (currentError) throw currentError;
      if (!current) return res.status(404).json({ error: 'Equipment not found' });
      const patch: Record<string, unknown> = {};
      if (Object.hasOwn(body, 'assetType')) {
        if (typeof body.assetType !== 'string' || !body.assetType.trim() || body.assetType.trim().length > 100) return res.status(400).json({ error: 'Equipment type must contain 1–100 characters', code: 'INVALID_ASSET_TYPE' });
        patch.asset_type = body.assetType.trim();
      }
      for (const [input, column, label, max] of [['manufacturer','manufacturer','Manufacturer',200],['model','model','Model',200],['serialNumber','serial_number','Serial number',160]] as const) {
        if (!Object.hasOwn(body,input)) continue;
        const value = body[input];
        if (value !== null && (typeof value !== 'string' || value.trim().length > max)) return res.status(400).json({ error: `${label} must be at most ${max} characters or empty`, code: 'INVALID_ASSET_FIELD' });
        patch[column] = typeof value === 'string' ? value.trim() || null : null;
      }
      if (Object.hasOwn(body, 'status')) {
        if (!['ACTIVE','INACTIVE','FAULTED','RETIRED'].includes(body.status)) return res.status(400).json({ error: 'Unsupported equipment status', code: 'INVALID_ASSET_STATUS' });
        patch.status = body.status;
      }
      if (Object.hasOwn(body, 'installedAt')) {
        if (body.installedAt !== null && (typeof body.installedAt !== 'string' || !Number.isFinite(Date.parse(body.installedAt)))) return res.status(400).json({ error: 'Installed date must be valid or empty', code: 'INVALID_ASSET_INSTALLED_DATE' });
        patch.installed_at = typeof body.installedAt === 'string' ? new Date(body.installedAt).toISOString() : null;
      }
      const customerId = Object.hasOwn(body,'customerId') ? body.customerId : current.customer_id;
      const siteId = Object.hasOwn(body,'siteId') ? body.siteId : current.site_id;
      if (Object.hasOwn(body,'customerId')) {
        if (customerId !== null && (typeof customerId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(customerId))) return res.status(400).json({ error: 'Choose a valid customer or leave it empty', code: 'INVALID_ASSET_CUSTOMER' });
        if (customerId) {
          const { data, error } = await db.from('customers').select('id').eq('id',customerId).eq('organization_id',t.organizationId).maybeSingle();
          if (error) throw error;
          if (!data) return res.status(404).json({ error: 'Customer not found in organization' });
        }
        patch.customer_id = customerId;
      }
      if (Object.hasOwn(body,'siteId')) {
        if (siteId !== null && (typeof siteId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(siteId))) return res.status(400).json({ error: 'Choose a valid site or leave it empty', code: 'INVALID_ASSET_SITE' });
        patch.site_id = siteId;
      }
      let siteCustomerId: string|null = null;
      if (siteId) {
        const { data, error } = await db.from('sites').select('id,customer_id').eq('id',siteId).eq('organization_id',t.organizationId).maybeSingle();
        if (error) throw error;
        if (!data) return res.status(404).json({ error: 'Site not found in organization' });
        siteCustomerId = data.customer_id;
      }
      if (siteCustomerId && customerId && siteCustomerId !== customerId) return res.status(409).json({ error: 'Site belongs to a different customer', code: 'ASSET_SITE_CUSTOMER_MISMATCH' });
      const { data, error } = await db.from('assets').update(patch).eq('id',assetId).eq('organization_id',t.organizationId)
        .select('id,organization_id,site_id,customer_id,asset_type,manufacturer,model,serial_number,status,installed_at,metadata,created_at,updated_at').maybeSingle();
      if (error) {
        if (error.code === '23505') return res.status(409).json({ error: 'An equipment record already uses this serial number', code: 'ASSET_SERIAL_CONFLICT' });
        throw error;
      }
      if (!data) return res.status(404).json({ error: 'Equipment not found' });
      await recordAudit(db, { organizationId:t.organizationId,actorId:t.actorId,action:'ASSET_UPDATED',resourceType:'ASSET',resourceId:assetId,outcome:'SUCCESS',correlationId:t.correlationId,requestId:t.requestId,source:t.source,sourceIp:t.sourceIp,userAgent:t.userAgent,metadata:{changedFields:Object.keys(patch),resultingStatus:data.status} });
      return res.json({ success:true,asset:data,organizationId:t.organizationId });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: 'Failed to update equipment', code: 'ASSET_UPDATE_FAILED' });
    }
  });

  // One unit of equipment through installation, commissioning, monitoring, maintenance, warranty,
  // service and replacement, with the next step. Each part is shown only to people who may read it.
  router.get('/assets/:assetId/lifecycle', async (req, res) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('asset.read')) return res.status(403).json({ error: 'Forbidden', permission: 'asset.read' });
      const assetId = req.params.assetId;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(assetId)) return res.status(404).json({ error: 'Equipment not found', code: 'EQUIPMENT_NOT_FOUND' });
      const lifecycle = await loadEquipmentLifecycle(db, t, assetId);
      if (!lifecycle) return res.status(404).json({ error: 'Equipment not found', code: 'EQUIPMENT_NOT_FOUND' });
      return res.json({ ...lifecycle, organizationId: t.organizationId });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: 'Could not load this equipment', code: 'EQUIPMENT_LIFECYCLE_FAILED' });
    }
  });

  router.get('/operations-history', async (req, res) => {
    try {
      const t = await tenant(req);
      const siteId = typeof req.query.siteId === 'string' ? req.query.siteId : '';
      const assetId = typeof req.query.assetId === 'string' ? req.query.assetId : '';
      if (Boolean(siteId) === Boolean(assetId)) return res.status(400).json({ error: 'Choose one site or one equipment record', code: 'OPERATION_HISTORY_TARGET_REQUIRED' });
      const id = siteId || assetId;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return res.status(400).json({ error: 'Invalid record ID', code: 'OPERATION_HISTORY_TARGET_INVALID' });
      const asset = Boolean(assetId);
      const permission = asset ? 'asset.read' : 'site.read';
      if (!t.permissions.includes(permission)) return res.status(403).json({ error: 'Forbidden', permission });
      const table = asset ? 'assets' : 'sites';
      const { data: target, error: targetError } = await db.from(table).select('id').eq('id',id).eq('organization_id',t.organizationId).maybeSingle();
      if (targetError) throw targetError;
      if (!target) return res.status(404).json({ error: asset ? 'Equipment not found' : 'Site not found' });
      const sources = OPERATION_HISTORY_SOURCES.filter(source => (asset ? source.assetField : source.field) && t.permissions.includes(source.permission) && t.operatingContext.capabilities.includes(source.key));
      const requests: Array<Promise<{ source:string; data:any[] }>> = sources.map(async source => {
        const field = asset ? source.assetField : source.field;
        if (!field) return { source:source.key, data:[] };
        const columns = source.eventField ? 'id,title,status,created_at,due_at,observed_at' : 'id,title,status,created_at,due_at';
        let query: any = db.from(source.table).select(columns).eq('organization_id',t.organizationId).eq(field,id);
        const visitScope = source.key === 'FIELD_SERVICE' ? fieldVisitAssigneeScope(t) : null;
        if (visitScope) query = query.eq('assigned_to', visitScope);
        const { data, error } = await query.order('created_at',{ascending:false}).limit(100);
        if (error) throw error;
        return { source:source.key, data:data??[] };
      });
      if (asset && t.permissions.includes('site.read') && t.operatingContext.capabilities.includes('COMMISSIONING')) requests.push((async()=>{
        const {data,error}=await db.from('asset_commissioning_records')
          .select('commissioning_run_id,recorded_at,commissioning_runs!inner(title,status,due_at),corrections:asset_commissioning_corrections(action,recorded_at,revision)')
          .eq('organization_id',t.organizationId).eq('asset_id',id).order('recorded_at',{ascending:false}).limit(100)
          .order('revision',{referencedTable:'corrections',ascending:false}).limit(1,{referencedTable:'corrections'});
        if(error)throw error;
        return {source:'COMMISSIONING',data:(data??[]).map((row:any)=>({id:row.commissioning_run_id,
          title:row.commissioning_runs.title,status:row.corrections?.[0]?.action==='WITHDRAW'?'LINK_WITHDRAWN':row.commissioning_runs.status,created_at:row.corrections?.[0]?.recorded_at??row.recorded_at,due_at:row.commissioning_runs.due_at}))};
      })());
      if (t.permissions.includes('work.read')) requests.push((async()=>{
        const workField = asset ? 'asset_id' : 'site_id';
        const { data, error } = await db.from('work_items').select('id,title,status,created_at,due_at,work_type')
          .eq('organization_id',t.organizationId).eq(workField,id).order('created_at',{ascending:false}).limit(100);
        if (error) throw error;
        return { source:'WORK',data:data??[] };
      })());
      const result = (await Promise.all(requests)).flatMap(group=>group.data.map(row=>({
        id:row.id,source:group.source,title:row.title,status:row.status,
        occurredAt:row.observed_at||row.created_at,dueAt:row.due_at??null,
      }))).sort((a,b)=>Date.parse(b.occurredAt)-Date.parse(a.occurredAt)).slice(0,250);
      return res.json({ history:result, organizationId:t.organizationId, targetId:id });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: 'Could not load operation history', code: 'OPERATION_HISTORY_FAILED' });
    }
  });

  return router;
}

export default createResourcesRouter;

/** Calls and meetings the team wrote down about this customer, so what was said is on the customer's own page. */
export async function customerNotes(db: SupabaseClient, t: { organizationId: string; permissions: readonly string[] }, partyId: string | null | undefined) {
  if (!partyId || !t.permissions.includes('relationship.read')) return [];
  const { data, error } = await db.from('party_engagements').select('id,subject,started_at,metadata')
    .eq('organization_id', t.organizationId).eq('primary_party_id', partyId).order('started_at', { ascending: false }).limit(50);
  if (error) throw error;
  return (data ?? []).map((row: any) => ({ id: row.id, at: row.started_at, text: row.subject,
    kind: row.metadata?.messageType === 'MEETING_NOTE' ? 'Meeting note' : row.metadata?.messageType === 'CALL_NOTE' ? 'Call note' : 'Note' }));
}

type CustomerAreaTenant = { organizationId: string; permissions: readonly string[]; operatingContext: { capabilities: readonly string[] } };

/**
 * Per-work-area summaries for one customer. A section is only read when the business has that
 * work area switched on and the person may read it, so a pay-as-you-go company sees accounts and
 * tokens, a shop sees quotes and invoices, and neither sees the other's.
 */
export async function customerAreaSummaries(db: SupabaseClient, t: CustomerAreaTenant, customerId: string) {
  const on = (key: string, permission: string) => t.operatingContext.capabilities.includes(key) && t.permissions.includes(permission);
  const org = t.organizationId;
  const areas: {
    received?: Array<{ id: string; at: string; currency: string; amount: number; for: string; source: 'COLLECTIONS' | 'PAYGO'; recordId: string }>;
    payments?: { open: Array<{ id: string; description: string; currency: string; left: number; dueAt: string | null; status: string }> };
    paygo?: { accounts: Array<{ id: string; accountNumber: string; status: string; paidUntil: string | null; lastPaymentAt: string | null; currency: string; amountPaid: number; fullPrice: number | null; lastToken: { at: string; deliveryStatus: string } | null }> };
    sales?: { quotes: Array<{ id: string; number: string; status: string; total: number; currency: string }>; invoices: Array<{ id: string; number: string; status: string; total: number; currency: string; dueDate: string | null }> };
  } = {};
  const received: NonNullable<typeof areas.received> = [];
  const jobs: Promise<void>[] = [];
  if (on('COLLECTIONS', 'payments.manage')) jobs.push((async () => {
    const { data, error } = await db.from('collection_obligations').select('id,description,currency,amount_due,amount_allocated,due_at,status')
      .eq('organization_id', org).eq('customer_id', customerId).in('status', ['OPEN', 'PARTIALLY_PAID', 'DISPUTED'])
      .order('due_at', { ascending: true, nullsFirst: false }).limit(20);
    if (error) throw error;
    areas.payments = { open: (data ?? []).map(row => ({ id: row.id, description: row.description, currency: row.currency,
      left: Math.max(0, Number(row.amount_due) - Number(row.amount_allocated)), dueAt: row.due_at ?? null, status: row.status })) };
  })());
  // Money that came in, whether the balance is now settled or not, so the customer's history is complete.
  if (on('COLLECTIONS', 'payments.manage')) jobs.push((async () => {
    const { data, error } = await db.from('collection_allocations')
      .select('id,amount,currency,confirmed_at,obligation_id,collection_obligations!inner(description,customer_id)')
      .eq('organization_id', org).eq('collection_obligations.customer_id', customerId).is('reversed_at', null)
      .order('confirmed_at', { ascending: false }).limit(20);
    if (error) throw error;
    received.push(...(data ?? []).map((row: any) => ({ id: row.id, at: row.confirmed_at, currency: row.currency, amount: Number(row.amount),
      for: row.collection_obligations.description, source: 'COLLECTIONS' as const, recordId: row.obligation_id })));
  })());
  if (on('PAYGO', 'paygo.read')) jobs.push((async () => {
    const { data, error } = await db.from('paygo_accounts').select('id,account_number,status,paid_until,last_payment_at,currency,amount_paid,full_price')
      .eq('organization_id', org).eq('customer_id', customerId).order('created_at', { ascending: false }).limit(10);
    if (error) throw error;
    const accounts = data ?? [];
    const ids = accounts.map(row => row.id);
    const tokens = ids.length ? await db.from('paygo_tokens').select('account_id,created_at,delivery_status')
      .eq('organization_id', org).in('account_id', ids).order('created_at', { ascending: false }).limit(50) : { data: [], error: null };
    if (tokens.error) throw tokens.error;
    if (ids.length) {
      const paid = await db.from('paygo_payments').select('id,account_id,amount,currency,received_at')
        .eq('organization_id', org).in('account_id', ids).order('received_at', { ascending: false }).limit(20);
      if (paid.error) throw paid.error;
      received.push(...(paid.data ?? []).map(row => ({ id: row.id, at: row.received_at, currency: row.currency, amount: Number(row.amount),
        for: 'Account ' + (accounts.find(account => account.id === row.account_id)?.account_number ?? ''), source: 'PAYGO' as const, recordId: row.account_id })));
    }
    areas.paygo = { accounts: accounts.map(row => {
      const last = (tokens.data ?? []).find(token => token.account_id === row.id);
      return { id: row.id, accountNumber: row.account_number, status: row.status, paidUntil: row.paid_until ?? null, lastPaymentAt: row.last_payment_at ?? null,
        currency: row.currency, amountPaid: Number(row.amount_paid ?? 0), fullPrice: row.full_price == null ? null : Number(row.full_price),
        lastToken: last ? { at: last.created_at, deliveryStatus: last.delivery_status } : null };
    }) };
  })());
  if (on('SALES', 'sales.read')) jobs.push((async () => {
    const [quotes, invoices] = await Promise.all([
      db.from('quotes').select('id,quote_number,status,total,currency').eq('organization_id', org).eq('customer_id', customerId)
        .in('status', ['DRAFT', 'SENT']).order('created_at', { ascending: false }).limit(10),
      db.from('invoices').select('id,invoice_number,status,total,currency,due_date').eq('organization_id', org).eq('customer_id', customerId)
        .eq('status', 'ISSUED').order('created_at', { ascending: false }).limit(10),
    ]);
    if (quotes.error) throw quotes.error;
    if (invoices.error) throw invoices.error;
    areas.sales = {
      quotes: (quotes.data ?? []).map(row => ({ id: row.id, number: row.quote_number, status: row.status, total: Number(row.total ?? 0), currency: row.currency })),
      invoices: (invoices.data ?? []).map(row => ({ id: row.id, number: row.invoice_number, status: row.status, total: Number(row.total ?? 0), currency: row.currency, dueDate: row.due_date ?? null })),
    };
  })());
  await Promise.all(jobs);
  if (received.length) areas.received = received;
  return areas;
}
