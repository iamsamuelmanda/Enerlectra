import { Router, type Request, type Response } from 'express';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import crypto from 'node:crypto';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';

function bearer(req: Request): string {
  const value = req.headers.authorization;
  return typeof value === 'string' && value.startsWith('Bearer ')
    ? value.slice(7).trim()
    : '';
}

function verifiedIdentity(db: SupabaseClient, token: string): Promise<User | null> {
  if (!token) return Promise.resolve(null);
  return db.auth.getUser(token).then(({ data, error }) => {
    const user = data.user;
    if (error || !user || !user.id || !user.email || !user.email_confirmed_at) return null;
    return user;
  });
}

export function createOnboardingRouter(db: SupabaseClient): Router {
  const router = Router();
  const tenantResolver = createTenantContextResolver(db);

  router.get('/organizations', async (req: Request, res: Response) => {
    const discoveryStartedAt = performance.now();
    const user = await verifiedIdentity(db, bearer(req));
    const identityDuration = performance.now() - discoveryStartedAt;
    if (!user) {
      res.setHeader('Server-Timing', `identity;dur=${identityDuration.toFixed(1)}`);
      return res.status(401).json({ error: 'A valid session with a verified email is required', code: 'VERIFIED_SESSION_REQUIRED' });
    }

    // Resolve actor state and active memberships in one query. Previously,
    // startup paid for an actor lookup and then a membership lookup serially.
    const membershipStartedAt = performance.now();
    const { data: memberships, error } = await db.from('memberships')
      .select('id,organization_id,status,actors!inner(id,status,auth_user_id),membership_roles(roles(key))')
      .eq('actors.auth_user_id', user.id)
      .eq('actors.status', 'ACTIVE')
      .eq('status', 'ACTIVE');
    const membershipDuration = performance.now() - membershipStartedAt;
    res.setHeader('Server-Timing', `identity;dur=${identityDuration.toFixed(1)}, membership;dur=${membershipDuration.toFixed(1)}`);
    if (error) return res.status(500).json({ error: 'Organization discovery failed', code: 'ORGANIZATION_DISCOVERY_FAILED' });

    if (!memberships?.length) {
      const { data: actor, error: actorError } = await db.from('actors')
        .select('id,status').eq('auth_user_id', user.id).maybeSingle();
      if (actorError) return res.status(500).json({ error: 'Organization discovery failed', code: 'ORGANIZATION_DISCOVERY_FAILED' });
      if (actor && actor.status !== 'ACTIVE') return res.status(403).json({ error: 'Actor is not active', code: 'ACTOR_INACTIVE' });
    }

    const activeMemberships = (memberships ?? []).filter((row: any) => row.actors?.status === 'ACTIVE');
    const organizationIds = [...new Set(activeMemberships.map((row: any) => row.organization_id).filter(Boolean))];
    const { data: organizationRows, error: organizationError } = organizationIds.length
      ? await db.from('organizations').select('id,name,status').in('id', organizationIds).eq('status', 'ACTIVE')
      : { data: [], error: null };
    if (organizationError) return res.status(500).json({ error: 'Organization discovery failed', code: 'ORGANIZATION_DISCOVERY_FAILED' });

    const organizationById = new Map((organizationRows ?? []).map((row: any) => [row.id, row]));
    const organizations = activeMemberships
      .filter((row: any) => organizationById.has(row.organization_id))
      .map((row: any) => ({
        id: row.organization_id,
        name: organizationById.get(row.organization_id).name,
        roles: [...new Set((row.membership_roles ?? []).map((assignment: any) => assignment.roles?.key).filter(Boolean))].sort(),
      }))
      .sort((a: any, b: any) => a.name.localeCompare(b.name));

    if (organizations.length) return res.json({ organizations });
    // Someone whose access was paused or ended already has a business. Say so by name,
    // instead of welcoming them as a new one. Only the two states and the name are returned.
    const { data: former, error: formerError } = await db.from('memberships')
      .select('organization_id,status,actors!inner(auth_user_id,status)')
      .eq('actors.auth_user_id', user.id).eq('actors.status', 'ACTIVE').in('status', ['SUSPENDED', 'REVOKED']);
    if (formerError) return res.status(500).json({ error: 'Organization discovery failed', code: 'ORGANIZATION_DISCOVERY_FAILED' });
    const formerIds = [...new Set((former ?? []).map((row: any) => row.organization_id))];
    const names = formerIds.length ? await db.from('organizations').select('id,name').in('id', formerIds).eq('status', 'ACTIVE') : { data: [], error: null };
    if (names.error) return res.status(500).json({ error: 'Organization discovery failed', code: 'ORGANIZATION_DISCOVERY_FAILED' });
    const nameById = new Map((names.data ?? []).map((row: any) => [row.id, row.name]));
    const withoutAccess = (former ?? []).filter((row: any) => nameById.has(row.organization_id))
      .map((row: any) => ({ name: nameById.get(row.organization_id), access: row.status === 'SUSPENDED' ? 'PAUSED' : 'ENDED' }));
    return res.json({ organizations, ...(withoutAccess.length ? { withoutAccess } : {}) });
  });

  router.post('/organizations', async (req: Request, res: Response) => {
    const user = await verifiedIdentity(db, bearer(req));
    if (!user) return res.status(401).json({ error: 'A valid session with a verified email is required', code: 'VERIFIED_SESSION_REQUIRED' });

    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const intent = req.body?.intent;
    const ownerEmail = typeof req.body?.ownerEmail === 'string' ? req.body.ownerEmail.trim().toLowerCase() : null;
    if (!name || name.length > 120) return res.status(400).json({ error: 'Organization name must contain 1–120 characters', code: 'INVALID_ORGANIZATION_NAME' });
    if (intent !== 'OWNER' && intent !== 'DELEGATED_OPERATOR') return res.status(400).json({ error: 'Invalid onboarding intent', code: 'INVALID_CREATOR_INTENT' });
    if (intent === 'DELEGATED_OPERATOR' && (!ownerEmail || ownerEmail.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail))) {
      return res.status(400).json({ error: 'A valid owner email is required', code: 'VALID_OWNER_EMAIL_REQUIRED' });
    }

    const { data, error } = await db.rpc('server_create_onboarding_organization', {
      p_auth_user_id: user.id,
      p_verified_email: user.email,
      p_name: name,
      p_intent: intent,
      p_owner_email: intent === 'DELEGATED_OPERATOR' ? ownerEmail : null,
    });
    if (error) {
      const known = new Map<string, { status: number; code: string; error?: string }>([
        ['organizations_name_ci_uq', { status: 409, code: 'ORGANIZATION_NAME_TAKEN', error: 'A business with this name is already on Enerlectra. If it’s yours, ask its owner to invite you. If not, add your town to the name.' }],
        ['ACTOR_INACTIVE', { status: 403, code: 'ACTOR_INACTIVE' }],
        ['ONBOARDING_ROLE_MISSING', { status: 503, code: 'ONBOARDING_ROLE_MISSING' }],
        ['VALID_OWNER_EMAIL_REQUIRED', { status: 400, code: 'VALID_OWNER_EMAIL_REQUIRED' }],
      ]);
      const match = [...known.entries()].find(([key]) => error.message.includes(key));
      return res.status(match?.[1].status ?? 500).json({
        error: match?.[1].error ?? 'Your business could not be created. Please try again.',
        code: match?.[1].code ?? 'ONBOARDING_FAILED',
      });
    }
    return res.status(201).json(data);
  });

  router.post('/ownership/transfer', async (req: Request, res: Response) => {
    const token = bearer(req);
    const user = await verifiedIdentity(db, token);
    if (!user) return res.status(401).json({ error: 'A valid session with a verified email is required', code: 'VERIFIED_SESSION_REQUIRED' });

    const targetMembershipId = typeof req.body?.targetMembershipId === 'string'
      ? req.body.targetMembershipId.trim()
      : '';
    const demoteCurrentOwner = req.body?.demoteCurrentOwner === true;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetMembershipId)) {
      return res.status(400).json({ error: 'A valid target membership is required', code: 'TARGET_MEMBERSHIP_INVALID' });
    }
    if (req.body?.demoteCurrentOwner != null && typeof req.body.demoteCurrentOwner !== 'boolean') {
      return res.status(400).json({ error: 'demoteCurrentOwner must be a boolean', code: 'INVALID_DEMOTION_FLAG' });
    }

    const organizationId = typeof req.headers['x-organization-id'] === 'string'
      ? req.headers['x-organization-id']
      : undefined;
    const requestId = typeof req.headers['x-request-id'] === 'string'
      ? req.headers['x-request-id']
      : crypto.randomUUID();
    const correlationId = typeof req.headers['x-correlation-id'] === 'string'
      ? req.headers['x-correlation-id']
      : crypto.randomUUID();

    let failureStage = 'tenant_context';
    try {
      const tenant = await tenantResolver.resolve({
        accessToken: token,
        organizationId,
        correlationId,
        requestId,
        source: 'api',
      });
      if (tenant.organizationId !== organizationId) {
        return res.status(403).json({ error: 'Organization context is required', code: 'ORGANIZATION_CONTEXT_REQUIRED' });
      }
      if (!tenant.permissions.includes('organization.ownership.manage')) {
        return res.status(403).json({ error: 'Forbidden', code: 'OWNERSHIP_MANAGE_PERMISSION_REQUIRED' });
      }

      failureStage = 'ownership_rpc';
      const { data, error } = await db.rpc('server_transfer_organization_ownership', {
        p_auth_user_id: user.id,
        p_organization_id: tenant.organizationId,
        p_target_membership_id: targetMembershipId,
        p_demote_current_owner: demoteCurrentOwner,
      });
      if (error) {
        const known = new Map<string, { status: number; code: string }>([
          ['ACTOR_INACTIVE', { status: 403, code: 'ACTOR_INACTIVE' }],
          ['ACTIVE_OWNER_REQUIRED', { status: 403, code: 'ACTIVE_OWNER_REQUIRED' }],
          ['TARGET_MEMBERSHIP_OUTSIDE_ORGANIZATION', { status: 400, code: 'TARGET_MEMBERSHIP_OUTSIDE_ORGANIZATION' }],
          ['FINAL_OWNER_CANNOT_BE_DEMOTED', { status: 409, code: 'FINAL_OWNER_CANNOT_BE_DEMOTED' }],
          ['OWNER_ROLE_MISSING', { status: 503, code: 'OWNER_ROLE_MISSING' }],
          ['OPERATOR_ROLE_MISSING', { status: 503, code: 'OPERATOR_ROLE_MISSING' }],
        ]);
        const match = [...known.entries()].find(([key]) => error.message.includes(key));
        if (!match) {
          console.error(JSON.stringify({
            event: 'ownership_transfer_rpc_failed',
            requestId,
            correlationId,
            databaseCode: error.code ?? 'DATABASE_ERROR',
          }));
        }
        return res.status(match?.[1].status ?? 500).json({
          error: match ? 'Ownership transfer could not be completed' : 'Ownership transfer service failed',
          code: match?.[1].code ?? 'OWNERSHIP_TRANSFER_FAILED',
        });
      }
      return res.json({ success: true, ...data, requestId, correlationId });
    } catch (error) {
      if (error instanceof TenantContextError) {
        const status = error.code === 'UNAUTHENTICATED' ? 401 : 403;
        return res.status(status).json({ error: error.message, code: error.code });
      }
      console.error(JSON.stringify({
        event: 'ownership_transfer_failed',
        requestId,
        correlationId,
        errorType: error instanceof Error ? error.name : typeof error,
        failureStage,
        errorCode: error && typeof error === 'object' && 'code' in error ? String(error.code) : undefined,
      }));
      return res.status(500).json({ error: 'Ownership transfer service failed', code: 'OWNERSHIP_TRANSFER_FAILED' });
    }
  });

  router.post('/invitations/accept', async (req: Request, res: Response) => {
    const user = await verifiedIdentity(db, bearer(req));
    if (!user) return res.status(401).json({ error: 'A valid session with a verified email is required', code: 'VERIFIED_SESSION_REQUIRED' });
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (token.length < 32 || token.length > 256) return res.status(400).json({ error: 'Invalid invitation token', code: 'INVITATION_TOKEN_INVALID' });

    const { data, error } = await db.rpc('server_accept_organization_invitation', {
      p_auth_user_id: user.id,
      p_verified_email: user.email,
      p_token: token,
    });
    if (error) {
      const known = new Map<string, { status: number; code: string }>([
        ['ACTOR_INACTIVE', { status: 403, code: 'ACTOR_INACTIVE' }],
        ['INVITATION_INVALID_OR_EXPIRED', { status: 410, code: 'INVITATION_INVALID_OR_EXPIRED' }],
        ['INVITATION_EMAIL_MISMATCH', { status: 403, code: 'INVITATION_EMAIL_MISMATCH' }],
      ]);
      const match = [...known.entries()].find(([key]) => error.message.includes(key));
      return res.status(match?.[1].status ?? 500).json({
        error: match ? 'Invitation could not be accepted' : 'Invitation service failed',
        code: match?.[1].code ?? 'INVITATION_ACCEPTANCE_FAILED',
      });
    }
    return res.json(data);
  });

  return router;
}

export default createOnboardingRouter;
