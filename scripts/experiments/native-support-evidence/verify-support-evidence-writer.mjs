import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const entry = process.env.ENERLECTRA_PGLITE_ENTRY;
if (!entry) throw new Error('Set ENERLECTRA_PGLITE_ENTRY to the local PGlite entry file');
const { PGlite } = await import(pathToFileURL(entry).href);
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const [org, other, actor, authUser, membership, role, read, write, comm,
  customer, wrongCustomer, target, second, connection, emailContact, whatsappContact, email, whatsapp, closed] =
  Array.from({length:19}, (_,i) => id(i+1));

const bootstrap = `
create schema private;
create schema auth;
create role anon;
create role authenticated;
create role service_role;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('fixture.auth_user', true),'')::uuid $$;
create function auth.jwt() returns jsonb language sql stable as
  $$ select jsonb_build_object('role',current_setting('fixture.auth_role',true)) $$;
create table public.organizations(id uuid primary key,status text);
create table public.actors(id uuid primary key,auth_user_id uuid unique,status text);
create table public.memberships(id uuid primary key,organization_id uuid,actor_id uuid,status text);
create table public.permissions(id uuid primary key,key text);
create table public.membership_roles(membership_id uuid,role_id uuid,primary key(membership_id,role_id));
create table public.role_permissions(role_id uuid,permission_id uuid,primary key(role_id,permission_id));
create table public.organization_capabilities(organization_id uuid,capability_key text,status text);
create table public.organization_policies(organization_id uuid,policy_key text,status text,value jsonb,
  effective_from timestamptz,effective_to timestamptz);
create table public.customer_support_cases(organization_id uuid,id uuid,customer_id uuid,status text,
  outcome text, primary key(organization_id,id));
create table public.integration_connections(id uuid,organization_id uuid,status text,access_scopes jsonb);
create table public.communication_contacts(id uuid,organization_id uuid,connection_id uuid,channel text,verification_status text,customer_id uuid);
create table public.communication_messages(id uuid,organization_id uuid,connection_id uuid,contact_id uuid,channel text);
insert into organizations values ('${org}','ACTIVE'),('${other}','ACTIVE');
insert into actors values ('${actor}','${authUser}','ACTIVE');
insert into memberships values ('${membership}','${org}','${actor}','ACTIVE');
insert into permissions values ('${read}','customer.read'),('${write}','customer.write'),('${comm}','communication.read');
insert into membership_roles values ('${membership}','${role}');
insert into role_permissions values ('${role}','${read}'),('${role}','${write}'),('${role}','${comm}');
insert into organization_capabilities values ('${org}','CUSTOMER_SUPPORT','ENABLED');
insert into customer_support_cases values
  ('${org}','${target}','${customer}','OPEN',null),
  ('${other}','${second}','${customer}','OPEN',null),
  ('${org}','${closed}','${customer}','CLOSED','Fixture outcome');
insert into integration_connections values ('${connection}','${org}','ACTIVE','{"read":true}');
insert into communication_contacts values
  ('${emailContact}','${org}','${connection}','EMAIL','VERIFIED','${customer}'),
  ('${whatsappContact}','${org}','${connection}','WHATSAPP','VERIFIED','${customer}');
insert into communication_messages values
  ('${email}','${org}','${connection}','${emailContact}','EMAIL'),
  ('${whatsapp}','${org}','${connection}','${whatsappContact}','WHATSAPP');
set fixture.auth_user='${authUser}';
set fixture.auth_role='authenticated';
`;

