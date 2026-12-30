import { microsoft365Enabled, MICROSOFT_TOOLS, MS_PROVIDER, hasMsScope, msScopes, msRecord, MS_NOTICE } from './microsoft365.js';
import { googleSignInNeeded } from './googleSignIn.js';
import {gmailSender} from './gmailOutbound.js';
import {GOOGLE_SHEETS_READ_SCOPE,sheetsSelection,succeededSheetsSelection} from './googleSheetsRange.js';
import { NATIVE_RECORD_DOMAINS } from './nativeRecordDomains.js';
import { getMarketplaceProvider } from './integrationMarketplaceCatalog.js';
import { getOrganizationCapabilityActivation } from './organizationCapabilityRegistry.js';

export type WorkspaceCapability = {
  key: string;
  label: string;
  providerKey: string;
  connectionId: string;
  connectionName: string;
  rendererKey: 'connected-records';
  resourceKeys: string[];
  access: 'READ';
  canReply?: boolean;
  signInNeeded?: boolean;
  savedOnly?: boolean;
  requiredPermission: string;
  lastSyncAt: string | null;
};

export type WorkspaceConnectionProjection = {
  id: string;
  organization_id?: string;
  provider_key: string;
  connector_key: string;
  display_name: string | null;
  status: string;
  sync_status: string | null;
  last_sync_at: string | null;
  last_error_code?: string | null;
  has_saved_gmail?: boolean;
  access_scopes: { read?: boolean } | null;
  credential_ciphertext: string | null;
  configuration: Record<string, unknown> | null;
};

export type WorkspaceConnectionStatus = {
  connectionId: string;
  connectorKey: string;
  providerKey: string;
  displayName: string;
  status: string;
  syncStatus: string | null;
  signInNeeded?: boolean;
  readiness: 'AVAILABLE' | 'PARTIAL' | 'NOT_AVAILABLE';
  grantedRead: boolean;
  availableCapabilityKeys: string[];
  missingRequirements: string[];
  lastSyncAt: string | null;
};

const WORKSPACE_BINDINGS = [
  { providerKey: 'GOOGLE_WORKSPACE', catalogueKey: 'gmail_read', workspaceKey: 'google.gmail', resourceKeys: ['gmail_messages'], requiredPermission: 'communication.read', requiredScopes: ['https://www.googleapis.com/auth/gmail.readonly'] },
  { providerKey: 'GOOGLE_WORKSPACE', catalogueKey: 'drive_file_access', workspaceKey: 'google.drive', resourceKeys: ['google_drive_files'], requiredPermission: 'organization.read', requiredScopes: ['https://www.googleapis.com/auth/drive.file', 'https://www.googleapis.com/auth/drive', 'https://www.googleapis.com/auth/drive.readonly'] },
  { providerKey: 'GOOGLE_WORKSPACE', catalogueKey: 'sheets_read', workspaceKey: 'google.sheets', resourceKeys: ['google_sheets'], requiredPermission: 'organization.read', requiredScopes: [GOOGLE_SHEETS_READ_SCOPE] },
  { providerKey: 'WHATSAPP_BUSINESS', catalogueKey: 'inbound_messages', workspaceKey: 'whatsapp.inbox', resourceKeys: ['whatsapp_messages'], requiredPermission: 'communication.read', requiredScopes: ['whatsapp_business_messaging'] },
] as const;

// ACTIVE is a lifecycle state, not evidence that provider sign-in completed.
export function providerAuthorizationMissing(connection: { provider_key: string; credential_ciphertext?: string | null }): boolean {
  return ['GOOGLE_WORKSPACE', 'WHATSAPP_BUSINESS', 'AFRICAS_TALKING_SMS', 'PHONE_SMS_GATEWAY', 'PAWAPAY_MOBILE_MONEY', MS_PROVIDER].includes(connection.provider_key) &&
    (typeof connection.credential_ciphertext !== 'string' || connection.credential_ciphertext.trim() === '');
}

function grantedScopes(configuration: Record<string, unknown> | null): Set<string> {
  const value = configuration?.granted_provider_scopes;
  return new Set(Array.isArray(value) ? value.filter((scope): scope is string => typeof scope === 'string') : []);
}

