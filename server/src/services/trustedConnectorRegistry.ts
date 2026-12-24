import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';

export type TrustedConnector = {
  organizationId: string;
  connectorKey: string;
  providerKey: string;
  connectionId: string;
  configuration: Record<string, unknown>;
  fieldMappings: Record<string, string>;
  accessScopes: { read: boolean; proposed_write: boolean; execute: boolean };
};

function digestCredential(credential: string): string {
  if (typeof credential !== 'string' || credential.length < 32 || credential.length > 512) {
    throw new Error('INVALID_CONNECTOR_CREDENTIAL');
  }
  return createHash('sha256').update(credential, 'utf8').digest('hex');
}

/**
 * Resolve tenant identity only from a credential digest stored in the
 * server-only connection registry. Never accept organizationId from a webhook.
 */
export async function resolveTrustedConnector(
  serviceDb: SupabaseClient,
  credential: string,
): Promise<TrustedConnector> {
  const credentialDigest = digestCredential(credential);
  const { data, error } = await serviceDb
    .from('integration_connections')
    .select('id,organization_id,connector_key,provider_key,configuration,field_mappings,access_scopes,status')
    .eq('credential_digest', credentialDigest)
    .eq('status', 'ACTIVE')
    .maybeSingle();

  if (error || !data || data.status !== 'ACTIVE') {
    throw new Error('CONNECTOR_AUTHENTICATION_FAILED');
  }

  return {
    connectionId: data.id,
    organizationId: data.organization_id,
    connectorKey: data.connector_key,
    providerKey: data.provider_key,
    configuration: data.configuration ?? {},
    fieldMappings: data.field_mappings ?? {},
    accessScopes: data.access_scopes ?? { read: false, proposed_write: false, execute: false },
  };
}
