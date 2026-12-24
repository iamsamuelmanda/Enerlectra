-- Isolated candidate. This reads existing evidence; it never contacts a provider.
create function public.list_support_evidence_candidates(p_organization uuid, p_case uuid)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
 v_actor uuid;
begin
 if auth.uid() is null or auth.jwt()->>'role' is distinct from 'authenticated' then
  raise exception 'NATIVE_QUEUE_CALLER_REQUIRED' using errcode='42501';
 end if;
 select id into v_actor from public.actors where auth_user_id=auth.uid()
  and actor_type='HUMAN' and status='ACTIVE';
 if v_actor is null then raise exception 'NATIVE_QUEUE_CALLER_REQUIRED' using errcode='42501'; end if;
 perform private.assert_native_customer_actor(p_organization,v_actor,
  array['action.create','customer.read','customer.write','communication.read','event.read']);
 if not exists (select 1 from public.organization_capabilities where organization_id=p_organization
  and capability_key='CUSTOMER_SUPPORT' and status='ENABLED') or not exists (
   select 1 from public.organization_policies where organization_id=p_organization
    and policy_key='support_evidence_attachment_enabled' and status='ACTIVE' and value='true'::jsonb
    and effective_from<=pg_catalog.clock_timestamp()
    and (effective_to is null or effective_to>pg_catalog.clock_timestamp())
 ) then raise exception 'NATIVE_QUEUE_NOT_ENABLED' using errcode='42501'; end if;
 return (
  select coalesce(jsonb_agg(jsonb_build_object(
    'eventId',x.event_id,'channel',x.channel,'occurredAt',x.occurred_at,'excerpt',x.excerpt,'attachedAt',x.attached_at
   ) order by x.occurred_at desc,x.event_id),'[]'::jsonb)
  from (
   select e.id as event_id,m.channel,m.occurred_at,left(m.text_body,160) as excerpt,l.attached_at
   from public.customer_support_cases sc
   join public.communication_contacts ct on ct.organization_id=sc.organization_id
    and ct.customer_id=sc.customer_id and ct.verification_status='VERIFIED'
   join public.communication_messages m on m.organization_id=ct.organization_id and m.contact_id=ct.id
    and m.connection_id=ct.connection_id and m.channel=ct.channel and m.direction='INBOUND'
   join public.integration_connections cn on cn.organization_id=m.organization_id and cn.id=m.connection_id
    and cn.status='ACTIVE' and cn.access_scopes->'read'='true'::jsonb
   join public.connected_activity_occurrences c on c.organization_id=m.organization_id
    and c.source_record_id=m.id and c.connection_id=m.connection_id and c.source_table='communication_messages'
   join public.events e on e.organization_id=c.organization_id
    and e.provenance->>'kind'='connected_provider_activity' and e.provenance->>'source_record_id'=c.id::text
   join public.observations o on o.organization_id=e.organization_id and o.id=e.source_observation_id
    and o.provenance->>'source_record_id'=c.id::text
   left join private.support_case_evidence_links l on l.organization_id=sc.organization_id and l.case_id=sc.id
    and l.source_kind='communication.message' and l.source_record_id=m.id and l.customer_id_at_attachment=sc.customer_id
   where sc.organization_id=p_organization and sc.id=p_case and sc.status not in ('RESOLVED','CLOSED')
   order by m.occurred_at desc,e.id limit 20
  ) x
 );
end;
$fn$;
revoke all on function public.list_support_evidence_candidates(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.list_support_evidence_candidates(uuid,uuid) to authenticated;