const RECOVERABLE_GMAIL_SYNC_ERRORS = new Set([
  'CONNECTOR_SYNC_PAGE_BUDGET_EXCEEDED', 'PROVIDER_UNAVAILABLE', 'RATE_LIMITED',
  'NETWORK_ERROR', 'UPSTREAM_TIMEOUT',
]);

export function canCheckSavedGmail(connection: WorkspaceConnectionProjection): boolean {
  return connection.provider_key === 'GOOGLE_WORKSPACE' && connection.status === 'ACTIVE' &&
    connection.access_scopes?.read === true &&
    !providerAuthorizationMissing(connection) &&
    grantedScopes(connection.configuration).has('https://www.googleapis.com/auth/gmail.readonly') &&
    (googleSignInNeeded(connection) || (connection.sync_status === 'DEGRADED' && RECOVERABLE_GMAIL_SYNC_ERRORS.has(connection.last_error_code ?? '')));
}

/** Live provider capabilities require healthy sync, except explicit saved Gmail reads. */
function isWorkspaceConnectionReady(connection: WorkspaceConnectionProjection): boolean {
  return connection.status === 'ACTIVE' && !providerAuthorizationMissing(connection) &&
    (connection.sync_status === 'HEALTHY') &&
    connection.access_scopes?.read === true;
}

/** Projects marketplace capabilities only when catalogue, adapter, connection, consent and actor agree. */
export function discoverConnectedWorkspaceCapabilities(
  connections: readonly WorkspaceConnectionProjection[],
  permissions: readonly string[],
): WorkspaceCapability[] {
  const granted = new Set(permissions);
  const result: WorkspaceCapability[] = [];
  for (const connection of connections) {
    if (connection.status !== 'ACTIVE' || providerAuthorizationMissing(connection) || connection.access_scopes?.read !== true) continue;
    const scopes = grantedScopes(connection.configuration);
    const provider = getMarketplaceProvider(connection.provider_key, connection.organization_id);
    if (!provider) continue;
    // Microsoft is a live, bounded Graph reader rather than an imported-record adapter.
    // It never enters the generic record reader nor Ellie merely because the connection exists.
    if (connection.provider_key === MS_PROVIDER && microsoft365Enabled(connection.organization_id) &&
        connection.sync_status === 'HEALTHY' && msRecord(connection.configuration?.provider_identity).subject &&
        msRecord(connection.configuration?.microsoft_data_use_consent).version === MS_NOTICE) {
      for (const tool of MICROSOFT_TOOLS) {
        if (!granted.has(tool.permission) || !hasMsScope(msScopes(connection.configuration?.granted_provider_scopes), tool.scope)) continue;
        result.push({key:tool.key,label:tool.label,providerKey:MS_PROVIDER,connectionId:connection.id,
          connectionName:connection.display_name||'Microsoft 365',rendererKey:'connected-records',resourceKeys:[tool.resource],
          access:'READ',requiredPermission:tool.permission,lastSyncAt:null});
      }
    }
    for (const binding of WORKSPACE_BINDINGS) {
      if (binding.providerKey !== connection.provider_key || !granted.has(binding.requiredPermission)) continue;
      const sheets = binding.catalogueKey==='sheets_read' ? succeededSheetsSelection(connection.configuration) : null;
      const savedOnly = binding.workspaceKey === 'google.gmail' &&
        connection.has_saved_gmail === true && canCheckSavedGmail(connection);
      if (binding.catalogueKey==='sheets_read' ? !sheets : !savedOnly && !isWorkspaceConnectionReady(connection)) continue;
      const catalogueCapability = provider.capabilities.find(item => item.key === binding.catalogueKey);
      if (!catalogueCapability || catalogueCapability.availability !== 'AVAILABLE') continue;
      if (catalogueCapability.access !== 'READ' && catalogueCapability.access !== 'INBOUND') continue;
      if (!binding.requiredScopes.some(scope => scopes.has(scope)) || (binding.catalogueKey==='sheets_read' && !sheetsSelection(connection.configuration))) continue;
      result.push({
        key: binding.workspaceKey,
        label: catalogueCapability.label,
        providerKey: connection.provider_key,
        connectionId: connection.id,
        connectionName: connection.display_name || connection.provider_key,
        rendererKey: 'connected-records',
        resourceKeys: [...binding.resourceKeys],
        access: 'READ',
        ...(savedOnly ? { savedOnly: true } : {}),
        ...(googleSignInNeeded(connection) ? { signInNeeded: true } : {}),
        ...(binding.workspaceKey === 'whatsapp.inbox' ? {
          canReply: granted.has('communication.send') &&
            typeof connection.configuration?.phone_number_id === 'string' &&
            connection.configuration.phone_number_id.trim().length > 0,
        } : {}),
         ...(binding.workspaceKey === 'google.gmail' ? {canReply:granted.has('communication.send') && !googleSignInNeeded(connection) && Boolean(gmailSender(connection.configuration,connection.organization_id??''))} : {}),
        requiredPermission: binding.requiredPermission,
        lastSyncAt: sheets?.lastSyncAt ?? connection.last_sync_at,
      });
    }
  }
  return result;
}


