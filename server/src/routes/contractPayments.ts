import crypto from 'node:crypto';
import {Router} from 'express';
import type {SupabaseClient} from '@supabase/supabase-js';
import {createTenantContextResolver,TenantContextError} from '../platform/tenant/resolver.js';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const errors:Record<string,[number,string]>={
 CONTRACT_PAYMENT_AUTHORITY_REQUIRED:[403,'Payment terms require organisation management access.'],
 CAPABILITY_NOT_ENABLED:[409,'Contract management is not enabled.'],COLLECTIONS_NOT_ENABLED:[409,'Enable Collections before adding this payment.'],
 CONTRACT_NOT_FOUND:[404,'Contract not found.'],CONTRACT_PAYMENT_TERM_NOT_FOUND:[404,'Payment term not found.'],
 CONTRACT_PAYMENT_TERM_CONFLICT:[409,'That payment reference was already used for different terms. Refresh and try again.'],
 CONTRACT_PAYMENT_INVALID:[422,'Check the payment description, amount, currency, date and agreement reference.'],
 CONTRACT_PAYMENTS_LOCKED:[409,'Payment terms cannot be changed on an ended contract.'],
 CONTRACT_PAYMENT_ALREADY_ISSUED:[409,'This payment is already in Payment follow-ups. Its agreed terms cannot be changed here.'],
 CONTRACT_PAYMENT_ACTIVE_REQUIRED:[409,'Activate the contract before adding its payments to Collections.'],
 CONTRACT_PAYMENT_CUSTOMER_REQUIRED:[409,'This contract needs a customer before its payments can be added to Collections.'],
 CONTRACT_PAYMENT_CANCELLED:[409,'A cancelled payment term cannot be added to Collections.'],
};
export function createContractPaymentsRouter(authDb:SupabaseClient,serviceDb:SupabaseClient){
 const router=Router({mergeParams:true}),resolver=createTenantContextResolver(authDb);
 router.use(async(req,res,next)=>{try{
  const auth=req.header('authorization')||'';
  const t=await resolver.resolve({accessToken:auth.startsWith('Bearer ')?auth.slice(7):'',organizationId:req.header('x-organization-id')||undefined,requestId:crypto.randomUUID(),correlationId:crypto.randomUUID(),source:'api'});
  if(!t.operatingContext.capabilities.includes('CONTRACT_MANAGEMENT'))return res.status(409).json({code:'CAPABILITY_NOT_ENABLED',error:'Contract management is not enabled.'});
  if(!t.permissions.includes('organization.manage'))return res.status(403).json({code:'CONTRACT_PAYMENT_AUTHORITY_REQUIRED',error:errors.CONTRACT_PAYMENT_AUTHORITY_REQUIRED[1]});
  const contractId=(req.params as Record<string,string>).contractId;
  if(!uuid.test(contractId))return res.status(400).json({code:'CONTRACT_PAYMENT_INVALID',error:'Invalid contract link.'});
  res.locals.contractTenant=t;res.locals.contractId=contractId;next();
 }catch(error){if(error instanceof TenantContextError)return res.status(error.code==='UNAUTHENTICATED'?401:403).json({error:error.message,code:error.code});next(error);}});
 router.get('/',async(req,res,next)=>{try{
  const t=res.locals.contractTenant;
  const contract=await serviceDb.from('contracts').select('id,status,customer_id').eq('organization_id',t.organizationId).eq('id',res.locals.contractId).maybeSingle();
  if(contract.error)throw contract.error;if(!contract.data)return res.status(404).json({code:'CONTRACT_NOT_FOUND',error:'Contract not found.'});
  const terms=await serviceDb.from('contract_payment_terms').select('*').eq('organization_id',t.organizationId).eq('contract_id',res.locals.contractId).order('created_at').order('id');
  if(terms.error)throw terms.error;
  const collectionsEnabled=t.operatingContext.capabilities.includes('COLLECTIONS');
  const ids=(terms.data||[]).map(term=>term.collection_obligation_id).filter(Boolean);
  let obligations:any[]=[];
  if(collectionsEnabled&&ids.length){const result=await serviceDb.from('collection_obligations').select('id,status,amount_due,amount_allocated,currency').eq('organization_id',t.organizationId).in('id',ids);if(result.error)throw result.error;obligations=result.data||[];}
  return res.json({terms:terms.data||[],obligations,collectionsEnabled,contract:contract.data});
 }catch(error){next(error);}});
 router.post('/:action',async(req,res,next)=>{try{
  const t=res.locals.contractTenant,b=req.body;
  const action=({create:'CREATE',cancel:'CANCEL',issue:'ISSUE'} as Record<string,string>)[req.params.action];
  if(!action||!b||typeof b!=='object'||Array.isArray(b)||typeof b.id!=='string'||!uuid.test(b.id))return res.status(422).json({code:'CONTRACT_PAYMENT_INVALID',error:'Valid payment details are required.'});
  if(action==='ISSUE'&&!t.operatingContext.capabilities.includes('COLLECTIONS'))return res.status(409).json({code:'COLLECTIONS_NOT_ENABLED',error:errors.COLLECTIONS_NOT_ENABLED[1]});
  const {id,...payload}=b;
  const result=await serviceDb.rpc('change_contract_payment_term',{p_organization_id:t.organizationId,p_contract_id:res.locals.contractId,p_actor_id:t.actorId,p_term_id:id,p_action:action,p_payload:payload});
  if(result.error){const key=Object.keys(errors).find(key=>result.error.message?.includes(key));if(key)return res.status(errors[key][0]).json({code:key,error:errors[key][1]});throw result.error;}
  return res.json({term:Array.isArray(result.data)?result.data[0]:result.data});
 }catch(error){next(error);}});
 router.use((error:unknown,_req:any,res:any,_next:any)=>res.status(500).json({code:'CONTRACT_PAYMENTS_FAILED',error:'Payment terms could not be loaded or saved. Try again.'}));
 return router;
}
