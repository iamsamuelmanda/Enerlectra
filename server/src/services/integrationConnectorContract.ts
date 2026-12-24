import type { CanonicalEntityType } from './integrationIdentityResolution.js';

/**
 * Authentication is a provider-specific strategy behind a shared connection
 * lifecycle. These values are intentionally not interchangeable: adapters
 * must implement only the strategies the provider officially supports.
 */
export const CONNECTOR_AUTH_STRATEGIES = [
  'OAUTH2',
  'API_KEY',
  'CLIENT_CERTIFICATE',
  'SERVICE_ACCOUNT',
  'SIGNED_WEBHOOK',
  'FILE_IMPORT',
  'MANUAL_LINK',
  'CUSTOM',
] as const;
export type ConnectorAuthStrategy = typeof CONNECTOR_AUTH_STRATEGIES[number];

export const CONNECTION_STATES = [
  'PENDING_AUTH',
  'CONNECTED',
  'REAUTHORIZATION_REQUIRED',
  'DEGRADED',
  'SUSPENDED',
  'REVOKED',
  'DISCONNECTED',
] as const;
export type ConnectionState = typeof CONNECTION_STATES[number];

/** Capability readiness is independent of the parent connection state. */
export const CAPABILITY_STATES = [
  'AVAILABLE',
  'CONSENT_REQUIRED',
  'SETUP_REQUIRED',
  'VERIFICATION_REQUIRED',
  'DEGRADED',
  'UNAVAILABLE',
  'PLANNED',
] as const;
export type CapabilityState = typeof CAPABILITY_STATES[number];

export type CapabilityAccess = 'READ' | 'WRITE' | 'INBOUND' | 'IMPORT' | 'LINK';
export type CapabilityVerification = {
  state: 'NOT_VERIFIED' | 'VERIFYING' | 'OPERATIONAL' | 'FAILED' | 'NOT_APPLICABLE';
  checkedAt?: string;
  evidenceCode?: string;
  /** Human-readable, non-secret explanation suitable for the Connections UI. */
  explanation?: string;
};

export type ConnectorAuthState =
  | { status: 'CONNECTED'; credentialRef: string; grantedScopes: string[]; expiresAt?: string; providerIdentity?: { subject: string; email?: string; emailVerified?: boolean } }
  | { status: 'EXPIRED' | 'REVOKED' | 'INSUFFICIENT_SCOPE'; reasonCode: string };
export type ConnectorResource = { key: string; entityType: CanonicalEntityType | 'UNKNOWN'; supportsIncrementalRead: boolean; configuredRange?: unknown; rangeRevision?: string; syncRunId?: string };
export type ConnectorPage<TRecord = Record<string, unknown>> = {
  records: TRecord[]; nextCursor: string | null; watermark: string | null;
  retryAfterSeconds?: number; hasMore: boolean;
};
export type NormalizedConnectorRecord = {
  resourceKey: string; externalRecordId: string; entityType: CanonicalEntityType | 'UNKNOWN';
  sourceUri?: string; sourceCreatedAt?: string; sourceUpdatedAt?: string;
  raw: Record<string, unknown>; normalized: Record<string, unknown>;
  fieldProvenance: Record<string, { sourceField: string; observedAt: string; confidence?: number }>;
  payloadHash: string; transformationVersion: string;
};
export type ConnectorHealth =
  | { status: 'HEALTHY' }
  | { status: 'DEGRADED'; code: 'RATE_LIMITED' | 'PROVIDER_UNAVAILABLE' | 'NETWORK_ERROR' }
  | { status: 'ERROR'; code: 'CREDENTIAL_EXPIRED' | 'CREDENTIAL_REVOKED' | 'INSUFFICIENT_SCOPE' | 'CONFIGURATION_INVALID' };

export interface ConnectorAdapter<TRecord = Record<string, unknown>> {
  readonly key: string;
  readonly version: string;
  readonly authMode: ConnectorAuthStrategy;
  readonly capabilities: { inboundWebhook: boolean; incrementalRead: boolean; writeOperations: readonly string[] };
  authorize(input: { authorizationCode?: string; redirectUri?: string; codeVerifier?: string }): Promise<ConnectorAuthState>;
  refreshCredentials?(credentialRef: string): Promise<ConnectorAuthState>;
  revokeCredentials?(credentialRef: string): Promise<void>;
  discover(credentialRef: string, context?: { organizationId: string }): Promise<ConnectorResource[]>;
  healthCheck(credentialRef: string): Promise<ConnectorHealth>;
  readPage(input: { credentialRef: string; resource: ConnectorResource; cursor: string | null; pageSize: number; organizationId?: string }): Promise<ConnectorPage<TRecord>>;
  normalize(input: { resource: ConnectorResource; record: TRecord; observedAt: string }): NormalizedConnectorRecord;
  verifyWebhook?(input: { headers: Record<string, string>; rawBody: Uint8Array }): Promise<boolean>;
  write?(input: { credentialRef: string; operation: string; payload: Record<string, unknown>; idempotencyKey: string }): Promise<{ providerReference: string }>;
  verifyOutcome?(input: { credentialRef: string; providerReference: string }): Promise<{ verified: boolean; evidence: Record<string, unknown> }>;
}

/** write() is callable only after actor permission, policy, approval and independent outcome verification gates. */
