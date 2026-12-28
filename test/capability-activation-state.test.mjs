import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {transformSync} from 'esbuild';
import {createOrganizationContextRouter} from '../server/src/routes/organizationContext.ts';
import {NATIVE_RECORD_DOMAINS} from '../server/src/services/nativeRecordDomains.ts';
import {ORGANIZATION_CAPABILITY_KEYS} from '../server/src/services/organizationCapabilityRegistry.ts';
import {discoverWorkspaceCapabilityRegistry} from '../server/src/services/workspaceCapabilityDiscovery.ts';
import {selectedEnabledCapabilities,capabilitySelectionPayload} from '../client/src/lib/capability-selection.ts';

test('configured setup is not green enabled selection; explicit selection enables it and retains configuration',()=>{
  const context={capabilities:[],capabilityStatuses:{INSTALLATION:'CONFIGURED',MONITORING:'ENABLED',COLLECTIONS:'DISABLED'}};
  assert.deepEqual(selectedEnabledCapabilities(context),['MONITORING']);
  const saved=capabilitySelectionPayload(['INSTALLATION','MONITORING'],['INSTALLATION'],{INSTALLATION:{team:'team-a'}});
  assert.deepEqual(saved,[{key:'INSTALLATION',status:'ENABLED',configuration:{team:'team-a'}},{key:'MONITORING',status:'DISABLED',configuration:{}}]);
});

test('every Home entry uses the owning operation read permission without granting write permission',()=>{
  for(const key of ORGANIZATION_CAPABILITY_KEYS){
    const read=key==='COLLECTIONS'?'organization.manage':key==='STOCK'?'stock.read':key==='PAYGO'?'paygo.read':key==='SALES'?'sales.read':NATIVE_RECORD_DOMAINS[key].read;
    const enabled=discoverWorkspaceCapabilityRegistry([key],[],[read]).nativeCapabilities.find(row=>row.key===key);
    assert.equal(enabled.enabled,true,key);assert.equal(enabled.authorized,true,key);
    assert.equal(enabled.requiredPermission,read,key);
    assert.equal(discoverWorkspaceCapabilityRegistry([],[],[read]).nativeCapabilities.find(row=>row.key===key).enabled,false,key);
    assert.equal(discoverWorkspaceCapabilityRegistry([key],[],[]).nativeCapabilities.find(row=>row.key===key).authorized,false,key);
  }
  assert.equal(discoverWorkspaceCapabilityRegistry(['CUSTOMER_MANAGEMENT'],[],['relationship.read']).nativeCapabilities.find(row=>row.key==='CUSTOMER_MANAGEMENT').authorized,true);
});

function database(){
  const state={capabilities:[],writes:0};
  const db={state,auth:{getUser:async()=>({data:{user:{id:'user'}},error:null})},from(table){
    const rows={actors:{id:'actor',status:'ACTIVE'},memberships:[{id:'membership',organization_id:'org',status:'ACTIVE'}],organizations:{id:'org',status:'ACTIVE'},membership_roles:[{role_id:'owner',roles:{key:'OWNER'}}],role_permissions:[{permissions:{key:'organization.manage'}}],operating_model_profiles:null,organization_capabilities:state.capabilities,organization_policies:[]};
    const data=rows[table];assert.notEqual(data,undefined,table);
    return {select(){return this;},eq(){return this;},in(){return this;},is(){return this;},maybeSingle(){return Promise.resolve({data,error:null});},then(resolve,reject){return Promise.resolve({data,error:null}).then(resolve,reject);}};
  },async rpc(name,args){
    assert.equal(name,'server_update_organization_context');assert.equal(args.p_organization_id,'org');assert.equal(args.p_actor_id,'actor');state.writes++;
    for(const row of args.p_capabilities){const index=state.capabilities.findIndex(item=>item.capability_key===row.key);const saved={capability_key:row.key,status:row.status,configuration:row.configuration};if(index<0)state.capabilities.push(saved);else state.capabilities[index]=saved;}
    // Existing SQL returns supplied non-disabled keys, including CONFIGURED.
    return {data:{profileId:'profile',profileName:args.p_profile_name,profileConfiguration:{},capabilities:args.p_capabilities.filter(row=>row.status!=='DISABLED').map(row=>row.key),policies:{}},error:null};
  }};return db;
}

