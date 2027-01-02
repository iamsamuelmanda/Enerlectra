import { fitEllieContext } from '../enerlectra-core/src/ai/ellie.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {NATIVE_RECORD_DOMAINS} from '../server/src/services/nativeRecordDomains.ts';
import {loadNativeOperationalEvidence,scopeNativeEvidence} from '../server/src/platform/intelligence/native-operational-evidence.ts';
import {buildCanonicalEllieContext} from '../server/src/platform/intelligence/ellie-context-builder.ts';
import {validateInferenceAgainstContext} from '../server/src/routes/ellie.ts';
const keys=[...Object.keys(NATIVE_RECORD_DOMAINS),'COLLECTIONS'];
const permissions=['customer.read','site.read','asset.read','situation.read','work.read','organization.manage','payments.manage'];
const org='organisation-a';
function database(){
 const rows={};
 for(const [key,definition] of Object.entries(NATIVE_RECORD_DOMAINS))rows[definition.table]=[{id:key+'-record',organization_id:org,title:key+' work',status:'OPEN',created_at:'2026-12-01T10:00:00Z',updated_at:'2026-12-02T10:00:00Z',due_at:null,owner_id:'owner',customer_id:'customer-private',site_id:'site-visible',asset_id:'asset-visible',transaction_amount:0.29,settlement_amount:0.29,currency:'ZMW',details:{privateSecret:'never include this raw object'}}];
 rows.collection_obligations=[{id:'obligation',organization_id:org,description:'Service payment',status:'PARTIALLY_PAID',amount_due:0.30,amount_allocated:0.01,currency:'ZMW',customer_id:'customer-private',updated_at:'2026-12-02T10:00:00Z'}];
 rows.asset_commissioning_records=[{id:'handover',organization_id:org,asset_id:'asset-visible',commissioning_run_id:'COMMISSIONING-record',acceptance_id:'acceptance',recorded_at:'2026-12-01T10:00:00Z',run:{status:'ACCEPTED',title:'Accepted checks',site_id:'site-visible'},equipment:{asset_type:'Inverter',serial_number:'INV-001',status:'RETIRED',site_id:'site-visible'},corrections:[{action:'WITHDRAW',revision:1,reason:'Wrong serial number selected',recorded_at:'2026-12-02T10:00:00Z'}]}];
 const db={rows,queries:[],errors:{}};
 db.from=table=>{
  const query={table,filters:[],maximum:Infinity,select(){return this;},eq(key,value){this.filters.push([key,value]);return this;},in(key,values){this.filters.push([key,values]);return this;},order(){return this;},lt(key,value){this.before=[key,value];return this;},not(){return this;},limit(value,options){if(!options)this.maximum=value;return this;},then(resolve,reject){const all=(db.rows[table]??[]).filter(row=>this.filters.every(([key,value])=>Array.isArray(value)?value.includes(row[key]):row[key]===value)&&(!this.before||row[this.before[0]]&&row[this.before[0]]<this.before[1]));return Promise.resolve({data:all.slice(0,this.maximum),count:all.length,error:db.errors[table]??null}).then(resolve,reject);}};
  db.queries.push(query);return query;
 };
 return db;
}
function tenant(allowed=permissions,enabled=keys){return {actorId:'owner',organizationId:org,permissions:allowed,operatingContext:{capabilities:enabled,profileId:'profile',profileConfiguration:{},capabilityConfiguration:{},policies:{}}};}
function context(digest,allowed=permissions,enabled=keys){return buildCanonicalEllieContext(tenant(allowed,enabled),{},[],undefined,{availableResourceTypes:[],recentEvidence:[],nativeEvidence:digest.evidence,nativeCoverage:digest.coverage});}

