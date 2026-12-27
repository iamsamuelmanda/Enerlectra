import test from 'node:test';
import assert from 'node:assert/strict';
import {createStockRouter} from '../server/src/routes/stock.ts';
import {createSalesRouter} from '../server/src/routes/sales.ts';
import {isValidSmallTeamSignoffPolicy} from '../server/src/services/smallTeamSignoff.ts';
const org='00000000-0000-4000-8000-000000000001',actor='00000000-0000-4000-8000-000000000002',id='00000000-0000-4000-8000-000000000003',po='00000000-0000-4000-8000-000000000004',sc='00000000-0000-4000-8000-000000000005',inv='00000000-0000-4000-8000-000000000006';
function database(permissions,caps=['STOCK','SALES']){
 const rows={actors:[{id:actor,auth_user_id:'u',status:'ACTIVE'}],memberships:[{id:'m',actor_id:actor,organization_id:org,status:'ACTIVE'}],organizations:[{id:org,status:'ACTIVE'}],membership_roles:[{membership_id:'m',role_id:'r',roles:{key:'OPERATOR'}}],role_permissions:permissions.map(key=>({role_id:'r',permissions:{key}})),organization_capabilities:caps.map(capability_key=>({organization_id:org,capability_key,status:'ENABLED'})),organization_policies:[],operating_model_profiles:[],audit_records:[],audit_events:[],
  stock_counts:[{id:sc,organization_id:org,count_number:'SC-0001',status:'OPEN',submitted_by_actor_id:null},{id:'done',organization_id:org,count_number:'SC-0000',status:'SUBMITTED',submitted_by_actor_id:actor}],
  stock_count_lines:[{organization_id:org,stock_count_id:sc,product_id:'p',counted_quantity:3,counted_serials:null,system_quantity:5,variance:-2},{organization_id:org,stock_count_id:'done',product_id:'p',counted_quantity:3,system_quantity:5,variance:-2}]};
 const db={rows,calls:[],auth:{getUser:async()=>({data:{user:{id:'u'}},error:null})},
  from(table){const filters=[];const pick=()=>(rows[table]??[]).filter(row=>filters.every(([kind,k,v])=>kind==='in'?v.includes(row[k]):row[k]===v));return {select(){return this;},eq(k,v){filters.push(['eq',k,v]);return this;},in(k,v){filters.push(['in',k,v]);return this;},is(){return this;},order(){return this;},limit(){return this;},maybeSingle(){return Promise.resolve({data:pick()[0]??null,error:null});},then(res,rej){return Promise.resolve({data:pick(),error:null}).then(res,rej);}};},
  rpc:async(name,args)=>{db.calls.push({name,args});return db.error?{data:null,error:db.error}:{data:{id:'result'},error:null};}};
 return db;
}
function call(router,db,method,url,body){const headers={authorization:'Bearer fixture','x-organization-id':org};return new Promise((resolve,reject)=>{let status=200;router(db).handle({method,url,headers,body,query:{},header:key=>headers[key.toLowerCase()],get:()=>undefined},{locals:{},set(){return this;},status(n){status=n;return this;},json(data){resolve({status,data});}},reject);});}
const stock=(db,method,url,body)=>call(createStockRouter,db,method,url,body);
const sales=(db,method,url,body)=>call(createSalesRouter,db,method,url,body);

