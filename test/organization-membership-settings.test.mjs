import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const migration = await readFile(new URL('../supabase/v2/migrations/134_server_authorized_membership_lifecycle.sql', import.meta.url), 'utf8');
const route = await readFile(new URL('../server/src/routes/organizationMembers.ts', import.meta.url), 'utf8');
const ui = await readFile(new URL('../client/src/components/PeopleTeamsSettings.tsx', import.meta.url), 'utf8');
const consoleSource = await readFile(new URL('../client/src/pages/Console.tsx', import.meta.url), 'utf8');

test('membership lifecycle RPCs are server-only and actor-bound', () => {
  assert.match(migration, /p_auth_user_id uuid/);
  assert.match(migration, /actor_has_org_permission/);
  assert.match(migration, /to service_role/);
  assert.match(migration, /from public,anon,authenticated/);
});
test('membership API requires verified identity and tenant management permission', () => {
  assert.match(route, /auth\.getUser\(token\)/);
  assert.match(route, /organization\.members\.manage/);
  assert.match(route, /server_update_organization_membership/);
  assert.match(route, /server_create_member_invitation/);
  assert.match(route, /server_revoke_member_invitation/);
  assert.match(route, /organization_invitations/);
});
test('role changes rely on the primary-role trigger without violating the one-primary constraint', () => {
  const deleteExtras = migration.indexOf('delete from public.membership_roles');
  const clearPrimary = migration.indexOf('update public.membership_roles set is_primary=false', deleteExtras);
  const updatePrimary = migration.indexOf('update public.memberships set role_id=v_role_id', clearPrimary);
  assert.ok(deleteExtras >= 0 && clearPrimary > deleteExtras && updatePrimary > clearPrimary);
  assert.doesNotMatch(migration, /insert into public\.membership_roles\(membership_id,role_id,is_primary\) values\(v_target\.id,v_role_id,true\)/);
});
test('people settings disclose non-delivery and keep owner transfer separate', async () => {
  assert.match(ui, /Email delivery is not configured/);
  assert.match(ui, /Contact Enerlectra to change the owner/);
  assert.match(ui, /REACTIVATE/);
  assert.match(ui, /REVOKE/);
  const acceptance = await readFile(new URL('../client/src/pages/AcceptOrganizationInvitation.tsx', import.meta.url), 'utf8');
  assert.match(acceptance, /organization\/members\/invitations\/accept/);
  assert.match(acceptance, /setActiveOrganizationId/);
  assert.match(migration, /server_revoke_member_invitation/);
  assert.match(ui, /No one is waiting to join/);
  assert.match(consoleSource, /<PeopleTeamsSettings key=\{permissionScope\} organizationId=\{organizationId\} userId=\{session\.user\.id\}/);
  assert.match(ui, /'X-Organization-ID': scope\.organizationId/);
  assert.match(ui, /await checkedSession\(scope\)/);
  assert.match(ui, /readOnly autoComplete="off"/);
  assert.match(consoleSource, /You don’t have access to these settings/);
  assert.match(consoleSource, /Checking your settings access/);
  assert.match(consoleSource, /We couldn’t check your settings access/);
});

function inviteAcceptanceFixture() {
  const code = 'a'.repeat(64);
  const fixture = {
    identities: { 'joined': {id:'owner-auth',email:'Receiver@example.test',email_confirmed_at:'now'}, 'other': {id:'other-auth',email:'receiver@example.test',email_confirmed_at:'now'}, 'unverified':{id:'owner-auth',email:'receiver@example.test'} },
    tables: {
      actors:[{id:'owner-actor',auth_user_id:'owner-auth',actor_type:'HUMAN',status:'ACTIVE'},{id:'other-actor',auth_user_id:'other-auth',actor_type:'HUMAN',status:'ACTIVE'}],
      organization_invitations: [],
      memberships:[{id:'existing-membership',organization_id:'invited-org',actor_id:'owner-actor',status:'ACTIVE'}],
      organizations:[{id:'invited-org',status:'ACTIVE',onboarding_state:'ACTIVE'},{id:'unrelated-org',status:'ACTIVE',onboarding_state:'ACTIVE'}],
    },
    auth:{getUser:async authToken=>({data:{user:fixture.identities[authToken]}})},
    rpcCalls:[],
    reads:[],
    rpc:async (procedure,args)=>{
      fixture.rpcCalls.push({procedure,args});
      return fixture.response || {error:{message:'INVITATION_INVALID_OR_EXPIRED'}};
    },
    from(table){
      fixture.reads.push(table);
      const predicates=[];
      return {select(columns){assert.ok(!columns.includes('!inner'), 'receipt checks must not infer an embedded relationship');return this;},eq(k,value){predicates.push(row=>row[k]===value);return this;},gte(k,value){predicates.push(row=>row[k]>=value);return this;},async maybeSingle(){return {data:fixture.tables[table].find(row=>predicates.every(fn=>fn(row)))||null};}};
    },
  };
  return {fixture,code};
}