test('all fourteen domain states and equipment acceptance come from tenant-filtered owning records',async()=>{
 const db=database();db.rows.commissioning_runs.push({...db.rows.commissioning_runs[0],id:'foreign-run',organization_id:'organisation-b'});
 const result=await loadNativeOperationalEvidence(db,org,permissions,keys);
 assert.equal(result.evidence.length,15);assert.equal(result.coverage.length,16);assert.ok(result.coverage.every(item=>item.visibility==='VISIBLE'&&item.totalRecords===(item.sourceKey==='CONTRACT_PAYMENT_TERMS'?0:1)));
 assert.ok(db.queries.every(query=>query.filters.some(([key,value])=>key==='organization_id'&&value===org)));
 assert.ok(!JSON.stringify(result).includes('privateSecret'));assert.ok(!JSON.stringify(result).includes('foreign-run'));
 const payment=result.evidence.find(item=>item.metadata.sourceKey==='PAYMENT_RECONCILIATION');assert.equal(payment.metadata.transactionAmount,'0.29');
 const debt=result.evidence.find(item=>item.metadata.sourceKey==='COLLECTIONS');assert.equal(debt.metadata.amountDue,'0.3');assert.equal(debt.metadata.amountAllocated,'0.01');
 const handover=result.evidence.find(item=>item.type==='NATIVE_EQUIPMENT_ACCEPTANCE_STATE');
 assert.equal(handover.metadata.runStatus,'ACCEPTED');assert.equal(handover.metadata.linkStatus,'WITHDRAWN');assert.equal(handover.metadata.equipment.status,'RETIRED');assert.equal(handover.metadata.equipment.serialNumber,'INV-001');assert.match(handover.summary,/removed/);
 assert.ok(result.evidence.every(item=>item.provenance.notAnExecutionReceipt===true));
});

test('disabled and restricted domains are not queried or misrepresented as empty',async()=>{
 const disabled=database();const none=await loadNativeOperationalEvidence(disabled,org,permissions,[]);
 assert.equal(disabled.queries.length,0);assert.ok(none.coverage.every(item=>item.visibility==='NOT_ENABLED'&&item.totalRecords===null));
 const limited=database();const result=await loadNativeOperationalEvidence(limited,org,['site.read'],['COMMISSIONING','COLLECTIONS','CUSTOMER_SUPPORT']);
 assert.deepEqual(limited.queries.map(item=>item.table),['commissioning_runs']);
 assert.equal(result.evidence.length,1);assert.equal(result.coverage.find(item=>item.sourceKey==='COLLECTIONS').visibility,'RESTRICTED');assert.equal(result.coverage.find(item=>item.sourceKey==='COMMISSIONING_EQUIPMENT').totalRecords,null);
 const scoped=context(result,['site.read'],['COMMISSIONING','COLLECTIONS','CUSTOMER_SUPPORT']);
 assert.equal(scoped.evidence.length,1,'site evidence does not require unrelated Work read access');
});

test('a failed source is unknown while other permitted native records remain available',async()=>{
 const db=database();db.errors.customer_support_cases={message:'Unavailable database detail'};
 const result=await loadNativeOperationalEvidence(db,org,permissions,keys);
 assert.equal(result.evidence.some(item=>item.metadata.sourceKey==='CUSTOMER_SUPPORT'),false);
 assert.equal(result.coverage.find(item=>item.sourceKey==='CUSTOMER_SUPPORT').visibility,'UNAVAILABLE');
 assert.equal(result.coverage.find(item=>item.sourceKey==='CUSTOMER_SUPPORT').totalRecords,null);
 assert.equal(result.evidence.length,14);assert.ok(!JSON.stringify(result).includes('Unavailable database detail'));
 assert.ok(context(result).organizationalIntelligence.knownUnknowns.some(text=>text.includes('customer support records could not be loaded')));
});

test('current-state samples disclose their bounds and exact total rather than implying full history',async()=>{
 const db=database();const row=db.rows.commissioning_runs[0];db.rows.commissioning_runs=Array.from({length:25},(_,index)=>({...row,id:'run-'+index}));
 const result=await loadNativeOperationalEvidence(db,org,permissions,keys);
 const coverage=result.coverage.find(item=>item.sourceKey==='COMMISSIONING');
 assert.equal(coverage.totalRecords,25);assert.equal(coverage.sampledRecords,10);assert.equal(coverage.truncated,true);
 assert.ok(context(result).organizationalIntelligence.knownUnknowns.some(text=>text.includes('latest 10 commissioning records')));
});

