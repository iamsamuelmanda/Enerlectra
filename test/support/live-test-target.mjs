// Fail-closed identification of the Supabase project a live acceptance suite
// may operate on.
//
// Two suites in this repository create and delete synthetic identities,
// organisations and tenant records. A destructive test pointed at the wrong
// project is an incident, not a test failure, so the target is never inferred
// from a generic environment variable.
//
// The rules are:
//
//   1. Only the `SUPABASE_TEST_*` variables are read. There is deliberately no
//      fallback to `SUPABASE_URL`, `SUPABASE_ANON_KEY` or
//      `SUPABASE_SERVICE_ROLE_KEY`. The application variables name whatever
//      project the server happens to be configured for, which is exactly the
//      ambiguity a destructive suite must not inherit.
//   2. The operator must state the project ref, and the suite proves the
//      credential belongs to it: the ref declared in
//      `SUPABASE_TEST_PROJECT_REF` must be the ref encoded in the URL host,
//      and the ref embedded in the anon key, when present, must match.
//   3. The only project a suite may touch without an explicit production
//      authorisation is the designated Peekaboo verification project.
//   4. A production acceptance run is possible, but only when the operator
//      states the production ref and sets the explicit production switch.
//      There is no generic fallback that could redirect a suite to production
//      by accident.
//   5. When a suite is required to run and the target cannot be positively
//      identified, the suite throws. It never skips, because a skipped suite
//      must never be reported as a successful authenticated verification.

import { assertTestDatabase, testDatabaseMode, HOSTED_TEST_REF } from './test-database.mjs';

export const DESIGNATED_VERIFICATION_PROJECT_REF = HOSTED_TEST_REF;

export const VERIFICATION_PROJECT_KIND = 'peekaboo-verification';
export const PRODUCTION_PROJECT_KIND = 'production';
export const ISOLATED_PROJECT_KIND = 'isolated-stack';

const REQUIRED_VARIABLES = [
  'SUPABASE_TEST_URL',
  'SUPABASE_TEST_ANON_KEY',
  'SUPABASE_TEST_SERVICE_ROLE_KEY',
  'SUPABASE_TEST_PROJECT_REF',
];

/**
 * Extracts the Supabase project ref from a project URL.
 *
 * Only the canonical Supabase project host form is accepted, so a ref cannot
 * be "confirmed" by an arbitrary host that merely happens to be configured.
 */
export function projectRefFromUrl(url) {
  let hostname;
  try {
    hostname = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  const match = /^([a-z0-9]{20})\.supabase\.(?:co|in)$/.exec(hostname);
  return match ? match[1] : null;
}

/**
 * Extracts the project ref a publishable or JWT anon key belongs to, when the
 * key carries one. Keys without an embedded ref are not rejected; the URL and
 * the declared ref still have to agree.
 */
export function projectRefFromAnonKey(anonKey) {
  const parts = String(anonKey ?? '').split('.');
  if (parts.length !== 3) return null;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return typeof claims.ref === 'string' && /^[a-z0-9]{20}$/.test(claims.ref.toLowerCase())
      ? claims.ref.toLowerCase()
      : null;
  } catch {
    return null;
  }
}

/**
 * Resolves the live test target.
 *
 * @param {object} options
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {string} [options.requireVariable] Environment variable that, when
 *   set to "true", makes an unusable target a hard failure instead of a skip.
 */
export function resolveLiveTestTarget({ env = process.env, requireVariable } = {}) {
  const required = String(env[requireVariable] ?? '').trim().toLowerCase() === 'true';
  const missing = REQUIRED_VARIABLES.filter((name) => !String(env[name] ?? '').trim());

  const url = String(env.SUPABASE_TEST_URL ?? '').trim();
  const anonKey = String(env.SUPABASE_TEST_ANON_KEY ?? '').trim();
  const serviceRoleKey = String(env.SUPABASE_TEST_SERVICE_ROLE_KEY ?? '').trim();
  const declaredRef = String(env.SUPABASE_TEST_PROJECT_REF ?? '').trim().toLowerCase();

  const failure = (reason) => {
    if (!required) return { configured: false, failure: reason, missing };
    throw new Error(
      `${requireVariable}=true but the live test target cannot be positively identified: ${reason}. ` +
      'Set SUPABASE_TEST_URL, SUPABASE_TEST_ANON_KEY, SUPABASE_TEST_SERVICE_ROLE_KEY and ' +
      'SUPABASE_TEST_PROJECT_REF to the designated verification project, or state the ' +
      'production ref with SUPABASE_TEST_ALLOW_PRODUCTION=true for an authorised production run.',
    );
  };

  if (missing.length) return failure(`missing ${missing.join(', ')}`);

  // A throwaway stack on this machine. Chosen explicitly, and never a way to reach a hosted project.
  if (testDatabaseMode(env) === 'isolated') {
    assertTestDatabase(url, env);
    return { configured: true, failure: null, missing, url, anonKey, serviceRoleKey, projectRef: declaredRef, projectKind: ISOLATED_PROJECT_KIND };
  }

  const urlRef = projectRefFromUrl(url);
  if (!urlRef) return failure(`SUPABASE_TEST_URL is not a canonical Supabase project URL`);
  if (urlRef !== declaredRef) {
    return failure(`SUPABASE_TEST_URL resolves to project ${urlRef} but SUPABASE_TEST_PROJECT_REF states ${declaredRef}`);
  }

  const keyRef = projectRefFromAnonKey(anonKey);
  if (keyRef && keyRef !== declaredRef) {
    return failure(`the anon key belongs to project ${keyRef}, not ${declaredRef}`);
  }

  let projectKind = null;
  if (declaredRef === DESIGNATED_VERIFICATION_PROJECT_REF) {
    projectKind = VERIFICATION_PROJECT_KIND;
  } else {
    const productionRef = String(env.SUPABASE_TEST_PRODUCTION_PROJECT_REF ?? '').trim().toLowerCase();
    const productionAllowed = String(env.SUPABASE_TEST_ALLOW_PRODUCTION ?? '').trim().toLowerCase() === 'true';
    if (!productionAllowed) {
      return failure(
        `project ${declaredRef} is not the designated verification project ${DESIGNATED_VERIFICATION_PROJECT_REF}`,
      );
    }
    if (!productionRef) {
      return failure('a production run requires SUPABASE_TEST_PRODUCTION_PROJECT_REF to state the production project');
    }
    if (productionRef !== declaredRef) {
      return failure(`SUPABASE_TEST_PRODUCTION_PROJECT_REF states ${productionRef}, not ${declaredRef}`);
    }
    projectKind = PRODUCTION_PROJECT_KIND;
  }

  return {
    configured: true,
    failure: null,
    missing,
    url,
    anonKey,
    serviceRoleKey,
    projectRef: declaredRef,
    projectKind,
  };
}

/**
 * True when a live suite may legitimately operate on the resolved target.
 * The suites use this to decide between running and skipping.
 */
export function isLiveTargetUsable(target) {
  return Boolean(target?.configured);
}
