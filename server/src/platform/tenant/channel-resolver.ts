import type { SupabaseClient } from '@supabase/supabase-js';
import type { TenantContext, TenantSource } from './context.js';

export class ChannelTenantResolutionError extends Error {
  constructor(
    public readonly code:
      | 'CHANNEL_IDENTITY_NOT_FOUND'
      | 'CHANNEL_IDENTITY_DISABLED'
      | 'ACTOR_NOT_FOUND'
      | 'ACTOR_INACTIVE'
      | 'MEMBERSHIP_NOT_FOUND'
      | 'AMBIGUOUS_ORGANIZATION'
      | 'ORGANIZATION_INACTIVE'
      | 'ROLE_NOT_FOUND',
    message: string,
  ) {
    super(message);
    this.name = 'ChannelTenantResolutionError';
  }
}

type MembershipRoleRow = {
  role_id: string;
  roles: { key: string } | null;
};

type PermissionRow = {
  permissions: { key: string } | { key: string }[] | null;
};

/**
 * Resolve an inbound channel identity into canonical tenant context.
 *
 * The external channel identifier is only a lookup key. It never grants
 * authorization and it never supplies organization or role information.
 */
export async function resolveChannelTenantContext(
  client: SupabaseClient,
  input: {
    channel: Extract<TenantSource, 'whatsapp'>;
    externalId: string;
    correlationId: string;
    requestId: string;
  },
): Promise<TenantContext> {
  const identity = await client
    .from('channel_identities')
    .select('id, actor_id, status')
    .eq('channel', input.channel)
    .eq('external_id', input.externalId)
    .maybeSingle();

  if (identity.error) {
    throw new Error(`Channel identity lookup failed: ${identity.error.message}`);
  }
  if (!identity.data) {
    throw new ChannelTenantResolutionError(
      'CHANNEL_IDENTITY_NOT_FOUND',
      'Channel identity is not linked to an Enerlectra actor',
    );
  }
  if (identity.data.status !== 'ACTIVE') {
    throw new ChannelTenantResolutionError(
      'CHANNEL_IDENTITY_DISABLED',
      'Channel identity is disabled',
    );
  }

  const actor = await client
    .from('actors')
    .select('id, status')
    .eq('id', identity.data.actor_id)
    .maybeSingle();

  if (actor.error) {
    throw new Error(`Actor lookup failed: ${actor.error.message}`);
  }
  if (!actor.data) {
    throw new ChannelTenantResolutionError('ACTOR_NOT_FOUND', 'Channel actor does not exist');
  }
  if (actor.data.status !== 'ACTIVE') {
    throw new ChannelTenantResolutionError('ACTOR_INACTIVE', 'Channel actor is not active');
  }

  const memberships = await client
    .from('memberships')
    .select('id, organization_id, status, organizations!inner(id,status)')
    .eq('actor_id', actor.data.id)
    .eq('status', 'ACTIVE');

  if (memberships.error) {
    throw new Error(`Channel membership lookup failed: ${memberships.error.message}`);
  }
  if (!memberships.data?.length) {
    throw new ChannelTenantResolutionError(
      'MEMBERSHIP_NOT_FOUND',
      'Channel actor has no active organization membership',
    );
  }
  if (memberships.data.length !== 1) {
    throw new ChannelTenantResolutionError(
      'AMBIGUOUS_ORGANIZATION',
      'Channel actor has multiple active memberships; channel organization selection is not authorized',
    );
  }

  // Supabase represents this selected relationship as an array. Validate the
  // cardinality and foreign-key identity instead of asserting an object shape.
  const membership = memberships.data[0] as {
    id: string;
    organization_id: string;
    organizations: { id: string; status: string }[] | null;
  };
  const organizations = membership.organizations ?? [];
  if (
    organizations.length !== 1 ||
    organizations[0].id !== membership.organization_id ||
    organizations[0].status !== 'ACTIVE'
  ) {
    throw new ChannelTenantResolutionError(
      'ORGANIZATION_INACTIVE',
      'Channel organization is missing, ambiguous or inactive',
    );
  }

  // membership_roles is the canonical role-assignment source. The legacy
  // memberships.role_id pointer is intentionally excluded from authorization.
  const roleResult = await client
    .from('membership_roles')
    .select('role_id, roles!membership_roles_role_id_fkey!inner(key)')
    .eq('membership_id', membership.id);

  if (roleResult.error) {
    throw new Error(`Channel role lookup failed: ${roleResult.error.message}`);
  }

  const roleRows = (roleResult.data ?? []) as unknown as MembershipRoleRow[];
  const roles = [...new Set(roleRows.flatMap((row) => row.roles?.key ? [row.roles.key] : []))].sort();
  const roleIds = [...new Set(roleRows.map((row) => row.role_id).filter(Boolean))];
  if (roles.length === 0 || roleIds.length === 0) {
    throw new ChannelTenantResolutionError('ROLE_NOT_FOUND', 'Active membership has no assigned role');
  }

  const permissions = await client
    .from('role_permissions')
    .select('permissions!inner(key)')
    .in('role_id', roleIds);

  if (permissions.error) {
    throw new Error(`Channel permission lookup failed: ${permissions.error.message}`);
  }

  const permissionRows = (permissions.data ?? []) as unknown as PermissionRow[];
  const permissionKeys = [...new Set(permissionRows
    .flatMap((row) => Array.isArray(row.permissions) ? row.permissions : row.permissions ? [row.permissions] : [])
    .map((permission) => permission.key))].sort();

  return {
    actorId: actor.data.id,
    organizationId: membership.organization_id,
    membershipId: membership.id,
    roles,
    permissions: permissionKeys,
    operatingContext: {
      profileId: null,
      profileName: null,
      profileConfiguration: {},
      capabilities: [],
      capabilityConfiguration: {},
      policies: {},
    },
    correlationId: input.correlationId,
    requestId: input.requestId,
    source: input.channel,
  };
}