test('the real transaction retains evidence without overwriting a native Support case', async (t) => {
  const db = new PGlite();
  try {
    await db.exec(bootstrap);
    await db.exec(await readFile(new URL('./support-evidence-writer.sql', import.meta.url), 'utf8'));
    const attach = async (source = email, { organizationId = org, caseId = target, expected = customer, kind = 'communication.message' } = {}) =>
      (await db.query('select private.attach_support_case_evidence($1,$2,$3,$4,$5) as result',
        [organizationId,caseId,expected,kind,source])).rows[0].result;
    await t.test('Gmail and WhatsApp writes retain attributable links; replay returns the same link', async () => {
      const first = await attach(), again = await attach(), second = await attach(whatsapp);
      assert.equal(first.duplicate,false);
      assert.deepEqual(again,{...first,duplicate:true});
      assert.notEqual(second.evidenceLinkId, first.evidenceLinkId);
      assert.deepEqual((await db.query('select case_id,source_record_id,attached_by_actor_id from private.support_case_evidence_links order by source_record_id')).rows,
        [email,whatsapp].map(source_record_id => ({case_id:target,source_record_id,attached_by_actor_id:actor})));
      assert.deepEqual((await db.query('select status,outcome from public.customer_support_cases where id=$1',[target])).rows,[{status:'OPEN',outcome:null}]);
    });
    await t.test('wrong tenant, stale case identity, missing source and closed case are rejected', async () => {
      await assert.rejects(attach(email,{organizationId:other,caseId:second}),/SUPPORT_EVIDENCE_FORBIDDEN/);
      await assert.rejects(attach(email,{caseId:second}),/SUPPORT_CASE_UNAVAILABLE/);
      await assert.rejects(attach(email,{expected:wrongCustomer}),/SUPPORT_CASE_UNAVAILABLE/);
      await assert.rejects(attach(id(85)),/EVIDENCE_SOURCE_UNAVAILABLE/);
      await assert.rejects(attach(email,{kind:'new.provider.unregistered'}),/EVIDENCE_SOURCE_UNAVAILABLE/);
      await assert.rejects(attach(email,{caseId:closed}),/SUPPORT_CASE_NOT_OPEN/);
    });
    await t.test('the write rechecks verified identity, connection consent and current grants', async () => {
      await db.query('update communication_contacts set customer_id=$1 where id=$2',[wrongCustomer,emailContact]);
      await assert.rejects(attach(),/SUPPORT_CASE_CUSTOMER_MISMATCH/);
      await db.query("update communication_contacts set customer_id=$1,verification_status='PENDING' where id=$2",[customer,emailContact]);
      await assert.rejects(attach(),/EVIDENCE_SOURCE_UNAVAILABLE/);
      await db.query("update communication_contacts set verification_status='VERIFIED' where id=$1",[emailContact]);
      await db.query("update integration_connections set access_scopes='{\"read\":false}' where id=$1",[connection]);
      await assert.rejects(attach(),/EVIDENCE_SOURCE_UNAVAILABLE/);
      await db.query("update integration_connections set access_scopes='{\"read\":true}' where id=$1",[connection]);
      await db.query('delete from role_permissions where permission_id=$1',[comm]);
      await assert.rejects(attach(),/EVIDENCE_SOURCE_UNAVAILABLE/);
      await db.query('insert into role_permissions values ($1,$2)',[role,comm]);
      await db.query("update memberships set status='REVOKED' where id=$1",[membership]);
      await assert.rejects(attach(),/SUPPORT_EVIDENCE_FORBIDDEN/);
      await db.query("update memberships set status='ACTIVE' where id=$1",[membership]);
      assert.equal((await attach()).duplicate,true);
    });
    await t.test('the narrow staff wrapper requires both a signed-in caller and tenant opt-in', async () => {
      await db.exec(await readFile(new URL('./staff-support-evidence-rpc.sql', import.meta.url), 'utf8'));
      const rpc = async () => (await db.query('select public.attach_native_support_evidence($1,$2,$3,$4,$5) result',
        [org,target,customer,'communication.message',email])).rows[0].result;
      await db.exec('set role authenticated');
      await assert.rejects(rpc(),/SUPPORT_EVIDENCE_FORBIDDEN/);
      await assert.rejects(attach(),/permission denied/);
      await db.exec('reset role');
      await db.query("insert into organization_policies values ($1,'support_evidence_attachment_enabled','ACTIVE','true',now(),null)",[org]);
      await db.exec('set role authenticated');
      assert.equal((await rpc()).duplicate,true);
      await db.exec('reset role');
      for (const name of ['anon','service_role']) {
        await db.exec('set role '+name);
        await assert.rejects(rpc(),/permission denied/);
        await db.exec('reset role');
      }
    });
    await t.test('direct invocation and raw table writes are not exposed to app roles', async () => {
      for (const roleName of ['anon','authenticated','service_role']) {
        const args = [roleName,'private.attach_support_case_evidence(uuid,uuid,uuid,text,uuid)','EXECUTE'];
        assert.equal((await db.query('select has_function_privilege($1,$2,$3) as allowed',args)).rows[0].allowed,false);
        assert.equal((await db.query("select has_table_privilege($1,'private.support_case_evidence_links','INSERT') as allowed",[roleName])).rows[0].allowed,false);
      }
      await db.exec("set fixture.auth_role='service_role'");
      await assert.rejects(attach(),/SUPPORT_EVIDENCE_FORBIDDEN/);
      assert.equal((await db.query('select count(*)::int as n from private.support_case_evidence_links')).rows[0].n,2);
    });
  } finally { await db.close(); }
});