test('canonical context rechecks organisation, source, identity, permissions and linked-resource redaction',async()=>{
 const result=await loadNativeOperationalEvidence(database(),org,permissions,keys);
 const item=result.evidence.find(row=>row.metadata.sourceKey==='INSTALLATION');
 const candidates=[item,{...item,id:'forged'},{...item,metadata:{...item.metadata,organizationId:'organisation-b'}},{...item,metadata:{...item.metadata,sourceKey:'NOT_A_DOMAIN'}}];
 const scoped=scopeNativeEvidence(candidates,org,['site.read'],['INSTALLATION']);
 assert.equal(scoped.length,1);assert.equal(scoped[0].resourceId,'site-visible');assert.equal(scoped[0].metadata.customerId,undefined);assert.equal(scoped[0].metadata.assetId,undefined);
 const revoked=context(result,['site.read'],['INSTALLATION']);
 assert.deepEqual(revoked.evidence.map(row=>row.id),[item.id]);
 const financial=revoked.organizationalIntelligence.evidenceCoverage.nativeSources.find(row=>row.sourceKey==='COLLECTIONS');assert.equal(financial.totalRecords,null);
});

test('native identifiers can ground reasoning but cannot invent evidence or an operational execution',async()=>{
 const result=await loadNativeOperationalEvidence(database(),org,permissions,keys);const canonical=context(result);const evidence=canonical.evidence.find(item=>item.metadata?.sourceKey==='COMMISSIONING_EQUIPMENT');
 const inference={summary:'The acceptance link was withdrawn.',rationale:'The current recorded link state is withdrawn; the commissioning run remains accepted.',recommendationType:'REVIEW',confidence:0.9,evidenceUsed:[evidence.id],targetResourceIds:[evidence.resourceId]};
 assert.doesNotThrow(()=>validateInferenceAgainstContext(inference,canonical));
 assert.throws(()=>validateInferenceAgainstContext({...inference,evidenceUsed:['invented-native-evidence']},canonical),/EVIDENCE_REFERENCE_INVALID/);
 assert.equal(evidence.provenance.notAnExecutionReceipt,true);
});

test('contract payment terms use the shared evidence boundary and keep financial data restricted',async()=>{
 const db=database();db.rows.contract_payment_terms=[{id:'term-1',organization_id:org,contract_id:'contract-1',title:'Final instalment',amount_due:25.5,currency:'ZMW',status:'AGREED',collection_obligation_id:'debt-1'}];
 const full=await loadNativeOperationalEvidence(db,org,permissions,keys);const term=full.evidence.find(e=>e.metadata.sourceKey==='CONTRACT_PAYMENT_TERMS');assert.equal(term.metadata.amountDue,'25.5');assert.equal(term.metadata.collectionObligationId,'debt-1');assert.equal(term.provenance.notAnExecutionReceipt,true);
 assert.equal(scopeNativeEvidence([term],org,['customer.read'],['CONTRACT_MANAGEMENT']).length,0);
 const contractOnly=scopeNativeEvidence([term],org,['organization.manage','payments.manage'],['CONTRACT_MANAGEMENT']);assert.equal(contractOnly[0].metadata.collectionObligationId,undefined);
 assert.equal(scopeNativeEvidence([term],org,permissions,[]).length,0);
});


test('Ellie distinguishes linked Work from contract fulfilment and revokes Work details at the shared boundary',async()=>{
 const db=database(),action='11111111-1111-4111-8111-111111111111',work='22222222-2222-4222-8222-222222222222';
 db.rows.contracts[0].obligations=[{id:action,title:'Agreed review',status:'OPEN',ownerId:'owner',dueAt:'2026-12-01'}];
 db.rows.contract_action_work_links=[{organization_id:org,contract_id:'CONTRACT_MANAGEMENT-record',action_id:action,work:{id:work,status:'COMPLETED',due_at:'2026-12-01T00:00:00Z',completed_at:'2026-12-02T12:00:00Z'}}];
 const result=await loadNativeOperationalEvidence(db,org,permissions,keys),contract=result.evidence.find(e=>e.metadata.sourceKey==='CONTRACT_MANAGEMENT');
 assert.equal(contract.metadata.actions[0].status,'OPEN');assert.equal(contract.metadata.actions[0].work.status,'COMPLETED');assert.equal(contract.metadata.actions[0].work.dueAt,'2026-12-01T00:00:00Z');
 const limited=scopeNativeEvidence([contract],org,['customer.read'],['CONTRACT_MANAGEMENT']);assert.equal(limited[0].metadata.actions[0].work,undefined);
 assert.equal(scopeNativeEvidence([contract],org,permissions,[]).length,0);assert.equal(scopeNativeEvidence([contract],'foreign',permissions,keys).length,0);
 assert.equal(contract.provenance.notAnExecutionReceipt,true);
});


