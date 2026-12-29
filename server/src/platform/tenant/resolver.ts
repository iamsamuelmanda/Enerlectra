import type { SupabaseClient, User } from '@supabase/supabase-js';
import type { TenantContext, TenantContextResolver, TenantSource } from './context.js';

export class TenantContextError extends Error {
  constructor(
    public readonly code:
      | 'UNAUTHENTICATED'
      | 'ACTOR_NOT_FOUND'
      | 'ACTOR_INACTIVE'
      | 'MEMBERSHIP_NOT_FOUND'
      | 'ORGANIZATION_NOT_FOUND'
      | 'ORGANIZATION_INACTIVE'
      | 'AMBIGUOUS_ORGANIZATION'
      | 'ROLE_NOT_FOUND',
    message: string
  ) {
    super(message);
    this.name = 'TenantContextError';
  }
}

type ResolverInput = {
  accessToken: string;
  organizationId?: string;
  requiredPermission?: string;
  includeDisabledCapabilityConfigurationForManage?: boolean;
  correlationId: string;
  requestId: string;
  source: TenantSource;
  sourceIp?: string | null;
  userAgent?: string | null;
};

type ActorRow = {
  id: string;
  auth_user_id: string | null;
  status: 'ACTIVE' | 'SUSPENDED' | 'DISABLED';
};

