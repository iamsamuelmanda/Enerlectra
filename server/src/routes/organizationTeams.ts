import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';

function bearer(req:Request):string{const value=req.headers.authorization;return typeof value==='string'&&value.startsWith('Bearer ')?value.slice(7).trim():'';}
async function identity(db:SupabaseClient,value:string):Promise<User|null>{if(!value)return null;const {data,error}=await db.auth.getUser(value);return error||!data.user?.email_confirmed_at?null:data.user;}

export function createOrganizationTeamsRouter(authDb:SupabaseClient,serviceDb:SupabaseClient):Router{
 const router=Router();const resolver=createTenantContextResolver(authDb);
 async function context(req:Request,permission:'team.read'|'team.manage'='team.read'){
  const accessToken=bearer(req);const user=await identity(authDb,accessToken);
  if(!user)throw new TenantContextError('UNAUTHENTICATED','A verified session is required');
  const tenant=await resolver.resolve({accessToken,organizationId:req.header('x-organization-id')||undefined,
   correlationId:req.header('x-correlation-id')||crypto.randomUUID(),requestId:req.header('x-request-id')||crypto.randomUUID(),source:'api'});
  if(!tenant.permissions.includes(permission)&&!tenant.permissions.includes('organization.manage'))
   throw new TenantContextError('MEMBERSHIP_NOT_FOUND','Team permission is required');
  return {user,tenant};
 }
 function fail(error:unknown,res:Response){if(error instanceof TenantContextError)return res.status(error.code==='UNAUTHENTICATED'?401:403).json({error:error.message,code:error.code});return res.status(500).json({error:'Team operation failed',code:'TEAM_OPERATION_FAILED'});}
 function rpc(error:{message:string},res:Response){
  const statuses:Record<string,number>={TEAM_INPUT_INVALID:400,TEAM_ACTOR_NOT_ACTIVE_MEMBER:403,TEAM_MANAGE_PERMISSION_REQUIRED:403,ORGANIZATION_NOT_ACTIVE:409,TEAM_NOT_FOUND:404,TEAM_NOT_FOUND_OR_INACTIVE:404,TEAM_STATUS_INVALID:400,TEAM_SUBJECT_NOT_ACTIVE_MEMBER:400,TEAM_MEMBER_NOT_FOUND:404,TEAM_MEMBER_ROLE_INVALID:400,TEAM_OPERATION_INVALID:400};
  const code=Object.keys(statuses).find(key=>error.message.includes(key));return res.status(code?statuses[code]:500).json({error:code||'TEAM_OPERATION_FAILED',code:code||'TEAM_OPERATION_FAILED'});
 }
 router.get('/',async(req,res)=>{try{
  const {tenant}=await context(req);
  const [{data,error},{data:membershipRows,error:membershipError}]=await Promise.all([
   serviceDb.from('organization_teams').select('id,name,description,status,created_at,updated_at').eq('organization_id',tenant.organizationId).order('name',{ascending:true}),
   serviceDb.from('organization_team_memberships').select('id,team_id,actor_id,membership_role,status,created_at').eq('organization_id',tenant.organizationId),
  ]);
  if(error||membershipError)return res.status(500).json({error:'Teams could not be loaded',code:'TEAM_LIST_FAILED'});
  const actorIds=[...new Set((membershipRows??[]).map((row:any)=>row.actor_id))];
  const {data:actors,error:actorsError}=actorIds.length?await serviceDb.from('actors').select('id,display_name,email').in('id',actorIds):{data:[],error:null};
  if(actorsError)return res.status(500).json({error:'Team member identities could not be loaded',code:'TEAM_MEMBERS_FAILED'});
  const actorById=new Map((actors??[]).map((actor:any)=>[actor.id,{id:actor.id,display_name:actor.display_name,email:actor.email}]));
  const membersByTeam=new Map<string,any[]>();
  for(const row of membershipRows??[]){const list=membersByTeam.get(row.team_id)??[];list.push({...row,actors:actorById.get(row.actor_id)??null});membersByTeam.set(row.team_id,list);}
  const teams=(data??[]).map((team:any)=>({...team,organization_team_memberships:membersByTeam.get(team.id)??[]}));
  return res.json({organizationId:tenant.organizationId,canManage:tenant.permissions.includes('team.manage')||tenant.permissions.includes('organization.manage'),teams});
 }catch(error){return fail(error,res);}});
 router.post('/',async(req,res)=>{try{
  const {user,tenant}=await context(req,'team.manage');const name=typeof req.body?.name==='string'?req.body.name.trim():'';
  const description=typeof req.body?.description==='string'?req.body.description.trim():null;
  if(!name||name.length>100)return res.status(400).json({error:'Team name must contain 1–100 characters',code:'TEAM_INPUT_INVALID'});
  const {data,error}=await serviceDb.rpc('server_create_organization_team',{p_auth_user_id:user.id,p_organization_id:tenant.organizationId,p_name:name,p_description:description});
  if(error)return rpc(error,res);return res.status(201).json({team:data});
 }catch(error){return fail(error,res);}});
 router.patch('/:teamId',async(req,res)=>{try{
  const {user,tenant}=await context(req,'team.manage');const id=req.params.teamId;
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))return res.status(400).json({error:'Invalid team ID',code:'TEAM_INPUT_INVALID'});
  const {data,error}=await serviceDb.rpc('server_update_organization_team',{p_auth_user_id:user.id,p_organization_id:tenant.organizationId,p_team_id:id,p_name:req.body?.name??null,p_description:req.body?.description??null,p_status:req.body?.status??null});
  if(error)return rpc(error,res);return res.json({team:data});
 }catch(error){return fail(error,res);}});
 router.post('/:teamId/members',async(req,res)=>{try{
  const {user,tenant}=await context(req,'team.manage');const teamId=req.params.teamId;const actorId=typeof req.body?.actorId==='string'?req.body.actorId:'';
  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if(!uuid.test(teamId)||!uuid.test(actorId))return res.status(400).json({error:'Valid team and actor IDs are required',code:'TEAM_INPUT_INVALID'});
  const operation=['ADD','ROLE','REMOVE'].includes(req.body?.operation)?req.body.operation:'ADD';
  const membershipRole=req.body?.membershipRole==='LEAD'?'LEAD':'MEMBER';
  const {data,error}=await serviceDb.rpc('server_set_organization_team_member',{p_auth_user_id:user.id,p_organization_id:tenant.organizationId,p_team_id:teamId,p_subject_actor_id:actorId,p_membership_role:membershipRole,p_operation:operation});
  if(error)return rpc(error,res);return res.json({membership:data});
 }catch(error){return fail(error,res);}});
 return router;
}
