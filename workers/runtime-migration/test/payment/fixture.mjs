import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';

const id=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');
const migration=async name=>readFile(new URL('../../../../supabase/v2/migrations/'+name,import.meta.url),'utf8');
export async function makeDb(){const db=new PGlite();
 await db.exec(`create role service_role;create role anon;create role authenticated;
 create table public.organizations(id uuid primary key);
 create table public.customers(id uuid primary key,organization_id uuid not null,unique(organization_id,id));
 create table public.integration_connections(id uuid primary key,organization_id uuid not null,provider_key text not null,status text not null,credential_ciphertext text,configuration jsonb,access_scopes jsonb,auth_method text,unique(organization_id,id));
 create table public.memberships(id uuid,organization_id uuid,actor_id uuid,status text,created_at timestamptz);
 create table public.roles(id uuid,key text); create table public.membership_roles(membership_id uuid,role_id uuid);
 `);
 await db.exec(await migration('126_lenco_mobile_money_collections.sql'));
 await db.exec(await migration('174_collection_obligations_attempts_and_allocations.sql'));
 const native=await migration('175_native_capability_domain_records.sql');
 await db.exec(native.match(/create table if not exists public\.payment_reconciliation_cases\s*\([\s\S]*?\n\);/)[0]);
 await db.exec('alter table public.payment_reconciliation_cases add column customer_id uuid, add column collection_obligation_id uuid, add column collection_allocation_id uuid, add column last_actor_id uuid;grant all on public.payment_reconciliation_cases to service_role;grant all on public.integration_connections to service_role;');
 await db.exec(await migration('270_apply_verified_payment_reversal.sql'));
 await db.exec(await readFile(new URL('../../../../supabase/v2/migrations/293_provider_payments_on_payment_checks.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('../../sql/payment_watch_lease.sql',import.meta.url),'utf8'));
 return db;
}