test('Ellie and staff reach the same private write, with separate authority proof', async (t) => {
  const db = new PGlite();
  const [run,planStep,executeStep,action,attempt,approval,reviewer,system,runLease,stepLease,source] =
    Array.from({length:11},(_,i)=>id(100+i));
  const targetJson = JSON.stringify({ schemaVersion:1,capabilityKey:'CUSTOMER_SUPPORT',operationKey:'attach_evidence',
    caseId:target,expectedCustomerId:customer,evidence:{kind:'communication.message',id:source} });
  const requestKey = 'agent:'+run+':'+executeStep;
  try {
    await db.exec(bootstrap);
    await db.exec(`
create table public.agent_runs (organization_id uuid,id uuid,status text,lease_token uuid,
  lease_expires_at timestamptz,cancellation_requested_at timestamptz,requested_by_actor_id uuid);
create table public.agent_steps (organization_id uuid,id uuid,agent_run_id uuid,status text,
  step_type text,lease_token uuid,lease_expires_at timestamptz,input jsonb,output jsonb,sequence_number int);
create table public.actions (organization_id uuid,id uuid,status text,action_type text,consequence_class text,
  scope_type text,scope_key text,work_item_id uuid,requested_by_actor_id uuid,authorized_by_actor_id uuid,
  authorized_at timestamptz,metadata jsonb,target jsonb);
create table public.action_attempts (organization_id uuid,id uuid,action_id uuid,execution_idempotency_key text,
  status text,executor_type text,metadata jsonb);
create table public.agent_approval_requests (organization_id uuid,id uuid,agent_run_id uuid,agent_step_id uuid,
  action_id uuid,status text,consequence_class text,requested_by_actor_id uuid,
  decision_actor_id uuid,decided_at timestamptz,expires_at timestamptz,created_at timestamptz);
create table public.fixture_receipts (action_id uuid,evidence jsonb);
-- These three external ledger/principal dependencies are fixtures, not claims
-- that the production approval, principal or receipt code was exercised.
create function private.assert_native_customer_actor(uuid,uuid,text[]) returns void language plpgsql as
$$ begin
 if $1<>'${org}'::uuid or not ($2 in ('${actor}'::uuid,'${reviewer}'::uuid)) then raise exception 'FIXTURE_ACTOR_INVALID'; end if;
end $$;
create function private.require_ellie_operational_principal(uuid) returns uuid language sql as $$ select '${system}'::uuid $$;
create function public.finish_agent_action_attempt(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,text,text,text,text,jsonb)
returns boolean language plpgsql as $$ begin
 if current_setting('fixture.receipt_fail',true)='yes' then return false; end if;
 insert into public.fixture_receipts values ($4,$15); return true;
end $$;
insert into organization_policies values ('${org}','support_evidence_attachment_enabled','ACTIVE','true',now(),null);
insert into communication_messages values ('${source}','${org}','${connection}','${emailContact}','EMAIL');
insert into agent_runs values ('${org}','${run}','RUNNING','${runLease}',now()+interval '10 min',null,'${actor}');
insert into agent_steps values
 ('${org}','${planStep}','${run}','SUCCEEDED','REQUEST_APPROVAL',null,null,'{}',jsonb_build_object('reviewedNativeTarget','${targetJson}'::jsonb),1),
 ('${org}','${executeStep}','${run}','RUNNING','EXECUTE_ACTION','${stepLease}',now()+interval '10 min',jsonb_build_object('actionId','${action}'),'{}',2);
insert into actions values ('${org}','${action}','EXECUTING','ATTACH_SUPPORT_EVIDENCE','OPERATIONAL','ORGANIZATION',
 'customer-support:${target}',null,'${system}','${reviewer}',date_trunc('second',now()),
 '{"capabilityInvocation":{"capabilityKey":"enerlectra.support","operationKey":"attach_evidence","contractVersion":1},"requesterActorId":"${actor}"}','${targetJson}');
insert into agent_approval_requests values ('${org}','${approval}','${run}','${planStep}','${action}','APPROVED','OPERATIONAL',
 '${actor}','${reviewer}',date_trunc('second',now()),now()+interval '10 min',now());
insert into action_attempts values ('${org}','${attempt}','${action}','${requestKey}','EXECUTING','SYSTEM',
 jsonb_build_object('system_principal','enerlectra.ellie','agent_run_id','${run}','agent_step_id','${executeStep}',
  'run_lease_token','${runLease}','step_lease_token','${stepLease}'));
`);
    for(const file of ['support-evidence-writer.sql','ellie-support-evidence-executor.sql']){
      await db.exec(await readFile(new URL('./'+file,import.meta.url),'utf8'));
    }
    const execute = async (rl = runLease) => (await db.query('select public.execute_ellie_attach_support_evidence($1,$2,$3,$4,$5,$6,$7) result',
      [org,action,run,executeStep,rl,stepLease,requestKey])).rows[0].result;
    const count = async () => (await db.query('select count(*)::int n from private.support_case_evidence_links')).rows[0].n;
    await t.test('caller, current lease and independently approved target are required',async()=>{
      await assert.rejects(execute(),/SERVICE_ROLE_REQUIRED/);
      await db.exec("set fixture.auth_role='service_role'");
      await assert.rejects(execute(id(204)),/RUN_LEASE_INVALID/);
      await db.query("update agent_approval_requests set status='PENDING' where id=$1",[approval]);
      await assert.rejects(execute(),/CURRENT_INDEPENDENT_APPROVAL_REQUIRED/);
      await db.query("update agent_approval_requests set status='APPROVED' where id=$1",[approval]);
      await db.query("update agent_steps set output='{}' where id=$1",[planStep]);
      await assert.rejects(execute(),/CURRENT_INDEPENDENT_APPROVAL_REQUIRED/);
      await db.query("update agent_steps set output=jsonb_build_object('reviewedNativeTarget',$2::jsonb) where id=$1",[planStep,targetJson]);
      await db.query('update actions set requested_by_actor_id=$1 where id=$2',[actor,action]);
      await assert.rejects(execute(),/ACTION_CONTRACT_INVALID/);
      await db.query('update actions set requested_by_actor_id=$1 where id=$2',[system,action]);
      assert.equal(await count(),0);
    });
    await t.test('a changed source or a failed receipt cannot leave a committed effect',async()=>{
      await db.query('update communication_contacts set customer_id=$1 where id=$2',[wrongCustomer,emailContact]);
      await assert.rejects(execute(),/SUPPORT_CASE_CUSTOMER_MISMATCH/);
      await db.query('update communication_contacts set customer_id=$1 where id=$2',[customer,emailContact]);
      await db.exec("set fixture.receipt_fail='yes'");
      await assert.rejects(execute(),/RECEIPT_NOT_RECORDED/);
      assert.equal(await count(),0);
      await db.exec("set fixture.receipt_fail='no'");
    });
    await t.test('native admission binds an authoritative event to one proposal and explicit execution step',async()=>{
      const [newRun,newPlan,newApproval,newExecute,obs,event,occurrence,planLease]=Array.from({length:8},(_,i)=>id(120+i));
      await db.exec(`
alter table public.agent_runs add column input jsonb;
alter table public.actions add column idempotency_key text, alter column id set default gen_random_uuid();
alter table public.communication_messages add column direction text not null default 'INBOUND';
create table public.events (id uuid,organization_id uuid,source_observation_id uuid,provenance jsonb);
create table public.observations (id uuid,organization_id uuid,provenance jsonb);
create table public.connected_activity_occurrences(id uuid,organization_id uuid,connection_id uuid,
 connector_key text,provider_key text,source_table text,source_record_id uuid);
insert into observations values ('${obs}','${org}',jsonb_build_object('source_record_id','${occurrence}'));
insert into events values ('${event}','${org}','${obs}',jsonb_build_object('kind','connected_provider_activity','source_record_id','${occurrence}'));
insert into connected_activity_occurrences values ('${occurrence}','${org}','${connection}','test-key','test-provider','communication_messages','${source}');
insert into agent_runs values ('${org}','${newRun}','RUNNING','${runLease}',now()+interval '10 min',null,'${actor}',
 jsonb_build_object('source','connected_provider_activity','eventId','${event}','observationId','${obs}',
  'sourceRecordId','${occurrence}','connectionId','${connection}','connectorKey','test-key','providerKey','test-provider','nativeOperationKey','CUSTOMER_SUPPORT/attach_evidence'));
insert into agent_steps values
 ('${org}','${newPlan}','${newRun}','RUNNING','PLAN_NATIVE_OPERATION','${planLease}',now()+interval '10 min',
  jsonb_build_object('nativeOperation',jsonb_build_object('schemaVersion',1,'capabilityKey','CUSTOMER_SUPPORT',
   'operationKey','attach_evidence','targetId','${target}')),'{}',0),
 ('${org}','${newApproval}','${newRun}','PENDING','REQUEST_APPROVAL',null,null,'{}','{}',1),
 ('${org}','${newExecute}','${newRun}','PENDING','EXECUTE_ACTION',null,null,'{}','{}',2);
`);
      await db.query("insert into actors values ($1,null,'ACTIVE')",[system]);
      await db.query("insert into memberships values ($1,$2,$3,'ACTIVE')",[id(220),org,system]);
      await db.query('insert into membership_roles values ($1,$2)',[id(220),role]);
      await db.query("insert into permissions values ($1,'action.create')",[id(221)]);
      await db.exec(await readFile(new URL('./action-guard-baseline.fixture.sql',import.meta.url),'utf8'));
      await db.exec("create trigger actions_fixture_guard before insert on public.actions for each row execute function private.enforce_action_integrity()");
      await db.exec(await readFile(new URL('./support-proposal-identity-guard.sql',import.meta.url),'utf8'));
      await db.exec(await readFile(new URL('./admit-native-support-evidence.sql',import.meta.url),'utf8'));
      await db.exec("set fixture.auth_user=''");
      await db.query("select set_config('app.actor_id',$1,false)",[system]);
      await assert.rejects(db.query(
        "insert into actions(id,organization_id,status,action_type,consequence_class,scope_type,scope_key,requested_by_actor_id) values($1,$2,'PROPOSED','ATTACH_SUPPORT_EVIDENCE','OPERATIONAL','ORGANIZATION','unadmitted',$3)",
        [id(222),org,system]),/NATIVE_SUPPORT_PROPOSAL_NOT_ADMITTED/);
      await assert.rejects(db.query(
        "insert into actions(id,organization_id,status,action_type,consequence_class,scope_type,scope_key,requested_by_actor_id) values($1,$2,'PROPOSED','UNRELATED','OPERATIONAL','ORGANIZATION','unadmitted',$3)",
        [id(223),org,system]),/ACTION_CREATE_PERMISSION_REQUIRED/);
      await db.query('insert into role_permissions values ($1,$2)',[role,id(221)]);
      await assert.rejects(db.query(
        "insert into actions(id,organization_id,status,action_type,consequence_class,scope_type,scope_key,requested_by_actor_id) values($1,$2,'PROPOSED','UNRELATED','OPERATIONAL','ORGANIZATION','unadmitted',$3)",
        [id(223),org,system]),/ACTIVE_ORG_MEMBERSHIP_REQUIRED/);
      await db.query('delete from role_permissions where role_id=$1 and permission_id=$2',[role,id(221)]);
      await db.query("select set_config('app.actor_id','',false)");
      const admit=async (expected=targetJson)=>(await db.query(
        'select public.admit_ellie_native_support_evidence($1,$2,$3,$4,$5,$6,$7::jsonb) result',
        [org,newRun,newPlan,runLease,planLease,event,expected])).rows[0].result;
      await assert.rejects(admit(JSON.stringify({...JSON.parse(targetJson),evidence:{kind:'communication.message',id:email}})),
        /EVENT_PROVENANCE_INVALID/);
      assert.equal(await count(),0);
      const first=await admit(),second=await admit();
      assert.deepEqual(second,first);
      assert.equal((await db.query('select count(*)::int n from private.native_support_proposal_fences')).rows[0].n,0);
      const native=(await db.query('select scope_type,work_item_id,requested_by_actor_id,status from public.actions where id=$1',[first.action_id])).rows[0];
      assert.deepEqual(native,{scope_type:'ORGANIZATION',work_item_id:null,requested_by_actor_id:system,status:'PROPOSED'});
      const step=(await db.query('select input from public.agent_steps where id=$1',[newExecute])).rows[0];
      assert.equal(step.input.actionId,first.action_id);
      assert.equal(await count(),0);

      // Exercise the actual Peekaboo approval, claim and finalizer bodies on
      // the action just admitted. Reset this rehearsal so the older negatives
      // below continue to check their deliberately independent fixture.
      await db.exec('begin');
      try {
        const reviewAuth=id(224),reviewMembership=id(225),reviewApproval=id(226);
        await db.exec(`
alter table actions add column requested_at timestamptz default now(),
 add column authorization_metadata jsonb, add column started_at timestamptz,
 add column completed_at timestamptz, add column updated_at timestamptz;
alter table agent_runs add column available_at timestamptz, add column updated_at timestamptz,
 add column finished_at timestamptz, add column error_code text;
alter table agent_steps add column error_code text, add column available_at timestamptz,
 add column started_at timestamptz, add column finished_at timestamptz, add column updated_at timestamptz;
alter table agent_approval_requests add column decision_reason text;
alter table action_attempts alter column id set default gen_random_uuid(),
 add column attempt_number int,add column executor_actor_id uuid,add column result_code text,
 add column result_summary text,add column external_system text,add column external_reference text,
 add column error_code text,add column error_summary text;
create table public.agent_wakeups(id uuid default gen_random_uuid(),organization_id uuid,agent_run_id uuid,
 wakeup_type text,deduplication_key text,payload jsonb,unique(organization_id,deduplication_key));
create table public.agent_execution_receipts(organization_id uuid,agent_run_id uuid,agent_step_id uuid,
 action_id uuid,action_attempt_id uuid,receipt_type text,external_reference text,evidence jsonb,
 unique(organization_id,action_attempt_id));
create trigger actions_fixture_update_guard before update on public.actions
 for each row execute function private.enforce_action_integrity();
drop function public.finish_agent_action_attempt(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,text,text,text,text,jsonb);
`);
        for (const file of ['action-ledger-baseline.fixture.sql','reviewed-approval-baseline.fixture.sql']) {
          await db.exec(await readFile(new URL('./'+file,import.meta.url),'utf8'));
        }
        const patch=await readFile(new URL('./support-reviewed-approval-patch.sql',import.meta.url),'utf8');
        await db.exec(patch.replace(/^begin;$/m,'').replace(/^commit;$/m,''));
        await db.query("insert into actors values ($1,$2,'ACTIVE')",[reviewer,reviewAuth]);
        await db.query("insert into memberships values ($1,$2,$3,'ACTIVE')",[reviewMembership,org,reviewer]);
        await db.query("insert into membership_roles values ($1,$2)",[reviewMembership,role]);
        await db.query("insert into permissions values ($1,'action.authorize')",[id(228)]);
        await db.query("insert into role_permissions values ($1,$2)",[role,id(228)]);
        await db.query("update agent_runs set status='WAITING_APPROVAL' where id=$1",[newRun]);
        await db.query("update agent_steps set status='SUCCEEDED' where id=$1",[newPlan]);
        await db.query("update agent_steps set status='WAITING_APPROVAL' where id=$1",[newApproval]);
        await db.query("insert into agent_approval_requests(organization_id,id,agent_run_id,agent_step_id,action_id,status,consequence_class,requested_by_actor_id,expires_at,created_at) values($1,$2,$3,$4,$5,'PENDING','OPERATIONAL',$6,now()+interval '10 min',now())",
          [org,reviewApproval,newRun,newApproval,first.action_id,actor]);
        await db.exec("set fixture.auth_role='authenticated'");
        await db.query("select set_config('fixture.auth_user',$1,false)",[reviewAuth]);
        const decision=await db.query("select public.decide_agent_approval_with_target($1,$2,'APPROVED',null,$3::jsonb) result",
          [reviewApproval,org,targetJson]);
        assert.equal(decision.rows[0].result.status,'APPROVED');
        const approved=(await db.query('select output from agent_steps where id=$1',[newApproval])).rows[0].output;
        assert.deepEqual(approved.reviewedNativeTarget,JSON.parse(targetJson));
        // Simulate leasing the two resumed steps, without replacing any of
        // the database functions under test.
        await db.query("update agent_steps set status='SUCCEEDED' where id=$1",[newApproval]);
        await db.query("update agent_runs set status='RUNNING',lease_token=$2,lease_expires_at=now()+interval '10 min' where id=$1",[newRun,runLease]);
        await db.query("update agent_steps set status='RUNNING',lease_token=$2,lease_expires_at=now()+interval '10 min' where id=$1",[newExecute,stepLease]);
        await db.exec("set fixture.auth_role='service_role';set fixture.auth_user=''");
        const key='agent:'+newRun+':'+newExecute;
        const claimed=await db.query('select public.start_agent_action_attempt($1,$2,$3,$4,$5,$6,$7) result',
          [org,first.action_id,newRun,newExecute,runLease,stepLease,key]);
        assert.equal(claimed.rows[0].result.status,'STARTED');
        const effected=await db.query('select public.execute_ellie_attach_support_evidence($1,$2,$3,$4,$5,$6,$7) result',
          [org,first.action_id,newRun,newExecute,runLease,stepLease,key]);
        const proof=effected.rows[0].result;
        assert.equal(proof.duplicate,false);
        assert.equal(await count(),1);
        const receipts=(await db.query('select receipt_type,external_reference,evidence from agent_execution_receipts')).rows;
        assert.equal(receipts.length,1);
        assert.equal(receipts[0].receipt_type,'SYSTEM_ACTION_SUCCEEDED');
        assert.equal(receipts[0].external_reference,proof.evidenceLinkId);
        assert.equal(receipts[0].evidence.authorizedByActorId,reviewer);
        const replay=await db.query('select public.start_agent_action_attempt($1,$2,$3,$4,$5,$6,$7) result',
          [org,first.action_id,newRun,newExecute,runLease,stepLease,key]);
        assert.equal(replay.rows[0].result.status,'ACTION_NOT_AUTHORIZED');
        assert.equal(await count(),1);
      } finally { await db.exec('rollback'); }
    });
    await t.test('Ellie and staff preserve one link, attributed to the original actor, without closing the case',async()=>{
      const r = await execute();
      assert.equal(r.duplicate,false);
      assert.equal(r.verificationRequired,true);
      const rows=(await db.query('select attached_by_actor_id from private.support_case_evidence_links')).rows;
      assert.deepEqual(rows,[{attached_by_actor_id:system}]);
      const receipt=(await db.query('select evidence from public.fixture_receipts')).rows[0].evidence;
      assert.equal(receipt.evidenceLinkId,r.evidenceLinkId);
      assert.equal(receipt.authorizedByActorId,reviewer);
      await db.exec("set fixture.auth_role='authenticated'");
      await db.query("select set_config('fixture.auth_user',$1,false)",[authUser]);
      const linked=(await db.query('select private.attach_support_case_evidence($1,$2,$3,$4,$5) result',
        [org,target,customer,'communication.message',source])).rows[0].result;
      assert.deepEqual(linked,{caseId:target,evidenceLinkId:r.evidenceLinkId,duplicate:true});
      assert.deepEqual((await db.query('select status,outcome from public.customer_support_cases where id=$1',[target])).rows,[{status:'OPEN',outcome:null}]);
    });
  } finally { await db.close(); }
});