test('case visits use the shared native context and cannot become case resolution or bypass Field Service access',async()=>{
 const db=database(),id='33333333-3333-4333-8333-333333333333';
 db.rows.service_case_field_visits=[{organization_id:org,source_capability:'CUSTOMER_SUPPORT',source_record_id:'CUSTOMER_SUPPORT-record',visit:{id,status:'COMPLETED',outcome:'Technician recorded an inspection result',scheduled_start:'2026-12-03T12:00:00Z'}}];
 const result=await loadNativeOperationalEvidence(db,org,permissions,keys),source=result.evidence.find(item=>item.metadata.sourceKey==='CUSTOMER_SUPPORT');
 assert.equal(source.metadata.status,'OPEN');assert.equal(source.metadata.relatedVisits[0].status,'COMPLETED');assert.equal(source.metadata.visitSampleComplete,false);assert.equal(source.provenance.notAnExecutionReceipt,true);
 const disabled=scopeNativeEvidence([source],org,permissions,['CUSTOMER_SUPPORT']);assert.equal(disabled[0].metadata.relatedVisits,undefined);
 const limited=scopeNativeEvidence([source],org,['customer.read'],['CUSTOMER_SUPPORT','FIELD_SERVICE']);assert.equal(limited[0].metadata.relatedVisits,undefined);
});

test('Field Service reports remain attributed human evidence through repeated canonical scoping',async()=>{
 const db=database(),id='44444444-4444-4444-8444-444444444444';
 db.rows.field_service_orders[0].latest_completion_report_id=id;db.rows.field_service_orders[0].completion_report_id=id;
 db.rows.field_service_completion_reports=[{id,organization_id:org,field_service_order_id:'FIELD_SERVICE-record',revision:2,created_at:'2026-12-03T05:00:00Z',recorded_by_actor_id:'manager',performed_by_actor_id:'technician',recording_basis:'REPORTED_TO_MANAGER',body:{workSummary:'A manager recorded the technician inspection.',materialsDisposition:'RECORDED',materials:Array.from({length:7},(_,i)=>({description:'Seal '+i,quantity:1.125,unit:'piece',reference:'Private supplier reference'})),acknowledgement:{status:'UNAVAILABLE',note:'Representative was absent.',personName:'Private name',reference:'Private confirmation'},privateSecret:'never expose'}}];
 const result=await loadNativeOperationalEvidence(db,org,permissions,keys),field=result.evidence.find(row=>row.metadata.sourceKey==='FIELD_SERVICE');
 assert.equal(field.metadata.serviceReport.customerResponse,'UNAVAILABLE');assert.equal(field.metadata.serviceReport.materials.length,5);assert.equal(field.metadata.serviceReport.materialsCount,7);assert.equal(field.metadata.serviceReport.recordingBasis,'REPORTED_TO_MANAGER');assert.equal(field.metadata.completedReportId,id);
 const rescoped=scopeNativeEvidence([field],org,permissions,keys)[0];assert.deepEqual(rescoped.metadata.serviceReport,field.metadata.serviceReport);
 assert.ok(!JSON.stringify(field).includes('Private'));assert.ok(!JSON.stringify(field).includes('privateSecret'));assert.equal(field.provenance.notAnExecutionReceipt,true);
 assert.equal(scopeNativeEvidence([field],org,['customer.read'],keys).length,0);assert.equal(scopeNativeEvidence([field],org,permissions,[]).length,0);assert.equal(scopeNativeEvidence([field],'other-org',permissions,keys).length,0);
 assert.ok(db.queries.filter(query=>query.table==='field_service_completion_reports').every(query=>query.filters.some(([key,value])=>key==='organization_id'&&value===org)));
 const failed=database();failed.rows.field_service_orders[0].latest_completion_report_id=id;failed.errors.field_service_completion_reports={message:'unavailable'};
 const unavailable=await loadNativeOperationalEvidence(failed,org,permissions,keys);assert.equal(unavailable.coverage.find(row=>row.sourceKey==='FIELD_SERVICE').visibility,'UNAVAILABLE');
});

