import test from 'node:test';
import assert from 'node:assert/strict';
import {createStockRouter} from '../server/src/routes/stock.ts';
const org='00000000-0000-4000-8000-000000000001',actor='00000000-0000-4000-8000-000000000002',panel='00000000-0000-4000-8000-000000000003',shs='00000000-0000-4000-8000-000000000004',store='00000000-0000-4000-8000-000000000005',van='00000000-0000-4000-8000-000000000006',move='00000000-0000-4000-8000-000000000007';
function database(permissions=['stock.read','stock.write'],enabled=true){
 const rows={actors:[{id:actor,auth_user_id:'u',status:'ACTIVE'}],memberships:[{id:'m',actor_id:actor,organization_id:org,status:'ACTIVE'}],organizations:[{id:org,status:'ACTIVE'}],membership_roles:[{membership_id:'m',role_id:'r',roles:{key:'OPERATOR'}}],role_permissions:permissions.map(key=>({role_id:'r',permissions:{key}})),organization_capabilities:enabled?[{organization_id:org,capability_key:'STOCK',status:'ENABLED'}]:[],organization_policies:[],operating_model_profiles:[],audit_records:[],audit_events:[],
  stock_products:[{id:panel,organization_id:org,sku:'PV-450',name:'450 W panel',unit:'each',tracks_serials:false,reorder_level:10,status:'ACTIVE'},{id:shs,organization_id:org,sku:'SHS-80',name:'Home system',unit:'each',tracks_serials:true,reorder_level:0,status:'ACTIVE'},{id:'x',organization_id:'foreign',sku:'F',name:'Foreign',unit:'each',reorder_level:0,status:'ACTIVE'}],
  stock_locations:[{id:store,organization_id:org,name:'Warehouse',location_type:'WAREHOUSE',status:'ACTIVE'},{id:van,organization_id:org,name:'Van 1',location_type:'VEHICLE',status:'ACTIVE'}],
  stock_levels:[{organization_id:org,product_id:panel,location_id:store,quantity:6},{organization_id:org,product_id:panel,location_id:van,quantity:2},{organization_id:org,product_id:shs,location_id:store,quantity:0},{organization_id:'foreign',product_id:panel,location_id:store,quantity:99}],
  stock_movements:[],stock_units:[],sites:[]};
 const db={rows,queries:[],calls:[],auth:{getUser:async()=>({data:{user:{id:'u'}},error:null})},
  from(table){const filters=[];let inserted=null,updated=null;db.queries.push({table,filters});const pick=()=>(rows[table]??[]).filter(row=>filters.every(([kind,key,value])=>kind==='in'?value.includes(row[key]):kind==='is'?(row[key]??null)===value:kind==='or'||kind==='ilike'?true:row[key]===value));
   const result=()=>{if(table===db.failTable)return {data:null,error:{code:'FAILED'}};if(inserted)return {data:inserted,error:null};if(updated){const hit=pick();hit.forEach(row=>Object.assign(row,updated));return {data:hit,error:null};}return {data:pick(),error:null};};
   return {select(){return this;},eq(k,v){filters.push(['eq',k,v]);return this;},in(k,v){filters.push(['in',k,v]);return this;},is(k,v){filters.push(['is',k,v]);return this;},or(v){filters.push(['or',null,v]);return this;},ilike(k,v){filters.push(['ilike',k,v]);return this;},order(){return this;},limit(){return this;},
    insert(row){inserted={id:'new-'+table,...row,status:row.status??'ACTIVE'};(rows[table]??=[]).push(inserted);return this;},update(values){updated=values;return this;},
    single(){const r=result();return Promise.resolve({...r,data:Array.isArray(r.data)?r.data[0]:r.data});},maybeSingle(){const r=result();return Promise.resolve({...r,data:Array.isArray(r.data)?r.data[0]??null:r.data});},then(res,rej){return Promise.resolve(result()).then(res,rej);}};},
  rpc:async(name,args)=>{db.calls.push({name,args});return db.error?{data:null,error:db.error}:{data:{id:args.p_movement_id,movement_type:args.p_payload.movementType,product_id:args.p_payload.productId,quantity:args.p_payload.quantity},error:null};}};
 return db;
}
function call(db,method,url,body,query={}){const headers={authorization:'Bearer fixture','x-organization-id':org};return new Promise((resolve,reject)=>{let status=200;createStockRouter(db).handle({method,url,headers,body,query,header:key=>headers[key.toLowerCase()],get:()=>undefined},{locals:{},set(){return this;},status(n){status=n;return this;},json(data){resolve({status,data});}},reject);});}
test('the stock summary totals each product by location for this organisation and flags low stock',async()=>{
 const db=database(),r=await call(db,'GET','/summary');assert.equal(r.status,200);
 const p=r.data.products.find(item=>item.id===panel);assert.equal(p.onHand,8);assert.equal(p.low,true);assert.equal(p.levels.length,2);
 assert.equal(p.hasStockLedger,true);
 assert.equal(r.data.lowStock,1);assert.equal(r.data.canWrite,true);assert.equal(r.data.locations.length,2);
 for(const table of ['stock_products','stock_locations','stock_levels'])assert.ok(db.queries.find(q=>q.table===table).filters.some(([kind,key,value])=>kind==='eq'&&key==='organization_id'&&value===org),table);
 assert.ok(!r.data.products.some(item=>item.id==='x'));
});
test('stock needs the work area turned on and the right permission',async()=>{
 assert.equal((await call(database(undefined,false),'GET','/summary')).status,409);
 assert.equal((await call(database([]),'GET','/summary')).status,403);
 const readOnly=database(['stock.read']);assert.equal((await call(readOnly,'GET','/summary')).data.canWrite,false);
 for(const [url,body] of [['/products',{sku:'A',name:'B'}],['/locations',{name:'Shop'}],['/movements',{id:move,productId:panel,movementType:'RECEIVE',quantity:1,toLocationId:store}]]){assert.equal((await call(readOnly,'POST',url,body)).status,403,url);}
 assert.equal(readOnly.calls.length,0);
});
test('a movement goes to the database with the derived tenant and actor; the id is never part of the payload',async()=>{
 const db=database(),body={id:move,productId:panel,movementType:'TRANSFER',quantity:2,fromLocationId:store,toLocationId:van};
 const r=await call(db,'POST','/movements',body);assert.equal(r.status,201);
 assert.equal(db.calls[0].name,'record_stock_movement');assert.equal(db.calls[0].args.p_organization_id,org);assert.equal(db.calls[0].args.p_actor_id,actor);assert.equal(db.calls[0].args.p_movement_id,move);
 assert.deepEqual(db.calls[0].args.p_payload,{productId:panel,movementType:'TRANSFER',quantity:2,fromLocationId:store,toLocationId:van});
 for(const bad of [{...body,id:'no'},{...body,movementType:'STEAL'},{...body,productId:'no'},null]){const d=database();assert.equal((await call(d,'POST','/movements',bad)).status,422);assert.equal(d.calls.length,0);}
});
test('database refusals become plain answers and private details never leak',async()=>{
 for(const [message,status] of [['STOCK_NOT_ENOUGH',409],['STOCK_SERIALS_REQUIRED',422],['STOCK_SERIAL_NOT_AT_LOCATION',409],['STOCK_REASON_REQUIRED',422],['STOCK_REQUEST_CONFLICT',409],['STOCK_CAPABILITY_REQUIRED',409]]){
  const db=database();db.error={message};const r=await call(db,'POST','/movements',{id:move,productId:panel,movementType:'ISSUE',quantity:1,fromLocationId:store});assert.equal(r.status,status,message);assert.equal(r.data.code,message);}
 const db=database();db.error={message:'private detail'};const r=await call(db,'POST','/movements',{id:move,productId:panel,movementType:'ISSUE',quantity:1,fromLocationId:store});assert.equal(r.status,500);assert.ok(!JSON.stringify(r).includes('private'));
});
test('products and locations are validated before saving',async()=>{
 let db=database();let r=await call(db,'POST','/products',{sku:'INV-5K',name:'5 kW inverter',tracksSerials:true,reorderLevel:2,unitCost:'4500'});assert.equal(r.status,201);
 const saved=db.rows.stock_products.at(-1);assert.equal(saved.organization_id,org);assert.equal(saved.tracks_serials,true);assert.equal(saved.unit_cost,4500);assert.equal(saved.created_by_actor_id,actor);
 for(const body of [{sku:'',name:'X'},{sku:'A',name:'X',reorderLevel:-1},{sku:'A',name:'X',tracksSerials:'yes'},{sku:'A'.repeat(65),name:'X'}]){db=database();assert.equal((await call(db,'POST','/products',body)).status,422,JSON.stringify(body));}
 db=database();r=await call(db,'POST','/locations',{name:'Van 2',locationType:'VEHICLE'});assert.equal(r.status,201);
 assert.equal((await call(database(),'POST','/locations',{name:'X',locationType:'SPACESHIP'})).status,422);
 assert.equal((await call(database(),'POST','/locations',{name:'X',siteId:'00000000-0000-4000-8000-000000000099'})).status,422);
 db=database();r=await call(db,'PATCH','/products/'+panel,{reorderLevel:4,status:'ARCHIVED'});assert.equal(r.status,200);assert.equal(db.rows.stock_products[0].status,'ARCHIVED');
 assert.equal((await call(database(),'PATCH','/products/'+panel,{sku:'CHANGED'})).status,422);
 assert.equal((await call(database(),'PATCH','/products/'+'00000000-0000-4000-8000-000000000098',{name:'Nope'})).status,404);
});
test('a failed lookup is a failure, not an empty stock list',async()=>{const db=database();db.failTable='stock_levels';assert.equal((await call(db,'GET','/summary')).status,500);});