test('ordering needs purchasing access; receiving needs stock access — different jobs',async()=>{
 const buyer=database(['purchasing.read','purchasing.write','stock.read']),keeper=database(['stock.read','stock.write']);
 assert.equal((await stock(buyer,'POST','/purchase-orders',{id,supplierId:'s',lines:[]})).status,201);
 assert.equal(buyer.calls[0].name,'save_purchase_order');assert.equal(buyer.calls[0].args.p_order_id,id);assert.ok(!('id' in buyer.calls[0].args.p_payload));
 assert.equal((await stock(buyer,'POST','/purchase-orders/'+po+'/receipts',{id,locationId:'l',lines:[]})).status,403,'a buyer cannot receive');
 assert.equal((await stock(keeper,'POST','/purchase-orders',{id,supplierId:'s',lines:[]})).status,403,'a storekeeper cannot order');
 assert.equal((await stock(keeper,'POST','/purchase-orders/'+po+'/receipts',{id,locationId:'l',lines:[],purchaseOrderId:'forged'})).status,201);
 assert.deepEqual(keeper.calls[0].args.p_payload.purchaseOrderId,po,'the order comes from the URL');
 assert.equal((await stock(database(['purchasing.write'],[]),'POST','/purchase-orders',{id})).status,409);
});
test('counts are blind while open; the system figure appears only after submitting',async()=>{
 const db=database(['stock.read','stock.write']),r=await stock(db,'GET','/counts');assert.equal(r.status,200);
 const open=r.data.counts.find(c=>c.id===sc),submitted=r.data.counts.find(c=>c.id==='done');
 assert.ok(!('system_quantity' in open.lines[0])&&!('variance' in open.lines[0]),'no system quantity while counting');
 assert.equal(submitted.lines[0].variance,-2);assert.equal(submitted.mine,true);
});
test('count, faulty and swap steps go to their database functions; refusals read plainly',async()=>{
 for(const [url,fn,body] of [['/counts/'+sc+'/lines','record_stock_count_line',{productId:'p',countedQuantity:3}],['/counts/'+sc+'/submit','submit_stock_count',{}],['/counts/'+sc+'/approve','approve_stock_count',{}],['/faulty','record_faulty_stock_outcome',{id,outcome:'REPAIRED'}],['/swaps','swap_stock_unit',{id,productId:'p'}]]){
  const db=database(['stock.read','stock.write']);assert.equal((await stock(db,'POST',url,body)).status,201,url);assert.equal(db.calls[0].name,fn);assert.equal(db.calls[0].args.p_organization_id,org);assert.equal(db.calls[0].args.p_actor_id,actor);}
 for(const [message,status] of [['STOCK_COUNT_SECOND_PERSON_REQUIRED',403],['STOCK_COUNT_STALE',409],['PURCHASE_OVER_RECEIPT',409],['STOCK_NOT_ENOUGH_FAULTY',409],['STOCK_SWAP_FAULTY_NOT_INSTALLED',409]]){
  const db=database(['stock.read','stock.write','purchasing.write']);db.error={message};const r=await stock(db,'POST','/counts/'+sc+'/approve',{});assert.equal(r.status,status,message);assert.equal(r.data.code,message);}
 const db=database(['stock.write']);db.error={message:'private detail'};const r=await stock(db,'POST','/counts/'+sc+'/approve',{});assert.equal(r.status,500);assert.ok(!JSON.stringify(r).includes('private'));
 assert.equal((await stock(database(['stock.write']),'POST','/counts/not-an-id/approve',{})).status,422);
});
test('after the invoice: delivery, credit notes and refunds',async()=>{
 let db=database(['sales.read','sales.write','stock.write']);
 assert.equal((await sales(db,'POST','/invoices/'+inv+'/deliveries',{id,locationId:'l',lines:[],invoiceId:'forged'})).status,201);
 assert.equal(db.calls[0].name,'deliver_invoice');assert.equal(db.calls[0].args.p_payload.invoiceId,inv);assert.equal(db.calls[0].args.p_delivery_id,id);
 db=database(['sales.read','sales.write']);assert.equal((await sales(db,'POST','/invoices/'+inv+'/credit-notes',{id,reason:'Returned',lines:[]})).status,201);assert.equal(db.calls[0].name,'create_credit_note');
 db=database(['sales.read','sales.write']);assert.equal((await sales(db,'POST','/credit-notes/'+id+'/refund',{reference:'Airtel 88'})).status,200);assert.deepEqual(db.calls[0].args.p_reference,'Airtel 88');
 for(const [message,status] of [['SALES_OVER_CREDIT',409],['SALES_OVER_DELIVERY',409],['STOCK_AUTHORITY_REQUIRED',403],['SALES_NO_REFUND_DUE',409]]){db=database(['sales.read','sales.write']);db.error={message};assert.equal((await sales(db,'POST','/invoices/'+inv+'/credit-notes',{id,reason:'x',lines:[]})).status,status,message);}
 assert.equal((await sales(database(['sales.read']),'POST','/invoices/'+inv+'/credit-notes',{id,reason:'x',lines:[]})).status,403);
});
test('small-team sign-off can cover stock counts as well as commissioning',()=>{
 assert.equal(isValidSmallTeamSignoffPolicy({commissioning:true}),true);
 assert.equal(isValidSmallTeamSignoffPolicy({commissioning:false,stock_count:true}),true);
 for(const bad of [{stock_count:true},{commissioning:true,payments:true},{commissioning:'yes'},[]])assert.equal(isValidSmallTeamSignoffPolicy(bad),false,JSON.stringify(bad));
});

