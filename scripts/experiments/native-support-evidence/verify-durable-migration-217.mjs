import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const entry = process.env.ENERLECTRA_PGLITE_ENTRY;
if (!entry) throw new Error('Set ENERLECTRA_PGLITE_ENTRY to the local PGlite entry file');
const { PGlite } = await import(pathToFileURL(entry).href);
const sql = await readFile(new URL('../../../supabase/v2/migrations/217_native_support_evidence_review.sql', import.meta.url), 'utf8');
const id = i => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
const [org, actor, person, membership, role, customer, supportCase, connection, contact, message] =
  Array.from({ length: 10 }, (_, i) => id(i + 1));

async function baseline(db) {
  await db.exec(`
    create schema auth;
    create schema private;
    create schema supabase_migrations;
    create role anon;
    create role authenticated;
    create role service_role;
    create function auth.uid() returns uuid language sql stable as
      $$select nullif(current_setting('fixture.auth_user',true),'')::uuid$$;
    create function auth.jwt() returns jsonb language sql stable as
      $$select jsonb_build_object('role',current_setting('fixture.auth_role',true))$$;
    grant usage on schema auth to authenticated;
    create table supabase_migrations.schema_migrations(version text);
    insert into supabase_migrations.schema_migrations values ('test-prior-history');
    create table public.organizations(id uuid primary key, status text);
    create table public.actors(id uuid primary key, auth_user_id uuid, status text, actor_type text);
    create table public.memberships(id uuid primary key, organization_id uuid, actor_id uuid, status text);
    create table public.permissions(id uuid primary key,key text);
    create table public.membership_roles(membership_id uuid,role_id uuid);
    create table public.role_permissions(role_id uuid,permission_id uuid);
    create table public.organization_capabilities(organization_id uuid,capability_key text,status text);
    create table public.organization_policies(organization_id uuid,policy_key text,status text,value jsonb,effective_from timestamptz,effective_to timestamptz);
    create table public.customer_support_cases(organization_id uuid,id uuid,customer_id uuid,status text,outcome text,
      primary key(organization_id,id));
    create table public.integration_connections(id uuid,organization_id uuid,status text,access_scopes jsonb,provider_key text,credential_ciphertext text);
    create table public.communication_contacts(id uuid,organization_id uuid,connection_id uuid,channel text,verification_status text,customer_id uuid);
    create table public.communication_messages(id uuid,organization_id uuid,connection_id uuid,contact_id uuid,channel text);
    create table public.agent_runs(id uuid);
    create table public.agent_steps(id uuid);
    create table public.actions(id uuid);
    create table public.action_attempts(id uuid);
    create table public.agent_approval_requests(id uuid);
    -- Required function existence, not a simulated system approval. This test never invokes it.
    create function private.require_ellie_operational_principal(uuid) returns uuid language plpgsql as
      $$begin raise exception 'Not a system-execution fixture'; end$$;
    insert into public.organizations values ('${org}','ACTIVE');
    insert into public.actors values ('${actor}','${person}','ACTIVE','HUMAN');
    insert into public.memberships values ('${membership}','${org}','${actor}','ACTIVE');
    insert into public.permissions values ('${id(11)}','customer.read'),('${id(12)}','customer.write'),('${id(13)}','communication.read');
    insert into public.membership_roles values ('${membership}','${role}');
    insert into public.role_permissions values ('${role}','${id(11)}'),('${role}','${id(12)}'),('${role}','${id(13)}');
    insert into public.organization_capabilities values ('${org}','CUSTOMER_SUPPORT','ENABLED');
    insert into public.customer_support_cases values ('${org}','${supportCase}','${customer}','OPEN',null);
    insert into public.integration_connections values ('${connection}','${org}','ACTIVE','{"read":true}','GOOGLE_WORKSPACE',null);
    insert into public.communication_contacts values ('${contact}','${org}','${connection}','EMAIL','VERIFIED','${customer}');
    insert into public.communication_messages values ('${message}','${org}','${connection}','${contact}','EMAIL');
    set fixture.auth_user = '${person}';
    set fixture.auth_role = 'authenticated';
  `);
  for (const [file,name] of [
    ['203_tenant_access_hardening.sql', 'private.enforce_action_integrity'],
    ['208_reviewed_native_customer_approvals.sql', 'public.decide_agent_approval_with_target'],
  ]) {
    const text = await readFile(new URL('../../../supabase/v2/migrations/'+file, import.meta.url), 'utf8');
    const i = text.toLowerCase().indexOf('create or replace function '+name+'(');
    assert.ok(i >= 0);
    const body = text.slice(i).match(/\bas\s+(\$[a-zA-Z_]*\$)/i);
    assert.ok(body);
    const end = text.indexOf(body[1]+';', i+body.index+body[0].length);
    assert.ok(end >= 0);
    await db.exec(text.slice(i,end+body[1].length+1));
  }
}

