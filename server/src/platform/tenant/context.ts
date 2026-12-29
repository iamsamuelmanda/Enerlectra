export type TenantSource = 'web' | 'whatsapp' | 'api' | 'system';

export type OrganizationOperatingContext = {
  profileId: string | null;
  profileName: string | null;
  profileConfiguration: Record<string, unknown>;
  capabilities: readonly string[];
  capabilityStatuses?: Readonly<Record<string, string>>;
  capabilityConfiguration: Readonly<Record<string, Record<string, unknown>>>;
  policies: Readonly<Record<string, unknown>>;
};

export interface TenantContext {
  actorId: string;
  organizationId: string;
  membershipId: string;
  roles: readonly string[];
  permissions: readonly string[];
  operatingContext: OrganizationOperatingContext;
  correlationId: string;
  requestId: string;
  source: TenantSource;
  sourceIp?: string | null;
  userAgent?: string | null;
}

export interface TenantContextResolver {
  resolve(input: {
    accessToken: string;
    organizationId?: string;
    /** Server-selected permission to check before loading operating settings. */
    requiredPermission?: string;
    /** Only the settings endpoint opts in; still requires organization.manage. */
    includeDisabledCapabilityConfigurationForManage?: boolean;
    correlationId: string;
    requestId: string;
    source: TenantSource;
    sourceIp?: string | null;
    userAgent?: string | null;
  }): Promise<TenantContext>;
}
