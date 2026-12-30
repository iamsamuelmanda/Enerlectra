// Which database the signed-in tests may write to. There are exactly two, and the choice is explicit:
//
//   SUPABASE_TEST_MODE unset or "hosted"  the shared hosted verification project (Peekaboo), nothing else
//   SUPABASE_TEST_MODE "isolated"         a throwaway stack on this machine, nothing else
//
// Isolated mode never accepts a hosted address or a hosted project's keys, and hosted mode never accepts a
// local address. Anything unclear throws: a destructive suite must not guess which database it is pointed at.
export const HOSTED_TEST_REF = 'nbtsjtemfvnrnohmbzie';
export const HOSTED_TEST_ORIGIN = 'https://' + HOSTED_TEST_REF + '.supabase.co';
export const ISOLATED_TEST_REF = 'isolated-test-stack';
export const ISOLATED_TEST_ORIGIN = 'http://127.0.0.1:54321';

export function testDatabaseMode(env = process.env) {
  const mode = env.SUPABASE_TEST_MODE ?? '';
  if (mode === '' || mode === 'hosted') return 'hosted';
  if (mode === 'isolated') return 'isolated';
  throw new Error('SUPABASE_TEST_MODE must be "hosted" or "isolated".');
}

function claimsOf(key) {
  const parts = String(key ?? '').split('.');
  if (parts.length !== 3) return null;
  try { return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { return null; }
}

// Returns the mode, or throws without revealing any key.
export function assertTestDatabase(url, env = process.env) {
  const mode = testDatabaseMode(env);
  const [origin, ref] = mode === 'isolated'
    ? [ISOLATED_TEST_ORIGIN, ISOLATED_TEST_REF] : [HOSTED_TEST_ORIGIN, HOSTED_TEST_REF];
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('The test database address is missing or not an address.'); }
  if (parsed.origin !== origin || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') {
    throw new Error('In ' + mode + ' mode the signed-in tests may only use ' + origin + '.');
  }
  const declared = env.SUPABASE_TEST_PROJECT_REF;
  if (declared ? declared !== ref : mode === 'isolated') {
    throw new Error('In ' + mode + ' mode SUPABASE_TEST_PROJECT_REF must be ' + ref + '.');
  }
  if (mode === 'isolated') {
    for (const name of ['SUPABASE_URL', 'SUPABASE_TEST_URL', 'VITE_SUPABASE_URL']) {
      if (env[name] && new URL(env[name]).origin !== origin) throw new Error('In isolated mode ' + name + ' may not name another database.');
    }
    // A hosted project's signed keys carry its project ref; a local stack's never do.
    for (const name of ['SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_TEST_ANON_KEY', 'SUPABASE_TEST_SERVICE_ROLE_KEY']) {
      if (claimsOf(env[name])?.ref) throw new Error('In isolated mode ' + name + ' may not belong to a hosted project.');
    }
    for (const name of ['SUPABASE_ACCESS_TOKEN', 'SUPABASE_TEST_ALLOW_PRODUCTION', 'SUPABASE_TEST_PRODUCTION_PROJECT_REF']) {
      if (env[name]) throw new Error('Isolated mode does not accept ' + name + '.');
    }
  }
  return mode;
}