test('the exact 217 file installs without test helpers or opt-in and preserves database authority', async () => {
  const db = new PGlite();
  try {
    await baseline(db);
    await db.exec(sql);
    const state = (await db.query(`select
      to_regclass('private.support_case_evidence_links') is not null as installed,
      to_regprocedure('public.native_support_fixture_browser_required()') is not null as test_helper,
      (select count(*)::int from public.organization_policies) as policies,
      (select version from supabase_migrations.schema_migrations) as history,
      has_table_privilege('authenticated','private.support_case_evidence_links','SELECT') as direct_read,
      has_table_privilege('service_role','private.support_case_evidence_links','INSERT') as direct_write,
      has_function_privilege('authenticated','public.queue_ellie_support_evidence_review(uuid,uuid,uuid)','EXECUTE') as staff_queue,
      has_function_privilege('anon','public.queue_ellie_support_evidence_review(uuid,uuid,uuid)','EXECUTE') as anonymous_queue,
      has_function_privilege('authenticated','public.execute_ellie_attach_support_evidence(uuid,uuid,uuid,uuid,uuid,uuid,text)','EXECUTE') as staff_execute,
      has_function_privilege('service_role','public.execute_ellie_attach_support_evidence(uuid,uuid,uuid,uuid,uuid,uuid,text)','EXECUTE') as worker_execute`)).rows[0];
    assert.deepEqual(state, { installed:true, test_helper:false, policies:0, history:'test-prior-history',
      direct_read:false, direct_write:false, staff_queue:true, anonymous_queue:false, staff_execute:false, worker_execute:true });
  } finally { await db.close(); }
});

test('after explicit test opt-in, staff attachment rechecks provider authorization and replay keeps one link', async () => {
  const db = new PGlite();
  try {
    await baseline(db);
    await db.exec(sql);
    const attach = async () => (await db.query('select public.attach_native_support_evidence($1,$2,$3,$4,$5) as result',
      [org, supportCase, customer, 'communication.message', message])).rows[0].result;
    await db.exec('set role authenticated');
    await assert.rejects(attach(), /SUPPORT_EVIDENCE_FORBIDDEN/);
    await db.exec('reset role');
    await db.query("insert into public.organization_policies values ($1,'support_evidence_attachment_enabled','ACTIVE','true',now(),null)", [org]);
    await db.exec('set role authenticated');
    await assert.rejects(attach(), /EVIDENCE_SOURCE_UNAVAILABLE/);
    await db.exec('reset role');
    // This is synthetic persisted authorization metadata, not a real provider token.
    await db.query("update public.integration_connections set credential_ciphertext='synthetic-fixture-value' where id=$1", [connection]);
    await db.exec('set role authenticated');
    const first = await attach();
    assert.equal(first.duplicate, false);
    assert.deepEqual(await attach(), { ...first, duplicate:true });
    await db.exec('reset role');
    assert.deepEqual((await db.query("select status,outcome,(select count(*)::int from private.support_case_evidence_links) as links from public.customer_support_cases")).rows,
      [{status:'OPEN',outcome:null,links:1}]);
  } finally { await db.close(); }
});

test('the migration refuses an incompatible approval definition and rolls back installation',async () => {
  const db = new PGlite();
  try {
    await baseline(db);
    await db.exec(`create or replace function public.decide_agent_approval_with_target(
      p_approval_id uuid,p_organization_id uuid,p_decision text,p_decision_reason text default null,p_expected_action_target jsonb default null
    ) returns jsonb language sql as $$ select '{}'::jsonb $$;`);
    await assert.rejects(db.exec(sql), /NATIVE_SUPPORT_APPROVAL_BASELINE_CHANGED/);
    await db.exec('rollback');
    assert.equal((await db.query("select to_regclass('private.support_case_evidence_links') as links")).rows[0].links, null);
  } finally { await db.close(); }
});

test('the exact comment-only Peekaboo guard variant is accepted without removing behavior', async () => {
  const db = new PGlite();
  try {
    await baseline(db);
    await db.exec(await readFile(new URL('./action-guard-baseline.fixture.sql', import.meta.url), 'utf8'));
    await db.exec(sql);
    assert.equal((await db.query("select to_regclass('private.support_case_evidence_links') is not null as installed")).rows[0].installed,true);
  } finally { await db.close(); }
});

test('217 refuses an installed fixture and unrecognized guards', async () => {
  const db = new PGlite();
  try {
    await baseline(db);
    await db.exec('create table private.native_support_fixture_marker(id uuid)');
    await assert.rejects(db.exec(sql), /NATIVE_SUPPORT_TEMPORARY_FIXTURE_PRESENT/);
    await db.exec('rollback');
    await db.exec('drop table private.native_support_fixture_marker');
    await db.exec(`create or replace function private.enforce_action_integrity() returns trigger language plpgsql as
      $$begin raise exception 'Unrecognized baseline for local rollback test'; end$$;`);
    await assert.rejects(db.exec(sql), /NATIVE_SUPPORT_ACTION_GUARD_BASELINE_CHANGED/);
    await db.exec('rollback');
    assert.equal((await db.query("select to_regclass('private.support_case_evidence_links') as links")).rows[0].links, null);
  } finally { await db.close(); }
});
