import crypto from 'node:crypto';
import { Router,type Request,type Response } from 'express';
import type { SupabaseClient,User } from '@supabase/supabase-js';
import { createTenantContextResolver,TenantContextError } from '../platform/tenant/resolver.js';
function bearer(req:Request){const value=req.headers.authorization;return typeof value==='string'&&value.startsWith('Bearer ')?value.slice(7).trim():'';}
async function identity(db:SupabaseClient,value:string):Promise<User|null>{if(!value)return null;const {data,error}=await db.auth.getUser(value);return error||!data.user?.email_confirmed_at?null:data.user;}
export function createOrganizationWorkRoutingRouter(authDb:SupabaseClient,db:SupabaseClient):Router{
 const router=Router();const resolver=createTenantContextResolver(authDb);
 async function context(req:Request,additionalPermissions:string[]=[]){const accessToken=bearer(req);const user=await identity(authDb,accessToken);if(!user)throw new TenantContextError('UNAUTHENTICATED','A verified session is required');
  const tenant=await resolver.resolve({accessToken,organizationId:req.header('x-organization-id')||undefined,correlationId:req.header('x-correlation-id')||crypto.randomUUID(),requestId:req.header('x-request-id')||crypto.randomUUID(),source:'api'});
  if(!tenant.permissions.includes('work.routing.read')&&!tenant.permissions.includes('organization.manage')&&!additionalPermissions.some(permission=>tenant.permissions.includes(permission)))throw new TenantContextError('MEMBERSHIP_NOT_FOUND','Work routing read permission is required');
  return {user,tenant};
 }
 function fail(error:unknown,res:Response){if(error instanceof TenantContextError)return res.status(error.code==='UNAUTHENTICATED'?401:403).json({error:error.message,code:error.code});return res.status(500).json({error:'Work routing operation failed',code:'WORK_ROUTING_FAILED'});}
 function rpc(error:{message:string},res:Response){const map:Record<string,number>={ROUTING_ACTOR_NOT_ACTIVE_MEMBER:403,ROUTING_MANAGE_PERMISSION_REQUIRED:403,WORK_TEAM_ASSIGN_NOT_AUTHORIZED:403,ROUTING_RULE_INPUT_INVALID:400,ROUTING_TEAM_NOT_FOUND:404,ROUTING_SITE_NOT_FOUND:404,ROUTING_CUSTOMER_NOT_FOUND:404,ROUTING_RULE_NOT_FOUND:404,ROUTING_WORK_ITEM_NOT_FOUND_OR_CLOSED:404};const code=Object.keys(map).find(k=>error.message.includes(k));return res.status(code?map[code]:500).json({error:code||'WORK_ROUTING_FAILED',code:code||'WORK_ROUTING_FAILED'});}
 router.get('/teams',async(req,res)=>{try{
  const {tenant}=await context(req,['work.assign','work.routing.manage']);
  const {data,error}=await db.from('organization_teams').select('id,name,description,status').eq('organization_id',tenant.organizationId).eq('status','ACTIVE').order('name',{ascending:true});
  if(error)throw error;return res.json({teams:data??[]});
 }catch(error){return fail(error,res);}});
 router.get('/',async(req,res)=>{try{
  const {tenant}=await context(req);
  const [rules,teams,work,assignments]=await Promise.all([
   db.from('organization_work_routing_rules').select('id,name,rule_order,work_type,priority,site_id,customer_id,target_team_id,enabled,created_at').eq('organization_id',tenant.organizationId).order('rule_order',{ascending:true}),
   db.from('organization_teams').select('id,name,status').eq('organization_id',tenant.organizationId).eq('status','ACTIVE').order('name'),
   db.from('work_items').select('id,title,work_type,status,priority,created_at').eq('organization_id',tenant.organizationId).in('status',['OPEN','ASSIGNED','IN_PROGRESS']).order('created_at',{ascending:false}).limit(100),
   db.from('work_item_team_assignments').select('id,work_item_id,team_id,assignment_source,reason,assigned_at').eq('organization_id',tenant.organizationId).eq('status','ACTIVE'),
  ]);
  if(rules.error||teams.error||work.error||assignments.error)return res.status(500).json({error:'Work routing data could not be loaded',code:'WORK_ROUTING_LIST_FAILED'});
  const teamById=new Map((teams.data??[]).map((t:any)=>[t.id,t]));
  const assignmentByWork=new Map((assignments.data??[]).map((a:any)=>[a.work_item_id,{...a,team:teamById.get(a.team_id)??null}]));
  return res.json({organizationId:tenant.organizationId,canManage:tenant.permissions.includes('work.routing.manage')||tenant.permissions.includes('organization.manage'),canAssign:tenant.permissions.includes('work.assign')||tenant.permissions.includes('work.routing.manage')||tenant.permissions.includes('organization.manage'),rules:(rules.data??[]).map((r:any)=>({...r,targetTeam:teamById.get(r.target_team_id)??null})),teams:teams.data??[],workItems:(work.data??[]).map((w:any)=>({...w,teamAssignment:assignmentByWork.get(w.id)??null}))});
 }catch(error){return fail(error,res);}});
 router.post('/rules',async(req,res)=>{try{
  const {user,tenant}=await context(req);if(!tenant.permissions.includes('work.routing.manage')&&!tenant.permissions.includes('organization.manage'))return res.status(403).json({error:'Work routing management permission is required',code:'ROUTING_MANAGE_PERMISSION_REQUIRED'});
  const name=typeof req.body?.name==='string'?req.body.name.trim():'',teamId=typeof req.body?.targetTeamId==='string'?req.body.targetTeamId:'';
  if(!name||name.length>120||!/^\d+$/.test(String(req.body?.ruleOrder??100))||!teamId)return res.status(400).json({error:'Rule name, order and target team are required',code:'ROUTING_RULE_INPUT_INVALID'});
  const {data,error}=await db.rpc('server_create_work_routing_rule',{p_auth_user_id:user.id,p_organization_id:tenant.organizationId,p_name:name,p_rule_order:Number(req.body.ruleOrder??100),p_work_type:req.body.workType||null,p_priority:req.body.priority||null,p_site_id:null,p_customer_id:null,p_target_team_id:teamId});
  if(error)return rpc(error,res);return res.status(201).json({rule:data});
 }catch(error){return fail(error,res);}});
 router.patch('/rules/:ruleId',async(req,res)=>{try{
  const {user,tenant}=await context(req);if(!tenant.permissions.includes('work.routing.manage')&&!tenant.permissions.includes('organization.manage'))return res.status(403).json({error:'Work routing management permission is required',code:'ROUTING_MANAGE_PERMISSION_REQUIRED'});
  const id=req.params.ruleId;const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if(!uuid.test(id)||!uuid.test(req.body?.targetTeamId||''))return res.status(400).json({error:'Valid rule and target team IDs are required',code:'ROUTING_RULE_INPUT_INVALID'});
  const {data,error}=await db.rpc('server_update_work_routing_rule',{p_auth_user_id:user.id,p_organization_id:tenant.organizationId,p_rule_id:id,p_name:req.body.name??null,p_rule_order:req.body.ruleOrder??null,p_work_type:req.body.workType??null,p_priority:req.body.priority??null,p_site_id:req.body.siteId??null,p_customer_id:req.body.customerId??null,p_target_team_id:req.body.targetTeamId,p_enabled:req.body.enabled??null});
  if(error)return rpc(error,res);return res.json({rule:data});
 }catch(error){return fail(error,res);}});
 router.post('/assignments/:workItemId',async(req,res)=>{try{
  const {user,tenant}=await context(req);const workId=req.params.workItemId,teamId=typeof req.body?.teamId==='string'?req.body.teamId:'';
  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if(!uuid.test(workId)||!uuid.test(teamId))return res.status(400).json({error:'Valid work item and team IDs are required',code:'ROUTING_RULE_INPUT_INVALID'});
  const {data,error}=await db.rpc('server_assign_work_item_team',{p_auth_user_id:user.id,p_organization_id:tenant.organizationId,p_work_item_id:workId,p_team_id:teamId,p_reason:typeof req.body?.reason==='string'?req.body.reason.trim():null});
  if(error)return rpc(error,res);return res.json({assignment:data});
 }catch(error){return fail(error,res);}});
 return router;
}
