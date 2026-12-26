// Disposable PostgreSQL/PGlite only. No external tool invocation or provider credentials.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
const entry=process.env.PGLITE_MODULE;if(!entry)throw new Error('Set PGLITE_MODULE to the local PGlite entry.');
const {PGlite}=await import(pathToFileURL(entry));const db=new PGlite();
const id=n=>'4b67597e-8864-4f3b-9d48-'+String(n).padStart(12,'0');const [org,actor,app,oldRun,request]=[1,2,3,4,5].map(id);
const migration=file=>readFile(new URL('../../../supabase/v2/migrations/'+file,import.meta.url),'utf8');
try{
 await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;create table public.organizations(id uuid primary key);create table public.actors(id uuid primary key);insert into public.organizations values('${org}');insert into public.actors values('${actor}');`);
 await db.exec(await migration('256_connected_app_tools.sql'));
 await db.query("insert into public.connected_apps(id,organization_id,name,url) values($1,$2,'Fixture app','https://fixture.invalid')",[app,org]);
 await db.query("insert into public.connected_app_tool_runs(id,organization_id,app_id,actor_id,tool_name,run_by,status) values($1,$2,$3,$4,'read','ELLIE','SUCCEEDED')",[oldRun,org,app,actor]);
 await db.exec(await migration('279_connected_tool_write_receipts.sql'));
 const rows=async(sql,params=[])=>(await db.query(sql,params)).rows;
 assert.deepEqual(await rows('select status,request_id,input_fingerprint from public.connected_app_tool_runs where id=$1',[oldRun]),[{status:'SUCCEEDED',request_id:null,input_fingerprint:null}]);
 assert.equal((await rows("select has_table_privilege('authenticated','public.connected_app_tool_runs','SELECT') as allowed"))[0].allowed,false);
 assert.equal((await rows("select has_table_privilege('anon','public.connected_app_tool_runs','INSERT') as allowed"))[0].allowed,false);
 const insert=()=>db.query("insert into public.connected_app_tool_runs(organization_id,app_id,actor_id,tool_name,run_by,status,request_id,input_fingerprint) values($1,$2,$3,'write','PERSON','PENDING',$4,$5) returning id",[org,app,actor,request,'a'.repeat(64)]);
 const first=(await insert()).rows[0].id;
 await assert.rejects(insert,/duplicate key/);
 await assert.rejects(()=>db.query("insert into public.connected_app_tool_runs(organization_id,app_id,actor_id,tool_name,run_by,status) values($1,$2,$3,'write','PERSON','PENDING')",[org,app,actor]),/connected_app_tool_write_identity/);
 await db.exec('set role service_role');await db.query("update public.connected_app_tool_runs set status='UNKNOWN' where id=$1",[first]);await db.exec('reset role');
 await assert.rejects(insert,/duplicate key/);
 assert.equal((await rows('select count(*)::int as count from public.connected_app_tool_runs where request_id=$1',[request]))[0].count,1);
 console.log('PASS local PostgreSQL fixture: existing run preserved, write receipt before execution, no duplicate request after unknown result, browser roles excluded.');
}finally{await db.close();}
