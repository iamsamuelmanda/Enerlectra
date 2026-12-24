import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';

function bearer(req: Request): string {
  const value = req.headers.authorization;
  return typeof value === 'string' && value.startsWith('Bearer ') ? value.slice(7).trim() : '';
}

export function createOrganizationAuditRouter(db: SupabaseClient): Router {
  const router = Router();
  const resolver = createTenantContextResolver(db);

  router.get('/', async (req: Request, res: Response) => {
    try {
      const tenant = await resolver.resolve({
        accessToken: bearer(req),
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.header('x-request-id') || crypto.randomUUID(),
        source: 'api',
      });
      if (!tenant.permissions.includes('audit.read')) {
        return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION', permission: 'audit.read' });
      }
      const requestedLimit = Number(req.query.limit);
      const limit = Number.isFinite(requestedLimit) ? Math.min(100, Math.max(1, Math.floor(requestedLimit))) : 50;
      const { data, error } = await db.from('audit_records')
        .select('id,actor_id,action,resource_type,resource_id,outcome,reason,correlation_id,occurred_at')
        .eq('organization_id', tenant.organizationId)
        .order('occurred_at', { ascending: false })
        .limit(limit);
      if (error) return res.status(500).json({ error: 'Could not load organisation audit history', code: 'ORGANIZATION_AUDIT_READ_FAILED' });
      // Name who made each change. Only people who belong to this business are named.
      const actorIds = [...new Set((data ?? []).map(record => record.actor_id).filter((id): id is string => typeof id === 'string'))];
      const names = new Map<string, string>();
      if (actorIds.length) {
        const { data: members } = await db.from('memberships').select('actor_id,actors!inner(display_name,email)')
          .eq('organization_id', tenant.organizationId).in('actor_id', actorIds);
        for (const member of (members ?? []) as any[]) {
          const name = (typeof member.actors?.display_name === 'string' && member.actors.display_name.trim()) || member.actors?.email;
          if (typeof name === 'string' && name) names.set(member.actor_id, name);
        }
      }
      const records = (data ?? []).map(record => ({ ...record, actor_name: record.actor_id ? names.get(record.actor_id) ?? null : null }));
      return res.json({ organizationId: tenant.organizationId, records, limit });
    } catch (error) {
      if (error instanceof TenantContextError) {
        return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      }
      return res.status(500).json({ error: 'Could not load organisation audit history', code: 'ORGANIZATION_AUDIT_READ_FAILED' });
    }
  });
  return router;
}
