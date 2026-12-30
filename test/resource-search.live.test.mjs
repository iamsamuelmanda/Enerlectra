import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {createClient} from '@supabase/supabase-js';
import {ORGANIZATION_CAPABILITY_KEYS} from '../server/src/services/organizationCapabilityRegistry.ts';
import { assertTestDatabase } from './support/test-database.mjs';

test('native resource lookup reaches older records, treats punctuation as data and retains tenant boundaries',{skip:process.env.REQUIRE_LIVE_INTEGRATION!=='true'},async()=>{
 const url=process.env.SUPABASE_TEST_URL;assertTestDatabase(url);
 const admin=createClient(url,process.env.SUPABASE_TEST_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}}),base=process.env.ONBOARDING_TEST_API_URL,users=[],orgs=[],sessions=[];
 async function request(w,path,method='GET',body,expected=200){const response=await fetch(base+'/api'+path,{method,headers:{Authorization:'Bearer '+w.token,'X-Organization-ID':w.org,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});const data=await response.json();assert.equal(response.status,expected,JSON.stringify({path,status:response.status,data}));return data;}
 async function workspace(label){
  const email='ci-resource-'+crypto.randomUUID()+'@example.invalid',password='Resource!Aa9-'+crypto.randomUUID();const created=await admin.auth.admin.createUser({email,password,email_confirm:true});assert.ifError(created.error);users.push(created.data.user.id);
  const client=createClient(url,process.env.SUPABASE_TEST_ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false}});sessions.push(client);const signed=await client.auth.signInWithPassword({email,password});assert.ifError(signed.error);
  const w={token:signed.data.session.access_token,org:''};w.org=(await request(w,'/onboarding/organizations','POST',{name:'CI Resource '+label+' '+crypto.randomUUID(),intent:'OWNER'},201)).organization.id;orgs.push(w.org);return w;
 }
 try{
  const alpha=await workspace('Alpha'),beta=await workspace('Beta'),nonce=crypto.randomUUID();
  await request(alpha,'/organization/context','PUT',{profileName:'Native lookup acceptance',profileConfiguration:{},capabilities:ORGANIZATION_CAPABILITY_KEYS.map(key=>({key,status:'ENABLED',configuration:{}}))});
  const name='Lookup, (West) "Team" 50%_ '+nonce;
  const customer=(await request(alpha,'/resources/customers','POST',{name},201)).customer;
  await request(alpha,'/resources/customers','POST',{name:name.replace('50%_','50AB')},201);
  let found=await request(alpha,'/resources/customers?search='+encodeURIComponent(name));assert.equal(found.total,1);assert.equal(found.customers[0].id,customer.id);
  const site=(await request(alpha,'/resources/sites','POST',{name,customerId:customer.id,address:'21 Market Road'},201)).site;
  const firstPin={latitude:-15.4167,longitude:28.2833};
  const secondPin={latitude:-14.4469,longitude:28.4464};
  const address='CI Synthetic Address '+nonce;
  const other=(await request(alpha,'/resources/sites','POST',{name:'Newer location '+nonce,customerId:customer.id,address,...firstPin},201)).site;
  function verifyPin(row,expected){
    assert.equal(row.id,other.id);
    assert.deepEqual({latitude:row.latitude,longitude:row.longitude},expected);
  }
  verifyPin(other,firstPin);
  const path='/resources/sites/'+other.id+'/location';
  const saved=(await request(alpha,path,'PUT',secondPin)).site;
  verifyPin(saved,secondPin);
  const searched=await request(alpha,'/resources/sites?search='+encodeURIComponent(address)+'&page=1&pageSize=25');
  assert.equal(searched.total,1);
  verifyPin(searched.sites[0],secondPin);
  assert.equal(searched.sites[0].address,address);
  const reloaded=await request(alpha,'/resources/sites?recordId='+other.id+'&page=1&pageSize=1');
  verifyPin(reloaded.sites[0],secondPin);
  assert.equal(reloaded.sites[0].name,other.name);
  await request(alpha,path,'PUT',{latitude:-14.9},400);
  const unchanged=await request(alpha,'/resources/sites?recordId='+other.id+'&page=1&pageSize=1');
  verifyPin(unchanged.sites[0],secondPin);
  const asset=(await request(alpha,'/resources/assets','POST',{assetType:'Compressor',model:name,serialNumber:'UNIT-'+nonce,siteId:site.id,customerId:customer.id},201)).asset;
  const old='2020-01-01T00:00:00Z';for(const [table,id] of [['sites',site.id],['assets',asset.id]])assert.ifError((await admin.from(table).update({created_at:old}).eq('organization_id',alpha.org).eq('id',id)).error);
  const siteRows=Array.from({length:121},(_,i)=>({id:crypto.randomUUID(),organization_id:alpha.org,customer_id:customer.id,name:i===0?name.replace('50%_','50AB'):'New location '+i+' '+nonce}));
  assert.ifError((await admin.from('sites').insert(siteRows)).error);
  const assetRows=Array.from({length:121},(_,i)=>({id:crypto.randomUUID(),organization_id:alpha.org,customer_id:customer.id,site_id:other.id,asset_type:'Compressor',model:i===0?name.replace('50%_','50AB'):'New equipment '+i}));
  assert.ifError((await admin.from('assets').insert(assetRows)).error);
  assert.ok(!(await request(alpha,'/resources/sites')).sites.some(row=>row.id===site.id));
  assert.ok(!(await request(alpha,'/resources/assets')).assets.some(row=>row.id===asset.id));
  found=await request(alpha,'/resources/sites?page=7&pageSize=20');assert.equal(found.total,123);assert.ok(found.sites.some(row=>row.id===site.id));
  found=await request(alpha,'/resources/assets?page=7&pageSize=20');assert.equal(found.total,122);assert.ok(found.assets.some(row=>row.id===asset.id));
  found=await request(alpha,'/resources/sites?search='+encodeURIComponent(name)+'&pageSize=20');assert.equal(found.total,1);assert.equal(found.sites[0].id,site.id);
  found=await request(alpha,'/resources/assets?search='+encodeURIComponent(name)+'&pageSize=20');assert.equal(found.total,1);assert.equal(found.assets[0].id,asset.id);
  found=await request(alpha,'/resources/assets?siteId='+site.id+'&pageSize=20');assert.equal(found.total,1);assert.equal(found.assets[0].id,asset.id);
  for(const table of ['customers','sites','assets']){found=await request(alpha,'/resources/'+table+'?page=100&pageSize=20');assert.deepEqual(found[table],[]);assert.equal(found.total,table==='customers'?2:table==='sites'?123:122);if(table!=='customers')await request(alpha,'/resources/'+table+'?page=bad','GET',undefined,400);}
  const foreign=(await request(beta,'/resources/sites','POST',{name},201)).site;
  found=await request(alpha,'/resources/sites?search='+encodeURIComponent(name)+'&pageSize=20');assert.deepEqual(found.sites.map(row=>row.id),[site.id]);
  found=await request(beta,'/resources/sites?search='+encodeURIComponent(name)+'&pageSize=20');assert.deepEqual(found.sites.map(row=>row.id),[foreign.id]);
  await request({...alpha,org:beta.org},'/resources/sites?page=1','GET',undefined,403);
  found=await request(alpha,'/resources/sites?search='+encodeURIComponent('missing),organization_id.eq.'+beta.org)+'&pageSize=20');assert.equal(found.total,0);
  for(const [table,id] of [['customers',customer.id],['sites',site.id],['assets',asset.id]]){const selected=await request(alpha,'/resources/'+table+'?recordId='+id+'&pageSize=1');assert.equal(selected[table].length,1);assert.equal(selected[table][0].id,id);await request(alpha,'/resources/'+table+'?recordId=invalid','GET',undefined,400);}
  await request(alpha,'/capability-operations/warranty/coverages','POST',{assetId:asset.id,policyReference:'Lookup policy '+nonce,coverageType:'Service',startsOn:'2026-01-01',endsOn:'2026-12-31',evidenceReference:'CI policy evidence'},201);
  const coverage=(await request(alpha,'/capability-operations/warranty/coverages')).coverages.find(row=>row.asset_id===asset.id);assert.equal(coverage.asset.model,name);assert.equal(coverage.asset.site_id,site.id);assert.equal(coverage.asset.customer_id,customer.id);
  const plan=(await request(alpha,'/capability-operations/MAINTENANCE/records','POST',{title:'Inspection from older search result',siteId:site.id,assetId:asset.id,maintenanceType:'PREVENTIVE',recurrence:{}},201)).record;
  assert.equal(plan.site_id,site.id);assert.equal(plan.asset_id,asset.id);
 }finally{
  const errors=[];for(const client of sessions)await client.auth.signOut();for(const id of orgs){const r=await admin.from('organizations').update({status:'ARCHIVED'}).eq('id',id);if(r.error)errors.push(r.error.message);}for(const id of users){const r=await admin.auth.admin.deleteUser(id);if(r.error)errors.push(r.error.message);}assert.deepEqual(errors,[]);
 }
});
