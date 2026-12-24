import type { SupabaseClient } from '@supabase/supabase-js';

// "Paid but no token" (migration 252): every few minutes, open a support case for each
// recent PAYGo payment that still has no sent token after the deadline. Resolving is
// done by the database when the token is recorded.
export const DEFAULT_TOKEN_DEADLINE_MINUTES = 15;

export async function runPaygoTokenWatch(db: SupabaseClient, env: NodeJS.ProcessEnv = process.env) {
  const configured = Number(env.PAYGO_TOKEN_DEADLINE_MINUTES ?? DEFAULT_TOKEN_DEADLINE_MINUTES);
  const minutes = Number.isInteger(configured) && configured >= 1 && configured <= 1440 ? configured : DEFAULT_TOKEN_DEADLINE_MINUTES;
  const { data, error } = await db.rpc('paygo_watch_unserved_payments', { p_minutes: minutes });
  if (error) throw new Error('PAYGO_TOKEN_WATCH_FAILED');
  return { opened: typeof data === 'number' ? data : 0, minutes };
}

export function startPaygoTokenWatch(db: SupabaseClient, onError: (error: unknown) => void, env: NodeJS.ProcessEnv = process.env) {
  if (env.PAYGO_TOKEN_WATCH_DISABLED === 'true') return () => undefined;
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    void runPaygoTokenWatch(db, env).catch(onError).finally(() => { running = false; });
  };
  const first = setTimeout(tick, 45_000), every = setInterval(tick, 2 * 60_000);
  first.unref?.(); every.unref?.();
  return () => { clearTimeout(first); clearInterval(every); };
}
