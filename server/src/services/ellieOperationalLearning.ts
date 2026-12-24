import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Ellie's own cycle (migrations 246 and 247): learn patterns from each business's records,
 * watch its pulse, and raise proposed work. Each business is looked at no more than hourly;
 * results stay in the database. ELLIE_OPERATIONAL_LEARNING_DISABLED=true stops it.
 */
export async function runEllieOperationalLearning(serviceDb: SupabaseClient, options: { limit?: number; onError?: (error: unknown) => void } = {}): Promise<number> {
  if (process.env.ELLIE_OPERATIONAL_LEARNING_DISABLED === 'true') return 0;
  try {
    const { data, error } = await serviceDb.rpc('ellie_learn_from_operations', { p_limit: Math.min(Math.max(options.limit ?? 5, 1), 20) });
    if (error) { options.onError?.(new Error('ELLIE_OPERATIONAL_LEARNING_FAILED')); return 0; }
    return Array.isArray(data) ? data.length : 0;
  } catch (error) {
    options.onError?.(error);
    return 0;
  }
}

export function startEllieOperationalLearning(serviceDb: SupabaseClient, options: { intervalMs?: number; onError?: (error: unknown) => void } = {}) {
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    void runEllieOperationalLearning(serviceDb, { onError: options.onError }).finally(() => { running = false; });
  };
  const first = setTimeout(tick, 60_000);
  const timer = setInterval(tick, options.intervalMs ?? 5 * 60_000);
  return () => { clearTimeout(first); clearInterval(timer); };
}
