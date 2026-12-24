import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { listMessageSupportLinks } from '../services/messageSupportLinks.js';
import { createRequestScopedSupabaseClient } from '../platform/supabase/request-client.js';

export function createMessageSupportLinksRouter(db: SupabaseClient, caller = createRequestScopedSupabaseClient) {
  const resolve = createTenantContextResolver(db);
  const router = Router();
  router.get('/messages/:messageId/support-links', async (req,res) => {
    res.set('Cache-Control','private, no-store');
    try {
      const authorization = req.header('authorization');
      const accessToken = authorization?.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
      const context = await resolve.resolve({
        accessToken, organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || randomUUID(),
        requestId: req.header('x-request-id') || randomUUID(),
        source: 'api',
      });
      const result = await listMessageSupportLinks(caller(accessToken), context, req.params.messageId);
      const canAttach = process.env.PLATFORM_SUPPORT_EVIDENCE_ATTACH_ENABLED === 'true' && context.permissions.includes('customer.write');
      return res.json({...result,canAttach});
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code==='UNAUTHENTICATED'?401:403).json({error:error.message,code:error.code});
      const code = error instanceof Error ? error.message : '';
      if (code === 'MESSAGE_SUPPORT_LINK_INVALID') return res.status(400).json({error:'Choose a saved message.',code});
      if (code === 'MESSAGE_SUPPORT_LINK_FORBIDDEN') return res.status(403).json({error:'Your current access does not include linked Support cases.',code});
      return res.status(503).json({error:'Linked cases could not be checked. Try again in a moment.',code:'MESSAGE_SUPPORT_LINK_UNCONFIRMED'});
    }
  });
  return router;
}
