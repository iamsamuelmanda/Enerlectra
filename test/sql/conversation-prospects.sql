-- Conversations: a new person saved as a prospect, then made a customer, keeps one chat history.
begin;
do $test$
declare org uuid:=gen_random_uuid();owner uuid:=gen_random_uuid();member uuid:=gen_random_uuid();owner_role uuid;viewer uuid:=gen_random_uuid();viewer_member uuid:=gen_random_uuid();viewer_role uuid;
 contact uuid:=gen_random_uuid();party uuid;customer public.customers%rowtype;c record;n integer;
begin
 select id into strict owner_role from public.roles where key='OWNER';
 select id into strict viewer_role from public.roles where key='VIEWER';
 insert into public.actors(id) values(owner),(viewer);
 insert into public.organizations(id,name,created_by_actor_id) values(org,'CI rollback prospects',owner);
 insert into public.memberships(id,organization_id,actor_id,role_id) values(member,org,owner,owner_role),(viewer_member,org,viewer,viewer_role);
 insert into public.membership_roles(membership_id,role_id) values(member,owner_role),(viewer_member,viewer_role) on conflict do nothing;
 if not exists(select 1 from public.party_relationship_types where organization_id=org and key='PROSPECT') then
   insert into public.party_relationship_types(organization_id,key,label) values(org,'PROSPECT','Prospect'),(org,'CUSTOMER','Customer');
 end if;
 insert into public.communication_contacts(id,organization_id,channel,external_contact_id,display_name,verification_status)
   values(contact,org,'WHATSAPP','wa:260955000111','Kitwe enquiry','UNMATCHED');

 begin perform public.save_conversation_prospect(org,viewer,contact,'Mutale Phiri'); raise exception 'viewer saved';
 exception when others then assert sqlerrm='PROSPECT_AUTHORITY_REQUIRED','A viewer cannot save prospects, got '||sqlerrm; end;

 party:=public.save_conversation_prospect(org,owner,contact,'Mutale Phiri');
 select * into c from public.parties where id=party;
 assert c.party_kind='PERSON' and c.display_name='Mutale Phiri' and c.phone='+260955000111', 'A person contact with their number';
 assert exists(select 1 from public.party_relationships r join public.party_relationship_types t on t.id=r.relationship_type_id
   where r.party_id=party and t.key='PROSPECT' and r.status='ACTIVE'), 'Prospect role added';
 select * into c from public.communication_contacts where id=contact;
 assert c.party_id=party and c.customer_id is null and c.verification_status='UNMATCHED', 'Chat linked to the prospect, not a customer yet';
 assert public.save_conversation_prospect(org,owner,contact,'Someone else')=party, 'Saving again returns the same prospect';
 select count(*) into n from public.parties where organization_id=org; assert n=1, 'No duplicate contact';

 customer:=public.make_party_customer(org,owner,party);
 select * into c from public.communication_contacts where id=contact;
 assert c.customer_id=customer.id and c.verification_status='VERIFIED' and c.verified_by_actor_id=owner, 'The chat follows them to their customer record';
 assert exists(select 1 from public.party_relationships r join public.party_relationship_types t on t.id=r.relationship_type_id
   where r.party_id=party and t.key='PROSPECT' and r.status='ENDED' and r.valid_to is not null), 'Prospect role ended, kept as history';
 assert exists(select 1 from public.party_relationships r join public.party_relationship_types t on t.id=r.relationship_type_id
   where r.party_id=party and t.key='CUSTOMER' and r.status='ACTIVE'), 'Customer role active';
 begin perform public.save_conversation_prospect(org,owner,contact,'Again'); raise exception 'saved a customer';
 exception when others then assert sqlerrm='PROSPECT_ALREADY_CUSTOMER', 'A customer is not a prospect again, got '||sqlerrm; end;

 update public.communication_contacts set topics=array['ENQUIRY','QUOTE'] where id=contact;
 begin update public.communication_contacts set topics=array['GOSSIP'] where id=contact; raise exception 'bad topic';
 exception when check_violation then null; end;
 -- An email sender keeps their email; digits in the address are not a phone number (migration 287).
 contact:=gen_random_uuid();
 insert into public.communication_contacts(id,organization_id,channel,external_contact_id,verification_status) values(contact,org,'EMAIL','email:Mwila99@Example.test','UNMATCHED');
 party:=public.save_conversation_prospect(org,owner,contact,'Mwila Phiri');
 select * into c from public.parties where id=party;
 assert c.email='mwila99@example.test' and c.phone is null, 'An email prospect keeps their email, not a made-up phone';
 raise notice 'conversation prospects: ok';
end $test$;
rollback;
