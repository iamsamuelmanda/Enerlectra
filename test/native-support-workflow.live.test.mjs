import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {createClient} from '@supabase/supabase-js';
import {ORGANIZATION_CAPABILITY_KEYS as capabilityKeys} from '../server/src/services/organizationCapabilityRegistry.ts';
import {capabilitySelectionPayload} from '../client/src/lib/capability-selection.ts';
import { defaultAgentStepHandlers, processAgentRunWithLease } from '../server/src/services/agentRuntimeWorker.ts';

test('authenticated native workflows retain operational handoffs and closure evidence', {
  skip:process.env.REQUIRE_LIVE_INTEGRATION !== 'true',
}, async()=>{
  const url=process.env.SUPABASE_TEST_URL;
  assert.equal(new URL(url).hostname,'nbtsjtemfvnrnohmbzie.supabase.co','Use only the designated test project');
  const admin=createClient(url,process.env.SUPABASE_TEST_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
  const base=process.env.ONBOARDING_TEST_API_URL;
  assert.ok(base,'An authenticated test API is required');
  assert.equal(new URL(base).hostname,'127.0.0.1','Use the loopback candidate API only');
  const identities=[],organisations=[],sessions=[];
  async function workspace(label){
    const email='enerlectra-native-support-'+crypto.randomUUID()+'@example.com';
    const password='CI-Support!Aa9-'+crypto.randomUUID();
    const created=await admin.auth.admin.createUser({email,password,email_confirm:true});
    assert.ifError(created.error);identities.push(created.data.user.id);
    const client=createClient(url,process.env.SUPABASE_TEST_ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
    sessions.push(client);
    const signed=await client.auth.signInWithPassword({email,password});
    assert.ifError(signed.error);
    const token=signed.data.session.access_token;
    const response=await fetch(base+'/api/onboarding/organizations',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({name:'CI Native Support '+label+' '+crypto.randomUUID(),intent:'OWNER'})});
    const body=await response.json();assert.equal(response.status,201,JSON.stringify(body));
    organisations.push(body.organization.id);
    return {token,organizationId:body.organization.id,userId:created.data.user.id};
  }
  async function request(identity,path,method='GET',body,expected=200){
    const send=()=>fetch(base+'/api'+path,{
      method,headers:{Authorization:'Bearer '+identity.token,'X-Organization-ID':identity.organizationId,'Content-Type':'application/json'},
      ...(body===undefined?{}:{body:JSON.stringify(body)}),
    });
    let response=await send();
    // The app answers 503 with Retry-After when the shared test database stalls. Do what it says,
    // for reads only, so a stall is not reported as a product failure. Anything else still fails.
    for(let again=0;again<2&&method==='GET'&&expected===200&&response.status===503&&response.headers.has('retry-after');again++){
      await response.body?.cancel();
      await new Promise(resolve=>setTimeout(resolve,Number(response.headers.get('retry-after'))*1000));
      response=await send();
    }
    const data=await response.json();
    assert.equal(response.status,expected,JSON.stringify(data));
    return data;
  }
  try{
    const alpha=await workspace('Alpha'),beta=await workspace('Beta');
    const settings = status => ({profileName:'CI Activation acceptance',profileConfiguration:{},
      capabilities:capabilityKeys.map(key=>({key,status,configuration:{activationTest:'retained'}}))});
    // These work areas have dedicated APIs rather than generic capability records.
    const dedicated = {
      STOCK: { read: '/stock/summary', write: '/stock/products' },
      PAYGO: { read: '/paygo/summary', write: '/paygo/plans' },
      SALES: { read: '/sales/summary', write: '/sales/quotes' },
    };
    async function assertActivation(identity,status){
      const context=await request(identity,'/organization/context');
      assert.equal(context.organizationId,identity.organizationId);
      assert.deepEqual(new Set(context.operatingContext.capabilities),new Set(status==='ENABLED'?capabilityKeys:[]));
      const inventory=await request(identity,'/workspace/capabilities');
      for(const key of capabilityKeys){
        assert.equal(context.operatingContext.capabilityStatuses[key],status);
        assert.deepEqual(context.operatingContext.capabilityConfiguration[key],{activationTest:'retained'});
        const entry=inventory.registry.nativeCapabilities.find(item=>item.key===key);
        assert.equal(entry.enabled,status==='ENABLED',key+' activation in registry');
        assert.equal(entry.authorized,true,key+' owner authorization (requires '+entry.requiredPermission+')');
        const list=key==='COLLECTIONS'?'/collections/obligations':'/capability-operations/'+key+'/records';
        const routes=dedicated[key]??{read:list,write:list};
        await request(identity,routes.read,'GET',undefined,status==='ENABLED'?200:409);
        if(status!=='ENABLED')await request(identity,routes.write,'POST',{},409);
      }
      const ellie=await request(identity,'/intelligence/ellie/organization');
      assert.deepEqual(new Set(ellie.organizationalIntelligence.organizationProfile.enabledCapabilities),new Set(status==='ENABLED'?capabilityKeys:[]));
      assert.ok(capabilityKeys.every(key=>ellie.organizationalIntelligence.organizationProfile.capabilityStatuses[key]===status));
      assert.ok(ellie.organizationalIntelligence.evidenceCoverage.nativeSources.every(item=>item.visibility===(status==='ENABLED'?'VISIBLE':'NOT_ENABLED')));
      return ellie;
    }
    await request(alpha,'/organization/context','PUT',settings('CONFIGURED'));
    await assertActivation(alpha,'CONFIGURED');
    // Use the same selection serializer as Settings. Configured records must
    // become ENABLED on explicit activation, never remain silently configured.
    const selected=capabilitySelectionPayload(capabilityKeys,capabilityKeys,Object.fromEntries(capabilityKeys.map(key=>[key,{activationTest:'retained'}])));
    const saved=await request(alpha,'/organization/context','PUT',{...settings('ENABLED'),capabilities:selected});
    assert.deepEqual(new Set(saved.operatingContext.capabilities),new Set(capabilityKeys));
    await assertActivation(alpha,'ENABLED');
    await request(beta,'/organization/context','PUT',settings('ENABLED'));
    await request({...alpha,organizationId:beta.organizationId},'/organization/context','PUT',settings('DISABLED'),403);
    await request(alpha,'/organization/context','PUT',{...settings('ENABLED'),capabilities:[{key:'INVENTED_CAPABILITY',status:'ENABLED'}]},400);
    const customer=(await request(alpha,'/resources/customers','POST',{name:'CI Service Customer'},201)).customer;
    const site=(await request(alpha,'/resources/sites','POST',{name:'CI Customer location',customerId:customer.id},201)).site;
    const root='/capability-operations/CUSTOMER_SUPPORT/records';
    const created=(await request(alpha,root,'POST',{title:'Equipment service enquiry',customerId:customer.id,siteId:site.id,category:'TECHNICAL'},201)).record;
    const path=root+'/'+created.id;
    await request(beta,path,'GET',undefined,404);
    await request(beta,path,'PATCH',{title:'Unauthorised edit'},404);
    const evidence=[{type:'SERVICE_RECORD',reference:'CI Support resolution'}];
    await request(alpha,path+'/outcome','PATCH',{status:'IN_PROGRESS',outcome:'Assigned for investigation',evidence});
    await request(alpha,'/capability-operations/customer-support/'+created.id+'/responses','POST',{channel:'PHONE',summary:'Confirmed the issue and agreed the next step'},201);
    await request(alpha,path+'/outcome','PATCH',{status:'RESOLVED',outcome:'Customer confirmed the issue is resolved',evidence});
    await request(alpha,path+'/outcome','PATCH',{status:'CLOSED',outcome:'Resolution reviewed and case closed',evidence});
    const reopened=(await request(alpha,path)).record;
    assert.equal(reopened.status,'CLOSED');
    assert.equal(reopened.customer_id,customer.id);assert.equal(reopened.site_id,site.id);
    assert.equal(reopened.details.responses.length,1);
    assert.equal(reopened.details.responses[0].summary,'Confirmed the issue and agreed the next step');
    const history=await request(alpha,path+'/events');
    assert.ok(history.events.length>=4);
    assert.ok(history.events.some(event=>event.after_state.status==='CLOSED'));
    await request(alpha,path,'PATCH',{title:'Edit after closure'},409);
    await request(alpha,'/capability-operations/customer-support/'+created.id+'/responses','POST',{channel:'PHONE',summary:'Late modification'},409);
    const obligation=(await request(alpha,'/collections/obligations','POST',{
      customerId:customer.id,description:'CI service invoice',amountDue:0.30,currency:'ZMW',
    },201)).obligation;
    const paymentPath='/collections/obligations/'+obligation.id;
    await request(beta,paymentPath,'GET',undefined,404);
    async function collect(amount,receipt){
      const attempt=(await request(alpha,paymentPath+'/attempts','POST',{
        amountRequested:amount,currency:'ZMW',channel:'CASH',idempotencyKey:receipt,
      },201)).attempt;
      const body={attemptId:attempt.id,paymentReference:receipt,amount,currency:'ZMW',confirmedAt:new Date().toISOString()};
      await request(alpha,paymentPath+'/confirm-payment','POST',body);
      return body;
    }
    const partial=await collect(0.01,'CI-RECEIPT-'+crypto.randomUUID());
    const first=await request(alpha,paymentPath);
    assert.equal(first.obligation.status,'PARTIALLY_PAID');
    assert.equal(Number(first.obligation.amount_allocated),0.01);
    await request(alpha,paymentPath+'/confirm-payment','POST',partial);
    const repeated=await request(alpha,paymentPath);
    assert.equal(repeated.allocations.length,1);
    assert.equal(Number(repeated.obligation.amount_allocated),0.01);
    await collect(0.29,'CI-RECEIPT-'+crypto.randomUUID());
    const settled=await request(alpha,paymentPath);
    assert.equal(settled.obligation.status,'PAID');
    assert.equal(Number(settled.obligation.amount_allocated),0.30);
    assert.equal(settled.allocations.length,2);
    assert.ok(settled.events.length>=3);
    await request(alpha,paymentPath+'/attempts','POST',{
      amountRequested:0.01,currency:'ZMW',channel:'CASH',idempotencyKey:crypto.randomUUID(),
    },400);
    const installation=(await request(alpha,'/capability-operations/INSTALLATION/records','POST',{
      title:'CI Equipment deployment',customerId:customer.id,siteId:site.id,
    },201)).record;
    const installPath='/capability-operations/INSTALLATION/records/'+installation.id;
    const progress=async(path,status)=>request(alpha,path+'/outcome','PATCH',{
      status,outcome:'CI verified '+status,evidence,
    });
    await progress(installPath,'PLANNED');
    await progress(installPath,'IN_PROGRESS');
    const stepsPath='/capability-operations/installation/'+installation.id+'/steps';
    const step=(await request(alpha,stepsPath,'POST',{title:'Verify equipment installation'},201)).step;
    const handoverPath='/capability-operations/installation/'+installation.id+'/handover';
    await request(alpha,handoverPath,'POST',{acceptedBy:'CI Customer representative',evidence},409);
    await request(alpha,stepsPath+'/'+step.id,'PATCH',{status:'IN_PROGRESS'});
    await request(alpha,stepsPath+'/'+step.id,'PATCH',{status:'COMPLETED',outcome:'Installed and checked',evidence});
    await request(alpha,handoverPath,'POST',{acceptedBy:'CI Customer representative',evidence});
    const handovers=await request(alpha,'/capability-operations/commissioning/sites/'+site.id+'/handovers');
    assert.ok(handovers.orders.some(order=>order.id===installation.id));
    const run=(await request(alpha,'/capability-operations/COMMISSIONING/records','POST',{
      title:'CI Technical acceptance',siteId:site.id,installationOrderId:installation.id,
    },201)).record;
    const runPath='/capability-operations/COMMISSIONING/records/'+run.id;
    await request(beta,runPath,'GET',undefined,404);
    await progress(runPath,'IN_PROGRESS');
    const testsPath='/capability-operations/commissioning/'+run.id+'/tests';
    const check={testCode:'ACCEPTANCE',testName:'Required acceptance inspection',isRequired:true,evidence,finalize:true};
    const failed=await request(alpha,testsPath,'POST',{...check,result:'FAIL'},201);
    assert.equal(failed.runStatus,'FAILED');
    await progress(runPath,'REQUIRES_RETEST');
    const passed=await request(alpha,testsPath,'POST',{...check,result:'PASS'},201);
    assert.equal(passed.runStatus,'PASSED');
    const attempts=await request(alpha,testsPath);
    assert.equal(attempts.total,2);
    assert.deepEqual(attempts.attempts.map(test=>test.result).sort(),['FAIL','PASS']);
    const acceptancePath='/capability-operations/commissioning/'+run.id+'/acceptance';
    const acceptance={acceptanceStatement:'Independently reviewed the checks and handover',evidence};
    const asset=(await request(alpha,'/resources/assets','POST',{
      assetType:'Service equipment',serialNumber:'CI-'+crypto.randomUUID(),siteId:site.id,customerId:customer.id,
    },201)).asset;
    const equipmentPath='/capability-operations/commissioning/'+run.id+'/equipment';
    await request(alpha,equipmentPath,'POST',{assetId:asset.id},409);
    await request(alpha,acceptancePath,'POST',acceptance,409);
    const actor=await admin.from('actors').select('id').eq('auth_user_id',beta.userId).single();
    assert.ifError(actor.error);
    const owner=await admin.from('memberships').select('role_id').eq('organization_id',alpha.organizationId).single();
    assert.ifError(owner.error);
    const member=await admin.from('memberships').insert({
      organization_id:alpha.organizationId,actor_id:actor.data.id,role_id:owner.data.role_id,status:'ACTIVE',
    }).select('id').single();
    assert.ifError(member.error);
    const role=await admin.from('membership_roles').upsert({membership_id:member.data.id,role_id:owner.data.role_id},{onConflict:'membership_id,role_id'});
    assert.ifError(role.error);
    await request({...beta,organizationId:alpha.organizationId},acceptancePath,'POST',acceptance);
    const accepted=(await request(alpha,runPath)).record;
    assert.equal(accepted.status,'ACCEPTED');
    assert.equal(accepted.installation_order_id,installation.id);
    assert.equal(accepted.site_id,site.id);
    const equipment=(await request(alpha,equipmentPath,'POST',{assetId:asset.id},201)).record;
    const equipmentReplay=await request(alpha,equipmentPath,'POST',{assetId:asset.id});
    assert.equal(equipmentReplay.duplicate,true);assert.equal(equipmentReplay.record.id,equipment.id);
    const handedOver=await request(alpha,equipmentPath);
    assert.equal(handedOver.records.length,1);assert.equal(handedOver.records[0].equipment.serial_number,asset.serial_number);
    const equipmentHistory=await request(alpha,'/resources/operations-history?assetId='+asset.id);
    assert.ok(equipmentHistory.history.some(item=>item.id===run.id&&item.source==='COMMISSIONING'&&item.status==='ACCEPTED'));
    await request(beta,equipmentPath,'GET',undefined,404);
    await request(beta,equipmentPath,'POST',{assetId:asset.id},404);
    const elsewhere=(await request(alpha,'/resources/assets','POST',{assetType:'Unassigned equipment',serialNumber:'CI-'+crypto.randomUUID()},201)).asset;
    await request(alpha,equipmentPath,'POST',{assetId:elsewhere.id},409);
    const correctionsPath=equipmentPath+'/'+equipment.id+'/corrections';
    const correctionInput={action:'WITHDRAW',reason:'Equipment identity was selected in error',expectedRevision:0,requestKey:crypto.randomUUID()};
    await request(alpha,correctionsPath,'POST',{...correctionInput,reason:'short'},422);
    await request(beta,correctionsPath,'POST',correctionInput,404);
    await request(beta,correctionsPath,'GET',undefined,404);
    const operatorRole=await admin.from('roles').select('id').eq('key','OPERATOR').single();assert.ifError(operatorRole.error);
    const operatorAssignment=await admin.from('membership_roles').update({role_id:operatorRole.data.id}).eq('membership_id',member.data.id).eq('role_id',owner.data.role_id);assert.ifError(operatorAssignment.error);
    await request({...beta,organizationId:alpha.organizationId},correctionsPath,'POST',correctionInput,403);
    const forbiddenCorrection=await admin.rpc('correct_commissioned_asset',{p_organization_id:alpha.organizationId,p_run_id:run.id,p_record_id:equipment.id,p_actor_id:actor.data.id,p_action:'WITHDRAW',p_reason:correctionInput.reason,p_expected_revision:0,p_request_key:crypto.randomUUID()});
    assert.match(forbiddenCorrection.error?.message??'',/PERMISSION_REQUIRED/);
    const removed=await request(alpha,correctionsPath,'POST',correctionInput,201);
    assert.equal(removed.correction.revision,1);assert.equal(removed.correction.recorded_by,equipment.recorded_by);
    const immutableCorrection=await admin.from('asset_commissioning_corrections').update({reason:'Attempt to rewrite historical evidence'}).eq('id',removed.correction.id);
    assert.match(immutableCorrection.error?.message??'',/permission denied/i);
    assert.equal((await request(alpha,correctionsPath,'POST',correctionInput)).correction.id,removed.correction.id);
    const removedRecord=(await request(alpha,equipmentPath)).records.find(item=>item.id===equipment.id);
    assert.equal(removedRecord.linkStatus,'WITHDRAWN');assert.equal(removedRecord.revision,1);assert.equal(removedRecord.correction.reason,correctionInput.reason);
    assert.equal((await request(alpha,correctionsPath)).corrections.length,1);
    assert.equal((await request({...beta,organizationId:alpha.organizationId},correctionsPath)).corrections.length,1);
    const withdrawnHistory=await request(alpha,'/resources/operations-history?assetId='+asset.id);
    assert.ok(withdrawnHistory.history.some(item=>item.id===run.id&&item.status==='LINK_WITHDRAWN'));
    assert.equal((await request(alpha,runPath)).record.status,'ACCEPTED');
    await request(alpha,equipmentPath,'POST',{assetId:asset.id},409);
    await request(alpha,correctionsPath,'POST',{...correctionInput,reason:'Different correction using the same request'},409);
    const restoration={action:'RESTORE',reason:'Equipment identity checked against acceptance evidence',expectedRevision:1,requestKey:crypto.randomUUID()};
    await request(alpha,correctionsPath,'POST',{...restoration,expectedRevision:0},409);
    await request(alpha,'/resources/assets/'+asset.id,'PATCH',{siteId:null});
    await request(alpha,correctionsPath,'POST',restoration,409);
    await request(alpha,'/resources/assets/'+asset.id,'PATCH',{siteId:site.id});
    assert.equal((await request(alpha,correctionsPath,'POST',restoration,201)).correction.revision,2);
    assert.equal((await request(alpha,correctionsPath,'POST',correctionInput)).duplicate,true);
    assert.equal((await request(alpha,equipmentPath)).records.find(item=>item.id===equipment.id).linkStatus,'ACTIVE');
    assert.equal((await request(alpha,correctionsPath)).corrections.length,2);
    const concurrent=await Promise.all([1,2].map(async number=>{
      const response=await fetch(base+'/api'+correctionsPath,{method:'POST',headers:{Authorization:'Bearer '+alpha.token,'X-Organization-ID':alpha.organizationId,'Content-Type':'application/json'},body:JSON.stringify({action:'WITHDRAW',reason:'Concurrent review '+number+' of the same equipment',expectedRevision:2,requestKey:crypto.randomUUID()})});
      return {status:response.status,body:await response.json()};
    }));
    assert.deepEqual(concurrent.map(item=>item.status).sort(),[201,409]);
    assert.equal((await request(alpha,correctionsPath)).corrections.length,3);
    const revisionFour=(await request(alpha,correctionsPath,'POST',{...restoration,expectedRevision:3,requestKey:crypto.randomUUID()},201)).correction;
    assert.equal((await request(alpha,equipmentPath)).records.find(item=>item.id===equipment.id).revision,4);


    // Capability-led path: native detection, ownership and outcome do not create
    // generic Work, a Situation, a note, a message, or a chat.
    const directAttention='/capability-operations/monitoring/attention';
    const directPeer={...beta,organizationId:alpha.organizationId};
    const alphaActorForAlert=await admin.from('actors').select('id').eq('auth_user_id',alpha.userId).single();
    assert.ifError(alphaActorForAlert.error);
    async function genericRecords() {
      const results=await Promise.all(['work_items','situations'].map(table=>
        admin.from(table).select('id',{head:true,count:'exact'}).eq('organization_id',alpha.organizationId)));
      for(const result of results)assert.ifError(result.error);
      return results.map(result=>result.count);
    }
    const countsBeforeAlert=await genericRecords();
    const directSignal={sourceKey:'native-alert-fixture',sourceEventId:crypto.randomUUID(),alertCode:'READINGS_REQUIRE_REVIEW',
      title:'Review unexpected output',severity:'HIGH',observedAt:new Date().toISOString(),siteId:site.id,assetId:asset.id};
    const directAlert=(await request(alpha,'/capability-operations/monitoring/events','POST',directSignal,201)).alert;
    const directPath='/capability-operations/MONITORING/records/'+directAlert.id;
    const matching=async(identity)=>(await request(identity,directAttention)).items.filter(item=>item.id===directAlert.id);
    assert.deepEqual(await matching(alpha),[],'Unassigned alerts stay in Monitoring, not in a personal queue');
    const needsOwner=(await request(alpha,directAttention)).routing?.items ?? [];
    assert.equal(needsOwner.filter(item=>item.id===directAlert.id).length,1,'Manager gets one native alert to route');
    const financeRole=await admin.from('roles').select('id').eq('key','FINANCE').single();assert.ifError(financeRole.error);
    const technicianRole=await admin.from('roles').select('id').eq('key','TECHNICIAN').single();assert.ifError(technicianRole.error);
    const changePeerRole=async (from,to)=>assert.ifError((await admin.from('membership_roles').update({role_id:to})
      .eq('membership_id',member.data.id).eq('role_id',from)).error);
    await changePeerRole(operatorRole.data.id,financeRole.data.id);
    const assigneePath='/capability-operations/assignable-members?capability=MONITORING';
    assert.ok(!(await request(alpha,assigneePath)).members.some(candidate=>candidate.actorId===actor.data.id),'A role without work.execute cannot own a Monitoring alert');
    await request(alpha,directPath,'PATCH',{ownerId:actor.data.id},422);
    await changePeerRole(financeRole.data.id,technicianRole.data.id);
    const techView=await request(directPeer,directAttention);
    assert.equal(Object.hasOwn(techView,'routing'),false,'Technician does not receive the manager routing queue');
    assert.ok((await request(alpha,assigneePath)).members.some(candidate=>candidate.actorId===actor.data.id));

    const assignAlert=async (ownerId)=>{
      const current=(await request(alpha,directPath)).record;
      return request(alpha,directPath,'PATCH',{ownerId,expectedUpdatedAt:current.updated_at});
    };
    await assignAlert(alphaActorForAlert.data.id);
    const [mine]=await matching(alpha);
    assert.equal(mine.href,'/workspace/capabilities/MONITORING?recordId='+directAlert.id);
    assert.match(mine.nextStep,/Review the alert/);
    assert.deepEqual(await matching(directPeer),[]);assert.deepEqual(await matching(beta),[]);
    const replayedAlert=await request(alpha,'/capability-operations/monitoring/events','POST',directSignal);
    assert.equal(replayedAlert.duplicate,true);assert.equal((await matching(alpha)).length,1);
    await request(beta,directPath,'PATCH',{ownerId:actor.data.id},404);
    await assignAlert(actor.data.id);
    assert.deepEqual(await matching(alpha),[],'Previous owner no longer gets the native alert');
    assert.ok(!(await request(alpha,directAttention)).routing.items.some(item=>item.id===directAlert.id),
      'Routing work disappears for the manager after assignment');
    assert.equal((await matching(directPeer))[0].href,mine.href);
    await request(directPeer,directPath+'/outcome','PATCH',{status:'INVESTIGATING',outcome:'Reviewing source readings',evidence});
    assert.match((await matching(directPeer))[0].nextStep,/Record what you find/);
    const closedAlert=(await request(directPeer,directPath+'/outcome','PATCH',{status:'RESOLVED',outcome:'Technician reported sample readings in the expected range',evidence})).record;
    assert.deepEqual(closedAlert.monitoring_outcome_meaning,{alertWorkflowClosed:true,serviceRestorationVerified:false});
    assert.deepEqual(await matching(directPeer),[]);
    const savedAlert=(await request(alpha,directPath)).record;
    assert.equal(savedAlert.status,'RESOLVED');
    assert.deepEqual(savedAlert.monitoring_outcome_meaning,closedAlert.monitoring_outcome_meaning);
    const listedAlert=(await request(alpha,'/capability-operations/MONITORING/records?recordId='+directAlert.id)).records[0];
    assert.deepEqual(listedAlert.monitoring_outcome_meaning,closedAlert.monitoring_outcome_meaning);
    assert.ok((await request(alpha,directPath+'/events')).events.some(item=>item.after_state.status==='RESOLVED'));
    assert.deepEqual(await genericRecords(),countsBeforeAlert,'Native detection, reassignment and resolution create no Work or Situation');
    await changePeerRole(technicianRole.data.id,operatorRole.data.id);

    const event={sourceKey:'acceptance-fixture',sourceEventId:crypto.randomUUID(),alertCode:'INSPECTION_REQUIRED',
      title:'Equipment requires inspection',severity:'HIGH',observedAt:new Date().toISOString(),siteId:site.id,assetId:asset.id};
    const alert=(await request(alpha,'/capability-operations/monitoring/events','POST',event,201)).alert;
    const duplicate=await request(alpha,'/capability-operations/monitoring/events','POST',event);
    assert.equal(duplicate.duplicate,true);assert.equal(duplicate.alert.id,alert.id);
    const followupPath='/capability-operations/monitoring/records/'+alert.id+'/work';
    const followup=(await request(alpha,followupPath,'POST',{},201)).work;
    assert.equal((await request(alpha,followupPath,'POST',{},201)).work.id,followup.id);
    assert.equal(followup.site_id,site.id);assert.equal(followup.asset_id,asset.id);
    await request(beta,followupPath,'POST',{},404);

    // Cross-domain Ellie acceptance: the Monitoring capability creates its
    // own follow-up. That native work, not a duplicate situation or chat,
    // is the source of the operator's Home item.
    assert.equal(followup.situation_id,null);
    const homeEndpoint='/intelligence/ellie/home-attention';
    const workLink='/workspace/work/'+encodeURIComponent(followup.id);
    const beforeWorker=await request(alpha,homeEndpoint);
    assert.ok(!beforeWorker.items.some(item=>item.href===workLink));
    const source=await admin.from('work_item_history').select('id')
      .eq('organization_id',alpha.organizationId).eq('work_item_id',followup.id)
      .eq('event_type','WORK_ITEM_CREATED').single();
    assert.ifError(source.error);
    const candidate=await admin.from('agent_runs').select('id,input')
      .eq('organization_id',alpha.organizationId)
      .contains('input',{source:'native_workspace_activity',sourceRecordType:'work_item_history',sourceRecordId:source.data.id,workItemId:followup.id}).single();
    assert.ifError(candidate.error);
    const eventSource=await admin.from('events').select('event_type,source_observation_id,provenance')
      .eq('organization_id',alpha.organizationId).eq('id',candidate.data.input.eventId).single();
    assert.ifError(eventSource.error);
    assert.equal(eventSource.data.event_type,'WORK_ITEM_CREATED');
    assert.equal(eventSource.data.source_observation_id,candidate.data.input.observationId);
    assert.equal(eventSource.data.provenance.source_record_id,source.data.id);

    const priorReasoning=process.env.PLATFORM_ELLIE_AI_REASONING_ENABLED;
    process.env.PLATFORM_ELLIE_AI_REASONING_ENABLED='false';
    try {
      for (const sequence of [0,1,2]) {
        const ready=await admin.from('agent_runs').select('attempt_count,started_at,status')
          .eq('organization_id',alpha.organizationId).eq('id',candidate.data.id).single();
        assert.ifError(ready.error);
        assert.equal(ready.data.status,'QUEUED');
        const leased=await admin.from('agent_runs').update({
          status:'RUNNING',lease_token:crypto.randomUUID(),lease_expires_at:new Date(Date.now()+120000).toISOString(),
          attempt_count:ready.data.attempt_count+1,started_at:ready.data.started_at??new Date().toISOString(),
        }).eq('organization_id',alpha.organizationId).eq('id',candidate.data.id).eq('status','QUEUED').select('*').single();
        assert.ifError(leased.error);
        const errors=[];
        await processAgentRunWithLease(admin,leased.data,defaultAgentStepHandlers,90,
          error=>errors.push(error instanceof Error?error.message:String(error)));
        assert.deepEqual(errors,[]);
        const step=await admin.from('agent_steps').select('status,error_code')
          .eq('organization_id',alpha.organizationId).eq('agent_run_id',candidate.data.id).eq('sequence_number',sequence).single();
        assert.ifError(step.error);
        assert.equal(step.data.status,'SUCCEEDED',JSON.stringify({sequence,code:step.data.error_code}));
      }
    } finally {
      if(priorReasoning===undefined) delete process.env.PLATFORM_ELLIE_AI_REASONING_ENABLED;
      else process.env.PLATFORM_ELLIE_AI_REASONING_ENABLED=priorReasoning;
    }
    const home=await request(alpha,homeEndpoint);
    const linked=home.items.filter(item=>item.href===workLink);
    assert.equal(linked.length,1,'the native Monitoring follow-up appears once after deterministic review');
    assert.equal(linked[0].workId,followup.id);
    assert.ok(!(await request(beta,homeEndpoint)).items.some(item=>item.href===workLink));

    async function finishWork(work){
      const path='/operations/work/'+work.id+'/transition';
      await request(alpha,path,'POST',{status:'IN_PROGRESS'});
      const finished=await request(alpha,path,'POST',{status:'COMPLETED',reason:'CI inspection and service evidence reviewed'});
      assert.equal(finished.work.status,'COMPLETED');
    }
    await finishWork(followup);
    const alertPath='/capability-operations/MONITORING/records/'+alert.id;
    assert.ok(!(await request(alpha,homeEndpoint)).items.some(item=>item.href===workLink));
    assert.notEqual((await request(alpha,alertPath)).record.status,'RESOLVED',
      'completing follow-up work does not establish that the alert was resolved');
    const chats=await admin.from('ellie_conversations').select('id',{count:'exact',head:true})
      .eq('organization_id',alpha.organizationId);
    assert.ifError(chats.error);
    assert.equal(chats.count,0);
    await progress(alertPath,'INVESTIGATING');
    await progress(alertPath,'RESOLVED');
    const alertHistory=await request(alpha,alertPath+'/events');
    assert.ok(alertHistory.events.some(item=>item.after_state.status==='RESOLVED'));
    const dueAt=new Date(Date.now()+86400000).toISOString();
    const plan=(await request(alpha,'/capability-operations/MAINTENANCE/records','POST',{
      title:'Recurring equipment inspection',siteId:site.id,assetId:asset.id,maintenanceType:'PREVENTIVE',
      dueAt,recurrence:{intervalDays:30},
    },201)).record;
    const planPath='/capability-operations/MAINTENANCE/records/'+plan.id;
    await progress(planPath,'ACTIVE');
    const scheduledPath='/capability-operations/maintenance/'+plan.id+'/generate-work';
    const scheduled=await request(alpha,scheduledPath,'POST',{scheduledFor:dueAt},201);
    const replay=await request(alpha,scheduledPath,'POST',{scheduledFor:dueAt});assert.equal(replay.work.id,scheduled.work.id);assert.equal(replay.created,false);
    assert.equal(scheduled.work.site_id,site.id);assert.equal(scheduled.work.asset_id,asset.id);
    assert.equal(Date.parse(scheduled.work.due_at),Date.parse(dueAt));
    assert.equal(Date.parse(scheduled.maintenancePlan.due_at),Date.parse(dueAt)+30*86400000);
    assert.equal(scheduled.maintenancePlan.details.lastGeneratedWorkItemId,scheduled.work.id);
    await finishWork(scheduled.work);
    await progress(planPath,'COMPLETED');
    await request(alpha,scheduledPath,'POST',{scheduledFor:scheduled.maintenancePlan.due_at},409);
    const technician=await admin.from('actors').select('id').eq('auth_user_id',alpha.userId).single();
    assert.ifError(technician.error);
    const visit=(await request(alpha,'/capability-operations/FIELD_SERVICE/records','POST',{
      title:'Customer equipment visit',customerId:customer.id,siteId:site.id,assetId:asset.id,
      assignedTo:technician.data.id,scheduledStart:new Date(Date.now()+3600000).toISOString(),
      scheduledEnd:new Date(Date.now()+7200000).toISOString(),
    },201)).record;
    const recallTarget='native:FIELD_SERVICE:'+visit.id;
    const restoredContext=await request(alpha,'/intelligence/ellie/organization');
    const restoredLink=restoredContext.nativeCorrections.find(item=>item.targetEvidenceId===recallTarget);
    assert.equal(restoredLink?.correctionId,revisionFour.id);
    assert.equal(restoredLink.disposition,'RESTORED');
    assert.equal(restoredLink.sourceEvidenceId,'native:COMMISSIONING_EQUIPMENT:'+equipment.id);
    const visitPath='/capability-operations/FIELD_SERVICE/records/'+visit.id;
    await progress(visitPath,'DISPATCHED');
    await request({...beta,organizationId:alpha.organizationId},visitPath+'/outcome','PATCH',{
      status:'ACCEPTED',outcome:'Attempt by another technician',evidence,
    },403);
    for(const status of ['ACCEPTED','EN_ROUTE','ON_SITE','IN_PROGRESS'])await progress(visitPath,status);
    const visitReports='/capability-operations/field-service/'+visit.id+'/reports';
    const visitReport=(await request(alpha,visitReports,'POST',{id:crypto.randomUUID(),workSummary:'Inspected and serviced the customer equipment.',materialsDisposition:'NONE_USED',materials:[],acknowledgement:{status:'UNAVAILABLE',note:'Customer representative was not present.'},evidence})).report;
    await request(alpha,visitReports+'/complete','POST',{reportId:visitReport.id});
    assert.equal((await request(alpha,visitPath)).record.status,'COMPLETED');
    const remote=(await request(alpha,'/capability-operations/REMOTE_SERVICE/records','POST',{
      title:'Remote diagnostic coordination',siteId:site.id,assetId:asset.id,sessionType:'DIAGNOSTIC_REVIEW',
    },201)).record;
    const remotePath='/capability-operations/REMOTE_SERVICE/records/'+remote.id;
    await progress(remotePath,'APPROVAL_PENDING');await progress(remotePath,'APPROVED');
    await request(alpha,remotePath+'/outcome','PATCH',{status:'ACTIVE',outcome:'Attempt before safety checks',evidence},422);
    const checksPath='/capability-operations/remote-service/'+remote.id+'/safety-checks';
    const keys=['operator_and_customer_authority','target_identity','customer_consent_and_scope',
      'risk_assessment_and_controls','safe_state_and_control_measures','stop_and_recovery_plan','communications_and_supervision'];
    for(const key of keys)await request(alpha,checksPath,'POST',{key,passed:true,evidence},201);
    const checks=await request(alpha,checksPath);
    assert.equal(checks.safetyChecks.length,7);
    await progress(remotePath,'ACTIVE');await progress(remotePath,'COMPLETED');
    await request(alpha,checksPath,'POST',{key:keys[0],passed:true,evidence},409);
    const coverageInput={assetId:asset.id,policyReference:'CI-'+crypto.randomUUID(),coverageType:'Equipment warranty',
      startsOn:new Date(Date.now()-86400000).toISOString().slice(0,10),
      endsOn:new Date(Date.now()+365*86400000).toISOString().slice(0,10),evidenceReference:'CI Warranty certificate'};
    const coverage=(await request(alpha,'/capability-operations/warranty/coverages','POST',coverageInput,201)).coverage;
    await request(alpha,'/capability-operations/warranty/coverages','POST',coverageInput,409);
    const claim=(await request(alpha,'/capability-operations/WARRANTY/records','POST',{
      title:'Equipment warranty request',customerId:customer.id,siteId:site.id,assetId:asset.id,
      defectDescription:'Component requires replacement under recorded coverage',
    },201)).record;
    const claimPath='/capability-operations/WARRANTY/records/'+claim.id;
    await progress(claimPath,'UNDER_REVIEW');
    const decision=await request(alpha,'/capability-operations/warranty/records/'+claim.id+'/decision','POST',{
      decision:'APPROVED',coverageId:coverage.id,note:'Verified asset and coverage period',
    },201);
    assert.equal(decision.record.details.coverageReview.coverageId,coverage.id);
    await progress(claimPath,'IN_REPAIR');await progress(claimPath,'RESOLVED');await progress(claimPath,'CLOSED');
    assert.equal((await request(alpha,claimPath)).record.status,'CLOSED');
    await request(beta,claimPath,'GET',undefined,404);
    const relationship=(await request(alpha,'/capability-operations/CUSTOMER_MANAGEMENT/records','POST',{
      title:'Customer relationship follow-up',operationType:'FOLLOW_UP',customerId:customer.id,
    },201)).record;
    const relationshipPath='/capability-operations/CUSTOMER_MANAGEMENT/records/'+relationship.id;
    for(const status of ['CONTACTED','QUALIFIED','ACTIVE','CLOSED'])await progress(relationshipPath,status);
    assert.equal((await request(alpha,relationshipPath)).record.customer_id,customer.id);
    await request(beta,relationshipPath,'GET',undefined,404);
    const inspection=(await request(alpha,'/capability-operations/SITE_MANAGEMENT/records','POST',{
      title:'Location inspection',siteId:site.id,inspectionType:'ROUTINE',
    },201)).record;
    const inspectionPath='/capability-operations/SITE_MANAGEMENT/records/'+inspection.id;
    for(const status of ['IN_PROGRESS','INSPECTED','CLOSED'])await progress(inspectionPath,status);
    assert.equal((await request(alpha,inspectionPath)).record.site_id,site.id);
    const payment=(await request(alpha,'/capability-operations/PAYMENT_RECONCILIATION/records','POST',{
      title:'Compare settlement statement',providerTransactionReference:'CI-'+crypto.randomUUID(),transactionAmount:0.29,currency:'ZMW',
    },201)).record;
    const reconciliationPath='/capability-operations/PAYMENT_RECONCILIATION/records/'+payment.id;
    const reviewPath='/capability-operations/payment-reconciliation/records/'+payment.id+'/reconcile';
    const review={decision:'MATCHED',settlementReference:'CI Statement line 1',settlementAmount:0.28,currency:'ZMW',
      note:'Compare amount and currency',evidenceReference:'CI Statement evidence'};
    await request(alpha,reviewPath,'POST',review,422);
    await request(alpha,reviewPath,'POST',{...review,settlementAmount:0.29},201);
    await progress(reconciliationPath,'RESOLVED');
    const reconciled=(await request(alpha,reconciliationPath)).record;
    assert.equal(reconciled.status,'RESOLVED');assert.equal(reconciled.details.reconciliationReviews.length,1);
    assert.equal(Number(reconciled.settlement_amount),0.29);
    await request(beta,reconciliationPath,'GET',undefined,404);
    const day=days=>new Date(Date.now()+days*86400000).toISOString().slice(0,10);
    const contract=(await request(alpha,'/capability-operations/CONTRACT_MANAGEMENT/records','POST',{
      title:'Customer service agreement',customerId:customer.id,siteId:site.id,contractType:'SERVICE',
      contractReference:'CI-'+crypto.randomUUID(),effectiveFrom:day(-1),effectiveTo:day(30),
    },201)).record;
    const contractPath='/capability-operations/CONTRACT_MANAGEMENT/records/'+contract.id;
    await progress(contractPath,'IN_REVIEW');await progress(contractPath,'ACTIVE');
    const actionPath='/capability-operations/contracts/records/'+contract.id+'/obligations';
    const action=(await request(alpha,actionPath,'POST',{title:'Send the agreed service report',dueAt:day(1)},201)).action;
    await request(alpha,actionPath+'/'+action.id,'PATCH',{status:'IN_PROGRESS'});
    await request(alpha,actionPath+'/'+action.id,'PATCH',{status:'COMPLETED',outcome:'Report provided to the customer',evidence});
    await request(alpha,'/capability-operations/contracts/records/'+contract.id+'/amendment','PATCH',{
      contractReference:'CI Amended agreement',note:'Corrected agreement reference',
    },201);
    await request(alpha,'/capability-operations/contracts/records/'+contract.id+'/renew','POST',{
      effectiveTo:day(60),reference:'CI Renewal',note:'Renewed service agreement',
    },201);
    await progress(contractPath,'TERMINATED');
    const agreement=(await request(alpha,contractPath)).record;
    assert.equal(agreement.status,'TERMINATED');assert.equal(agreement.obligations[0].status,'COMPLETED');
    assert.equal(agreement.details.amendments.length,1);assert.equal(agreement.details.renewals.length,1);
    const report=(await request(alpha,'/capability-operations/PORTFOLIO_REPORTING/records','POST',{
      title:'Customer operations report',reportKey:'ci-operations',metrics:['customers','sites','open_support_cases','open_reconciliation'],
      dimensions:['status'],filters:{},
    },201)).record;
    const reportPath='/capability-operations/PORTFOLIO_REPORTING/records/'+report.id;
    const runReportPath='/capability-operations/portfolio/records/'+report.id+'/run';
    const firstReport=await request(alpha,runReportPath,'POST',{});
    const measure=(run,key)=>run.metrics.find(metric=>metric.key===key).value;
    assert.equal(measure(firstReport,'customers'),1);assert.equal(measure(firstReport,'sites'),1);
    assert.equal(measure(firstReport,'open_support_cases'),0);assert.equal(measure(firstReport,'open_reconciliation'),0);
    assert.equal(firstReport.previous,null);
    await request(alpha,'/resources/customers','POST',{name:'CI Second customer'},201);
    const nextReport=await request(alpha,runReportPath,'POST',{});
    assert.equal(measure(nextReport,'customers'),2);assert.equal(measure(nextReport.previous,'customers'),1);
    assert.equal(nextReport.history.length,2);
    await request(beta,runReportPath,'POST',{},404);
    await progress(reportPath,'PAUSED');await request(alpha,runReportPath,'POST',{},409);
    await progress(reportPath,'ACTIVE');await progress(reportPath,'ARCHIVED');
    await request(alpha,runReportPath,'POST',{},409);
    await request(alpha,'/resources/assets/'+asset.id,'PATCH',{status:'RETIRED'});
    assert.equal((await request(alpha,equipmentPath,'POST',{assetId:asset.id})).record.id,equipment.id);
    const retiredWithdrawal={...correctionInput,reason:'Retired equipment link reviewed and removed',expectedRevision:4,requestKey:crypto.randomUUID()};
    const revisionFive=(await request(alpha,correctionsPath,'POST',retiredWithdrawal,201)).correction;
    await request(alpha,correctionsPath,'POST',{...restoration,expectedRevision:5,requestKey:crypto.randomUUID()},409);
    assert.equal((await request(alpha,equipmentPath)).records.find(item=>item.id===equipment.id).linkStatus,'WITHDRAWN');
    assert.equal((await request(alpha,correctionsPath)).corrections.length,5);

    // Inspect the same canonical context used by chat without invoking a model.
    const ellie=await request(alpha,'/intelligence/ellie/organization');
    const withdrawnLink=ellie.nativeCorrections.find(item=>item.targetEvidenceId===recallTarget);
    assert.equal(withdrawnLink?.correctionId,revisionFive.id);
    assert.equal(withdrawnLink.disposition,'WITHDRAWN');
    assert.equal(withdrawnLink.revision,5);
    assert.equal(ellie.nativeCorrections.some(item=>item.correctionId===revisionFour.id),false);
    const native=ellie.evidence.filter(item=>item.type==='NATIVE_OPERATION_STATE');
    const completed=[
      ['CUSTOMER_SUPPORT',created.id,'CLOSED'],['COLLECTIONS',obligation.id,'PAID'],
      ['INSTALLATION',installation.id,'INSTALLED'],['COMMISSIONING',run.id,'ACCEPTED'],
      ['MONITORING',alert.id,'RESOLVED'],['MONITORING',directAlert.id,'RESOLVED'],
      ['MAINTENANCE',plan.id,'COMPLETED'],
      ['FIELD_SERVICE',visit.id,'COMPLETED'],['REMOTE_SERVICE',remote.id,'COMPLETED'],
      ['WARRANTY',claim.id,'CLOSED'],['CUSTOMER_MANAGEMENT',relationship.id,'CLOSED'],
      ['SITE_MANAGEMENT',inspection.id,'CLOSED'],['PAYMENT_RECONCILIATION',payment.id,'RESOLVED'],
      ['CONTRACT_MANAGEMENT',contract.id,'TERMINATED'],['PORTFOLIO_REPORTING',report.id,'ARCHIVED'],
    ];
    assert.deepEqual(native.map(item=>item.id).sort(),completed.map(([source,id])=>'native:'+source+':'+id).sort());
    for(const [source,id,status] of completed){
      const item=native.find(item=>item.id==='native:'+source+':'+id);
      assert.ok(item,'Ellie missing '+source);
      assert.equal(item.metadata.organizationId,alpha.organizationId);
      assert.equal(item.metadata.status,status);
      assert.equal(item.provenance.notAnExecutionReceipt,true);
      const coverage=ellie.organizationalIntelligence.evidenceCoverage.nativeSources.find(item=>item.sourceKey===source);
      const expectedSourceRecords=completed.filter(([key])=>key===source).length;
      assert.equal(coverage.visibility,'VISIBLE');assert.equal(coverage.totalRecords,expectedSourceRecords);
      assert.equal(coverage.sampledRecords,expectedSourceRecords);assert.equal(coverage.truncated,false);
    }
    const acceptedEquipment=ellie.evidence.find(item=>item.id==='native:COMMISSIONING_EQUIPMENT:'+equipment.id);
    assert.ok(acceptedEquipment);
    assert.equal(acceptedEquipment.metadata.linkStatus,'WITHDRAWN');
    assert.equal(acceptedEquipment.metadata.runStatus,'ACCEPTED');
    assert.equal(acceptedEquipment.metadata.correctionRevision,5);
    assert.equal(acceptedEquipment.metadata.equipment.status,'RETIRED');
    assert.equal(acceptedEquipment.provenance.notAnExecutionReceipt,true);
    const otherEllie=await request(beta,'/intelligence/ellie/organization');
    assert.equal(otherEllie.evidence.filter(item=>item.type.startsWith('NATIVE_')).length,0);
    assert.ok(otherEllie.organizationalIntelligence.evidenceCoverage.nativeSources.every(item=>item.visibility==='VISIBLE'&&item.totalRecords===0));

    // Deactivation blocks domain reads and writes but retains existing records.
    const disabled=await request(alpha,'/organization/context','PUT',settings('DISABLED'));
    assert.deepEqual(disabled.operatingContext.capabilities,[]);
    const disabledEllie=await assertActivation(alpha,'DISABLED');
    assert.equal(disabledEllie.evidence.filter(item=>item.type.startsWith('NATIVE_')).length,0);
    // Switch organisations using the same signed-in identity and verify that
    // server-resolved scope, not the previous organisation's state, wins.
    const betaInAlpha={...beta,organizationId:alpha.organizationId};
    const switched=await request(betaInAlpha,'/organization/context');
    assert.equal(switched.organizationId,alpha.organizationId);
    assert.deepEqual(switched.operatingContext.capabilities,[]);
    await request(betaInAlpha,'/organization/context','PUT',settings('ENABLED'),403);
    await assertActivation(beta,'ENABLED');
    await request(alpha,'/organization/context','PUT',{...settings('ENABLED'),capabilities:selected});
    const restoredEllie=await assertActivation(alpha,'ENABLED');
    for(const [source,id,status] of completed){
      const restored=restoredEllie.evidence.find(item=>item.id==='native:'+source+':'+id);
      assert.ok(restored);assert.equal(restored.metadata.status,status);
    }
    const persisted=await admin.from('organization_capabilities').select('capability_key,status,configuration,enabled_at,disabled_at').eq('organization_id',alpha.organizationId);
    assert.ifError(persisted.error);
    assert.deepEqual(persisted.data.map(item=>item.capability_key).sort(),[...capabilityKeys].sort(),
      'every registered capability persists exactly once');
    assert.ok(persisted.data.every(item=>item.status==='ENABLED'&&item.enabled_at&&item.disabled_at===null&&item.configuration.activationTest==='retained'));

    const customerOverview=await request(alpha,'/resources/customers/'+customer.id+'/overview');
    for(const [source,id,status] of [
      ['CUSTOMER_SUPPORT',created.id,'CLOSED'],['INSTALLATION',installation.id,'INSTALLED'],
      ['WARRANTY',claim.id,'CLOSED'],['FIELD_SERVICE',visit.id,'COMPLETED'],
      ['CUSTOMER_MANAGEMENT',relationship.id,'CLOSED'],['CONTRACT_MANAGEMENT',contract.id,'TERMINATED'],
    ])assert.ok(customerOverview.operations.some(item=>item.source===source&&item.id===id&&item.status===status),'Missing '+source+' in customer history');
    await request(beta,'/resources/customers/'+customer.id+'/overview','GET',undefined,404);
  }finally{
    // Keep immutable evidence in an archived test tenant and remove login identities.
    const failures=[];
    for(const client of sessions)await client.auth.signOut();
    for(const id of organisations){
      const result=await admin.from('organizations').update({status:'ARCHIVED'}).eq('id',id);
      if(result.error)failures.push(result.error.message);
    }
    for(const id of identities){
      const result=await admin.auth.admin.deleteUser(id);
      if(result.error)failures.push(result.error.message);
    }
    assert.deepEqual(failures,[],'Test fixture retirement failed');
  }
});
