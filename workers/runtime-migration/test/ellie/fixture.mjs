import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
const migrations=['071_durable_agent_runtime_foundation.sql','073_agent_step_lease_lifecycle.sql','074_agent_evidence_and_cancellation.sql','079_agent_lease_renewal.sql','084_claim_only_planned_agent_runs.sql','095_cancellation_authoritative_runtime_transitions.sql'];
export async function makeDb(){
 const db=new PGlite();
 await db.exec('create role service_role;create role authenticated;create role anon;create table public.organizations(id uuid primary key);create table public.memberships(organization_id uuid,actor_id uuid,unique(organization_id,actor_id));create table public.actions(organization_id uuid,id uuid,unique(organization_id,id));create table public.action_attempts(organization_id uuid,id uuid,unique(organization_id,id));grant select on public.memberships to service_role;');
 for(const f of migrations)await db.exec(await readFile(new URL('../../../../supabase/v2/migrations/'+f,import.meta.url),'utf8'));
 return db;
}
