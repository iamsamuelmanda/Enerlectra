import assert from 'node:assert/strict';
import test from 'node:test';
import { createCapabilityOperationsRouter } from '../server/src/routes/capabilityOperations.ts';

const ids={user:'c33a6234-4f27-4ff4-a3cd-75f6be460904',actor:'617adf84-3912-4e6c-8739-72654b524e12',organization:'6c0543a9-8ec4-49e5-890b-3c437ec90bba',membership:'0e5c8429-8234-4194-9d8c-c742220492a3',role:'105dc825-a962-46e4-97ce-52e12ecac4a3',site:'807ba5e1-4928-40fb-9a1b-b3e854f34d4f',asset:'0c6d48d9-cae2-461f-88fa-c26bef66b755',customer:'adf81208-5e7f-4453-85a2-8d31a67f24a3',installation:'8b4c731d-d0f0-4e30-8c5a-0f3d2f9814b7',contract:'a5d35bd3-01e9-4477-94df-1ef66bf0f01c',team:'f5d35bd3-01e9-4477-94df-1ef66bf0f01d'};
const capabilityKeys=['CUSTOMER_MANAGEMENT','SITE_MANAGEMENT','INSTALLATION','COMMISSIONING','WARRANTY','MAINTENANCE','FIELD_SERVICE','PAYMENT_RECONCILIATION','CUSTOMER_SUPPORT','REMOTE_SERVICE','MONITORING','CONTRACT_MANAGEMENT','PORTFOLIO_REPORTING'];
const permissionKeys=['customer.read','customer.write','site.read','site.write','asset.read','asset.write','organization.manage','work.execute','situation.read','work.read','work.assign'];
const defaultStatuses={customer_relationship_operations:'OPEN',site_inspections:'OPEN',installation_orders:'OPEN',commissioning_runs:'OPEN',warranty_claims:'OPEN',maintenance_plans:'OPEN',field_service_orders:'OPEN',payment_reconciliation_cases:'OPEN',customer_support_cases:'OPEN',remote_service_sessions:'REQUESTED',monitoring_alerts:'OPEN',contracts:'DRAFT',portfolio_report_definitions:'ACTIVE'};

class Query {
  constructor(db,table){this.db=db;this.table=table;this.filters=[];this.patch=null;this.inserted=null;}
  select(columns){
    if(this.db.rejectAmbiguousRoleEmbed && this.table==='memberships' && columns.includes('actors!inner(') && !columns.includes('membership_roles(')) this.queryError={code:'PGRST201'};
    if(this.table==='agent_steps'&&columns?.startsWith('candidate:'))this.projectCandidate=true;
    if (this.table in defaultStatuses && this.table !== 'field_service_orders') {
      const requested = (columns || '*').split(',');
      assert.ok(!requested.includes('scheduled_start'), this.table+' has no visit scheduling columns');
    }
    return this;
  }
  contains(key,value){const includes=(actual,expected)=>expected&&typeof expected==='object'
    ? !!actual&&Object.entries(expected).every(([name,child])=>includes(actual[name],child)):actual===expected;
    this.filters.push(row=>includes(row?.[key],value));return this;}
  // The database works this column out from the reference (migration 298).
  eq(key,value){if(key==='reference_key'){this.filters.push(row=>(row.provider_transaction_reference??'').replace(/\s/g,'').toUpperCase()===value);return this;}this.filters.push(row=>key.split('.').reduce((data,part)=>data?.[part],row)===value);return this;}
  lt(key,value){this.filters.push(row=>row?.[key]<value);return this;}
  gte(key,value){this.filters.push(row=>row?.[key]>=value);return this;}
  in(key,values){this.filters.push(row=>values.includes(key.split('.').reduce((data,part)=>data?.[part],row)));return this;}
  is(key,value){this.filters.push(row=>row?.[key]===value);return this;}
  not(key,operator,value){assert.equal(operator,'is');assert.equal(value,null);const [parent,child]=key.split('->');this.filters.push(row=>row?.[parent]?.[child]!=null);return this;}
  order(){return this;}
  range(from,to){this.rangeBounds=[from,to];return this;}
  limit(){return this;}
  insert(value){this.inserted={id:'record-'+(this.db.tables[this.table]?.length||0),status:defaultStatuses[this.table],created_at:'2026-11-29T09:00:00.000Z',...value};this.db.tables[this.table]??=[];this.db.tables[this.table].push(this.inserted);return this;}
  update(value){this.patch=value;return this;}
  matching(){const rows=this.db.tables[this.table]??[];return rows.filter(row=>this.filters.every(filter=>filter(row)));}
  maybeSingle(){if(this.inserted)return Promise.resolve({data:this.inserted,error:null});if(this.patch){const row=this.matching()[0];if(!row)return Promise.resolve({data:null,error:null});Object.assign(row,this.patch);return Promise.resolve({data:row,error:null});}return Promise.resolve({data:this.matching()[0]??null,error:null});}
  single(){return Promise.resolve({data:this.inserted,error:null});}
  then(resolve,reject){const rows=this.matching();const data=this.rangeBounds?rows.slice(this.rangeBounds[0],this.rangeBounds[1]+1):rows;return Promise.resolve({data:this.projectCandidate?data.map(row=>({candidate:row.output?.triggeringEvent?.sourceActivity?.paymentReviewCandidate})):data,count:rows.length,error:this.queryError??null}).then(resolve,reject);}
}

function databases(){
  const tables={
    actors:[{id:ids.actor,auth_user_id:ids.user,status:'ACTIVE',display_name:'Team member'}],
    memberships:[{id:ids.membership,actor_id:ids.actor,organization_id:ids.organization,role_id:ids.role,status:'ACTIVE'}],
    organizations:[{id:ids.organization,status:'ACTIVE'}],membership_roles:[{membership_id:ids.membership,role_id:ids.role,roles:{key:'OWNER'}}],
    role_permissions:permissionKeys.map(key=>({role_id:ids.role,permissions:{key}})),
    operating_model_profiles:[],organization_capabilities:capabilityKeys.map(capability_key=>({organization_id:ids.organization,capability_key,status:'ENABLED',configuration:{}})),organization_policies:[],
    customers:[{id:ids.customer,organization_id:ids.organization,name:'Test customer',status:'ACTIVE',created_at:'2026-11-01T00:00:00.000Z'}],
    sites:[{id:ids.site,organization_id:ids.organization,customer_id:ids.customer,name:'Test location',created_at:'2026-11-01T00:00:00.000Z'}],
    assets:[{id:ids.asset,organization_id:ids.organization,site_id:ids.site,customer_id:ids.customer,asset_type:'Equipment',created_at:'2026-11-01T00:00:00.000Z'}],
    installation_orders:[{id:ids.installation,site_id:ids.site,organization_id:ids.organization,status:'IN_PROGRESS',details:{},updated_at:'2026-11-29T09:00:00.000Z'}],
    organization_teams:[{id:ids.team,organization_id:ids.organization,name:'Installation Team A',status:'ACTIVE'}],
    organization_team_memberships:[{id:'e5d35bd3-01e9-4477-94df-1ef66bf0f01d',organization_id:ids.organization,team_id:ids.team,actor_id:ids.actor,status:'ACTIVE'}],
    payment_reconciliation_cases:[{id:'a5d35bd3-01e9-4477-94df-1ef66bf0f01d',organization_id:ids.organization,status:'OPEN',provider_key:null,provider_transaction_reference:'TX-100',transaction_amount:100,currency:'ZMW',settlement_reference:null,settlement_amount:null,details:{source:'manual'},updated_at:'2026-11-29T09:00:00.000Z'}],
    warranty_claims:[{id:'b5d35bd3-01e9-4477-94df-1ef66bf0f01e',organization_id:ids.organization,status:'UNDER_REVIEW',created_at:'2026-11-29T09:00:00.000Z',details:{legacy:'keep'},updated_at:'2026-11-29T09:00:00.000Z'}],
    portfolio_report_definitions:[{id:'c5d35bd3-01e9-4477-94df-1ef66bf0f01e',organization_id:ids.organization,status:'ACTIVE',title:'Customer totals',report_key:'customer-totals',metrics:['customers'],dimensions:[],filters:{},details:{source:'saved'},updated_at:'2026-11-29T09:00:00.000Z'}],
    contracts:[{id:ids.contract,organization_id:ids.organization,status:'ACTIVE',obligations:['Send the quarterly report'],updated_at:'2026-11-29T09:00:00.000Z'}],
  };
  const authDb={tables,auth:{getUser:async()=>({data:{user:{id:ids.user}},error:null})},from(table){return new Query(this,table);}};
  const rpcCalls=[];
  const serviceDb={tables,rpc:async(fn,args)=>{rpcCalls.push({fn,args});if(fn==='create_monitoring_alert_followup_work')return {data:[{id:'monitoring-followup-work',title:'Follow up: Alert',status:'OPEN'}],error:null};return {data:{},error:null};},from(table){return new Query(this,table);}};
  return {authDb,serviceDb,rpcCalls};
}

function invoke(router,method,path,body={},params={},query={}){
  const layer=router.stack.find(item=>item.route?.path===path&&item.route.methods[method.toLowerCase()]);
  assert.ok(layer,'missing '+method+' '+path);
  const headers={authorization:'Bearer valid-token','x-organization-id':ids.organization};
  const req={headers,body,query,params,header(name){return headers[name.toLowerCase()]??headers[name];}};
  const res={statusCode:200,status(code){this.statusCode=code;return this;},json(payload){this.body=payload;return this;}};
  return Promise.resolve(layer.route.stack[0].handle(req,res,()=>{})).then(()=>res);
}

test('Monitoring assignment lists only eligible active teammates and labels their canonical role',async()=>{
  const {authDb,serviceDb}=databases();
  serviceDb.rejectAmbiguousRoleEmbed=true;
  const owner=serviceDb.tables.memberships[0];
  owner.actors={status:'ACTIVE',display_name:'Assignment lead',email:'lead@example.test'};
  owner.membership_roles=[{is_primary:false,roles:{name:'Operator'}},{is_primary:true,roles:{name:'Owner'}}];
  owner.roles={name:'Stale label'};
  const peer='8c5a22c0-f991-41c9-a096-06b0b775d480', peerMembership='dc8a9209-fe7b-42f6-9f4f-650063c3a80e';
  const financeRole='b9ddc052-461c-450a-a454-ae3d0a64dad3';
  const technicianRole='8ee77f48-3dc7-466e-b12c-f83d56fe2acd';
  const candidate={...owner,id:peerMembership,actor_id:peer,actors:{status:'ACTIVE',display_name:'Field peer'},
    membership_roles:[{is_primary:true,roles:{name:'Finance'}}]};
  serviceDb.tables.memberships.push(candidate,
    {...owner,id:'other-org-member',actor_id:'other-org-actor',organization_id:'other-org'},
    {...owner,id:'inactive-member',status:'SUSPENDED'},
    {...owner,id:'inactive-actor',actor_id:'disabled-actor',actors:{status:'INACTIVE',display_name:'Inactive'}});
  serviceDb.tables.membership_roles.push({membership_id:peerMembership,role_id:financeRole},
    ...['other-org-member','inactive-member','inactive-actor'].map(membership_id=>({membership_id,role_id:ids.role})));
  serviceDb.tables.role_permissions.push({role_id:financeRole,permissions:{key:'situation.read'}},
    ...['situation.read','work.execute'].map(key=>({role_id:technicianRole,permissions:{key}})));
  const router=createCapabilityOperationsRouter(authDb,serviceDb);
  const list=()=>invoke(router,'get','/assignable-members',{}, {}, {capability:'MONITORING'});
  const before=await list();
  assert.equal(before.statusCode,200,JSON.stringify(before.body));
  assert.deepEqual(before.body.members.map(({actorId,role})=>[actorId,role]),[[ids.actor,'Owner']]);
  serviceDb.tables.membership_roles.find(row=>row.membership_id===peerMembership).role_id=technicianRole;
  candidate.membership_roles=[{is_primary:true,roles:{name:'Technician'}}];
  const after=await list();
  assert.equal(after.statusCode,200,JSON.stringify(after.body));
  assert.deepEqual(after.body.members.map(({actorId,role})=>[actorId,role]),[[ids.actor,'Owner'],[peer,'Technician']]);
});

test('settlement CSV import is tenant scoped, skips existing and repeated references, and persists an import trail',async()=>{
  const {authDb,serviceDb}=databases();const router=createCapabilityOperationsRouter(authDb,serviceDb);
  const batchId='4aa7d791-b065-49f6-9c59-fde20879d040';
  const response=await invoke(router,'post','/payment-reconciliation/import',{batchId,fileName:'November.csv',rows:[
    {providerTransactionReference:'TX-100',transactionAmount:100,currency:'ZMW'},
    {providerTransactionReference:'TX-NEW',transactionAmount:42.5,currency:'USD',providerKey:'bank-a'},
    {providerTransactionReference:'TX-NEW',transactionAmount:42.5,currency:'USD',providerKey:'bank-a'},
    {providerTransactionReference:'TX-BAD',transactionAmount:1.239,currency:'ZMW'},
  ]});
  assert.equal(response.statusCode,200,JSON.stringify(response.body));
  assert.deepEqual({imported:response.body.imported,skipped:response.body.skipped,failed:response.body.failed},{imported:1,skipped:2,failed:1});
  const saved=serviceDb.tables.payment_reconciliation_cases.find(row=>row.provider_transaction_reference==='TX-NEW');
  assert.equal(saved.organization_id,ids.organization);assert.equal(saved.status,'OPEN');
  assert.equal(saved.details.csvImport.batchId,batchId);assert.equal(saved.details.csvImport.fileName,'November.csv');
  const history=await invoke(router,'get','/payment-reconciliation/imports');
  assert.equal(history.statusCode,200);assert.equal(history.body.imports[0].recordCount,1);assert.equal(history.body.imports[0].batchId,batchId);
});

test('settlement CSV import requires an enabled workspace and organisation management access',async()=>{
  const {authDb,serviceDb}=databases();const router=createCapabilityOperationsRouter(authDb,serviceDb);
  authDb.tables.organization_capabilities.find(row=>row.capability_key==='PAYMENT_RECONCILIATION').status='DISABLED';
  const response=await invoke(router,'post','/payment-reconciliation/import',{batchId:'4aa7d791-b065-49f6-9c59-fde20879d040',fileName:'Statement.csv',rows:[{providerTransactionReference:'A',transactionAmount:1,currency:'ZMW'}]});
  assert.equal(response.statusCode,409);assert.equal(response.body.code,'CAPABILITY_NOT_ENABLED');
});

