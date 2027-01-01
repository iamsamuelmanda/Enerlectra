import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { assertTestDatabase } from './test-database.mjs';
import { ORGANIZATION_CAPABILITY_KEYS } from '../../server/src/services/organizationCapabilityRegistry.ts';

/** One synthetic business on a throwaway database, driven through the same API the screens use. */
export async function businessJourney(name, workAreas, origin = process.env.ONBOARDING_TEST_API_URL) {
  const url = process.env.SUPABASE_TEST_URL; assertTestDatabase(url);
  const api = new URL(origin); assert.equal(api.hostname, '127.0.0.1');
  const plain = { auth: { persistSession: false, autoRefreshToken: false } };
  const admin = createClient(url, process.env.SUPABASE_TEST_SERVICE_ROLE_KEY, plain);
  const id = () => crypto.randomUUID(), users = [], sessions = [];
  const ok = async query => { const result = await query; assert.ifError(result.error); return result.data; };
  let org = null;
  async function call(who, path, method = 'GET', body, expected) {
    const response = await fetch(api.origin + '/api' + path, { method, headers: { ...(who ? { Authorization: 'Bearer ' + who.token } : {}), 'Content-Type': 'application/json', ...(org && who ? { 'X-Organization-ID': org } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const data = await response.json();
    if (expected) assert.equal(response.status, expected, method + ' ' + path + ' ' + JSON.stringify(data).slice(0, 300));
    else assert.ok(response.ok, method + ' ' + path + ' HTTP ' + response.status + ' ' + JSON.stringify(data).slice(0, 300));
    return data;
  }
  async function person() {
    const email = 'ci-journey-' + id() + '@example.invalid', password = 'Journey!Aa9-' + id();
    users.push((await ok(admin.auth.admin.createUser({ email, password, email_confirm: true }))).user.id);
    const client = createClient(url, process.env.SUPABASE_TEST_ANON_KEY, plain); sessions.push(client);
    return { email, client, token: (await ok(client.auth.signInWithPassword({ email, password }))).session.access_token };
  }
  const owner = await person();
  const created = (await call(owner, '/onboarding/organizations', 'POST', { name: name + ' ' + id(), intent: 'OWNER' }, 201)).organization.id;
  org = created;
  await call(owner, '/organization/context', 'PUT', { profileName: name, profileConfiguration: {}, capabilities: ORGANIZATION_CAPABILITY_KEYS.map(key => ({ key, status: workAreas.includes(key) ? 'ENABLED' : 'DISABLED', configuration: {} })) });
  const colleague = await person();
  const invited = await call(owner, '/organization/members/invitations', 'POST', { email: colleague.email, roleKey: 'OPERATOR' }, 201);
  org = null; await call(colleague, '/organization/members/invitations/accept', 'POST', { token: invited.invitation.token }); org = created;
  const ownerActor = (await ok(admin.from('actors').select('id').eq('auth_user_id', users[0]).single())).id;
  const homeOf = async who => (await call(who, '/capability-operations/native-responsibilities')).items;
  // Ellie, in one conversation, as the person at the keyboard uses her.
  let conversation = null;
  const ask = async (message, who = owner) => {
    conversation ??= (await call(who, '/intelligence/ellie/conversations', 'POST', { title: name })).conversation.id;
    return call(who, '/intelligence/ellie', 'POST', { message, conversationId: conversation });
  };
  /** Ellie prepared something: a colleague approves the exact values and the worker carries it out. Nothing is saved before that. */
  async function approveAndRun(action, saved) {
    const path = '/intelligence/ellie/execution-requests/' + action.actionId;
    await call(owner, path, 'POST', { conversationId: conversation }, 202);
    const until = async (what, read) => { for (let tries = 0; tries < 80; tries++) { const found = await read(); if (found) return found; await new Promise(resolve => setTimeout(resolve, 500)); } assert.fail('Timed out waiting for ' + what); };
    const review = await until('the approval', async () => (await call(approver, '/agent-approvals')).approvals.find(item => item.canApprove && JSON.stringify(item.expectedActionTarget ?? null).includes(action.target.productId)));
    assert.equal((await call(owner, '/agent-approvals')).approvals.find(item => item.id === review.id)?.canApprove, false, 'nobody approves their own request');
    assert.equal(await saved(), 0, 'nothing is saved before approval');
    await call(approver, '/agent-approvals/' + review.id + '/decision', 'POST', { decision: 'APPROVED', expectedActionTarget: review.expectedActionTarget });
    await until('the work', async () => (await call(owner, path)).executionStatus === 'SUCCEEDED');
    assert.equal(await saved(), 1, 'one approval saves one record');
    return () => call(owner, path);
  }
  // A second owner, because only someone with authority may approve.
  const approver = await person();
  org = null; await call(approver, '/onboarding/organizations', 'POST', { name: 'Own ' + id(), intent: 'OWNER' }, 201); org = created;
  const approverActor = (await ok(admin.from('actors').select('id').eq('auth_user_id', users.at(-1)).single())).id;
  const ownerRole = (await ok(admin.from('memberships').select('role_id').eq('organization_id', created).eq('actor_id', ownerActor).single())).role_id;
  await ok(admin.from('memberships').insert({ organization_id: created, actor_id: approverActor, role_id: ownerRole }));
  return { ask, approveAndRun, approver, admin, ok, id, call, owner, colleague, person, ownerActor, org: created, homeOf,
    async sees(text, who = owner) { const items = await homeOf(who); const item = items.find(entry => (entry.title + ' — ' + entry.nextStep).includes(text)); assert.ok(item, 'Home should say “' + text + '”. It says: ' + JSON.stringify(items.map(entry => entry.title + ' — ' + entry.nextStep))); return item; },
    async silent(text, who = owner) { assert.ok(!(await homeOf(who)).some(entry => (entry.title + ' — ' + entry.nextStep).includes(text)), 'Home should no longer say “' + text + '”'); },
    async finish() {
      for (const client of sessions) await client.auth.signOut();
      const own = (await ok(admin.from('memberships').select('organization_id').eq('actor_id', approverActor))).map(row => row.organization_id);
      await ok(admin.from('organizations').update({ status: 'ARCHIVED' }).in('id', own));
      const result = await admin.from('organizations').update({ status: 'ARCHIVED' }).eq('id', created); assert.ifError(result.error);
      for (const user of users) assert.ifError((await admin.auth.admin.deleteUser(user)).error);
    } };
}