test('Save and reload agree on configured, enabled, omitted and disabled states; unknown keys cannot persist',async()=>{
  const db=database(),router=createOrganizationContextRouter(db);
  const headers={authorization:'Bearer token','x-organization-id':'org','content-type':'application/json'};
  function invoke(method,body){return new Promise((resolve,reject)=>{
    let status=200;
    router.handle({method,url:'/',headers,body,header:name=>headers[name.toLowerCase()]},
      {status(code){status=code;return this;},json(data){resolve({status,data});}},reject);
  });}
  async function save(capabilities,expected=200){const response=await invoke('PUT',{profileName:'Operations',profileConfiguration:{},capabilities});assert.equal(response.status,expected);return response.data;}
  {
    let saved=await save([{key:'INSTALLATION',status:'CONFIGURED',configuration:{team:'a'}}]);
    assert.deepEqual(saved.operatingContext.capabilities,[]);
    assert.equal(saved.operatingContext.capabilityStatuses.INSTALLATION,'CONFIGURED');
    saved=await save([{key:'INSTALLATION',status:'ENABLED',configuration:{team:'a'}}]);
    assert.deepEqual(saved.operatingContext.capabilities,['INSTALLATION']);
    saved=await save([]);assert.deepEqual(saved.operatingContext.capabilities,['INSTALLATION'],'profile-only save leaves existing activation intact');
    const loaded=(await invoke('GET')).data;
    assert.deepEqual(loaded.operatingContext.capabilities,saved.operatingContext.capabilities);
    assert.deepEqual(loaded.capabilityActivation,saved.capabilityActivation);
    saved=await save([{key:'INSTALLATION',status:'DISABLED',configuration:{team:'a'}}]);
    assert.deepEqual(saved.operatingContext.capabilities,[]);
    assert.deepEqual(saved.operatingContext.capabilityConfiguration.INSTALLATION,{team:'a'});
    const before=db.state.writes;await save([{key:'INVENTED',status:'ENABLED'}],400);assert.equal(db.state.writes,before);
  }
});

test('a settings save the database cancelled is tried once more; anything uncertain is not repeated',async()=>{
  const timeout={code:'57014',message:'canceling statement due to statement timeout'};
  async function save(failures){
    const db=database(),real=db.rpc;let calls=0,pauses=0;
    db.rpc=async(...args)=>{const error=failures[calls++];return error?{data:null,error}:real(...args);};
    const router=createOrganizationContextRouter(db,async()=>{pauses++;});
    const headers={authorization:'Bearer token','x-organization-id':'org','content-type':'application/json'};
    const response=await new Promise((resolve,reject)=>{let status=200;
      router.handle({method:'PUT',url:'/',headers,header:name=>headers[name.toLowerCase()],body:{profileName:'Operations',profileConfiguration:{},capabilities:[{key:'INSTALLATION',status:'ENABLED',configuration:{}}]}},
        {status(code){status=code;return this;},json(data){resolve({status,data});}},reject);});
    return {...response,calls,pauses,writes:db.state.writes};
  }
  for(const code of [timeout,{code:'55P03',message:'canceling statement due to lock timeout'},{code:'40P01',message:'deadlock detected'}]){
    const saved=await save([code]);
    assert.deepEqual([saved.status,saved.calls,saved.pauses,saved.writes],[200,2,1,1],code.code);
    assert.deepEqual(saved.data.operatingContext.capabilities,['INSTALLATION']);
  }
  const busy=await save([timeout,timeout,timeout]);
  assert.deepEqual([busy.status,busy.data.code,busy.calls,busy.writes],[503,'ORGANIZATION_CONTEXT_BUSY',2,0]);
  assert.match(busy.data.error,/nothing was changed/);
  for(const error of [{code:'57014',message:'canceling statement due to user request'},{code:'',message:'TypeError: fetch failed'},{code:'23502',message:'null value'}]){
    const failed=await save([error]);
    assert.deepEqual([failed.status,failed.data.code,failed.calls],[500,'ORGANIZATION_CONTEXT_UPDATE_FAILED',1],error.message);
  }
  const refused=await save([{code:'P0001',message:'ORGANIZATION_MANAGE_PERMISSION_REQUIRED'}]);
  assert.deepEqual([refused.status,refused.calls],[403,1]);
});

test('a delayed authentication refresh cannot send a settings save into the newly selected organisation',async()=>{
  const original={window:globalThis.window,fetch:globalThis.fetch,supabase:globalThis.__activationTestSupabase};
  let release,active='org-a';const session=new Promise(resolve=>{release=resolve;});let sent;
  globalThis.window={sessionStorage:{getItem:()=>active}};
  globalThis.__activationTestSupabase={auth:{getSession:()=>session}};
  globalThis.fetch=async(url,options)=>{sent={url,...options};return new Response(JSON.stringify({success:true}),{status:200});};
  try{
    const source=(await readFile(new URL('../client/src/lib/api.ts',import.meta.url),'utf8')).replace("import { supabase } from './supabase';",'const supabase = globalThis.__activationTestSupabase;').replace('./api-error-message',new URL('../client/src/lib/api-error-message.ts',import.meta.url).href);
    const {code}=transformSync(source,{loader:'ts',format:'esm'});
    const api=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
    const pending=api.apiPut('/organization/context',{capabilities:[]});
    active='org-b';release({data:{session:{access_token:'test-session'}},error:null});await pending;
    assert.equal(sent.headers['X-Organization-ID'],'org-a');
  }finally{globalThis.window=original.window;globalThis.fetch=original.fetch;globalThis.__activationTestSupabase=original.supabase;}
});
