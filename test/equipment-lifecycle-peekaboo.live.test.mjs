import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { ORGANIZATION_CAPABILITY_KEYS } from '../server/src/services/organizationCapabilityRegistry.ts';
import { openNativeSupportBrowser } from './helpers/native-support-browser.mjs';

import { canRunProtectedPaymentCandidate } from './helpers/protected-payment-ci.mjs';

const protectedCandidate = canRunProtectedPaymentCandidate(process.env);

// Two brands through the same lifecycle: one connected unit whose readings arrive by a signed webhook,
// and one offline installation known only from staff and customer reports. Synthetic data, Peekaboo only.
test('signed-in Peekaboo: two equipment brands, one offline, through one fault-to-fix lifecycle', {
  skip: !protectedCandidate, timeout: 600_000,
}, async () => {
  const origin = 'https://nbtsjtemfvnrnohmbzie.supabase.co';
  const local = 'http://127.0.0.1:4173';
  const url = process.env.SUPABASE_TEST_URL, anon = process.env.SUPABASE_TEST_ANON_KEY;
  assert.equal(url, origin);
  if (process.env.SUPABASE_TEST_PROJECT_REF) assert.equal(process.env.SUPABASE_TEST_PROJECT_REF, 'nbtsjtemfvnrnohmbzie');
  assert.equal(process.env.ONBOARDING_TEST_API_URL, local);
  const admin = createClient(url, process.env.SUPABASE_TEST_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const session = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const id = randomUUID(), label = 'CI Synthetic Equipment Lifecycle ' + id;
  const owner = { email: 'enerlectra-equipment-ci-' + id + '@example.invalid', password: 'CI!SyntheticAa9-' + id };
  const outsider = { email: 'enerlectra-equipment-ci-other-' + id + '@example.invalid', password: 'CI!SyntheticAa9-o' + id };
  const technician = { email: 'enerlectra-equipment-ci-tech-' + id + '@example.invalid', password: 'CI!SyntheticAa9-t' + id };
  const users = [];
  let org, otherOrg, browser, connectionId;
  const ok = async q => { const r = await q; assert.ifError(r.error); return r.data; };
  async function req(who, orgId, path, method = 'GET', data, statuses = [200]) {
    const response = await fetch(local + '/api' + path, { method, headers: {
      Authorization: 'Bearer ' + who.token, 'Content-Type': 'application/json', ...(orgId ? { 'X-Organization-ID': orgId } : {}),
    }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    const body = await response.json();
    assert.ok(statuses.includes(response.status), method + ' ' + path + ': HTTP ' + response.status + ' ' + (body.code ?? ''));
    return body;
  }
  const as = (path, method, data, statuses) => req(owner, org, path, method, data, statuses);
  async function signIn(identity) {
    const { user } = await ok(admin.auth.admin.createUser({ ...identity, email_confirm: true }));
    users.push(user.id);
    identity.token = (await ok(session.auth.signInWithPassword(identity))).session.access_token;
    return user.id;
  }
  async function signUp(identity, name) {
    await signIn(identity);
    return (await req(identity, null, '/onboarding/organizations', 'POST', { name, intent: 'OWNER' }, [201])).organization.id;
  }
  const tech = (path, method, data, statuses) => req(technician, org, path, method, data, statuses);
  // Dispatch, then the assigned technician carries the visit through to a completed report.
  async function carryOutVisit(visit, summary) {
    const outcome = '/capability-operations/FIELD_SERVICE/records/' + visit.id + '/outcome';
    await as(outcome, 'PATCH', { status: 'DISPATCHED', outcome: 'CI dispatched', evidence: [{ type: 'SERVICE_NOTE', reference: 'CI dispatch' }] });
    for (const status of ['ACCEPTED', 'EN_ROUTE', 'ON_SITE', 'IN_PROGRESS'])
      await tech(outcome, 'PATCH', { status, outcome: 'CI technician ' + status, evidence: [{ type: 'TECHNICIAN_ATTESTATION', reference: 'CI technician ' + status }] });
    const reports = '/capability-operations/field-service/' + visit.id + '/reports';
    const report = { id: randomUUID(), workSummary: summary, materialsDisposition: 'NONE_USED', materials: [], acknowledgement: { status: 'UNAVAILABLE', note: 'Synthetic customer not present.' }, evidence: [{ type: 'SERVICE_NOTE', reference: 'CI visit report' }] };
    await tech(reports, 'POST', report);
    await tech(reports + '/complete', 'POST', { reportId: report.id });
  }
  try {
    // Migration 276 must be present; fail plainly rather than test an old schema.
    await ok(admin.from('monitoring_alerts').select('id,evidence_class,source_channel,identity_status,stale_reason,resolution_cost').limit(0));
    org = await signUp(owner, label);
    const enabled = new Set(['CUSTOMER_MANAGEMENT', 'CUSTOMER_SUPPORT', 'SITE_MANAGEMENT', 'MONITORING', 'WARRANTY', 'FIELD_SERVICE']);
    await as('/organization/context', 'PUT', { profileName: 'CI synthetic equipment', profileConfiguration: {},
      capabilities: ORGANIZATION_CAPABILITY_KEYS.map(key => ({ key, status: enabled.has(key) ? 'ENABLED' : 'DISABLED', configuration: {} })) });
    const { customer } = await as('/resources/customers', 'POST', { name: 'Synthetic equipment customer' }, [201]);
    const { site } = await as('/resources/sites', 'POST', { name: 'Synthetic shop', customerId: customer.id }, [201]);
    const serial = s => s + '-' + id.slice(0, 8);
    const { asset: victron } = await as('/resources/assets', 'POST', { assetType: 'Inverter', manufacturer: 'Victron', model: 'MultiPlus-II', serialNumber: serial('HQ'), customerId: customer.id, siteId: site.id, installedAt: '2026-03-01T08:00:00Z' }, [201]);
    const { asset: deye } = await as('/resources/assets', 'POST', { assetType: 'Inverter', manufacturer: 'Deye', model: 'SUN-5K', serialNumber: serial('DY'), customerId: customer.id, siteId: site.id, installedAt: '2026-04-01T08:00:00Z' }, [201]);
    // Victron is under warranty; the Deye warranty ended in June, so its repair falls to the customer.
    const { coverage: victronCover } = await as('/capability-operations/warranty/coverages', 'POST', { assetId: victron.id, policyReference: 'VIC-5Y-' + id.slice(0, 6), coverageType: 'Manufacturer', startsOn: '2026-01-01', endsOn: '2031-01-01', evidenceReference: 'CI synthetic certificate' }, [201]);
    await as('/capability-operations/warranty/coverages', 'POST', { assetId: deye.id, policyReference: 'DEYE-1Y-' + id.slice(0, 6), coverageType: 'Manufacturer', startsOn: '2025-07-01', endsOn: '2026-06-30', evidenceReference: 'CI synthetic certificate' }, [201]);

    // A synthetic technician joins through the existing invitation link (no email is sent).
    await signIn(technician);
    const invited = await as('/organization/members/invitations', 'POST', { email: technician.email, roleKey: 'TECHNICIAN' }, [201]);
    assert.equal(invited.delivery, 'NOT_SENT');
    await req(technician, null, '/organization/members/invitations/accept', 'POST', { token: invited.invitation.token });
    const techActor = (await ok(admin.from('actors').select('id').eq('auth_user_id', users[users.length - 1]).single())).id;

    // Brand 1, connected: a signed webhook delivers a verified reading through the same ingress any
    // manufacturer adapter uses. The credential is synthetic and exists only for this test workspace.
    const credential = randomBytes(32).toString('base64url');
    connectionId = (await ok(admin.from('integration_connections').insert({ organization_id: org, connector_key: 'ci-victron-' + id.slice(0, 8), provider_key: 'CI_EQUIPMENT_WEBHOOK', credential_digest: createHash('sha256').update(credential).digest('hex'), access_scopes: { read: true, proposed_write: false, execute: false }, display_name: 'CI synthetic monitoring' }).select('id').single())).id;
    async function webhook(sourceEventId, payload) {
      const body = JSON.stringify({ source_event_id: sourceEventId, event_type: 'EQUIPMENT_EVENT', occurred_at: payload.observedAt, payload });
      const ts = String(Math.floor(Date.now() / 1000));
      const response = await fetch(local + '/api/integrations/events', { method: 'POST', body, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + credential, 'x-enerlectra-timestamp': ts, 'x-enerlectra-signature': createHmac('sha256', credential).update(ts + '.' + body).digest('hex') } });
      assert.equal(response.status, 202, 'webhook accepted');
      return response.json();
    }
    // The shared acceptance server disables background polling for deterministic tenant-isolation tests.
    // Run the same fenced claim/project operations against only this synthetic fixture.
    const pending = await ok(admin.from('integration_event_inbox').select('id').in('status', ['RECEIVED', 'RETRY', 'PROCESSING']).limit(1));
    assert.equal(pending.length, 0, 'Peekaboo must have no unrelated pending inbox work');
    const expectedInboxIds = [];
    const faultAt = new Date(Date.now() - 10 * 60_000).toISOString();
    expectedInboxIds.push((await webhook('vic-fault-1', { manufacturer: 'Victron', serialNumber: serial('HQ'), alertCode: 'GRID_LOST', title: 'Grid input lost', severity: 'HIGH', observedAt: faultAt })).event_id);
    const duplicate = await webhook('vic-fault-1', { manufacturer: 'Victron', serialNumber: serial('HQ'), alertCode: 'GRID_LOST', title: 'Grid input lost', severity: 'HIGH', observedAt: faultAt });
    assert.equal(duplicate.duplicate, true, 'the same event twice is one event');
    assert.equal(duplicate.event_id, expectedInboxIds[0]);
    // Same serial, wrong maker: kept, but never attached to the Victron unit.
    expectedInboxIds.push((await webhook('vic-mismatch-1', { manufacturer: 'Growatt', serialNumber: serial('HQ'), alertCode: 'GRID_LOST', title: 'Grid input lost', severity: 'HIGH', observedAt: faultAt })).event_id);
    // An older reading arriving after the newer one is marked as overtaken.
    expectedInboxIds.push((await webhook('vic-old-1', { manufacturer: 'Victron', serialNumber: serial('HQ'), alertCode: 'GRID_LOST', title: 'Grid input lost (late copy)', severity: 'HIGH', observedAt: new Date(Date.now() - 60 * 60_000).toISOString() })).event_id);

    const queued = await ok(admin.from('integration_event_inbox').select('id,organization_id,connector_key,status').in('status', ['RECEIVED', 'RETRY', 'PROCESSING']).limit(4));
    assert.deepEqual(queued.map(row => row.id).sort(), [...expectedInboxIds].sort(), 'only this fixture is eligible for claim');
    assert.ok(queued.every(row => row.organization_id === org && row.connector_key === 'ci-victron-' + id.slice(0, 8) && row.status === 'RECEIVED'));
    const claims = await ok(admin.rpc('claim_integration_events', { p_limit: 3, p_lease_seconds: 60, p_max_attempts: 8 }));
    assert.deepEqual(claims.map(row => row.id).sort(), [...expectedInboxIds].sort(), 'claim only the three synthetic events');
    for (const inboxId of expectedInboxIds) {
      const claim = claims.find(row => row.id === inboxId);
      assert.ok(claim?.lease_token);
      const projected = await ok(admin.rpc('project_integration_event', { p_event_id: inboxId, p_lease_token: claim.lease_token }));
      assert.equal(projected.length, 1, 'projection committed under the real lease');
      assert.ok(projected[0].observation_id && projected[0].event_id);
    }
    const completed = await ok(admin.from('integration_event_inbox').select('id,status,lease_token').in('id', expectedInboxIds));
    assert.equal(completed.length, 3);
    assert.ok(completed.every(row => row.status === 'PROCESSED' && row.lease_token === null));
    const rows = await ok(admin.from('monitoring_alerts').select('*').eq('organization_id', org).eq('source_channel', 'WEBHOOK'));
    assert.equal(rows.length, 3, 'three distinct webhook reports were projected (the duplicate was not)');
    const bySource = Object.fromEntries(rows.map(r => [r.source_event_id, r]));
    assert.equal(bySource['vic-fault-1'].asset_id, victron.id);
    assert.equal(bySource['vic-fault-1'].evidence_class, 'VERIFIED_TELEMETRY');
    assert.equal(bySource['vic-fault-1'].source_connection_id, connectionId);
    assert.equal(bySource['vic-mismatch-1'].asset_id, null);
    assert.equal(bySource['vic-mismatch-1'].identity_status, 'MISMATCH');
    assert.equal(bySource['vic-old-1'].stale_reason, 'OLDER_THAN_LATEST');

    // A signed-in person cannot pass off a report as a verified reading.
    const forged = await as('/capability-operations/monitoring/events', 'POST', { sourceKey: 'ci', sourceEventId: 'forged', alertCode: 'X', title: 'Forged reading', severity: 'HIGH', observedAt: faultAt, assetId: victron.id, evidenceClass: 'VERIFIED_TELEMETRY' }, [422]);
    assert.equal(forged.code, 'EQUIPMENT_TELEMETRY_REQUIRES_CONNECTION');

    // Brand 1 lifecycle: Ellie points to a case; opening it fills customer, site and equipment from the unit.
    let life = await as('/resources/assets/' + victron.id + '/lifecycle');
    assert.equal(life.readings.state, 'LIVE');
    assert.equal(life.warranty.state, 'COVERED');
    assert.equal(life.nextAction.kind, 'OPEN_CASE');
    const fault = life.nextAction.recordId;
    const opened = await as('/capability-operations/monitoring/records/' + fault + '/case', 'POST', {}, [201]);
    assert.equal(opened.case.customer_id, customer.id); assert.equal(opened.case.asset_id, victron.id);
    assert.equal((await as('/capability-operations/monitoring/records/' + fault + '/case', 'POST', {})).duplicate, true);
    life = await as('/resources/assets/' + victron.id + '/lifecycle');
    assert.equal(life.nextAction.kind, 'ARRANGE_VISIT');
    assert.equal(life.suggestedTechnician.actorId, techActor, 'with no history, Ellie suggests the technician by role');
    const visitBody = (purpose, start) => ({ purpose, assignedTo: life.suggestedTechnician.actorId, scheduledStart: start, scheduledEnd: new Date(Date.parse(start) + 2 * 3600_000).toISOString() });
    const victronVisit = (await as('/capability-operations/service-cases/CUSTOMER_SUPPORT/' + opened.case.id + '/visits', 'POST', { id: randomUUID(), ...visitBody('Repair: Grid input lost', new Date(Date.now() + 3600_000).toISOString()) })).visit;
    assert.equal(victronVisit.asset_id, victron.id); assert.equal(victronVisit.assigned_to, techActor);
    assert.equal((await as('/resources/assets/' + victron.id + '/lifecycle')).nextAction.kind, 'WAIT_FOR_VISIT');
    await tech('/resources/assets/' + victron.id + '/lifecycle', 'GET', undefined, [200, 403]);
    await carryOutVisit(victronVisit, 'Replaced the AC input relay on the Victron unit.');

    // After the visit, the fault date falls inside the Victron warranty, so Ellie points to a claim.
    life = await as('/resources/assets/' + victron.id + '/lifecycle');
    assert.equal(life.nextAction.kind, 'RAISE_WARRANTY_CLAIM');
    const claim = await as('/capability-operations/monitoring/records/' + fault + '/warranty-claim', 'POST', {}, [201]);
    assert.match(claim.claim.details.policyReference, /^VIC-5Y/);
    const warrantyWithoutDecision = await as('/capability-operations/monitoring/records/' + fault + '/resolution', 'POST', { outcome: 'Replaced the AC input relay', evidence: [{ type: 'FIX_EVIDENCE', reference: 'CI visit report' }], cost: { amount: 1200, currency: 'ZMW', borneBy: 'WARRANTY' } }, [409]);
    assert.equal(warrantyWithoutDecision.code, 'WARRANTY_DECISION_REQUIRED');
    await as('/capability-operations/WARRANTY/records/' + claim.claim.id + '/outcome', 'PATCH', { status: 'UNDER_REVIEW', outcome: 'CI review started', evidence: [{ type: 'SERVICE_NOTE', reference: 'CI review' }] });
    const approved = await as('/capability-operations/warranty/records/' + claim.claim.id + '/decision', 'POST', { decision: 'APPROVED', coverageId: victronCover.id, note: 'Fault date inside the manufacturer warranty.', evidenceReference: 'CI synthetic approval' }, [201]);
    assert.equal(approved.record.status, 'APPROVED');
    assert.equal(approved.review.coverageId, victronCover.id);
    assert.equal((await as('/resources/assets/' + victron.id + '/lifecycle')).nextAction.kind, 'RECORD_RESOLUTION');
    await as('/capability-operations/monitoring/records/' + fault + '/resolution', 'POST', { outcome: 'Replaced the AC input relay', evidence: [{ type: 'FIX_EVIDENCE', reference: 'CI visit report' }], cost: { amount: 1200, currency: 'ZMW', borneBy: 'WARRANTY' } });
    life = await as('/resources/assets/' + victron.id + '/lifecycle');
    assert.equal(life.resolved[0].borneBy, 'WARRANTY'); assert.equal(life.resolved[0].cost, 1200);

    // Brand 2, offline: no connection; the only report is what the customer said on WhatsApp.
    await as('/capability-operations/monitoring/events', 'POST', { sourceKey: 'ci-whatsapp', sourceEventId: 'dy-1', alertCode: 'NO_OUTPUT', title: 'Customer says the inverter shows a red light', severity: 'MEDIUM', observedAt: new Date().toISOString(), manufacturer: 'Deye', serialNumber: serial('DY'), evidenceClass: 'CUSTOMER_REPORT', channel: 'WHATSAPP' }, [201]);
    let offline = await as('/resources/assets/' + deye.id + '/lifecycle');
    assert.equal(offline.readings.state, 'NOT_CONNECTED');
    assert.equal(offline.reports[0].evidence, 'CUSTOMER_REPORT');
    assert.equal(offline.reports[0].channel, 'WHATSAPP');
    assert.equal(offline.warranty.state, 'EXPIRED');
    assert.equal(offline.nextAction.kind, 'OPEN_CASE', 'the open case belongs to the other unit, so this one needs its own');
    const deyeFault = offline.nextAction.recordId;
    const deyeCase = await as('/capability-operations/monitoring/records/' + deyeFault + '/case', 'POST', {}, [201]);
    offline = await as('/resources/assets/' + deye.id + '/lifecycle');
    assert.equal(offline.nextAction.kind, 'ARRANGE_VISIT');
    assert.equal(offline.suggestedTechnician.actorId, techActor);
    assert.match(offline.suggestedTechnician.reason, /worked at this site/, 'the technician who just worked here is preferred');
    // Dispatch from the equipment page on a phone-sized screen: Ellie's suggested technician, one tap.
    browser = await openNativeSupportBrowser({ backend: local, organizationId: org, caseId: opened.case.id, url, anon });
    const page = await browser.openWorkspace(owner);
    const base = new URL(page.url()).origin + '/workspace/capabilities/SITE_MANAGEMENT?assetId=';
    await page.goto(base + deye.id);
    const deyeStands = page.getByRole('region', { name: 'Where it stands' });
    await deyeStands.getByText('Arrange a site visit').first().waitFor();
    await deyeStands.getByText(/Suggested technician:/).waitFor();
    await deyeStands.getByRole('button', { name: /^Arrange visit with / }).click();
    await deyeStands.getByText(/Visit arranged with /).waitFor();
    await deyeStands.getByText('A site visit is arranged').waitFor();
    const deyeVisits = await as('/capability-operations/service-cases/CUSTOMER_SUPPORT/' + deyeCase.case.id + '/visits');
    assert.equal(deyeVisits.total, 1);
    const deyeVisit = deyeVisits.visits[0].visit;
    assert.equal(deyeVisit.assigned_to, techActor, 'the visit went to the suggested technician');
    await carryOutVisit(deyeVisit, 'Reset the Deye inverter after a grid surge and checked the DC isolator.');
    offline = await as('/resources/assets/' + deye.id + '/lifecycle');
    assert.equal(offline.nextAction.kind, 'RECORD_RESOLUTION', 'out of warranty, so no claim is suggested');
    const refused = await as('/capability-operations/monitoring/records/' + deyeFault + '/warranty-claim', 'POST', {}, [409]);
    assert.equal(refused.code, 'WARRANTY_NOT_COVERED');
    const resolved = await as('/capability-operations/monitoring/records/' + deyeFault + '/resolution', 'POST', { outcome: 'Reset the inverter after a grid surge', evidence: [{ type: 'FIX_EVIDENCE', reference: 'CI visit report' }], cost: { amount: 150, currency: 'ZMW', borneBy: 'CUSTOMER' } });
    assert.equal(resolved.record.status, 'RESOLVED');
    const after = await as('/resources/assets/' + deye.id + '/lifecycle');
    assert.equal(after.resolved[0].cost, 150); assert.equal(after.resolved[0].borneBy, 'CUSTOMER');

    // Another workspace sees none of it.
    otherOrg = await signUp(outsider, label + ' (other)');
    await req(outsider, otherOrg, '/resources/assets/' + victron.id + '/lifecycle', 'GET', undefined, [404]);
    await req(outsider, otherOrg, '/capability-operations/monitoring/records/' + fault + '/case', 'POST', {}, [404, 409]);

    // Both brands' pages after the repair, on the same phone-sized screen.
    await page.goto(base + victron.id);
    const stands = page.getByRole('region', { name: 'Where it stands' });
    await stands.getByText(/ZMW 1200.00 · paid by warranty/).first().waitFor();
    await stands.getByText(/Verified reading from the connected system/).first().waitFor();
    await stands.getByText(/older than the latest report/).first().waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no sideways scrolling at 390px');
    await page.goto(base + deye.id);
    await page.getByText('No connected monitoring. Reports come from staff and the customer.').first().waitFor();
    await page.getByText(/Customer report by WhatsApp/).first().waitFor();
    await page.getByText(/ZMW 150.00 · paid by customer/).first().waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no sideways scrolling at 390px');
  } finally {
    try { await browser?.close(); } finally {
      // Terminally mark only this abandoned synthetic fixture, preserving the test's evidence.
      let cleanupError;
      if (org && connectionId) {
        const abandoned = await admin.from('integration_event_inbox').update({ status: 'DEAD_LETTER', lease_token: null, lease_expires_at: null, next_attempt_at: null, last_error_code: 'CI_SYNTHETIC_FIXTURE_ABORTED', updated_at: new Date().toISOString() })
          .eq('organization_id', org).eq('connector_key', 'ci-victron-' + id.slice(0, 8)).eq('event_type', 'EQUIPMENT_EVENT')
          .in('source_event_id', ['vic-fault-1', 'vic-mismatch-1', 'vic-old-1']).in('status', ['RECEIVED', 'RETRY', 'PROCESSING']);
        cleanupError = abandoned.error;
      }
      for (const o of [org, otherOrg].filter(Boolean)) {
        if (connectionId && o === org) await admin.from('integration_connections').update({ status: 'REVOKED' }).eq('id', connectionId);
        await admin.from('organizations').update({ status: 'ARCHIVED' }).eq('id', o);
      }
      await session.auth.signOut({ scope: 'local' });
      for (const user of users) await admin.auth.admin.deleteUser(user);
      assert.ifError(cleanupError);
    }
  }
});