test('maintenance evidence preserves overdue occurrence dates and separates task completion from plan closure',async()=>{
 const db=database(),id='55555555-5555-4555-8555-555555555555';db.rows.maintenance_plans[0].status='ACTIVE';
 db.rows.maintenance_work_occurrences=[{organization_id:org,maintenance_plan_id:'MAINTENANCE-record',scheduled_for:'2026-01-01T10:15:00.123456+00:00',adopted_legacy:false,work:{id,status:'COMPLETED',due_at:'2026-01-01T10:15:00.123456+00:00',completed_at:'2026-12-03T06:00:00Z',assigned_actor_id:'66666666-6666-4666-8666-666666666666'}}];
 const result=await loadNativeOperationalEvidence(db,org,permissions,keys),source=result.evidence.find(item=>item.metadata.sourceKey==='MAINTENANCE');assert.equal(source.metadata.status,'ACTIVE');assert.equal(source.metadata.maintenanceWork[0].status,'COMPLETED');assert.equal(source.metadata.maintenanceWork[0].scheduledFor,'2026-01-01T10:15:00.123456+00:00');assert.equal(source.metadata.maintenanceWorkSampleComplete,false);assert.equal(source.provenance.notAnExecutionReceipt,true);
 assert.deepEqual(scopeNativeEvidence([source],org,permissions,keys)[0].metadata.maintenanceWork,source.metadata.maintenanceWork);
 assert.equal(scopeNativeEvidence([source],org,['site.read'],keys)[0].metadata.maintenanceWork,undefined);assert.equal(scopeNativeEvidence([source],org,permissions,[]).length,0);assert.equal(scopeNativeEvidence([source],'other',permissions,keys).length,0);
 assert.ok(db.queries.filter(query=>query.table==='maintenance_work_occurrences').every(query=>query.filters.some(([key,value])=>key==='organization_id'&&value===org)));
});

test('Ellie keeps the visit assignee separate from case owner, customer and the person recording the result',async()=>{
 const db=database(),visit='47a36d58-b59a-4740-89e9-a1ba72224a87',assignee='2ca9f021-7261-427d-9ac4-c379779400a6';
 const owner='66b92687-0d71-4267-9c2c-977a9df17267',reporter='1a7197e0-7342-4040-8eba-ef84fa444594';
 Object.assign(db.rows.field_service_orders[0],{id:visit,assigned_to:assignee,owner_id:owner,status:'DISPATCHED',last_actor_id:reporter});
 db.rows.service_case_field_visits=[{organization_id:org,source_capability:'CUSTOMER_SUPPORT',source_record_id:'CUSTOMER_SUPPORT-record',visit:{id:visit,status:'DISPATCHED',assigned_to:assignee}}];
 const result=await loadNativeOperationalEvidence(db,org,permissions,keys);
 const native=result.evidence.find(e=>e.metadata.sourceKey==='FIELD_SERVICE'),support=result.evidence.find(e=>e.metadata.sourceKey==='CUSTOMER_SUPPORT');
 assert.equal(native.metadata.assignedActorId,assignee);
 assert.equal(native.metadata.ownerActorId,owner);
 assert.equal(native.metadata.customerId,'customer-private');
 assert.equal(support.metadata.relatedVisits[0].assignedActorId,assignee);
 assert.match(native.metadata.assignmentInterpretation,/not evidence of sign-in, business relationship, permission, or completion/);
 assert.equal(native.provenance.notAnExecutionReceipt,true);
 assert.ok(!JSON.stringify(native).includes(reporter));
 const noWork=permissions.filter(key=>key!=='work.read');
 const restricted=scopeNativeEvidence(result.evidence,org,noWork,keys);
 assert.equal(restricted.find(e=>e.metadata.sourceKey==='FIELD_SERVICE').metadata.assignedActorId,undefined);
 assert.equal(restricted.find(e=>e.metadata.sourceKey==='CUSTOMER_SUPPORT').metadata.relatedVisits[0].assignedActorId,undefined);
 db.rows.field_service_orders[0].assigned_to=null;
 const unassigned=await loadNativeOperationalEvidence(db,org,permissions,keys);
 assert.equal(unassigned.evidence.find(e=>e.metadata.sourceKey==='FIELD_SERVICE').metadata.assignedActorId,null);
});