const inputs={
 CUSTOMER_MANAGEMENT:{operationType:'FOLLOW_UP',customerId:ids.customer},
 SITE_MANAGEMENT:{siteId:ids.site,inspectionType:'ROUTINE'},
 INSTALLATION:{customerId:ids.customer,siteId:ids.site,ownerId:ids.actor,dueAt:'2026-12-15T09:00:00.000Z'},
 COMMISSIONING:{siteId:ids.site,installationOrderId:ids.installation},
 WARRANTY:{customerId:ids.customer,siteId:ids.site,assetId:ids.asset,defectDescription:'Reported equipment fault'},
 MAINTENANCE:{siteId:ids.site,assetId:ids.asset,maintenanceType:'ROUTINE'},
 FIELD_SERVICE:{siteId:ids.site,assetId:ids.asset,assignedTo:ids.actor,scheduledStart:'2026-12-15T09:00:00.000Z',scheduledEnd:'2026-12-15T10:00:00.000Z'},
 PAYMENT_RECONCILIATION:{providerTransactionReference:'txn-22',transactionAmount:25.5,currency:'ZMW'},
 CUSTOMER_SUPPORT:{customerId:ids.customer,siteId:ids.site,assetId:ids.asset,category:'DELIVERY',priority:'HIGH'},
 REMOTE_SERVICE:{siteId:ids.site,assetId:ids.asset,sessionType:'DIAGNOSTIC'},
 MONITORING:{sourceKey:'manual-entry',siteId:ids.site,assetId:ids.asset,severity:'HIGH',alertCode:'TEMP_HIGH',observedAt:'2026-11-29T08:00:00Z'},
 CONTRACT_MANAGEMENT:{customerId:ids.customer,siteId:ids.site,contractType:'SERVICE',effectiveFrom:'2026-11-01',effectiveTo:'2027-10-31'},
 PORTFOLIO_REPORTING:{reportKey:'monthly-overview',metrics:['customers'],dimensions:[],filters:{}},
};
const nextStatuses={CUSTOMER_MANAGEMENT:'CONTACTED',SITE_MANAGEMENT:'SCHEDULED',INSTALLATION:'PLANNED',COMMISSIONING:'IN_PROGRESS',WARRANTY:'UNDER_REVIEW',MAINTENANCE:'ACTIVE',FIELD_SERVICE:'DISPATCHED',PAYMENT_RECONCILIATION:'MATCHED',CUSTOMER_SUPPORT:'ASSIGNED',REMOTE_SERVICE:'APPROVAL_PENDING',MONITORING:'ACKNOWLEDGED',CONTRACT_MANAGEMENT:'IN_REVIEW',PORTFOLIO_REPORTING:'PAUSED'};

for(const capability of capabilityKeys){
  test(capability+' supports tenant create, list, detail and evidence-backed progress',async()=>{
    const {authDb,serviceDb}=databases();const router=createCapabilityOperationsRouter(authDb,serviceDb);
    const created=await invoke(router,'post','/:capability/records',{title:'Test '+capability,...inputs[capability]},{capability});
    assert.equal(created.statusCode,201,JSON.stringify(created.body));
    const id=created.body.record.id;
    assert.equal(created.body.record.organization_id,ids.organization);
    const list=await invoke(router,'get','/:capability/records',{}, {capability});
    assert.equal(list.statusCode,200);assert.ok(list.body.records.some(record=>record.id===id));
    const detail=await invoke(router,'get','/:capability/records/:id',{}, {capability,id});
    assert.equal(detail.statusCode,200);assert.equal(detail.body.record.id,id);
    const edited=await invoke(router,'patch','/:capability/records/:id',{title:'Updated '+capability},{capability,id});
    assert.equal(edited.statusCode,200,JSON.stringify(edited.body));assert.equal(edited.body.record.title,'Updated '+capability);
    if(capability==='CUSTOMER_SUPPORT'){
      const supportCase=serviceDb.tables.customer_support_cases.find(record=>record.id===id);supportCase.created_at='2020-01-01T00:00:00.000Z';
      const response=await invoke(router,'post','/customer-support/:id/responses',{channel:'EMAIL',summary:'Shared the requested update.'},{id});
      assert.equal(response.statusCode,201,JSON.stringify(response.body));assert.equal(response.body.response.channel,'EMAIL');
      const responseDetail=await invoke(router,'get','/:capability/records/:id',{}, {capability,id});
      assert.equal(responseDetail.body.record.details.responses[0].summary,'Shared the requested update.');
    }
    const update=await invoke(router,'patch','/:capability/records/:id/outcome',{status:nextStatuses[capability],outcome:'Reviewed and moved to the next step',evidence:[{type:'REFERENCE',reference:'test-evidence-1'}]},{capability,id});
    if(capability==='PAYMENT_RECONCILIATION'){
      assert.equal(update.statusCode,409);
      assert.equal(update.body.code,'PAYMENT_REVIEW_REQUIRED');
      assert.equal(serviceDb.tables.payment_reconciliation_cases.find(row=>row.id===id).status,'OPEN');
      return;
    }
    assert.equal(update.statusCode,200,JSON.stringify(update.body));assert.equal(update.body.record.status,nextStatuses[capability]);
    if(capability==='PORTFOLIO_REPORTING'){
      const summary=await invoke(router,'get','/portfolio/summary');
      assert.equal(summary.statusCode,200);assert.equal(summary.body.metrics.find(metric=>metric.key==='customers').value,1);
      const report=await invoke(router,'post','/portfolio/run',{metrics:['customers'],filters:{createdFrom:'2026-11-01',createdTo:'2026-11-30'}});
      assert.equal(report.statusCode,200);assert.equal(report.body.metrics[0].value,1);
    }
  });
}

test('installation checklist evidence is required before recording customer handover',async()=>{
  const {authDb,serviceDb}=databases();const router=createCapabilityOperationsRouter(authDb,serviceDb);
  const added=await invoke(router,'post','/installation/:id/steps',{title:'Prepare and verify the work'},{id:ids.installation});
  assert.equal(added.statusCode,201,JSON.stringify(added.body));
  const stepId=added.body.step.id;
  const earlyHandover=await invoke(router,'post','/installation/:id/handover',{acceptedBy:'Customer contact',evidence:[{type:'RECEIPT',reference:'handover-1'}]},{id:ids.installation});
  assert.equal(earlyHandover.statusCode,409);assert.equal(earlyHandover.body.code,'INSTALLATION_HANDOVER_STEPS_INCOMPLETE');
  const skippedStart=await invoke(router,'patch','/installation/:id/steps/:stepId',{status:'COMPLETED',outcome:'Work verified',evidence:[{type:'CHECKLIST',reference:'step-1'}]},{id:ids.installation,stepId});
  assert.equal(skippedStart.statusCode,409);assert.equal(skippedStart.body.code,'INSTALLATION_STEP_TRANSITION_INVALID');
  const started=await invoke(router,'patch','/installation/:id/steps/:stepId',{status:'IN_PROGRESS'},{id:ids.installation,stepId});
  assert.equal(started.statusCode,200,JSON.stringify(started.body));
  const completed=await invoke(router,'patch','/installation/:id/steps/:stepId',{status:'COMPLETED',outcome:'Work verified',evidence:[{type:'CHECKLIST',reference:'step-1'}]},{id:ids.installation,stepId});
  assert.equal(completed.statusCode,200,JSON.stringify(completed.body));
  const handedOver=await invoke(router,'post','/installation/:id/handover',{acceptedBy:'Customer contact',evidence:[{type:'RECEIPT',reference:'handover-1'}]},{id:ids.installation});
  assert.equal(handedOver.statusCode,200,JSON.stringify(handedOver.body));assert.equal(handedOver.body.record.status,'INSTALLED');
  assert.equal(handedOver.body.record.details.handover.acceptedBy,'Customer contact');
});

test('installation crew assignments require an active tenant team with members and keep history',async()=>{
  const {authDb,serviceDb}=databases();const router=createCapabilityOperationsRouter(authDb,serviceDb);const installation=serviceDb.tables.installation_orders[0];installation.details={checklistSource:'existing'};
  serviceDb.tables.organization_team_memberships=[];
  const empty=await invoke(router,'post','/installation/:id/crew',{teamId:ids.team,reason:'Team has the right availability'},{id:ids.installation});
  assert.equal(empty.statusCode,409);assert.equal(empty.body.code,'INSTALLATION_CREW_EMPTY');
  serviceDb.tables.organization_team_memberships=[{organization_id:ids.organization,team_id:ids.team,actor_id:ids.actor,status:'ACTIVE'}];
  const assigned=await invoke(router,'post','/installation/:id/crew',{teamId:ids.team,reason:'Team has the right availability'},{id:ids.installation});
  assert.equal(assigned.statusCode,201,JSON.stringify(assigned.body));assert.equal(assigned.body.assignment.teamName,'Installation Team A');assert.equal(assigned.body.assignment.memberIds[0],ids.actor);
  assert.equal(installation.details.checklistSource,'existing');assert.equal(installation.details.crewAssignments.length,1);
  installation.status='INSTALLED';
  const closed=await invoke(router,'post','/installation/:id/crew',{teamId:ids.team,reason:'Reassigning crew'},{id:ids.installation});
  assert.equal(closed.statusCode,409);assert.equal(closed.body.code,'INSTALLATION_CREW_ASSIGNMENT_LOCKED');
});

test('monitoring alert handoff creates follow-up work through the tenant RPC',async()=>{
  const {authDb,serviceDb,rpcCalls}=databases();const router=createCapabilityOperationsRouter(authDb,serviceDb);
  const alertId='afa7da2b-3650-4e3f-8df5-0b5b5bca7452';
  const response=await invoke(router,'post','/monitoring/records/:id/work',{}, {id:alertId});
  assert.equal(response.statusCode,201,JSON.stringify(response.body));
  assert.equal(response.body.work.id,'monitoring-followup-work');
  assert.equal(response.body.monitoringAlertId,alertId);
  assert.equal(rpcCalls[0].fn,'create_monitoring_alert_followup_work');
  assert.equal(rpcCalls[0].args.p_organization_id,ids.organization);
  assert.equal(rpcCalls[0].args.p_actor_id,ids.actor);
  assert.equal(rpcCalls[0].args.p_alert_id,alertId);
  assert.match(rpcCalls[0].args.p_correlation_id,/^[0-9a-f-]{36}$/i);
});

test('monitoring alert list shows its durable related work item',async()=>{
  const {authDb,serviceDb}=databases();const router=createCapabilityOperationsRouter(authDb,serviceDb);
  const alertId='afa7da2b-3650-4e3f-8df5-0b5b5bca7452';
  serviceDb.tables.monitoring_alerts=[{id:alertId,organization_id:ids.organization,title:'Alert',status:'OPEN',created_at:'2026-11-29T09:00:00.000Z'}];
  serviceDb.tables.monitoring_alert_work_links=[{organization_id:ids.organization,monitoring_alert_id:alertId,work_item_id:'bfa7da2b-3650-4e3f-8df5-0b5b5bca7452'}];
  const response=await invoke(router,'get','/:capability/records',{}, {capability:'MONITORING'});
  assert.equal(response.statusCode,200,JSON.stringify(response.body));
  assert.equal(response.body.records[0].linked_work_item_id,'bfa7da2b-3650-4e3f-8df5-0b5b5bca7452');
});

test('contract actions keep ownership, deadlines and evidence backed completion history',async()=>{
  const {authDb,serviceDb}=databases();const router=createCapabilityOperationsRouter(authDb,serviceDb);
  const added=await invoke(router,'post','/contracts/records/:contractId/obligations',{title:'Send quarterly report',ownerId:ids.actor,dueAt:'2026-12-15'},{contractId:ids.contract});
  assert.equal(added.statusCode,201,JSON.stringify(added.body));
  const actionId=added.body.action.id;
  assert.equal(added.body.action.status,'OPEN');
  assert.equal(added.body.action.dueAt,'2026-12-15T00:00:00.000Z');
  assert.equal(serviceDb.tables.contracts[0].obligations[0],'Send the quarterly report');
  assert.equal(serviceDb.tables.contracts[0].obligations[1].id,actionId);
  const skipped=await invoke(router,'patch','/contracts/records/:contractId/obligations/:actionId',{status:'COMPLETED',outcome:'Sent',evidence:[{type:'FILE',reference:'report-1'}]},{contractId:ids.contract,actionId});
  assert.equal(skipped.statusCode,409);assert.equal(skipped.body.code,'CONTRACT_ACTION_TRANSITION_INVALID');
  const started=await invoke(router,'patch','/contracts/records/:contractId/obligations/:actionId',{status:'IN_PROGRESS'},{contractId:ids.contract,actionId});
  assert.equal(started.statusCode,200,JSON.stringify(started.body));
  const unsupported=await invoke(router,'patch','/contracts/records/:contractId/obligations/:actionId',{status:'COMPLETED',outcome:'Sent'},{contractId:ids.contract,actionId});
  assert.equal(unsupported.statusCode,422);assert.equal(unsupported.body.code,'CONTRACT_ACTION_COMPLETION_EVIDENCE_REQUIRED');
  const completed=await invoke(router,'patch','/contracts/records/:contractId/obligations/:actionId',{status:'COMPLETED',outcome:'Sent to the customer',evidence:[{type:'FILE',reference:'report-1'}]},{contractId:ids.contract,actionId});
  assert.equal(completed.statusCode,200,JSON.stringify(completed.body));
  assert.equal(completed.body.action.status,'COMPLETED');
  assert.equal(completed.body.action.updatedBy,ids.actor);
  assert.equal(completed.body.action.evidence[0].reference,'report-1');
});

