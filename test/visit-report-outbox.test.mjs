import test from 'node:test';
import assert from 'node:assert/strict';
import {flushVisitReports,queueVisitReport,queuedVisitReports} from '../client/src/lib/visit-report-outbox.ts';

const memory=()=>{const data=new Map();return {getItem:key=>data.has(key)?data.get(key):null,setItem:(key,value)=>data.set(key,String(value))};};
const body={workSummary:'Replaced the fuse and tested the inverter',materialsDisposition:'NONE_USED',materials:[],acknowledgement:{status:'NOT_AVAILABLE',personName:null,reference:null,note:'Nobody home'},evidence:[{type:'VISIT_EVIDENCE',reference:'photo 1'}]};

test('a queued report is kept per business and visit, once per id',()=>{
 const store=memory();
 assert.ok(queueVisitReport({organizationId:'a',visitId:'v1',id:'r1',body},store));
 assert.ok(queueVisitReport({organizationId:'a',visitId:'v1',id:'r1',body},store));
 queueVisitReport({organizationId:'b',visitId:'v1',id:'r2',body},store);
 assert.deepEqual(queuedVisitReports('a','v1',store).map(item=>item.id),['r1']);
 assert.deepEqual(queuedVisitReports('b',undefined,store).map(item=>item.id),['r2']);
});
test('sending keeps reports with no signal, removes confirmed ones and hands back refusals',async()=>{
 const store=memory();
 queueVisitReport({organizationId:'a',visitId:'v1',id:'r1',body},store,new Date('2026-12-15T08:00:00Z'));
 queueVisitReport({organizationId:'a',visitId:'v1',id:'r2',body},store,new Date('2026-12-15T08:01:00Z'));
 queueVisitReport({organizationId:'a',visitId:'v1',id:'r3',body},store,new Date('2026-12-15T08:02:00Z'));
 const order=[];
 const first=await flushVisitReports('a','v1',async item=>{order.push(item.id);throw new TypeError('Failed to fetch');},store);
 assert.deepEqual(order,['r1','r2','r3'],'oldest first');
 assert.equal(first.waiting.length,3);
 assert.equal(queuedVisitReports('a','v1',store).length,3,'nothing is lost without signal');
 const second=await flushVisitReports('a','v1',async item=>{
  if(item.id==='r2'){const error=new Error('This visit is already complete. (VISIT_ALREADY_COMPLETED)');throw error;}
  if(item.id==='r3')throw new Error('The report could not be confirmed. (VISIT_REPORT_SAVE_FAILED)');
  return {};
 },store);
 assert.deepEqual(second.sent.map(item=>item.id),['r1']);
 assert.deepEqual(second.refused.map(entry=>[entry.item.id,entry.message]),[['r2','This visit is already complete.']]);
 assert.deepEqual(second.waiting.map(item=>item.id),['r3'],'an unconfirmed save is tried again later');
 assert.deepEqual(queuedVisitReports('a','v1',store).map(item=>item.id),['r3']);
});
test('a browser that cannot store reports says so instead of pretending',()=>{
 const full={getItem:()=>null,setItem:()=>{throw new Error('QuotaExceededError');}};
 assert.equal(queueVisitReport({organizationId:'a',visitId:'v1',id:'r1',body},full),false);
 assert.equal(queueVisitReport({organizationId:'a',visitId:'v1',id:'r1',body},null),false);
});