type MembershipRow = {
  id: string;
  organization_id: string;
  role_id: string;
  status: 'INVITED' | 'ACTIVE' | 'SUSPENDED' | 'REVOKED';
  organizations: { id: string; status: 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED' } | null;
};

type MembershipRoleRow = {
  role_id: string;
  roles: { key: string } | null;
};

type PermissionRow = {
  permissions: { key: string } | { key: string }[] | null;
};

// Recover a confirmed database statement timeout on a read only. Construct a fresh
// query rather than reusing a result; never retry explicit cancellations, access
// denials, or mutations. Every request still resolves current tenant authority.
async function readOperatingSetting<T extends { error: { code?: string; message?: string } | null }>(
  read: () => PromiseLike<T>,
  pause: () => Promise<void>,
): Promise<T> {
  const result = await read();
  if (result.error?.code !== '57014' || !/^cancel(?:l)?ing statement due to statement timeout$/i.test(result.error.message ?? '')) return result;
  await pause();
  return await read();
}

export function createTenantContextResolver(
  client: SupabaseClient,
  pauseAfterReadTimeout: () => Promise<void> = () => new Promise(resolve => setTimeout(resolve, 1500)),
): TenantContextResolver {
  return {
    async resolve(input: ResolverInput): Promise<TenantContext> {
      if (!input.accessToken || input.accessToken.trim().length === 0) {
        throw new TenantContextError('UNAUTHENTICATED', 'An access token is required');
      }

      const authResult = await client.auth.getUser(input.accessToken);
      // No answer is not a refusal: do not tell a signed-in person their session has ended.
      if (authResult.error?.name === 'AuthRetryableFetchError') {
        throw new Error(`Sign-in check unavailable: ${authResult.error.message}`);
      }
      if (authResult.error || !authResult.data.user) {
        throw new TenantContextError('UNAUTHENTICATED', 'Authentication could not be verified');
      }

      const user: User = authResult.data.user;
      const actorResult = await client
        .from('actors')
        .select('id, auth_user_id, status')
        .eq('auth_user_id', user.id)
        .maybeSingle();

      if (actorResult.error) {
        throw new Error(`Tenant actor lookup failed: ${actorResult.error.message}`);
      }

      const actor = actorResult.data as ActorRow | null;
      if (!actor) {
        throw new TenantContextError('ACTOR_NOT_FOUND', 'Authenticated user has no Enerlectra actor');
      }
      if (actor.status !== 'ACTIVE') {
        throw new TenantContextError('ACTOR_INACTIVE', 'Actor is not active');
      }

      let membershipQuery = client
        .from('memberships')
        .select('id, organization_id, role_id, status')
        .eq('actor_id', actor.id)
        .eq('status', 'ACTIVE');

      if (input.organizationId) {
        membershipQuery = membershipQuery.eq('organization_id', input.organizationId);
      }

      const membershipResult = await membershipQuery;
      if (membershipResult.error) {
        throw new Error(`Tenant membership lookup failed: ${membershipResult.error.message}`);
      }

      const memberships = (membershipResult.data ?? []) as unknown as Omit<MembershipRow, 'organizations'>[];
      if (memberships.length === 0) {
        throw new TenantContextError(
          'MEMBERSHIP_NOT_FOUND',
          input.organizationId
            ? 'Actor has no active membership in the requested organization'
            : 'Actor has no active organization membership'
        );
      }
      if (memberships.length > 1) {
        throw new TenantContextError(
          'AMBIGUOUS_ORGANIZATION',
          'Actor has multiple active organization memberships; an organization context is required'
        );
      }

      const membership = memberships[0];
      // Do not embed organizations through PostgREST: legacy and newer FK
      // paths can make the relationship ambiguous. Resolve by the trusted FK value.
      const [organizationResult, roleResult] = await Promise.all([
        client.from('organizations').select('id,status').eq('id', membership.organization_id).maybeSingle(),
        client.from('membership_roles').select('role_id, roles!membership_roles_role_id_fkey!inner(key)').eq('membership_id', membership.id),
      ]);
      if (organizationResult.error) {
        throw new Error(`Tenant organization lookup failed: ${organizationResult.error.message}`);
      }
      if (!organizationResult.data) {
        throw new TenantContextError('ORGANIZATION_NOT_FOUND', 'Membership organization could not be resolved');
      }
      if (organizationResult.data.status !== 'ACTIVE') {
        throw new TenantContextError('ORGANIZATION_INACTIVE', 'Organization is not active');
      }

      // membership_roles is the canonical role-assignment source. memberships.role_id
      // remains a compatibility pointer and is deliberately not used for authorization.

      if (roleResult.error) {
        throw new Error(`Tenant role lookup failed: ${roleResult.error.message}`);
      }

      const roleRows = (roleResult.data ?? []) as unknown as MembershipRoleRow[];
      const roles = [...new Set(roleRows.flatMap((row) => row.roles?.key ? [row.roles.key] : []))].sort();
      const roleIds = [...new Set(roleRows.map((row) => row.role_id).filter(Boolean))];

      if (roles.length === 0 || roleIds.length === 0) {
        throw new TenantContextError('ROLE_NOT_FOUND', 'Active membership has no assigned role');
      }

      const permissionsPromise = (async () => {
        const result = await client.from('role_permissions').select('permissions!inner(key)').in('role_id', roleIds);
        if (result.error) throw new Error(`Tenant permission lookup failed: ${result.error.message}`);
        const rows = (result.data ?? []) as unknown as PermissionRow[];
        const keys = new Set(rows
          .flatMap((row) => Array.isArray(row.permissions) ? row.permissions : row.permissions ? [row.permissions] : [])
          .map((permission) => permission.key));
        // Whoever runs the business can always see its money, whether or not migration 290 has reached this database.
        if (keys.has('organization.manage')) keys.add('payments.manage');
        return [...keys].sort();
      })();

      // Deny from authoritative roles before fetching settings that cannot grant this permission.
      if (input.requiredPermission !== undefined && !(await permissionsPromise).includes(input.requiredPermission)) {
        throw new Error(`MISSING_PERMISSION:${input.requiredPermission}`);
      }

      const [permissions, profileResult, capabilityResult, policyResult] = await Promise.all([
        permissionsPromise,
        readOperatingSetting(() => client.from('operating_model_profiles').select('id,name,configuration').eq('organization_id', membership.organization_id).eq('status', 'ACTIVE').maybeSingle(), pauseAfterReadTimeout),
        readOperatingSetting(() => client.from('organization_capabilities').select('capability_key,status,configuration').eq('organization_id', membership.organization_id), pauseAfterReadTimeout),
        readOperatingSetting(() => client.from('organization_policies').select('policy_key,value,status,effective_from,effective_to').eq('organization_id', membership.organization_id).eq('status', 'ACTIVE').is('effective_to', null), pauseAfterReadTimeout),
      ]);

      if (profileResult.error) throw new Error(`Tenant operating profile lookup failed: ${profileResult.error.message}`);
      if (capabilityResult.error) throw new Error(`Tenant capability lookup failed: ${capabilityResult.error.message}`);
      if (policyResult.error) throw new Error(`Tenant policy lookup failed: ${policyResult.error.message}`);

      const profile = profileResult.data as { id: string; name: string; configuration: Record<string, unknown> } | null;
      const capabilityRows = (capabilityResult.data ?? []) as Array<{ capability_key: string; status: string; configuration: Record<string, unknown> }>;
      const policyRows = (policyResult.data ?? []) as Array<{ policy_key: string; value: unknown }>;

      return {
        actorId: actor.id,
        organizationId: membership.organization_id,
        membershipId: membership.id,
        roles,
        permissions,
        operatingContext: {
          profileId: profile?.id ?? null,
          profileName: profile?.name ?? null,
          profileConfiguration: profile?.configuration ?? {},
          capabilities: [...new Set(capabilityRows.filter((row) => row.status === 'ENABLED').map((row) => row.capability_key))],
          capabilityStatuses: Object.fromEntries(capabilityRows.map(row => [row.capability_key, row.status])),
          capabilityConfiguration: Object.fromEntries(
            capabilityRows.filter((row) => row.status === 'ENABLED' || (input.includeDisabledCapabilityConfigurationForManage && permissions.includes('organization.manage'))).map((row) => [row.capability_key, row.configuration ?? {}])
          ),
          policies: Object.fromEntries(policyRows.map((row) => [row.policy_key, row.value])),
        },
        correlationId: input.correlationId,
        requestId: input.requestId,
        source: input.source,
        sourceIp: input.sourceIp ?? null,
        userAgent: input.userAgent ?? null,
      };
    },
  };
}
