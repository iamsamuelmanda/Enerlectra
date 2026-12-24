import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';

const invitationRecoveryWindowMs = 30 * 60 * 1000;
function bearer(req: Request): string { const v=req.headers.authorization; return typeof v==='string'&&v.startsWith('Bearer ')?v.slice(7).trim():''; }
function verifiedIdentity(db: SupabaseClient,token:string):Promise<User|null>{
 if(!token)return Promise.resolve(null);
 return db.auth.getUser(token).then(({data,error})=>error||!data.user?.id||!data.user.email||!data.user.email_confirmed_at?null:data.user);
}
export function createOrganizationMembersRouter(authDb:SupabaseClient,serviceDb:SupabaseClient):Router{
 const router=Router(); const resolver=createTenantContextResolver(authDb);
 async function context(req:Request){
  const token=bearer(req); const user=await verifiedIdentity(authDb,token);
  if(!user)throw new TenantContextError('UNAUTHENTICATED','A verified session is required');
  const tenant=await resolver.resolve({accessToken:token,organizationId:req.header('x-organization-id')||undefined,
   correlationId:req.header('x-correlation-id')||crypto.randomUUID(),requestId:req.header('x-request-id')||crypto.randomUUID(),source:'api'});
  if(!tenant.permissions.includes('organization.manage')&&!tenant.permissions.includes('organization.members.manage'))
   throw new TenantContextError('MEMBERSHIP_NOT_FOUND','Membership management permission is required');
  return {user,tenant};
 }
 function fail(error:unknown,res:Response){
  if(error instanceof TenantContextError)return res.status(error.code==='UNAUTHENTICATED'?401:403).json({error:error.message,code:error.code});
  return res.status(500).json({error:'Organization membership operation failed',code:'MEMBERSHIP_OPERATION_FAILED'});
 }
 function rpcFailure(error:{message:string},res:Response){
  const codes:Record<string,number>={ACTOR_INACTIVE:403,MEMBERSHIP_MANAGE_PERMISSION_REQUIRED:403,MEMBERSHIP_NOT_FOUND:404,
   MEMBER_ALREADY_PRESENT:409,FINAL_OWNER_CANNOT_BE_REMOVED:409,INVITATION_ROLE_NOT_ALLOWED:400,INVITATION_ALREADY_PENDING:409,INVITATION_NOT_FOUND:404,INVITATION_NOT_PENDING:409,
   MEMBERSHIP_ROLE_NOT_ALLOWED:400,MEMBERSHIP_ROLE_NOT_FOUND:503,OWNER_ROLE_MISSING:503,OWNER_ROLE_REQUIRES_TRANSFER:409,INVALID_MEMBER_INVITATION:400,
   INVITATION_INVALID_OR_EXPIRED:410,INVITATION_EMAIL_MISMATCH:403,ORGANIZATION_NOT_ACTIVE:409,VERIFIED_AUTH_IDENTITY_AND_TOKEN_REQUIRED:400};
  const code=Object.keys(codes).find(k=>error.message.includes(k));
  return res.status(code?codes[code]:500).json({error:code?'Membership operation was rejected':'Membership operation failed',code:code??'MEMBERSHIP_OPERATION_FAILED'});
 }
 router.get('/',async(req,res)=>{
  try{
   const {tenant}=await context(req);
   const {data,error}=await serviceDb.from('memberships').select('id,organization_id,actor_id,status,created_at,updated_at,actors!inner(id,display_name,email,status),membership_roles(role_id,is_primary,roles!inner(key,name))')
    .eq('organization_id',tenant.organizationId).order('created_at',{ascending:true});
   if(error)return res.status(500).json({error:'Member directory could not be loaded',code:'MEMBER_DIRECTORY_FAILED'});
   const members=(data??[]).map((r:any)=>({membershipId:r.id,actorId:r.actor_id,name:r.actors?.display_name??null,email:r.actors?.email??null,
    actorStatus:r.actors?.status??null,membershipStatus:r.status,
    roles:(r.membership_roles??[]).map((a:any)=>({key:a.roles?.key,name:a.roles?.name,primary:a.is_primary===true})).filter((x:any)=>x.key),
    createdAt:r.created_at,updatedAt:r.updated_at}));
   return res.json({organizationId:tenant.organizationId,members});
  }catch(e){return fail(e,res);}
 });
 router.post('/invitations',async(req,res)=>{
  try{
   const {user,tenant}=await context(req);
   const email=typeof req.body?.email==='string'?req.body.email.trim().toLowerCase():'';
   const roleKey=typeof req.body?.roleKey==='string'?req.body.roleKey.trim().toUpperCase():'';
   if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>320)return res.status(400).json({error:'A valid email address is required',code:'INVALID_MEMBER_EMAIL'});
   if(!['OPERATOR','TECHNICIAN','FINANCE','VIEWER'].includes(roleKey))return res.status(400).json({error:'Choose a supported non-owner role',code:'INVALID_MEMBER_ROLE'});
   const {data,error}=await serviceDb.rpc('server_create_member_invitation',{p_auth_user_id:user.id,p_organization_id:tenant.organizationId,p_email:email,p_role_key:roleKey});
   if(error)return rpcFailure(error,res);
   return res.status(201).json({invitation:data,delivery:'NOT_SENT'});
  }catch(e){return fail(e,res);}
 });

 router.get('/invitations',async(req,res)=>{
  try{
   const {tenant}=await context(req);
   const {data,error}=await serviceDb.from('organization_invitations')
    .select('id,email,status,created_at,expires_at,accepted_at')
    .eq('organization_id',tenant.organizationId).eq('purpose','MEMBER_INVITE')
    .order('created_at',{ascending:false});
   if(error)return res.status(500).json({error:'Invitation list could not be loaded',code:'INVITATION_LIST_FAILED'});
   return res.json({invitations:data??[]});
  }catch(e){return fail(e,res);}
 });
 router.post('/invitations/:invitationId/revoke',async(req,res)=>{
  try{
   const {user,tenant}=await context(req); const id=req.params.invitationId;
   if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))
    return res.status(400).json({error:'A valid invitation ID is required',code:'INVALID_INVITATION_ID'});
   const {data,error}=await serviceDb.rpc('server_revoke_member_invitation',{
    p_auth_user_id:user.id,p_organization_id:tenant.organizationId,p_invitation_id:id
   });
   if(error)return rpcFailure(error,res);
   return res.json({success:true,invitation:data});
  }catch(e){return fail(e,res);}
 });
 // Acceptance consumes the token. If its HTTP receipt was lost, the same
 // verified actor can read a recent receipt without a second membership write.
 async function recoverAcceptedInvitation(user:User,token:string) {
  const {data:actor,error:actorError}=await serviceDb.from('actors').select('id')
   .eq('auth_user_id',user.id).eq('actor_type','HUMAN').eq('status','ACTIVE').maybeSingle();
  if(actorError)throw actorError;
  if(!actor?.id)return null;
  const {data:invitation,error:invitationError}=await serviceDb.from('organization_invitations').select('organization_id')
   .eq('token_hash',crypto.createHash('sha256').update(token).digest('hex')).eq('purpose','MEMBER_INVITE')
   .eq('status','ACCEPTED').eq('accepted_by_actor_id',actor.id).eq('email',user.email!.trim().toLowerCase())
   .gte('accepted_at',new Date(Date.now()-invitationRecoveryWindowMs).toISOString()).maybeSingle();
  if(invitationError)throw invitationError;
  if(!invitation?.organization_id)return null;
  const organizationId=invitation.organization_id;
  const {data:membership,error:membershipError}=await serviceDb.from('memberships')
   .select('id,organization_id,status').eq('organization_id',organizationId)
   .eq('actor_id',actor.id).eq('status','ACTIVE').maybeSingle();
  if(membershipError)throw membershipError;
  if(!membership?.id)return null;
  // Resolve the organisation by the trusted ID on the exact accepted invite.
  // Do not ask PostgREST to infer an ambiguous membership relationship.
  const {data:organization,error:organizationError}=await serviceDb.from('organizations').select('id')
   .eq('id',organizationId).eq('status','ACTIVE').eq('onboarding_state','ACTIVE').maybeSingle();
  if(organizationError)throw organizationError;
  if(!organization?.id)return null;
  return {membership_id:membership.id,organization_id:membership.organization_id,status:membership.status};
 }
 router.post('/invitations/accept',async(req,res)=>{
  try{
   const user=await verifiedIdentity(authDb,bearer(req));
   if(!user)return res.status(401).json({error:'A verified session is required',code:'UNAUTHENTICATED'});
   const token=typeof req.body?.token==='string'?req.body.token.trim():'';
   if(token.length<32||token.length>256)return res.status(400).json({error:'A valid invitation token is required',code:'INVITATION_TOKEN_INVALID'});
   const {data,error}=await serviceDb.rpc('server_accept_member_invitation',{
    p_auth_user_id:user.id,p_verified_email:user.email,p_token:token
   });
   if(error){
    if(error.message.includes('INVITATION_INVALID_OR_EXPIRED')){
     const receipt=await recoverAcceptedInvitation(user,token);
     if(receipt)return res.json(receipt);
    }
    return rpcFailure(error,res);
   }
   return res.json(data);
  }catch(e){return fail(e,res);}
 });


 router.get('/roles',async(req,res)=>{
  try{
   const {tenant}=await context(req);
   if(!tenant.permissions.includes('organization.manage')&&!tenant.permissions.includes('organization.members.manage'))
    return res.status(403).json({error:'Forbidden',code:'MISSING_PERMISSION',permission:'organization.members.manage'});
   const [rolesResult,permissionsResult,assignmentsResult]=await Promise.all([
    serviceDb.from('roles').select('id,key,name,description').order('name',{ascending:true}),
    serviceDb.from('permissions').select('id,key,description').order('key',{ascending:true}),
    serviceDb.from('role_permissions').select('role_id,permission_id'),
   ]);
   if(rolesResult.error||permissionsResult.error||assignmentsResult.error)
    return res.status(500).json({error:'Role permission catalogue could not be loaded',code:'ROLE_PERMISSION_CATALOGUE_FAILED'});
   const permissionById=new Map((permissionsResult.data??[]).map((item:any)=>[item.id,{key:item.key,description:item.description}]));
   const permissionsByRole=new Map<string,Array<{key:string;description:string|null}>>();
   for(const assignment of assignmentsResult.data??[]){
    const permission=permissionById.get(assignment.permission_id);
    if(!permission)continue;
    const current=permissionsByRole.get(assignment.role_id)??[];
    current.push(permission as {key:string;description:string|null});
    permissionsByRole.set(assignment.role_id,current);
   }
   return res.json({organizationId:tenant.organizationId,roles:(rolesResult.data??[]).map((role:any)=>({
    key:role.key,name:role.name,description:role.description,
    permissions:(permissionsByRole.get(role.id)??[]).sort((a,b)=>a.key.localeCompare(b.key)),
   }))});
  }catch(e){return fail(e,res);}
 });

 router.patch('/:membershipId',async(req,res)=>{
  try{
   const {user,tenant}=await context(req); const id=req.params.membershipId;
   if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))
    return res.status(400).json({error:'A valid membership ID is required',code:'INVALID_MEMBERSHIP_ID'});
   const operation=req.body?.operation; const roleKey=typeof req.body?.roleKey==='string'?req.body.roleKey.trim().toUpperCase():null;
   if(!['SUSPEND','REVOKE','REACTIVATE','ROLE'].includes(operation))return res.status(400).json({error:'Unsupported membership operation',code:'INVALID_MEMBERSHIP_OPERATION'});
   if(operation==='ROLE'&&!['OPERATOR','TECHNICIAN','FINANCE','VIEWER'].includes(roleKey??''))return res.status(400).json({error:'Choose a supported non-owner role',code:'INVALID_MEMBER_ROLE'});
   const {data,error}=await serviceDb.rpc('server_update_organization_membership',{p_auth_user_id:user.id,p_organization_id:tenant.organizationId,p_membership_id:id,p_operation:operation,p_role_key:roleKey});
   if(error)return rpcFailure(error,res);
   return res.json({success:true,membership:data});
  }catch(e){return fail(e,res);}
 });
 return router;
}