test('contract action dates and assignment are validated before writing',async()=>{
  const {authDb,serviceDb}=databases();const router=createCapabilityOperationsRouter(authDb,serviceDb);
  const invalidDate=await invoke(router,'post','/contracts/records/:contractId/obligations',{title:'Review terms',dueAt:'2026-02-30'},{contractId:ids.contract});
  assert.equal(invalidDate.statusCode,422);assert.equal(invalidDate.body.code,'CONTRACT_ACTION_DUE_DATE_INVALID');
  serviceDb.tables.role_permissions=serviceDb.tables.role_permissions.filter(item=>item.permissions.key!=='work.assign');
  const unauthorizedOwner=await invoke(router,'post','/contracts/records/:contractId/obligations',{title:'Review terms',ownerId:'bfa7da2b-3650-4e3f-8df5-0b5b5bca7452'},{contractId:ids.contract});
  assert.equal(unauthorizedOwner.statusCode,403);assert.equal(unauthorizedOwner.body.code,'MISSING_PERMISSION');
  const tenantMiss=await invoke(router,'post','/contracts/records/:contractId/obligations',{title:'Review terms'},{contractId:'bfa7da2b-3650-4e3f-8df5-0b5b5bca7452'});
  assert.equal(tenantMiss.statusCode,404);assert.equal(tenantMiss.body.code,'CONTRACT_NOT_FOUND');
});

test('contract amendment and renewal keep a tenant-scoped agreement history',async()=>{
  const {authDb,serviceDb}=databases();const router=createCapabilityOperationsRouter(authDb,serviceDb);
  const contract=serviceDb.tables.contracts[0];Object.assign(contract,{status:'ACTIVE',contract_reference:'AG-22',contract_type:'SERVICE',effective_from:'2026-11-01',effective_to:'2027-10-31',details:{source:'existing'},obligations:['Existing action']});
  const amendment=await invoke(router,'patch','/contracts/records/:contractId/amendment',{contractReference:'AG-23',effectiveTo:'2027-11-30',note:'Extended the service period'},{contractId:ids.contract});
  assert.equal(amendment.statusCode,201,JSON.stringify(amendment.body));
  assert.equal(contract.contract_reference,'AG-23');assert.equal(contract.details.source,'existing');
  assert.equal(contract.details.amendments[0].changes.contractReference.from,'AG-22');
  assert.equal(contract.obligations[0],'Existing action');
  const renewal=await invoke(router,'post','/contracts/records/:contractId/renew',{effectiveTo:'2028-11-30',reference:'Renewal-1',note:'One year extension'},{contractId:ids.contract});
  assert.equal(renewal.statusCode,201,JSON.stringify(renewal.body));
  assert.equal(contract.effective_to,'2028-11-30');assert.equal(contract.details.renewals[0].previousEndDate,'2027-11-30');
  const invalid=await invoke(router,'post','/contracts/records/:contractId/renew',{effectiveTo:'2028-10-30'},{contractId:ids.contract});
  assert.equal(invalid.statusCode,422);assert.equal(invalid.body.code,'CONTRACT_RENEWAL_DATE_NOT_EXTENDED');
});

test('payment reconciliation compares settlement data and records evidence backed outcomes',async()=>{
  const {authDb,serviceDb}=databases();const router=createCapabilityOperationsRouter(authDb,serviceDb);const caseId=serviceDb.tables.payment_reconciliation_cases[0].id;
  const wrongFull=await invoke(router,'post','/payment-reconciliation/records/:caseId/reconcile',{decision:'MATCHED',settlementReference:'ST-1',settlementAmount:99,currency:'ZMW',note:'Amount differs',evidenceReference:'statement-1'},{caseId});
  assert.equal(wrongFull.statusCode,422);assert.equal(wrongFull.body.code,'PAYMENT_RECONCILIATION_FULL_MATCH_MISMATCH');
  const full=await invoke(router,'post','/payment-reconciliation/records/:caseId/reconcile',{decision:'MATCHED',settlementReference:'ST-1',settlementAmount:100,currency:'zmw',note:'Settlement matches the transaction',evidenceReference:'statement-1'},{caseId});
  assert.equal(full.statusCode,201,JSON.stringify(full.body));assert.equal(full.body.record.status,'MATCHED');
  assert.equal(full.body.record.details.source,'manual');assert.equal(full.body.record.details.reconciliationReviews[0].evidenceReference,'statement-1');
  const dispute=await invoke(router,'post','/payment-reconciliation/records/:caseId/reconcile',{decision:'DISPUTED',settlementReference:'ST-2',settlementAmount:110,currency:'ZMW',note:'Settlement exceeds the transaction',evidenceReference:'statement-2'},{caseId});
  assert.equal(dispute.statusCode,201,JSON.stringify(dispute.body));assert.equal(dispute.body.record.status,'DISPUTED');assert.equal(dispute.body.record.details.reconciliationReviews.length,2);
  const unmatchedId='b5d35bd3-01e9-4477-94df-1ef66bf0f01d';serviceDb.tables.payment_reconciliation_cases.push({id:unmatchedId,organization_id:ids.organization,status:'OPEN',provider_transaction_reference:'TX-101',transaction_amount:25,currency:'ZMW',details:{},updated_at:'2026-11-29T09:00:00.000Z'});
  const invalidUnmatched=await invoke(router,'post','/payment-reconciliation/records/:caseId/reconcile',{decision:'UNMATCHED',settlementAmount:10,note:'No match',evidenceReference:'search-1'},{caseId:unmatchedId});
  assert.equal(invalidUnmatched.statusCode,422);assert.equal(invalidUnmatched.body.code,'PAYMENT_RECONCILIATION_UNMATCHED_HAS_SETTLEMENT');
  const unmatched=await invoke(router,'post','/payment-reconciliation/records/:caseId/reconcile',{decision:'UNMATCHED',note:'No settlement found',evidenceReference:'search-1'},{caseId:unmatchedId});
  assert.equal(unmatched.statusCode,201,JSON.stringify(unmatched.body));assert.equal(unmatched.body.record.status,'UNMATCHED');
});

test('warranty decisions require policy coverage dates and preserve claim history',async()=>{
  const {authDb,serviceDb}=databases();const router=createCapabilityOperationsRouter(authDb,serviceDb);const claimId=serviceDb.tables.warranty_claims[0].id;
  const generic=await invoke(router,'patch','/:capability/records/:id/outcome',{status:'APPROVED',outcome:'Covered',evidence:[{type:'POLICY',reference:'policy-1'}]},{capability:'WARRANTY',id:claimId});
  assert.equal(generic.statusCode,409);assert.equal(generic.body.code,'WARRANTY_COVERAGE_DECISION_REQUIRED');
  const inactive=await invoke(router,'post','/warranty/records/:claimId/decision',{decision:'APPROVED',policyReference:'POL-22',coverageStartsOn:'2027-01-01',coverageEndsOn:'2027-12-31',note:'Claim predates coverage',evidenceReference:'policy-copy-1'},{claimId});
  assert.equal(inactive.statusCode,422);assert.equal(inactive.body.code,'WARRANTY_COVERAGE_INACTIVE');
  const approved=await invoke(router,'post','/warranty/records/:claimId/decision',{decision:'APPROVED',policyReference:'POL-22',coverageStartsOn:'2026-01-01',coverageEndsOn:'2026-12-31',note:'Reported defect is covered',evidenceReference:'policy-copy-2'},{claimId});
  assert.equal(approved.statusCode,201,JSON.stringify(approved.body));assert.equal(approved.body.record.status,'APPROVED');
  assert.equal(approved.body.record.details.legacy,'keep');assert.equal(approved.body.record.details.coverageReview.activeAtClaim,true);
});

test('equipment warranty coverage is reusable, tenant scoped and linked to claim decisions',async()=>{
  const {authDb,serviceDb}=databases();const router=createCapabilityOperationsRouter(authDb,serviceDb);const claim=serviceDb.tables.warranty_claims[0];claim.asset_id=ids.asset;
  const body={assetId:ids.asset,policyReference:'POL-EQ-42',coverageType:'Parts and service',startsOn:'2026-01-01',endsOn:'2027-12-31',evidenceReference:'policy-document-42'};
  const created=await invoke(router,'post','/warranty/coverages',body);
  assert.equal(created.statusCode,201,JSON.stringify(created.body));assert.equal(created.body.coverage.organization_id,ids.organization);
  created.body.coverage.id='d5d35bd3-01e9-4477-94df-1ef66bf0f01e';serviceDb.tables.asset_warranty_coverages[0].id=created.body.coverage.id;
  const listed=await invoke(router,'get','/warranty/coverages');
  assert.equal(listed.statusCode,200);assert.equal(listed.body.coverages.length,1);
  const wrongAsset=await invoke(router,'post','/warranty/coverages',{...body,assetId:'e5d35bd3-01e9-4477-94df-1ef66bf0f01e',policyReference:'POL-OTHER'});
  assert.equal(wrongAsset.statusCode,422);assert.equal(wrongAsset.body.code,'CAPABILITY_REFERENCE_NOT_FOUND');
  claim.asset_id=null;
  const unlinked=await invoke(router,'post','/warranty/records/:claimId/decision',{decision:'APPROVED',coverageId:created.body.coverage.id,note:'Unlinked claim'},{claimId:claim.id});
  assert.equal(unlinked.statusCode,422);assert.equal(unlinked.body.code,'WARRANTY_COVERAGE_ASSET_MISMATCH');
  claim.asset_id=ids.asset;
  const decision=await invoke(router,'post','/warranty/records/:claimId/decision',{decision:'APPROVED',coverageId:created.body.coverage.id,note:'Within the registered coverage period'},{claimId:claim.id});
  assert.equal(decision.statusCode,201,JSON.stringify(decision.body));assert.equal(decision.body.review.coverageId,created.body.coverage.id);assert.equal(decision.body.review.policyReference,'POL-EQ-42');assert.equal(decision.body.review.evidenceReference,'policy-document-42');
});

test('saved portfolio reports retain comparable tenant scoped run snapshots',async()=>{
  const {authDb,serviceDb}=databases();const router=createCapabilityOperationsRouter(authDb,serviceDb);const reportId=serviceDb.tables.portfolio_report_definitions[0].id;
  const first=await invoke(router,'post','/portfolio/records/:reportId/run',{}, {reportId});
  assert.equal(first.statusCode,200,JSON.stringify(first.body));assert.equal(first.body.metrics[0].value,1);assert.equal(first.body.previous,null);
  assert.equal(first.body.history.length,1);assert.equal(serviceDb.tables.portfolio_report_definitions[0].details.source,'saved');
  serviceDb.tables.customers.push({id:'d5d35bd3-01e9-4477-94df-1ef66bf0f01e',organization_id:ids.organization,name:'Second customer',created_at:'2026-11-29T09:00:00.000Z'});
  const second=await invoke(router,'post','/portfolio/records/:reportId/run',{}, {reportId});
  assert.equal(second.statusCode,200,JSON.stringify(second.body));assert.equal(second.body.metrics[0].value,2);
  assert.equal(second.body.previous.metrics[0].value,1);assert.equal(second.body.history.length,2);
  const tenantMiss=await invoke(router,'post','/portfolio/records/:reportId/run',{}, {reportId:'e5d35bd3-01e9-4477-94df-1ef66bf0f01e'});
  assert.equal(tenantMiss.statusCode,404);assert.equal(tenantMiss.body.code,'PORTFOLIO_REPORT_NOT_FOUND');
});

test('saved portfolio reports can be edited and only compare runs with the same layout',async()=>{
  const {authDb,serviceDb}=databases();const router=createCapabilityOperationsRouter(authDb,serviceDb);const reportId=serviceDb.tables.portfolio_report_definitions[0].id;
  const first=await invoke(router,'post','/portfolio/records/:reportId/run',{}, {reportId});
  assert.equal(first.statusCode,200);
  const edited=await invoke(router,'patch','/:capability/records/:id',{title:'Site totals',metrics:['sites'],dimensions:['status'],filters:{createdFrom:'2026-11-01'}},{capability:'PORTFOLIO_REPORTING',id:reportId});
  assert.equal(edited.statusCode,200,JSON.stringify(edited.body));
  assert.deepEqual(edited.body.record.metrics,['sites']);assert.deepEqual(edited.body.record.dimensions,['status']);
  const changedRun=await invoke(router,'post','/portfolio/records/:reportId/run',{}, {reportId});
  assert.equal(changedRun.statusCode,200,JSON.stringify(changedRun.body));assert.equal(changedRun.body.previous,null);
  assert.equal(changedRun.body.history.length,2);
  const matchingRun=await invoke(router,'post','/portfolio/records/:reportId/run',{}, {reportId});
  assert.equal(matchingRun.body.previous.metrics[0].value,changedRun.body.metrics[0].value);
  const invalid=await invoke(router,'patch','/:capability/records/:id',{filters:{createdFrom:'not-a-date'}},{capability:'PORTFOLIO_REPORTING',id:reportId});
  assert.equal(invalid.statusCode,422);assert.equal(invalid.body.code,'PORTFOLIO_REPORT_FILTER_INVALID');
});

test('saved portfolio reports can be paused, resumed and archived with evidence',async()=>{
  const {authDb,serviceDb}=databases();const router=createCapabilityOperationsRouter(authDb,serviceDb);const reportId=serviceDb.tables.portfolio_report_definitions[0].id;
  const pause=await invoke(router,'patch','/:capability/records/:id/outcome',{status:'PAUSED',outcome:'Waiting for the monthly review',evidence:[{type:'REPORT_ADMINISTRATION',reference:'review-42'}]},{capability:'PORTFOLIO_REPORTING',id:reportId});
  assert.equal(pause.statusCode,200,JSON.stringify(pause.body));
  const blocked=await invoke(router,'post','/portfolio/records/:reportId/run',{}, {reportId});
  assert.equal(blocked.statusCode,409);assert.equal(blocked.body.code,'PORTFOLIO_REPORT_NOT_ACTIVE');
  const resume=await invoke(router,'patch','/:capability/records/:id/outcome',{status:'ACTIVE',outcome:'Review completed',evidence:[{type:'REPORT_ADMINISTRATION',reference:'review-43'}]},{capability:'PORTFOLIO_REPORTING',id:reportId});
  assert.equal(resume.statusCode,200,JSON.stringify(resume.body));
  const archive=await invoke(router,'patch','/:capability/records/:id/outcome',{status:'ARCHIVED',outcome:'Replaced by the quarterly report',evidence:[{type:'REPORT_ADMINISTRATION',reference:'review-44'}]},{capability:'PORTFOLIO_REPORTING',id:reportId});
  assert.equal(archive.statusCode,200,JSON.stringify(archive.body));assert.equal(archive.body.record.status,'ARCHIVED');
  const terminal=await invoke(router,'patch','/:capability/records/:id/outcome',{status:'ACTIVE',outcome:'Reopen',evidence:[{type:'REPORT_ADMINISTRATION',reference:'review-45'}]},{capability:'PORTFOLIO_REPORTING',id:reportId});
  assert.equal(terminal.statusCode,409);assert.equal(terminal.body.code,'CAPABILITY_RECORD_TERMINAL');
});