test('quote holds only run with stock write and Sales read and use actor and organization from the session',async()=>{
 const body={id:move,quoteId:shs,productId:panel,locationId:store,quantity:2};
 for(const perms of [['stock.read','stock.write'],['stock.read','sales.read']]){
  const db=database(perms);
  db.rows.organization_capabilities.push({organization_id:org,capability_key:'SALES',status:'ENABLED'});
  assert.equal((await call(db,'POST','/quote-holds',body)).status,403);
  assert.equal(db.calls.length,0);
 }
 const db=database(['stock.read','stock.write','sales.read']);
 db.rows.organization_capabilities.push({organization_id:org,capability_key:'SALES',status:'ENABLED'});
 const args=[];db.rpc=async(name,params)=>{args.push({name,params});return {data:{id:move},error:null};};
 assert.equal((await call(db,'POST','/quote-holds',{...body,organizationId:'foreign'})).status,422);
 assert.equal((await call(db,'POST','/quote-holds',body)).status,200);
 assert.equal((await call(db,'POST','/quote-holds/'+move+'/release',{reason:'Quote changed'})).status,200);
 assert.deepEqual(args,[
  {name:'reserve_quote_stock',params:{p_org:org,p_actor:actor,p_id:move,p_quote:shs,p_product:panel,p_location:store,p_quantity:2}},
  {name:'release_quote_stock',params:{p_org:org,p_actor:actor,p_hold:move,p_reason:'Quote changed'}},
 ]);
});

