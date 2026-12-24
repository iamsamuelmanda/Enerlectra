import type { SupabaseClient } from '@supabase/supabase-js';
import { getMarketplaceProvider, listMarketplaceProviders } from './integrationMarketplaceCatalog.js';
import { discoverConnectedWorkspaceCapabilities, discoverWorkspaceCapabilityRegistry, type WorkspaceCapabilityRegistryEntry, type WorkspaceConnectionProjection } from './workspaceCapabilityDiscovery.js';

export type CapabilityProviderRecommendation = {
  providerKey: string;
  providerName: string;
  capabilityKey: string;
  capabilityLabel: string;
  state: 'CONNECTED_READY' | 'CONNECTION_NEEDS_ATTENTION' | 'CONNECT_EXISTING_ACCOUNT' | 'PROVIDER_SETUP_REQUIRED';
  reason: string;
  connectionId?: string;
  requiredPermission: string;
};

// These mappings describe complementary communication channels, not replacements
// for the native relationship or support workflows. Add mappings only when an
// operation has a catalogue entry and an implemented workspace projection.
const WORK_AREA_PROVIDER_MAP: Record<string, Array<{
  providerKey: string;
  capabilityKey: string;
  requiredPermission: string;
  workspaceKey: string;
  label: string;
}>> = {
  CUSTOMER_MANAGEMENT: [
    { providerKey: 'GOOGLE_WORKSPACE', capabilityKey: 'gmail_read', requiredPermission: 'communication.read', workspaceKey: 'google.gmail', label: 'Gmail message context' },
    { providerKey: 'WHATSAPP_BUSINESS', capabilityKey: 'inbound_messages', requiredPermission: 'communication.read', workspaceKey: 'whatsapp.inbox', label: 'WhatsApp inbound messages' },
  ],
  CUSTOMER_SUPPORT: [
    { providerKey: 'GOOGLE_WORKSPACE', capabilityKey: 'gmail_read', requiredPermission: 'communication.read', workspaceKey: 'google.gmail', label: 'Gmail message context' },
    { providerKey: 'WHATSAPP_BUSINESS', capabilityKey: 'inbound_messages', requiredPermission: 'communication.read', workspaceKey: 'whatsapp.inbox', label: 'WhatsApp inbound messages' },
  ],
};

/**
 * Returns only contextual provider extensions whose exact capability is
 * catalogue-available and has a registered connected-workspace binding.
 * It never turns a planned provider operation into a connect recommendation.
 */
export function recommendProvidersForWorkArea(
  capabilityKey: string,
  connections: readonly WorkspaceConnectionProjection[],
  permissions: readonly string[],
): CapabilityProviderRecommendation[] {
  const mappings = WORK_AREA_PROVIDER_MAP[capabilityKey] ?? [];
  const ready = discoverConnectedWorkspaceCapabilities(connections, permissions);
  return mappings.flatMap<CapabilityProviderRecommendation>(mapping => {
    const provider = getMarketplaceProvider(mapping.providerKey);
    const capability = provider?.capabilities.find(item => item.key === mapping.capabilityKey);
    if (!provider || provider.userFacing === false || !provider.workAreas.some(area => area.key === capabilityKey) ||
        !permissions.includes(mapping.requiredPermission) || !capability ||
        capability.availability !== 'AVAILABLE' ||
        (capability.access !== 'READ' && capability.access !== 'INBOUND')) return [];
    const matching = connections.filter(connection => connection.provider_key === mapping.providerKey);
    const available = ready.find(item => item.providerKey === mapping.providerKey &&
      item.key === mapping.workspaceKey && item.requiredPermission === mapping.requiredPermission);
    const connection = matching.find(item => item.id === available?.connectionId);
    if (connection) return [{
      providerKey: provider.providerKey,
      providerName: provider.name,
      capabilityKey: mapping.capabilityKey,
      capabilityLabel: mapping.label,
      state: 'CONNECTED_READY' as const,
      reason: 'This authorised channel is synchronised and available alongside the native work area.',
      connectionId: connection.id,
      requiredPermission: mapping.requiredPermission,
    }];
    const needsAttention = matching.find(item => item.status === 'ACTIVE' || item.status === 'CONNECTED');
    if (needsAttention) return [{
      providerKey: provider.providerKey,
      providerName: provider.name,
      capabilityKey: mapping.capabilityKey,
      capabilityLabel: mapping.label,
      state: 'CONNECTION_NEEDS_ATTENTION' as const,
      reason: 'A connection exists, but its health, read access or required provider consent is not ready.',
      connectionId: needsAttention.id,
      requiredPermission: mapping.requiredPermission,
    }];
    if (provider.availability === 'COMING_SOON') return [];
    if (provider.availability === 'SETUP_REQUIRED') return [{
      providerKey: provider.providerKey,
      providerName: provider.name,
      capabilityKey: mapping.capabilityKey,
      capabilityLabel: mapping.label,
      state: 'PROVIDER_SETUP_REQUIRED' as const,
      reason: 'Enerlectra provider configuration must be completed and verified before an organisation can connect its account.',
      requiredPermission: mapping.requiredPermission,
    }];
    return [{
      providerKey: provider.providerKey,
      providerName: provider.name,
      capabilityKey: mapping.capabilityKey,
      capabilityLabel: mapping.label,
      state: 'CONNECT_EXISTING_ACCOUNT' as const,
      reason: 'Connect an existing organisation account and grant only the required read access.',
      requiredPermission: mapping.requiredPermission,
    }];
  });
}

