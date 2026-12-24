import type { SupabaseClient } from '@supabase/supabase-js';
import type { VerifiedEvidenceSource } from './nativeEvidenceOperations.js';

export const COMMUNICATION_EVIDENCE_KIND = 'communication.message';

/** Gmail and WhatsApp share this persisted evidence shape. No live provider call. */
export function createCommunicationEvidenceAdapter(db: SupabaseClient) {
  return {
    permission: 'communication.read',
    async load(context: { organizationId: string }, id: string): Promise<VerifiedEvidenceSource | null> {
      const { organizationId } = context;
      const message = await db.from('communication_messages').select('id,connection_id,contact_id,channel')
        .eq('organization_id', organizationId).eq('id', id).maybeSingle();
      if (message.error) throw new Error('EVIDENCE_MESSAGE_LOOKUP_FAILED');
      const row = message.data;
      if (!row?.connection_id || !row.contact_id) return null;

      const [connection, contact] = await Promise.all([
        db.from('integration_connections').select('id,status,access_scopes')
          .eq('organization_id', organizationId).eq('id', row.connection_id).maybeSingle(),
        db.from('communication_contacts').select('id,verification_status,customer_id')
          .eq('organization_id', organizationId).eq('connection_id', row.connection_id)
          .eq('id', row.contact_id).eq('channel', row.channel).maybeSingle(),
      ]);
      if (connection.error || contact.error) throw new Error('EVIDENCE_COMMUNICATION_CONTEXT_LOOKUP_FAILED');
      if (connection.data?.status !== 'ACTIVE' || connection.data?.access_scopes?.read !== true) return null;
      return {
        organizationId,
        reference: { kind: COMMUNICATION_EVIDENCE_KIND, id: row.id },
        identity: contact.data?.verification_status === 'VERIFIED' && typeof contact.data.customer_id === 'string'
          ? { status: 'VERIFIED', customerId: contact.data.customer_id }
          : { status: 'UNVERIFIED' },
      };
    },
  };
}
