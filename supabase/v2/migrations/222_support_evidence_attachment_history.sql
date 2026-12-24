-- 222: Dedicated read-only Support evidence history, independent of the
-- attachment picker, new proposal opt-in, and the case's current lifecycle status.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create index support_case_evidence_history_idx
 on private.support_case_evidence_links(organization_id,case_id,attached_at desc,id desc);

create function public.list_support_evidence_history(p_organization uuid,p_case uuid,p_offset integer default 0)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 v_actor uuid;
begin
 if auth.uid() is null or auth.jwt()->>'role' is distinct from 'authenticated' then
  raise exception 'NATIVE_QUEUE_CALLER_REQUIRED' using errcode='42501';
 end if;
 if p_offset is null or p_offset<0 then
  raise exception 'NATIVE_QUEUE_REFERENCE_INVALID' using errcode='22023';
 end if;
 select id into v_actor from public.actors where auth_user_id=auth.uid() and actor_type='HUMAN' and status='ACTIVE';
 if v_actor is null then raise exception 'NATIVE_QUEUE_CALLER_REQUIRED' using errcode='42501'; end if;
 perform private.assert_native_customer_actor(p_organization,v_actor,array['customer.read','communication.read']);
 if not exists(select 1 from public.organization_capabilities where organization_id=p_organization
  and capability_key='CUSTOMER_SUPPORT' and status='ENABLED') then
  raise exception 'NATIVE_QUEUE_NOT_ENABLED' using errcode='42501';
 end if;
 return (
  select coalesce(jsonb_agg(to_jsonb(history) order by history."attachedAt" desc,history.id desc),'[]'::jsonb)
  from (
   select l.id,l.attached_at as "attachedAt",
    case when cn.id is not null then m.channel end as channel,
    case when cn.id is not null then left(m.text_body,160) end as excerpt
   from private.support_case_evidence_links l
   join public.customer_support_cases sc on sc.organization_id=l.organization_id and sc.id=l.case_id
    and sc.customer_id=l.customer_id_at_attachment
   left join public.communication_messages m on m.organization_id=l.organization_id and m.id=l.source_record_id
    and l.source_kind='communication.message' and m.direction='INBOUND'
   left join public.communication_contacts ct on ct.organization_id=m.organization_id and ct.id=m.contact_id
    and ct.connection_id=m.connection_id and ct.channel=m.channel
    and ct.customer_id=sc.customer_id and ct.verification_status='VERIFIED'
   left join public.integration_connections cn on cn.organization_id=m.organization_id and cn.id=m.connection_id
    and ct.id is not null and cn.status='ACTIVE' and cn.access_scopes->'read'='true'::jsonb
    and (cn.provider_key not in ('GOOGLE_WORKSPACE','WHATSAPP_BUSINESS')
      or nullif(pg_catalog.btrim(cn.credential_ciphertext),'') is not null)
   where l.organization_id=p_organization and l.case_id=p_case
   order by l.attached_at desc,l.id desc offset p_offset limit 51
  ) history
 );
end;
$$;
revoke all on function public.list_support_evidence_history(uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.list_support_evidence_history(uuid,uuid,integer) to authenticated;
notify pgrst, 'reload schema';
commit;
