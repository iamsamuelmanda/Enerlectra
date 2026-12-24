import {customerCsvBatchId} from '../client/src/lib/customer-import-csv.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {createClient} from '@supabase/supabase-js';
import {ORGANIZATION_CAPABILITY_KEYS} from '../server/src/services/organizationCapabilityRegistry.ts';

test('customer import previews real matches, saves numeric row receipts and safely resumes within current tenant authority',{
 skip:process.env.REQUIRE_LIVE_INTEGRATION!=='true',
},async()=>{
 const url=process.env.SUPABASE_TEST_URL;assert.equal(new URL(url).hostname,'nbtsjtemfvnrnohmbzie.supabase.co');
 const base=process.env.ONBOARDING_TEST_API_URL;
 const admin=createClient(url,process.env.SUPABASE_TEST_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
 const users=[],orgs=[],clients=[];let roleId,membershipId,fallbackRoleId;
 async function request(w,path,method='GET',body,expected=200){
  const response=await fetch(base+'/api'+path,{method,headers:{Authorization:'Bearer '+w.token,'X-Organization-ID':w.org,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const data=await response.json();assert.equal(response.status,expected,JSON.stringify({path,status:response.status,data}));return data;
 }
 async function workspace(label){
  const email='ci-import-'+crypto.randomUUID()+'@example.invalid',password='Import!Aa9-'+crypto.randomUUID();
  const created=await admin.auth.admin.createUser({email,password,email_confirm:true});assert.ifError(created.error);users.push(created.data.user.id);
  const client=createClient(url,process.env.SUPABASE_TEST_ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false}});clients.push(client);
  const login=await client.auth.signInWithPassword({email,password});assert.ifError(login.error);
  const w={client,token:login.data.session.access_token,org:''};
  w.org=(await request(w,'/onboarding/organizations','POST',{name:'CI Customer Import '+label+' '+crypto.randomUUID(),intent:'OWNER'},201)).organization.id;orgs.push(w.org);
  const actor=await admin.from('actors').select('id').eq('auth_user_id',created.data.user.id).single();assert.ifError(actor.error);w.actor=actor.data.id;
  await request(w,'/organization/context','PUT',{profileName:'CI customer import acceptance',profileConfiguration:{},capabilities:ORGANIZATION_CAPABILITY_KEYS.map(key=>({key,status:key==='CUSTOMER_MANAGEMENT'?'ENABLED':'DISABLED',configuration:{}}))});
  const context=await request(w,'/organization/context');assert.deepEqual(context.operatingContext.capabilities,['CUSTOMER_MANAGEMENT']);
  return w;
 }
 async function count(w,table){const r=await admin.from(table).select('id',{count:'exact',head:true}).eq('organization_id',w.org);assert.ifError(r.error);return r.count;}
 try{
  const alpha=await workspace('Alpha'),beta=await workspace('Beta');
  const seed=(await request(alpha,'/resources/customers','POST',{name:'Existing import customer',email:'Mixed.Case@example.invalid',phone:'+260 970 333 444'},201)).customer;
  const suffix=crypto.randomUUID();
  const rows=[
   {name:'CI Import A '+suffix,email:'new.'+suffix+'@example.invalid',phone:'+260 970 111 222',externalRef:'import-'+suffix},
   {name:'Existing match',email:'MIXED.CASE@EXAMPLE.INVALID',phone:'+260970555666'},
   {name:'Same new email',email:('new.'+suffix+'@example.invalid').toUpperCase()},
   {name:'CI Import C '+suffix,email:'other.'+suffix+'@example.invalid',phone:'+260970555666'},
   {name:'Existing phone match',phone:'+260970333444'},
  ];
  const preview=await request(alpha,'/resources/customers/import/preview','POST',{rows});
  assert.equal(preview.duplicateCount,3);assert.equal(preview.rows[0].duplicate,null);
  assert.equal(preview.rows[1].duplicate.id,seed.id);assert.equal(preview.rows[2].duplicate.id,'file-row-0');
  assert.equal(preview.rows[3].duplicate,null,'a skipped row does not create a virtual phone match');assert.equal(preview.rows[4].duplicate.id,seed.id);
  assert.equal(await count(alpha,'customers'),1);assert.equal(await count(alpha,'customer_import_records'),0,'preview never persists customers or receipts');
  const batchId=await customerCsvBatchId(rows);
  const concurrent=await Promise.all(Array.from({length:3},()=>request(alpha,'/resources/customers/import','POST',{batchId:batchId.toUpperCase(),rows,organizationId:beta.org,actorId:beta.actor})));
  const first=concurrent[0];assert.equal(first.organizationId,alpha.org);assert.equal(first.batchId,batchId);
  assert.equal(first.imported,2);assert.equal(first.skipped,3);assert.equal(first.invalid,0);
  assert.ok(concurrent.every(r=>JSON.stringify(r.results)===JSON.stringify(first.results)));
  assert.equal(await count(alpha,'customers'),3);assert.equal(await count(alpha,'customer_import_records'),5);
  const intelligence=await request(alpha,'/intelligence/ellie/organization');
  assert.equal(intelligence.organizationalIntelligence.operationalPosture.customerCount,3);
  assert.deepEqual(intelligence.organizationalIntelligence.organizationProfile.enabledCapabilities,['CUSTOMER_MANAGEMENT']);
  assert.equal(await count(alpha,'work_items'),0,'direct imports do not manufacture coordination Work');
  const receipts=await admin.from('customer_import_records').select('source_row,created_by_actor_id,request_fingerprint').eq('organization_id',alpha.org).eq('batch_id',batchId).order('source_row');
  assert.ifError(receipts.error);assert.deepEqual(receipts.data.map(r=>r.source_row),[0,1,2,3,4]);
  assert.ok(receipts.data.every(r=>r.created_by_actor_id===alpha.actor&&/^[a-f0-9]{64}$/.test(r.request_fingerprint)));
  const changed=rows.map((row,i)=>i===3?{...row,name:'Changed after save'}:row);
  const conflict=await request(alpha,'/resources/customers/import','POST',{batchId,rows:changed},409);assert.equal(conflict.code,'CUSTOMER_IMPORT_REQUEST_CONFLICT');
  assert.equal(await count(alpha,'customers'),3);assert.equal(await count(alpha,'customer_import_records'),5);
  const found=await request(alpha,'/resources/customers?search='+encodeURIComponent('CI Import A '+suffix));
  assert.ok(found.customers.some(r=>r.id===first.results[0].customerId));
  const invalidPreview=await request(alpha,'/resources/customers/import/preview','POST',{rows:[{name:'x'.repeat(201)}]},400);assert.equal(invalidPreview.code,'IMPORT_NAME_INVALID');
  await request(alpha,'/resources/customers/import/preview','POST',{rows:[{name:'Bad phone',phone:'-------'}]},400);
  await request(alpha,'/resources/customers/import','POST',{batchId:'-'.repeat(36),rows:[{name:'Invalid batch'}]},400);
  const invalid=await request(alpha,'/resources/customers/import','POST',{batchId:crypto.randomUUID(),rows:[{name:'x'.repeat(201)}]});assert.equal(invalid.invalid,1);
  assert.equal(await count(alpha,'customer_import_records'),5);
  const other=await request(beta,'/resources/customers/import','POST',{batchId,rows:[rows[0]]});assert.equal(other.imported,1);assert.notEqual(other.results[0].customerId,first.results[0].customerId);
  await request({...beta,org:alpha.org},'/resources/customers/import','POST',{batchId,rows},403);
  const hidden=await beta.client.from('customer_import_records').select('id').eq('organization_id',alpha.org);assert.ifError(hidden.error);assert.deepEqual(hidden.data,[]);
  const direct=await alpha.client.rpc('import_customer_record',{p_organization_id:alpha.org,p_actor_id:alpha.actor,p_batch_id:crypto.randomUUID(),p_row_key:crypto.randomUUID()+':0',p_name:'Direct call denied'});assert.ok(direct.error);assert.match(direct.error.message,/permission denied/);
  const forged=await admin.from('customer_import_records').insert({organization_id:alpha.org,batch_id:crypto.randomUUID(),row_key:crypto.randomUUID()+':0',result_status:'IMPORTED',customer_id:other.results[0].customerId,source_row:0,created_by_actor_id:alpha.actor,request_fingerprint:'a'.repeat(64)});
  assert.ok(forged.error);assert.equal(forged.error.code,'23503');
  const sharedEmail='concurrent.'+crypto.randomUUID()+'@example.invalid';
  const distinctBatches=await Promise.all([0,1].map(i=>request(alpha,'/resources/customers/import','POST',{batchId:crypto.randomUUID(),rows:[{name:'Concurrent import '+i,email:sharedEmail}]})));
  assert.equal(distinctBatches.reduce((n,r)=>n+r.imported,0),1);assert.equal(distinctBatches.reduce((n,r)=>n+r.skipped,0),1);
  const createBatch=crypto.randomUUID(),createRows=[{name:'Explicit additional customer',email:rows[0].email,duplicateMode:'create'}];
  const explicit=await request(alpha,'/resources/customers/import','POST',{batchId:createBatch,rows:createRows});assert.equal(explicit.imported,1);assert.notEqual(explicit.results[0].customerId,first.results[0].customerId);
  assert.equal((await request(alpha,'/resources/customers/import','POST',{batchId:createBatch,rows:createRows})).results[0].customerId,explicit.results[0].customerId);
  const beforeReferenceConflict=await count(alpha,'customers');
  const referenceConflict=await request(alpha,'/resources/customers/import','POST',{batchId:crypto.randomUUID(),rows:[{name:'Reference already in use',externalRef:rows[0].externalRef,duplicateMode:'create'}]},409);
  assert.equal(referenceConflict.code,'CUSTOMER_REFERENCE_CONFLICT');assert.equal(await count(alpha,'customers'),beforeReferenceConflict);
  const partialBatch=crypto.randomUUID(),partialRows=[{name:'Valid partial import '+suffix},{name:'x'.repeat(201)}];
  const partial=await request(alpha,'/resources/customers/import','POST',{batchId:partialBatch,rows:partialRows});assert.equal(partial.imported,1);assert.equal(partial.invalid,1);
  const corrected=await request(alpha,'/resources/customers/import','POST',{batchId:partialBatch,rows:[partialRows[0],{name:'x'.repeat(200)}]});
  assert.equal(corrected.imported,2);assert.equal(corrected.invalid,0);assert.equal(corrected.results[0].customerId,partial.results[0].customerId);
  const legacyBatch=crypto.randomUUID();const legacy=await admin.from('customer_import_records').insert({organization_id:alpha.org,batch_id:legacyBatch,row_key:legacyBatch+':0',result_status:'IMPORTED',customer_id:seed.id,source_row:0,created_by_actor_id:alpha.actor});assert.ifError(legacy.error);
  const legacyRetry=await request(alpha,'/resources/customers/import','POST',{batchId:legacyBatch,rows:[{name:'Older saved customer'}]},409);assert.equal(legacyRetry.code,'CUSTOMER_IMPORT_LEGACY_RECEIPT_REVIEW_REQUIRED');

  const fallback=await admin.from('roles').select('id').eq('key','TECHNICIAN').single();assert.ifError(fallback.error);fallbackRoleId=fallback.data.id;
  const role=await admin.from('roles').insert({key:'CI_IMPORT_WRITER_'+crypto.randomUUID().replaceAll('-',''),name:'CI import writer'}).select('id').single();assert.ifError(role.error);roleId=role.data.id;
  const permissions=await admin.from('permissions').select('id,key').in('key',['customer.read','customer.write']);assert.ifError(permissions.error);assert.equal(permissions.data.length,2);
  const grants=await admin.from('role_permissions').insert(permissions.data.filter(p=>p.key==='customer.write').map(p=>({role_id:roleId,permission_id:p.id})));assert.ifError(grants.error);
  const membership=await admin.from('memberships').insert({organization_id:alpha.org,actor_id:beta.actor,role_id:roleId,status:'ACTIVE'}).select('id').single();assert.ifError(membership.error);membershipId=membership.data.id;
  const assigned=await admin.from('membership_roles').upsert({membership_id:membershipId,role_id:roleId},{onConflict:'membership_id,role_id'});assert.ifError(assigned.error);
  const member={...beta,org:alpha.org};
  const noRead=await request(member,'/resources/customers/import/preview','POST',{rows},403);assert.equal(noRead.permission,'customer.read');assert.equal(noRead.rows,undefined);
  await request(member,'/resources/customers/import','POST',{batchId:crypto.randomUUID(),rows:[{name:'Read access required'}]},403);
  const noReadDatabase=await admin.rpc('preview_customer_import',{p_organization_id:alpha.org,p_actor_id:beta.actor,p_rows:[{name:'Read access required'}]});
  assert.ok(noReadDatabase.error);assert.match(noReadDatabase.error.message,/CUSTOMER_READ_PERMISSION_REQUIRED/);
  const readGranted=await admin.from('role_permissions').insert({role_id:roleId,permission_id:permissions.data.find(p=>p.key==='customer.read').id});assert.ifError(readGranted.error);
  await request(member,'/resources/customers/import','POST',{batchId,rows},409);
  const memberBatch=crypto.randomUUID(),memberRows=[{name:'Current member import',email:crypto.randomUUID()+'@example.invalid'}];
  await request(member,'/resources/customers/import','POST',{batchId:memberBatch,rows:memberRows});
  const attributed=await admin.from('customer_import_records').select('created_by_actor_id').eq('organization_id',alpha.org).eq('batch_id',memberBatch).single();assert.ifError(attributed.error);assert.equal(attributed.data.created_by_actor_id,beta.actor);
  const interruptedBatch=crypto.randomUUID(),interruptedRows=Array.from({length:50},(_,i)=>({name:'Interrupted import '+i+' '+suffix,email:'interrupt.'+i+'.'+suffix+'@example.invalid'}));
  const beforeInterruption=await count(alpha,'customers');let interruptedResult;
  const pending=request(member,'/resources/customers/import','POST',{batchId:interruptedBatch,rows:interruptedRows},403)
   .then(value=>{interruptedResult={value};},error=>{interruptedResult={error};});
  let savedCount=0;
  for(let poll=0;poll<40&&!interruptedResult;poll++){
   const saved=await admin.from('customer_import_records').select('id',{count:'exact',head:true}).eq('organization_id',alpha.org).eq('batch_id',interruptedBatch);assert.ifError(saved.error);savedCount=saved.count;
   if(savedCount>0)break;
   await new Promise(resolve=>setTimeout(resolve,75));
  }
  const revoked=await admin.from('memberships').update({status:'REVOKED'}).eq('id',membershipId);assert.ifError(revoked.error);
  await pending;if(interruptedResult.error)throw interruptedResult.error;
  assert.ok(savedCount>0&&savedCount<50,'revoke after a real row commit and before the batch completes');
  assert.equal(interruptedResult.value.code,'CUSTOMER_IMPORT_ACCESS_CHANGED');
  const partialReceipts=await admin.from('customer_import_records').select('id',{count:'exact',head:true}).eq('organization_id',alpha.org).eq('batch_id',interruptedBatch);assert.ifError(partialReceipts.error);assert.ok(partialReceipts.count>0&&partialReceipts.count<50);
  const reactivated=await admin.from('memberships').update({status:'ACTIVE'}).eq('id',membershipId);assert.ifError(reactivated.error);
  const resumed=await request(member,'/resources/customers/import','POST',{batchId:interruptedBatch,rows:interruptedRows});assert.equal(resumed.imported,50);
  assert.equal(await count(alpha,'customers'),beforeInterruption+50,'resumption retains prior effects without duplicates');
  const revokedAgain=await admin.from('memberships').update({status:'REVOKED'}).eq('id',membershipId);assert.ifError(revokedAgain.error);
  await request(member,'/resources/customers/import','POST',{batchId:memberBatch,rows:memberRows},403);
  await request(beta,'/resources/customers/import','POST',{batchId,rows:[rows[0]]});
  const switched=await request(beta,'/intelligence/ellie/organization');assert.equal(switched.organizationalIntelligence.operationalPosture.customerCount,1);
  assert.equal(await count(alpha,'work_items'),0);
 }finally{
  const errors=[];
  if(membershipId&&fallbackRoleId){
   const changed=await admin.from('memberships').update({status:'REVOKED',role_id:fallbackRoleId}).eq('id',membershipId);if(changed.error)errors.push(changed.error.message);
   const removed=await admin.from('membership_roles').delete().eq('membership_id',membershipId).eq('role_id',roleId);if(removed.error)errors.push(removed.error.message);
  }
  if(roleId){const removed=await admin.from('roles').delete().eq('id',roleId);if(removed.error)errors.push(removed.error.message);}
  for(const client of clients)await client.auth.signOut();
  for(const id of orgs){const archived=await admin.from('organizations').update({status:'ARCHIVED'}).eq('id',id);if(archived.error)errors.push(archived.error.message);}
  for(const id of users){const removed=await admin.auth.admin.deleteUser(id);if(removed.error)errors.push(removed.error.message);}
  assert.deepEqual(errors,[]);
 }
});