test('Ellie relearns field handoffs from exact report-backed history but defers to a changed assignment',async()=>{
 const db=database();
 const ident=(n)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
 const site=ident(1),asset=ident(2),otherAsset=ident(3),original=ident(4),replacement=ident(5);
 const at=new Date().toISOString();
 const lane=(n,{organizationId=org,assetId=asset,actor=original,status='COMPLETED',report=true,stale=false}={})=>{
  const visitId=ident(n),reportId=ident(n+50);
  if(report) (db.rows.field_service_completion_reports??=[]).push({
   id:reportId,organization_id:organizationId,field_service_order_id:visitId,revision:1,
   performed_by_actor_id:actor,recorded_by_actor_id:replacement,
   created_at:stale?'2025-03-01T12:00:00Z':at,body:{workSummary:'Observed visit record',acknowledgement:{status:'UNAVAILABLE'}},
  });
  return {id:visitId,status,organization_id:organizationId,site_id:site,asset_id:assetId,assigned_to:actor,
   latest_completion_report_id:report?reportId:null,completion_report_id:report?reportId:null,updated_at:at};
 };
 db.rows.field_service_orders=[
  lane(10),lane(11),lane(12,{status:'DISPATCHED',report:false}),lane(13,{assetId:otherAsset}),
  lane(14,{organizationId:'other-business'}),lane(15,{report:false}),lane(16,{stale:true}),
 ];
 const access=[...permissions,'recommendation.read'];
 const snapshot=async()=>context(await loadNativeOperationalEvidence(db,org,access,keys),access,keys);
 const first=(await snapshot()).handoffLearning;
 assert.equal(first.length,1);
 assert.equal(first[0].comparison,'REPEATED_OBSERVATION');
 assert.deepEqual(first[0].observations.map(row=>row.reportId),[ident(60),ident(61)]);
 assert.ok(first[0].observations.every(row=>row.performedByActorId===original));
 db.rows.field_service_orders[2].assigned_to=replacement;
 const changed=await snapshot();
 assert.equal(changed.handoffLearning[0].comparison,'CURRENT_ASSIGNMENT_DIFFERS');
 assert.equal(changed.handoffLearning[0].currentAssignedActorId,replacement);
 assert.equal(changed.permissions.includes('work.assign'),false,'the latest assignment and learning do not add permissions');
 db.rows.field_service_orders[2].assigned_to=null;
 db.rows.field_service_orders[1].assigned_to=replacement;
 db.rows.field_service_completion_reports.find(r=>r.id===ident(61)).performed_by_actor_id=replacement;
 const varied=(await snapshot()).handoffLearning[0];
 assert.equal(varied.comparison,'VARIED_HISTORY');
 assert.equal(varied.currentAssignedActorId,null);
 const noAssets=access.filter(k=>k!=='asset.read');
 const redacted=context(await loadNativeOperationalEvidence(db,org,noAssets,keys),noAssets,keys);
 assert.deepEqual(redacted.handoffLearning,[]);
 db.rows.field_service_orders[1].completion_report_id=ident(99); // evidence no longer matches the authoritative latest link
 assert.equal((await snapshot()).handoffLearning[0].comparison,'ONE_OBSERVATION');
});

test('later native work recalls only the latest exact commissioning correction',async()=>{
 const db=database(), ident=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
 const site=ident(1),asset=ident(2),link=ident(3),acceptance=ident(4);
 const record=db.rows.asset_commissioning_records[0],baseVisit=db.rows.field_service_orders[0];
 Object.assign(record,{id:link,asset_id:asset,commissioning_run_id:ident(5),acceptance_id:acceptance});
 record.run.site_id=site;
 db.rows.field_service_orders=[{...baseVisit,id:ident(8),site_id:site,asset_id:asset},
  {...baseVisit,id:ident(9),site_id:site,asset_id:ident(30)},
  {...baseVisit,id:ident(10),site_id:ident(31),asset_id:asset},
  {...baseVisit,id:ident(11),organization_id:'other-business',site_id:site,asset_id:asset}];
 const access=[...permissions,'recommendation.read'];
 const snap=async (allowed=access,enabled=keys)=>context(await loadNativeOperationalEvidence(db,org,allowed,enabled),allowed,enabled);
 record.corrections[0]={...record.corrections[0],id:ident(6),action:'WITHDRAW'};
 const gone=(await snap()).nativeCorrections;
 assert.equal(gone.length,1);
 assert.deepEqual([gone[0].sourceEvidenceId,gone[0].targetEvidenceId,gone[0].correctionId,gone[0].acceptanceId,gone[0].disposition],
  ['native:COMMISSIONING_EQUIPMENT:'+link,'native:FIELD_SERVICE:'+ident(8),ident(6),acceptance,'WITHDRAWN']);
 record.corrections[0]={...record.corrections[0],id:ident(7),action:'RESTORE',revision:2};
 const latest=(await snap()).nativeCorrections;
 assert.equal(latest.length,1);assert.equal(latest[0].disposition,'RESTORED');assert.equal(latest[0].correctionId,ident(7));
 assert.match(latest[0].interpretation,/does not change.*permission to act/);
 assert.deepEqual((await snap(access.filter(key=>key!=='asset.read'))).nativeCorrections,[]);
 assert.deepEqual((await snap(access,keys.filter(key=>key!=='COMMISSIONING'))).nativeCorrections,[]);
 assert.deepEqual((await snap(access,keys.filter(key=>key!=='FIELD_SERVICE'))).nativeCorrections,[]);
 record.corrections[0].id='not-a-source-id';
 assert.deepEqual((await snap()).nativeCorrections,[]);
 // All matching links in the bounded source sample survive, including the fourth.
 record.corrections[0].id=ident(7);
 db.rows.asset_commissioning_records=[record,...[1,2,3].map(n=>({
  ...record,id:ident(40+n),acceptance_id:ident(50+n),commissioning_run_id:ident(60+n),
  corrections:[{...record.corrections[0],id:ident(70+n),revision:n+2}],
 }))];
 const all=(await snap()).nativeCorrections;
 assert.equal(all.length,4);
 assert.deepEqual(all.map(item=>item.correctionId).sort(),[ident(7),ident(71),ident(72),ident(73)].sort());

});


