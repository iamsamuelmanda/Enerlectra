import type {SupabaseClient} from '@supabase/supabase-js';
import {getPawapayDeposit,type FetchLike} from './pawapayMobileMoneyAdapter.js';
import {decryptConnectorCredentials} from './integrationCredentialVault.js';
import {pawapayEnvironmentOf,pawapayEnvironmentAllowed,PAWAPAY_PROVIDER_KEY} from './pawapayCollections.js';
import {testMoneyMayReduceBalance} from './providerPayments.js';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Lease={organization_id:string,connection_id:string,reference:string,status:string,environment:string|null,lease_token:string};
type Options={env?:NodeJS.ProcessEnv,fetchImpl?:FetchLike,limit?:number,onError?:(e:unknown)=>void};
function valid(l:any):l is Lease{return !!l&&uuid.test(l.organization_id)&&uuid.test(l.connection_id)&&uuid.test(l.lease_token)&&typeof l.reference==='string'&&l.reference.length>=1&&l.reference.length<=100&&['pending','successful','failed'].includes(l.status)&&(l.environment===null||['sandbox','production'].includes(l.environment));}
async function claim(db:SupabaseClient):Promise<Lease|null>{
 const {data,error}=await db.rpc('claim_payment_watch',{p_limit:1,p_lease_seconds:120});
 if(error||!Array.isArray(data)||data.length>1||data.some(x=>!valid(x)))throw Error('PAYMENT_WATCH_CLAIM_FAILED');
 return data[0]??null;
}
async function finish(db:SupabaseClient,l:Lease,result:unknown,env:NodeJS.ProcessEnv){
 const {data,error}=await db.rpc('finish_payment_watch',{p_org:l.organization_id,p_connection:l.connection_id,p_reference:l.reference,p_lease:l.lease_token,p_result:result,p_test_balance:testMoneyMayReduceBalance(l.organization_id,env)});
 if(error||!data||typeof data.accepted!=='boolean')throw Error('PAYMENT_WATCH_FINISH_FAILED');
 return data.accepted;
}
export async function runDurablePaymentWatch(db:SupabaseClient, options:Options={}){
 const env=options.env??process.env,onError=options.onError??(()=>undefined);
 let checked=0,failed=0;
 // One active claim per invocation, never a queue of expiring leases.
 for(let i=0;i<Math.min(Math.max(options.limit??3,1),5);i++){
  const l=await claim(db);if(!l)break;
  let result:unknown=null,providerFailed=false;
  try{
   if(l.status==='pending'){
    const {data:connection,error}=await db.from('integration_connections').select('id,organization_id,connector_key,provider_key,status,credential_ciphertext,access_scopes,configuration').eq('organization_id',l.organization_id).eq('id',l.connection_id).eq('status','ACTIVE').maybeSingle();
    const environment=connection?pawapayEnvironmentOf(connection):null;
    if(error||!connection||connection.organization_id!==l.organization_id||connection.id!==l.connection_id||connection.provider_key!==PAWAPAY_PROVIDER_KEY||!environment||!connection.credential_ciphertext||connection.access_scopes?.read!==true||env.PAWAPAY_STOP==='true'||!pawapayEnvironmentAllowed(environment,env)|| (l.environment&&l.environment!==environment))throw Error('PAYMENT_ACCOUNT_NOT_READY');
    const credentials=decryptConnectorCredentials(connection.credential_ciphertext);
    if(typeof credentials.api_token!=='string'||!credentials.api_token)throw Error('PAYMENT_ACCOUNT_KEY_UNAVAILABLE');
    const state=await getPawapayDeposit({token:credentials.api_token,environment,depositId:l.reference,fetchImpl:options.fetchImpl});
    result={environment,status:state.localStatus,amount:state.amount,currency:state.currency,operator:state.operator,
      providerReference:state.providerTransactionId,failureReason:state.localStatus==='failed'?(state.failureCode??'PAWAPAY_DEPOSIT_FAILED'):null,
      payload:state.found?state.payload:{},completedAt:state.completedAt};
   }
  }catch(e){providerFailed=true;onError(e);}
  // A provider outage still receives bounded retry cooldown; a terminal callback
  // received concurrently can be posted here by the same canonical RPC.
  try{if(await finish(db,l,result,env)&&!providerFailed)checked++;else failed++;}
  catch(e){failed++;onError(e);} // lease expires naturally if DB unavailable
 }
 return {checked,failed};
}
