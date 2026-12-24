import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {assembleSupportFixture} from './assemble-signed-in-fixture.mjs';
const entry=process.env.ENERLECTRA_PGLITE_ENTRY;
if(!entry)throw new Error('Set ENERLECTRA_PGLITE_ENTRY to the local PGlite entry file');
const {PGlite}=await import(pathToFileURL(entry).href);
const cohort='00000000-0000-4000-8000-000000000001';
const other='00000000-0000-4000-8000-000000000099';

test('fixture install and exact rollback are atomic and preserve an unrelated row',async()=>{
 const db=new PGlite();
 try{
  await db.exec(`
create schema private;
create schema auth;
create schema supabase_migrations;
create role anon;
create role authenticated;
create role service_role;
create table supabase_migrations.schema_migrations(version text);
insert into supabase_migrations.schema_migrations values ('20261204202005');
create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
create function auth.jwt() returns jsonb language sql as $$ select '{"role":"service_role"}'::jsonb $$;
create table public.organizations(id uuid primary key,status text,name text);
insert into public.organizations values ('${other}','ACTIVE','Unrelated fixture row');
create table public.actors(id uuid,auth_user_id uuid,status text);
create table public.memberships(id uuid,organization_id uuid,actor_id uuid,status text);
create table public.membership_roles(membership_id uuid,role_id uuid);
create table public.role_permissions(role_id uuid,permission_id uuid);
create table public.permissions(id uuid,key text);
create table public.organization_capabilities(organization_id uuid,capability_key text,status text);
create table public.organization_policies(policy_key text);
create table public.customer_support_cases(organization_id uuid,id uuid,primary key(organization_id,id));
create table public.agent_runs(id uuid);
create table public.agent_steps(id uuid);
create table public.actions(id uuid);
create table public.action_attempts(id uuid);
create table public.agent_approval_requests(id uuid);
`);
  for(const file of ['action-guard-baseline.fixture.sql','reviewed-approval-baseline.fixture.sql']){
   await db.exec(await readFile(new URL('./'+file,import.meta.url),'utf8'));
  }
  const {setup,teardown}=await assembleSupportFixture(cohort);
  await db.exec(setup);
  assert.equal((await db.query('select public.native_support_fixture_status() as id')).rows[0].id,cohort);
  assert.equal((await db.query("select public.native_support_fixture_browser_required() as required")).rows[0].required,true);
  assert.deepEqual((await db.query(`select has_function_privilege('authenticated','public.native_support_fixture_browser_required()','EXECUTE') as caller,
     has_function_privilege('service_role','public.native_support_fixture_browser_required()','EXECUTE') as runner`)).rows,[{caller:false,runner:true}]);
  await assert.rejects(db.exec((await assembleSupportFixture(other)).teardown),/NATIVE_SUPPORT_TEST_TEARDOWN_REFUSED/);
  await db.exec('rollback');
  await db.exec(teardown);
  const {rows}=await db.query("select to_regclass('private.support_case_evidence_links') as store,to_regprocedure('public.native_support_fixture_status()') as marker,to_regprocedure('public.native_support_fixture_browser_required()') as browser");
  assert.deepEqual(rows,[{store:null,marker:null,browser:null}]);
  assert.deepEqual((await db.query('select name from public.organizations')).rows,[{name:'Unrelated fixture row'}]);
 }finally{await db.close();}
});