test('portfolio reports group exact tenant counts by status and compare grouped runs',async()=>{
  const {authDb,serviceDb}=databases();const router=createCapabilityOperationsRouter(authDb,serviceDb);
  const created=await invoke(router,'post','/:capability/records',{title:'Customer status',reportKey:'customer-status',metrics:['customers'],dimensions:['status'],filters:{}},{capability:'PORTFOLIO_REPORTING'});
  assert.equal(created.statusCode,201,JSON.stringify(created.body));
  const reportId='e5d35bd3-01e9-4477-94df-1ef66bf0f01f';created.body.record.id=reportId;
  const first=await invoke(router,'post','/portfolio/records/:reportId/run',{}, {reportId});
  assert.equal(first.statusCode,200,JSON.stringify(first.body));
  assert.equal(first.body.metrics[0].value,1);
  assert.equal(first.body.metrics[0].breakdown.find(item=>item.key==='ACTIVE').value,1);
  assert.equal(first.body.dimensions[0],'status');
  serviceDb.tables.customers[0].status='INACTIVE';
  const second=await invoke(router,'post','/portfolio/records/:reportId/run',{}, {reportId});
  assert.equal(second.statusCode,200,JSON.stringify(second.body));
  assert.equal(second.body.metrics[0].breakdown.find(item=>item.key==='INACTIVE').value,1);
  assert.equal(second.body.previous.metrics[0].breakdown.find(item=>item.key==='ACTIVE').value,1);
  const invalid=await invoke(router,'post','/:capability/records',{title:'Invalid grouping',reportKey:'invalid-group',metrics:['customers'],dimensions:['region'],filters:{}},{capability:'PORTFOLIO_REPORTING'});
  assert.equal(invalid.statusCode,422);assert.equal(invalid.body.code,'PORTFOLIO_REPORT_DIMENSION_INVALID');
});

test('commissioning review only shows evidence for the selected run in the current organisation', async () => {
  const {authDb, serviceDb} = databases();
  const router = createCapabilityOperationsRouter(authDb, serviceDb);
  serviceDb.tables.commissioning_runs = [{id:ids.installation, organization_id:ids.organization}];
  serviceDb.tables.commissioning_test_results = [
    {id:'visible', organization_id:ids.organization, commissioning_run_id:ids.installation, result:'FAIL', evidence:[{reference:'Inspection 1'}]},
    {id:'foreign', organization_id:ids.site, commissioning_run_id:ids.installation},
    {id:'another run', organization_id:ids.organization, commissioning_run_id:ids.asset},
  ];
  const read = id => invoke(router,'get','/commissioning/:id/tests',{}, {id});
  const response = await read(ids.installation);
  assert.equal(response.statusCode,200);
  assert.deepEqual(response.body.attempts.map(row => row.id), ['visible']);
  assert.equal(response.body.attempts[0].evidence[0].reference,'Inspection 1');
  assert.equal((await read(ids.asset)).statusCode,404);
  authDb.tables.role_permissions = authDb.tables.role_permissions.filter(row => row.permissions.key !== 'site.read');
  assert.equal((await read(ids.installation)).statusCode,403);
});

test('the person who ran the tests is told before accepting, unless the small-team rule allows it', async () => {
  const {authDb, serviceDb} = databases();
  const router = createCapabilityOperationsRouter(authDb, serviceDb);
  const result = performed_by => ({id:'t', organization_id:ids.organization, commissioning_run_id:ids.installation, performed_by});
  serviceDb.tables.commissioning_runs = [{id:ids.installation, organization_id:ids.organization, status:'PASSED'}];
  serviceDb.tables.commissioning_test_results = [result(ids.actor)];
  let allowed = false; const calls = [];
  serviceDb.rpc = async (name, args) => { calls.push({name, args}); return {data:allowed, error:null}; };
  const acceptance = async () => (await invoke(router,'get','/commissioning/:id/tests',{}, {id:ids.installation})).body.acceptance;
  assert.equal(await acceptance(), 'SOMEONE_ELSE');
  assert.deepEqual(calls[0], {name:'organization_allows_self_signoff', args:{p_organization_id:ids.organization, p_actor_id:ids.actor, p_area:'commissioning'}});
  allowed = true;
  assert.equal(await acceptance(), 'ALLOWED');
  calls.length = 0;
  serviceDb.tables.commissioning_test_results = [result(ids.customer)];
  assert.equal(await acceptance(), 'ALLOWED');
  assert.equal(calls.length, 0, 'someone else ran the tests, so the small-team rule is not needed');
  serviceDb.tables.commissioning_runs[0].status = 'FAILED';
  assert.equal(await acceptance(), null);
  serviceDb.tables.commissioning_runs[0].status = 'PASSED';
  authDb.tables.role_permissions = authDb.tables.role_permissions.filter(row => row.permissions.key !== 'organization.manage');
  assert.equal(await acceptance(), 'OWNER', 'people without authority are told the owner accepts');
});

test('commissioning links a completed installation at the chosen site and rejects a mismatched handover',async()=>{
  const {authDb,serviceDb}=databases(),router=createCapabilityOperationsRouter(authDb,serviceDb);
  const order=serviceDb.tables.installation_orders[0];order.status='INSTALLED';order.title='Warehouse equipment';
  const options=await invoke(router,'get','/commissioning/sites/:siteId/handovers',{}, {siteId:ids.site});
  assert.equal(options.statusCode,200);assert.equal(options.body.orders[0].id,order.id);
  const create=()=>invoke(router,'post','/:capability/records',{title:'Acceptance inspection',siteId:ids.site,installationOrderId:order.id},{capability:'COMMISSIONING'});
  const linked=await create();assert.equal(linked.statusCode,201);assert.equal(linked.body.record.installation_order_id,order.id);
  order.site_id=ids.asset;
  assert.equal((await create()).body.code,'COMMISSIONING_INSTALLATION_INVALID');
});

test('support staff payment records use tenant context, not allocation or token actions',async()=>{
 const {authDb,serviceDb,rpcCalls}=databases();
 const router=createCapabilityOperationsRouter(authDb,serviceDb);
 const path='/customer-support/records/:caseId/payments';
 const caseId='e1a2b3c4-0000-4000-8000-000000000001';
 const requestId='e1a2b3c4-0000-4000-8000-000000000002';
 const body={requestId,amount:25.5,currency:'ZMW',paidAt:'2026-11-29T09:00:00Z',method:'MOBILE_MONEY',providerKey:'MTN',merchantReference:'test-till',paymentReference:'TEST-TX'};
 const invalid=await invoke(router,'post',path,{...body,organizationId:'untrusted'},{caseId});
 assert.equal(invalid.statusCode,422);
 assert.equal(rpcCalls.length,0);
 const result=await invoke(router,'post',path,body,{caseId});
 assert.equal(result.statusCode,200,JSON.stringify(result.body));
 assert.deepEqual(rpcCalls,[{fn:'record_staff_payment_for_support',args:{
  p_org:ids.organization,p_case:caseId,p_actor:ids.actor,p_request:requestId,p_obligation:null,
  p_amount:25.5,p_currency:'ZMW',p_paid_at:body.paidAt,p_method:'MOBILE_MONEY',
  p_provider:'MTN',p_merchant:'test-till',p_reference:'TEST-TX',
 }}]);
});

test('Support can explicitly mark an untracked token pending only with finance authority',async()=>{
 const {authDb,serviceDb,rpcCalls}=databases(),router=createCapabilityOperationsRouter(authDb,serviceDb);
 const path='/customer-support/records/:caseId/payments/:paymentId/token-pending';
 const caseId='e1a2b3c4-0000-4000-8000-000000000001',paymentId='e1a2b3c4-0000-4000-8000-000000000002',requestId='e1a2b3c4-0000-4000-8000-000000000003';
 const body={requestId,expectedStatus:'NOT_TRACKED'}, params={caseId,paymentId};
 const post=(value=body)=>invoke(router,'post',path,value,params);
 assert.equal((await post({...body,expectedStatus:'DELIVERED'})).statusCode,422);
 assert.equal(rpcCalls.length,0);
 let error=null;serviceDb.rpc=async(fn,args)=>{rpcCalls.push({fn,args});return{data:error?null:{status:'PENDING'},error};};
 assert.equal((await post()).statusCode,200);
 assert.deepEqual(rpcCalls.at(-1),{fn:'mark_support_payment_token_pending',args:{p_org:ids.organization,p_support:caseId,p_payment:paymentId,p_actor:ids.actor,p_expected:'NOT_TRACKED',p_request:requestId}});
 error={message:'PAYMENT_DELIVERY_STALE'};
 assert.equal((await post()).statusCode,409);
 error={message:'PAYMENT_CHECK_NOT_FOUND'};
 assert.equal((await post()).statusCode,404);
 const before=rpcCalls.length;
 authDb.tables.role_permissions=authDb.tables.role_permissions.filter(row=>row.permissions.key!=='organization.manage');
 assert.equal((await post()).statusCode,403);
 assert.equal(rpcCalls.length,before);
});

test('merchant statements verify the existing support payment once and retain a reversal',async()=>{
 const {authDb,serviceDb,rpcCalls}=databases();
 const payment=serviceDb.tables.payment_reconciliation_cases[0];
 Object.assign(payment,{provider_key:'mtn',merchant_account_reference:'example-till',details:{staffRecording:{method:'MOBILE_MONEY'}},service_delivery_status:'PENDING'});
 const router=createCapabilityOperationsRouter(authDb,serviceDb);
 const path='/payment-reconciliation/import';
 const row={providerKey:'MTN',merchantReference:'example-till',providerTransactionReference:'TX-100',transactionAmount:100,currency:'ZMW',transactionStatus:'CONFIRMED'};
 const batchId='4aa7d791-b065-49f6-9c59-fde20879d040';
 const send=(entry)=>invoke(router,'post',path,{batchId,fileName:'sample.csv',rows:[entry]});
 for(const mismatch of [{merchantReference:'different-till'},{providerTransactionReference:'unknown'},{transactionAmount:101}]){
  const result=await send({...row,...mismatch});
  assert.equal(result.body.review,1);assert.equal(payment.status,'OPEN');
 }
 const verified=await send(row);
 assert.equal(verified.body.verified,1);assert.equal(payment.status,'MATCHED');assert.equal(payment.settlement_amount,100);
 assert.equal((await send(row)).body.skipped,1);
 const reversed=await send({...row,transactionStatus:'REVERSED'});
 assert.equal(reversed.body.reversed,1);assert.equal(payment.status,'DISPUTED');assert.equal(payment.settlement_amount,null);
 assert.equal(payment.details.statementEvidenceHistory.length,2);
 assert.equal((await send({...row,transactionStatus:'REVERSED'})).body.skipped,1);
 assert.equal((await send(row)).body.review,1);
 assert.equal(payment.service_delivery_status,'PENDING');
 assert.equal(serviceDb.tables.payment_reconciliation_cases.length,1);
 assert.equal(rpcCalls.length,0,'Importer must not allocate or touch token delivery');
});

test('finance corrects a posted reversal with a reason and trusted tenant identity',async()=>{
 const {authDb,serviceDb,rpcCalls}=databases();
 const router=createCapabilityOperationsRouter(authDb,serviceDb);
 const path='/payment-reconciliation/records/:caseId/reverse-allocation';
 const caseId='e1a2b3c4-0000-4000-8000-000000000001';
 serviceDb.tables.organization_capabilities.push({organization_id:ids.organization,capability_key:'COLLECTIONS',status:'ENABLED',configuration:{}});
 assert.equal((await invoke(router,'post',path,{note:' ',organizationId:'foreign'},{caseId})).statusCode,422);
 assert.equal(rpcCalls.length,0);
 const response=await invoke(router,'post',path,{note:'Provider reversed TEST-1'},{caseId});
 assert.equal(response.statusCode,200,JSON.stringify(response.body));
 assert.deepEqual(rpcCalls,[{fn:'correct_reversed_payment_allocation',args:{p_org:ids.organization,p_case:caseId,p_actor:ids.actor,p_note:'Provider reversed TEST-1'}}]);
});

test('customer and invoice recording use one trusted payment RPC with permissions and no caller-supplied tenant links',async()=>{
 const {authDb,serviceDb,rpcCalls}=databases();
 serviceDb.tables.organization_capabilities.push({organization_id:ids.organization,capability_key:'SALES',status:'ENABLED',configuration:{}});
 const router=createCapabilityOperationsRouter(authDb,serviceDb);
 const body={requestId:'e1a2b3c4-0000-4000-8000-000000000002',amount:25,currency:'ZMW',paidAt:'2026-10-01T09:00:00Z',method:'CASH'};
 let r=await invoke(router,'post','/invoices/:caseId/payments',body,{caseId:ids.contract});
 assert.equal(r.statusCode,403);assert.equal(rpcCalls.length,0);
 for(const key of ['sales.read','sales.write'])serviceDb.tables.role_permissions.push({role_id:ids.role,permissions:{key}});
 r=await invoke(router,'post','/invoices/:caseId/payments',{...body,obligationId:ids.asset},{caseId:ids.contract});
 assert.equal(r.statusCode,422);assert.equal(rpcCalls.length,0);
 for(const [path,source,caseId] of [['/customers/:caseId/payments','CUSTOMER',ids.customer],['/invoices/:caseId/payments','INVOICE',ids.contract]]){
  r=await invoke(router,'post',path,body,{caseId});
  assert.equal(r.statusCode,200,JSON.stringify(r.body));
  const {fn,args}=rpcCalls.at(-1);
  assert.equal(fn,'record_staff_payment_evidence');
  assert.deepEqual([args.p_org,args.p_source,args.p_source_id,args.p_obligation],[ids.organization,source,caseId,null]);
 }
});

