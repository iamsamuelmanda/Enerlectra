-- Designated isolated project only. Roll back every fixture.
begin;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
do $test$
declare org uuid:=gen_random_uuid();actor uuid:=gen_random_uuid();member uuid:=gen_random_uuid();role_id uuid;conn uuid;
begin
 select id into strict role_id from public.roles where key='OWNER';
 insert into public.actors(id) values(actor);
 insert into public.organizations(id,name,created_by_actor_id) values(org,'CI rollback disconnect',actor);
 insert into public.memberships(id,organization_id,actor_id,role_id) values(member,org,actor,role_id);
 insert into public.integration_connections(organization_id,connector_key,provider_key,display_name,auth_method,credential_digest,status,sync_status)
 values(org,'google-ci','GOOGLE_WORKSPACE','CI Google account','OAUTH2',repeat('a',64),'ACTIVE','PENDING_AUTH') returning id into conn;
 -- What the disconnect route writes.
 update public.integration_connections set status='REVOKED',credential_ciphertext=null,sync_status='REVOKED',
  configuration=configuration||jsonb_build_object('disconnected_at',now()),updated_at=now() where id=conn;
 assert (select status='REVOKED' and sync_status='REVOKED' and credential_ciphertext is null from public.integration_connections where id=conn),'Disconnect is saved';
 begin update public.integration_connections set sync_status='GONE' where id=conn;raise exception 'Expected unknown sync status to be refused';
 exception when check_violation then null;end;
 perform set_config('enerlectra.disconnect','disconnect saved and unknown sync statuses still refused',true);
end;
$test$;
select current_setting('enerlectra.disconnect') as verified;
rollback;
