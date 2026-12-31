import {routeLimiter} from '../services/ratePolicies.js';
import type {CounterNamespace} from '../services/durableRateStore.js';
import express, { type Request, type Response } from 'express';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { rateLimit } from 'express-rate-limit';
import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveTrustedConnector } from '../services/trustedConnectorRegistry.js';
import { postProviderCollection } from '../services/providerPayments.js';
import { receiveIntegrationEvent } from '../services/integrationEventInbox.js';
import { decryptConnectorCredentials } from '../services/integrationCredentialVault.js';
import { verifyLencoWebhook } from '../services/lencoMobileMoneyAdapter.js';
import { persistWhatsAppContactSourceRecord } from '../services/whatsappContactIdentityBridge.js';
import { persistWhatsAppCloudApiMessageProjection } from '../services/whatsappCloudApiProjection.js';
import { projectWhatsAppCoexistenceWebhook, type WhatsAppCoexistenceField } from '../services/whatsappCoexistenceProjection.js';
import { recordWhatsAppCoexistenceSyncWebhook } from '../services/whatsappCoexistenceSync.js';

function verifyRequestSignature(req: Request, credential: string): boolean {
  const timestamp = req.header('x-enerlectra-timestamp') ?? '';
  const signature = req.header('x-enerlectra-signature') ?? '';
  if (!/^\d{10}$/.test(timestamp) || !/^[a-f0-9]{64}$/.test(signature)) return false;

  const requestTime = Number(timestamp);
  if (!Number.isSafeInteger(requestTime) || Math.abs(Date.now() - requestTime * 1000) > 5 * 60 * 1000) return false;

  // Verify against the exact bytes the sender signed. Falling back to the
  // re-serialised body keeps already-issued connections working, but raw bytes
  // avoid false rejections when a client and Node serialise JSON differently.
  const raw = (req as Request & { rawBody?: Buffer }).rawBody;
  const signedPrefix = Buffer.from(timestamp + '.', 'utf8');
  const inputs: Buffer[] = [];
  if (raw && raw.length) inputs.push(Buffer.concat([signedPrefix, raw]));
  inputs.push(Buffer.from(timestamp + '.' + JSON.stringify(req.body), 'utf8'));
  const supplied = Buffer.from(signature, 'hex');
  return inputs.some(input => {
    const expected = createHmac('sha256', credential).update(input).digest();
    return supplied.length === expected.length && timingSafeEqual(supplied, expected);
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function applyFieldMappings(payload: Record<string, unknown>, mappings: Record<string, string>): Record<string, unknown> {
  const mapped: Record<string, unknown> = {};
  for (const [target, source] of Object.entries(mappings)) {
    if (/^[a-z][a-z0-9_.-]{0,79}$/.test(target) && /^[a-z][A-Za-z0-9_.-]{0,79}$/.test(source) && Object.prototype.hasOwnProperty.call(payload, source)) mapped[target] = payload[source];
  }
  return Object.keys(mapped).length ? { ...payload, ...mapped } : payload;
}
export function createIntegrationIngressRouter(serviceDb: SupabaseClient, rateNamespace?:CounterNamespace) {
  const router = express.Router();
  const ingressRateOptions = {
    windowMs: 60_000,
    limit: 120,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'INTEGRATION_RATE_LIMITED' },
  } as const;
  const limiter = rateNamespace ? routeLimiter(rateNamespace,'integration-ingress',ingressRateOptions) : rateLimit(ingressRateOptions);


  router.post('/mobile-money/lenco', limiter, async (req: Request, res: Response) => {
    const raw = (req as Request & { rawBody?: Buffer }).rawBody;
    const signature = req.header('x-lenco-signature') ?? '';
    if (!raw || !signature) return res.sendStatus(401);
    const { data: connections, error } = await serviceDb.from('integration_connections')
      .select('id,organization_id,connector_key,credential_ciphertext')
      .eq('provider_key', 'LENCO_MOBILE_MONEY').eq('status', 'ACTIVE').not('credential_ciphertext', 'is', null).limit(100);
    if (error || !connections) return res.sendStatus(503);
    const matches = connections.filter(connection => {
      try {
        const credentials = decryptConnectorCredentials(connection.credential_ciphertext);
        return typeof credentials.api_token === 'string' && verifyLencoWebhook(raw, signature, credentials.api_token);
      } catch { return false; }
    });
    if (matches.length !== 1) return res.sendStatus(401);
    const connection = matches[0];
    const body = req.body;
    if (!isRecord(body) || typeof body.event !== 'string' || !isRecord(body.data)) return res.sendStatus(400);
    const data = body.data;
    const reference = typeof data.reference === 'string' ? data.reference : '';
    const status = body.event === 'collection.successful' ? 'successful' : body.event === 'collection.failed' ? 'failed' : typeof data.status === 'string' ? data.status : '';
    if (!reference || !['pending','successful','failed','pay-offline'].includes(status)) return res.sendStatus(400);
    try {
      const { data: saved, error: savedError } = await serviceDb.from('integration_mobile_money_collections').select('id,status,amount,currency')
        .eq('organization_id', connection.organization_id).eq('connection_id', connection.id).eq('reference', reference).maybeSingle();
      if (savedError) return res.sendStatus(503);
      // A signed message still has to be about the amount this business asked for.
      const agrees = !saved || status !== 'successful' || Number(data.amount) === Number(saved.amount) && (data.currency === undefined || data.currency === saved.currency);
      // A final answer is final: a late or repeated message can't turn a paid request back into a failed one.
      if (saved && ['pending', 'pay-offline'].includes(saved.status)) {
        const { error: updateError } = await serviceDb.from('integration_mobile_money_collections').update({
          status: agrees ? status : 'pending', failure_reason: agrees ? (status === 'failed' ? 'LENCO_COLLECTION_FAILED' : null) : 'LENCO_AMOUNT_MISMATCH',
          ...(typeof data.lencoReference === 'string' ? { provider_reference: data.lencoReference } : {}),
          provider_payload: data, completed_at: agrees && ['successful', 'failed'].includes(status) ? data.completedAt ?? new Date().toISOString() : null, updated_at: new Date().toISOString(),
        }).eq('organization_id', connection.organization_id).eq('connection_id', connection.id).eq('reference', reference).in('status', ['pending', 'pay-offline']);
        if (updateError) return res.sendStatus(503);
      }
      if (saved && agrees && ['successful', 'failed'].includes(status)) {
        await postProviderCollection(serviceDb, { organizationId: connection.organization_id, connectionId: connection.id, reference, environment: 'production' });
      }
      await receiveIntegrationEvent(serviceDb, {
        organizationId: connection.organization_id, connectorKey: connection.connector_key,
        sourceEventId: typeof data.lencoReference === 'string' ? data.lencoReference + ':' + body.event : reference + ':' + body.event,
        eventType: body.event, occurredAt: typeof data.completedAt === 'string' ? data.completedAt : new Date().toISOString(),
        payload: data, provenance: { provider: 'LENCO_MOBILE_MONEY', connectionId: connection.id, verifiedSignature: true },
      });
      return res.sendStatus(200);
    } catch { return res.sendStatus(503); }
  });


  // Meta WhatsApp Cloud API inbound webhook. Tenant identity is resolved exclusively
  // from the configured phone_number_id; the request cannot supply an organization.
  router.get('/whatsapp/webhook', async (req: Request, res: Response) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    const configuredToken = process.env.BYOC_WHATSAPP_VERIFY_TOKEN;
    if (mode !== 'subscribe' || typeof token !== 'string' || typeof challenge !== 'string' ||
        !configuredToken || token.length !== configuredToken.length ||
        !timingSafeEqual(Buffer.from(token, 'utf8'), Buffer.from(configuredToken, 'utf8'))) {
      return res.sendStatus(403);
    }
    return res.status(200).type('text/plain').send(challenge);
  });

  router.post('/whatsapp/webhook', limiter, async (req: Request, res: Response) => {
    const secret = process.env.BYOC_WHATSAPP_APP_SECRET;
    const signature = req.header('x-hub-signature-256') ?? '';
    const raw = (req as Request & { rawBody?: Buffer }).rawBody;
    if (!secret || !raw || !/^sha256=[a-f0-9]{64}$/.test(signature)) return res.sendStatus(401);
    const expected = createHmac('sha256', secret).update(raw).digest();
    const supplied = Buffer.from(signature.slice(7), 'hex');
    if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return res.sendStatus(401);
    const body = req.body;
    if (!isRecord(body) || body.object !== 'whatsapp_business_account' || !Array.isArray(body.entry)) return res.sendStatus(400);
    try {
      let accepted = 0;
      let unresolvedEvents = 0;
      const touchedConnections = new Set<string>();
      for (const entry of body.entry) {
        if (!isRecord(entry) || !Array.isArray(entry.changes)) continue;
        for (const change of entry.changes) {
          if (!isRecord(change) || !isRecord(change.value)) continue;
          const value = change.value;
          const metadata = isRecord(value.metadata) ? value.metadata : {};
          const phoneId = typeof metadata.phone_number_id === 'string' ? metadata.phone_number_id : null;
          const field = typeof change.field === 'string' ? change.field : '';
          const supportedField = field === 'messages' || ['history', 'smb_app_state_sync', 'smb_message_echoes'].includes(field);
          const coexistenceField = ['history', 'smb_app_state_sync', 'smb_message_echoes'].includes(field);
          // Coexistence history/state-sync callbacks can omit phone metadata.
          // Resolve those callbacks against the signed WABA entry id, never a
          // tenant or connection identifier supplied in the webhook payload.
          const wabaId = typeof entry.id === 'string' ? entry.id : null;
          const hasEvents = (Array.isArray(value.messages) && value.messages.length > 0) ||
            (Array.isArray(value.statuses) && value.statuses.length > 0) || coexistenceField;
          if (!supportedField && hasEvents) {
            unresolvedEvents += 1;
            continue;
          }
          if (!phoneId && !(coexistenceField && wabaId)) {
            if (hasEvents) unresolvedEvents += 1;
            continue;
          }
          const { data: candidateConnections, error } = await serviceDb.from('integration_connections')
            .select('id,organization_id,connector_key,credential_ciphertext,access_scopes,configuration')
            .eq('provider_key', 'WHATSAPP_BUSINESS').eq('status', 'ACTIVE').limit(100);
          if (error || !candidateConnections) throw new Error('WHATSAPP_CONNECTION_LOOKUP_FAILED');
          const connections = candidateConnections.filter((candidate: any) => {
            const configuration = isRecord(candidate.configuration) ? candidate.configuration : {};
            const configuredWabaId = typeof configuration.waba_id === 'string' ? configuration.waba_id : null;
            // A signed app webhook must match both configured assets when the
            // connection has a WABA binding. Never route a phone-number match
            // across a different WABA merely because the phone ID was reused.
            if (configuredWabaId && (!wabaId || configuredWabaId !== wabaId)) return false;
            return (phoneId && configuration.phone_number_id === phoneId) ||
              (coexistenceField && wabaId && configuredWabaId === wabaId);
          });
          if (connections.length !== 1) throw new Error('WHATSAPP_CONNECTION_ROUTE_AMBIGUOUS');
          const connection = connections[0];
          if (connection.access_scopes?.read !== true) throw new Error('WHATSAPP_READ_SCOPE_NOT_GRANTED');
          touchedConnections.add(connection.id);
          const resolvedPhoneId = phoneId ?? (isRecord(connection.configuration) && typeof connection.configuration.phone_number_id === 'string' ? connection.configuration.phone_number_id : '');
          if (!resolvedPhoneId && !coexistenceField) continue;
          for (const message of Array.isArray(value.messages) ? value.messages : []) {
            if (!isRecord(message) || typeof message.id !== 'string' || typeof message.from !== 'string') continue;
            const occurredAt = typeof message.timestamp === 'string' && /^\d+$/.test(message.timestamp)
              ? new Date(Number(message.timestamp) * 1000).toISOString()
              : new Date().toISOString();
            const contactSource = await persistWhatsAppContactSourceRecord(serviceDb, {
              organizationId: connection.organization_id,
              connectionId: connection.id,
              sourceEventId: message.id,
              occurredAt,
              message,
              contacts: Array.isArray(value.contacts) ? value.contacts : [],
              metadata: isRecord(value.metadata) ? value.metadata : {},
            });
            await persistWhatsAppCloudApiMessageProjection(serviceDb, {
              organizationId:connection.organization_id,connectionId:connection.id,
              sourceRecordId:contactSource.sourceRecordId,occurredAt,message,
              contacts:Array.isArray(value.contacts)?value.contacts:[],
            });
            const result = await receiveIntegrationEvent(serviceDb, {
              organizationId: connection.organization_id, connectorKey: connection.connector_key,
              sourceEventId: message.id, eventType: 'whatsapp.message.received',
              occurredAt,
              payload: { message, contacts: value.contacts ?? [], metadata: value.metadata ?? {} },
              provenance: {
                provider: 'WHATSAPP_BUSINESS', connectionId: connection.id, phoneNumberId: resolvedPhoneId,
                ingress: 'meta_signed_webhook', sourceRecordId: contactSource.sourceRecordId,
              },
            });
            if (!result.duplicate) accepted += 1;
          }
          for (const status of Array.isArray(value.statuses) ? value.statuses : []) {
            if (!isRecord(status) || typeof status.id !== 'string' || typeof status.status !== 'string') continue;
            const providerStatus = status.status.toLowerCase();
            const deliveryStatus = providerStatus === 'sent' ? 'SENT' : providerStatus === 'delivered' ? 'DELIVERED' : providerStatus === 'read' ? 'READ' : providerStatus === 'failed' ? 'FAILED' : null;
            if (deliveryStatus) {
              const { data: existingMessage, error: messageLookupError } = await serviceDb.from('communication_messages')
                .select('id,provenance').eq('connection_id',connection.id).eq('provider_message_id',status.id).maybeSingle();
              if (messageLookupError) throw new Error('WHATSAPP_DELIVERY_STATUS_LOOKUP_FAILED');
              if (existingMessage) {
                const priorProvenance = existingMessage.provenance && typeof existingMessage.provenance === 'object' && !Array.isArray(existingMessage.provenance)
                  ? existingMessage.provenance : {};
                const { error: deliveryUpdateError } = await serviceDb.from('communication_messages').update({
                  delivery_status:deliveryStatus,
                  provenance:{...priorProvenance,delivery_status_update:{provider:'WHATSAPP_BUSINESS',source:'META_STATUS_WEBHOOK',provider_status:providerStatus,
                    status_errors:Array.isArray(status.errors)?status.errors.map((item:any)=>({code:item?.code,title:item?.title,details:item?.message})):[]}},
                  updated_at:new Date().toISOString(),
                }).eq('connection_id',connection.id).eq('provider_message_id',status.id);
                if (deliveryUpdateError) throw new Error('WHATSAPP_DELIVERY_STATUS_PERSIST_FAILED');
              }
            }
            await receiveIntegrationEvent(serviceDb, {
              organizationId: connection.organization_id, connectorKey: connection.connector_key,
              sourceEventId: status.id + ':' + status.status + ':' + String(status.timestamp ?? ''),
              eventType: 'whatsapp.message.status',
              occurredAt: typeof status.timestamp === 'string' && /^\d+$/.test(status.timestamp) ? new Date(Number(status.timestamp) * 1000).toISOString() : new Date().toISOString(),
              payload: status,
              provenance: { provider: 'WHATSAPP_BUSINESS', connectionId: connection.id, phoneNumberId: resolvedPhoneId, wabaId, ingress: 'meta_signed_webhook' },
            });
          }
          // Coexistence emits Business App history, state-sync and message-echo events.
          // Store the signed provider payload durably before acknowledging delivery.
          const coexistenceFields: Array<[string, string]> = [
            ['history', 'whatsapp.business_app.history'],
            ['smb_app_state_sync', 'whatsapp.business_app.state_sync'],
            ['smb_message_echoes', 'whatsapp.business_app.message_echo'],
          ];
          for (const [coexistenceWebhookField, eventType] of coexistenceFields) {
            if (field !== coexistenceWebhookField) continue;
            const sourceEventId = 'meta:' + field + ':' + createHash('sha256')
              .update(JSON.stringify({ entryId: entry.id ?? null, field, value })).digest('hex');
            const result = await receiveIntegrationEvent(serviceDb, {
              organizationId: connection.organization_id, connectorKey: connection.connector_key,
              sourceEventId, eventType, occurredAt: new Date().toISOString(),
              payload: value,
              provenance: {
                provider: 'WHATSAPP_BUSINESS', connectionId: connection.id,
                phoneNumberId: resolvedPhoneId, wabaId, ingress: 'meta_signed_webhook',
                coexistence: true, webhookField: field,
              },
            });
            if (!result.duplicate) accepted += 1;
            // Project source records after durable inbox receipt. Both steps are idempotent;
            // a failed projection returns 503 so Meta retries and the source records replay safely.
            await projectWhatsAppCoexistenceWebhook(serviceDb, {
              organizationId: connection.organization_id,
              connectionId: connection.id,
              field: field as WhatsAppCoexistenceField,
              value,
            });
            if (field === 'history' || field === 'smb_app_state_sync') {
              await recordWhatsAppCoexistenceSyncWebhook(serviceDb, {
                organizationId: connection.organization_id, connectionId: connection.id,
                field, value,
              });
            }
          }
        }
      }
      if (unresolvedEvents > 0) {
        console.warn('WhatsApp webhook event has no routable tenant connection', { unresolvedChanges: unresolvedEvents });
        return res.sendStatus(503);
      }
      const eventAt = new Date().toISOString();
      for (const connectionId of touchedConnections) {
        const { error: healthError } = await serviceDb.from('integration_connections')
          .update({ last_event_at: eventAt, last_error_code: null, updated_at: eventAt })
          .eq('id', connectionId);
        if (healthError) return res.sendStatus(503);
      }
      return res.status(200).json({ accepted: true, eventsAccepted: accepted });
    } catch { return res.sendStatus(503); }
  });

  router.post('/events', limiter, async (req: Request, res: Response) => {
    const authorization = req.header('authorization') ?? '';
    const match = /^Bearer ([A-Za-z0-9._~-]{32,512})$/.exec(authorization);
    if (!match) {
      res.status(401).json({ error: 'CONNECTOR_AUTHENTICATION_FAILED' });
      return;
    }

    if (!verifyRequestSignature(req, match[1])) {
      res.status(401).json({ error: 'CONNECTOR_SIGNATURE_INVALID_OR_EXPIRED' });
      return;
    }

    const body = req.body;
    if (!isRecord(body) || !isRecord(body.payload)) {
      res.status(400).json({ error: 'INVALID_INTEGRATION_EVENT' });
      return;
    }

    try {
      const connector = await resolveTrustedConnector(serviceDb, match[1]);
      if (connector.providerKey === 'AFRICAS_TALKING_SMS' || !connector.accessScopes.read) {
        res.status(403).json({ error: 'CONNECTOR_READ_SCOPE_NOT_GRANTED' });
        return;
      }
      const result = await receiveIntegrationEvent(serviceDb, {
        organizationId: connector.organizationId,
        connectorKey: connector.connectorKey,
        sourceEventId: typeof body.source_event_id === 'string' ? body.source_event_id : '',
        eventType: typeof body.event_type === 'string' ? body.event_type : '',
        occurredAt: typeof body.occurred_at === 'string' ? body.occurred_at : '',
        correlationId: typeof body.correlation_id === 'string' ? body.correlation_id : undefined,
        payload: applyFieldMappings(body.payload, connector.fieldMappings),
        provenance: {
          source_provenance: isRecord(body.provenance) ? body.provenance : {},
          field_mappings: connector.fieldMappings,
          trusted_connector: {
            provider_key: connector.providerKey,
            connection_id: connector.connectionId,
          },
          ingress: 'authenticated_bearer',
        },
      });

      // Record event receipt as transport health, not as a completed provider sync.
      // Event receipt is a transport timestamp only. Sync health is updated by a completed sync run.
      // Do not fail an already-durable event acknowledgement if this telemetry update is unavailable.
      await serviceDb.from('integration_connections')
        .update({ last_event_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq('id', connector.connectionId)
        .eq('organization_id', connector.organizationId);

      res.status(202).json({
        accepted: true,
        duplicate: result.duplicate,
        event_id: result.record.id,
        status: result.record.status,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'INTEGRATION_INGRESS_FAILED';
      if (message === 'CONNECTOR_AUTHENTICATION_FAILED') {
        res.status(401).json({ error: message });
        return;
      }
      if (message.startsWith('INVALID_') || message === 'INTEGRATION_EVENT_OBJECTS_REQUIRED' || message === 'INTEGRATION_EVENT_TOO_LARGE') {
        res.status(400).json({ error: message });
        return;
      }
      res.status(503).json({ error: 'INTEGRATION_INGRESS_UNAVAILABLE' });
    }
  });

  return router;
}
