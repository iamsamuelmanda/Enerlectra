import { countActiveWork } from '../platform/intelligence/work-attention.js';
import crypto from 'node:crypto';
import { Router } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { isOrganizationWorkTypeAllowed } from '../services/organizationWorkTypes.js';
import {canSeeFieldVisit} from '../services/fieldVisitAccess.js';

function bearer(req: any): string {
  const value = req.headers.authorization;
  return typeof value === 'string' && value.startsWith('Bearer ') ? value.slice(7).trim() : '';
}

export function createOperationsRouter(db: SupabaseClient): Router {
  const router = Router();
  const resolver = createTenantContextResolver(db);

  router.get('/work', async (req: any, res) => {
    try {
      const tenant = await resolver.resolve({
        accessToken: bearer(req),
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.id || crypto.randomUUID(),
        source: 'api',
      });
      if (!tenant.permissions.includes('work.read')) return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION', permission: 'work.read' });
      const recordId=req.query.recordId;
      if(recordId!==undefined&&(typeof recordId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(recordId)))return res.status(400).json({error:'Choose a valid work item.',code:'INVALID_WORK_ID'});
      let workQuery=db.from('work_items')
        .select('id,situation_id,work_type,status,priority,title,description,customer_id,site_id,asset_id,assigned_actor_id,due_at,completed_at,created_at,updated_at', { count: 'exact' })
        .eq('organization_id', tenant.organizationId)
        .order('updated_at', { ascending: false }).limit(200);
      if(recordId)workQuery=workQuery.eq('id',recordId);
      const {data:work,error,count}=await workQuery;
      if (error) throw error;
      const summary = await countActiveWork(db, tenant.organizationId, 'all');
      const situationIds = [...new Set((work ?? []).map((item: any) => item.situation_id).filter(Boolean))];
      const customerIds = [...new Set((work ?? []).map((item: any) => item.customer_id).filter(Boolean))];
      const siteIds=[...new Set((work??[]).map((item:any)=>item.site_id).filter(Boolean))];
      const assetIds=[...new Set((work??[]).map((item:any)=>item.asset_id).filter(Boolean))];
      const [situationResult, customerResult, evidenceResult, historyResult,siteResult,assetResult] = await Promise.all([
        situationIds.length && tenant.permissions.includes('situation.read')
          ? db.from('situations').select('id,title,status').eq('organization_id', tenant.organizationId).in('id', situationIds)
          : Promise.resolve({ data: [], error: null }),
        customerIds.length && tenant.permissions.includes('customer.read')
          ? db.from('customers').select('id,name').eq('organization_id', tenant.organizationId).in('id', customerIds)
          : Promise.resolve({ data: [], error: null }),
        (work ?? []).length ? db.from('work_item_evidence').select('id,work_item_id,evidence_type,statement,source,recorded_by_actor_id,recorded_at')
          .eq('organization_id',tenant.organizationId).in('work_item_id',(work ?? []).map((item:any)=>item.id)).order('recorded_at',{ascending:false})
          : Promise.resolve({ data: [], error: null }),
        (work ?? []).length ? db.from('work_item_history').select('id,work_item_id,event_type,previous_status,new_status,reason,actor_id,occurred_at,metadata')
          .eq('organization_id',tenant.organizationId).in('work_item_id',(work ?? []).map((item:any)=>item.id)).order('occurred_at',{ascending:false})
          : Promise.resolve({ data: [], error: null }),
        siteIds.length&&tenant.permissions.includes('site.read')
          ?db.from('sites').select('id,name,address,status').eq('organization_id',tenant.organizationId).in('id',siteIds)
          :Promise.resolve({data:[],error:null}),
        assetIds.length&&tenant.permissions.includes('asset.read')
          ?db.from('assets').select('id,asset_type,manufacturer,model,serial_number,status').eq('organization_id',tenant.organizationId).in('id',assetIds)
          :Promise.resolve({data:[],error:null}),
      ]);
      if(siteResult.error)throw siteResult.error;
      if(assetResult.error)throw assetResult.error;
      if (situationResult.error) throw situationResult.error;
      if (customerResult.error) throw customerResult.error;
      if (evidenceResult.error) throw evidenceResult.error;
      if (historyResult.error) throw historyResult.error;
      const contractLinks=work?.length&&tenant.permissions.includes('customer.read')&&tenant.operatingContext.capabilities.includes('CONTRACT_MANAGEMENT')
        ? await db.from('contract_action_work_links').select('contract_id,action_id,work_item_id').eq('organization_id',tenant.organizationId).in('work_item_id',work.map((item:any)=>item.id))
        : {data:[],error:null};
      if(contractLinks.error)throw contractLinks.error;
      const sources=new Map((contractLinks.data??[]).map((link:any)=>[link.work_item_id,{contractId:link.contract_id,actionId:link.action_id}]));
      const maintenanceLinks=work?.length&&tenant.permissions.includes('site.read')&&tenant.operatingContext.capabilities.includes('MAINTENANCE')
        ?await db.from('maintenance_work_occurrences').select('maintenance_plan_id,scheduled_for,work_item_id').eq('organization_id',tenant.organizationId).in('work_item_id',work.map((item:any)=>item.id)):{data:[],error:null};
      if(maintenanceLinks.error)throw maintenanceLinks.error;
      const maintenanceSources=new Map((maintenanceLinks.data??[]).map((link:any)=>[link.work_item_id,{planId:link.maintenance_plan_id,scheduledFor:link.scheduled_for}]));
      // Site jobs sent to a technician show the latest linked visit.
      const visitLinks=work?.length&&tenant.permissions.includes('site.read')&&tenant.operatingContext.capabilities.includes('FIELD_SERVICE')
        ?await db.from('work_item_field_visits').select('work_item_id,field_service_order_id,created_at').eq('organization_id',tenant.organizationId).in('work_item_id',work.map((item:any)=>item.id)).order('created_at',{ascending:false}):{data:[],error:null};
      if(visitLinks.error)throw visitLinks.error;
      const latestVisitIds=new Map<string,string>();for(const link of (visitLinks.data??[]) as any[])if(!latestVisitIds.has(link.work_item_id))latestVisitIds.set(link.work_item_id,link.field_service_order_id);
      const visitRows=latestVisitIds.size?await db.from('field_service_orders').select('id,status,assigned_to,scheduled_start,scheduled_end').eq('organization_id',tenant.organizationId).in('id',[...latestVisitIds.values()]):{data:[],error:null};
      if(visitRows.error)throw visitRows.error;
      const visitsById=new Map((visitRows.data??[]).filter((visit:any)=>canSeeFieldVisit(tenant,visit)).map((visit:any)=>[visit.id,visit]));
      const situations = new Map((situationResult.data ?? []).map((item: any) => [item.id, item]));
      const customers = new Map((customerResult.data ?? []).map((item: any) => [item.id, item]));
      const sites=new Map((siteResult.data??[]).map((item:any)=>[item.id,item]));
      const assets=new Map((assetResult.data??[]).map((item:any)=>[item.id,item]));
      return res.json({
        work: (work ?? []).map((item: any) => ({
          ...item,
          situation: situations.get(item.situation_id) ?? null,
          customer: item.customer_id ? customers.get(item.customer_id) ?? null : null,
          contractSource:sources.get(item.id)??null,
          maintenanceSource:maintenanceSources.get(item.id)??null,
          fieldVisit:latestVisitIds.has(item.id)?visitsById.get(latestVisitIds.get(item.id))??null:null,
          site:sites.get(item.site_id)??null,
          asset:assets.get(item.asset_id)??null,
          evidence: (evidenceResult.data ?? []).filter((entry: any) => entry.work_item_id === item.id),
          history: (historyResult.data ?? []).filter((entry: any) => entry.work_item_id === item.id),
        })),
        organizationId: tenant.organizationId,
        permissions: tenant.permissions,
        total: count ?? 0,
        summary,
      });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: 'Failed to load work' });
    }
  });

  router.post('/work', async (req: any, res) => {
    try {
      const tenant = await resolver.resolve({
        accessToken: bearer(req),
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.id || crypto.randomUUID(),
        source: 'api',
      });
      if (!tenant.permissions.includes('work.execute')) {
        return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION', permission: 'work.execute' });
      }
      const body = req.body ?? {};
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const workType = typeof body.workType === 'string' ? body.workType : '';
      const priority = typeof body.priority === 'string' ? body.priority : 'NORMAL';
      if (!title || title.length > 250) return res.status(400).json({ error: 'Title must contain 1–250 characters', code: 'INVALID_WORK_TITLE' });
      if (!/^[A-Z][A-Z0-9_]{1,79}$/.test(workType)) return res.status(400).json({ error: 'Invalid work type key', code: 'INVALID_WORK_TYPE' });
      if (!isOrganizationWorkTypeAllowed(workType, tenant.operatingContext.profileConfiguration)) return res.status(400).json({ error: 'This work type is not enabled in the organisation operating profile', code: 'WORK_TYPE_NOT_CONFIGURED' });
      if (!['LOW','NORMAL','HIGH','URGENT'].includes(priority)) return res.status(400).json({ error: 'Unsupported priority', code: 'INVALID_WORK_PRIORITY' });
      const uuid = (value: unknown) => value === undefined || value === null || value === '' ? null : typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value) ? value : undefined;
      const customerId = uuid(body.customerId), siteId = uuid(body.siteId), assetId = uuid(body.assetId), assignedActorId = uuid(body.assignedActorId);
      if ([customerId,siteId,assetId,assignedActorId].includes(undefined)) return res.status(400).json({ error: 'Linked record identifiers must be valid UUIDs', code: 'INVALID_WORK_LINK' });
      if (assignedActorId && !tenant.permissions.includes('work.assign')) return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION', permission: 'work.assign' });
      const dueAt = body.dueAt === undefined || body.dueAt === null || body.dueAt === '' ? null : typeof body.dueAt === 'string' && Number.isFinite(Date.parse(body.dueAt)) ? new Date(body.dueAt).toISOString() : undefined;
      if (dueAt === undefined) return res.status(400).json({ error: 'Due date must be a valid date', code: 'INVALID_DUE_DATE' });
      const description = body.description === undefined || body.description === null ? null : typeof body.description === 'string' ? body.description.trim().slice(0,10000) : undefined;
      if (description === undefined) return res.status(400).json({ error: 'Description must be text', code: 'INVALID_WORK_DESCRIPTION' });
      const idempotencyKey = body.idempotencyKey === undefined ? null : typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim().length <= 200 ? body.idempotencyKey.trim() : undefined;
      if (idempotencyKey === undefined) return res.status(400).json({ error: 'Invalid idempotency key', code: 'INVALID_IDEMPOTENCY_KEY' });
      const { data, error } = await db.rpc('create_independent_work_item', {
        p_organization_id: tenant.organizationId, p_actor_id: tenant.actorId, p_title: title,
        p_work_type: workType, p_priority: priority, p_description: description,
        p_customer_id: customerId, p_site_id: siteId, p_asset_id: assetId,
        p_assigned_actor_id: assignedActorId, p_due_at: dueAt,
        p_idempotency_key: idempotencyKey, p_correlation_id: tenant.correlationId,
      });
      if (error) {
        if (error.message?.includes('IDEMPOTENCY_KEY_ALREADY_USED')) return res.status(409).json({ error: 'Idempotency key already belongs to another work item', code: 'IDEMPOTENCY_KEY_ALREADY_USED' });
        if (error.message?.includes('WORK_TYPE_NOT_CONFIGURED')) return res.status(400).json({ error: 'Work type is not enabled in the organisation operating profile', code: 'WORK_TYPE_NOT_CONFIGURED' });
        if (error.message?.includes('ASSIGNED_ACTOR_NOT_ACTIVE_MEMBER')) return res.status(400).json({ error: 'Assignee must be an active member of this organisation', code: 'INVALID_ASSIGNEE' });
        if (error.message?.includes('foreign key')) return res.status(400).json({ error: 'A linked record does not belong to this organisation', code: 'INVALID_WORK_LINK' });
        throw error;
      }
      const work = Array.isArray(data) ? data[0] : data;
      if (!work) throw new Error('WORK_ITEM_CREATE_RETURNED_EMPTY');
      return res.status(201).json({ success: true, work, organizationId: tenant.organizationId });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: 'Failed to create work item', code: 'WORK_ITEM_CREATE_FAILED' });
    }
  });

  // Send a site job to a technician as a Field Service visit (see migration 236).
  router.post('/work/:workItemId/field-visit', async (req: any, res) => {
    try {
      const tenant = await resolver.resolve({
        accessToken: bearer(req),
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.id || crypto.randomUUID(),
        source: 'api',
      });
      for (const permission of ['work.assign','work.execute','site.read']) if (!tenant.permissions.includes(permission)) return res.status(403).json({ error: 'Sending a technician needs assignment access', code: 'MISSING_PERMISSION', permission });
      if (!tenant.operatingContext.capabilities.includes('FIELD_SERVICE')) return res.status(409).json({ error: 'Turn on Field service to send technicians', code: 'CAPABILITY_NOT_ENABLED' });
      const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      const b=req.body;
      if (!uuid.test(req.params.workItemId) || !b || typeof b!=='object' || Array.isArray(b) || Object.keys(b).some(key=>!['id','purpose','assignedTo','scheduledStart','scheduledEnd'].includes(key)) || typeof b.id!=='string' || !uuid.test(b.id))
        return res.status(422).json({ error: 'Choose a job and visit details', code: 'WORK_VISIT_INVALID' });
      if (typeof b.purpose!=='string' || !b.purpose.trim() || b.purpose.trim().length>2000) return res.status(422).json({ error: 'Say what the technician needs to do', code: 'WORK_VISIT_PURPOSE_REQUIRED' });
      if (typeof b.assignedTo!=='string' || !uuid.test(b.assignedTo)) return res.status(422).json({ error: 'Choose a technician', code: 'WORK_VISIT_TECHNICIAN_REQUIRED' });
      const start=typeof b.scheduledStart==='string'?Date.parse(b.scheduledStart):NaN, end=typeof b.scheduledEnd==='string'?Date.parse(b.scheduledEnd):NaN;
      if (!Number.isFinite(start)||!Number.isFinite(end)||end<=start) return res.status(422).json({ error: 'Set a visit window that ends after it starts', code: 'WORK_VISIT_SCHEDULE_INVALID' });
      const { data, error } = await db.rpc('arrange_work_field_visit', { p_organization_id: tenant.organizationId, p_actor_id: tenant.actorId, p_work_item_id: req.params.workItemId, p_visit_id: b.id,
        p_payload: { purpose: b.purpose.trim(), assignedTo: b.assignedTo, scheduledStart: new Date(start).toISOString(), scheduledEnd: new Date(end).toISOString() } });
      if (error) {
        const m=String(error.message??'');
        const known:[string,number,string][]=[['WORK_NOT_FOUND',404,'Job not found in this organisation'],['WORK_CLOSED',409,'This job is already completed or cancelled'],['ALREADY_OPEN',409,'This job already has an open visit'],
          ['LOCATION_REQUIRED',409,'Add a site to this job before sending a technician'],['LOCATION_INVALID',409,'The job\'s site is not active'],['EQUIPMENT_INVALID',409,'The job\'s equipment is not at its site'],
          ['TECHNICIAN_INVALID',422,'Choose an active team member who can do field work'],['REQUEST_CONFLICT',409,'This visit was already arranged with different details'],['AUTHORITY_REQUIRED',403,'Sending a technician needs assignment access'],
          ['CAPABILITY_REQUIRED',409,'Turn on Field service to send technicians'],['SCHEDULE_INVALID',422,'Set a visit window that ends after it starts']];
        const hit=known.find(([code])=>m.includes('WORK_VISIT_'+code));
        if (hit) return res.status(hit[1]).json({ error: hit[2], code: 'WORK_VISIT_'+hit[0] });
        throw error;
      }
      return res.status(201).json({ visit: data, organizationId: tenant.organizationId });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: 'Could not send a technician', code: 'WORK_VISIT_FAILED' });
    }
  });

  router.post('/work/:workItemId/transition', async (req: any, res) => {
    try {
      const tenant = await resolver.resolve({
        accessToken: bearer(req),
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.id || crypto.randomUUID(),
        source: 'api',
      });
      if (!tenant.permissions.includes('work.execute')) return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION', permission: 'work.execute' });
      const workItemId = req.params.workItemId;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(workItemId)) return res.status(400).json({ error: 'Invalid work item ID', code: 'INVALID_WORK_ID' });
      const status = req.body?.status;
      if (!['IN_PROGRESS','COMPLETED','CANCELLED'].includes(status)) return res.status(400).json({ error: 'Unsupported work status transition', code: 'INVALID_WORK_TRANSITION' });
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
      if (['COMPLETED','CANCELLED'].includes(status) && (reason.length < 10 || reason.length > 4000)) return res.status(400).json({ error: 'A reason of 10–4000 characters is required', code: 'WORK_OUTCOME_REQUIRED' });
      const { data, error } = await db.rpc('transition_independent_work_item', {
        p_organization_id: tenant.organizationId,
        p_actor_id: tenant.actorId,
        p_work_item_id: workItemId,
        p_new_status: status,
        p_reason: reason || null,
        p_correlation_id: tenant.correlationId,
      });
      if (error) {
        if (error.message?.includes('WORK_ITEM_NOT_FOUND')) return res.status(404).json({ error: 'Work item not found in this organization', code: 'WORK_ITEM_NOT_FOUND' });
        if (error.message?.includes('WORK_ITEM_INVALID_STATUS_TRANSITION')) return res.status(409).json({ error: 'This work item cannot move to that status', code: 'INVALID_WORK_TRANSITION' });
        if (error.message?.includes('WORK_ITEM_ASSIGNEE_REQUIRED')) return res.status(409).json({ error: 'Assign this work item before starting it', code: 'WORK_ITEM_ASSIGNEE_REQUIRED' });
        if (error.message?.includes('WORK_ITEM_ASSIGN_PERMISSION_REQUIRED')) return res.status(403).json({ error: 'You need work.assign permission to assign this item to yourself', code: 'MISSING_PERMISSION', permission: 'work.assign' });
        throw error;
      }
      const work = Array.isArray(data) ? data[0] : data;
      if (!work) return res.status(404).json({ error: 'Work item not found', code: 'WORK_ITEM_NOT_FOUND' });
      return res.json({ success: true, work, organizationId: tenant.organizationId });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: 'Failed to transition work item', code: 'WORK_ITEM_TRANSITION_FAILED' });
    }
  });

  router.get('/queue', async (req: any, res) => {
    try {
      const tenant = await resolver.resolve({
        accessToken: bearer(req),
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.id || crypto.randomUUID(),
        source: 'api',
      });
      if (!tenant.permissions.includes('situation.read') || !tenant.permissions.includes('work.read')) {
        return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION' });
      }

      const recordId = req.query.recordId;
      if (recordId !== undefined && (typeof recordId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(recordId))) {
        return res.status(400).json({ error: 'Choose a valid situation.', code: 'INVALID_SITUATION_ID' });
      }
      let situationQuery = db.from('situations')
        .select('id,organization_id,situation_type,status,severity,title,summary,customer_id,site_id,asset_id,opened_at,resolved_at,updated_at', { count: 'exact' })
        .eq('organization_id', tenant.organizationId)
        .in('status', ['OPEN', 'INVESTIGATING'])
        .order('opened_at', { ascending: false })
        .limit(50);
      if (recordId) situationQuery = situationQuery.eq('id', recordId);
      const { data: situations, error, count: situationCount } = await situationQuery;
      if (error) throw error;
      const activeWorkStatuses = ['OPEN','ASSIGNED','IN_PROGRESS'];
      const [criticalCountResult,highPriorityResult,unassignedResult,overdueResult,oldestResult] = await Promise.all([
        db.from('situations').select('id',{count:'exact',head:true}).eq('organization_id',tenant.organizationId).in('status',['OPEN','INVESTIGATING']).eq('severity','CRITICAL'),
        db.from('work_items').select('id',{count:'exact',head:true}).eq('organization_id',tenant.organizationId).in('status',activeWorkStatuses).in('priority',['HIGH','URGENT']),
        db.from('work_items').select('id',{count:'exact',head:true}).eq('organization_id',tenant.organizationId).in('status',activeWorkStatuses).is('assigned_actor_id',null),
        db.from('work_items').select('id',{count:'exact',head:true}).eq('organization_id',tenant.organizationId).in('status',activeWorkStatuses).lt('due_at',new Date().toISOString()),
        db.from('situations').select('opened_at').eq('organization_id',tenant.organizationId).in('status',['OPEN','INVESTIGATING']).order('opened_at',{ascending:true}).limit(1).maybeSingle(),
      ]);
      for (const result of [criticalCountResult,highPriorityResult,unassignedResult,overdueResult,oldestResult]) if (result.error) throw result.error;

      const ids = (situations ?? []).map((s: any) => s.id);
      // Work is an organisation-wide coordination primitive. Situations are
      // optional context, not the parent collection for all operational work.
      const [{ data: work, error: workError }, { data: recommendations, error: recError }] = await Promise.all([
        (() => {
          const query = db.from('work_items').select('id,situation_id,work_type,status,priority,title,assigned_actor_id,due_at,created_at,updated_at')
            .eq('organization_id', tenant.organizationId).order('created_at', { ascending: false }).limit(200);
          return recordId ? query.eq('situation_id', recordId) : query;
        })(),
        ids.length && tenant.permissions.includes('recommendation.read')
          ? db.from('recommendations').select('id,situation_id,status,recommendation_type,summary,rationale,confidence,created_at,expires_at')
              .eq('organization_id', tenant.organizationId).in('situation_id', ids).order('created_at', { ascending: false })
          : Promise.resolve({ data: [], error: null }),
      ]);
      if (workError) throw workError;
      if (recError) throw recError;

      const workIds = (work ?? []).map((item: any) => item.id);
      const { data: actions, error: actionsError } = workIds.length
        ? await db.from('actions')
            .select('id,work_item_id,action_type,consequence_class,status,requested_by_actor_id,authorized_by_actor_id,requested_at,authorized_at,started_at,completed_at,created_at,updated_at')
            .eq('organization_id', tenant.organizationId)
            .in('work_item_id', workIds)
            .order('created_at', { ascending: false })
        : { data: [], error: null };
      if (actionsError) throw actionsError;

      const actionIds = (actions ?? []).map((action: any) => action.id);
      const { data: attempts, error: attemptsError } = actionIds.length
        ? await db.from('action_attempts')
            .select('id,action_id,attempt_number,status,executor_type,executor_actor_id,started_at,finished_at,result_code,result_summary,error_code,error_summary,created_at')
            .eq('organization_id', tenant.organizationId)
            .in('action_id', actionIds)
            .order('attempt_number', { ascending: true })
        : { data: [], error: null };
      if (attemptsError) throw attemptsError;

      const openSituations = situations ?? [];
      const workItems = work ?? [];
      const metrics = {
        openSituations: situationCount ?? 0,
        criticalSituations: criticalCountResult.count ?? 0,
        highPriorityWork: highPriorityResult.count ?? 0,
        unassignedWork: unassignedResult.count ?? 0,
        overdueWork: overdueResult.count ?? 0,
        oldestOpenAt: oldestResult.data?.opened_at ?? null,
      };

      const withActions = (item: any) => ({
        ...item,
        actions: (actions ?? []).filter((a: any) => a.work_item_id === item.id).map((a: any) => ({
          ...a,
          attempts: (attempts ?? []).filter((attempt: any) => attempt.action_id === a.id),
        })),
      });
      return res.json({
        situations: openSituations.map((s: any) => ({
          ...s,
          workItems: workItems.filter((w: any) => w.situation_id === s.id).map(withActions),
          recommendations: (recommendations ?? []).filter((r: any) => r.situation_id === s.id),
        })),
        independentWorkItems: workItems.filter((item: any) => item.situation_id === null).map(withActions),
        metrics,
        organizationId: tenant.organizationId,
        permissions: tenant.permissions,
      });
    } catch (error) {
      if (error instanceof TenantContextError) {
        return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      }
      return res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to load operational queue' });
    }
  });

  return router;
}
export default createOperationsRouter;
