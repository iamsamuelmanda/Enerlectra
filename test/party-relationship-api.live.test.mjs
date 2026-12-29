// Intentionally registered only on the separately selected payments acceptance candidate.
import './platform-payment-peekaboo.live.test.mjs';
import './quote-to-commissioning-peekaboo.live.test.mjs';
import './equipment-lifecycle-peekaboo.live.test.mjs';
import './equipment-connections-peekaboo.live.test.mjs';
import './agreement-relationships.live.test.mjs';
import './native-support-harness.live.test.mjs';
import './organization-scoped-actions.live.test.mjs';
import './customer-import.live.test.mjs';
import './fresh-workspace-team-journey.live.test.mjs';
import './native-customer-execution.live.test.mjs';
import './resource-search.live.test.mjs';
import './maintenance-work-occurrences.live.test.mjs';
import './service-case-field-visits.live.test.mjs';
import './contract-payment-schedule.live.test.mjs';
import './contract-deadline-notifications.live.test.mjs';
import test from 'node:test';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.SUPABASE_TEST_URL || process.env.SUPABASE_URL;
const anonKey = process.env.SUPABASE_TEST_ANON_KEY || process.env.SUPABASE_ANON_KEY;
const serviceRoleKey = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
const apiUrl = process.env.ONBOARDING_TEST_API_URL || 'http://127.0.0.1:4173';
const required = process.env.REQUIRE_PARTY_RELATIONSHIP_TESTS === 'true';

