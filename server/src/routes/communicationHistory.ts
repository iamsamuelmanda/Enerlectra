import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { decryptConnectorCredentials } from '../services/integrationCredentialVault.js';
import { isWhatsAppCustomerServiceWindowOpen, sendWhatsAppTextMessage } from '../services/whatsappOutboundMessaging.js';
import { createWhatsAppMediaRouter } from './whatsappMedia.js';
import { smsRouteHealth } from '../services/smsInbound.js';
import { SMS_PROVIDER_KEYS } from '../services/smsDispatch.js';

import { googleSubjectEvidence } from '../services/googleActionEvidence.js';
import { gmailSender, gmailAccessToken, gmailReplyMetadata, gmailFingerprint, parseGmailSubmission, deliverGmail } from '../services/gmailOutbound.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function createCommunicationHistoryRouter(db: SupabaseClient) {
  const router = Router();
  const resolveTenant = createTenantContextResolver(db);
  async function tenant(req: any) {
    const authorization = req.headers.authorization;
    const accessToken = typeof authorization === 'string' && authorization.startsWith('Bearer ')
      ? authorization.slice(7).trim() : '';
    return resolveTenant.resolve({
      accessToken,
      organizationId: req.header('x-organization-id') || undefined,
      correlationId: req.header('x-correlation-id') || randomUUID(),
      requestId: req.header('x-request-id') || randomUUID(),
      source: 'api',
    });
  }
  function tenantError(error: unknown, res: any) {
    if (!(error instanceof TenantContextError)) return false;
    res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
    return true;
  }

  router.use('/whatsapp/media', createWhatsAppMediaRouter(db, tenant, tenantError));

  // Native Gmail: current tenant, current provider identity, explicitly authorized send scope.
  async function loadGmailConnection(context:any, id:string) {
    const {data,error}=await db.from('integration_connections').select('id,provider_key,status,configuration,credential_ciphertext,access_scopes')
      .eq('organization_id',context.organizationId).eq('id',id).eq('provider_key','GOOGLE_WORKSPACE').eq('status','ACTIVE').maybeSingle();
    if(error)throw error;
    if(!data?.credential_ciphertext||data.access_scopes?.read!==true||!gmailSender(data.configuration,context.organizationId))return null;
    return data;
  }
  async function loadGmailReply(context:any, connectionId:string, replyId:string, token:string){
    const {data,error}=await db.from('communication_messages').select('id,contact_id,provider_message_id')
      .eq('organization_id',context.organizationId).eq('connection_id',connectionId).eq('id',replyId).eq('channel','EMAIL').eq('direction','INBOUND').maybeSingle();
    if(error)throw error;
    if(!data?.provider_message_id)return null;
    return {...await gmailReplyMetadata(token,data.provider_message_id),contactId:data.contact_id};
  }
  router.get('/gmail/:connectionId/reply/:messageId',async(req,res)=>{
    try{
      const context=await tenant(req);
      if(!context.permissions.includes('communication.read')||!context.permissions.includes('communication.send'))return res.status(403).json({error:'Email sending access is required.'});
      if(!UUID.test(req.params.connectionId)||!UUID.test(req.params.messageId))return res.status(400).json({error:'Invalid message'});
      const connection=await loadGmailConnection(context,req.params.connectionId);
      if(!connection)return res.status(403).json({error:'Gmail sending has not been authorized.'});
      const token=await gmailAccessToken(JSON.stringify(decryptConnectorCredentials(connection.credential_ciphertext)));
      const reply=await loadGmailReply(context,connection.id,req.params.messageId,token);
      return reply?res.json({to:reply.to,subject:reply.subject}):res.status(404).json({error:'Message not found'});
    }catch(error){if(tenantError(error,res))return;return res.status(409).json({error:'Could not verify the reply address in Gmail. No email was sent.'});}
  });
  router.post('/gmail/:connectionId/send',async(req,res)=>{
    try{
      const context=await tenant(req);
      if(!context.permissions.includes('communication.read')||!context.permissions.includes('communication.send'))return res.status(403).json({error:'Email sending access is required.'});
      const input=parseGmailSubmission(req.body);
      if(!input||!UUID.test(req.params.connectionId))return res.status(400).json({error:'Enter a valid email address, subject and message.'});
      const connection=await loadGmailConnection(context,req.params.connectionId);
      if(!connection)return res.status(403).json({error:'Gmail sending has not been authorized.'});
      const sender=gmailSender(connection.configuration,context.organizationId)!;
      const key='gmail-send:'+connection.id+':'+input.attemptId;
      const fingerprint=gmailFingerprint([context.actorId,sender,input]);
      const readAttempt=async()=>{
        const {data,error}=await db.from('communication_messages').select('id,delivery_status,provenance')
          .eq('organization_id',context.organizationId).eq('connection_id',connection.id).eq('idempotency_key',key).maybeSingle();
        if(error)throw error;return data;
      };
      const respond=(row:any)=>{
        if(row?.provenance?.send_fingerprint!==fingerprint)return res.status(409).json({error:'This send attempt has already been used for another message.'});
        return res.json({message:{id:row.id,delivery_status:row.delivery_status}});
      };
      const existing=await readAttempt();
      if(existing)return respond(existing);
      let token:string;
      try{token=await gmailAccessToken(JSON.stringify(decryptConnectorCredentials(connection.credential_ciphertext)));}
      catch(e){return e instanceof Error&&e.message==='GMAIL_UNAVAILABLE'
        ?res.status(503).json({error:'Google didn’t answer. No email was sent. Try again in a moment.'})
        :res.status(409).json({error:'Google needs you to sign in again before sending. No email was sent.'});}
      let reply:any;
      if(input.replyToId){
        try{reply=await loadGmailReply(context,connection.id,input.replyToId,token);}
        catch{return res.status(409).json({error:'Could not verify the reply in Gmail. No email was sent.'});}
        if(!reply)return res.status(404).json({error:'Message not found'});
        if(reply.to!==input.to||reply.subject!==input.subject)return res.status(409).json({error:'The reply address or subject changed. Open the message again before sending.'});
      }
      // Insert before calling Google. A crashed/ambiguous send remains UNKNOWN and cannot replay.
      // The existing partial unique organization/idempotency index arbitrates concurrent requests.
      const {data:reserved,error:reservationError}=await db.from('communication_messages').insert({
        organization_id:context.organizationId,connection_id:connection.id,contact_id:reply?.contactId??null,
        channel:'EMAIL',direction:'OUTBOUND',message_type:'EMAIL',text_body:input.body,
        content:{from:sender,to:input.to,subject:input.subject,...(reply?{threadId:reply.threadId,replyToId:input.replyToId}:{})},
        delivery_status:'UNKNOWN',idempotency_key:key,occurred_at:new Date().toISOString(),
        provenance:{source:'GMAIL_NATIVE_SEND',sent_by:context.actorId,send_fingerprint:fingerprint,gmail_sender_subject_hash:googleSubjectEvidence(connection.configuration)},
      }).select('id,delivery_status,provenance').single();
      if(reservationError){
        if(reservationError.code==='23505'){const concurrent=await readAttempt();if(concurrent)return respond(concurrent);}
        throw reservationError;
      }
      const outcome=await deliverGmail(token,sender,{to:input.to,subject:input.subject,body:input.body,...(reply?{threadId:reply.threadId,replyMessageId:reply.replyMessageId,references:reply.references}:{})},key);
      const {data:completed,error:completionError}=await db.from('communication_messages').update({
        delivery_status:outcome.status,provider_message_id:outcome.providerId,updated_at:new Date().toISOString(),
      }).eq('organization_id',context.organizationId).eq('connection_id',connection.id).eq('id',reserved.id).select('id,delivery_status,provenance').single();
      if(completionError)return respond(reserved);
      return respond(completed);
    }catch(error){if(tenantError(error,res))return;return res.status(503).json({error:'Could not confirm the email. Check Sent before attempting it again.'});}
  });

  router.get('/messages', async (req,res) => {
    try {
      const context = await tenant(req);
      if (!context.permissions.includes('communication.read')) {
        return res.status(403).json({ error:'Forbidden', permission:'communication.read' });
      }
      const requestedCustomerId = typeof req.query.customerId === 'string' ? req.query.customerId : '';
      const requestedContactId = typeof req.query.contactId === 'string' ? req.query.contactId : '';
      const requestedConnectionId = typeof req.query.connectionId === 'string' ? req.query.connectionId : '';
      if (requestedConnectionId && !UUID.test(requestedConnectionId)) {
        return res.status(400).json({ error:'Invalid connection id', code:'COMMUNICATION_CONNECTION_ID_INVALID' });
      }
      if (requestedCustomerId && (!UUID.test(requestedCustomerId) || !context.permissions.includes('customer.read'))) {
        return res.status(403).json({ error:'Customer history requires customer.read', permission:'customer.read' });
      }
      if (requestedContactId && !UUID.test(requestedContactId)) {
        return res.status(400).json({ error:'Invalid contact id', code:'COMMUNICATION_CONTACT_ID_INVALID' });
      }
      let contactIds: string[] | null = null;
      if (requestedCustomerId) {
        const { data: customer, error: customerError } = await db.from('customers').select('id')
          .eq('organization_id',context.organizationId).eq('id',requestedCustomerId).maybeSingle();
        if (customerError) throw customerError;
        if (!customer) return res.status(404).json({ error:'Customer not found' });
        const { data: contacts, error: contactsError } = await db.from('communication_contacts')
          .select('id').eq('organization_id',context.organizationId).eq('customer_id',requestedCustomerId).eq('verification_status','VERIFIED');
        if (contactsError) throw contactsError;
        contactIds = (contacts ?? []).map((item:any)=>String(item.id));
        if (!contactIds.length) return res.json({ messages:[], nextBefore:null });
      }
      if (requestedContactId) {
        const { data: contact, error: contactError } = await db.from('communication_contacts')
          .select('id').eq('organization_id',context.organizationId).eq('id',requestedContactId).maybeSingle();
        if (contactError) throw contactError;
        if (!contact) return res.status(404).json({ error:'Communication contact not found' });
        contactIds = [requestedContactId];
      }
      const limitRaw = Number(req.query.limit ?? 50);
      const limit = Number.isInteger(limitRaw) ? Math.max(1,Math.min(limitRaw,100)) : 50;
      const before = typeof req.query.before === 'string' ? req.query.before : '';
      let cursor: { occurredAt:string; id?:string } | null = null;
      if (before) {
        try {
          const decoded = JSON.parse(Buffer.from(before,'base64url').toString('utf8'));
          if (decoded && typeof decoded.occurredAt === 'string' && !Number.isNaN(Date.parse(decoded.occurredAt))
              && typeof decoded.id === 'string' && UUID.test(decoded.id)) {
            cursor = { occurredAt:new Date(decoded.occurredAt).toISOString(), id:decoded.id };
          }
        } catch { /* Legacy ISO timestamp cursors are accepted below. */ }
        if (!cursor && !Number.isNaN(Date.parse(before))) cursor = { occurredAt:new Date(before).toISOString() };
        if (!cursor) return res.status(400).json({ error:'Invalid before cursor', code:'COMMUNICATION_CURSOR_INVALID' });
      }
      let query = db.from('communication_messages')
        .select('id,connection_id,contact_id,channel,direction,provider_message_id,message_type,text_body,content,delivery_status,occurred_at,provenance')
        .eq('organization_id',context.organizationId)
        .order('occurred_at',{ascending:false}).order('id',{ascending:false}).limit(limit);
      if (requestedConnectionId) query = query.eq('connection_id',requestedConnectionId);
      if (contactIds) query = query.in('contact_id',contactIds);
      if (typeof req.query.channel === 'string') query = query.eq('channel',req.query.channel.toUpperCase());
      if (['INBOUND','OUTBOUND'].includes(String(req.query.direction).toUpperCase())) query = query.eq('direction',String(req.query.direction).toUpperCase());
      if (cursor?.id) {
        query = query.or('occurred_at.lt.' + cursor.occurredAt + ',and(occurred_at.eq.' + cursor.occurredAt + ',id.lt.' + cursor.id + ')');
      } else if (cursor) query = query.lt('occurred_at',cursor.occurredAt);
      const { data: messages, error } = await query;
      if (error) throw error;
      const rows = messages ?? [];
      const ids = [...new Set(rows.map((row:any)=>row.contact_id).filter(Boolean))] as string[];
      let contactLookup = db.from('communication_contacts').select('id,channel,external_contact_id,display_name,customer_id,party_id,verification_status')
        .eq('organization_id',context.organizationId);
      if (requestedConnectionId) contactLookup = contactLookup.eq('connection_id',requestedConnectionId);
      const { data: contacts, error: contactError } = ids.length
        ? await contactLookup.in('id',ids)
        : { data:[], error:null };
      if (contactError) throw contactError;
      const contactById = new Map((contacts ?? []).map((contact:any)=>[String(contact.id),contact]));
      const customerIds = context.permissions.includes('customer.read')
        ? [...new Set((contacts ?? []).map((contact:any)=>contact.customer_id).filter(Boolean))] as string[] : [];
      const { data: customers, error: customerError } = customerIds.length
        ? await db.from('customers').select('id,name,status').eq('organization_id',context.organizationId).in('id',customerIds)
        : { data:[], error:null };
      if (customerError) throw customerError;
      const customerById = new Map((customers ?? []).map((customer:any)=>[String(customer.id),customer]));
      const canReadCustomer = context.permissions.includes('customer.read');
      const result = rows.map((message:any)=> {
        const contact = message.contact_id ? contactById.get(String(message.contact_id)) : null;
        if (!contact) return { ...message, contact:null };
        const { customer_id: linkedCustomerId, party_id: partyId, ...contactWithoutCustomerId } = contact;
        const contactMetadata = contactWithoutCustomerId.metadata && typeof contactWithoutCustomerId.metadata === 'object'
          ? { ...contactWithoutCustomerId.metadata } : {};
        if (!canReadCustomer) {
          delete contactMetadata.customerId;
          delete contactMetadata.customer_id;
        }
        return { ...message, contact: {
          ...contactWithoutCustomerId,
          metadata:contactMetadata,
          ...(context.permissions.includes('relationship.read') && !linkedCustomerId ? { prospect_party_id:partyId ?? null } : {}),
          ...(canReadCustomer ? { customer_id:linkedCustomerId, customer:linkedCustomerId ? customerById.get(String(linkedCustomerId)) ?? null : null } : {}),
        } };
      });
      const last = rows.length===limit ? rows[rows.length-1] : null;
      const nextBefore = last ? Buffer.from(JSON.stringify({occurredAt:last.occurred_at,id:last.id})).toString('base64url') : null;
      return res.json({ messages:result, nextBefore });
    } catch(error) {
      if(tenantError(error,res)) return;
      return res.status(500).json({ error:'Could not load communication history', code:'COMMUNICATION_HISTORY_READ_FAILED' });
    }
  });

  // One inbox: the latest SMS and WhatsApp conversations, newest first, one per person per
  // channel. A known customer's notices and replies on the same channel form one conversation;
  // an unknown number is a "new contact" until staff link it to a customer or ignore it.
  router.get('/conversations', async (req,res) => {
    try {
      const context = await tenant(req);
      if (!context.permissions.includes('communication.read')) {
        return res.status(403).json({ error:'Forbidden', permission:'communication.read' });
      }
      // Opened inside one customer's job or payment: only their conversations, however old.
      const onlyCustomer = typeof req.query.customerId === 'string' ? req.query.customerId : '';
      let onlyContacts: string[] | null = null;
      if (onlyCustomer) {
        if (!UUID.test(onlyCustomer) || !context.permissions.includes('customer.read')) {
          return res.status(403).json({ error:'Customer history requires customer.read', permission:'customer.read' });
        }
        const { data: theirs, error: theirsError } = await db.from('communication_contacts').select('id')
          .eq('organization_id',context.organizationId).eq('customer_id',onlyCustomer).eq('verification_status','VERIFIED');
        if (theirsError) throw theirsError;
        onlyContacts = (theirs ?? []).map((item:any)=>String(item.id));
      }
      let messageQuery = db.from('communication_messages')
        .select('id,contact_id,channel,direction,message_type,text_body,delivery_status,occurred_at')
        .eq('organization_id',context.organizationId).in('channel',['SMS','WHATSAPP']);
      if (onlyContacts) messageQuery = messageQuery.in('contact_id',onlyContacts);
      const { data: messages, error } = await messageQuery
        .order('occurred_at',{ascending:false}).order('id',{ascending:false}).limit(500);
      if (error) throw error;
      const rows = (messages ?? []).filter((row:any)=>row.contact_id);
      const contactIds = [...new Set(rows.map((row:any)=>String(row.contact_id)))];
      const { data: contacts, error: contactError } = contactIds.length
        ? await db.from('communication_contacts').select('id,channel,external_contact_id,display_name,customer_id,verification_status,party_id,topics')
          .eq('organization_id',context.organizationId).in('id',contactIds)
        : { data:[], error:null };
      if (contactError) throw contactError;
      const contactById = new Map((contacts ?? []).map((contact:any)=>[String(contact.id),contact]));
      // Prospects: people saved from a chat who haven't bought yet.
      const partyIds = [...new Set((contacts ?? []).filter((c:any)=>c.party_id && !c.customer_id).map((c:any)=>String(c.party_id)))];
      const { data: parties, error: partyError } = partyIds.length
        ? await db.from('parties').select('id,display_name').eq('organization_id',context.organizationId).in('id',partyIds)
        : { data:[], error:null };
      if (partyError) throw partyError;
      const partyById = new Map((parties ?? []).map((party:any)=>[String(party.id),party]));
      const canReadCustomer = context.permissions.includes('customer.read');
      const customerIds = canReadCustomer
        ? [...new Set((contacts ?? []).filter((c:any)=>c.verification_status==='VERIFIED' && c.customer_id).map((c:any)=>String(c.customer_id)))] : [];
      const { data: customers, error: customerError } = customerIds.length
        ? await db.from('customers').select('id,name,phone').eq('organization_id',context.organizationId).in('id',customerIds)
        : { data:[], error:null };
      if (customerError) throw customerError;
      const customerById = new Map((customers ?? []).map((customer:any)=>[String(customer.id),customer]));
      const phoneOf = (external: unknown) => {
        const digits = String(external ?? '').replace(/[^0-9]/g,'');
        return digits.length >= 9 ? '+' + digits.slice(-12) : null;
      };
      const conversations = new Map<string, any>();
      for (const message of rows) {
        const contact = contactById.get(String(message.contact_id));
        if (!contact || contact.verification_status === 'REJECTED') continue;
        const customer = contact.verification_status === 'VERIFIED' && contact.customer_id ? customerById.get(String(contact.customer_id)) : null;
        // One conversation per person per channel: a WhatsApp chat answers on WhatsApp, an SMS chat on SMS.
        const prospect = !customer && contact.party_id ? partyById.get(String(contact.party_id)) : null;
        const key = (customer ? 'customer:' + customer.id : contact.verification_status === 'VERIFIED' ? 'linked:' + contact.id
          : prospect ? 'prospect:' + prospect.id : 'contact:' + contact.id) + ':' + message.channel;
        const existing = conversations.get(key);
        if (existing) {
          if (!existing.channels.includes(message.channel)) existing.channels.push(message.channel);
          if (!existing.replyContacts[message.channel]) existing.replyContacts[message.channel] = contact.id;
          continue;
        }
        if (conversations.size >= 60) continue;
        const isNew = contact.verification_status !== 'VERIFIED';
        conversations.set(key, {
          key, kind: !isNew ? 'CUSTOMER' : prospect ? 'PROSPECT' : 'NEW_CONTACT',
          name: customer?.name ?? prospect?.display_name ?? contact.display_name ?? (isNew ? 'New contact' : 'Customer'),
          // What the chat is about, like WhatsApp labels.
          topics: Array.isArray(contact.topics) ? contact.topics : [],
          phone: phoneOf(contact.external_contact_id),
          customerId: canReadCustomer && customer ? customer.id : null,
          prospectPartyId: isNew && prospect && context.permissions.includes('relationship.read') ? prospect.id : null,
          contactId: contact.id,
          channels: [message.channel],
          replyContacts: { [message.channel]: contact.id },
          last: { text: message.text_body || ({image:'Photo',video:'Video',audio:'Audio',document:'Document',sticker:'Sticker'} as Record<string,string>)[message.message_type] || message.text_body, direction: message.direction, channel: message.channel,
            status: message.delivery_status, at: message.occurred_at },
          needsReply: message.direction === 'INBOUND',
        });
      }
      const list = [...conversations.values()];
      // Warn when a route that should be syncing has gone quiet, so nothing stops unnoticed.
      const { data: routes, error: routeError } = await db.from('integration_connections')
        .select('id,provider_key,status,sync_status,last_event_at,last_error_code,configuration')
        .eq('organization_id',context.organizationId).in('provider_key',['PHONE_SMS_GATEWAY','WHATSAPP_BUSINESS']).eq('status','ACTIVE');
      if (routeError) throw routeError;
      const syncWarnings = (routes ?? []).flatMap((route:any) => {
        if (route.provider_key === 'PHONE_SMS_GATEWAY') {
          const health = smsRouteHealth(route);
          return health.state === 'SILENT' ? [{ connectionId: route.id, kind: 'SMS_PHONE_SILENT', since: health.since }] : [];
        }
        return ['ERROR','DEGRADED'].includes(route.sync_status) ? [{ connectionId: route.id, kind: 'WHATSAPP_SYNC_PROBLEM', since: route.last_event_at ?? null }] : [];
      });
      // With no business phone or SMS account connected, SMS replies go from staff's own phones.
      const { data: smsRoutes, error: smsRouteError } = await db.from('integration_connections').select('id')
        .eq('organization_id',context.organizationId).in('provider_key',[...SMS_PROVIDER_KEYS]).eq('status','ACTIVE')
        .not('credential_ciphertext','is',null).limit(1);
      if (smsRouteError) throw smsRouteError;
      return res.set('Cache-Control','no-store').json({ syncWarnings, smsMode: smsRoutes?.length ? 'CONNECTED' : 'PHONE',
        conversations: list.filter(item=>item.kind!=='NEW_CONTACT'),
        newContacts: list.filter(item=>item.kind==='NEW_CONTACT'),
      });
    } catch(error) {
      if(tenantError(error,res)) return;
      return res.status(500).json({ error:'Could not load conversations', code:'COMMUNICATION_CONVERSATIONS_READ_FAILED' });
    }
  });

  // A new contact that isn't a customer (a wrong number, a personal message): hide it.
  router.post('/contacts/:contactId/ignore', async (req,res) => {
    try {
      const context = await tenant(req);
      if (!context.permissions.includes('communication.read') || !context.permissions.includes('customer.write')) {
        return res.status(403).json({ error:'Ignoring a contact requires communication.read and customer.write' });
      }
      const contactId = String(req.params.contactId ?? '');
      if (!UUID.test(contactId)) return res.status(400).json({ error:'Valid contact id required', code:'COMMUNICATION_CONTACT_ID_INVALID' });
      const { data, error } = await db.from('communication_contacts').update({ verification_status:'REJECTED', updated_at:new Date().toISOString() })
        .eq('organization_id',context.organizationId).eq('id',contactId).in('verification_status',['UNMATCHED','PENDING'])
        .select('id,verification_status').maybeSingle();
      if (error) throw error;
      if (!data) return res.status(409).json({ error:'This contact is already linked or was changed', code:'COMMUNICATION_CONTACT_REVIEW_CONFLICT' });
      return res.json({ contact:data });
    } catch(error) {
      if(tenantError(error,res)) return;
      return res.status(500).json({ error:'Could not ignore the contact', code:'COMMUNICATION_CONTACT_IGNORE_FAILED' });
    }
  });

  // Who is this? Save a new person as a prospect (interested, not buying yet).
  router.post('/contacts/:contactId/prospect', async (req,res) => {
    try {
      const context = await tenant(req);
      if (!context.permissions.includes('communication.read') || !context.permissions.includes('relationship.write')) {
        return res.status(403).json({ error:'Saving a prospect needs access to conversations and contacts', code:'PROSPECT_AUTHORITY_REQUIRED' });
      }
      const contactId = String(req.params.contactId ?? '');
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      if (!UUID.test(contactId) || !name || name.length > 200) return res.status(400).json({ error:'Enter their name', code:'PROSPECT_INVALID' });
      const { data, error } = await db.rpc('save_conversation_prospect', { p_org: context.organizationId, p_actor: context.actorId, p_contact: contactId, p_name: name });
      if (error) {
        const code = ['PROSPECT_AUTHORITY_REQUIRED','PROSPECT_CONTACT_NOT_FOUND','PROSPECT_ALREADY_CUSTOMER','PROSPECT_CONTACT_IGNORED'].find(c=>String(error.message).includes(c));
        if (code === 'PROSPECT_CONTACT_NOT_FOUND') return res.status(404).json({ error:'Conversation not found', code });
        if (code === 'PROSPECT_AUTHORITY_REQUIRED') return res.status(403).json({ error:'Saving a prospect needs access to contacts', code });
        if (code) return res.status(409).json({ error: code === 'PROSPECT_ALREADY_CUSTOMER' ? 'This person is already a customer' : 'This conversation was ignored', code });
        throw error;
      }
      return res.status(201).json({ partyId: data });
    } catch(error) {
      if(tenantError(error,res)) return;
      return res.status(500).json({ error:'Could not save the prospect', code:'PROSPECT_SAVE_FAILED' });
    }
  });

  // A prospect buys: make them a customer. Their chats follow them to the customer record.
  router.post('/contacts/:contactId/make-customer', async (req,res) => {
    try {
      const context = await tenant(req);
      if (!context.permissions.includes('customer.write') || !context.permissions.includes('relationship.write')) {
        return res.status(403).json({ error:'Making someone a customer needs customer and contact access', code:'CONTACT_CUSTOMER_AUTHORITY_REQUIRED' });
      }
      const contactId = String(req.params.contactId ?? '');
      if (!UUID.test(contactId)) return res.status(400).json({ error:'Valid conversation id required', code:'COMMUNICATION_CONTACT_ID_INVALID' });
      const { data: contact, error: contactError } = await db.from('communication_contacts').select('id,party_id,customer_id')
        .eq('organization_id',context.organizationId).eq('id',contactId).maybeSingle();
      if (contactError) throw contactError;
      if (!contact) return res.status(404).json({ error:'Conversation not found' });
      if (contact.customer_id) return res.json({ customerId: contact.customer_id, alreadyCustomer: true });
      if (!contact.party_id) return res.status(409).json({ error:'Save them as a prospect first', code:'PROSPECT_REQUIRED' });
      const { data, error } = await db.rpc('make_party_customer', { p_organization_id: context.organizationId, p_actor_id: context.actorId, p_party_id: contact.party_id });
      if (error) {
        if (String(error.message).includes('CONTACT_CUSTOMER_AUTHORITY_REQUIRED')) return res.status(403).json({ error:'Making someone a customer needs customer and contact access', code:'CONTACT_CUSTOMER_AUTHORITY_REQUIRED' });
        throw error;
      }
      const customerId = (data as any)?.id ? String((data as any).id) : null;
      if (customerId) {
        // Move this person's chats to the new customer record. The database does this too, but only
        // while the chat still carries who saved the prospect, and a later inbound message can drop that.
        const now = new Date().toISOString();
        const { error: linkError } = await db.from('communication_contacts').update({
          customer_id: customerId, verification_status: 'VERIFIED', verified_by_actor_id: context.actorId, verified_at: now, updated_at: now,
        }).eq('organization_id', context.organizationId).eq('party_id', contact.party_id)
          .is('customer_id', null).in('verification_status', ['UNMATCHED', 'PENDING']);
        if (linkError) throw linkError;
      }
      return res.status(201).json({ customerId });
    } catch(error) {
      if(tenantError(error,res)) return;
      return res.status(500).json({ error:'Could not make them a customer', code:'CONTACT_CUSTOMER_FAILED' });
    }
  });

  // What the chat is about: a few tags, like WhatsApp labels.
  const TOPICS = ['ENQUIRY','QUOTE','PAYMENT','FAULT','TOKEN'];
  router.post('/contacts/:contactId/topics', async (req,res) => {
    try {
      const context = await tenant(req);
      if (!context.permissions.includes('communication.read') || !context.permissions.includes('communication.send')) {
        return res.status(403).json({ error:'Tagging conversations needs access to send messages', code:'MISSING_PERMISSION' });
      }
      const contactId = String(req.params.contactId ?? '');
      const topics = Array.isArray(req.body?.topics) ? [...new Set(req.body.topics.map((t:unknown)=>String(t).toUpperCase()))] : null;
      if (!UUID.test(contactId) || !topics || topics.some(t=>!TOPICS.includes(t as string))) {
        return res.status(400).json({ error:'Choose from Enquiry, Quote, Payment, Fault and Token', code:'CONVERSATION_TOPICS_INVALID' });
      }
      const { data, error } = await db.from('communication_contacts').update({ topics, updated_at:new Date().toISOString() })
        .eq('organization_id',context.organizationId).eq('id',contactId).select('id,topics').maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ error:'Conversation not found' });
      return res.json({ contactId: data.id, topics: data.topics });
    } catch(error) {
      if(tenantError(error,res)) return;
      return res.status(500).json({ error:'Could not save the tags', code:'CONVERSATION_TOPICS_FAILED' });
    }
  });

  router.get('/contacts', async (req,res) => {
    try {
      const context = await tenant(req);
      if (!context.permissions.includes('communication.read')) {
        return res.status(403).json({ error:'Forbidden', permission:'communication.read' });
      }
      const status = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : '';
      const requestedContactId = typeof req.query.contactId === 'string' ? req.query.contactId : '';
      if (requestedContactId && !UUID.test(requestedContactId)) {
        return res.status(400).json({ error:'Invalid contact id', code:'COMMUNICATION_CONTACT_ID_INVALID' });
      }
      const requestedConnectionId = typeof req.query.connectionId === 'string' ? req.query.connectionId : '';
      if (requestedConnectionId && !UUID.test(requestedConnectionId)) {
        return res.status(400).json({ error:'Invalid connection id', code:'COMMUNICATION_CONNECTION_ID_INVALID' });
      }
      let query = db.from('communication_contacts')
        .select('id,connection_id,channel,external_contact_id,display_name,customer_id,verification_status,metadata,created_at,updated_at')
        .eq('organization_id',context.organizationId);
      if (requestedContactId) query = query.eq('id',requestedContactId);
      if (requestedConnectionId) query = query.eq('connection_id',requestedConnectionId);
      if (status === 'REVIEW') query = query.in('verification_status',['UNMATCHED','PENDING']);
      else if (['UNMATCHED','PENDING','VERIFIED','REJECTED'].includes(status)) query = query.eq('verification_status',status);
      if (typeof req.query.channel === 'string') query = query.eq('channel', String(req.query.channel).toUpperCase());
      const { data,error } = await query.order('updated_at',{ascending:false}).limit(requestedContactId ? 1 : 100);
      if(error) throw error;
      const canReadCustomer = context.permissions.includes('customer.read');
      const contacts = (data ?? []).map((contact:any) => {
        if (canReadCustomer) return contact;
        const { customer_id: _customerId, ...safeContact } = contact;
        const metadata = safeContact.metadata && typeof safeContact.metadata === 'object'
          ? { ...safeContact.metadata } : {};
        delete metadata.customerId;
        delete metadata.customer_id;
        return { ...safeContact, metadata };
      });
      return res.json({ contacts });
    } catch(error) {
      if(tenantError(error,res)) return;
      return res.status(500).json({ error:'Could not load communication contacts', code:'COMMUNICATION_CONTACTS_READ_FAILED' });
    }
  });

  router.post('/contacts/:contactId/link', async (req,res) => {
    try {
      const context = await tenant(req);
      if (!context.permissions.includes('communication.read') || !context.permissions.includes('customer.write')) {
        return res.status(403).json({ error:'Contact linking requires communication.read and customer.write' });
      }
      const contactId = String(req.params.contactId ?? '');
      const customerId = String(req.body?.customerId ?? '');
      if (!UUID.test(contactId) || !UUID.test(customerId)) {
        return res.status(400).json({ error:'Valid contact and customer ids are required', code:'COMMUNICATION_LINK_IDENTITIES_INVALID' });
      }
      const { data:customer,error:customerError } = await db.from('customers').select('id')
        .eq('organization_id',context.organizationId).eq('id',customerId).maybeSingle();
      if(customerError) throw customerError;
      if(!customer) return res.status(404).json({ error:'Customer not found' });
      const { data:contact,error:contactError } = await db.from('communication_contacts')
        .select('id,customer_id,verification_status')
        .eq('organization_id',context.organizationId).eq('id',contactId).maybeSingle();
      if(contactError) throw contactError;
      if(!contact) return res.status(404).json({ error:'Communication contact not found' });
      if(contact.verification_status==='VERIFIED') {
        if(contact.customer_id===customerId) return res.json({ contact, alreadyLinked:true });
        return res.status(409).json({ error:'Contact is already verified against another customer', code:'COMMUNICATION_CONTACT_ALREADY_VERIFIED' });
      }
      if(contact.verification_status==='REJECTED') return res.status(409).json({ error:'Rejected contacts cannot be linked without reopening review', code:'COMMUNICATION_CONTACT_REJECTED' });
      const { data:updated,error:updateError } = await db.from('communication_contacts').update({
        customer_id:customerId,verification_status:'VERIFIED',verified_by_actor_id:context.actorId,
        verified_at:new Date().toISOString(),updated_at:new Date().toISOString(),
      }).eq('organization_id',context.organizationId).eq('id',contactId)
        .in('verification_status',['UNMATCHED','PENDING'])
        .select('id,connection_id,channel,external_contact_id,display_name,customer_id,verification_status,verified_by_actor_id,verified_at').maybeSingle();
      if(updateError) throw updateError;
      if(!updated) return res.status(409).json({ error:'Contact changed while it was being reviewed', code:'COMMUNICATION_CONTACT_REVIEW_CONFLICT' });
      return res.json({ contact:updated });
    } catch(error) {
      if(tenantError(error,res)) return;
      return res.status(500).json({ error:'Could not link communication contact', code:'COMMUNICATION_CONTACT_LINK_FAILED' });
    }
  });


  // Human-authorized WhatsApp reply. Free-form text is permitted only while
  // the customer's 24-hour service window is open; outside it, use an approved
  // template flow rather than silently attempting a non-compliant send.
  router.post('/whatsapp/send', async (req,res) => {
    let queuedMessageId: string | null = null;
    try {
      const context = await tenant(req);
      if (!context.permissions.includes('communication.read') || !context.permissions.includes('communication.send')) {
        return res.status(403).json({ error:'WhatsApp sending requires communication.read and communication.send', permission:'communication.send' });
      }
      const contactId = String(req.body?.contactId ?? '');
      const textBody = typeof req.body?.textBody === 'string' ? req.body.textBody.trim() : '';
      const idempotencyKey = String(req.header('idempotency-key') || req.body?.idempotencyKey || '');
      if (!UUID.test(contactId) || !textBody || textBody.length > 4096 ||
          !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/.test(idempotencyKey)) {
        return res.status(400).json({ error:'A WhatsApp contact, message (1–4096 characters) and idempotency key are required', code:'WHATSAPP_OUTBOUND_REQUEST_INVALID' });
      }
      const { data: existing, error: existingError } = await db.from('communication_messages')
        .select('id,contact_id,connection_id,channel,direction,message_type,text_body,delivery_status,provider_message_id,occurred_at')
        .eq('organization_id',context.organizationId).eq('idempotency_key',idempotencyKey).maybeSingle();
      if (existingError) throw existingError;
      if (existing) {
        if (existing.contact_id !== contactId || existing.channel !== 'WHATSAPP' || existing.direction !== 'OUTBOUND' ||
            existing.message_type !== 'text' || existing.text_body !== textBody) {
          return res.status(409).json({ error:'Idempotency key was already used for a different message', code:'WHATSAPP_OUTBOUND_IDEMPOTENCY_CONFLICT' });
        }
        return res.json({ message:existing, alreadySubmitted:true });
      }
      const { data: contact, error: contactError } = await db.from('communication_contacts')
        .select('id,connection_id,channel,external_contact_id,display_name,metadata')
        .eq('organization_id',context.organizationId).eq('id',contactId).maybeSingle();
      if (contactError) throw contactError;
      if (!contact || contact.channel !== 'WHATSAPP' || !contact.connection_id ||
          typeof contact.external_contact_id !== 'string' || !/^wa:[1-9][0-9]{7,14}$/.test(contact.external_contact_id)) {
        return res.status(404).json({ error:'A provider-connected WhatsApp contact with a valid phone number is required', code:'WHATSAPP_OUTBOUND_CONTACT_UNAVAILABLE' });
      }
      const { data: connection, error: connectionError } = await db.from('integration_connections')
        .select('id,provider_key,status,credential_ciphertext,configuration,access_scopes')
        .eq('organization_id',context.organizationId).eq('id',contact.connection_id).maybeSingle();
      if (connectionError) throw connectionError;
      if (!connection || connection.provider_key !== 'WHATSAPP_BUSINESS' || connection.status !== 'ACTIVE' ||
          !connection.credential_ciphertext || connection.access_scopes?.read !== true) {
        return res.status(409).json({ error:'The WhatsApp Business connection is not active and authorized', code:'WHATSAPP_OUTBOUND_CONNECTION_UNAVAILABLE' });
      }
      const configuration = connection.configuration && typeof connection.configuration === 'object' ? connection.configuration : {};
      const phoneNumberId = typeof configuration.phone_number_id === 'string' ? configuration.phone_number_id : '';
      const grantedScopes = Array.isArray(configuration.granted_provider_scopes) ? configuration.granted_provider_scopes : [];
      if (!phoneNumberId || !grantedScopes.includes('whatsapp_business_messaging')) {
        return res.status(409).json({ error:'The WhatsApp connection has not granted message-sending permission', code:'WHATSAPP_OUTBOUND_SCOPE_MISSING' });
      }
      const { data: lastInbound, error: windowError } = await db.from('communication_messages')
        .select('occurred_at').eq('organization_id',context.organizationId)
        .eq('connection_id',connection.id).eq('contact_id',contact.id)
        .eq('channel','WHATSAPP').eq('direction','INBOUND')
        .order('occurred_at',{ascending:false}).limit(1).maybeSingle();
      if (windowError) throw windowError;
      const windowEndsAt = lastInbound?.occurred_at ? new Date(new Date(lastInbound.occurred_at).getTime() + 24 * 60 * 60 * 1000) : null;
      if (!isWhatsAppCustomerServiceWindowOpen(lastInbound?.occurred_at)) {
        return res.status(409).json({
          error:'The 24-hour customer service window is closed. An approved WhatsApp message template and recorded customer opt-in are required to start a new conversation.',
          code:'WHATSAPP_CUSTOMER_SERVICE_WINDOW_CLOSED',
          templateRequired:true,
        });
      }
      const now = new Date().toISOString();
      const { data: queued, error: queueError } = await db.from('communication_messages').insert({
        organization_id:context.organizationId,connection_id:connection.id,contact_id:contact.id,
        channel:'WHATSAPP',direction:'OUTBOUND',provider_message_id:null,idempotency_key:idempotencyKey,
        message_type:'text',text_body:textBody,content:{type:'text',text:{body:textBody}},
        delivery_status:'QUEUED',occurred_at:now,
        provenance:{provider:'WHATSAPP_BUSINESS',source:'ENERLECTRA_WORKSPACE',actor_id:context.actorId,
          send_state:'QUEUED',customer_service_window_ends_at:windowEndsAt.toISOString(),idempotency_key:idempotencyKey},
      }).select('id').single();
      if (queueError?.code === '23505') {
        const { data: raced, error:racedError } = await db.from('communication_messages')
          .select('id,contact_id,connection_id,channel,direction,message_type,text_body,delivery_status,provider_message_id,occurred_at')
          .eq('organization_id',context.organizationId).eq('idempotency_key',idempotencyKey).maybeSingle();
        if (racedError) throw racedError;
        if (raced && raced.contact_id === contactId && raced.text_body === textBody && raced.direction === 'OUTBOUND' && raced.channel === 'WHATSAPP') {
          return res.json({ message:raced, alreadySubmitted:true });
        }
        return res.status(409).json({ error:'Idempotency key was concurrently used for another message', code:'WHATSAPP_OUTBOUND_IDEMPOTENCY_CONFLICT' });
      }
      if (queueError || !queued?.id) throw queueError ?? new Error('WHATSAPP_OUTBOUND_QUEUE_FAILED');
      queuedMessageId = queued.id;
      let credentials: Record<string,unknown>;
      try { credentials = decryptConnectorCredentials(connection.credential_ciphertext); }
      catch { throw new Error('WHATSAPP_OUTBOUND_CREDENTIAL_DECRYPT_FAILED'); }
      const accessToken = typeof credentials.access_token === 'string' ? credentials.access_token : '';
      if (!accessToken) throw new Error('WHATSAPP_OUTBOUND_ACCESS_TOKEN_MISSING');
      const phone = contact.external_contact_id.slice(3);
      try {
        const sent = await sendWhatsAppTextMessage({
          phoneNumberId, recipient:phone, text:textBody, accessToken,
          graphApiVersion:process.env.META_GRAPH_API_VERSION ?? 'v24.0',
        });
        const { data: updated, error:updateError } = await db.from('communication_messages').update({
          provider_message_id:sent.messageId,delivery_status:'SENT',
          provenance:{provider:'WHATSAPP_BUSINESS',source:'ENERLECTRA_WORKSPACE',actor_id:context.actorId,
            send_state:'ACCEPTED_BY_META',meta_message_id:sent.messageId,
            customer_service_window_ends_at:windowEndsAt.toISOString(),idempotency_key:idempotencyKey},
          updated_at:new Date().toISOString(),
        }).eq('organization_id',context.organizationId).eq('id',queuedMessageId)
          .select('id,contact_id,connection_id,channel,direction,message_type,text_body,delivery_status,provider_message_id,occurred_at').single();
        if (updateError || !updated) throw new Error('WHATSAPP_OUTBOUND_ACCEPTANCE_PERSIST_FAILED');
        return res.status(201).json({message:updated,providerAccepted:true});
      } catch (sendError) {
        const code = sendError instanceof Error && /^[A-Z0-9_]{3,80}$/.test(sendError.message) ? sendError.message : 'WHATSAPP_META_SEND_FAILED';
        const uncertain = code === 'WHATSAPP_META_SEND_OUTCOME_UNKNOWN' || code === 'WHATSAPP_OUTBOUND_ACCEPTANCE_PERSIST_FAILED';
        await db.from('communication_messages').update({
          delivery_status:uncertain?'UNKNOWN':'FAILED',
          provenance:{provider:'WHATSAPP_BUSINESS',source:'ENERLECTRA_WORKSPACE',actor_id:context.actorId,
            send_state:uncertain?'OUTCOME_UNKNOWN':'REJECTED',error_code:code,idempotency_key:idempotencyKey},
          updated_at:new Date().toISOString(),
        }).eq('organization_id',context.organizationId).eq('id',queuedMessageId);
        return res.status(502).json({error:uncertain?'Meta may have accepted this message, but confirmation was not received. Check its delivery status before retrying.':'Meta rejected the WhatsApp message. Check the connection and recipient details.',code,messageId:queuedMessageId,confirmedNotSent:!uncertain});
      }
    } catch(error) {
      if(tenantError(error,res)) return;
      const code = error instanceof Error && /^[A-Z0-9_]{3,80}$/.test(error.message) ? error.message : 'WHATSAPP_OUTBOUND_SEND_FAILED';
      if (queuedMessageId) {
        await db.from('communication_messages').update({
          delivery_status:'FAILED',provenance:{provider:'WHATSAPP_BUSINESS',source:'ENERLECTRA_WORKSPACE',send_state:'FAILED',error_code:code},
          updated_at:new Date().toISOString(),
        }).eq('id',queuedMessageId);
      }
      return res.status(500).json({error:'Could not send WhatsApp message',code});
    }
  });

  router.post('/messages/manual', async (req,res) => {
    try {
      const context = await tenant(req);
      if (!context.permissions.includes('communication.read') || !context.permissions.includes('customer.write')) {
        return res.status(403).json({ error:'Manual interaction recording requires communication.read and customer.write' });
      }
      const customerId = String(req.body?.customerId ?? '');
      const channel = String(req.body?.channel ?? '').toUpperCase();
      const direction = String(req.body?.direction ?? '').toUpperCase();
      const textBody = typeof req.body?.textBody === 'string' ? req.body.textBody.trim() : '';
      const messageType = String(req.body?.messageType ?? 'MANUAL_NOTE').toUpperCase();
      const idempotencyKey = String(req.header('idempotency-key') || req.body?.idempotencyKey || '');
      const allowedChannels = ['WHATSAPP','EMAIL','PHONE','SMS','IN_PERSON','OTHER'];
      const allowedTypes = ['MANUAL_NOTE','CALL_NOTE','EMAIL_NOTE','MEETING_NOTE','FOLLOW_UP_NOTE'];
      if (!UUID.test(customerId) || !allowedChannels.includes(channel) || !['INBOUND','OUTBOUND'].includes(direction) ||
          !allowedTypes.includes(messageType) || !textBody || textBody.length > 5000 ||
          !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/.test(idempotencyKey)) {
        return res.status(400).json({ error:'Manual interaction fields are invalid', code:'COMMUNICATION_MANUAL_ENTRY_INVALID' });
      }
      const occurredAtInput = typeof req.body?.occurredAt === 'string' ? req.body.occurredAt : new Date().toISOString();
      if (Number.isNaN(Date.parse(occurredAtInput))) {
        return res.status(400).json({ error:'Invalid interaction time', code:'COMMUNICATION_OCCURRED_AT_INVALID' });
      }
      const occurredAt = new Date(occurredAtInput).toISOString();
      const { data: existingMessage, error: existingError } = await db.from('communication_messages')
        .select('id,contact_id,channel,direction,message_type,text_body,occurred_at,provenance')
        .eq('organization_id',context.organizationId).eq('idempotency_key',idempotencyKey).maybeSingle();
      if (existingError) throw existingError;
      if (existingMessage) {
        const provenance = existingMessage.provenance && typeof existingMessage.provenance === 'object' ? existingMessage.provenance : {};
        if (existingMessage.channel !== channel || existingMessage.direction !== direction ||
            existingMessage.message_type !== messageType || existingMessage.text_body !== textBody ||
            Date.parse(existingMessage.occurred_at) !== Date.parse(occurredAt) || provenance.customer_id !== customerId) {
          return res.status(409).json({ error:'Idempotency key was used for a different interaction', code:'COMMUNICATION_MANUAL_IDEMPOTENCY_CONFLICT' });
        }
        return res.json({ message:existingMessage, alreadyRecorded:true });
      }
      const { data: customer, error: customerError } = await db.from('customers')
        .select('id,name').eq('organization_id',context.organizationId).eq('id',customerId).maybeSingle();
      if (customerError) throw customerError;
      if (!customer) return res.status(404).json({ error:'Customer not found' });
      const externalContactId = 'manual:customer:' + customerId;
      let { data: contact, error: contactError } = await db.from('communication_contacts')
        .select('id,customer_id,verification_status')
        .eq('organization_id',context.organizationId).is('connection_id',null)
        .eq('channel',channel).eq('external_contact_id',externalContactId).maybeSingle();
      if (contactError) throw contactError;
      if (!contact) {
        const { data: createdContact, error: createContactError } = await db.from('communication_contacts').insert({
          organization_id:context.organizationId,connection_id:null,channel,external_contact_id:externalContactId,
          customer_id:customerId,display_name:customer.name,verification_status:'VERIFIED',
          verified_by_actor_id:context.actorId,verified_at:new Date().toISOString(),
          metadata:{ source:'MANUAL', customerId },
        }).select('id,customer_id,verification_status').single();
        if (createContactError?.code === '23505') {
          const { data: retryContact, error: retryError } = await db.from('communication_contacts')
            .select('id,customer_id,verification_status')
            .eq('organization_id',context.organizationId).is('connection_id',null)
            .eq('channel',channel).eq('external_contact_id',externalContactId).maybeSingle();
          if (retryError) throw retryError;
          contact = retryContact;
        } else {
          if (createContactError) throw createContactError;
          contact = createdContact;
        }
      }
      if (!contact || contact.customer_id !== customerId || contact.verification_status !== 'VERIFIED') {
        return res.status(409).json({ error:'Manual interaction contact identity could not be verified', code:'COMMUNICATION_MANUAL_CONTACT_UNVERIFIED' });
      }
      const { data: message, error: messageError } = await db.from('communication_messages').insert({
        organization_id:context.organizationId,connection_id:null,contact_id:contact.id,
        channel,direction,provider_message_id:null,idempotency_key:idempotencyKey,
        message_type:messageType,text_body:textBody,content:{ text:textBody },
        delivery_status:'UNKNOWN',occurred_at:occurredAt,
        provenance:{ source:'MANUAL', actor_id:context.actorId, customer_id:customerId, epistemic_status:'REPORTED', idempotency_key:idempotencyKey },
      }).select('id,contact_id,channel,direction,message_type,text_body,delivery_status,occurred_at,provenance').single();
      if (messageError?.code === '23505') {
        const { data: retryMessage, error: retryError } = await db.from('communication_messages')
          .select('id,contact_id,channel,direction,message_type,text_body,delivery_status,occurred_at,provenance')
          .eq('organization_id',context.organizationId).eq('idempotency_key',idempotencyKey).maybeSingle();
        if (retryError) throw retryError;
        if (retryMessage) {
          const retryProvenance = retryMessage.provenance && typeof retryMessage.provenance === 'object' ? retryMessage.provenance : {};
          if (retryMessage.contact_id !== contact.id || retryMessage.channel !== channel ||
              retryMessage.direction !== direction || retryMessage.message_type !== messageType ||
              retryMessage.text_body !== textBody || Date.parse(retryMessage.occurred_at) !== Date.parse(occurredAt) ||
              retryProvenance.customer_id !== customerId) {
            return res.status(409).json({ error:'Idempotency key was used for a different interaction', code:'COMMUNICATION_MANUAL_IDEMPOTENCY_CONFLICT' });
          }
          return res.json({ message:retryMessage, alreadyRecorded:true });
        }
      } else if (messageError) throw messageError;
      return res.status(201).json({ message });
    } catch(error) {
      if(tenantError(error,res)) return;
      return res.status(500).json({ error:'Could not record manual interaction', code:'COMMUNICATION_MANUAL_ENTRY_FAILED' });
    }
  });

  return router;
}
