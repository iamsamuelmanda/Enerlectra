import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';

function bearer(req: Request): string {
  const value = req.headers.authorization;
  return typeof value === 'string' && value.startsWith('Bearer ') ? value.slice(7).trim() : '';
}

export function createOrganizationSecurityRouter(authDb: SupabaseClient, serviceDb: SupabaseClient): Router {
  const router = Router();
  const resolver = createTenantContextResolver(authDb);
  router.get('/', async (req: Request, res: Response) => {
    try {
      const tenant = await resolver.resolve({
        accessToken: bearer(req),
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.header('x-request-id') || crypto.randomUUID(),
        source: 'api',
      });
      const canManageMembers = tenant.permissions.includes('organization.manage')
        || tenant.permissions.includes('organization.members.manage');
      const canReadAudit = tenant.permissions.includes('audit.read');
      const organizationResult = await serviceDb.from('organizations')
        .select('id,name,status,onboarding_state,created_at')
        .eq('id', tenant.organizationId).maybeSingle();
      if (organizationResult.error || !organizationResult.data) {
        return res.status(500).json({ error: 'Organisation security status could not be loaded', code: 'ORGANIZATION_SECURITY_READ_FAILED' });
      }
      const membershipSummary = canManageMembers ? await Promise.all([
        serviceDb.from('memberships').select('id,actors!inner(id)', { count: 'exact', head: true }).eq('organization_id', tenant.organizationId).eq('actors.status', 'ACTIVE').eq('status', 'ACTIVE'),
        serviceDb.from('memberships').select('id', { count: 'exact', head: true }).eq('organization_id', tenant.organizationId).eq('status', 'SUSPENDED'),
        serviceDb.from('organization_invitations').select('id', { count: 'exact', head: true }).eq('organization_id', tenant.organizationId).eq('purpose', 'MEMBER_INVITE').eq('status', 'PENDING').gt('expires_at', new Date().toISOString()),
      ]) : null;
      if (membershipSummary?.some(result => result.error)) {
        return res.status(500).json({ error: 'Organisation membership controls could not be summarized', code: 'ORGANIZATION_SECURITY_MEMBERSHIP_FAILED' });
      }
      const auditSince = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const auditSummary = canReadAudit ? await serviceDb.from('audit_records').select('id,occurred_at', { count: 'exact' })
        .eq('organization_id', tenant.organizationId).gte('occurred_at', auditSince)
        .order('occurred_at', { ascending: false }).limit(1) : null;
      if (auditSummary?.error) {
        return res.status(500).json({ error: 'Organisation audit coverage could not be summarized', code: 'ORGANIZATION_SECURITY_AUDIT_FAILED' });
      }
      return res.json({
        organization: organizationResult.data,
        membership: canManageMembers ? {
          active: membershipSummary?.[0].count ?? 0,
          suspended: membershipSummary?.[1].count ?? 0,
          pendingInvitations: membershipSummary?.[2].count ?? 0,
          canManage: true,
        } : { canManage: false },
        audit: canReadAudit ? {
          readable: true,
          eventsLast30Days: auditSummary?.count ?? 0,
          latestEventAt: auditSummary?.data?.[0]?.occurred_at ?? null,
        } : { readable: false },
        access: { roles: tenant.roles, permissions: tenant.permissions },
        scope: 'ORGANIZATION_CONFIGURATION_AND_RECORDED_ACTIVITY',
        limitation: 'This overview reports configured access and recorded activity. It is not a penetration test, security certification or a guarantee that every integration and external system is secure.',
      });
    } catch (error) {
      if (error instanceof TenantContextError) {
        return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      }
      return res.status(500).json({ error: 'Organisation security status could not be loaded', code: 'ORGANIZATION_SECURITY_READ_FAILED' });
    }
  });
  return router;
}
