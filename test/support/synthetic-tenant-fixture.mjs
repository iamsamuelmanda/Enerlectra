// Canonical creation of synthetic live-test tenants.
//
// Every step here registers the resource it creates with the fixture ledger
// immediately, so an interrupted setup still leaves the ledger holding every
// resource that exists and the cleanup pass can remove it.
//
// The helpers are shared by the migration 203 acceptance suite and the Ellie
// generation authorisation suite so that both suites create the same shapes
// and both can be driven against an in-memory double by the failure-injection
// tests in test/synthetic-fixture-cleanup.test.mjs.

import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { FIXTURE_KIND } from './synthetic-fixture-ledger.mjs';

function assertNoError(error, what) {
  if (error) {
    const message = typeof error === 'string' ? error : error.message || JSON.stringify(error);
    throw new Error(`${what} failed: ${message}`);
  }
}

/**
 * Creates a synthetic auth identity and its actor row.
 *
 * The actor row is provisioned by the trusted server path only, so the suite
 * creates it with the service role exactly as the server would.
 */
export async function createSyntheticIdentity({ admin, ledger, label, email, password }) {
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  assertNoError(created.error, `auth user creation for ${label}`);
  const userId = created.data.user.id;
  ledger.register(FIXTURE_KIND.AUTH_USER, userId, { label });

  const { data: actor, error: actorError } = await admin
    .from('actors')
    .insert({
      auth_user_id: userId,
      actor_type: 'HUMAN',
      display_name: `${label}`,
      email,
      status: 'ACTIVE',
    })
    .select('id')
    .single();
  assertNoError(actorError, `actor creation for ${label}`);
  ledger.register(FIXTURE_KIND.ACTOR, actor.id, { label, userId });

  return { label, userId, actorId: actor.id, email, password };
}

/** Creates the synthetic organisation owned by the given actor. */
export async function createSyntheticOrganization({ admin, ledger, label, ownerActorId, name }) {
  const { data: organization, error: organizationError } = await admin
    .from('organizations')
    .insert({
      name: name ?? `${label} ${crypto.randomUUID()}`,
      status: 'ACTIVE',
      created_by_actor_id: ownerActorId,
    })
    .select('id')
    .single();
  assertNoError(organizationError, `organization creation for ${label}`);
  ledger.register(FIXTURE_KIND.ORGANIZATION, organization.id, { label });
  return { organizationId: organization.id, label };
}

/** Creates the synthetic membership that grants the actor its role. */
export async function createSyntheticMembership({ admin, ledger, label, organizationId, actorId, roleId }) {
  // Inserting the membership provisions membership_roles through the canonical
  // membership trigger; membership_roles is the authorisation source of record.
  const { data: membership, error: membershipError } = await admin
    .from('memberships')
    .insert({
      organization_id: organizationId,
      actor_id: actorId,
      role_id: roleId,
      status: 'ACTIVE',
    })
    .select('id')
    .single();
  assertNoError(membershipError, `membership creation for ${label}`);
  ledger.register(FIXTURE_KIND.MEMBERSHIP, membership.id, { label, organizationId, actorId });
  return { membershipId: membership.id };
}

/** Looks up a canonical role by its key. Read-only. */
export async function lookupRoleId(admin, roleKey) {
  const { data: role, error: roleError } = await admin.from('roles').select('id').eq('key', roleKey).single();
  assertNoError(roleError, `role lookup for ${roleKey}`);
  return role.id;
}

/**
 * Creates a complete synthetic tenant: auth identity, actor row, organisation
 * and membership. The organisation owner membership is created last so the
 * deferred owner invariant is satisfied for the whole tenant.
 */
export async function createSyntheticTenant({
  admin,
  ledger,
  label,
  roleKey = 'OWNER',
  emailSlug = label,
  email = `enerlectra-m203-${String(emailSlug).toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${crypto.randomUUID()}@example.invalid`,
  password = `Enerlectra-M203-${crypto.randomUUID()}!Aa9`,
}) {
  const identity = await createSyntheticIdentity({ admin, ledger, label, email, password });
  const { organizationId } = await createSyntheticOrganization({
    admin,
    ledger,
    label,
    ownerActorId: identity.actorId,
  });
  const roleId = await lookupRoleId(admin, roleKey);
  const { membershipId } = await createSyntheticMembership({
    admin,
    ledger,
    label,
    organizationId,
    actorId: identity.actorId,
    roleId,
  });
  return { ...identity, organizationId, membershipId, roleKey };
}

/**
 * Signs a synthetic identity in with the anon credential and returns a
 * client bound to that session.
 */
export async function signInSyntheticIdentity({ url, anonKey, identity }) {
  const client = createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const signedIn = await client.auth.signInWithPassword({
    email: identity.email,
    password: identity.password,
  });
  assertNoError(signedIn.error, `sign-in for ${identity.label}`);
  const accessToken = signedIn.data.session?.access_token;
  if (!accessToken) {
    throw new Error(`sign-in for ${identity.label} returned no access token`);
  }
  return { client, accessToken };
}