export type WorkspaceCapabilityRegistryEntry = {
  key: string;
  kind: 'NATIVE' | 'CONNECTED';
  label: string;
  enabled: boolean;
  readiness: 'AVAILABLE' | 'PARTIAL' | 'NOT_AVAILABLE';
  access: 'INTERNAL' | 'READ' | 'RESTRICTED';
  authorized: boolean;
  requiredPermission: string;
  supportedWorkflows: string[];
  missingWorkflows: string[];
  explanation: string;
  rendererKey: 'native-workspace' | 'connected-records';
  routeKey?: string;
  providerKey?: string;
  connectionId?: string;
  connectionName?: string;
  resourceKeys?: string[];
  lastSyncAt?: string | null;
  savedOnly?: boolean;
  signInNeeded?: boolean;
  sheetsPicker?: boolean;
};

const NATIVE_CAPABILITY_PERMISSIONS: Record<string, string> = {
  ...Object.fromEntries(Object.entries(NATIVE_RECORD_DOMAINS).map(([key, domain]) => [key, domain.read])),
  COLLECTIONS: 'payments.manage',
  STOCK: 'stock.read',
  PAYGO: 'paygo.read',
  SALES: 'sales.read',
};

const NATIVE_CAPABILITY_LABELS: Record<string, string> = {
  CUSTOMER_MANAGEMENT: 'Customers',
  SITE_MANAGEMENT: 'Sites and equipment',
  INSTALLATION: 'Installations',
  COMMISSIONING: 'Commissioning',
  WARRANTY: 'Warranty',
  MAINTENANCE: 'Maintenance',
  FIELD_SERVICE: 'Service & repair jobs',
  PAYMENT_RECONCILIATION: 'Payment reconciliation',
  COLLECTIONS: 'Payment follow-ups',
  CUSTOMER_SUPPORT: 'Customer support',
  REMOTE_SERVICE: 'Remote service',
  MONITORING: 'Monitoring',
  CONTRACT_MANAGEMENT: 'Contracts',
  PORTFOLIO_REPORTING: 'Reports',
  STOCK: 'Stock',
  PAYGO: 'Pay-as-you-go accounts',
  SALES: 'Quotes and invoices',
};

const NATIVE_CAPABILITY_ROUTE = '/workspace/capabilities';

/**
 * One tenant-scoped inventory for native Enerlectra operations and connected
 * provider operations. It preserves the distinction between configuration,
 * implementation readiness, connection state and actor permission.
 */
