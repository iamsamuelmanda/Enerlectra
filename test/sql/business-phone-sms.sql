-- Business phone: only texts from a saved customer number are kept, on that customer's conversation.
begin;
do $test$
declare org uuid:=gen_random_uuid();owner uuid:=gen_random_uuid();owner_member uuid:=gen_random_uuid();owner_role uuid;
 chanda uuid:=gen_random_uuid();twin_a uuid:=gen_random_uuid();twin_b uuid:=gen_random_uuid();conn uuid:=gen_random_uuid();
 dig text:=repeat('a',64);n integer;m record;
begin
 select id into strict owner_role from public.roles where key='OWNER';
 insert into public.actors(id) values(owner);
 insert into public.organizations(id,name,created_by_actor_id) values(org,'CI rollback business phone',owner);
 insert into public.memberships(id,organization_id,actor_id,role_id) values(owner_member,org,owner,owner_role);
 insert into public.customers(id,organization_id,name,phone) values(chanda,org,'Chanda Mulenga','0977 123 456');
 insert into public.customers(id,organization_id,name,phone) values(twin_a,org,'Shared A','0966000111'),(twin_b,org,'Shared B','+260966000111');
 insert into public.integration_connections(id,organization_id,connector_key,provider_key,auth_method,status,configuration,display_name,credential_ciphertext,sms_inbound_digest,sync_status)
  values(conn,org,'business-phone','PHONE_SMS_GATEWAY','API_KEY','ACTIVE',jsonb_build_object('environment','live','inbound_matching_approved_by',owner),'Business phone','cipher',dig,'CONNECTED');

 assert public.customer_phone_sms_receive(org,conn,dig,'+260977123456','phone-in:1','Hello, my lights are off',now()), 'A saved customer''s text is kept';
 select * into m from public.communication_messages where organization_id=org;
 assert m.direction='INBOUND' and m.delivery_status='RECEIVED' and m.provenance->>'source'='BUSINESS_PHONE_INBOUND', 'Stored as a received text';
 assert (select customer_id from public.communication_contacts where id=m.contact_id)=chanda, 'On Chanda''s conversation';
 assert (select verified_by_actor_id from public.communication_contacts where id=m.contact_id)=owner, 'Approved by the admin who connected the phone';
 assert not public.customer_phone_sms_receive(org,conn,dig,'+260977123456','phone-in:1','Hello, my lights are off',now()), 'A resent notification is not stored twice';

 assert not public.customer_phone_sms_receive(org,conn,dig,'+260955999888','phone-in:2','Personal message',now()), 'Unknown numbers are not stored';
 assert not public.customer_phone_sms_receive(org,conn,dig,'+260966000111','phone-in:3','Which of us?',now()), 'A number on two customers is not guessed';
 assert not public.customer_phone_sms_receive(org,conn,repeat('b',64),'+260977123456','phone-in:4','Wrong key',now()), 'Wrong key refused';
 select count(*) into n from public.communication_messages where organization_id=org;
 assert n=1, 'Only the one customer text is stored, got '||n;

 assert public.customer_phone_sms_receive(org,conn,dig,'+260977123456','phone-in:5','stop',now()), 'STOP is kept';
 assert exists(select 1 from public.customer_message_opt_outs where organization_id=org and customer_id=chanda and channel='SMS' and withdrawn_at is null and origin='SMS_STOP'), 'STOP opts the customer out of SMS';

 update public.memberships set status='SUSPENDED' where id=owner_member;
 assert not public.customer_phone_sms_receive(org,conn,dig,'+260977123456','phone-in:6','After removal',now()), 'Stops once the approving admin is no longer active';
 raise notice 'business phone SMS: ok';
end $test$;
rollback;