test('a generic statement cannot select between established till records or an unknown account',async()=>{
 const {authDb,serviceDb,rpcCalls}=databases();
 const {payment_reconciliation_cases:checks}=serviceDb.tables;
 const check={...checks[0],id:'check-a',provider_key:'mtn',merchant_account_reference:'till-a',provider_transaction_reference:'REUSED',details:{staffRecording:{method:'MOBILE_MONEY'}}};
 checks.push(check,{...check,id:'check-b',merchant_account_reference:'till-b'});
 const router=createCapabilityOperationsRouter(authDb,serviceDb), path='/payment-reconciliation/import';
 const batchId='4aa7d791-b065-49f6-9c59-fde20879d040';
 const reply=await invoke(router,'post',path,{batchId,fileName:'unscoped.csv',rows:[
  {providerKey:'MTN',providerTransactionReference:'REUSED',transactionAmount:100,currency:'ZMW'},
  {providerTransactionReference:'REUSED',transactionAmount:100,currency:'ZMW'},
  {providerKey:'MTN',providerTransactionReference:'REUSED',transactionAmount:100,currency:'ZMW',transactionStatus:'CONFIRMED',merchantReference:'unknown-till'},
 ]});
 assert.equal(reply.statusCode,200,JSON.stringify(reply.body));assert.equal(reply.body.review,3);assert.equal(reply.body.verified,0);assert.equal(checks.length,3);
 assert.equal(check.status,'OPEN');assert.equal(rpcCalls.length,0);
});
test('statement history retains the original confirmation after a separate reversal upload',async()=>{
 const {authDb,serviceDb}=databases(), router=createCapabilityOperationsRouter(authDb,serviceDb);
 const confirmation='4aa7d791-b065-49f6-9c59-fde20879d040',reversal='e1a2b3c4-0000-4000-8000-000000000001';
 const first={batchId:confirmation,fileName:'confirmation.csv',recordedAt:'2026-11-28T11:00:00Z'};
 const second={batchId:reversal,fileName:'reversal.csv',recordedAt:'2026-11-30T11:00:00Z'};
 serviceDb.tables.payment_reconciliation_cases[0].details={csvImport:{...second,importedAt:second.recordedAt},statementEvidenceHistory:[first,second]};
 const reply=await invoke(router,'get','/payment-reconciliation/imports');
 assert.equal(reply.statusCode,200);
 assert.deepEqual(reply.body.imports.map(batch=>[batch.batchId,batch.fileName,batch.recordCount]),[[reversal,'reversal.csv',1],[confirmation,'confirmation.csv',1]]);
});

test('reconciliation accepts two-decimal money and rejects excess precision before writes',async()=>{
  for(const amount of [0.29,0.57,19.99,100.01]){
    const {authDb,serviceDb}=databases(),router=createCapabilityOperationsRouter(authDb,serviceDb);
    const created=await invoke(router,'post','/:capability/records',{title:'Statement check',providerTransactionReference:'DECIMAL',transactionAmount:amount,settlementAmount:amount,settlementReference:'Settlement 1',currency:'ZMW'},{capability:'PAYMENT_RECONCILIATION'});
    assert.equal(created.statusCode,201,JSON.stringify(created.body));
    const row=serviceDb.tables.payment_reconciliation_cases[0];row.transaction_amount=amount;
    const reviewed=await invoke(router,'post','/payment-reconciliation/records/:caseId/reconcile',{decision:'MATCHED',settlementReference:'Settlement 1',settlementAmount:amount,currency:'ZMW',note:'Statement agrees',evidenceReference:'Statement line 1'},{caseId:row.id});
    assert.equal(reviewed.statusCode,201,JSON.stringify(reviewed.body));
    assert.equal(reviewed.body.record.settlement_amount,amount);
  }
  for(const amount of [0.291,1.001,1e12,Infinity,true,{},'1.001']){
    const {authDb,serviceDb}=databases(),router=createCapabilityOperationsRouter(authDb,serviceDb);
    const row=serviceDb.tables.payment_reconciliation_cases[0];
    const reviewed=await invoke(router,'post','/payment-reconciliation/records/:caseId/reconcile',{decision:'DISPUTED',settlementReference:'Settlement 1',settlementAmount:amount,currency:'ZMW',note:'Check this amount',evidenceReference:'Statement line 1'},{caseId:row.id});
    assert.equal(reviewed.statusCode,422);
    assert.equal(row.status,'OPEN');
    assert.equal(row.settlement_amount,null);
  }
});

test('an older form cannot overwrite a colleague edit with unchanged record status',async()=>{
 const {authDb,serviceDb}=databases(),router=createCapabilityOperationsRouter(authDb,serviceDb);
 const record=serviceDb.tables.contracts[0];
 const version=record.updated_at;
 const edit=body=>invoke(router,'patch','/:capability/records/:id',body,{capability:'CONTRACT_MANAGEMENT',id:record.id});
 const first=await edit({title:'Updated agreement',expectedUpdatedAt:version});
 assert.equal(first.statusCode,200);
 assert.notEqual(record.updated_at,version);
 const stale=await edit({title:'Old draft',expectedUpdatedAt:version});
 assert.equal(stale.statusCode,409);
 assert.equal(stale.body.code,'CAPABILITY_CONCURRENT_UPDATE');
 assert.equal(record.title,'Updated agreement');
 const fresh=await edit({title:'Reviewed agreement',expectedUpdatedAt:record.updated_at});
 assert.equal(fresh.statusCode,200);
 assert.equal(record.title,'Reviewed agreement');
});


test('native payment reads and report measures use financial access and reject ordinary workspace readers',async()=>{
  const {authDb,serviceDb}=databases();
  const router=createCapabilityOperationsRouter(authDb,serviceDb);
  const params={capability:'PAYMENT_RECONCILIATION',id:'a5d35bd3-01e9-4477-94df-1ef66bf0f01d'};
  assert.equal((await invoke(router,'get','/:capability/records/:id',undefined,params)).statusCode,200);
  const before=await invoke(router,'get','/portfolio/summary');
  assert.equal(before.body.metrics.find(item=>item.key==='open_reconciliation').available,true);
  authDb.tables.role_permissions=authDb.tables.role_permissions.filter(row=>row.permissions.key!=='organization.manage');
  assert.equal((await invoke(router,'get','/:capability/records/:id',undefined,params)).statusCode,403);
  const after=await invoke(router,'get','/portfolio/summary');
  assert.deepEqual(after.body.metrics.find(item=>item.key==='open_reconciliation'),{key:'open_reconciliation',label:'Unresolved payment checks',value:null,available:false});
});


test('equipment handover routes enforce current permissions and pass only verified actor context to the transaction',async()=>{
  const {authDb,serviceDb}=databases();const calls=[];
  serviceDb.rpc=async(name,args)=>{calls.push({name,args});return {data:{duplicate:false,record:{asset_id:ids.asset}},error:null};};
  const router=createCapabilityOperationsRouter(authDb,serviceDb);const params={id:ids.installation};
  assert.equal((await invoke(router,'post','/commissioning/:id/equipment',{assetId:ids.asset,organizationId:ids.organization},params)).statusCode,422);
  const saved=await invoke(router,'post','/commissioning/:id/equipment',{assetId:ids.asset},params);
  assert.equal(saved.statusCode,201);assert.deepEqual(calls,[{name:'record_commissioned_asset_with_aftercare',args:{p_organization_id:ids.organization,p_run_id:ids.installation,p_asset_id:ids.asset,p_actor_id:ids.actor,p_warranty:null,p_maintenance:null}}]);
  authDb.tables.role_permissions=authDb.tables.role_permissions.filter(row=>row.permissions.key!=='asset.write');
  assert.equal((await invoke(router,'post','/commissioning/:id/equipment',{assetId:ids.asset},params)).statusCode,403);
  assert.equal(calls.length,1);
});

test('equipment handover returns recoverable domain errors without exposing database details',async()=>{
  const {authDb,serviceDb}=databases();
  for(const [message,status] of [['COMMISSIONING_ACCEPTANCE_REQUIRED',409],['COMMISSIONED_ASSET_SITE_MISMATCH',409],['COMMISSIONED_ASSET_NOT_FOUND',404],['COMMISSIONED_ASSET_RETIRED',409],['COMMISSIONED_ASSET_PERMISSION_REQUIRED',403]]){
    serviceDb.rpc=async()=>({data:null,error:{message}});
    const result=await invoke(createCapabilityOperationsRouter(authDb,serviceDb),'post','/commissioning/:id/equipment',{assetId:ids.asset},{id:ids.installation});
    assert.equal(result.statusCode,status,message);
  }
});


test('commissioned equipment reads stay inside the authorised organisation and run',async()=>{
  const {authDb,serviceDb}=databases();
  serviceDb.tables.commissioning_runs=[{id:ids.installation,organization_id:ids.organization,status:'ACCEPTED'}];
  serviceDb.tables.asset_commissioning_records=[{id:'own',organization_id:ids.organization,commissioning_run_id:ids.installation,asset_id:ids.asset},{id:'foreign',organization_id:'another-organisation',commissioning_run_id:ids.installation,asset_id:ids.asset}];
  const router=createCapabilityOperationsRouter(authDb,serviceDb);
  const result=await invoke(router,'get','/commissioning/:id/equipment',undefined,{id:ids.installation});
  assert.equal(result.statusCode,200);assert.deepEqual(result.body.records.map(item=>item.id),['own']);
  authDb.tables.role_permissions=authDb.tables.role_permissions.filter(row=>row.permissions.key!=='asset.read');
  assert.equal((await invoke(router,'get','/commissioning/:id/equipment',undefined,{id:ids.installation})).statusCode,403);
});


test('equipment corrections bind trusted identity, validate revisions and require manager authority',async()=>{
  const {authDb,serviceDb}=databases();const calls=[];
  serviceDb.rpc=async(name,args)=>{calls.push({name,args});return {data:{duplicate:false,correction:{revision:1}},error:null};};
  const router=createCapabilityOperationsRouter(authDb,serviceDb);
  const path='/commissioning/:id/equipment/:recordId/corrections',params={id:ids.installation,recordId:ids.asset};
  const input={action:'WITHDRAW',reason:'Wrong equipment identity selected',expectedRevision:0,requestKey:ids.contract};
  for(const invalid of [{...input,expectedRevision:-1},{...input,expectedRevision:0.5},{...input,reason:'short'},{...input,requestKey:'invalid'},{...input,actorId:ids.actor}])assert.equal((await invoke(router,'post',path,invalid,params)).statusCode,422);
  assert.equal(calls.length,0);
  assert.equal((await invoke(router,'post',path,input,params)).statusCode,201);
  assert.deepEqual(calls,[{name:'correct_commissioned_asset',args:{p_organization_id:ids.organization,p_run_id:ids.installation,p_record_id:ids.asset,p_actor_id:ids.actor,p_action:'WITHDRAW',p_reason:input.reason,p_expected_revision:0,p_request_key:ids.contract}}]);
  authDb.tables.role_permissions=authDb.tables.role_permissions.filter(row=>row.permissions.key!=='organization.manage');
  assert.equal((await invoke(router,'post',path,input,params)).statusCode,403);assert.equal(calls.length,1);
});

test('equipment correction failures preserve conflict, access and recovery boundaries',async()=>{
  const {authDb,serviceDb}=databases();const path='/commissioning/:id/equipment/:recordId/corrections';
  const input={action:'RESTORE',reason:'Identity reviewed against acceptance',expectedRevision:1,requestKey:ids.contract};
  for(const [message,status] of [['ASSET_HANDOVER_RECORD_NOT_FOUND',404],['ASSET_HANDOVER_CORRECTION_PERMISSION_REQUIRED',403],['ASSET_HANDOVER_RECORD_CHANGED',409],['ASSET_HANDOVER_REQUEST_KEY_REUSED',409],['ASSET_HANDOVER_CORRECTION_STATE_INVALID',409],['COMMISSIONED_ASSET_SITE_MISMATCH',409],['COMMISSIONED_ASSET_RETIRED',409],['unexpected private database detail',500]]){
    serviceDb.rpc=async()=>({data:null,error:{message}});
    const result=await invoke(createCapabilityOperationsRouter(authDb,serviceDb),'post',path,input,{id:ids.installation,recordId:ids.asset});
    assert.equal(result.statusCode,status,message);assert.ok(!JSON.stringify(result.body).includes('private database detail'));
  }
});

test('equipment reads disclose current correction state and scope the history to the original tenant/run',async()=>{
  const {authDb,serviceDb}=databases();serviceDb.tables.commissioning_runs=[{id:ids.installation,organization_id:ids.organization,status:'ACCEPTED'}];
  const correction={id:ids.contract,record_id:ids.asset,organization_id:ids.organization,revision:3,action:'WITHDRAW',reason:'Equipment not covered by this acceptance',recorded_at:'2026-12-02T10:00:00Z'};
  serviceDb.tables.asset_commissioning_records=[{id:ids.asset,organization_id:ids.organization,commissioning_run_id:ids.installation,corrections:[correction]}];
  serviceDb.tables.asset_commissioning_corrections=[correction,{...correction,id:'foreign',organization_id:'foreign'}];
  const router=createCapabilityOperationsRouter(authDb,serviceDb);
  const result=await invoke(router,'get','/commissioning/:id/equipment',undefined,{id:ids.installation});
  assert.equal(result.body.records[0].linkStatus,'WITHDRAWN');assert.equal(result.body.records[0].revision,3);assert.equal(result.body.records[0].correction.reason,correction.reason);
  const historyPath='/commissioning/:id/equipment/:recordId/corrections';
  const history=await invoke(router,'get',historyPath,undefined,{id:ids.installation,recordId:ids.asset});
  assert.equal(history.statusCode,200);assert.deepEqual(history.body.corrections.map(item=>item.id),[ids.contract]);
  assert.equal((await invoke(router,'get',historyPath,undefined,{id:ids.site,recordId:ids.asset})).statusCode,404);
  authDb.tables.role_permissions=authDb.tables.role_permissions.filter(row=>row.permissions.key!=='asset.read');
  assert.equal((await invoke(router,'get',historyPath,undefined,{id:ids.installation,recordId:ids.asset})).statusCode,403);
});

