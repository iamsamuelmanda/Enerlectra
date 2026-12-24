import type { SupabaseClient } from '@supabase/supabase-js';
import type { TenantContext } from '../platform/tenant/context.js';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
type Context = Pick<TenantContext, 'organizationId' | 'permissions' | 'operatingContext'>;

export function canReadMessageSupportLink(tenant: Context) {
  return tenant.operatingContext.capabilities.includes('CUSTOMER_SUPPORT') &&
    tenant.permissions.includes('customer.read') && tenant.permissions.includes('communication.read');
}

export async function listMessageSupportLinks(callerDb: Pick<SupabaseClient, 'rpc'>, tenant: Context, rawMessageId: unknown) {
  if (!canReadMessageSupportLink(tenant)) throw new Error('MESSAGE_SUPPORT_LINK_FORBIDDEN');
  if (typeof rawMessageId !== 'string' || !uuid.test(rawMessageId)) throw new Error('MESSAGE_SUPPORT_LINK_INVALID');
  const messageId = rawMessageId.toLowerCase();
  const { data, error } = await callerDb.rpc('list_message_support_links', {
    p_organization: tenant.organizationId, p_message: messageId,
  });
  if (error?.code === '42501') throw new Error('MESSAGE_SUPPORT_LINK_FORBIDDEN');
  if (error || !Array.isArray(data) || data.length > 21) throw new Error('MESSAGE_SUPPORT_LINK_UNCONFIRMED');
  const parsed = data.map(row => {
    if (!row || !uuid.test(row.evidenceLinkId) || !uuid.test(row.caseId) ||
        typeof row.title !== 'string' || typeof row.status !== 'string' ||
        typeof row.occurredAt !== 'string' || !Number.isFinite(Date.parse(row.occurredAt))) {
      throw new Error('MESSAGE_SUPPORT_LINK_UNCONFIRMED');
    }
    // Do not pass through contact, provider, message content, or raw audit data.
    return { evidenceLinkId: row.evidenceLinkId as string, caseId: row.caseId as string,
      title: row.title, status: row.status, occurredAt: row.occurredAt };
  });
  return { organizationId: tenant.organizationId, messageId, links: parsed.slice(0,20), hasMore: parsed.length > 20 };
}
