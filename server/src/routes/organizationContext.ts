import { isValidSmallTeamSignoffPolicy } from '../services/smallTeamSignoff.js';
import { canReadEllieNotifications } from './ellieNotifications.js';
import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { getOrganizationCapabilityActivation, ORGANIZATION_CAPABILITY_KEYS } from '../services/organizationCapabilityRegistry.js';
import { isValidEllieGovernancePolicy } from '../services/agentRuntimeAuthorization.js';

function bearer(req: Request): string {
  const value = req.headers.authorization;
  return typeof value === 'string' && value.startsWith('Bearer ') ? value.slice(7).trim() : '';
}

function objectValue(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

// The save is one transaction, so when the database confirms it cancelled it
// (statement or lock timeout, deadlock) nothing was kept and one retry is safe.
// A lost connection is not on this list: that save may have gone through.
function cancelledByDatabase(error: { code?: string; message?: string } | null): boolean {
  if (error?.code === '57014') return /^cancel(?:l)?ing statement due to statement timeout$/i.test(error.message ?? '');
  return error?.code === '55P03' || error?.code === '40P01' || error?.code === '40001';
}

export function createOrganizationContextRouter(
  db: SupabaseClient,
  pause: () => Promise<void> = () => new Promise(resolve => setTimeout(resolve, 1500)),
): Router {
  const router = Router();
  const resolver = createTenantContextResolver(db);


  async function loadCapabilitySettings(organizationId: string, includeDisabledConfiguration = false) {
    const { data, error } = await db.from('organization_capabilities')
      .select('capability_key,status,configuration')
      .eq('organization_id', organizationId);
    if (error) throw new Error('Organization capability settings could not be loaded');
    const rows = (data ?? []) as Array<{ capability_key: string; status: string; configuration: Record<string, unknown> | null }>;
    return {
      capabilityStatuses: Object.fromEntries(rows.map(row => [row.capability_key, row.status])),
      capabilityConfiguration: Object.fromEntries(rows.filter(row => includeDisabledConfiguration || row.status === 'ENABLED').map(row => [row.capability_key, row.configuration ?? {}])),
    };
  }

  async function tenant(req: Request) {
    return resolver.resolve({
      accessToken: bearer(req),
      organizationId: req.header('x-organization-id') || undefined,
      correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
      requestId: req.header('x-request-id') || crypto.randomUUID(),
      source: 'api',
    });
  }

  router.get('/', async (req: Request, res: Response) => {
    try {
      const t = await tenant(req);
      const capabilitySettings = await loadCapabilitySettings(t.organizationId, t.permissions.includes('organization.manage'));
      return res.json({
        organizationId: t.organizationId,
        canManage: t.permissions.includes('organization.manage'),
        permissions: t.permissions,
        canReadNotifications: canReadEllieNotifications(t),
        operatingContext: { ...t.operatingContext, ...capabilitySettings },
        capabilityActivation: getOrganizationCapabilityActivation(t.operatingContext.capabilities),
      });
    } catch (error) {
      if (error instanceof TenantContextError) {
        return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      }
      return res.status(500).json({ error: 'Failed to load organization context' });
    }
  });

  router.put('/', async (req: Request, res: Response) => {
    try {
      const t = await tenant(req);
      if (!t.permissions.includes('organization.manage')) {
        return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION', permission: 'organization.manage' });
      }

      const body = req.body ?? {};
      if (body.capabilities !== undefined && (!Array.isArray(body.capabilities) || body.capabilities.some((item: unknown) => !item || typeof item !== 'object' || Array.isArray(item) || typeof (item as any).key !== 'string'))) {
        return res.status(400).json({ error: 'Capability selection is invalid', code: 'INVALID_CAPABILITY' });
      }
      const profileConfiguration = objectValue(body.profileConfiguration);
      const profileName = typeof body.profileName === 'string' && body.profileName.trim()
        ? body.profileName.trim()
        : 'Operating profile';
      const capabilities = Array.isArray(body.capabilities)
        ? body.capabilities.filter((x) => typeof x === 'object' && x !== null && typeof (x as any).key === 'string')
            .map((x: any) => ({
              key: x.key.trim(),
              status: x.status,
              configuration: objectValue(x.configuration),
            }))
        : [];
      const policies = Array.isArray(body.policies)
        ? body.policies.filter((x) => typeof x === 'object' && x !== null && typeof (x as any).key === 'string')
            .map((x: any) => ({ key: x.key.trim(), value: objectValue(x.value) }))
        : [];

      if (capabilities.some((item) => !ORGANIZATION_CAPABILITY_KEYS.includes(item.key) || !['ENABLED', 'DISABLED', 'CONFIGURED'].includes(item.status))) {
        return res.status(400).json({ error: 'Capability key or status is invalid', code: 'INVALID_CAPABILITY' });
      }
      if (policies.some((item) => !item.key)) {
        return res.status(400).json({ error: 'Policy key is invalid', code: 'INVALID_POLICY' });
      }
      if (policies.some((item) => item.key === 'small_team_signoff' && !isValidSmallTeamSignoffPolicy(item.value))) {
        return res.status(400).json({ error: 'Small-team sign-off must say whether owners may accept their own commissioning tests', code: 'INVALID_POLICY' });
      }
      if (policies.some((item) => item.key === 'ellie_governance' && !isValidEllieGovernancePolicy(item.value))) {
        return res.status(400).json({ error: 'Ellie governance policy is invalid', code: 'INVALID_ELLIE_GOVERNANCE_POLICY' });
      }

      const save = () => db.rpc('server_update_organization_context', {
        p_organization_id: t.organizationId,
        p_actor_id: t.actorId,
        p_profile_name: profileName,
        p_profile_configuration: profileConfiguration,
        p_capabilities: capabilities,
        p_policies: policies,
        p_correlation_id: t.correlationId,
      });
      let { data, error } = await save();
      if (cancelledByDatabase(error)) {
        console.warn(JSON.stringify({
          event: 'organization_context_retry',
          requestId: t.requestId,
          correlationId: t.correlationId,
          databaseCode: error?.code,
        }));
        await pause();
        ({ data, error } = await save());
      }

      if (error) {
        const known = new Map<string, { status: number; code: string }>([
          ['ACTOR_NOT_ACTIVE_MEMBER', { status: 403, code: 'ACTOR_NOT_ACTIVE_MEMBER' }],
          ['ORGANIZATION_MANAGE_PERMISSION_REQUIRED', { status: 403, code: 'MISSING_PERMISSION' }],
          ['INVALID_PROFILE_NAME', { status: 400, code: 'INVALID_PROFILE_NAME' }],
          ['INVALID_CONTEXT_PAYLOAD', { status: 400, code: 'INVALID_CONTEXT_PAYLOAD' }],
          ['INVALID_CAPABILITY', { status: 400, code: 'INVALID_CAPABILITY' }],
          ['DUPLICATE_CAPABILITY', { status: 400, code: 'DUPLICATE_CAPABILITY' }],
          ['INVALID_POLICY', { status: 400, code: 'INVALID_POLICY' }],
          ['DUPLICATE_POLICY', { status: 400, code: 'DUPLICATE_POLICY' }],
        ]);
        const match = [...known.entries()].find(([key]) => error.message.includes(key));
        if (!match) {
          console.error(JSON.stringify({
            event: 'organization_context_transaction_failed',
            requestId: t.requestId,
            correlationId: t.correlationId,
            databaseCode: error.code ?? 'DATABASE_ERROR',
          }));
        }
        if (!match && cancelledByDatabase(error)) {
          return res.status(503).json({
            error: 'The system is busy, so nothing was changed. Try again in a minute.',
            code: 'ORGANIZATION_CONTEXT_BUSY',
          });
        }
        return res.status(match?.[1].status ?? 500).json({
          error: match ? 'Organization context could not be updated' : 'Organization context update failed',
          code: match?.[1].code ?? 'ORGANIZATION_CONTEXT_UPDATE_FAILED',
        });
      }

      const result = data as Record<string, unknown>;
      const capabilitySettings = await loadCapabilitySettings(t.organizationId, true);
      const enabledCapabilities = Object.entries(capabilitySettings.capabilityStatuses).filter(([, status]) => status === 'ENABLED').map(([key]) => key);
      return res.json({
        success: true,
        organizationId: t.organizationId,
        capabilityActivation: getOrganizationCapabilityActivation(enabledCapabilities),
        canReadNotifications: canReadEllieNotifications({permissions:t.permissions,operatingContext:{capabilities:enabledCapabilities}}),
        operatingContext: {
          profileId: result.profileId,
          profileName: result.profileName,
          profileConfiguration: result.profileConfiguration,
          capabilities: enabledCapabilities,
          ...capabilitySettings,
          policies: result.policies,
        },
        permissions: t.permissions,
      });
    } catch (error) {
      if (error instanceof TenantContextError) {
        return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      }
      return res.status(500).json({ error: 'Failed to update organization context', code: 'ORGANIZATION_CONTEXT_UPDATE_FAILED' });
    }
  });

  return router;
}
export default createOrganizationContextRouter;