test('maintenance repeat settings can be changed without rewriting an unchanged precise deadline',async()=>{
 const {authDb,serviceDb}=databases(),id='70707070-7070-4070-8070-707070707070',date='2026-01-01T10:15:00.123456+00:00';
 serviceDb.tables.maintenance_plans=[{id,organization_id:ids.organization,status:'ACTIVE',title:'Recurring inspection',site_id:ids.site,due_at:date,recurrence:{intervalDays:30},updated_at:'2026-12-03T06:00:00Z'}];
 const router=createCapabilityOperationsRouter(authDb,serviceDb);
 let r=await invoke(router,'patch','/:capability/records/:id',{title:'Updated inspection',recurrence:{intervalDays:7},expectedUpdatedAt:'2026-12-03T06:00:00Z'},{capability:'MAINTENANCE',id});assert.equal(r.statusCode,200);assert.equal(r.body.record.due_at,date);assert.equal(r.body.record.recurrence.intervalDays,7);
 r=await invoke(router,'patch','/:capability/records/:id',{recurrence:{}},{capability:'MAINTENANCE',id});assert.equal(r.statusCode,200);assert.deepEqual(r.body.record.recurrence,{});
 for(const recurrence of [{intervalDays:0},{intervalDays:366},{intervalDays:1.5},{intervalDays:'30'},{intervalDays:null},[]]){r=await invoke(router,'patch','/:capability/records/:id',{recurrence},{capability:'MAINTENANCE',id});assert.equal(r.statusCode,422);}
 r=await invoke(router,'patch','/:capability/records/:id',{recurrence:{}},{capability:'INSTALLATION',id:ids.installation});assert.equal(r.statusCode,400);
});

test('maintenance creation accepts explicit one-time work and overdue recurring dates without rounding',async()=>{
 const {authDb,serviceDb}=databases(),router=createCapabilityOperationsRouter(authDb,serviceDb),date='2026-01-01T10:15:00.123456Z';
 const body={title:'Overdue recurring inspection',siteId:ids.site,maintenanceType:'PREVENTIVE',ownerId:ids.actor,dueAt:date,recurrence:{intervalDays:30}};
 let r=await invoke(router,'post','/:capability/records',body,{capability:'MAINTENANCE'});assert.equal(r.statusCode,201);assert.equal(r.body.record.due_at,date);
 r=await invoke(router,'post','/:capability/records',{...body,title:'One-time inspection',recurrence:{}},{capability:'MAINTENANCE'});assert.equal(r.statusCode,201);assert.deepEqual(r.body.record.recurrence,{});
 for(const recurrence of [{intervalDays:0},{intervalDays:1.5},{weekly:true}]){r=await invoke(router,'post','/:capability/records',{...body,recurrence},{capability:'MAINTENANCE'});assert.equal(r.statusCode,422);}
 r=await invoke(router,'post','/:capability/records',{...body,dueAt:'2026-02-31T10:15:00Z'},{capability:'MAINTENANCE'});assert.equal(r.statusCode,422);
});

test('maintenance creation accepts the calendar date the plan form sends',async()=>{
 const {authDb,serviceDb}=databases(),router=createCapabilityOperationsRouter(authDb,serviceDb);
 const body={title:'Quarterly battery check',details:{},siteId:ids.site,maintenanceType:'PREVENTIVE',dueAt:'2026-12-20'};
 let r=await invoke(router,'post','/:capability/records',body,{capability:'MAINTENANCE'});assert.equal(r.statusCode,201,JSON.stringify(r.body));assert.equal(r.body.record.due_at,'2026-12-20T00:00:00Z');
 r=await invoke(router,'post','/:capability/records',{...body,title:'Repeating battery check',recurrence:{intervalDays:90}},{capability:'MAINTENANCE'});assert.equal(r.statusCode,201,JSON.stringify(r.body));assert.equal(r.body.record.due_at,'2026-12-20T00:00:00Z');assert.equal(r.body.record.recurrence.intervalDays,90);
 r=await invoke(router,'post','/:capability/records',{...body,dueAt:'2026-02-31'},{capability:'MAINTENANCE'});assert.equal(r.statusCode,422);
 r=await invoke(router,'post','/:capability/records',{...body,dueAt:'20 Dec 2026'},{capability:'MAINTENANCE'});assert.equal(r.statusCode,422);
});

test('one reviewed quote revision carries from a matched agreement to installation without recording equipment or creating Work',async()=>{
  const {authDb,serviceDb}=databases();
  const [contract]=serviceDb.tables.contracts, [installation]=serviceDb.tables.installation_orders;
  Object.assign(contract,{customer_id:ids.customer,site_id:ids.site,details:{amendments:['keep']},title:'Sample agreement'});
  Object.assign(installation,{customer_id:ids.customer,details:{steps:['keep']}});
  const router=createCapabilityOperationsRouter(authDb,serviceDb);
  const args={capability:'CONTRACT_MANAGEMENT',id:ids.contract};
  const route='/:capability/records/:id/accepted-quotes';
  const body={quote:{schemaVersion:1,status:'ACCEPTED',source:{system:'Example solar designer',quoteId:'Q-128',revision:'r2',acceptanceReference:'ACCEPT-128'},
    acceptedAt:'2026-11-29T09:15:00Z',equipment:[{description:'Quoted inverter',quantity:1}]},
    customerId:ids.customer,siteId:ids.site,expectedUpdatedAt:contract.updated_at,confirmed:true};
  const previewOnly=await invoke(router,'post',route,{...body,confirmed:false},args);
  assert.equal(previewOnly.statusCode,422);
  const incorrect=await invoke(router,'post',route,{...body,siteId:ids.asset},args);
  assert.equal(incorrect.statusCode,409);
  assert.equal(contract.details.acceptedQuoteHandoff,undefined);
  const created=await invoke(router,'post',route,body,args);
  assert.equal(created.statusCode,201,JSON.stringify(created.body));
  const digest=created.body.snapshot.digest;
  assert.deepEqual(contract.details.amendments,['keep']);
  assert.equal(contract.details.acceptedQuoteHandoff[0].linkedByActorId,ids.actor);
  assert.equal(contract.details.acceptedQuoteHandoff[0].verification,'HUMAN_REVIEWED');
  const replay=await invoke(router,'post',route,body,args);
  assert.equal(replay.statusCode,200);assert.equal(replay.body.duplicate,true);
  const conflict=await invoke(router,'post',route,{...body,quote:{...body.quote,equipment:[{description:'Changed inverter',quantity:2}]}},args);
  assert.equal(conflict.statusCode,409);assert.equal(conflict.body.code,'ACCEPTED_QUOTE_REVISION_CONFLICT');
  const available=await invoke(router,'get','/installation/records/:id/accepted-quote-agreements',{}, {id:ids.installation});
  assert.equal(available.statusCode,200);
  assert.deepEqual(available.body.agreements.map(item=>[item.id,item.history[0].digest]),[[ids.contract,digest]]);
  const copied=await invoke(router,'post',route,{customerId:ids.customer,siteId:ids.site,expectedUpdatedAt:installation.updated_at,
    confirmed:true,fromAgreement:{id:ids.contract,digest}}, {capability:'INSTALLATION',id:ids.installation});
  assert.equal(copied.statusCode,201,JSON.stringify(copied.body));
  assert.equal(installation.details.acceptedQuoteHandoff[0].agreementId,ids.contract);
  assert.equal(installation.details.acceptedQuoteHandoff[0].digest,digest);
  assert.deepEqual(installation.details.steps,['keep']);
  assert.equal(installation.status,'IN_PROGRESS');
  assert.equal(contract.status,'ACTIVE');
  assert.equal(serviceDb.tables.assets.length,1);
  assert.equal(serviceDb.tables.work_items,undefined);

  const foreign=await invoke(router,'post',route,{...body,quote:{...body.quote,source:{...body.quote.source,system:'Second quoting tool'}},
    expectedUpdatedAt:contract.updated_at}, {...args,id:ids.asset});
  assert.equal(foreign.statusCode,404);
  const forged=await invoke(router,'post','/:capability/records',{...inputs.CONTRACT_MANAGEMENT,title:'Do not preseed acceptance',details:contract.details},{capability:'CONTRACT_MANAGEMENT'});
  assert.equal(forged.statusCode,422);assert.equal(forged.body.code,'ACCEPTED_QUOTE_DETAILS_RESERVED');
});

test('different export adapters use the same quotation route without provider branches',async()=>{
  const {authDb,serviceDb}=databases();
  const [contract]=serviceDb.tables.contracts;
  Object.assign(contract,{customer_id:ids.customer,site_id:ids.site,details:{}});
  const router=createCapabilityOperationsRouter(authDb,serviceDb);
  // Distinct synthetic input shapes enter the same bounded intake contract.
  const csvMapped = [{item:'Panel',qty:4},{item:'Battery',qty:1}];
  const toolExport = {reference:'P-2',revision:3,items:[{model:'Inverter',count:1}]};
  const adapters = [
    {system:'Spreadsheet export',quoteId:'P-1',revision:'A',equipment:csvMapped.map(r=>({description:r.item,quantity:r.qty}))},
    {system:'Designer export',quoteId:toolExport.reference,revision:String(toolExport.revision),equipment:toolExport.items.map(r=>({description:r.model,quantity:r.count}))},
  ];
  for(const {equipment,...source} of adapters){
    const r=await invoke(router,'post','/:capability/records/:id/accepted-quotes',{
      customerId:ids.customer,siteId:ids.site,expectedUpdatedAt:contract.updated_at,confirmed:true,
      quote:{schemaVersion:1,status:'ACCEPTED',acceptedAt:'2026-11-29T09:15:00Z',source:{...source,acceptanceReference:'Signed version'},equipment}
    },{capability:'CONTRACT_MANAGEMENT',id:ids.contract});
    assert.equal(r.statusCode,201,JSON.stringify(r.body));
  }
  assert.deepEqual(contract.details.acceptedQuoteHandoff.map(x=>x.quote.source.system),['Spreadsheet export','Designer export']);
});

test('the accepted quote picker returns older matching agreements and no cross-tenant or mismatched rows',async()=>{
  const {authDb,serviceDb}=databases();
  Object.assign(serviceDb.tables.installation_orders[0],{customer_id:ids.customer});
  const router=createCapabilityOperationsRouter(authDb,serviceDb);
  const {normalizeAcceptedQuote,prepareAcceptedQuoteLink}=await import('../server/src/services/acceptedQuoteHandoff.ts');
  const quote=normalizeAcceptedQuote({schemaVersion:1,status:'ACCEPTED',source:{system:'Sample',quoteId:'QP-1',revision:'1',acceptanceReference:'Signed sample'},
    acceptedAt:'2026-11-09T00:00:00Z',equipment:[{description:'Inverter',quantity:1}]});
  const details=prepareAcceptedQuoteLink({},quote,ids.actor,'2026-11-09T00:00:00Z',null).details;
  const row={organization_id:ids.organization,customer_id:ids.customer,site_id:ids.site,status:'ACTIVE',details};
  const candidates=Array.from({length:52},(_,i)=>({...row,id:'candidate-'+i,title:'Agreement '+i}));
  serviceDb.tables.contracts=[...candidates,{...row,id:'other-tenant',organization_id:ids.asset},{...row,id:'other-site',site_id:ids.asset}];
  const route='/installation/records/:id/accepted-quote-agreements';
  const params={id:ids.installation};
  const first=await invoke(router,'get',route,{},params);
  assert.equal(first.statusCode,200);
  assert.equal(first.body.agreements.length,50);
  assert.equal(first.body.nextOffset,50);
  const next=await invoke(router,'get',route,{},params,{offset:String(first.body.nextOffset)});
  assert.deepEqual(next.body.agreements.map(a=>a.id),['candidate-50','candidate-51']);
  assert.equal(next.body.nextOffset,null);
  const invalid=await invoke(router,'get',route,{},params,{offset:'-1'});
  assert.equal(invalid.statusCode,400);
});


test('focused visit progress requires the assigned technician and writes only the next native status',async()=>{
  const {authDb,serviceDb}=databases(),router=createCapabilityOperationsRouter(authDb,serviceDb);
  const params={capability:'FIELD_SERVICE',id:'fixture-visit'};
  const row={id:params.id,organization_id:ids.organization,assigned_to:ids.team,status:'DISPATCHED',updated_at:'2026-11-29T09:00:00.000Z'};
  serviceDb.tables.field_service_orders=[row];
  const update=(status)=>invoke(router,'patch','/:capability/records/:id/outcome',{
    status,outcome:'Personal progress statement',evidence:[{type:'TECHNICIAN_ATTESTATION',reference:'Observed fixture evidence'}],
  },params);
  const other=await update('ACCEPTED');
  assert.equal(other.statusCode,403);
  assert.equal(other.body.code,'FIELD_SERVICE_ACCEPTANCE_ACTOR_MISMATCH');
  assert.equal(row.status,'DISPATCHED');
  // Authorization is on the lifecycle transition, not on a caller-controlled evidence label.
  for (const [from,to] of [['ACCEPTED','EN_ROUTE'],['EN_ROUTE','ON_SITE'],['ON_SITE','IN_PROGRESS'],['IN_PROGRESS','FAILED']]) {
    row.status=from;
    const denied=await invoke(router,'patch','/:capability/records/:id/outcome',{
      status:to,outcome:'Synthetic visit note',evidence:[{type:'SERVICE_NOTE',reference:'Fixture progress record'}],
    },params);
    assert.equal(denied.statusCode,403);
    assert.equal(denied.body.code,'FIELD_SERVICE_ATTESTATION_ACTOR_MISMATCH');
    assert.equal(row.status,from);
  }
  row.status='DISPATCHED';
  row.assigned_to=ids.actor;
  for(const status of ['ACCEPTED','EN_ROUTE','ON_SITE','IN_PROGRESS']){
    const result=await update(status);
    assert.equal(result.statusCode,200,JSON.stringify(result.body));
    assert.equal(result.body.record.last_actor_id,ids.actor);
    assert.equal(row.status,status);
    assert.equal((await update(status)).statusCode,409);
  }
  const unauthorizedCompletion=await update('COMPLETED');
  assert.equal(unauthorizedCompletion.statusCode,409);
  assert.equal(unauthorizedCompletion.body.code,'VISIT_REPORT_REQUIRED');
  assert.equal(row.status,'IN_PROGRESS');
});

