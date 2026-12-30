import type { SupabaseClient } from '@supabase/supabase-js';
import {googleSafeInferenceEnv} from 'enerlectra-core/ai/inference-adapter.js';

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

/**
 * A Google connector can have retained source evidence and derived conversation
 * history even after revocation. Keep every model request for such a tenant
 * on the approved direct Workers AI inference route, never the model council
 * or an operator-supplied proxy. Unknown connection coverage fails restrictive.
 * This is a provider boundary, not an OAuth grant or a permission expansion.
 */
export async function tenantEllieInferenceEnv(db:SupabaseClient, organizationId:string, base?:NodeJS.ProcessEnv):Promise<NodeJS.ProcessEnv>{
  const selected=base??await ellieInferenceEnv(db)??process.env;
  let googleDataMayExist=true;
  try{
    const {data,error}=await db.from('integration_connections').select('id')
      .eq('organization_id',organizationId).eq('provider_key','GOOGLE_WORKSPACE').limit(1);
    googleDataMayExist=Boolean(error)||!Array.isArray(data)||data.length>0;
  }catch{/* Unknown provenance: do not route to an unreviewed processor. */}
  if(!googleDataMayExist)return selected;
  return googleSafeInferenceEnv(selected);
}
