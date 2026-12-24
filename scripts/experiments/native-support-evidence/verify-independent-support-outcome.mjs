import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const entry = process.env.ENERLECTRA_PGLITE_ENTRY;
if (!entry) throw new Error('Set ENERLECTRA_PGLITE_ENTRY to an installed local PGlite entry.');
const { PGlite } = await import(pathToFileURL(entry).href);
const db = new PGlite();
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const org = id(1), human = id(2), approver = id(3), system = id(4), verifier = id(5), action = id(6), run = id(7), step = id(8), attempt = id(9), receipt = id(10), historical = id(11), unrelated = id(12);
try {
  await db.exec(`
    create schema private;
    create role anon;
    create role authenticated;
    create role service_role;
    create table actions(id uuid,organization_id uuid,action_type text,requested_by_actor_id uuid,authorized_by_actor_id uuid,metadata jsonb);
    create table agent_runs(id uuid,organization_id uuid,requested_by_actor_id uuid);
    create table action_attempts(id uuid,organization_id uuid,action_id uuid,status text,executor_type text,metadata jsonb);
    create table agent_execution_receipts(id uuid,organization_id uuid,action_id uuid,action_attempt_id uuid,agent_run_id uuid,agent_step_id uuid,receipt_type text,evidence jsonb);
    create table verifications(id uuid primary key default gen_random_uuid(),organization_id uuid,action_id uuid,status text,verified_by_actor_id uuid);
    create table agent_execution_receipt_verifications(organization_id uuid,receipt_id uuid,verification_id uuid);
  `);
  await db.query('insert into actions values ($1,$2,$3,$4,$5,$6),($7,$2,$8,$4,$5,$9)',
    [action,org,'ATTACH_SUPPORT_EVIDENCE',system,approver,{requesterActorId:human},unrelated,'CREATE_CUSTOMER',{}]);
  await db.query("insert into agent_runs values ($1,$2,$3)",[run,org,human]);
  await db.query("insert into action_attempts values ($1,$2,$3,'SUCCEEDED','SYSTEM',$4)",[attempt,org,action,{agent_run_id:run,agent_step_id:step}]);
  await db.query("insert into agent_execution_receipts values ($1,$2,$3,$4,$5,$6,'SYSTEM_ACTION_SUCCEEDED',$7)",[receipt,org,action,attempt,run,step,{status:'SUCCEEDED'}]);
  // Simulate an old audit row so the separate link guard also has coverage.
  await db.query("insert into verifications values ($1,$2,$3,'VERIFIED',$4)",[historical,org,action,human]);
  await db.exec(await readFile(new URL('../../../supabase/v2/migrations/227_support_independent_outcome_verification.sql',import.meta.url),'utf8'));
  const verify=(actor,actionId=action)=>db.query("insert into verifications(organization_id,action_id,status,verified_by_actor_id) values ($1,$2,'VERIFIED',$3) returning id",[org,actionId,actor]);
  for(const actor of [human,approver,system])await assert.rejects(verify(actor),{message:'VERIFICATION_VERIFIER_NOT_INDEPENDENT'});
  await assert.rejects(db.query('insert into agent_execution_receipt_verifications values ($1,$2,$3)',[org,receipt,historical]),{message:'AGENT_RECEIPT_VERIFIER_NOT_INDEPENDENT'});
  const saved=(await verify(verifier)).rows[0].id;
  await db.query('insert into agent_execution_receipt_verifications values ($1,$2,$3)',[org,receipt,saved]);
  // A second or mismatched run cannot create an apparent independent check.
  await db.query('update agent_runs set requested_by_actor_id=$1 where id=$2',[approver,run]);
  await assert.rejects(verify(verifier),{message:'VERIFICATION_VERIFIER_NOT_INDEPENDENT'});
  await verify(verifier,unrelated);
  assert.equal((await db.query('select count(*)::int as count from agent_execution_receipt_verifications')).rows[0].count,1);
  console.log('PASS: guarded verification and receipt link reject the requester, admit an independent verifier, and preserve unrelated actions');
} finally {
  await db.close();
}