export function buildWorkAreaToolGuidance(
  nativeCapabilities: readonly WorkspaceCapabilityRegistryEntry[],
  connections: readonly WorkspaceConnectionProjection[],
  permissions: readonly string[],
) {
  const publicCatalogue = listMarketplaceProviders();
  return nativeCapabilities.flatMap(area => {
    if (!area.enabled || !area.authorized || area.readiness === 'NOT_AVAILABLE') return [];
    const relevant = publicCatalogue.filter(provider => provider.workAreas.some(item => item.key === area.key));
    if (!relevant.length) return [];
    const advertised = recommendProvidersForWorkArea(area.key, connections, permissions);
    const ready = advertised.filter(item => item.state === 'CONNECTED_READY');
    const planned = relevant.filter(provider => provider.availability === 'COMING_SOON').map(provider => ({
      providerKey: provider.providerKey, providerName: provider.name, status: 'PLANNED_NOT_CONNECTED' as const,
      intendedUse: provider.description, boundary: provider.productBoundary,
    }));
    const blockers = advertised.filter(item => item.state !== 'CONNECTED_READY').map(({ providerKey, providerName, state, reason }) => ({
      providerKey, providerName, state, reason,
    }));
    return [{
      capabilityKey: area.key, capabilityLabel: area.label,
      ready: ready.map(({ providerKey, providerName, capabilityKey, capabilityLabel, connectionId, reason }) => ({
        providerKey, providerName, operationKey: capabilityKey, operationLabel: capabilityLabel, connectionId, reason,
      })),
      blockers, planned,
      ...(!ready.length ? { missingReason: advertised.length ? 'No matching tool is connected and authorised for this operation.'
        : 'No registered ready operation is available to you for this work area. Planned tools cannot be used yet.' } : {}),
    }];
  });
}

const TOOL_GUIDANCE_RULE = 'For the requested work, recommend only the exact operation under ready in its native work area. If none is ready, explain the relevant blocker. Planned tools are context only: do not claim they are connected or offer to operate them. Tool guidance does not grant consent, write or execution authority.';

export async function loadConversationToolGuidance(
  db: SupabaseClient,
  organizationId: string,
  enabledCapabilities: readonly string[],
  permissions: readonly string[],
) {
  const native = discoverWorkspaceCapabilityRegistry(enabledCapabilities, [], permissions).nativeCapabilities;
  const eligible = native.filter(area => area.enabled && area.authorized && area.readiness !== 'NOT_AVAILABLE');
  if (!eligible.length) return { rule: TOOL_GUIDANCE_RULE, status: 'NO_VISIBLE_WORK_AREAS' as const, workAreas: [] };
  // Planned listings never trigger connector calls or external lookups.
  const needsConnectionCheck = eligible.some(area => (WORK_AREA_PROVIDER_MAP[area.key] ?? []).some(mapping =>
    permissions.includes(mapping.requiredPermission)));
  if (!needsConnectionCheck) return {
    rule: TOOL_GUIDANCE_RULE,
    status: 'CHECKED' as const,
    workAreas: buildWorkAreaToolGuidance(eligible, [], permissions),
  };
  const { data, error } = await db.from('integration_connections')
    .select('id,provider_key,connector_key,display_name,status,sync_status,last_sync_at,access_scopes,configuration,credential_ciphertext')
    .eq('organization_id', organizationId)
    .in('status', ['ACTIVE', 'CONNECTED'])
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) return {
    rule: TOOL_GUIDANCE_RULE,
    status: 'UNAVAILABLE' as const,
    workAreas: [],
    reason: 'Connection readiness could not be checked. Do not assume tools are disconnected or ready.',
  };
  return {
    rule: TOOL_GUIDANCE_RULE,
    status: 'CHECKED' as const,
    workAreas: buildWorkAreaToolGuidance(eligible, (data ?? []) as WorkspaceConnectionProjection[], permissions),
  };
}
