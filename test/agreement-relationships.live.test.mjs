import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { createFixtureLedger, describeCleanupReport, FIXTURE_KIND } from './support/synthetic-fixture-ledger.mjs';
import { createSyntheticTenant, signInSyntheticIdentity } from './support/synthetic-tenant-fixture.mjs';
import { ORGANIZATION_CAPABILITY_KEYS } from '../server/src/services/organizationCapabilityRegistry.ts';
import { assertTestDatabase } from './support/test-database.mjs';

test('real sign-in: agreement contact revisions drive Support and Warranty without changing payment or case state', {
  skip: process.env.REQUIRE_AGREEMENT_RELATIONSHIP_TESTS !== 'true' && process.env.REQUIRE_PARTY_RELATIONSHIP_TESTS !== 'true',
  timeout: 240000,
}, async (t) => {
  const url=process.env.SUPABASE_TEST_URL;
  assertTestDatabase(url);
  const base=new URL(process.env.ONBOARDING_TEST_API_URL);
  assert.ok(['127.0.0.1','localhost'].includes(base.hostname),'Use the isolated candidate server');
  const options={auth:{persistSession:false,autoRefreshToken:false}};
  const admin=createClient(url,process.env.SUPABASE_TEST_SERVICE_ROLE_KEY,options);
  const ledger=createFixtureLedger({label:'agreement relationship acceptance',purgeSyntheticOrganizations:true,purgeSyntheticAgreementContracts:true}),sessions=[];
  t.after(async () => {
    // Hooks run on successful tests and after partial setup or assertions fail.
    // Do not let a session sign-out failure prevent fixture cleanup.
    const failures=[];
    for(const client of sessions){
      try { const {error}=await client.auth.signOut(); if(error)failures.push('sign-out: '+error.message); }
      catch(error){failures.push('sign-out: '+error.message);}
    }
    const report=await ledger.cleanup(admin);
    if(report.errors.length||report.residual.length)failures.push(describeCleanupReport(report));
    // The exact run-owned organization IDs are the cascade roots. Prove
    // that business records as well as the ledger's identities are gone.
    for(const org of ledger.idsOf(FIXTURE_KIND.ORGANIZATION)){
      for(const table of ['memberships','contracts','parties','customers','sites','customer_support_cases',
        'warranty_claims','agreement_operating_relationships','audit_records','agent_event_trigger_rules']){
        try {
          const {count,error}=await admin.from(table).select('*',{head:true,count:'exact'}).eq('organization_id',org);
          if(error)failures.push(table+' residual check: '+error.message);
          else if(count!==0)failures.push(table+' residual count: '+count);
        }catch(error){failures.push(table+' residual check: '+error.message);}
      }
    }
    assert.deepEqual(failures,[],'agreement fixture cleanup after success or failure');
  });
  const keys=['CUSTOMER_MANAGEMENT','SITE_MANAGEMENT','CONTRACT_MANAGEMENT','CUSTOMER_SUPPORT','WARRANTY'];
  const settings={profileName:'Agreement relationships verification',profileConfiguration:{},capabilities:ORGANIZATION_CAPABILITY_KEYS.map(key=>({key,status:keys.includes(key)?'ENABLED':'DISABLED',configuration:{}}))};
  const root='/capability-operations';
  async function request(w,path,method='GET',body,expected=200){
    // The shared Peekaboo database can stall for 10 to 20 seconds. This limit only catches a hung request.
    const r=await fetch(new URL('/api'+path,base),{method,signal:AbortSignal.timeout(45000),
      headers:{Authorization:'Bearer '+w.token,'X-Organization-ID':w.org,'Content-Type':'application/json'},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    const data=await r.json();assert.equal(r.status,expected,JSON.stringify(data));return data;
  }
  async function workspace(label) {
    const email='ci-agreement-'+randomUUID()+'@example.invalid';
    const identity=await createSyntheticTenant({admin,ledger,label:'CI agreement '+label,email});
    const auth=await signInSyntheticIdentity({url,anonKey:process.env.SUPABASE_TEST_ANON_KEY,identity});
    sessions.push(auth.client);
    const w={token:auth.accessToken,org:identity.organizationId};
    await request(w,'/organization/context','PUT',settings);
    return w;
  }
  const createParty=async(w,displayName)=>(await request(w,'/resources/parties','POST',{partyKind:'PERSON',displayName},201)).party;
  const alpha=await workspace('Alpha'),beta=await workspace('Beta');
  const customer=(await request(alpha,'/resources/customers','POST',{name:'Fixture customer'},201)).customer;
  const site=(await request(alpha,'/resources/sites','POST',{name:'First fixture site',customerId:customer.id},201)).site;
  const site2=(await request(alpha,'/resources/sites','POST',{name:'Second fixture site',customerId:customer.id},201)).site;
  const agreement=(await request(alpha,root+'/CONTRACT_MANAGEMENT/records','POST',{
    title:'Fixture service agreement',contractType:'SERVICE',customerId:customer.id,siteId:site.id,
  },201)).record;
  const step=async status=>request(alpha,root+'/CONTRACT_MANAGEMENT/records/'+agreement.id+'/outcome','PATCH',{
    status,outcome:'Synthetic lifecycle evidence',evidence:[{type:'AGREEMENT',reference:'QA sample agreement'}],
  });
  await step('IN_REVIEW');await step('ACTIVE');
  const payer=await createParty(alpha,'Fixture expected payer');
  const contact=await createParty(alpha,'Fixture service contact');
  const replacement=await createParty(alpha,'Fixture updated service contact');
  const other=await createParty(beta,'Unrelated tenant party');
  const config=root+'/contracts/'+agreement.id+'/operating-relationships';
  const relation=(role,partyId,expectedRevision,reference)=>({role,partyId,expectedRevision,reference});
  const original=relation('SERVICE_CONTACT',contact.id,0,'Fixture agreement section 3');
  await request(alpha,config,'POST',original);
  assert.equal((await request(alpha,config,'POST',original)).current.revision,1);
  await request(alpha,config,'POST',relation('PAYER',payer.id,0,'Fixture agreement section 4'));
  await request(alpha,config,'POST',relation('SERVICE_CONTACT',other.id,1,'Wrong workspace fixture'),422);
  await request(beta,config,'GET',undefined,404);

  const createRecord=async(cap,body)=>(await request(alpha,root+'/'+cap+'/records','POST',body,201)).record;
  const support=await createRecord('CUSTOMER_SUPPORT',{title:'Fixture support case',category:'SERVICE',customerId:customer.id,siteId:site.id});
  const warranty=await createRecord('WARRANTY',{title:'Fixture warranty claim',defectDescription:'Fixture assessment',customerId:customer.id,siteId:site.id});
  const another=await createRecord('CUSTOMER_SUPPORT',{title:'Fixture unrelated site case',category:'SERVICE',customerId:customer.id,siteId:site2.id});
  const contactPath=(key,record)=>root+'/'+key+'/records/'+record.id+'/agreement-service-contact';
  const servicePath=contactPath('CUSTOMER_SUPPORT',support);
  const warrantyPath=contactPath('WARRANTY',warranty);
  assert.deepEqual((await request(alpha,servicePath)).contact,{revision:1,party_id:contact.id,party_label:'Fixture service contact'});
  assert.equal((await request(alpha,warrantyPath)).contact.party_id,contact.id);
  assert.equal((await request(alpha,contactPath('CUSTOMER_SUPPORT',another))).status,'NO_SCOPED_AGREEMENT');
  await request(beta,servicePath,'GET',undefined,404);
  const financePath=root+'/contracts/'+agreement.id+'/expected-payer';
  assert.deepEqual((await request(alpha,financePath)).payer,{revision:1,party_id:payer.id,party_label:'Fixture expected payer'});
  await request(alpha,config,'POST',relation('SERVICE_CONTACT',replacement.id,1,'Fixture amendment'));
  await request(alpha,config,'POST',relation('SERVICE_CONTACT',contact.id,0,'Stale fixture choice'),409);
  assert.equal((await request(alpha,servicePath)).contact.party_id,replacement.id);
  assert.equal((await request(alpha,warrantyPath)).contact.party_id,replacement.id);
  assert.equal((await request(alpha,financePath)).payer.party_id,payer.id);
  await request(alpha,config,'POST',relation('PAYER',replacement.id,1,'Fixture substitute payer'));
  assert.equal((await request(alpha,financePath)).payer.party_id,replacement.id);
  await request(alpha,config,'POST',relation('PAYER',null,2,'Fixture payer removed'));
  assert.equal((await request(alpha,financePath)).payer,null);
  assert.equal((await request(alpha,servicePath)).contact.party_id,replacement.id);

  // Set dates only on the synthetic agreement; the normal signed-in read
  // must exclude it before start and after expiry, and accept an open end.
  const date = offset => new Date(Date.now()+offset*86400000).toISOString().slice(0,10);
  const setDates=async(effective_from,effective_to)=>{
    const changed=await admin.from('contracts').update({effective_from,effective_to})
      .eq('organization_id',alpha.org).eq('id',agreement.id).select('id').single();
    assert.ifError(changed.error);
    assert.equal(changed.data.id,agreement.id);
  };
  await setDates(date(2),null);
  assert.equal((await request(alpha,servicePath)).status,'NO_SCOPED_AGREEMENT');
  await setDates(date(-4),date(-2));
  assert.equal((await request(alpha,servicePath)).status,'NO_SCOPED_AGREEMENT');
  await setDates(date(-2),null);
  assert.equal((await request(alpha,servicePath)).contact.party_id,replacement.id);
  const past=await admin.from('agreement_operating_relationships').select('party_id,revision')
    .eq('organization_id',alpha.org).eq('contract_id',agreement.id).eq('role_key','SERVICE_CONTACT').order('revision');
  assert.ifError(past.error);assert.deepEqual(past.data,[{party_id:contact.id,revision:1},{party_id:replacement.id,revision:2}]);
  assert.equal((await request(alpha,root+'/CUSTOMER_SUPPORT/records/'+support.id)).record.status,'OPEN');
});