test('Monitoring uses its own current state and quotes only the applicable Home workflow guidance', async () => {
 const db=database();
 const alert=db.rows.monitoring_alerts[0];
 alert.owner_id=null;
 const routing=['situation.read','work.assign','work.execute'];
 const digest=await loadNativeOperationalEvidence(db,org,routing,['MONITORING'],'owner');
 const native=digest.evidence[0];
 assert.equal(native.metadata.nextStep,'Assign this alert to someone who can investigate it.');
 assert.match(native.metadata.alertInterpretation,/Completion of a separate follow-up does not close/);
 const recomputed=scopeNativeEvidence([{...native,metadata:{...native.metadata,nextStep:'Forged policy'}}],org,['situation.read'],['MONITORING'],'owner')[0];
 assert.match(recomputed.metadata.nextStep,/Ask an authorised team member/);
 alert.owner_id='owner';alert.status='INVESTIGATING';
 const own=await loadNativeOperationalEvidence(db,org,['situation.read','work.execute'],['MONITORING'],'owner');
 assert.equal(own.evidence[0].metadata.nextStep,'Record what you find and resolve the alert when the evidence supports it.');
 alert.status='RESOLVED';
 const resolved=await loadNativeOperationalEvidence(db,org,routing,['MONITORING'],'owner');
 assert.equal(resolved.evidence[0].metadata.nextStep,null);
 assert.equal(resolved.evidence[0].metadata.alertWorkflowClosed,true);
 assert.equal(resolved.evidence[0].metadata.serviceRestorationVerified,false);
 assert.match(resolved.evidence[0].metadata.alertInterpretation,/does not verify service restoration/);
 for (const hints of [{providerRecoveryTime:'2026-12-11T00:00:00Z',deviceOnline:false},{lastReadingAt:'2025-01-01T00:00:00Z'},{lastReadingAt:null},{}]) {
   const item=resolved.evidence[0];
   const scoped=scopeNativeEvidence([{...item,metadata:{...item.metadata,...hints,serviceRestorationVerified:true}}],org,routing,['MONITORING'],'owner')[0];
   assert.equal(scoped.metadata.serviceRestorationVerified,false);
   assert.equal(scoped.metadata.alertWorkflowClosed,true);
 }
});