test('a signed-in staff selection queues exactly the native plan, approval and execution steps', async () => {
  const db=new PGlite();
  const [event,obs,occ]=[id(300),id(301),id(302)];
  try {
    await db.exec(bootstrap);
    await db.exec(`
alter table public.actors add column actor_type text default 'HUMAN';
create function private.assert_native_customer_actor(uuid,uuid,text[]) returns void language plpgsql as
$$ begin if $1<>'${org}'::uuid or $2<>'${actor}'::uuid or not($3 @> array['event.read','customer.write','communication.read']) then raise exception 'FIXTURE_GRANT_MISMATCH'; end if; end $$;
create table public.events(id uuid,organization_id uuid,source_observation_id uuid,correlation_id uuid,provenance jsonb);
create table public.observations(id uuid,organization_id uuid,provenance jsonb);
create table public.connected_activity_occurrences(id uuid,organization_id uuid,connection_id uuid,connector_key text,provider_key text,source_table text,source_record_id uuid);
alter table public.communication_messages add column direction text default 'INBOUND',
 add column occurred_at timestamptz default '2026-12-10T06:00:00Z', add column text_body text;
update communication_messages set text_body='Connected sample message' where id='${email}';
create table public.agent_runs(id uuid default gen_random_uuid(),organization_id uuid,requested_by_actor_id uuid,
 agent_key text,objective text,idempotency_key text,correlation_id uuid,input jsonb);
create unique index run_key_fixture on public.agent_runs(organization_id,agent_key,idempotency_key) where idempotency_key is not null;
create table public.agent_steps(id uuid default gen_random_uuid(),organization_id uuid,agent_run_id uuid,step_key text,
 sequence_number int,step_type text,input jsonb);
create table public.agent_wakeups(organization_id uuid,agent_run_id uuid,wakeup_type text,deduplication_key text,payload jsonb);
insert into observations values ('${obs}','${org}',jsonb_build_object('source_record_id','${occ}'));
insert into events values ('${event}','${org}','${obs}',null,jsonb_build_object('kind','connected_provider_activity','source_record_id','${occ}'));
insert into connected_activity_occurrences values ('${occ}','${org}','${connection}','sample','sample-provider','communication_messages','${email}');
`);
    for(const file of ['support-evidence-writer.sql','queue-support-evidence-review.sql','list-support-evidence-candidates.sql']){
      await db.exec(await readFile(new URL('./'+file,import.meta.url),'utf8'));
    }
    await db.exec(await readFile(new URL('./legacy-plan-context.fixture.sql',import.meta.url),'utf8'));
    await db.exec("create trigger fixture_legacy_plan_context before insert on public.agent_steps for each row execute function public.bind_agent_trigger_operating_context()");
    const queue=async (eventId=event)=>(await db.query('select public.queue_ellie_support_evidence_review($1,$2,$3) result',
      [org,target,eventId])).rows[0].result;
    await db.exec('set role authenticated');
    await assert.rejects(queue(),/NATIVE_QUEUE_NOT_ENABLED/);
    await db.exec('reset role');
    await db.query("insert into organization_policies values ($1,'support_evidence_attachment_enabled','ACTIVE','true',now(),null)",[org]);
    await db.exec('set role authenticated');
    await assert.rejects(queue(id(800)),/NATIVE_QUEUE_EVENT_UNAVAILABLE/);
    const list=async (caseId=target)=>(await db.query('select public.list_support_evidence_candidates($1,$2) result',
      [org,caseId])).rows[0].result;
    const candidates=await list();
    assert.equal(candidates.length,1);
    assert.equal(candidates[0].eventId,event);
    assert.equal(candidates[0].channel,'EMAIL');
    assert.equal(candidates[0].excerpt,'Connected sample message');
    assert.deepEqual(await list(id(700)),[]);
    await db.exec('reset role');
    assert.equal((await db.query('select count(*)::int n from agent_runs')).rows[0].n,0);
    await db.exec('set role authenticated');
    const one=await queue(candidates[0].eventId),again=await queue();
    assert.deepEqual(again,{runId:one.runId,duplicate:true});
    await db.exec('reset role');
    const run=(await db.query('select input from agent_runs where id=$1',[one.runId])).rows[0].input;
    assert.equal(run.eventId,event);
    assert.equal(run.sourceRecordId,occ);
    const steps=(await db.query('select step_type,input from agent_steps order by sequence_number')).rows;
    assert.deepEqual(steps.map(x=>x.step_type),['PLAN_NATIVE_OPERATION','REQUEST_APPROVAL','EXECUTE_ACTION']);
    assert.deepEqual(steps[0].input,{nativeOperation:{schemaVersion:1,capabilityKey:'CUSTOMER_SUPPORT',operationKey:'attach_evidence',targetId:target}});
    assert.deepEqual(steps[2].input,{},'the later admission step binds actionId, not the browser');
    await assert.rejects(db.query(
      "insert into agent_steps(organization_id,agent_run_id,step_key,sequence_number,step_type,input) values ($1,$2,'old-type',3,'PLAN_OPERATIONAL_RESPONSE','{}')",
      [org,one.runId]),/AGENT_TRIGGER_OPERATING_CONTEXT_REQUIRED/);
    assert.equal((await db.query("select md5(prosrc) fingerprint from pg_proc where oid=to_regprocedure('public.bind_agent_trigger_operating_context()')")).rows[0].fingerprint,'0b498b6eae9c203fb5ec36257fa5d311');
    assert.deepEqual((await db.query('select agent_run_id,wakeup_type from agent_wakeups')).rows,[{agent_run_id:one.runId,wakeup_type:'RUN_READY'}]);
    assert.equal((await db.query('select count(*)::int n from private.support_case_evidence_links')).rows[0].n,0);
  } finally {await db.close();}
});
