import test from 'node:test';
import assert from 'node:assert/strict';
import {validateVisitCompletionReport} from '../server/src/services/fieldServiceReports.ts';
const report=()=>({workSummary:'Inspected and repaired the reported equipment fault.',materialsDisposition:'RECORDED',materials:[{description:'Replacement seal',quantity:1.25,unit:'metres',reference:'Service stock reference'}],acknowledgement:{status:'CONFIRMED',personName:'Customer representative',reference:'Signed service note'},evidence:[{type:'SERVICE_NOTE',reference:'Service report document'}]});
test('report records materials and an attributed customer confirmation without accepting actor identity or execution claims',()=>{
 const result=validateVisitCompletionReport(report());assert.equal(result.valid,true);assert.equal(result.report.materials[0].quantity,1.25);assert.equal(result.report.acknowledgement.note,null);
 for(const extra of [{actorId:'somebody'},{recordedBy:'somebody'},{performedBy:'somebody'},{status:'COMPLETED'},{inventoryDeducted:true}])assert.equal(validateVisitCompletionReport({...report(),...extra}).valid,false);
});
test('no materials is an explicit statement and inconsistent material dispositions fail',()=>{
 assert.equal(validateVisitCompletionReport({...report(),materialsDisposition:'NONE_USED',materials:[]}).valid,true);
 assert.equal(validateVisitCompletionReport({...report(),materialsDisposition:'NONE_USED'}).code,'VISIT_REPORT_MATERIALS_REQUIRED');
 assert.equal(validateVisitCompletionReport({...report(),materials:[]}).code,'VISIT_REPORT_MATERIALS_REQUIRED');
});
test('quantities are finite positive numbers within the domain range and precision',()=>{
 for(const quantity of [0,-1,NaN,Infinity,1.0001,1e9,'1',null])assert.equal(validateVisitCompletionReport({...report(),materials:[{description:'Seal',quantity,unit:'metres'}]}).valid,false,String(quantity));
 assert.equal(validateVisitCompletionReport({...report(),materials:[{description:'Seal',quantity:0.001,unit:'metres'}]}).valid,true);
});
test('a confirmation requires a named person and reference; other responses preserve uncertainty with a note',()=>{
 for(const acknowledgement of [{status:'CONFIRMED',reference:'Document'},{status:'CONFIRMED',personName:'Customer'}])assert.equal(validateVisitCompletionReport({...report(),acknowledgement}).code,'VISIT_REPORT_CONFIRMATION_EVIDENCE_REQUIRED');
 for(const status of ['DECLINED','UNAVAILABLE','NOT_APPLICABLE']){
  assert.equal(validateVisitCompletionReport({...report(),acknowledgement:{status}}).code,'VISIT_REPORT_RESPONSE_NOTE_REQUIRED');
  const result=validateVisitCompletionReport({...report(),acknowledgement:{status,note:'No customer representative was available during the visit.'}});assert.equal(result.valid,true);assert.equal(result.report.acknowledgement.status,status);assert.equal(result.report.acknowledgement.personName,null);
 }
});
test('bounded, distinct evidence and human-readable report content are required',()=>{
 assert.equal(validateVisitCompletionReport({...report(),workSummary:'done'}).code,'VISIT_REPORT_SUMMARY_REQUIRED');
 assert.equal(validateVisitCompletionReport({...report(),evidence:[]}).code,'VISIT_REPORT_EVIDENCE_REQUIRED');
 assert.equal(validateVisitCompletionReport({...report(),evidence:Array(11).fill(report().evidence[0])}).code,'VISIT_REPORT_EVIDENCE_REQUIRED');
 assert.equal(validateVisitCompletionReport({...report(),evidence:[...report().evidence,...report().evidence]}).code,'VISIT_REPORT_EVIDENCE_INVALID');
 assert.equal(validateVisitCompletionReport({...report(),materials:Array(51).fill(report().materials[0])}).code,'VISIT_REPORT_MATERIALS_INVALID');
 assert.equal(validateVisitCompletionReport({...report(),materials:[{...report().materials[0],stockBalance:99}]}).code,'VISIT_REPORT_MATERIAL_INVALID');
});


test('non-string dispositions and acknowledgement states are rejected without coercion or exceptions',()=>{
 const invalid={toString:4,valueOf:3};
 assert.equal(validateVisitCompletionReport({...report(),materialsDisposition:invalid}).valid,false);
 assert.equal(validateVisitCompletionReport({...report(),acknowledgement:{status:invalid}}).valid,false);
});
