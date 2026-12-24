-- Designated isolated project only. Roll back every fixture.
begin;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
do $test$
declare org uuid:=gen_random_uuid();other_org uuid:=gen_random_uuid();owner uuid:=gen_random_uuid();tech uuid:=gen_random_uuid();
 owner_member uuid:=gen_random_uuid();tech_member uuid:=gen_random_uuid();owner_role uuid;tech_role uuid;
 supplier uuid:=gen_random_uuid();foreign_contact uuid:=gen_random_uuid();c public.customers%rowtype;again public.customers%rowtype;legacy public.customers%rowtype;
begin
 select id into strict owner_role from public.roles where key='OWNER';
 select id into strict tech_role from public.roles where key='TECHNICIAN';
 insert into public.actors(id) values(owner),(tech);
 insert into public.organizations(id,name,created_by_actor_id) values(org,'CI rollback one customer list',owner),(other_org,'CI rollback other',owner);
 insert into public.memberships(id,organization_id,actor_id,role_id) values(owner_member,org,owner,owner_role),(tech_member,org,tech,tech_role);
 insert into public.membership_roles(membership_id,role_id) values(owner_member,owner_role),(tech_member,tech_role) on conflict do nothing;
 insert into public.parties(id,organization_id,party_kind,display_name,email,phone,external_ref) values(supplier,org,'ORGANIZATION','Kafue Solar Supplies','sales@kafue.example','+260970000001','SUP-7');
 insert into public.parties(id,organization_id,party_kind,display_name) values(foreign_contact,other_org,'PERSON','Elsewhere');

 -- Only someone who can write customers and relationships may do this.
 begin perform public.make_party_customer(org,tech,supplier);raise exception 'Expected authority';
 exception when raise_exception then if sqlerrm<>'CONTACT_CUSTOMER_AUTHORITY_REQUIRED' then raise;end if;end;
 begin perform public.make_party_customer(org,owner,foreign_contact);raise exception 'Expected not found';
 exception when raise_exception then if sqlerrm<>'CONTACT_CUSTOMER_NOT_FOUND' then raise;end if;end;

 -- The supplier becomes a customer: same contact, no duplicate, Customer role recorded.
 c:=public.make_party_customer(org,owner,supplier);
 assert c.party_id=supplier and c.name='Kafue Solar Supplies' and c.email='sales@kafue.example' and c.phone='+260970000001','Customer copies the contact';
 assert (select count(*) from public.parties where organization_id=org)=1,'No duplicate contact';
 assert (select external_ref from public.parties where id=supplier)='SUP-7','The contact keeps its own reference';
 assert exists(select 1 from public.party_relationships r join public.party_relationship_types t on t.id=r.relationship_type_id
  where r.party_id=supplier and t.key='CUSTOMER' and r.status='ACTIVE'),'Customer role recorded';
 again:=public.make_party_customer(org,owner,supplier);
 assert again.id=c.id and (select count(*) from public.customers where organization_id=org)=1,'Repeating returns the same customer';
 assert (select count(*) from public.party_relationships where party_id=supplier)=1,'Role not duplicated';

 -- Editing the customer keeps the contact in step and keeps its reference.
 update public.customers set name='Kafue Solar Supplies Ltd' where id=c.id;
 assert (select display_name='Kafue Solar Supplies Ltd' and external_ref='SUP-7' from public.parties where id=supplier),'Contact follows the customer';

 -- A contact can only be linked once, and only within its organisation.
 begin insert into public.customers(organization_id,party_id,name) values(org,supplier,'Second');raise exception 'Expected link refusal';
 exception when raise_exception then if sqlerrm<>'CUSTOMER_PARTY_LINK_INVALID' then raise;end if;end;
 begin insert into public.customers(organization_id,party_id,name) values(org,foreign_contact,'Cross tenant');raise exception 'Expected tenant refusal';
 exception when raise_exception then if sqlerrm<>'CUSTOMER_PARTY_LINK_INVALID' then raise;end if;end;

 -- Adding a customer the old way still creates its own contact.
 insert into public.customers(organization_id,name,external_ref) values(org,'Walk-in buyer','C-1') returning * into legacy;
 assert legacy.party_id is not null and legacy.party_id<>supplier,'New customer gets its own contact';
 assert (select external_ref='legacy-customer:C-1' from public.parties where id=legacy.party_id),'Legacy reference kept';
 update public.customers set external_ref=null where id=legacy.id;
 assert (select external_ref is null from public.parties where id=legacy.party_id),'Clearing a customer reference clears it on its own contact';
end $test$;
rollback;
