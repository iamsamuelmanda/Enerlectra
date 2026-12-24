import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { searchWorkspaceRecords } from '../services/workspaceRecordSearch.js';

export function createWorkspaceRecordSearchRouter(db: SupabaseClient) {
  const router = Router();
  const resolver = createTenantContextResolver(db);
  router.get('/', async (req,res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const token = req.header('authorization');
      const t = await resolver.resolve({
        accessToken: token?.startsWith('Bearer ') ? token.slice(7).trim() : '',
        organizationId: req.header('x-organization-id') || undefined,
        source: 'api',
        correlationId: req.header('x-correlation-id') || randomUUID(),
        requestId: req.header('x-request-id') || randomUUID(),
      });
      const q = req.query.q ?? '';
      if (typeof q !== 'string' || q.length > 120) return res.status(400).json({error:'Enter a search of at most 120 characters.'});
      return res.json(await searchWorkspaceRecords(db, t, {query:q}));
    } catch (e) {
      if (e instanceof TenantContextError) return res.status(e.code === 'UNAUTHENTICATED' ? 401 : 403).json({error:e.message,code:e.code});
      return res.status(500).json({error:'Could not search this workspace.'});
    }
  });
  return router;
}