test('party relationship API enforces authenticated tenant boundaries and customer compatibility', {
  skip: !required && !(supabaseUrl && anonKey && serviceRoleKey),
}, async () => {
  assert.ok(supabaseUrl && anonKey && serviceRoleKey, 'Peekaboo test Supabase credentials are required');
  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const users = [];
  const emails = [];
  const organizations = [];
  const clients = [];

  async function createWorkspace(label) {
    const email = 'enerlectra-party-ci-' + label.toLowerCase() + '-' + crypto.randomUUID() + '@example.com';
    const password = 'Enerlectra-Party-CI-' + crypto.randomUUID() + '!Aa9';
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    assert.ifError(created.error);
    users.push(created.data.user.id);
    emails.push(email);
    const client = createClient(supabaseUrl, anonKey, { auth: { autoRefreshToken: false, persistSession: false } });
    clients.push(client);
    const signedIn = await client.auth.signInWithPassword({ email, password });
    assert.ifError(signedIn.error);
    assert.ok(signedIn.data.session?.access_token);
    const provisioned = await fetch(apiUrl + '/api/onboarding/organizations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + signedIn.data.session.access_token },
      body: JSON.stringify({ name: 'CI Party ' + label + ' ' + Date.now(), intent: 'OWNER' }),
    });
    const body = await provisioned.json();
    assert.equal(provisioned.status, 201, JSON.stringify(body));
    organizations.push(body.organization.id);
    return { token: signedIn.data.session.access_token, organizationId: body.organization.id };
  }

  const headers = identity => ({
    Authorization: 'Bearer ' + identity.token,
    'X-Organization-ID': identity.organizationId,
    'Content-Type': 'application/json',
  });
  const request = (identity, path, method = 'GET', body) => fetch(apiUrl + path, {
    method, headers: headers(identity), ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = async response => response.json();

  try {
    const unauthenticated = await fetch(apiUrl + '/api/resources/parties');
    assert.equal(unauthenticated.status, 401, await unauthenticated.text());

    const [alpha, beta] = await Promise.all([createWorkspace('Alpha'), createWorkspace('Beta')]);

    const typesResponse = await request(alpha, '/api/resources/relationship-types');
    const typesBody = await json(typesResponse);
    assert.equal(typesResponse.status, 200, JSON.stringify(typesBody));
    assert.ok(typesBody.relationshipTypes.some(type => type.key === 'CUSTOMER'));
    assert.equal(typesBody.organizationId, alpha.organizationId);

    const createParty = async (identity, displayName) => {
      const response = await request(identity, '/api/resources/parties', 'POST', {
        partyKind: 'UNCLASSIFIED', displayName,
      });
      const body = await json(response);
      assert.equal(response.status, 201, JSON.stringify(body));
      return body.party;
    };
    const alphaParty = await createParty(alpha, 'CI Alpha Party');
    const alphaOtherParty = await createParty(alpha, 'CI Alpha Counterparty');
    const betaParty = await createParty(beta, 'CI Beta Party');

    const ownParty = await request(alpha, '/api/resources/parties/' + alphaParty.id);
    const ownPartyBody = await json(ownParty);
    assert.equal(ownParty.status, 200, JSON.stringify(ownPartyBody));
    assert.equal(ownPartyBody.party.id, alphaParty.id);

    const foreignRead = await request(alpha, '/api/resources/parties/' + betaParty.id);
    assert.equal(foreignRead.status, 404, await foreignRead.text());
    const foreignUpdate = await request(alpha, '/api/resources/parties/' + betaParty.id, 'PATCH', { displayName: 'Unauthorized change' });
    assert.equal(foreignUpdate.status, 404, await foreignUpdate.text());

    const crossTenantAssociation = await request(alpha, '/api/resources/parties/' + alphaParty.id + '/associations', 'POST', {
      toPartyId: betaParty.id, associationType: 'BILLING_CONTACT',
    });
    assert.equal(crossTenantAssociation.status, 404, await crossTenantAssociation.text());

    const selfAssociation = await request(alpha, '/api/resources/parties/' + alphaParty.id + '/associations', 'POST', {
      toPartyId: alphaParty.id, associationType: 'BILLING_CONTACT',
    });
    assert.equal(selfAssociation.status, 400, await selfAssociation.text());

    const relationshipCreate = await request(alpha, '/api/resources/parties/' + alphaParty.id + '/relationships', 'POST', {
      relationshipType: 'CUSTOMER', notes: 'Authenticated API integration test',
    });
    const relationshipBody = await json(relationshipCreate);
    assert.equal(relationshipCreate.status, 201, JSON.stringify(relationshipBody));
    const relationshipId = relationshipBody.relationship.id;

    const invalidEnd = await request(alpha, '/api/resources/relationships/' + relationshipId + '/end', 'PATCH', {
      endedAt: 'not-a-date',
    });
    assert.equal(invalidEnd.status, 400, await invalidEnd.text());

    const endRelationship = await request(alpha, '/api/resources/relationships/' + relationshipId + '/end', 'PATCH', {});
    const endedBody = await json(endRelationship);
    assert.equal(endRelationship.status, 200, JSON.stringify(endedBody));
    assert.equal(endedBody.relationship.status, 'ENDED');

    const engagementCreate = await request(alpha, '/api/resources/parties/' + alphaParty.id + '/engagements', 'POST', {
      engagementType: 'CUSTOMER_CONTACT', subject: 'CI engagement lifecycle',
    });
    const engagementBody = await json(engagementCreate);
    assert.equal(engagementCreate.status, 201, JSON.stringify(engagementBody));
    const engagementId = engagementBody.engagement.id;

    const addParticipant = await request(alpha, '/api/resources/engagements/' + engagementId + '/participants', 'POST', {
      partyId: alphaOtherParty.id, participantRole: 'CONTACT',
    });
    assert.equal(addParticipant.status, 201, await addParticipant.text());

    const completeEngagement = await request(alpha, '/api/resources/engagements/' + engagementId + '/status', 'PATCH', {
      status: 'COMPLETED',
    });
    const completedBody = await json(completeEngagement);
    assert.equal(completeEngagement.status, 200, JSON.stringify(completedBody));
    assert.equal(completedBody.engagement.status, 'COMPLETED');

    const terminalParticipant = await request(alpha, '/api/resources/engagements/' + engagementId + '/participants', 'POST', {
      partyId: betaParty.id, participantRole: 'CONTACT',
    });
    assert.equal(terminalParticipant.status, 409, await terminalParticipant.text());

    // Exercise the compatibility trigger through the canonical customer table.
    const customerId = crypto.randomUUID();
    const externalRef = 'ci-party-' + crypto.randomUUID();
    const customerInsert = await admin.from('customers').insert({
      id: customerId, organization_id: alpha.organizationId, external_ref: externalRef,
      name: 'CI Legacy Customer', email: 'legacy-ci@example.test', phone: '+260970000099',
    }).select('id,party_id').single();
    assert.ifError(customerInsert.error);
    assert.ok(customerInsert.data.party_id);
    const linkedParty = await admin.from('parties')
      .select('party_kind,display_name,email,phone,metadata')
      .eq('id', customerInsert.data.party_id).single();
    assert.ifError(linkedParty.error);
    assert.equal(linkedParty.data.party_kind, 'UNCLASSIFIED');
    assert.equal(linkedParty.data.display_name, 'CI Legacy Customer');
    assert.equal(linkedParty.data.metadata.legacy_customer_id, customerId);

    const customerUpdate = await admin.from('customers')
      .update({ name: 'CI Updated Legacy Customer', email: 'updated-ci@example.test' })
      .eq('id', customerId);
    assert.ifError(customerUpdate.error);
    const synchronizedParty = await admin.from('parties')
      .select('display_name,email').eq('id', customerInsert.data.party_id).single();
    assert.ifError(synchronizedParty.error);
    assert.equal(synchronizedParty.data.display_name, 'CI Updated Legacy Customer');
    assert.equal(synchronizedParty.data.email, 'updated-ci@example.test');

    const invalidRelink = await admin.from('customers')
      .update({ party_id: crypto.randomUUID() }).eq('id', customerId);
    assert.ok(invalidRelink.error, 'customer must not be relinked to an unrelated party');
    assert.match(invalidRelink.error.message, /CUSTOMER_PARTY_LINK_INVALID/);
  } finally {
    for (const organizationId of organizations.reverse()) {
      const pending = await admin.from('organizations')
        .update({ onboarding_state: 'PENDING_AUTHORITY' }).eq('id', organizationId);
      if (pending.error) throw new Error('Failed to prepare party test organization cleanup: ' + pending.error.message);
      const removed = await admin.from('organizations').delete().eq('id', organizationId);
      if (removed.error) throw new Error('Failed to clean party test organization: ' + removed.error.message);
    }
    for (const userId of users) {
      const deleted = await admin.auth.admin.deleteUser(userId);
      if (deleted.error) throw new Error('Failed to clean party test identity ' + userId + ': ' + deleted.error.message);
    }
    if (emails.length) {
      const actors = await admin.from('actors').delete().in('email', emails);
      if (actors.error) throw new Error('Failed to clean party test actors: ' + actors.error.message);
    }
    for (const client of clients) await client.auth.signOut();
  }
});

// Verify the customer's support history through the same authenticated API.
import './native-support-workflow.live.test.mjs';