test('Market offer preview and purchase use active tenant and actor, never browser-supplied price',async()=>{
 const buyer=database(['purchasing.write','stock.read']),viewer=database(['stock.read']);
 const url='/market-offers/'+po;
 assert.equal((await stock(buyer,'GET',url)).status,200);
 assert.deepEqual(buyer.calls[0],{name:'read_market_offer_for_purchase',args:{p_organization_id:org,p_actor_id:actor,p_offer_id:po}});
 assert.equal((await stock(viewer,'GET',url)).status,403);
 const body={id,supplierId:sc,productId:inv,confirmed:true,expectedVersion:'a'.repeat(32)};
 assert.equal((await stock(buyer,'POST',url+'/purchase-order',{...body,price:1})).status,422);
 assert.equal((await stock(buyer,'POST',url+'/purchase-order',{...body,confirmed:false})).status,422);
 assert.equal((await stock(viewer,'POST',url+'/purchase-order',body)).status,403);
 assert.equal((await stock(buyer,'POST',url+'/purchase-order',body)).status,201);
 assert.deepEqual(buyer.calls[1],{name:'prepare_market_offer_purchase',args:{p_organization_id:org,p_actor_id:actor,p_offer_id:po,p_order_id:id,p_supplier_id:sc,p_product_id:inv,p_confirmed:true,p_expected_version:'a'.repeat(32)}});
 assert.equal(viewer.calls.length,0);
});

test('Market actual cost records are private, explicitly confirmed and tied to native purchase receipt',async()=>{
 const roles=['stock.read','purchasing.read','purchasing.write','observation.read'];
 const buyer=database(roles),keeper=database(['stock.read','stock.write']),noEvidence=database(['purchasing.write']);
 const body={id,documentId:sc,actualTotal:490,currency:'ZMW',reference:'Invoice 42',confirmed:true};
 const path='/purchase-orders/'+po+'/market-cost';
 assert.equal((await stock(noEvidence,'POST',path,body)).status,403);
 assert.equal((await stock(keeper,'POST',path,body)).status,403);
 assert.equal((await stock(buyer,'POST',path,{...body,organizationId:'forged'})).status,422);
 assert.equal((await stock(buyer,'POST',path,{...body,confirmed:false})).status,422);
 assert.equal((await stock(buyer,'POST',path,body)).status,201);
 assert.deepEqual(buyer.calls[0],{name:'record_market_purchase_cost_evidence',args:{p_organization_id:org,p_actor_id:actor,p_order_id:po,p_record_id:id,p_document_id:sc,p_actual_total:490,p_currency:'ZMW',p_reference:'Invoice 42',p_confirmed:true,p_supersedes_id:null,p_correction_reason:null}});
 assert.equal(noEvidence.calls.length+keeper.calls.length,0);
 for(const db of [buyer,keeper]){
   Object.assign(db.rows,{
    purchase_orders:[{id:po,organization_id:org,status:'RECEIVED',currency:'ZMW',total:500}],
    purchase_order_lines:[{organization_id:org,purchase_order_id:po,line_number:1,quantity_ordered:2,quantity_received:2}],
    market_offer_purchase_origins:[{organization_id:org,purchase_order_id:po,offer_snapshot:{quantity:2,currency:'ZMW',deliveredTotal:500,deliveryDate:'2027-01-10'}}],
    purchase_receipts:[{organization_id:org,purchase_order_id:po,created_at:'2027-01-10T23:30:00Z'}],
    market_purchase_cost_evidence:[{organization_id:org,purchase_order_id:po,id,actual_total:490,currency:'ZMW',reference:'Invoice 42',recorded_at:'2027-01-11T12:00:00Z',evidence_document_id:sc}]
   });
   const r=await stock(db,'GET','/purchase-orders');
   assert.equal(r.status,200);
   const o=r.data.orders[0].marketOutcome;
   assert.equal(o.arrivalStatus,'RECEIPT_RECORDED_LATE');assert.equal(o.recordedReceiptOn,'2027-01-11');assert.equal(o.quotedDeliveredTotal,500);
   assert.equal(o.canRecordCost,db===buyer);
   if(db===buyer){assert.equal(o.actualCost.variance,-10);assert.equal(o.actualCost.reference,'Invoice 42');}
   else {assert.equal(o.actualCost,null);assert.ok(!JSON.stringify(r).includes('Invoice 42'));}
   db.rows.purchase_order_lines[0].quantity_received=1;db.rows.purchase_orders[0].status='PARTLY_RECEIVED';
   const partial=(await stock(db,'GET','/purchase-orders')).data.orders[0].marketOutcome;
   assert.equal(partial.arrivalStatus,'NOT_COMPLETE');assert.equal(partial.canRecordCost,false);assert.equal(partial.actualCost,null);
 }
});
