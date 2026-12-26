// Disposable PGlite only. Uses the actual sales, prospect conversion and review SQL,
// plus a minimal tenant/relationship fixture. No production or connected credentials.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
if(!process.env.PGLITE_MODULE) throw new Error('Set PGLITE_MODULE to the local PGlite entry.');
const {PGlite}=await import(pathToFileURL(process.env.PGLITE_MODULE));
const migration=file=>readFile(new URL('../../../supabase/v2/migrations/'+file,import.meta.url),'utf8');
const id=n=>'e4f31b61-4967-4f91-8b53-'+String(n).padStart(12,'0');
const [org,foreign,actor,tech,role,techRole,member,techMember,prospect,foreignParty,declinedQuote,quote,invoice,contact,prospectRole,customerRole]=Array.from({length:16},(_,i)=>id(i+1));
const db=new PGlite();
try{
 await db.exec(`
 create schema private;create role anon;create role authenticated;create role service_role bypassrls;
 create table public.organizations(id uuid primary key,name text,status text default 'ACTIVE');
 create table public.actors(id uuid primary key,status text default 'ACTIVE');
 create table public.memberships(id uuid primary key,organization_id uuid,actor_id uuid,status text default 'ACTIVE');
 create table public.membership_roles(membership_id uuid,role_id uuid,primary key(membership_id,role_id));
 create table public.permissions(id uuid primary key default gen_random_uuid(),key text unique,description text);
 create table public.roles(id uuid primary key,key text unique);
 create table public.role_permissions(role_id uuid,permission_id uuid,primary key(role_id,permission_id));
 create table public.organization_capabilities(organization_id uuid,capability_key text,status text);
 create table public.parties(id uuid primary key default gen_random_uuid(),organization_id uuid,party_kind text,display_name text,email text,phone text,metadata jsonb default '{}',unique(organization_id,id));
 create table public.party_relationship_types(id uuid primary key default gen_random_uuid(),organization_id uuid,key text,is_active boolean default true,unique(organization_id,id));
 create table public.party_relationships(id uuid primary key default gen_random_uuid(),organization_id uuid,party_id uuid,relationship_type_id uuid,status text default 'ACTIVE',valid_from timestamptz default now(),valid_to timestamptz,metadata jsonb default '{}',updated_at timestamptz default now());
 create table public.customers(id uuid primary key default gen_random_uuid(),organization_id uuid,party_id uuid not null,name text,email text,phone text,status text default 'ACTIVE',metadata jsonb default '{}',unique(organization_id,id),unique(organization_id,party_id),foreign key(organization_id,party_id) references public.parties(organization_id,id));
 create table public.communication_contacts(id uuid primary key default gen_random_uuid(),organization_id uuid,external_contact_id text,channel text,customer_id uuid,display_name text,verification_status text default 'UNMATCHED',verified_by_actor_id uuid,verified_at timestamptz,metadata jsonb default '{}',updated_at timestamptz default now());
 create table public.sites(id uuid primary key,organization_id uuid,customer_id uuid,status text default 'ACTIVE',unique(organization_id,id));
 create table public.stock_products(id uuid primary key,organization_id uuid,name text,status text default 'ACTIVE',unique(organization_id,id));
 create table public.collection_obligations(id uuid primary key,organization_id uuid,customer_id uuid,external_reference text,description text,amount_due numeric,currency text,due_at timestamptz,status text,metadata jsonb,created_by uuid,amount_allocated numeric default 0,updated_at timestamptz default now(),unique(organization_id,id));
 insert into public.organizations(id,name) values('${org}','Test Solar'),('${foreign}','Other business');
 insert into public.actors(id) values('${actor}'),('${tech}');
 insert into public.roles values('${role}','OWNER'),('${techRole}','TECHNICIAN');
 insert into public.memberships(id,organization_id,actor_id) values('${member}','${org}','${actor}'),('${techMember}','${org}','${tech}');
 insert into public.membership_roles values('${member}','${role}'),('${techMember}','${techRole}');
 insert into public.permissions(key) values('relationship.read'),('relationship.write'),('customer.write'),('communication.read');
 insert into public.role_permissions select '${role}',id from public.permissions;
 insert into public.organization_capabilities values('${org}','SALES','ENABLED'),('${org}','COLLECTIONS','ENABLED');
 insert into public.party_relationship_types(id,organization_id,key) values('${prospectRole}','${org}','PROSPECT'),('${customerRole}','${org}','CUSTOMER');
 insert into public.parties(id,organization_id,party_kind,display_name) values('${foreignParty}','${foreign}','PERSON','Private outside party');
 insert into public.communication_contacts(id,organization_id,channel,external_contact_id) values('${contact}','${org}','WHATSAPP','synthetic-contact');
 grant usage on schema public to service_role;grant all on all tables in schema public to service_role;
 `);
 const stock=await migration('238_stock_foundation.sql');const at=stock.indexOf('create or replace function private.stock_actor_can');await db.exec(stock.slice(at,stock.indexOf('revoke all on function private.stock_actor_can',at)));
 const convert=await migration('237_contact_becomes_customer.sql');await db.exec(convert.slice(convert.indexOf('create or replace function public.make_party_customer(')));
 await db.exec(await migration('255_conversation_prospects_and_topics.sql'));
 await db.exec(await migration('240_quotes_and_invoices.sql'));
 await db.exec(await migration('274_quote_customer_review.sql'));
 await db.exec(await migration('278_prospect_quote_handoff.sql'));
 const result=async (sql,args=[]) => (await db.query(sql,args)).rows;
 assert.equal((await result("select has_function_privilege('anon','public.save_quote(uuid,uuid,uuid,jsonb)','execute') as anon,has_function_privilege('authenticated','public.accept_quote(uuid,uuid,uuid,uuid,jsonb)','execute') as authenticated"))[0].anon,false);
 assert.equal((await result("select has_function_privilege('authenticated','public.accept_quote(uuid,uuid,uuid,uuid,jsonb)','execute') as allowed"))[0].allowed,false);
 const party=(await result('select public.save_conversation_prospect($1,$2,$3,$4) as party',[org,actor,contact,'Asked for a controller']))[0].party;
 assert.ok(party);const recipients=()=>result('select id from public.customers where organization_id=$1 and party_id=$2',[org,party]);
 const lines=[{description:'Controller',quantity:1,unitPrice:100}];
 const save=(qid,who=actor,partyId=party)=>result('select * from public.save_quote($1,$2,$3,$4::jsonb)',[org,who,qid,JSON.stringify({prospectPartyId:partyId,lines})]);
 await assert.rejects(()=>save(id(80),tech),/SALES_AUTHORITY_REQUIRED/);
 await assert.rejects(()=>save(id(81),actor,foreignParty),/SALES_PROSPECT_INVALID/);
 const sent=async(qid,hash)=>{
  const saved=(await save(qid))[0];assert.equal(saved.customer_id,null);assert.equal(saved.prospect_party_id,party);assert.equal((await recipients()).length,0);
  await result("select * from public.set_quote_status($1,$2,$3,'SENT')",[org,actor,qid]);
  return (await result('select public.issue_quote_customer_review($1,$2,$3,(select updated_at from public.quotes where id=$3),$4) as link',[org,actor,qid,hash]))[0].link;
 };
 const declined=await sent(declinedQuote,'a'.repeat(64));await result("select public.respond_to_quote_review($1,'DECLINED','Prospect')",['a'.repeat(64)]);
 await assert.rejects(()=>result('select * from public.finalize_quote_customer_review($1,$2,$3,$4,null)',[org,actor,declinedQuote,declined.id]),/QUOTE_REVIEW_UNAVAILABLE/);
 assert.equal((await recipients()).length,0);
 const approved=await sent(quote,'b'.repeat(64));await result("select public.respond_to_quote_review($1,'APPROVED','Prospect')",['b'.repeat(64)]);
 assert.equal((await recipients()).length,0);
 // The existing review-finalization trigger still refuses manual acceptance; its
 // attempted customer conversion and invoice must roll back on that refusal.
 await assert.rejects(()=>result('select * from public.accept_quote($1,$2,$3,$4,$5::jsonb)',[org,actor,quote,invoice,JSON.stringify({acceptedByName:'Prospect'})]),/QUOTE_REVIEW_ALREADY_DECIDED/);
 assert.equal((await recipients()).length,0);assert.equal((await result('select id from public.invoices')).length,0);
 const accepted=(await result('select * from public.finalize_quote_customer_review($1,$2,$3,$4,null)',[org,actor,quote,approved.id]))[0];
 const people=await recipients();assert.equal(people.length,1);assert.equal(accepted.customer_id,people[0].id);assert.equal(Number(accepted.total),100);
 const saved=(await result('select customer_id,prospect_party_id,status from public.quotes where id=$1',[quote]))[0];assert.deepEqual(saved,{customer_id:people[0].id,prospect_party_id:party,status:'ACCEPTED'});
 const linked=(await result('select party_id,customer_id,verification_status from public.communication_contacts where id=$1',[contact]))[0];assert.deepEqual(linked,{party_id:party,customer_id:people[0].id,verification_status:'VERIFIED'});
 const replay=(await result('select * from public.finalize_quote_customer_review($1,$2,$3,$4,null)',[org,actor,quote,approved.id]))[0];assert.equal(replay.id,accepted.id);
 assert.equal((await recipients()).length,1);assert.equal((await result('select id from public.invoices')).length,1);
 console.log('PASS local PostgreSQL fixture: tenant/authority guard, prospect quote, decline, approved quote, manual bypass rollback, original chat, one conversion and one invoice on replay.');
}finally{await db.close();}
