import test from 'node:test';
import assert from 'node:assert/strict';
import {parseStockCsv,stockImportId} from '../client/src/lib/stock-import-csv.ts';
import {createStockRouter} from '../server/src/routes/stock.ts';

test('a typical stock sheet is read without renaming its columns',()=>{
 const csv='﻿Item Code,Description,Category,Qty,Warehouse,Selling Price,Serials\nPV-450,450 W panel,Solar panel,"1,200",Lusaka,2500,\nSHS-80,Home system,SHS,,Lusaka,4200,A1;A2;A3\nCBL-6,"Cable, 6 mm",Cable,0,,,\n';
 const {rows,problems,unknownColumns}=parseStockCsv(csv);
 assert.deepEqual(problems,[]);assert.deepEqual(unknownColumns,[]);
 assert.deepEqual(rows[0],{sku:'PV-450',name:'450 W panel',category:'Solar panel',quantity:'1200',location:'Lusaka',salePrice:'2500'});
 assert.deepEqual(rows[1].serialNumbers,['A1','A2','A3']);assert.equal(rows[1].quantity,'3');assert.equal(rows[1].tracksSerials,true);
 assert.equal(rows[2].name,'Cable, 6 mm');
});
test('problems are listed before anything is sent',()=>{
 assert.match(parseStockCsv('SKU,Qty\nA,3\n').problems.join(' '),/product name/);
 const p=parseStockCsv('SKU,Name,Qty,Location,Serials\nA,One,x,Store,\nB,Two,5,,\nC,Three,2,Store,S1\n').problems.join(' ');
 assert.match(p,/Row 2: the quantity is not a number/);assert.match(p,/Row 4: 1 serial numbers for a quantity of 2/);
});
test('a sheet without codes or places is completed instead of refused',()=>{
 const products=[{sku:'PV-1',name:'Solar panel',countedAt:['Lusaka']}];
 const csv='Item,Qty\nsolar PANEL,3\nCable (red),5\nCable-red,1\nTotal,9\n';
 const open=parseStockCsv(csv,{products});
 assert.equal(open.needsLocation,true);assert.deepEqual(open.problems,[]);
 assert.deepEqual(open.rows.map(r=>r.sku),['PV-1','CABLE-RED','CABLE-RED-2']);
 const placed=parseStockCsv(csv,{products,defaultLocation:'Lusaka'});
 assert.ok(placed.rows.every(r=>r.location==='Lusaka'));assert.equal(placed.alreadyCounted,1);
});
test('the same file gives the same import id',async()=>{
 const a=await stockImportId('SKU,Name\nA,One\n'),b=await stockImportId('SKU,Name\nA,One\n'),c=await stockImportId('SKU,Name\nA,Two\n');
 assert.equal(a,b);assert.notEqual(a,c);assert.match(a,/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

const org='00000000-0000-4000-8000-000000000001',actor='00000000-0000-4000-8000-000000000002',importId='00000000-0000-4000-8000-000000000009';
function database(permissions=['stock.read','stock.write']){
 const rows={actors:[{id:actor,auth_user_id:'u',status:'ACTIVE'}],memberships:[{id:'m',actor_id:actor,organization_id:org,status:'ACTIVE'}],organizations:[{id:org,status:'ACTIVE'}],membership_roles:[{membership_id:'m',role_id:'r',roles:{key:'OPERATOR'}}],role_permissions:permissions.map(key=>({role_id:'r',permissions:{key}})),organization_capabilities:[{organization_id:org,capability_key:'STOCK',status:'ENABLED'}],organization_policies:[],operating_model_profiles:[],audit_records:[],audit_events:[],
  stock_products:[{id:'existing',organization_id:org,sku:'PV-450',tracks_serials:false}],stock_locations:[{id:'loc',organization_id:org,name:'Lusaka',status:'ACTIVE'}]};
 let n=0;
 const db={rows,calls:[],auth:{getUser:async()=>({data:{user:{id:'u'}},error:null})},
  from(table){const filters=[];let inserted=null;const pick=()=>(rows[table]??[]).filter(row=>filters.every(([k,v])=>row[k]===v));
   return {select(){return this;},eq(k,v){filters.push([k,v]);return this;},in(){return this;},is(){return this;},order(){return this;},limit(){return this;},
    insert(row){inserted={id:table+'-'+(++n),...row,status:'ACTIVE'};(rows[table]??=[]).push(inserted);return this;},
    single(){return Promise.resolve({data:inserted,error:null});},maybeSingle(){return Promise.resolve({data:pick()[0]??null,error:null});},then(res,rej){return Promise.resolve({data:pick(),error:null}).then(res,rej);}};},
  rpc:async(name,args)=>{db.calls.push(args);return args.p_payload.quantity===13?{data:null,error:{message:'STOCK_SERIALS_REQUIRED'}}:{data:{id:args.p_movement_id},error:null};}};
 return db;
}
function call(db,body){const headers={authorization:'Bearer fixture','x-organization-id':org};return new Promise((resolve,reject)=>{let status=200;createStockRouter(db).handle({method:'POST',url:'/import',headers,body,query:{},header:key=>headers[key.toLowerCase()],get:()=>undefined},{locals:{},status(n){status=n;return this;},json(data){resolve({status,data});}},reject);});}
const sheet=[{sku:'PV-450',name:'Panel',quantity:'10',location:'lusaka'},{sku:'INV-5',name:'Inverter',quantity:'2',location:'Van 2',serialNumbers:['X1','X2'],tracksSerials:true},{sku:'',name:'No code'},{sku:'BAT',name:'Battery',quantity:'13',location:'Lusaka'}];
test('the import creates what is missing, receives opening stock and reports each row',async()=>{
 const db=database(),r=await call(db,{importId,rows:sheet});assert.equal(r.status,200);
 assert.deepEqual(r.data.results.map(x=>[x.product,x.received??null,x.error??null]),[['existing',10,null],['created',2,null],['failed',null,'SKU is missing or longer than 64 characters'],['created',null,'Enter one serial number for each unit']]);
 assert.equal(db.rows.stock_locations.length,2,'Van 2 created; lusaka matched case-insensitively');
 assert.equal(db.calls[0].p_payload.toLocationId,'loc');assert.equal(db.calls[0].p_payload.movementType,'RECEIVE');assert.equal(db.calls[1].p_payload.serialNumbers.length,2);
 assert.ok(db.calls.every(c=>c.p_organization_id===org&&c.p_actor_id===actor));
 const again=database();await call(again,{importId,rows:sheet});
 assert.deepEqual(again.calls.map(c=>c.p_movement_id),db.calls.map(c=>c.p_movement_id),'same import, same movement ids');
 const other=database();await call(other,{importId:'00000000-0000-4000-8000-000000000008',rows:sheet});assert.notEqual(other.calls[0].p_movement_id,db.calls[0].p_movement_id);
});
test('bringing in an updated sheet never adds stock that is already counted',async()=>{
 const db=database();db.rows.stock_levels=[{organization_id:org,product_id:'existing',location_id:'loc',quantity:0}];
 const again=[{sku:'PV-450',name:'Panel',quantity:'10',location:'Lusaka'},{sku:'NEW',name:'New',quantity:'2',location:'Lusaka'},{sku:'PV-450',name:'Panel',quantity:'4',location:'Van 2'},{sku:'PV-450',name:'Panel',quantity:'1',location:'Van 2'}];
 const r=await call(db,{importId,rows:again});
 assert.deepEqual(r.data.results.map(x=>[x.received??null,x.kept??false]),[[null,true],[2,false],[4,false],[1,false]]);
 assert.equal(db.calls.length,3);
});
test('the import needs stock.write and a sensible size',async()=>{
 assert.equal((await call(database(['stock.read']),{importId,rows:sheet})).status,403);
 for(const body of [{importId,rows:[]},{importId:'x',rows:sheet},{importId,rows:Array(501).fill(sheet[0])}])assert.equal((await call(database(),body)).status,422);
});
