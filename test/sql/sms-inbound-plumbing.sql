-- SMS plumbing: known customers are filed on their conversation; unknown senders are kept
-- only when the company chose to, as new contacts; STOP opts out; duplicates are not stored.
begin;
do $test$
declare org uuid:=gen_random_uuid();owner uuid:=gen_random_uuid();owner_member uuid:=gen_random_uuid();owner_role uuid;
 chanda uuid:=gen_random_uuid();conn uuid:=gen_random_uuid();dig text:=repeat('c',64);r text;n integer;stranger_contact uuid;
begin
 select id into strict owner_role from public.roles where key='OWNER';
 insert into public.actors(id) values(owner);
 insert into public.organizations(id,name,created_by_actor_id) values(org,'CI rollback sms plumbing',owner);
 insert into public.memberships(id,organization_id,actor_id,role_id) values(owner_member,org,owner,owner_role);
 insert into public.customers(id,organization_id,name,phone) values(chanda,org,'Chanda Mulenga','0977 123 456');
 insert into public.integration_connections(id,organization_id,connector_key,provider_key,auth_method,status,configuration,display_name,credential_ciphertext,sms_inbound_digest,sync_status)
  values(conn,org,'business-phone','PHONE_SMS_GATEWAY','API_KEY','ACTIVE',jsonb_build_object('environment','live','inbound_matching_approved_by',owner),'Business phone','cipher',dig,'CONNECTED');

 r:=public.customer_sms_inbound(org,conn,dig,'phone','+260977123456','phone-in:1','Token please',now());
 assert r='CUSTOMER', 'Known customer filed, got '||r;
 r:=public.customer_sms_inbound(org,conn,dig,'phone','+260977123456','phone-in:1','Token please',now());
 assert r='DUPLICATE', 'Resent notification not stored twice, got '||r;
 r:=public.customer_sms_inbound(org,conn,dig,'phone','+260955000111','phone-in:2','Do you install in Kitwe?',now());
 assert r='NOT_KEPT', 'Unknown sender not kept by default, got '||r;
 select count(*) into n from public.communication_contacts where organization_id=org and verification_status='UNMATCHED';
 assert n=0, 'No contact created for an unknown sender by default';

 update public.integration_connections set configuration=configuration||'{"keep_unknown_senders":true}' where id=conn;
 r:=public.customer_sms_inbound(org,conn,dig,'phone','+260955000111','phone-in:3','Do you install in Kitwe?',now());
 assert r='NEW_CONTACT', 'Kept as a new contact when the company chose to, got '||r;
 select id into stranger_contact from public.communication_contacts where organization_id=org and verification_status='UNMATCHED';
 assert stranger_contact is not null and (select customer_id from public.communication_contacts where id=stranger_contact) is null, 'Unlinked';
 r:=public.customer_sms_inbound(org,conn,dig,'phone','+260955000111','phone-in:4','stop',now());
 assert r='NEW_CONTACT' and not exists(select 1 from public.customer_message_opt_outs where organization_id=org), 'STOP from a stranger changes no customer';

 -- Staff link the new contact to Chanda; later texts from that number join her conversation.
 update public.communication_contacts set customer_id=chanda,verification_status='VERIFIED',verified_by_actor_id=owner,verified_at=now() where id=stranger_contact;
 r:=public.customer_sms_inbound(org,conn,dig,'phone','+260955000111','phone-in:5','Thanks',now());
 assert r='CUSTOMER', 'A linked contact files on the customer, got '||r;

 r:=public.customer_sms_inbound(org,conn,dig,'phone','+260977123456','phone-in:6','STOP',now());
 assert exists(select 1 from public.customer_message_opt_outs where organization_id=org and customer_id=chanda and channel='SMS' and withdrawn_at is null), 'STOP opts the customer out';

 r:=public.customer_sms_inbound(org,conn,repeat('d',64),'phone','+260977123456','phone-in:7','Wrong key',now());
 assert r='REFUSED', 'Wrong key refused, got '||r;
 r:=public.customer_sms_inbound(org,conn,dig,'phone','MTN MoMo','phone-in:8','You have received',now());
 assert r='IGNORED', 'Sender names are not phone numbers, got '||r;
 update public.integration_connections set provider_key='AFRICAS_TALKING_SMS' where id=conn;
 r:=public.customer_sms_inbound(org,conn,dig,'phone','+260977123456','phone-in:9','Hello',now());
 assert r='REFUSED', 'Africa''s Talking keeps its own rules, got '||r;
 raise notice 'sms inbound plumbing: ok';
end $test$;
rollback;