export function discoverWorkspaceCapabilityRegistry(
  enabledCapabilities: readonly string[],
  connections: readonly WorkspaceConnectionProjection[],
  permissions: readonly string[],
): {
  entries: WorkspaceCapabilityRegistryEntry[];
  nativeCapabilities: WorkspaceCapabilityRegistryEntry[];
  connectedCapabilities: WorkspaceCapability[];
  connections: WorkspaceConnectionStatus[];
  connectionsVisible: boolean;
} {
  const granted = new Set(permissions);
  const enabled = new Set(enabledCapabilities);
  const connectionsVisible = granted.has('organization.read') || granted.has('communication.read');
  const nativeCapabilities = getOrganizationCapabilityActivation(enabledCapabilities)
    .map(capability => {
      const requiredPermission = NATIVE_CAPABILITY_PERMISSIONS[capability.key] ?? 'organization.read';
      const authorized = granted.has(requiredPermission) || (capability.key === 'CUSTOMER_MANAGEMENT' && granted.has('relationship.read'));
      return {
        key: capability.key,
        kind: 'NATIVE' as const,
        label: NATIVE_CAPABILITY_LABELS[capability.key] ?? capability.key.toLowerCase().replaceAll('_', ' ').replace(/\b\w/g, letter => letter.toUpperCase()),
        enabled: enabled.has(capability.key),
        readiness: capability.state,
        access: (authorized ? 'INTERNAL' : 'RESTRICTED') as 'INTERNAL' | 'RESTRICTED',
        authorized,
        requiredPermission,
        supportedWorkflows: [...capability.supportedWorkflows],
        missingWorkflows: [...capability.missingWorkflows],
        explanation: capability.explanation,
        rendererKey: 'native-workspace' as const,
        routeKey: NATIVE_CAPABILITY_ROUTE,
      };
    });
  const connectedCapabilities = discoverConnectedWorkspaceCapabilities(connections, permissions);
  const connectedEntries: WorkspaceCapabilityRegistryEntry[] = connectedCapabilities.map(capability => {
    const connection = connections.find(item => item.id === capability.connectionId);
    return {
      key: capability.key,
      kind: 'CONNECTED',
      label: capability.label,
      enabled: true,
      readiness: capability.savedOnly ? 'PARTIAL' : 'AVAILABLE',
      ...(capability.savedOnly ? { savedOnly: true } : {}),
      ...(capability.signInNeeded ? { signInNeeded: true } : {}),
      access: 'READ',
      authorized: true,
      requiredPermission: capability.requiredPermission,
      supportedWorkflows: [...capability.resourceKeys],
      missingWorkflows: capability.savedOnly ? ['PROVIDER_SYNC_NOT_HEALTHY'] : [],
      explanation: capability.savedOnly ? 'Saved Gmail messages can be read. The latest synchronization did not finish.' : 'Available through an active provider connection with granted read scope and actor permission.',
      rendererKey: 'connected-records',
      providerKey: capability.providerKey,
      connectionId: capability.connectionId,
      connectionName: capability.connectionName,
      resourceKeys: [...capability.resourceKeys],
      lastSyncAt: capability.lastSyncAt,
    };
  });
  // Keep authorised capabilities visible as PARTIAL when their provider sync is degraded,
  // without granting access to records, except for the explicit saved Gmail reader above.
  const partialConnectedEntries: WorkspaceCapabilityRegistryEntry[] = connections.flatMap(connection => {
    const syncHealthy = connection.sync_status === 'HEALTHY';
    if (connection.status !== 'ACTIVE' || providerAuthorizationMissing(connection) || connection.access_scopes?.read !== true) return [];
    const provider = getMarketplaceProvider(connection.provider_key, connection.organization_id);
    if (!provider) return [];
    const scopes = grantedScopes(connection.configuration);
    return WORKSPACE_BINDINGS.flatMap(binding => {
      if (binding.providerKey !== connection.provider_key || !granted.has(binding.requiredPermission)) return [];
      if (!binding.requiredScopes.some(scope => scopes.has(scope))) return [];
      const sheetsRange = binding.catalogueKey === 'sheets_read' ? sheetsSelection(connection.configuration) : null;
      // No new manual range setup. Legacy saved spreadsheets remain readable.
      if (binding.catalogueKey==='sheets_read' && !sheetsRange) return [];
      if (binding.catalogueKey==='sheets_read' ? succeededSheetsSelection(connection.configuration) : syncHealthy) return [];
      if (connectedCapabilities.some(capability => capability.connectionId === connection.id && capability.key === binding.workspaceKey)) return [];
      const catalogueCapability = provider.capabilities.find(item => item.key === binding.catalogueKey);
      if (!catalogueCapability || catalogueCapability.availability !== 'AVAILABLE' ||
          (catalogueCapability.access !== 'READ' && catalogueCapability.access !== 'INBOUND')) return [];
      return [{
        key: binding.workspaceKey,
        kind: 'CONNECTED' as const,
        label: catalogueCapability.label,
        enabled: true,
        readiness: 'PARTIAL' as const,
        access: 'READ' as const,
        authorized: true,
        requiredPermission: binding.requiredPermission,
        supportedWorkflows: [...binding.resourceKeys],
        missingWorkflows: [binding.catalogueKey === 'sheets_read'
          ? (sheetsRange ? 'SHEETS_RANGE_NOT_SYNCHRONIZED' : 'SHEETS_RANGE_NOT_CONFIGURED')
          : 'PROVIDER_SYNC_NOT_HEALTHY'],
        explanation: binding.catalogueKey === 'sheets_read'
          ? (sheetsRange ? 'The selected range has not been imported yet.' : 'Read-only consent was granted. Select a range before importing.')
          : 'The connection and read consent are valid, but provider synchronization is not ready.',
        rendererKey: 'connected-records' as const,
        providerKey: connection.provider_key,
        connectionId: connection.id,
        connectionName: connection.display_name || connection.provider_key,
        resourceKeys: [...binding.resourceKeys],
        lastSyncAt: connection.last_sync_at,
      }];
    });
  });
  const connectionInventory: WorkspaceConnectionStatus[] = connectionsVisible ? connections.map(connection => {
    const availableCapabilityKeys = connectedCapabilities
      .filter(capability => capability.connectionId === connection.id)
      .map(capability => capability.key);
    const active = connection.status === 'ACTIVE';
    const syncHealthy = connection.sync_status === 'HEALTHY';
    const grantedRead = connection.access_scopes?.read === true;
    const missingRequirements: string[] = [];
    const authorizationMissing = providerAuthorizationMissing(connection);
    if (!active) missingRequirements.push('CONNECTION_NOT_ACTIVE');
    if (authorizationMissing) missingRequirements.push('PROVIDER_AUTHORIZATION_REQUIRED');
    if (!syncHealthy) missingRequirements.push('SYNC_NOT_HEALTHY');
    if (!grantedRead) missingRequirements.push('READ_SCOPE_NOT_GRANTED');
    // Payment accounts and SMS senders do their job inside Payments and Messages. They have no
    // screen of their own, so having nothing to open is not a fault.
    const opensOwnTool = connection.provider_key === MS_PROVIDER || WORKSPACE_BINDINGS.some(binding => binding.providerKey === connection.provider_key);
    if (opensOwnTool && active && syncHealthy && grantedRead && availableCapabilityKeys.length === 0) {
      missingRequirements.push('NO_CATALOGUE_CAPABILITY_AVAILABLE_FOR_CURRENT_SCOPES_AND_PERMISSIONS');
    }
    const readiness = !active ? 'NOT_AVAILABLE' as const
      : (authorizationMissing || !syncHealthy || !grantedRead) ? 'PARTIAL' as const
      : availableCapabilityKeys.length || !opensOwnTool ? 'AVAILABLE' as const : 'NOT_AVAILABLE' as const;
    return {
      connectionId: connection.id,
      connectorKey: connection.connector_key,
      providerKey: connection.provider_key,
      displayName: connection.display_name || connection.provider_key,
      status: connection.status,
      syncStatus: connection.sync_status,
      readiness,
      ...(googleSignInNeeded(connection) ? { signInNeeded: true } : {}),
      grantedRead,
      availableCapabilityKeys,
      missingRequirements,
      lastSyncAt: connection.last_sync_at,
    };
  }) : [];
  return {
    entries: [...nativeCapabilities, ...connectedEntries, ...partialConnectedEntries],
    nativeCapabilities,
    connectedCapabilities,
    connections: connectionInventory,
    connectionsVisible,
  };
}