test('installing a quote’s equipment takes product and quantity from the quote and needs stock write, job access and Installation',async()=>{
 const installation='00000000-0000-4000-8000-0000000000a9',quote='00000000-0000-4000-8000-0000000000a8';
 const setup=(perms)=>{
  const db=database(perms);
  db.rows.organization_capabilities.push({organization_id:org,capability_key:'INSTALLATION',status:'ENABLED'});
  db.rows.native_quote_installation_handoffs=[{organization_id:org,installation_id:installation,quote_id:quote,
   confirmed_equipment:[{lineNumber:1,productId:shs,description:'Home system',quantity:1},{lineNumber:2,productId:panel,description:'450 W panel',quantity:2}]}];
  db.rows.quote_installation_deliveries=[];
  db.rows.quote_stock_holds=[{organization_id:org,quote_id:quote,product_id:panel,location_id:store,quantity:2,released_at:null,invalidated_at:null}];
  db.rows.stock_units=[{organization_id:org,product_id:shs,location_id:store,serial_number:'SHS-1',status:'IN_STOCK'}];
  const args=[];db.rpc=async(name,params)=>{args.push({name,params});return {data:{installationId:installation,deliveryId:move,assetIds:['asset-1'],duplicate:false},error:null};};
  return {db,args};
 };
 const path='/installations/'+installation+'/quote-equipment';
 let {db,args}=setup(['stock.read','stock.write','work.execute']);
 const view=await call(db,'GET',path);
 assert.equal(view.status,200);assert.equal(view.data.enabled,true);assert.equal(view.data.canWrite,true);assert.equal(view.data.installed,null);
 assert.deepEqual(view.data.lines.map(line=>[line.lineNumber,line.tracksSerials,line.quantity]),[[1,true,1],[2,false,2]]);
 assert.deepEqual(view.data.lines[0].serialsInStock,[{locationId:store,serialNumber:'SHS-1'}],'Serials are picked from stock, not typed');
 assert.deepEqual(view.data.heldAt,[store],'The quote’s own hold points to where to install from');
 for(const bad of [{locationId:'no'},{locationId:store,serials:{1:'SHS-1'}},{locationId:store,serials:{0:['SHS-1']}},{locationId:store,quantity:5},{locationId:store,productId:panel}])
  assert.equal((await call(db,'POST',path,bad)).status,422,JSON.stringify(bad));
 assert.equal(args.length,0,'Nothing reaches the database from a bad request');
 const saved=await call(db,'POST',path,{locationId:store,serials:{1:[' SHS-1 ']}});
 assert.equal(saved.status,201);
 assert.deepEqual(args,[{name:'install_quote_equipment',params:{p_org:org,p_actor:actor,p_installation:installation,p_payload:{locationId:store,serials:{1:['SHS-1']}}}}]);
 for(const perms of [['stock.read','stock.write'],['stock.read','work.execute']]){
  ({db,args}=setup(perms));
  assert.equal((await call(db,'POST',path,{locationId:store})).status,403,perms.join());
  assert.equal(args.length,0);
 }
 ({db,args}=setup(['stock.read','stock.write','work.execute']));
 db.rows.organization_capabilities=db.rows.organization_capabilities.filter(row=>row.capability_key!=='INSTALLATION');
 assert.equal((await call(db,'GET',path)).data.enabled,false);
 assert.equal((await call(db,'POST',path,{locationId:store})).status,403);
 ({db}=setup(['stock.read','stock.write','work.execute']));
 for(const [message,status] of [['QUOTE_INSTALL_NOT_FROM_QUOTE',409],['QUOTE_INSTALL_ALREADY_RECORDED',409],['STOCK_SERIAL_NOT_AT_LOCATION',409],['QUOTE_HOLD_STOCK_RESERVED',409]]){
  db.rpc=async()=>({data:null,error:{message}});
  const r=await call(db,'POST',path,{locationId:store});assert.equal(r.status,status,message);assert.equal(r.data.code,message);
 }
});

test('Market offer read returns a safe 404 for a different verified buyer and never leaks private errors',async()=>{
 const url='/market-offers/'+panel;
 for(const [message,status,code] of [['MARKET_OFFER_NOT_FOUND',404,'MARKET_OFFER_NOT_FOUND'],['MARKET_OFFER_STALE',409,'MARKET_OFFER_STALE'],['MARKET_OFFER_TERMS_INVALID',422,'MARKET_OFFER_TERMS_INVALID'],['internal private database details',500,'STOCK_OPERATION_FAILED']]){
  const db=database(['stock.read','purchasing.write']);db.error={code:'P0001',message};
  const result=await call(db,'GET',url);assert.equal(result.status,status,JSON.stringify(result.data));assert.equal(result.data.code,code);assert.ok(!JSON.stringify(result.data).includes('internal private database details'));
  assert.deepEqual(db.calls[0],{name:'read_market_offer_for_purchase',args:{p_organization_id:org,p_actor_id:actor,p_offer_id:panel}});
 }
 const noPermission=database(['stock.read']);assert.equal((await call(noPermission,'GET',url)).status,403);assert.equal(noPermission.calls.length,0);
});