test('an overdue record older than the newest ten still reaches Ellie, and a failed second read keeps the recent ones',async()=>{
 const cases=Array.from({length:12},(_,index)=>({...database().rows.customer_support_cases[0],id:'case-'+index,status:'OPEN'}));
 const old={...cases[0],id:'old-overdue',title:'Paid, no token yet',due_at:'2026-12-16T00:00:00Z'};
 function overdueDatabase(error=null){
  const calls=[];
  return {calls,from(){
   const call={overdue:false,filters:{},select(){return this;},in(){return this;},order(){return this;},limit(){return this;},eq(key,value){this.filters[key]=value;return this;},
    lt(key){assert.equal(key,'due_at');this.overdue=true;return this;},not(key,operator,value){this.settled=[key,operator,value];return this;},
    then(resolve,reject){return Promise.resolve(this.overdue?{data:error?null:[old],error}:{data:cases.slice(0,10),count:13,error:null}).then(resolve,reject);}};
   calls.push(call);return call;
  }};
 }
 const db=overdueDatabase();
 const result=await loadNativeOperationalEvidence(db,org,['customer.read'],['CUSTOMER_SUPPORT']);
 assert.equal(result.evidence[0].metadata.recordId,'old-overdue');
 assert.equal(result.evidence.length,10);
 const second=db.calls.find(call=>call.overdue);
 assert.equal(second.filters.organization_id,org);
 assert.deepEqual(second.settled.slice(0,2),['status','in']);assert.match(second.settled[2],/CLOSED/);assert.doesNotMatch(second.settled[2],/OPEN|IN_PROGRESS/);
 const failed=await loadNativeOperationalEvidence(overdueDatabase({message:'unavailable'}),org,['customer.read'],['CUSTOMER_SUPPORT']);
 assert.equal(failed.evidence.length,10);assert.ok(failed.coverage.some(item=>item.sourceKey==='CUSTOMER_SUPPORT'&&item.visibility==='VISIBLE'));
});

test('an overdue record survives when the context is shortened for a small model window',async()=>{
 const db=database();
 for(const definition of Object.values(NATIVE_RECORD_DOMAINS)){
  const row=db.rows[definition.table][0];
  db.rows[definition.table]=Array.from({length:10},(_,index)=>({...row,id:row.id+'-'+index}));
 }
 Object.assign(db.rows.customer_support_cases[1],{title:'Paid, no token yet',due_at:'2026-12-16T00:00:00Z'});
 Object.assign(db.rows.customer_support_cases[2],{status:'CLOSED',due_at:'2026-12-10T00:00:00Z'});
 const result=await loadNativeOperationalEvidence(db,org,permissions,keys);
 const full=JSON.stringify(context(result));
 assert.ok(full.length>50000,'the case being tested is a context that has to be shortened');
 const fitted=JSON.parse(fitEllieContext(full,50000)).operationalDigest.nativeEvidence;
 assert.ok(fitted.length<result.evidence.length);
 assert.equal(fitted[0].metadata.recordId,'CUSTOMER_SUPPORT-record-1');
 assert.ok(new Set(fitted.map(item=>item.metadata.sourceKey)).size>=Math.min(fitted.length-1,14),'the other work areas are still represented');
 assert.equal(result.evidence.filter(item=>item.metadata.status==='CLOSED').length,1);
 assert.notEqual(result.evidence[1].metadata.status,'CLOSED','a settled record is not treated as overdue');
 const {overdueNow}=JSON.parse(fitEllieContext(full,50000));
 assert.equal(full.indexOf('"overdueNow"'),1,'the list comes before everything else');
 assert.equal(overdueNow.today,new Date().toISOString().slice(0,10));
 const support=overdueNow.records.filter(item=>item.area==='customer support');
 assert.deepEqual(support.map(item=>[item.record,item.id]),[['Paid, no token yet (open)','native:CUSTOMER_SUPPORT:CUSTOMER_SUPPORT-record-1']]);
 assert.ok(support[0].daysOverdue>=13);
});

test('the overdue list names unfinished late work, keeps to permitted areas and says how many it left out',async()=>{
 const past='2026-12-01T00:00:00Z',items=[{id:'late',status:'IN_PROGRESS',title:'Battery check',due_at:past},{id:'done',status:'COMPLETED',title:'Done late',due_at:past},{id:'open',status:'OPEN',title:'No date'}];
 const build=(allowed,rows)=>buildCanonicalEllieContext(tenant(allowed),{workItems:rows},[],undefined,{availableResourceTypes:[],recentEvidence:[],nativeEvidence:[],nativeCoverage:[]}).overdueNow;
 assert.deepEqual(build(permissions,items).records.map(item=>[item.area,item.record]),[['work','Battery check']]);
 assert.deepEqual(build(['site.read'],items).records,[]);
 const many=build(permissions,Array.from({length:20},(_,index)=>({...items[0],id:'late-'+index})));
 assert.equal(many.records.length,15);assert.equal(many.notListed,5);
 const db=database();db.rows.customer_support_cases[0].due_at=past;
 const digest=await loadNativeOperationalEvidence(db,org,permissions,keys);
 assert.equal(context(digest).overdueNow.records.length,1);
 assert.deepEqual(context(digest,['site.read']).overdueNow.records,[]);
});
