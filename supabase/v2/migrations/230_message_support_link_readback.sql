-- Additive, read-only reverse lookup for the existing canonical Support attachment.
-- Deploy in Peekaboo first. This does not enable attachments or touch real records.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create index support_case_evidence_message_idx
 on private.support_case_evidence_links(organization_id,source_record_id,attached_at desc,id desc)
 where source_kind='communication.message';

create function public.list_message_support_links(p_organization uuid,p_message uuid)
returns jsonb language plpgsql security definer set search_path='' as $function$
declare v_actor uuid;
begin
 if auth.uid() is null or auth.jwt()->>'role' is distinct from 'authenticated' then
  raise exception 'MESSAGE_SUPPORT_LINK_FORBIDDEN' using errcode='42501';
 end if;
 if p_organization is null or p_message is null then
  raise exception 'MESSAGE_SUPPORT_LINK_INVALID' using errcode='22023';
 end if;
 select a.id into v_actor from public.actors a
  where a.auth_user_id=auth.uid() and a.status='ACTIVE' and a.actor_type='HUMAN';
 if v_actor is null then raise exception 'MESSAGE_SUPPORT_LINK_FORBIDDEN' using errcode='42501'; end if;
 perform private.assert_native_customer_actor(p_organization,v_actor,array['customer.read','communication.read']);
 if not exists(select 1 from public.organization_capabilities oc
  where oc.organization_id=p_organization and oc.capability_key='CUSTOMER_SUPPORT' and oc.status='ENABLED') then
  raise exception 'MESSAGE_SUPPORT_LINK_FORBIDDEN' using errcode='42501';
 end if;

 return (
  select coalesce(jsonb_agg(jsonb_build_object(
   'evidenceLinkId',link.id,'caseId',link.case_id,'title',link.title,'status',link.status,'occurredAt',link.attached_at
  ) order by link.attached_at desc,link.id desc),'[]'::jsonb)
  from (
   select e.id,e.case_id,sc.title,sc.status,e.attached_at
   from private.support_case_evidence_links e
   join public.customer_support_cases sc on sc.organization_id=e.organization_id and sc.id=e.case_id
    and sc.customer_id=e.customer_id_at_attachment
   join public.communication_messages m on m.organization_id=e.organization_id and m.id=e.source_record_id
    and m.direction='INBOUND'
   join public.communication_contacts ct on ct.organization_id=m.organization_id and ct.id=m.contact_id
    and ct.connection_id=m.connection_id and ct.channel=m.channel and ct.verification_status='VERIFIED'
    and ct.customer_id=sc.customer_id
   join public.integration_connections cn on cn.organization_id=m.organization_id and cn.id=m.connection_id
    and cn.status='ACTIVE' and cn.access_scopes->'read'='true'::jsonb
    and (cn.provider_key not in ('GOOGLE_WORKSPACE','WHATSAPP_BUSINESS')
      or nullif(pg_catalog.btrim(cn.credential_ciphertext),'') is not null)
   where e.organization_id=p_organization and e.source_kind='communication.message' and e.source_record_id=p_message
   order by e.attached_at desc,e.id desc limit 21
  ) link
 );
end;
$function$;
revoke all on function public.list_message_support_links(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.list_message_support_links(uuid,uuid) to authenticated;
notify pgrst, 'reload schema';
commit;
