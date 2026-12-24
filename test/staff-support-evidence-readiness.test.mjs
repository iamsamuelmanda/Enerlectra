import test from 'node:test';
import assert from 'node:assert/strict';
import { readStaffSupportEvidenceReadiness } from '../server/src/services/staffSupportEvidence.ts';

const id=n=>'12345678-0000-4000-8000-'+String(n).padStart(12,'0');
const [org,customer,caseId,messageId,connectionId,contactId]=[1,2,3,4,5,6].map(id);
const tenant = {organizationId:org,actorId:id(8),membershipId:id(9),
  permissions:['customer.read','customer.write','communication.read'],
  operatingContext:{capabilities:['CUSTOMER_SUPPORT']}};

function fixture(change={}) {
  const calls=[], rpcs=[];
  const readDb={from(table) {
    const where=[]; let projection;
    const query={ select(fields){projection=fields;return this;}, maybeSingle() {
      calls.push({table,projection,where});
      const rows={organization_policies:change.noPolicy?null:{id:id(10)},
        customer_support_cases:projection==='id,status'?{id:caseId,status:change.status??'IN_PROGRESS'}:
          {id:caseId,customer_id:customer,organization_id:org},
        communication_messages:projection==='id,connection_id,channel'?
          (change.wrongDirection?null:{id:messageId,connection_id:connectionId,channel:change.channel??'WHATSAPP'}):
          {id:messageId,connection_id:connectionId,contact_id:contactId,channel:change.channel??'WHATSAPP'},
        communication_contacts:{id:contactId,verification_status:change.unverified?'REVIEW':'VERIFIED',
          customer_id:change.wrongCustomer?id(22):customer},
        integration_connections:projection==='id'?(change.offline?null:{id:connectionId}):
          {id:connectionId,status:'ACTIVE',access_scopes:{read:true}},
      };
      return Promise.resolve({data:rows[table],error:change.errorTable===table?{message:'fixture fault'}:null});
    }};
    for(const step of ['eq','not','lte','or','limit'])query[step]=(...args)=>{where.push([step,...args]);return query;};
    return query;
  }};
  const callerDb={rpc(name,args){rpcs.push([name,args]);return Promise.resolve(change.noHistory?
    {data:null,error:{code:'PGRST202'}}:{data:[],error:null});}};
  return {readDb,callerDb,calls,rpcs};
}

test('only positive authenticated evidence reads expose the exact current staff binding',async()=>{
  const f=fixture();
  assert.deepEqual(await readStaffSupportEvidenceReadiness(f.readDb,f.callerDb,tenant,caseId,messageId),
    {ready:true,organizationId:org,caseId,customerId:customer,messageId});
  assert.ok(f.calls.every(call=>call.where.some(pair=>JSON.stringify(pair)===JSON.stringify(['eq','organization_id',org]))));
  assert.deepEqual(f.rpcs,[['list_support_evidence_history',{p_organization:org,p_case:caseId,p_offset:0}]]);
  const opt=f.calls.find(item=>item.table==='organization_policies');
  for(const [method,column,value] of [['eq','status','ACTIVE'],['eq','policy_key','support_evidence_attachment_enabled'],['eq','value','true'],['lte','effective_from']]) {
    assert.ok(opt.where.some(pair=>pair[0]===method&&pair[1]===column&&(value===undefined||pair[2]===value)));
  }
  assert.ok(opt.where.some(([kind,condition])=>kind==='or'&&condition.startsWith('effective_to.is.null,effective_to.gt.')));
  const verifyConnection=f.calls.find(item=>item.table==='integration_connections'&&item.projection==='id');
  assert.ok(verifyConnection.where.some(pair=>pair[0]==='not'&&pair[1]==='credential_ciphertext'));
  assert.ok(f.calls.every(call=>!call.projection.includes('credential_ciphertext')));
});

test('missing consent, scope mismatch, inactive source, closed case and unprovable history fail closed', async()=>{
  for (const [change,code] of [
    [{noPolicy:true},'SUPPORT_EVIDENCE_FORBIDDEN'], [{status:'RESOLVED'},'SUPPORT_CASE_NOT_OPEN'],
    [{wrongCustomer:true},'SUPPORT_CASE_CUSTOMER_MISMATCH'], [{offline:true},'EVIDENCE_SOURCE_UNAVAILABLE'],
    [{wrongDirection:true},'EVIDENCE_SOURCE_UNAVAILABLE'], [{channel:'SMS'},'EVIDENCE_SOURCE_UNAVAILABLE'], [{noHistory:true},'NATIVE_QUEUE_UNCONFIRMED'],
    [{unverified:true},'EVIDENCE_IDENTITY_UNVERIFIED'], [{errorTable:'organization_policies'},'SUPPORT_EVIDENCE_READINESS_UNCONFIRMED'],
  ]) {
    const f=fixture(change);
    await assert.rejects(()=>readStaffSupportEvidenceReadiness(f.readDb,f.callerDb,tenant,caseId,messageId),{message:code});
    assert.ok(f.rpcs.every(([fn])=>fn==='list_support_evidence_history'));
  }
});

test('a read-only actor or missing communication permission cannot get readiness',async()=>{
  for(const permissions of [['customer.read','communication.read'],['customer.read','customer.write']]){
    const f=fixture();
    await assert.rejects(()=>readStaffSupportEvidenceReadiness(f.readDb,f.callerDb,{...tenant,permissions},caseId,messageId),
      /SUPPORT_EVIDENCE_FORBIDDEN|EVIDENCE_SOURCE_FORBIDDEN/);
    assert.deepEqual(f.rpcs,[]);
  }
});

test('a projected Gmail message must have the exact active Google Workspace connection',async()=>{
 const f=fixture({channel:'EMAIL'});
 assert.equal((await readStaffSupportEvidenceReadiness(f.readDb,f.callerDb,tenant,caseId,messageId)).messageId,messageId);
 const providerQuery=f.calls.find(call=>call.table==='integration_connections'&&call.projection==='id');
 assert.ok(providerQuery.where.some(pair=>pair.join('/')==='eq/provider_key/GOOGLE_WORKSPACE'));
 assert.ok(providerQuery.where.some(pair=>pair.join('/')==='eq/id/'+connectionId));
 assert.ok(f.calls.find(call=>call.table==='communication_messages'&&call.projection==='id,connection_id,channel').where.some(pair=>pair.join('/')==='eq/direction/INBOUND'));
});
