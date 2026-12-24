import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { requestAgentRunCancellation } from '../services/agentRuntimeStore.js';

type RouteRequest = Request & { requestId?: string };

function accessToken(req: Request): string {
  const value = req.headers.authorization;
  return value?.startsWith('Bearer ') ? value.slice(7).trim() : '';
}

export function createAgentRuntimeRouter(authDb: SupabaseClient, serviceDb: SupabaseClient): Router {
  const router = Router();
  const resolver = createTenantContextResolver(authDb);

  router.get('/', async (req: RouteRequest, res: Response) => {
    try {
      const tenant = await resolver.resolve({
        accessToken: accessToken(req),
        organizationId: typeof req.headers['x-organization-id'] === 'string' ? req.headers['x-organization-id'] : undefined,
        correlationId: typeof req.headers['x-correlation-id'] === 'string' ? req.headers['x-correlation-id'] : crypto.randomUUID(),
        requestId: req.requestId ?? crypto.randomUUID(),
        source: 'api',
      });
      if (!tenant.permissions.includes('organization.manage')) {
        return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION', permission: 'organization.manage' });
      }
      const { data, error } = await serviceDb.from('agent_runs')
        .select('id,organization_id,objective,status,input,created_at,started_at,finished_at,error_code,agent_steps(step_key,step_type,status,sequence_number)')
        .eq('organization_id', tenant.organizationId)
        .order('sequence_number', { referencedTable: 'agent_steps', ascending: true })
        .order('created_at', { ascending: false })
        .limit(50);
      if (error) return res.status(500).json({ error: 'Agent run history could not be loaded', code: 'AGENT_RUN_HISTORY_FAILED' });
      return res.json({ runs: data ?? [], organizationId: tenant.organizationId });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: 'Agent run history could not be loaded', code: 'AGENT_RUN_HISTORY_FAILED' });
    }
  });

  router.post('/:runId/cancel', async (req: RouteRequest, res: Response) => {
    try {
      const token = accessToken(req);
      const tenant = await resolver.resolve({
        accessToken: token,
        organizationId: typeof req.headers['x-organization-id'] === 'string'
          ? req.headers['x-organization-id'] : undefined,
        correlationId: crypto.randomUUID(),
        requestId: req.requestId ?? crypto.randomUUID(),
        source: 'api',
      });
      if (!tenant.permissions.includes('work.execute')) {
        return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION', permission: 'work.execute' });
      }
      const reason = req.body?.reason;
      if (typeof reason !== 'string' || reason.trim().length < 1 || reason.length > 1000) {
        return res.status(400).json({ error: 'A cancellation reason of 1–1000 characters is required' });
      }
      const status = await requestAgentRunCancellation(serviceDb, {
        runId: req.params.runId,
        organizationId: tenant.organizationId,
        actorId: tenant.actorId,
        reason,
      });
      if (status === 'NOT_FOUND') return res.status(404).json({ error: 'Agent run not found' });
      return res.json({ success: true, status, organizationId: tenant.organizationId, actorId: tenant.actorId });
    } catch (error) {
      if (error instanceof TenantContextError) {
        return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403)
          .json({ error: error.message, code: error.code });
      }
      return res.status(500).json({ error: 'Agent run cancellation failed', code: 'AGENT_CANCELLATION_FAILED' });
    }
  });
  return router;
}