async function acceptInvitation(fixture, code, authToken='joined'){
  const {createOrganizationMembersRouter}=await import('../server/src/routes/organizationMembers.ts');
  return new Promise((resolve,reject)=>{
    const router=createOrganizationMembersRouter(fixture,fixture);let status=200;
    const request={method:'POST',url:'/invitations/accept',headers:{authorization:'Bearer '+authToken},body:{token:code}};
    router.handle(request,{locals:{},status(value){status=value;return this;},json(body){resolve({status,body});}},reject);
  });
}

async function addAcceptedInvite(fixture, code, patch={}){
  const {createHash}=await import('node:crypto');
  fixture.tables.organization_invitations.push({organization_id:'invited-org',purpose:'MEMBER_INVITE',status:'ACCEPTED',
    email:'receiver@example.test',accepted_by_actor_id:'owner-actor',accepted_at:new Date().toISOString(),
    token_hash:createHash('sha256').update(code).digest('hex'),...patch});
}

test('retry after a lost invite receipt returns only the existing active membership',async()=>{
  const {fixture,code}=inviteAcceptanceFixture();
  await addAcceptedInvite(fixture,code);
  assert.deepEqual(await acceptInvitation(fixture,code),{status:200,body:{membership_id:'existing-membership',organization_id:'invited-org',status:'ACTIVE'}});
  assert.deepEqual(fixture.reads,['actors','organization_invitations','memberships','organizations']);
  assert.equal(fixture.rpcCalls.length,1);
  assert.equal(fixture.rpcCalls[0].procedure,'server_accept_member_invitation');
  assert.equal(fixture.tables.memberships.length,1);
});

test('normal join and permanent invitation errors retain their original responses',async()=>{
  const {fixture,code}=inviteAcceptanceFixture();
  fixture.response={data:{organization_id:'other-org'}};
  assert.deepEqual(await acceptInvitation(fixture,code),{status:200,body:{organization_id:'other-org'}});
  fixture.response={error:{message:'INVITATION_EMAIL_MISMATCH'}};
  const mismatch=await acceptInvitation(fixture,code);
  assert.equal(mismatch.status,403);
  assert.equal(mismatch.body.code,'INVITATION_EMAIL_MISMATCH');
  assert.deepEqual(fixture.reads,[]);
  assert.equal((await acceptInvitation(fixture,code,'unverified')).status,401);
  assert.equal(fixture.rpcCalls.length,2);
});

test('receipt requires the exact code, accepting verified actor, recent acceptance and current membership',async()=>{
  const scenarios = [
    {authToken:'other'},{differentCode:true},{receipt:{status:'REVOKED'}},{receipt:{purpose:'ORGANIZATION_CREATE'}},
    {receipt:{email:'different@example.test'}},{receipt:{accepted_at:new Date(Date.now()-31*60_000).toISOString()}},
    {membership:{status:'REVOKED'}},{organization:{status:'SUSPENDED'}},{organization:{onboarding_state:'PENDING'}},
    {organization:{id:'missing-org'}},
    {membership:{organization_id:'unrelated-org'}},{actor:{status:'REVOKED'}},
  ];
  for(const scenario of scenarios){
    const {fixture,code}=inviteAcceptanceFixture();
    await addAcceptedInvite(fixture,code,scenario.receipt);
    Object.assign(fixture.tables.memberships[0],scenario.membership);
    Object.assign(fixture.tables.actors[0],scenario.actor);
    Object.assign(fixture.tables.organizations[0],scenario.organization);
    const response=await acceptInvitation(fixture,scenario.differentCode?'b'.repeat(64):code,scenario.authToken);
    assert.equal(response.status,410,JSON.stringify(scenario));
    assert.equal(response.body.code,'INVITATION_INVALID_OR_EXPIRED');
    assert.ok(!('organization_id' in response.body));
  }
});
