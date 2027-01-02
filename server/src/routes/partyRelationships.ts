import crypto from 'node:crypto';
import { Router, type Request } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { recordAudit } from '../services/audit.js';

type Tenant = Awaited<ReturnType<ReturnType<typeof createTenantContextResolver>['resolve']>>;

function bearer(req: Request): string {
  const value = req.headers.authorization;
  return typeof value === 'string' && value.startsWith('Bearer ') ? value.slice(7).trim() : '';
}

function objectBody(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireUuidParam(req: Request, res: any, name: string): string | null {
  const value = req.params[name];
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    res.status(400).json({ error: 'Invalid ' + name, code: 'INVALID_UUID' });
    return null;
  }
  return value;
}

function optionalText(value: unknown, max: number): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || value.trim().length > max) return undefined;
  return value.trim();
}

function sendError(res: any, error: unknown, fallback: string) {
  if (error instanceof TenantContextError) {
    return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
  }
  return res.status(500).json({ error: fallback, code: 'RELATIONSHIP_OPERATION_FAILED' });
}

export function createPartyRelationshipsRouter(db: SupabaseClient): Router {
  const router = Router();
  const resolver = createTenantContextResolver(db);

  async function resolve(req: Request): Promise<Tenant> {
    return resolver.resolve({
      accessToken: bearer(req),
      organizationId: req.header('x-organization-id') || undefined,
      correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
      requestId: req.header('x-request-id') || crypto.randomUUID(),
      source: 'api',
      sourceIp: req.ip ?? null,
      userAgent: req.get('user-agent') ?? null,
    });
  }

  async function audit(t: Tenant, action: string, resourceType: string, resourceId: string, metadata: Record<string, unknown> = {}) {
    await recordAudit(db, {
      organizationId: t.organizationId, actorId: t.actorId, action,
      resourceType, resourceId, outcome: 'SUCCESS',
      correlationId: t.correlationId, requestId: t.requestId, source: t.source,
      sourceIp: t.sourceIp, userAgent: t.userAgent, metadata,
    });
  }

  function requirePermission(t: Tenant, permission: string, res: any): boolean {
    if (t.permissions.includes(permission)) return true;
    res.status(403).json({ error: 'Forbidden', permission });
    return false;
  }

  router.get('/relationship-types', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!requirePermission(t, 'relationship.read', res)) return;
      const { data, error } = await db.from('party_relationship_types')
        .select('id,key,label,description,is_active,is_system_default,metadata,created_at,updated_at')
        .eq('organization_id', t.organizationId).order('label', { ascending: true });
      if (error) throw error;
      return res.json({ relationshipTypes: data ?? [], organizationId: t.organizationId });
    } catch (error) { return sendError(res, error, 'Could not load relationship types'); }
  });

  router.post('/relationship-types', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!requirePermission(t, 'relationship.write', res)) return;
      const b = objectBody(req.body);
      const key = typeof b.key === 'string' ? b.key.trim().toUpperCase() : '';
      const label = typeof b.label === 'string' ? b.label.trim() : '';
      const description = optionalText(b.description, 1000);
      const metadata = b.metadata === undefined ? {} : b.metadata;
      if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(key) || !label || label.length > 100 ||
          (b.description !== undefined && description === undefined) || !metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
        return res.status(400).json({ error: 'Invalid relationship type', code: 'INVALID_RELATIONSHIP_TYPE' });
      }
      const { data, error } = await db.from('party_relationship_types').insert({
        organization_id: t.organizationId, key, label, description: description ?? null,
        is_active: true, is_system_default: false, metadata,
      }).select('id,key,label,description,is_active,is_system_default,metadata,created_at,updated_at').single();
      if (error) {
        if (error.code === '23505') return res.status(409).json({ error: 'Relationship type key already exists', code: 'RELATIONSHIP_TYPE_KEY_CONFLICT' });
        throw error;
      }
      await audit(t, 'PARTY_RELATIONSHIP_TYPE_CREATED', 'party_relationship_type', data.id, { key });
      return res.status(201).json({ relationshipType: data, organizationId: t.organizationId });
    } catch (error) { return sendError(res, error, 'Could not create relationship type'); }
  });

  router.patch('/relationship-types/:typeId', async (req, res) => {
    try {
      const t = await resolve(req);
      const typeId = requireUuidParam(req, res, 'typeId');
      if (!typeId) return;
      if (!requirePermission(t, 'relationship.write', res)) return;
      const b = objectBody(req.body);
      const update: Record<string, unknown> = {};
      if (b.label !== undefined) {
        if (typeof b.label !== 'string' || !b.label.trim() || b.label.trim().length > 100) return res.status(400).json({ error: 'Invalid label' });
        update.label = b.label.trim();
      }
      if (b.description !== undefined) {
        const value = optionalText(b.description, 1000);
        if (value === undefined) return res.status(400).json({ error: 'Invalid description' });
        update.description = value;
      }
      if (b.isActive !== undefined) {
        if (typeof b.isActive !== 'boolean') return res.status(400).json({ error: 'isActive must be boolean' });
        update.is_active = b.isActive;
      }
      if (b.metadata !== undefined) {
        if (!b.metadata || typeof b.metadata !== 'object' || Array.isArray(b.metadata)) return res.status(400).json({ error: 'metadata must be an object' });
        update.metadata = b.metadata;
      }
      if (!Object.keys(update).length) return res.status(400).json({ error: 'No supported fields supplied' });
      const { data, error } = await db.from('party_relationship_types').update(update)
        .eq('id', typeId).eq('organization_id', t.organizationId)
        .select('id,key,label,description,is_active,is_system_default,metadata,updated_at').maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ error: 'Relationship type not found' });
      await audit(t, 'PARTY_RELATIONSHIP_TYPE_UPDATED', 'party_relationship_type', data.id, { changedFields: Object.keys(update) });
      return res.json({ relationshipType: data, organizationId: t.organizationId });
    } catch (error) { return sendError(res, error, 'Could not update relationship type'); }
  });

  router.get('/parties', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!requirePermission(t, 'relationship.read', res)) return;
      const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
      const group = typeof req.query.group === 'string' ? req.query.group.trim() : '';
      if (group.length > 80) return res.status(400).json({ error: 'Choose a valid group', code: 'INVALID_CUSTOMER_GROUP' });
      // A role, such as SUPPLIER, is what the contact is to this business. A group is a label on a customer.
      const role = typeof req.query.role === 'string' ? req.query.role.trim().toUpperCase() : '';
      if (role && (group || !/^[A-Z][A-Z0-9_]{0,79}$/.test(role))) return res.status(400).json({ error: 'Choose a valid role', code: 'INVALID_PARTY_ROLE' });
      const canReadCustomers = t.permissions.includes('customer.read');
      if (group && !requirePermission(t, 'customer.read', res)) return;
      const columns = 'id,party_kind,display_name,email,phone,external_ref,metadata,created_at,updated_at';
      // Groups are saved on the customer, so a group lists only the contacts who are customers in it.
      let query = (group
        ? db.from('parties').select(columns + ',customers!customers_party_tenant_fk!inner(id)').contains('customers.metadata', { customerGroups: [group] })
        : role
          ? db.from('parties').select(columns + ',holds:party_relationships!party_relationships_organization_id_party_id_fkey!inner(id,party_relationship_types!inner(key))')
            .eq('holds.status', 'ACTIVE').eq('holds.party_relationship_types.key', role)
          : db.from('parties').select(columns))
        .eq('organization_id', t.organizationId)
        .order('display_name', { ascending: true }).limit(100);
      if (search) {
        // One search box finds a person by name, phone or email.
        const term = '"%' + search.replace(/[,%()\\*"]/g, ' ') + '%"';
        query = query.or(['display_name', 'phone', 'email'].map(column => column + '.ilike.' + term).join(','));
      }
      const [{ data, error }, groupResult] = await Promise.all([query, canReadCustomers
        ? db.from('customers').select('metadata').eq('organization_id', t.organizationId).not('metadata->customerGroups', 'is', null).limit(1000)
        : { data: [], error: null }]);
      if (error) throw error;
      if (groupResult.error) throw groupResult.error;
      const groups = [...new Set((groupResult.data ?? []).flatMap((item: any) => Array.isArray(item.metadata?.customerGroups) ? item.metadata.customerGroups : [])
        .filter((name: unknown): name is string => typeof name === 'string' && Boolean(name.trim())))].sort((a, b) => a.localeCompare(b));
      const parties = (data ?? []).map(({ customers: _customers, holds: _holds, ...party }: any) => party);
      const partyIds = parties.map((party: any) => party.id);
      const relationshipResult = partyIds.length
        ? await db.from('party_relationships')
            .select('id,party_id,relationship_type_id,status,valid_from,valid_to,notes,metadata')
            .eq('organization_id', t.organizationId).in('party_id', partyIds)
            .eq('status', 'ACTIVE').order('valid_from', { ascending: false })
        : { data: [], error: null };
      if (relationshipResult.error) throw relationshipResult.error;
      const typeIds = [...new Set((relationshipResult.data ?? []).map((item: any) => item.relationship_type_id))];
      const typeResult = typeIds.length
        ? await db.from('party_relationship_types')
            .select('id,key,label,description,is_active,is_system_default')
            .eq('organization_id', t.organizationId).in('id', typeIds)
        : { data: [], error: null };
      if (typeResult.error) throw typeResult.error;
      const types = new Map((typeResult.data ?? []).map((item: any) => [item.id, item]));
      // One customer list: say which contacts are customers so the screen can open their record.
      const customerResult = partyIds.length && canReadCustomers
        ? await db.from('customers').select('id,party_id').eq('organization_id', t.organizationId).in('party_id', partyIds)
        : { data: [], error: null };
      if (customerResult.error) throw customerResult.error;
      const customerIds = new Map((customerResult.data ?? []).map((item: any) => [item.party_id, item.id]));
      const relationships = new Map<string, any[]>();
      for (const item of relationshipResult.data ?? []) {
        const list = relationships.get(item.party_id) ?? [];
        list.push({ ...item, type: types.get(item.relationship_type_id) ?? null });
        relationships.set(item.party_id, list);
      }
      return res.json({
        parties: parties.map((party: any) => ({ ...party, customerId: customerIds.get(party.id) ?? null, relationships: relationships.get(party.id) ?? [] })),
        truncated: parties.length >= 100,
        groups,
        organizationId: t.organizationId,
      });
    } catch (error) { return sendError(res, error, 'Could not load parties'); }
  });

  router.post('/parties', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!requirePermission(t, 'relationship.write', res)) return;
      const b = objectBody(req.body);
      const displayName = typeof b.displayName === 'string' ? b.displayName.trim() : '';
      const partyKind = b.partyKind === 'PERSON' || b.partyKind === 'ORGANIZATION' || b.partyKind === 'UNCLASSIFIED' ? b.partyKind : '';
      const email = optionalText(b.email, 320);
      const phone = optionalText(b.phone, 80);
      const externalRef = optionalText(b.externalRef, 200);
      const metadata = b.metadata === undefined ? {} : b.metadata;
      if (!displayName || displayName.length > 200 || !partyKind ||
          (b.email !== undefined && email === undefined) || (b.phone !== undefined && phone === undefined) ||
          (b.externalRef !== undefined && externalRef === undefined) ||
          !metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
        return res.status(400).json({ error: 'Invalid party fields', code: 'INVALID_PARTY' });
      }
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Invalid email', code: 'INVALID_PARTY_EMAIL' });
      const { data, error } = await db.from('parties').insert({
        organization_id: t.organizationId, party_kind: partyKind, display_name: displayName,
        email: email ?? null, phone: phone ?? null, external_ref: externalRef ?? null, metadata,
      }).select('id,party_kind,display_name,email,phone,external_ref,metadata,created_at,updated_at').single();
      if (error) {
        if (error.code === '23505') return res.status(409).json({ error: 'Party external reference already exists', code: 'PARTY_EXTERNAL_REF_CONFLICT' });
        throw error;
      }
      await audit(t, 'PARTY_CREATED', 'party', data.id, { partyKind });
      return res.status(201).json({ party: data, organizationId: t.organizationId });
    } catch (error) { return sendError(res, error, 'Could not create party'); }
  });

  router.get('/parties/:partyId', async (req, res) => {
    try {
      const t = await resolve(req);
      const partyId = requireUuidParam(req, res, 'partyId');
      if (!partyId) return;
      if (!requirePermission(t, 'relationship.read', res)) return;
      const { data: party, error } = await db.from('parties')
        .select('id,party_kind,display_name,email,phone,external_ref,metadata,created_at,updated_at')
        .eq('id', partyId).eq('organization_id', t.organizationId).maybeSingle();
      if (error) throw error;
      if (!party) return res.status(404).json({ error: 'Party not found' });
      const [relationships, associations] = await Promise.all([
        db.from('party_relationships').select('id,relationship_type_id,status,valid_from,valid_to,notes,metadata')
          .eq('party_id', party.id).eq('organization_id', t.organizationId).order('valid_from', { ascending: false }),
        db.from('party_associations').select('id,from_party_id,to_party_id,association_type,status,valid_from,valid_to,metadata')
          .eq('organization_id', t.organizationId).or('from_party_id.eq.' + party.id + ',to_party_id.eq.' + party.id),
      ]);
      if (relationships.error) throw relationships.error;
      if (associations.error) throw associations.error;
      return res.json({ party, relationships: relationships.data ?? [], associations: associations.data ?? [], organizationId: t.organizationId });
    } catch (error) { return sendError(res, error, 'Could not load party'); }
  });

  router.patch('/parties/:partyId', async (req, res) => {
    try {
      const t = await resolve(req);
      const partyId = requireUuidParam(req, res, 'partyId');
      if (!partyId) return;
      if (!requirePermission(t, 'relationship.write', res)) return;
      const b = objectBody(req.body);
      const update: Record<string, unknown> = {};
      if (b.partyKind !== undefined) {
        if (b.partyKind !== 'PERSON' && b.partyKind !== 'ORGANIZATION' && b.partyKind !== 'UNCLASSIFIED') {
          return res.status(400).json({ error: 'Invalid partyKind', code: 'INVALID_PARTY_KIND' });
        }
        update.party_kind = b.partyKind;
      }
      if (b.displayName !== undefined) {
        if (typeof b.displayName !== 'string' || !b.displayName.trim() || b.displayName.trim().length > 200) return res.status(400).json({ error: 'Invalid displayName' });
        update.display_name = b.displayName.trim();
      }
      for (const [source, target, max] of [['email','email',320],['phone','phone',80],['externalRef','external_ref',200]] as const) {
        if (b[source] !== undefined) {
          const value = optionalText(b[source], max);
          if (value === undefined) return res.status(400).json({ error: 'Invalid ' + source });
          update[target] = value;
        }
      }
      if (b.metadata !== undefined) {
        if (!b.metadata || typeof b.metadata !== 'object' || Array.isArray(b.metadata)) return res.status(400).json({ error: 'metadata must be an object' });
        update.metadata = b.metadata;
      }
      if (typeof update.email === 'string' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(update.email)) return res.status(400).json({ error: 'Invalid email', code: 'INVALID_PARTY_EMAIL' });
      if (!Object.keys(update).length) return res.status(400).json({ error: 'No supported fields supplied' });
      const { data, error } = await db.from('parties').update(update)
        .eq('id', partyId).eq('organization_id', t.organizationId)
        .select('id,party_kind,display_name,email,phone,external_ref,metadata,updated_at').maybeSingle();
      if (error) {
        if (error.code === '23505') return res.status(409).json({ error: 'Party external reference already exists' });
        throw error;
      }
      if (!data) return res.status(404).json({ error: 'Party not found' });
      await audit(t, 'PARTY_UPDATED', 'party', data.id, { changedFields: Object.keys(update) });
      return res.json({ party: data, organizationId: t.organizationId });
    } catch (error) { return sendError(res, error, 'Could not update party'); }
  });

  // One customer list: turn an existing contact into a customer without a duplicate (migration 237).
  router.post('/parties/:partyId/make-customer', async (req, res) => {
    try {
      const t = await resolve(req);
      const partyId = requireUuidParam(req, res, 'partyId');
      if (!partyId) return;
      if (!requirePermission(t, 'relationship.write', res) || !requirePermission(t, 'customer.write', res)) return;
      const { data, error } = await db.rpc('make_party_customer', { p_organization_id: t.organizationId, p_actor_id: t.actorId, p_party_id: partyId });
      if (error) {
        const message = String(error.message ?? '');
        if (message.includes('CONTACT_CUSTOMER_NOT_FOUND')) return res.status(404).json({ error: 'Contact not found', code: 'CONTACT_CUSTOMER_NOT_FOUND' });
        if (message.includes('CONTACT_CUSTOMER_AUTHORITY_REQUIRED')) return res.status(403).json({ error: 'Making someone a customer needs customer and relationship access', code: 'CONTACT_CUSTOMER_AUTHORITY_REQUIRED' });
        if (message.includes('CUSTOMER_PARTY_LINK_INVALID')) return res.status(409).json({ error: 'This contact is already linked to a customer record', code: 'CUSTOMER_PARTY_LINK_INVALID' });
        throw error;
      }
      await audit(t, 'PARTY_BECAME_CUSTOMER', 'customer', data.id, { partyId });
      return res.status(201).json({ customer: data, organizationId: t.organizationId });
    } catch (error) { return sendError(res, error, 'Could not make this contact a customer'); }
  });

  router.post('/parties/:partyId/relationships', async (req, res) => {
    try {
      const t = await resolve(req);
      const partyId = requireUuidParam(req, res, 'partyId');
      if (!partyId) return;
      if (!requirePermission(t, 'relationship.write', res)) return;
      const b = objectBody(req.body);
      const key = typeof b.relationshipType === 'string' ? b.relationshipType.trim().toUpperCase() : '';
      if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(key)) return res.status(400).json({ error: 'Invalid relationshipType' });
      const { data: party, error: partyError } = await db.from('parties').select('id')
        .eq('id', partyId).eq('organization_id', t.organizationId).maybeSingle();
      if (partyError) throw partyError;
      if (!party) return res.status(404).json({ error: 'Party not found' });
      const { data: type, error: typeError } = await db.from('party_relationship_types').select('id')
        .eq('organization_id', t.organizationId).eq('key', key).eq('is_active', true).maybeSingle();
      if (typeError) throw typeError;
      if (!type) return res.status(400).json({ error: 'Unknown or inactive relationship type', code: 'RELATIONSHIP_TYPE_UNAVAILABLE' });
      const existingRole = await db.from('party_relationships').select('id')
        .eq('organization_id', t.organizationId).eq('party_id', party.id)
        .eq('relationship_type_id', type.id).eq('status', 'ACTIVE').is('valid_to', null).limit(1).maybeSingle();
      if (existingRole.error) throw existingRole.error;
      if (existingRole.data) return res.status(409).json({ error: 'This relationship role is already active for this party', code: 'RELATIONSHIP_ALREADY_ACTIVE' });
      const validFrom = b.validFrom === undefined ? new Date().toISOString()
        : typeof b.validFrom === 'string' && !Number.isNaN(Date.parse(b.validFrom)) ? new Date(b.validFrom).toISOString() : null;
      if (!validFrom) return res.status(400).json({ error: 'validFrom must be a valid date', code: 'INVALID_RELATIONSHIP_DATE' });
      const notes = optionalText(b.notes, 2000);
      if (b.notes !== undefined && notes === undefined) return res.status(400).json({ error: 'Invalid notes' });
      const metadata = b.metadata === undefined ? {} : b.metadata;
      if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return res.status(400).json({ error: 'metadata must be an object' });
      const { data, error } = await db.from('party_relationships').insert({
        organization_id: t.organizationId, party_id: party.id, relationship_type_id: type.id,
        valid_from: validFrom, notes: notes ?? null, metadata,
      }).select('id,party_id,relationship_type_id,status,valid_from,valid_to,notes,metadata').single();
      if (error) throw error;
      await audit(t, 'PARTY_RELATIONSHIP_CREATED', 'party_relationship', data.id, { partyId: party.id, relationshipType: key });
      return res.status(201).json({ relationship: data, organizationId: t.organizationId });
    } catch (error) { return sendError(res, error, 'Could not create relationship'); }
  });

  router.post('/parties/:partyId/associations', async (req, res) => {
    try {
      const t = await resolve(req);
      const partyId = requireUuidParam(req, res, 'partyId');
      if (!partyId) return;
      if (!requirePermission(t, 'relationship.write', res)) return;
      const b = objectBody(req.body);
      const toPartyId = typeof b.toPartyId === 'string' ? b.toPartyId : '';
      const associationType = typeof b.associationType === 'string' ? b.associationType.trim().toUpperCase() : '';
      if (!UUID_PATTERN.test(toPartyId) || !/^[A-Z][A-Z0-9_]{0,63}$/.test(associationType)) return res.status(400).json({ error: 'Invalid association target or type', code: 'INVALID_ASSOCIATION' });
      if (toPartyId === partyId) return res.status(400).json({ error: 'A party cannot be associated with itself' });
      const ids = [partyId, toPartyId];
      const { data: parties, error: partiesError } = await db.from('parties').select('id')
        .eq('organization_id', t.organizationId).in('id', ids);
      if (partiesError) throw partiesError;
      if ((parties ?? []).length !== 2) return res.status(404).json({ error: 'One or both parties were not found in this organization' });
      const { data, error } = await db.from('party_associations').insert({
        organization_id: t.organizationId, from_party_id: partyId, to_party_id: toPartyId,
        association_type: associationType,
      }).select('id,from_party_id,to_party_id,association_type,status,valid_from,valid_to,metadata').single();
      if (error) throw error;
      await audit(t, 'PARTY_ASSOCIATION_CREATED', 'party_association', data.id, { fromPartyId: partyId, toPartyId, associationType });
      return res.status(201).json({ association: data, organizationId: t.organizationId });
    } catch (error) { return sendError(res, error, 'Could not create party association'); }
  });

  router.patch('/relationships/:relationshipId/end', async (req, res) => {
    try {
      const t = await resolve(req);
      const relationshipId = requireUuidParam(req, res, 'relationshipId');
      if (!relationshipId) return;
      if (!requirePermission(t, 'relationship.write', res)) return;
      const endedAt = req.body?.endedAt === undefined ? new Date().toISOString()
        : typeof req.body.endedAt === 'string' && !Number.isNaN(Date.parse(req.body.endedAt))
          ? new Date(req.body.endedAt).toISOString() : null;
      if (!endedAt) return res.status(400).json({ error: 'endedAt must be a valid date', code: 'INVALID_RELATIONSHIP_DATE' });
      const { data: current, error: readError } = await db.from('party_relationships')
        .select('id,status,valid_from,valid_to').eq('id', relationshipId)
        .eq('organization_id', t.organizationId).maybeSingle();
      if (readError) throw readError;
      if (!current) return res.status(404).json({ error: 'Relationship not found' });
      if (current.status === 'ENDED') return res.status(409).json({ error: 'Relationship has already ended', code: 'RELATIONSHIP_ALREADY_ENDED' });
      if (Date.parse(endedAt) <= Date.parse(current.valid_from)) return res.status(400).json({ error: 'The end date must be after the start date' });
      const { data, error } = await db.from('party_relationships').update({ status: 'ENDED', valid_to: endedAt })
        .eq('id', current.id).eq('organization_id', t.organizationId).neq('status', 'ENDED')
        .select('id,party_id,relationship_type_id,status,valid_from,valid_to,notes,metadata').maybeSingle();
      if (error) throw error;
      if (!data) return res.status(409).json({ error: 'Relationship changed concurrently', code: 'RELATIONSHIP_STATE_CONFLICT' });
      await audit(t, 'PARTY_RELATIONSHIP_ENDED', 'party_relationship', data.id, { endedAt });
      return res.json({ relationship: data, organizationId: t.organizationId });
    } catch (error) { return sendError(res, error, 'Could not end relationship'); }
  });

  router.patch('/associations/:associationId/end', async (req, res) => {
    try {
      const t = await resolve(req);
      const associationId = requireUuidParam(req, res, 'associationId');
      if (!associationId) return;
      if (!requirePermission(t, 'relationship.write', res)) return;
      const endedAt = req.body?.endedAt === undefined ? new Date().toISOString()
        : typeof req.body.endedAt === 'string' && !Number.isNaN(Date.parse(req.body.endedAt))
          ? new Date(req.body.endedAt).toISOString() : null;
      if (!endedAt) return res.status(400).json({ error: 'endedAt must be a valid date', code: 'INVALID_RELATIONSHIP_DATE' });
      const { data: current, error: readError } = await db.from('party_associations')
        .select('id,status,valid_from,valid_to').eq('id', associationId)
        .eq('organization_id', t.organizationId).maybeSingle();
      if (readError) throw readError;
      if (!current) return res.status(404).json({ error: 'Association not found' });
      if (current.status === 'ENDED') return res.status(409).json({ error: 'Association has already ended', code: 'ASSOCIATION_ALREADY_ENDED' });
      if (Date.parse(endedAt) <= Date.parse(current.valid_from)) return res.status(400).json({ error: 'The end date must be after the start date' });
      const { data, error } = await db.from('party_associations').update({ status: 'ENDED', valid_to: endedAt })
        .eq('id', current.id).eq('organization_id', t.organizationId).neq('status', 'ENDED')
        .select('id,from_party_id,to_party_id,association_type,status,valid_from,valid_to,metadata').maybeSingle();
      if (error) throw error;
      if (!data) return res.status(409).json({ error: 'Association changed concurrently', code: 'ASSOCIATION_STATE_CONFLICT' });
      await audit(t, 'PARTY_ASSOCIATION_ENDED', 'party_association', data.id, { endedAt });
      return res.json({ association: data, organizationId: t.organizationId });
    } catch (error) { return sendError(res, error, 'Could not end party association'); }
  });

  router.post('/parties/:partyId/engagements', async (req, res) => {
    try {
      const t = await resolve(req);
      const partyId = requireUuidParam(req, res, 'partyId');
      if (!partyId) return;
      if (!requirePermission(t, 'relationship.write', res)) return;
      const b = objectBody(req.body);
      const engagementType = typeof b.engagementType === 'string' ? b.engagementType.trim().toUpperCase() : '';
      const subject = typeof b.subject === 'string' ? b.subject.trim() : '';
      const startedAt = b.startedAt === undefined ? new Date().toISOString()
        : typeof b.startedAt === 'string' && !Number.isNaN(Date.parse(b.startedAt))
          ? new Date(b.startedAt).toISOString() : null;
      if (!startedAt) return res.status(400).json({ error: 'startedAt must be a valid date', code: 'INVALID_ENGAGEMENT_DATE' });
      const metadata = b.metadata === undefined ? {} : b.metadata;
      const status = b.status === undefined || b.status === 'OPEN' ? 'OPEN' : b.status === 'COMPLETED' ? 'COMPLETED' : null;
      const endedAt = status === 'COMPLETED' ? new Date().toISOString() : null;
      if (!status || !/^[A-Z][A-Z0-9_]{0,63}$/.test(engagementType) || !subject || subject.length > 200 ||
          !metadata || typeof metadata !== 'object' || Array.isArray(metadata) ||
          (status === 'COMPLETED' && Date.parse(startedAt) > Date.parse(endedAt!))) {
        return res.status(400).json({ error: 'Invalid engagement fields or completed interaction date', code: 'INVALID_ENGAGEMENT' });
      }
      const { data: party, error: partyError } = await db.from('parties').select('id')
        .eq('id', partyId).eq('organization_id', t.organizationId).maybeSingle();
      if (partyError) throw partyError;
      if (!party) return res.status(404).json({ error: 'Party not found' });
      const { data, error } = await db.from('party_engagements').insert({
        organization_id: t.organizationId, primary_party_id: party.id,
        engagement_type: engagementType, subject, started_at: startedAt, status, ended_at: endedAt, metadata,
      }).select('id,primary_party_id,engagement_type,status,subject,started_at,ended_at,metadata,created_at,updated_at').single();
      if (error) throw error;
      await audit(t, 'PARTY_ENGAGEMENT_CREATED', 'party_engagement', data.id, { partyId: party.id, engagementType });
      return res.status(201).json({ engagement: data, organizationId: t.organizationId });
    } catch (error) { return sendError(res, error, 'Could not create party engagement'); }
  });

  router.get('/engagements', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!requirePermission(t, 'relationship.read', res)) return;
      const rawLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 50;
      const limit = Number.isInteger(rawLimit) ? Math.min(100, Math.max(1, rawLimit)) : 50;
      const { data: engagements, error } = await db.from('party_engagements')
        .select('id,primary_party_id,engagement_type,status,subject,started_at,ended_at,metadata,created_at,updated_at')
        .eq('organization_id', t.organizationId).order('started_at', { ascending: false }).limit(limit);
      if (error) throw error;
      const partyIds = [...new Set((engagements ?? []).map((item:any) => item.primary_party_id))];
      const { data: parties, error: partyError } = partyIds.length
        ? await db.from('parties').select('id,display_name,party_kind').eq('organization_id', t.organizationId).in('id', partyIds)
        : { data: [], error: null };
      if (partyError) throw partyError;
      const partyById = new Map((parties ?? []).map((party:any) => [party.id, party]));
      return res.json({
        engagements: (engagements ?? []).map((item:any) => ({ ...item, party: partyById.get(item.primary_party_id) ?? null })),
        organizationId: t.organizationId,
      });
    } catch (error) { return sendError(res, error, 'Could not load relationship activity'); }
  });

  router.get('/engagements/:engagementId', async (req, res) => {
    try {
      const t = await resolve(req);
      const engagementId = requireUuidParam(req, res, 'engagementId');
      if (!engagementId) return;
      if (!requirePermission(t, 'relationship.read', res)) return;
      const { data: engagement, error } = await db.from('party_engagements')
        .select('id,primary_party_id,engagement_type,status,subject,started_at,ended_at,metadata,created_at,updated_at')
        .eq('id', engagementId).eq('organization_id', t.organizationId).maybeSingle();
      if (error) throw error;
      if (!engagement) return res.status(404).json({ error: 'Engagement not found' });
      const { data: participants, error: participantError } = await db.from('party_engagement_participants')
        .select('party_id,participant_role,created_at')
        .eq('engagement_id', engagement.id).eq('organization_id', t.organizationId);
      if (participantError) throw participantError;
      return res.json({ engagement, participants: participants ?? [], organizationId: t.organizationId });
    } catch (error) { return sendError(res, error, 'Could not load party engagement'); }
  });

  router.post('/engagements/:engagementId/participants', async (req, res) => {
    try {
      const t = await resolve(req);
      const engagementId = requireUuidParam(req, res, 'engagementId');
      if (!engagementId) return;
      if (!requirePermission(t, 'relationship.write', res)) return;
      const b = objectBody(req.body);
      const partyId = typeof b.partyId === 'string' ? b.partyId : '';
      const participantRole = typeof b.participantRole === 'string' ? b.participantRole.trim().toUpperCase() : '';
      if (!UUID_PATTERN.test(partyId) || !/^[A-Z][A-Z0-9_]{0,63}$/.test(participantRole)) {
        return res.status(400).json({ error: 'Invalid participant party or role', code: 'INVALID_ENGAGEMENT_PARTICIPANT' });
      }
      const { data: engagement, error: engagementError } = await db.from('party_engagements').select('id,status')
        .eq('id', engagementId).eq('organization_id', t.organizationId).maybeSingle();
      if (engagementError) throw engagementError;
      if (!engagement) return res.status(404).json({ error: 'Engagement not found' });
      if (engagement.status === 'COMPLETED' || engagement.status === 'CANCELLED') {
        return res.status(409).json({ error: 'Terminal engagement cannot accept participants', code: 'ENGAGEMENT_TERMINAL' });
      }
      const { data: party, error: partyError } = await db.from('parties').select('id')
        .eq('id', partyId).eq('organization_id', t.organizationId).maybeSingle();
      if (partyError) throw partyError;
      if (!party) return res.status(404).json({ error: 'Participant party not found' });
      const { data, error } = await db.from('party_engagement_participants').insert({
        organization_id: t.organizationId, engagement_id: engagement.id,
        party_id: party.id, participant_role: participantRole,
      }).select('engagement_id,party_id,participant_role,created_at').single();
      if (error) {
        if (error.code === '23505') return res.status(409).json({ error: 'Participant already exists', code: 'ENGAGEMENT_PARTICIPANT_EXISTS' });
        throw error;
      }
      await audit(t, 'PARTY_ENGAGEMENT_PARTICIPANT_ADDED', 'party_engagement', engagement.id, { partyId, participantRole });
      return res.status(201).json({ participant: data, organizationId: t.organizationId });
    } catch (error) { return sendError(res, error, 'Could not add engagement participant'); }
  });

  router.patch('/engagements/:engagementId/status', async (req, res) => {
    try {
      const t = await resolve(req);
      const engagementId = requireUuidParam(req, res, 'engagementId');
      if (!engagementId) return;
      if (!requirePermission(t, 'relationship.write', res)) return;
      const status = typeof req.body?.status === 'string' ? req.body.status.toUpperCase() : '';
      if (!['IN_PROGRESS','COMPLETED','CANCELLED'].includes(status)) {
        return res.status(400).json({ error: 'Unsupported engagement status', code: 'INVALID_ENGAGEMENT_STATUS' });
      }
      const { data: current, error: readError } = await db.from('party_engagements')
        .select('id,status,started_at').eq('id', engagementId)
        .eq('organization_id', t.organizationId).maybeSingle();
      if (readError) throw readError;
      if (!current) return res.status(404).json({ error: 'Engagement not found' });
      const allowed = current.status === 'OPEN' ||
        (current.status === 'IN_PROGRESS' && ['COMPLETED','CANCELLED'].includes(status));
      if (!allowed) return res.status(409).json({ error: 'Invalid engagement state transition', code: 'ENGAGEMENT_STATE_CONFLICT' });
      const endedAt = ['COMPLETED','CANCELLED'].includes(status) ? new Date().toISOString() : null;
      const { data, error } = await db.from('party_engagements')
        .update({ status, ended_at: endedAt }).eq('id', current.id)
        .eq('organization_id', t.organizationId).eq('status', current.status)
        .select('id,primary_party_id,engagement_type,status,subject,started_at,ended_at,metadata,updated_at').maybeSingle();
      if (error) throw error;
      if (!data) return res.status(409).json({ error: 'Engagement changed concurrently', code: 'ENGAGEMENT_STATE_CONFLICT' });
      await audit(t, 'PARTY_ENGAGEMENT_STATUS_CHANGED', 'party_engagement', data.id, { from: current.status, to: status });
      return res.json({ engagement: data, organizationId: t.organizationId });
    } catch (error) { return sendError(res, error, 'Could not update party engagement'); }
  });

  return router;
}
