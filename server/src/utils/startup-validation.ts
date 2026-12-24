/**
 * Optional startup diagnostics for the canonical Enerlectra Supabase boundary.
 * This module is not a second database client or a substitute for request-scoped
 * authorization. It performs only a read-only reachability check.
 */
import { createClient } from '@supabase/supabase-js';
import pino from 'pino';

const logger = pino({ level: process.env.LOG_LEVEL || 'info' });

export interface StartupCheckResult {
  success: boolean;
  checks: Array<{ name: string; status: 'pass' | 'fail' | 'warn'; message?: string }>;
}

export async function runStartupChecks(): Promise<StartupCheckResult> {
  const checks: StartupCheckResult['checks'] = [];
  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !anonKey || !serviceRoleKey) {
    checks.push({
      name: 'Canonical Supabase configuration',
      status: 'fail',
      message: 'SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are required.',
    });
    return { success: false, checks };
  }

  try {
    const client = createClient(url, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { error } = await client.from('organizations').select('id').limit(1);
    if (error) {
      checks.push({ name: 'Canonical Supabase reachability', status: 'fail', message: error.message });
    } else {
      checks.push({ name: 'Canonical Supabase reachability', status: 'pass' });
    }
  } catch (error) {
    checks.push({
      name: 'Canonical Supabase reachability',
      status: 'fail',
      message: error instanceof Error ? error.message : 'Unknown Supabase connection error',
    });
  }

  checks.push({
    name: 'Optional Lenco payment capability',
    status: process.env.LENCO_SECRET_KEY && process.env.LENCO_ACCOUNT_ID ? 'pass' : 'warn',
    message: process.env.LENCO_SECRET_KEY && process.env.LENCO_ACCOUNT_ID
      ? undefined
      : 'Lenco credentials are not configured; payment-provider operations remain unavailable.',
  });

  const success = checks.every((check) => check.status !== 'fail');
  for (const check of checks) {
    if (check.status === 'pass') logger.info({ check: check.name }, 'Startup check passed');
    else if (check.status === 'warn') logger.warn({ check: check.name, message: check.message }, 'Startup check warning');
    else logger.error({ check: check.name, message: check.message }, 'Startup check failed');
  }
  return { success, checks };
}

export async function assertStartupChecks(): Promise<void> {
  const result = await runStartupChecks();
  if (!result.success) throw new Error('Startup checks failed. Resolve the canonical Supabase configuration or connectivity issue.');
}
