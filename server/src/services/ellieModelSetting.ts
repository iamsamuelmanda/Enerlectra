import type { SupabaseClient } from '@supabase/supabase-js';

// Ellie's platform-wide model choice (migration 248). When the stored setting is enabled,
// conversations use that provider and model with the credentials already in the server's
// environment. Otherwise the environment decides, exactly as before.
const MODEL_ENV: Record<string, string> = { cloudflare: 'PLATFORM_ELLIE_CLOUDFLARE_MODEL' };
let cached: { at: number; env: NodeJS.ProcessEnv | undefined } | null = null;

export function inferenceEnvFor(provider: string, model: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...base, PLATFORM_ELLIE_INFERENCE_PROVIDER: provider, [MODEL_ENV[provider] ?? 'PLATFORM_ELLIE_MODEL']: model };
}

export async function ellieInferenceEnv(db: SupabaseClient, now = Date.now()): Promise<NodeJS.ProcessEnv | undefined> {
  if (cached && now - cached.at < 60_000) return cached.env;
  let env: NodeJS.ProcessEnv | undefined;
  try {
    const { data, error } = await db.from('platform_ellie_model').select('enabled,provider,model').eq('id', true).maybeSingle();
    if (!error && data?.enabled && typeof data.provider === 'string' && typeof data.model === 'string') env = inferenceEnvFor(data.provider, data.model);
  } catch { env = undefined; }
  cached = { at: now, env };
  return env;
}

export function resetEllieInferenceEnvCache() { cached = null; }