test('focused field progress does not write after concurrent reassignment',async()=>{
  const {authDb,serviceDb}=databases();
  const row={id:'fixture-visit',organization_id:ids.organization,assigned_to:ids.actor,status:'EN_ROUTE',updated_at:'2026-11-29T09:00:00.000Z'};
  serviceDb.tables.field_service_orders=[row];
  const from=serviceDb.from.bind(serviceDb);
  serviceDb.from=table=>{
    const query=from(table);
    if(table==='field_service_orders'){
      const update=query.update.bind(query);
      query.update=value=>{
        row.assigned_to=ids.team;row.updated_at='2026-11-29T09:01:00.000Z';
        return update(value);
      };
    }
    return query;
  };
  const router=createCapabilityOperationsRouter(authDb,serviceDb);
  const result=await invoke(router,'patch','/:capability/records/:id/outcome',{
    status:'ON_SITE',outcome:'I arrived at the site.',evidence:[{type:'TECHNICIAN_ATTESTATION',reference:'Fixture arrival'}],
  },{capability:'FIELD_SERVICE',id:row.id});
  assert.equal(result.statusCode,409);
  assert.equal(result.body.code,'CAPABILITY_CONCURRENT_UPDATE');
  assert.equal(row.status,'EN_ROUTE');
  assert.equal(row.assigned_to,ids.team);
});


test('focused native payment review shows only a fresh cue, revalidates it, and retains the original record unchanged',async()=>{
  const {authDb,serviceDb,rpcCalls}=databases();
  const t=serviceDb.tables;
  t.role_permissions.push(...['organization.read','event.read'].map(key=>({role_id:ids.role,permissions:{key}})));
  const now=new Date().toISOString(), record=t.payment_reconciliation_cases[0];
  const connectionId='5e1f42d5-31aa-4d6e-aa98-15ee52357915', collectionId='f7d58dc7-6929-4692-9bc6-052a407aa9f8';
  record.owner_id=ids.actor; record.provider_key='LENCO_MOBILE_MONEY'; record.updated_at=now;
  t.integration_connections=[{id:connectionId,organization_id:ids.organization,provider_key:record.provider_key,
    status:'ACTIVE',configuration:{merchant_verified:true},access_scopes:{read:true}}];
  t.integration_mobile_money_collections=[{id:collectionId,connection_id:connectionId,organization_id:ids.organization,
    provider_reference:record.provider_transaction_reference,amount:record.transaction_amount,currency:record.currency,status:'successful'}];
  const candidate={kind:'NATIVE_PAYMENT_REVIEW_CANDIDATE',caseId:record.id,ownerActorId:record.owner_id,
    observedCaseVersion:record.updated_at,connectionId,collectionId,eventId:ids.contract};
  const step={organization_id:ids.organization,step_type:'OBSERVE_OPERATIONAL_STATE',status:'SUCCEEDED',finished_at:now,
    output:{triggeringEvent:{sourceActivity:{paymentReviewCandidate:candidate}}}};
  t.agent_steps=[step];
  const router=createCapabilityOperationsRouter(authDb,serviceDb);
  const open=async (recordId=record.id)=> {
    const res=await invoke(router,'get','/:capability/records',{}, {capability:'PAYMENT_RECONCILIATION'}, {recordId});
    assert.equal(res.statusCode,200,JSON.stringify(res.body));
    return res.body.records[0];
  };
  assert.deepEqual(await open(),{...record,ellie_payment_review_cue:true,findings:[]});
  assert.equal((await open('')).ellie_payment_review_cue,undefined);
  assert.ok(!record.ellie_payment_review_cue&&record.status==='OPEN'&&record.settlement_reference===null);
  assert.deepEqual(rpcCalls,[]);

  step.finished_at='2025-01-01T00:00:00.000Z';
  assert.equal((await open()).ellie_payment_review_cue,undefined);
  step.finished_at=now;
  record.owner_id=ids.site;
  assert.equal((await open()).ellie_payment_review_cue,undefined);
  record.owner_id=ids.actor;
  t.integration_mobile_money_collections[0].status='failed';
  assert.equal((await open()).ellie_payment_review_cue,undefined);
  t.integration_mobile_money_collections[0].status='successful';
  record.updated_at='2026-11-01T00:00:00.000Z';
  assert.equal((await open()).ellie_payment_review_cue,undefined);
});

test('Monitoring Home and the exact record agree on the next action for the current role',async()=>{
  const {authDb,serviceDb}=databases();
  const alertId='afa7da2b-3650-4e3f-8df5-0b5b5bca7452';
  const alert={id:alertId,organization_id:ids.organization,title:'Sample alert',status:'OPEN',
    owner_id:null,created_at:'2026-11-29T09:00:00.000Z',observed_at:'2026-11-29T09:00:00.000Z'};
  serviceDb.tables.monitoring_alerts=[alert];
  const router=createCapabilityOperationsRouter(authDb,serviceDb);
  const attention=async()=>(await invoke(router,'get','/monitoring/attention')).body;
  const open=async()=>{
    const res=await invoke(router,'get','/:capability/records',{}, {capability:'MONITORING'}, {recordId:alertId});
    assert.equal(res.statusCode,200,JSON.stringify(res.body));
    return res.body.records[0];
  };
  const direct=async()=>(await invoke(router,'get','/:capability/records/:id',{}, {capability:'MONITORING',id:alertId})).body.record;
  const first=(await attention()).routing.items[0];
  assert.match(first.href,new RegExp(alertId+'$'));
  assert.equal(first.nextStep,'Assign this alert to someone who can investigate it.');
  assert.equal((await open()).next_step,first.nextStep);
  assert.equal((await direct()).next_step,first.nextStep);

  // The current role has execution, not assignment authority. No Home
  // routing queue or instruction to route the unassigned alert is revealed.
  authDb.tables.role_permissions=authDb.tables.role_permissions.filter(row=>row.permissions.key!=='work.assign');
  assert.equal((await attention()).routing,undefined);
  assert.doesNotMatch((await open()).next_step,/^Assign/);

  alert.owner_id=ids.actor;
  assert.equal((await attention()).items[0].nextStep,(await direct()).next_step);
  authDb.tables.role_permissions=authDb.tables.role_permissions.filter(row=>row.permissions.key!=='work.execute');
  const readOnly=await attention();
  assert.equal(readOnly.routing,undefined);
  assert.equal((await open()).next_step,readOnly.items[0].nextStep);
  assert.match((await direct()).next_step,/Ask an authorised team member/);
});

test('closing a case or claim while its site visit is open returns a clear message',async()=>{
 const {authDb,serviceDb}=databases(),router=createCapabilityOperationsRouter(authDb,serviceDb);
 const caseId='c7a1e2d4-5b6f-4a8b-9c0d-1e2f3a4b5c6d',claimId='c7a1e2d4-5b6f-4a8b-9c0d-1e2f3a4b5c6e';
 serviceDb.tables.customer_support_cases=[{id:caseId,organization_id:ids.organization,customer_id:ids.customer,title:'No power',category:'SERVICE',status:'RESOLVED',details:{},updated_at:'2026-12-14T09:00:00.000Z'}];
 serviceDb.tables.warranty_claims=[{id:claimId,organization_id:ids.organization,customer_id:ids.customer,title:'Battery fault',status:'IN_REPAIR',details:{},updated_at:'2026-12-14T09:00:00.000Z'}];
 // The database guard (migration 232) raises SERVICE_VISIT_STILL_OPEN on these updates.
 const from=serviceDb.from.bind(serviceDb);
 serviceDb.from=table=>{const q=from(table);if(['customer_support_cases','warranty_claims'].includes(table)){const read=q.maybeSingle.bind(q);q.maybeSingle=()=>q.patch?Promise.resolve({data:null,error:{message:'SERVICE_VISIT_STILL_OPEN'}}):read();}return q;};
 const evidence=[{type:'note',reference:'Customer call'}];
 let r=await invoke(router,'patch','/:capability/records/:id/outcome',{status:'CLOSED',outcome:'Customer confirmed it works',evidence},{capability:'CUSTOMER_SUPPORT',id:caseId});
 assert.equal(r.statusCode,409,JSON.stringify(r.body));assert.equal(r.body.code,'SERVICE_VISIT_STILL_OPEN');assert.match(r.body.error,/open site visit/);
 r=await invoke(router,'patch','/:capability/records/:id/outcome',{status:'RESOLVED',outcome:'Battery replaced',evidence},{capability:'WARRANTY',id:claimId});
 assert.equal(r.statusCode,409,JSON.stringify(r.body));assert.equal(r.body.code,'SERVICE_VISIT_STILL_OPEN');
});

test('commissioning acceptance explains the small-team option when the tester tries to accept',async()=>{
 const {authDb,serviceDb}=databases(),router=createCapabilityOperationsRouter(authDb,serviceDb);
 serviceDb.rpc=async()=>({data:null,error:{message:'COMMISSIONING_ACCEPTOR_MUST_BE_INDEPENDENT'}});
 const r=await invoke(router,'post','/commissioning/:id/acceptance',{acceptanceStatement:'Accepted',evidence:[{type:'PHOTO',reference:'Handover photo'}]},{id:'d1a2b3c4-0000-4000-8000-000000000001'});
 assert.equal(r.statusCode,409,JSON.stringify(r.body));assert.equal(r.body.code,'COMMISSIONING_ACCEPTOR_MUST_BE_INDEPENDENT');assert.match(r.body.error,/Settings, Approvals/);
});

test('recording commissioned equipment can start warranty cover and servicing in one step',async()=>{
 const {authDb,serviceDb,rpcCalls}=databases(),router=createCapabilityOperationsRouter(authDb,serviceDb);
 const runId='d1a2b3c4-0000-4000-8000-000000000002',path='/commissioning/:id/equipment';
 serviceDb.rpc=async(fn,args)=>{rpcCalls.push({fn,args});return {data:{record:{id:'r1'},duplicate:false,warrantyCoverage:args.p_warranty?{id:'c1'}:null,maintenancePlan:args.p_maintenance?{id:'p1'}:null},error:null};};
 const warranty={policyReference:'INV-W-0042',coverageType:'Manufacturer warranty',months:60,evidenceReference:'Warranty card photo'};
 const maintenance={maintenanceType:'Preventive service',intervalDays:90};
 let r=await invoke(router,'post',path,{assetId:ids.asset,warranty,maintenance},{id:runId});
 assert.equal(r.statusCode,201,JSON.stringify(r.body));
 assert.equal(rpcCalls.at(-1).fn,'record_commissioned_asset_with_aftercare');
 assert.deepEqual(rpcCalls.at(-1).args.p_warranty,warranty);assert.deepEqual(rpcCalls.at(-1).args.p_maintenance,maintenance);
 // Equipment alone still works and sends no aftercare.
 r=await invoke(router,'post',path,{assetId:ids.asset},{id:runId});
 assert.equal(r.statusCode,201);assert.equal(rpcCalls.at(-1).args.p_warranty,null);assert.equal(rpcCalls.at(-1).args.p_maintenance,null);
 // Bad details are refused before anything is saved.
 const before=rpcCalls.length;
 for(const body of [{assetId:ids.asset,warranty:{...warranty,months:0}},{assetId:ids.asset,warranty:{...warranty,months:'60'}},{assetId:ids.asset,warranty:{...warranty,evidenceReference:' '}},{assetId:ids.asset,maintenance:{...maintenance,intervalDays:400}},{assetId:ids.asset,maintenance:{...maintenance,extra:true}}]){
  r=await invoke(router,'post',path,body,{id:runId});assert.equal(r.statusCode,422,JSON.stringify(body));
 }
 assert.equal(rpcCalls.length,before);
 // A work area that is switched off is named in the answer.
 serviceDb.rpc=async()=>({data:null,error:{message:'COMMISSIONED_AFTERCARE_MAINTENANCE_NOT_ENABLED'}});
 r=await invoke(router,'post',path,{assetId:ids.asset,maintenance},{id:runId});
 assert.equal(r.statusCode,409);assert.equal(r.body.code,'MAINTENANCE_NOT_ENABLED');
});

test('a payment check links to the customer, applies to what they owe and tracks the token',async()=>{
 const {authDb,serviceDb,rpcCalls}=databases(),router=createCapabilityOperationsRouter(authDb,serviceDb);
 const caseId='e1a2b3c4-0000-4000-8000-000000000001',owed='e1a2b3c4-0000-4000-8000-000000000002';
 serviceDb.tables.organization_capabilities.push({organization_id:ids.organization,capability_key:'COLLECTIONS',status:'ENABLED',configuration:{}});
 let reply={data:{id:caseId},error:null};serviceDb.rpc=async(fn,args)=>{rpcCalls.push({fn,args});return reply;};
 // Links
 let r=await invoke(router,'patch','/payment-reconciliation/records/:caseId/links',{customerId:ids.customer,obligationId:owed},{caseId});
 assert.equal(r.statusCode,200,JSON.stringify(r.body));assert.equal(rpcCalls.at(-1).fn,'link_payment_check');
 assert.deepEqual([rpcCalls.at(-1).args.p_customer_id,rpcCalls.at(-1).args.p_obligation_id],[ids.customer,owed]);
 r=await invoke(router,'patch','/payment-reconciliation/records/:caseId/links',{customerId:'not-an-id'},{caseId});assert.equal(r.statusCode,422);
 reply={data:null,error:{message:'PAYMENT_LINK_CURRENCY_MISMATCH'}};
 r=await invoke(router,'patch','/payment-reconciliation/records/:caseId/links',{customerId:ids.customer,obligationId:owed},{caseId});
 assert.equal(r.statusCode,422);assert.equal(r.body.code,'PAYMENT_LINK_CURRENCY_MISMATCH');
 // Apply
 reply={data:{allocationId:'a1',idempotent:false,outstanding:950,amountApplied:250,status:'PARTIALLY_PAID'},error:null};
 r=await invoke(router,'post','/payment-reconciliation/records/:caseId/apply',{},{caseId});
 assert.equal(r.statusCode,201,JSON.stringify(r.body));assert.equal(rpcCalls.at(-1).fn,'apply_payment_check_to_obligation');
 reply={data:{allocationId:'a1',idempotent:true,outstanding:950,amountApplied:250,status:'PARTIALLY_PAID'},error:null};
 r=await invoke(router,'post','/payment-reconciliation/records/:caseId/apply',{},{caseId});assert.equal(r.statusCode,200);
 reply={data:null,error:{message:'PAYMENT_APPLY_NOT_SETTLED'}};
 r=await invoke(router,'post','/payment-reconciliation/records/:caseId/apply',{},{caseId});assert.equal(r.statusCode,409);assert.equal(r.body.code,'PAYMENT_APPLY_NOT_SETTLED');
 // Token delivery
 const before=rpcCalls.length;
 for(const body of [{status:'DELIVERED'},{status:'DELIVERED',reference:' '},{status:'FAILED'},{status:'LOST'},{status:'PENDING',extra:1}]){
  r=await invoke(router,'post','/payment-reconciliation/records/:caseId/delivery',body,{caseId});assert.equal(r.statusCode,422,JSON.stringify(body));
 }
 assert.equal(rpcCalls.length,before,'Invalid delivery updates never reach the database');
 reply={data:{paymentCheck:{id:caseId},supportCase:{id:'case-1'}},error:null};
 r=await invoke(router,'post','/payment-reconciliation/records/:caseId/delivery',{status:'FAILED',note:'No token after two days'},{caseId});
 assert.equal(r.statusCode,200,JSON.stringify(r.body));assert.equal(r.body.supportCase.id,'case-1');
 assert.deepEqual([rpcCalls.at(-1).fn,rpcCalls.at(-1).args.p_status,rpcCalls.at(-1).args.p_note],['record_payment_service_delivery','FAILED','No token after two days']);
 reply={data:null,error:{message:'PAYMENT_DELIVERY_CUSTOMER_REQUIRED'}};
 r=await invoke(router,'post','/payment-reconciliation/records/:caseId/delivery',{status:'FAILED',note:'No token'},{caseId});
 assert.equal(r.statusCode,409);assert.equal(r.body.code,'PAYMENT_DELIVERY_CUSTOMER_REQUIRED');
 // Without Collections switched on, nothing can be applied.
 serviceDb.tables.organization_capabilities=serviceDb.tables.organization_capabilities.filter(row=>row.capability_key!=='COLLECTIONS');
 r=await invoke(router,'post','/payment-reconciliation/records/:caseId/apply',{},{caseId});assert.equal(r.statusCode,409);assert.equal(r.body.code,'COLLECTIONS_NOT_ENABLED');
});

