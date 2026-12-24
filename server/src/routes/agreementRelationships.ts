import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';

const roles = ['PAYER', 'SERVICE_CONTACT', 'END_USER'] as const;
type Role = typeof roles[number];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const problems: Record<string, [number,string]> = {
  AGREEMENT_RELATIONSHIP_AUTHORITY_REQUIRED:[403,'You do not have access to these agreement relationships.'],
  AGREEMENT_RELATIONSHIPS_NOT_RELEASED:[409,'Agreement roles are not available in this deployment yet.'],
  AGREEMENT_RELATIONSHIP_DISABLED:[409,'This capability is not enabled.'],
  AGREEMENT_RELATIONSHIP_NOT_FOUND:[404,'The agreement or native record could not be found.'],
  AGREEMENT_RELATIONSHIP_LOCKED:[409,'An ended agreement cannot be changed.'],
  AGREEMENT_RELATIONSHIP_CONFLICT:[409,'This relationship changed. Reload before saving.'],
  AGREEMENT_RELATIONSHIP_INVALID:[422,'Choose a supported role and confirm its evidence.'],
  AGREEMENT_RELATIONSHIP_PARTY_NOT_FOUND:[422,'Choose an existing person or organisation from this workspace.'],
};

export function createAgreementRelationshipsRouter(authDb: SupabaseClient, db: SupabaseClient,
  released = () => process.env.AGREEMENT_OPERATING_RELATIONSHIPS_ENABLED === 'true') {
  const router=Router();
  const resolver=createTenantContextResolver(authDb);
  async function context(req:Request) {
    const token=req.header('authorization')??'';
    return resolver.resolve({accessToken: token.startsWith('Bearer ')?token.slice(7):'',
      organizationId:req.header('x-organization-id')||undefined,requestId:randomUUID(),correlationId:randomUUID(),source:'api'});
  }
  type Context=Awaited<ReturnType<typeof context>>;
  function error(res:Response,code:string) {
    const [status,message]=problems[code]??[503,'Agreement relationships could not be loaded or saved. Try again.'];
    return res.status(status).json({code,error:message});
  }
  function handle(res:Response,e:unknown) {
    if(e instanceof TenantContextError)return res.status(e.code==='UNAUTHENTICATED'?401:403).json({code:e.code,error:e.message});
    const message=(e as {message?:string})?.message;
    const code=Object.keys(problems).find(k=>message?.includes(k));
    return error(res,code??'AGREEMENT_RELATIONSHIP_UNAVAILABLE');
  }
  const all=(t:Context, permissions:readonly string[])=>permissions.every(p=>t.permissions.includes(p));
  const enabled=(t:Context,key:string)=>t.operatingContext.capabilities.includes(key);
  const managementAccess=['organization.manage','customer.read','relationship.read','relationship.write'];
  async function latest(org:string, agreement:string, role:Role, management=false) {
    // Outside agreement administration no evidence reference or staff attribution is sent.
    const fields='revision,party_id,party_label'+(management?',evidence_reference,recorded_at,recorded_by':'');
    const q=await db.from('agreement_operating_relationships').select(fields).eq('organization_id',org)
      .eq('contract_id',agreement).eq('role_key',role).order('revision',{ascending:false}).limit(1).maybeSingle();
    if(q.error)throw q.error;
    return q.data as unknown as {revision:number;party_id:string|null;party_label:string|null;evidence_reference?:string;recorded_at?:string;recorded_by?:string}|null;
  }

  router.get('/contracts/:id/operating-relationships',async(req,res)=>{
    res.set('Cache-Control','private,no-store');
    if(!released())return error(res,'AGREEMENT_RELATIONSHIPS_NOT_RELEASED');
    try {
      const t=await context(req);
      if(!enabled(t,'CONTRACT_MANAGEMENT'))return error(res,'AGREEMENT_RELATIONSHIP_DISABLED');
      if(!all(t,managementAccess))return error(res,'AGREEMENT_RELATIONSHIP_AUTHORITY_REQUIRED');
      if(!uuid.test(req.params.id))return error(res,'AGREEMENT_RELATIONSHIP_INVALID');
      const agreement=await db.from('contracts').select('status').eq('organization_id',t.organizationId).eq('id',req.params.id).maybeSingle();
      if(agreement.error)throw agreement.error;
      if(!agreement.data)return error(res,'AGREEMENT_RELATIONSHIP_NOT_FOUND');
      const relationships=await Promise.all(roles.map(async role=>({role,current:await latest(t.organizationId,req.params.id,role,true)})));
      return res.json({organizationId:t.organizationId,relationships,editable:!['EXPIRED','TERMINATED'].includes(agreement.data.status)});
    } catch(e) { return handle(res,e); }
  });

  router.post('/contracts/:id/operating-relationships',async(req,res)=>{
    res.set('Cache-Control','private,no-store');
    if(!released())return error(res,'AGREEMENT_RELATIONSHIPS_NOT_RELEASED');
    try {
      const t=await context(req);
      if(!enabled(t,'CONTRACT_MANAGEMENT'))return error(res,'AGREEMENT_RELATIONSHIP_DISABLED');
      if(!all(t,managementAccess))return error(res,'AGREEMENT_RELATIONSHIP_AUTHORITY_REQUIRED');
      const b=req.body;
      if(!uuid.test(req.params.id)||!b||typeof b!=='object'||Array.isArray(b)
        ||Object.keys(b).some(k=>!['role','partyId','reference','expectedRevision'].includes(k))
        ||!roles.includes(b.role)||!(b.partyId===null||(typeof b.partyId==='string'&&uuid.test(b.partyId)))
        ||typeof b.reference!=='string'||!b.reference.trim()||b.reference.trim().length>300
        ||!Number.isInteger(b.expectedRevision)||b.expectedRevision<0||b.expectedRevision>=2147483647)
        return error(res,'AGREEMENT_RELATIONSHIP_INVALID');
      const result=await db.rpc('record_agreement_operating_relationship',{p_org:t.organizationId,p_contract:req.params.id,
        p_actor:t.actorId,p_role:b.role,p_party:b.partyId,p_evidence:b.reference.trim(),p_expected_revision:b.expectedRevision});
      if(result.error)throw result.error;
      const saved=Array.isArray(result.data)?result.data[0]:result.data;
      if(!saved)return error(res,'AGREEMENT_RELATIONSHIP_UNAVAILABLE');
      return res.json({organizationId:t.organizationId,role:b.role,current:{revision:saved.revision,party_id:saved.party_id,
        party_label:saved.party_label,evidence_reference:saved.evidence_reference,recorded_at:saved.recorded_at}});
    } catch(e) { return handle(res,e); }
  });

  router.get('/contracts/:id/expected-payer',async(req,res)=>{
    res.set('Cache-Control','private,no-store');
    if(!released())return error(res,'AGREEMENT_RELATIONSHIPS_NOT_RELEASED');
    try {
      const t=await context(req);
      if(!enabled(t,'CONTRACT_MANAGEMENT'))return error(res,'AGREEMENT_RELATIONSHIP_DISABLED');
      if(!all(t,['organization.manage']))return error(res,'AGREEMENT_RELATIONSHIP_AUTHORITY_REQUIRED');
      if(!uuid.test(req.params.id))return error(res,'AGREEMENT_RELATIONSHIP_INVALID');
      const agreement=await db.from('contracts').select('id,status,effective_from,effective_to').eq('organization_id',t.organizationId).eq('id',req.params.id).maybeSingle();
      if(agreement.error)throw agreement.error;
      if(!agreement.data)return error(res,'AGREEMENT_RELATIONSHIP_NOT_FOUND');
      const today=new Date().toISOString().slice(0,10);
      const a=agreement.data;
      const active=a.status==='ACTIVE'&&(!a.effective_from||a.effective_from<=today)&&(!a.effective_to||a.effective_to>=today);
      const payer=active?await latest(t.organizationId,req.params.id,'PAYER'):null;
      return res.json({organizationId:t.organizationId,payer:payer?.party_id?payer:null});
    } catch(e) { return handle(res,e); }
  });

  router.get('/:service/records/:id/agreement-service-contact',async(req,res)=>{
    res.set('Cache-Control','private,no-store');
    if(!released())return error(res,'AGREEMENT_RELATIONSHIPS_NOT_RELEASED');
    try {
      const t=await context(req);
      const service=req.params.service;
      if(!['CUSTOMER_SUPPORT','WARRANTY'].includes(service)||!uuid.test(req.params.id))return error(res,'AGREEMENT_RELATIONSHIP_INVALID');
      if(!enabled(t,'CONTRACT_MANAGEMENT')||!enabled(t,service))return error(res,'AGREEMENT_RELATIONSHIP_DISABLED');
      if(!all(t,['customer.read','work.execute']))return error(res,'AGREEMENT_RELATIONSHIP_AUTHORITY_REQUIRED');
      const table=service==='WARRANTY'?'warranty_claims':'customer_support_cases';
      const record=await db.from(table).select('id,customer_id,site_id,owner_id,status').eq('organization_id',t.organizationId).eq('id',req.params.id).maybeSingle();
      if(record.error)throw record.error;
      if(!record.data)return error(res,'AGREEMENT_RELATIONSHIP_NOT_FOUND');
      const r=record.data;
      if(r.owner_id!==t.actorId&&!all(t,['work.assign']))return error(res,'AGREEMENT_RELATIONSHIP_AUTHORITY_REQUIRED');
      const result=(status:string,contact:Awaited<ReturnType<typeof latest>>=null)=>res.json({organizationId:t.organizationId,status,contact});
      if(['CLOSED','RESOLVED','REJECTED'].includes(r.status))return result('CLOSED');
      if(!r.customer_id||!r.site_id)return result('NO_SCOPED_AGREEMENT');
      const today=new Date().toISOString().slice(0,10);
      const candidates=await db.from('contracts').select('id')
        .eq('organization_id',t.organizationId).eq('customer_id',r.customer_id).eq('site_id',r.site_id).eq('status','ACTIVE')
        // Both optional bounds belong to one PostgREST logic parameter.
        .or(`and(or(effective_from.is.null,effective_from.lte.${today}),or(effective_to.is.null,effective_to.gte.${today}))`).limit(2);
      if(candidates.error)throw candidates.error;
      if(candidates.data?.length!==1)return result(candidates.data?.length?'AMBIGUOUS_AGREEMENT':'NO_SCOPED_AGREEMENT');
      const contact=await latest(t.organizationId,candidates.data[0].id,'SERVICE_CONTACT');
      return contact?.party_id?result('CONFIRMED',contact):result('NO_CONFIRMED_CONTACT');
    } catch(e) { return handle(res,e); }
  });
  return router;
}