test('a technician sees and updates only the site visits assigned to them, even by direct request',async()=>{
  const {authDb,serviceDb}=databases();
  const other='9a1b6a0e-2c4d-4e8f-9a1b-6a0e2c4d4e8f';
  const mine='4f1e2d3c-1b0a-4f9e-8d7c-6b5a4f3e2d1c',theirs='5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d';
  serviceDb.tables.field_service_orders=[
    {id:mine,organization_id:ids.organization,title:'QA visit for technician A',status:'DISPATCHED',assigned_to:ids.actor,site_id:ids.site,created_at:'2026-12-23T10:00:00.000Z',updated_at:'2026-12-23T10:00:00.000Z',details:{}},
    {id:theirs,organization_id:ids.organization,title:'QA visit for technician B',status:'DISPATCHED',assigned_to:other,site_id:ids.site,created_at:'2026-12-23T11:00:00.000Z',updated_at:'2026-12-23T11:00:00.000Z',details:{}},
  ];
  serviceDb.tables.capability_operation_events=[];
  const technician=['site.read','customer.read','asset.read','work.execute','work.read'];
  serviceDb.tables.role_permissions.splice(0,serviceDb.tables.role_permissions.length,...technician.map(key=>({role_id:ids.role,permissions:{key}})));
  serviceDb.tables.membership_roles[0].roles={key:'TECHNICIAN'};
  const router=createCapabilityOperationsRouter(authDb,serviceDb);
  const list=await invoke(router,'GET','/:capability/records',{}, {capability:'FIELD_SERVICE'});
  assert.equal(list.statusCode,200);
  assert.deepEqual(list.body.records.map(row=>row.id),[mine],'Only the visit assigned to them is listed');
  const byLink=await invoke(router,'GET','/:capability/records',{}, {capability:'FIELD_SERVICE'},{recordId:theirs});
  assert.deepEqual(byLink.body.records,[],'A link to someone else\'s visit shows nothing');
  assert.equal((await invoke(router,'GET','/:capability/records/:id',{}, {capability:'FIELD_SERVICE',id:mine})).statusCode,200);
  assert.equal((await invoke(router,'GET','/:capability/records/:id',{}, {capability:'FIELD_SERVICE',id:theirs})).statusCode,404);
  assert.equal((await invoke(router,'GET','/:capability/records/:id/events',{}, {capability:'FIELD_SERVICE',id:theirs})).statusCode,404);
  const edit=await invoke(router,'PATCH','/:capability/records/:id',{title:'Renamed'},{capability:'FIELD_SERVICE',id:theirs});
  assert.equal(edit.statusCode,404);
  assert.equal(serviceDb.tables.field_service_orders[1].title,'QA visit for technician B','The other visit is unchanged');
  const accept=await invoke(router,'PATCH','/:capability/records/:id/outcome',{status:'ACCEPTED',outcome:'Accepted',evidence:[{type:'NOTE',reference:'QA'}]},{capability:'FIELD_SERVICE',id:theirs});
  assert.equal(accept.statusCode,404);
  assert.equal(serviceDb.tables.field_service_orders[1].status,'DISPATCHED');
  const book=await invoke(router,'POST','/:capability/records',{title:'Self-booked visit',siteId:ids.site},{capability:'FIELD_SERVICE'});
  assert.equal(book.statusCode,403,'An owner or dispatcher books visits');
  assert.equal(serviceDb.tables.field_service_orders.length,2);
});

test('an owner still sees every site visit',async()=>{
  const {authDb,serviceDb}=databases();
  serviceDb.tables.field_service_orders=[
    {id:'4f1e2d3c-1b0a-4f9e-8d7c-6b5a4f3e2d1c',organization_id:ids.organization,title:'A',status:'OPEN',assigned_to:ids.actor,created_at:'2026-12-23T10:00:00.000Z'},
    {id:'5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d',organization_id:ids.organization,title:'B',status:'OPEN',assigned_to:'9a1b6a0e-2c4d-4e8f-9a1b-6a0e2c4d4e8f',created_at:'2026-12-23T11:00:00.000Z'},
  ];
  const list=await invoke(createCapabilityOperationsRouter(authDb,serviceDb),'GET','/:capability/records',{}, {capability:'FIELD_SERVICE'});
  assert.equal(list.body.records.length,2);
});

test('a payment receipt goes from the business WhatsApp number, is linked only when it names this payment, and a staff share stays unconfirmed',async()=>{
 const {authDb,serviceDb}=databases();
 const caseId='e1a2b3c4-0000-4000-8000-000000000011',paymentId='e1a2b3c4-0000-4000-8000-000000000012';
 const contactId='e1a2b3c4-0000-4000-8000-000000000013',otherContact='e1a2b3c4-0000-4000-8000-000000000014';
 const sentId='e1a2b3c4-0000-4000-8000-000000000015',wrongPerson='e1a2b3c4-0000-4000-8000-000000000016',vague='e1a2b3c4-0000-4000-8000-000000000017',failed='e1a2b3c4-0000-4000-8000-000000000018';
 for(const key of ['communication.read','communication.send'])serviceDb.tables.role_permissions.push({role_id:ids.role,permissions:{key}});
 serviceDb.tables.customer_support_cases=[{id:caseId,organization_id:ids.organization,customer_id:ids.customer,status:'OPEN',details:{}}];
 serviceDb.tables.payment_reconciliation_cases.push({id:paymentId,organization_id:ids.organization,customer_id:ids.customer,support_case_id:caseId,status:'OPEN',
  transaction_amount:25.5,currency:'ZMW',provider_transaction_reference:'TEST-TX',service_delivery_status:'NOT_TRACKED',
  details:{staffRecording:{method:'MOBILE_MONEY',paymentReference:'TEST-TX'}},updated_at:'2026-12-24T07:00:00.000Z'});
 serviceDb.tables.communication_contacts=[
  {id:contactId,organization_id:ids.organization,customer_id:ids.customer,verification_status:'VERIFIED',channel:'WHATSAPP',display_name:'Amina'},
  {id:otherContact,organization_id:ids.organization,customer_id:'someone-else',verification_status:'VERIFIED',channel:'WHATSAPP',display_name:'Other'},
 ];
 const receipt='Test business\nPayment acknowledgement\nZMW 25.50\nReference: TEST-TX\nNot a tax invoice.';
 serviceDb.tables.communication_messages=[
  {id:'e1a2b3c4-0000-4000-8000-000000000019',organization_id:ids.organization,contact_id:contactId,channel:'WHATSAPP',direction:'INBOUND',text_body:'I paid',occurred_at:new Date(Date.now()-3600000).toISOString()},
  {id:sentId,organization_id:ids.organization,contact_id:contactId,channel:'WHATSAPP',direction:'OUTBOUND',text_body:receipt,delivery_status:'DELIVERED',occurred_at:new Date().toISOString()},
  {id:wrongPerson,organization_id:ids.organization,contact_id:otherContact,channel:'WHATSAPP',direction:'OUTBOUND',text_body:receipt,delivery_status:'SENT',occurred_at:new Date().toISOString()},
  {id:vague,organization_id:ids.organization,contact_id:contactId,channel:'WHATSAPP',direction:'OUTBOUND',text_body:'Thanks, received',delivery_status:'SENT',occurred_at:new Date().toISOString()},
  {id:failed,organization_id:ids.organization,contact_id:contactId,channel:'WHATSAPP',direction:'OUTBOUND',text_body:receipt,delivery_status:'FAILED',occurred_at:new Date().toISOString()},
 ];
 const router=createCapabilityOperationsRouter(authDb,serviceDb);
 const path='/customer-support/records/:caseId/payments/:paymentId/receipts',params={caseId,paymentId};
 const payment=serviceDb.tables.payment_reconciliation_cases.find(row=>row.id===paymentId);
 for(const [messageId,code] of [[wrongPerson,'PAYMENT_RECEIPT_MESSAGE_MISMATCH'],[vague,'PAYMENT_RECEIPT_MESSAGE_MISMATCH'],[failed,'PAYMENT_RECEIPT_NOT_SENT']]){
  const r=await invoke(router,'post',path,{messageId},params);assert.equal(r.statusCode,409,code);assert.equal(r.body.code,code);
 }
 assert.equal((await invoke(router,'post',path,{messageId:sentId,extra:true},params)).statusCode,422);
 assert.equal(payment.details.receipts,undefined,'Nothing is linked from a rejected message');
 const linked=await invoke(router,'post',path,{messageId:sentId},params);
 assert.equal(linked.statusCode,201,JSON.stringify(linked.body));assert.equal(linked.body.receipt.channel,'WHATSAPP_BUSINESS');
 payment.updated_at=linked.body.receipt.recordedAt;
 assert.equal((await invoke(router,'post',path,{messageId:sentId},params)).body.duplicate,true);
 const shared=await invoke(router,'post',path,{channel:'STAFF_SHARE',requestId:'e1a2b3c4-0000-4000-8000-00000000001a'},params);
 assert.equal(shared.statusCode,201);assert.equal(shared.body.receipt.confirmed,false);
 payment.updated_at=shared.body.receipt.recordedAt;
 const list=await invoke(router,'get','/customer-support/records/:caseId/payments',{}, {caseId});
 assert.equal(list.statusCode,200,JSON.stringify(list.body));
 assert.equal(list.body.receiptContact.id,contactId);assert.ok(Date.parse(list.body.receiptContact.windowEndsAt)>Date.now());
 const row=list.body.records.find(item=>item.id===paymentId);
 assert.deepEqual(row.receipts.map(item=>[item.channel,item.status]),[['WHATSAPP_BUSINESS','DELIVERED'],['STAFF_SHARE',null]],'Delivery comes from the message; a share is never delivered');
 assert.equal(row.tokenStatus,'NOT_TRACKED','A receipt never touches token delivery');
 payment.details.statementEvidence={status:'REVERSED'};
 assert.equal((await invoke(router,'post',path,{channel:'STAFF_SHARE',requestId:'e1a2b3c4-0000-4000-8000-00000000001b'},params)).body.code,'PAYMENT_RECEIPT_REVERSED');
 serviceDb.tables.role_permissions=serviceDb.tables.role_permissions.filter(row=>row.permissions.key!=='communication.send');
 authDb.tables.role_permissions=serviceDb.tables.role_permissions;
 delete payment.details.statementEvidence;
 assert.equal((await invoke(router,'post',path,{messageId:sentId},params)).statusCode,403,'Sending needs message access');
});

test('first-owner complaint resolves directly but still requires an outcome and proof',async()=>{
  const {authDb,serviceDb}=databases();const router=createCapabilityOperationsRouter(authDb,serviceDb);
  const capability='CUSTOMER_SUPPORT';
  const created=await invoke(router,'post','/:capability/records',{title:'Test complaint',...inputs[capability]},{capability});
  assert.equal(created.statusCode,201,JSON.stringify(created.body));const id=created.body.record.id;
  const denied=await invoke(router,'patch','/:capability/records/:id/outcome',{status:'RESOLVED',outcome:'',evidence:[]},{capability,id});
  assert.equal(denied.statusCode,422);assert.equal(denied.body.code,'CAPABILITY_OUTCOME_EVIDENCE_REQUIRED');
  const resolved=await invoke(router,'patch','/:capability/records/:id/outcome',{status:'RESOLVED',outcome:'Fault fixed',evidence:[{type:'OPERATIONAL_RECORD',reference:'test repair record'}]},{capability,id});
  assert.equal(resolved.statusCode,200,JSON.stringify(resolved.body));assert.equal(resolved.body.record.status,'RESOLVED');
});

test('dispatch does not require a new proof but preserves previous evidence',async()=>{
  const {authDb,serviceDb}=databases();const router=createCapabilityOperationsRouter(authDb,serviceDb);const capability='FIELD_SERVICE';
  const created=await invoke(router,'post','/:capability/records',{title:'Test booked visit',...inputs[capability]},{capability});
  assert.equal(created.statusCode,201,JSON.stringify(created.body));const id=created.body.record.id;
  const saved=serviceDb.tables.field_service_orders.find(row=>row.id===id);saved.evidence=[{type:'REFERENCE',reference:'existing record'}];
  const dispatched=await invoke(router,'patch','/:capability/records/:id/outcome',{status:'DISPATCHED',outcome:'',evidence:[]},{capability,id});
  assert.equal(dispatched.statusCode,200,JSON.stringify(dispatched.body));assert.equal(dispatched.body.record.status,'DISPATCHED');assert.deepEqual(dispatched.body.record.evidence,[{type:'REFERENCE',reference:'existing record'}]);
});
