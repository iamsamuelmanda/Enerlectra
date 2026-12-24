-- Exact, opt-in Gmail follow-up notices. No case updates, attachments or approvals.
-- Depends on migration 230 (the canonical attachment readback release).
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create table private.support_gmail_thread_bindings (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null,
 connection_id uuid not null,
 thread_id text not null check(length(thread_id) between 1 and 300),
 customer_id uuid not null,
 contact_id uuid not null,
 case_id uuid not null,
 confirmed_by_actor_id uuid not null,
 seed_message_id uuid not null,
 seed_source_record_id uuid not null,
 confirmed_at timestamptz not null default clock_timestamp(),
 revoked_at timestamptz,
 revoked_by_actor_id uuid,
 check ((revoked_at is null)=(revoked_by_actor_id is null)),
 unique(organization_id,id)
);
create unique index support_gmail_thread_one_active
 on private.support_gmail_thread_bindings(organization_id,connection_id,thread_id) where revoked_at is null;

alter table private.support_gmail_thread_bindings enable row level security;
revoke all on private.support_gmail_thread_bindings from public, anon, authenticated, service_role;

create function private.lock_verified_gmail_thread_message(p_org uuid,p_message uuid)
returns table(connection_id uuid,thread_id text,customer_id uuid,contact_id uuid,source_record_id uuid,occurred_at timestamptz)
language sql volatile security invoker set search_path=''
as $$
 select m.connection_id,s.current_normalized->>'threadId',ct.customer_id,ct.id,s.id,m.occurred_at
 from public.communication_messages m
 join public.integration_connections cn on cn.organization_id=m.organization_id and cn.id=m.connection_id
 join public.communication_contacts ct on ct.organization_id=m.organization_id and ct.id=m.contact_id
   and ct.connection_id=m.connection_id and ct.channel=m.channel
 join public.integration_source_records s on s.organization_id=m.organization_id and s.connection_id=m.connection_id
   and s.resource_key='gmail_messages' and s.external_record_id=m.provider_message_id
   and s.id::text=m.provenance->>'source_record_id'
 where m.organization_id=p_org and m.id=p_message and m.channel='EMAIL' and m.direction='INBOUND'
   and ct.verification_status='VERIFIED' and ct.customer_id is not null and ct.verified_at is not null
   and ct.verified_by_actor_id is not null
   and cn.provider_key='GOOGLE_WORKSPACE' and cn.status='ACTIVE'
   and cn.access_scopes->'read'='true'::jsonb and nullif(btrim(cn.credential_ciphertext),'') is not null
   and m.provenance->>'provider'='GOOGLE_WORKSPACE'
   and s.transformation_version='google-gmail-v2'
   and s.current_normalized->>'direction'='INBOUND'
   and length(s.current_normalized->>'threadId') between 1 and 300
   and s.current_normalized->>'threadId'=m.provenance->>'thread_id'
 for share of m,cn,ct,s
$$;
revoke all on function private.lock_verified_gmail_thread_message(uuid,uuid) from public, anon, authenticated, service_role;

create function private.assert_support_proactive_binding_enabled(p_org uuid)
returns void language plpgsql security invoker set search_path=''
as $$
begin
 perform 1 from public.organization_capabilities where organization_id=p_org
   and capability_key='CUSTOMER_SUPPORT' and status='ENABLED' for share;
 if not found then raise exception 'SUPPORT_THREAD_BINDING_UNAVAILABLE' using errcode='42501'; end if;
 perform 1 from public.organization_policies where organization_id=p_org
   and policy_key='support_evidence_attachment_enabled' and status='ACTIVE' and value='true'::jsonb
   and effective_from<=clock_timestamp() and (effective_to is null or effective_to>clock_timestamp()) for share;
 if not found then raise exception 'SUPPORT_THREAD_BINDING_UNAVAILABLE' using errcode='42501'; end if;
end
$$;
revoke all on function private.assert_support_proactive_binding_enabled(uuid) from public, anon, authenticated, service_role;

-- Binding is the explicit per-thread opt-in; the caller chooses a real message
-- and case and confirms this intent. Never take a raw mailbox or thread ID.
create function public.confirm_support_gmail_thread(
 p_org uuid,p_case uuid,p_seed_message uuid,p_confirm boolean
) returns uuid language plpgsql security definer set search_path=''
as $$
declare actor_id uuid; source record; target record; saved private.support_gmail_thread_bindings%rowtype;
begin
 if p_confirm is distinct from true or auth.uid() is null or auth.jwt()->>'role' is distinct from 'authenticated' then
  raise exception 'SUPPORT_THREAD_CONFIRMATION_REQUIRED' using errcode='42501';
 end if;
 select a.id into actor_id from public.actors a where a.auth_user_id=auth.uid() and a.status='ACTIVE'
  and a.actor_type='HUMAN' for share;
 if not found then raise exception 'SUPPORT_THREAD_CONFIRMATION_REQUIRED' using errcode='42501'; end if;
 perform private.assert_native_customer_actor(p_org,actor_id,
  array['customer.read','customer.write','communication.read','work.execute']);
 perform private.assert_support_proactive_binding_enabled(p_org);
 select * into source from private.lock_verified_gmail_thread_message(p_org,p_seed_message);
 if not found then raise exception 'SUPPORT_THREAD_SOURCE_UNVERIFIED'; end if;
 perform 1 from private.support_case_evidence_links l where l.organization_id=p_org
  and l.case_id=p_case and l.source_kind='communication.message' and l.source_record_id=p_seed_message
  and l.customer_id_at_attachment=source.customer_id for share;
 if not found then raise exception 'SUPPORT_THREAD_RECEIPT_REQUIRED' using errcode='42501'; end if;
 select sc.customer_id,sc.owner_id into target from public.customer_support_cases sc
  where sc.organization_id=p_org and sc.id=p_case and sc.status in ('OPEN','ASSIGNED','IN_PROGRESS','WAITING_CUSTOMER') for share;
 if not found or target.customer_id is distinct from source.customer_id or target.owner_id is distinct from actor_id then
  raise exception 'SUPPORT_THREAD_NOT_OWNED_OR_MATCHED';
 end if;
 insert into private.support_gmail_thread_bindings(
   organization_id,connection_id,thread_id,customer_id,contact_id,case_id,confirmed_by_actor_id,seed_message_id,seed_source_record_id)
 values(p_org,source.connection_id,source.thread_id,source.customer_id,source.contact_id,p_case,actor_id,p_seed_message,source.source_record_id)
 on conflict(organization_id,connection_id,thread_id) where revoked_at is null do nothing;
 select * into saved from private.support_gmail_thread_bindings b
    where b.organization_id=p_org and b.connection_id=source.connection_id and b.thread_id=source.thread_id and b.revoked_at is null for share;
 if not found or saved.confirmed_by_actor_id is distinct from actor_id or saved.case_id is distinct from p_case or saved.customer_id is distinct from source.customer_id or saved.contact_id is distinct from source.contact_id then
  raise exception 'SUPPORT_THREAD_ALREADY_BOUND';
 end if;
 return saved.id;
end
$$;
revoke all on function public.confirm_support_gmail_thread(uuid,uuid,uuid,boolean) from public, anon, authenticated, service_role;
grant execute on function public.confirm_support_gmail_thread(uuid,uuid,uuid,boolean) to authenticated;

-- This validates a notification candidate, not reusable authority to execute an action.
create function private.resolve_support_gmail_candidate(p_org uuid,p_event uuid)
returns jsonb language plpgsql security invoker set search_path=''
as $$
declare received record; source record; bind private.support_gmail_thread_bindings%rowtype; target record;
begin
 perform private.assert_support_proactive_binding_enabled(p_org);
 select c.id as occurrence_id,c.source_record_id,c.connection_id,c.created_at into received from public.events e
  join public.observations o on o.organization_id=e.organization_id and o.id=e.source_observation_id
  join public.connected_activity_occurrences c on c.organization_id=e.organization_id and c.id::text=e.provenance->>'source_record_id'
 where e.organization_id=p_org and e.id=p_event and e.event_type='COMMUNICATION_MESSAGE_RECEIVED'
  and e.source='GOOGLE_WORKSPACE' and e.provenance->>'kind'='connected_provider_activity'
  and o.source='GOOGLE_WORKSPACE' and o.observation_type='COMMUNICATION_MESSAGE_RECEIVED' and o.provenance->>'kind'='connected_provider_activity'
  and o.provenance->>'source_record_id'=c.id::text and c.source_table='communication_messages'
  and c.provider_key='GOOGLE_WORKSPACE' and c.activity_type='COMMUNICATION_MESSAGE_RECEIVED' for share of e,o,c;
 if not found then return null; end if;
 select * into source from private.lock_verified_gmail_thread_message(p_org,received.source_record_id);
 if not found or source.connection_id is distinct from received.connection_id then return null; end if;
 select * into bind from private.support_gmail_thread_bindings b
   where b.organization_id=p_org and b.connection_id=source.connection_id and b.thread_id=source.thread_id and b.revoked_at is null for share;
 if not found or bind.revoked_at is not null or bind.customer_id is distinct from source.customer_id or bind.contact_id is distinct from source.contact_id or bind.seed_message_id=received.source_record_id
   or received.created_at<=bind.confirmed_at or source.occurred_at<=bind.confirmed_at
   or received.created_at < clock_timestamp()-interval '24 hours'
   or source.occurred_at < clock_timestamp()-interval '24 hours'
   or source.occurred_at > clock_timestamp()+interval '5 minutes' then return null; end if;
 perform 1 from private.support_case_evidence_links l where l.organization_id=p_org
  and l.case_id=bind.case_id and l.source_kind='communication.message' and l.source_record_id=bind.seed_message_id
  and l.customer_id_at_attachment=bind.customer_id for share;
 if not found then return null; end if;
 if exists(select 1 from private.support_case_evidence_links l where l.organization_id=p_org
   and l.source_kind='communication.message' and l.source_record_id=received.source_record_id
   and l.case_id<>bind.case_id) then return null; end if;
 select sc.owner_id,sc.updated_at into target from public.customer_support_cases sc
   where sc.organization_id=p_org and sc.id=bind.case_id and sc.customer_id=bind.customer_id
     and sc.status in ('OPEN','ASSIGNED','IN_PROGRESS','WAITING_CUSTOMER') for share;
 if not found or target.owner_id is distinct from bind.confirmed_by_actor_id then return null; end if;
 perform 1 from public.actors a where a.id=target.owner_id and a.status='ACTIVE' and a.actor_type='HUMAN' for share;
 if not found then return null; end if;
 perform private.assert_native_customer_actor(p_org,target.owner_id,
  array['customer.read','communication.read','work.execute']);
 return jsonb_build_object('status','CANDIDATE_ONLY','organizationId',p_org,'eventId',p_event,
   'occurrenceId',received.occurrence_id,'messageId',received.source_record_id,'bindingId',bind.id,
   'caseId',bind.case_id,'customerId',bind.customer_id,'ownerActorId',target.owner_id,'caseRevision',target.updated_at);
end
$$;
revoke all on function private.resolve_support_gmail_candidate(uuid,uuid) from public, anon, authenticated, service_role;

-- Only the current active owner or an authorized organisation administrator may
-- withdraw consent. The old binding cannot be silently reopened or retargeted.
create function public.revoke_support_gmail_thread(p_org uuid,p_binding uuid)
returns boolean language plpgsql security definer set search_path=''
as $$
declare caller uuid; binding private.support_gmail_thread_bindings%rowtype; current_owner uuid;
begin
 if auth.uid() is null or auth.jwt()->>'role' is distinct from 'authenticated' then
  raise exception 'SUPPORT_THREAD_REVOCATION_REQUIRED' using errcode='42501';
 end if;
 select a.id into caller from public.actors a where a.auth_user_id=auth.uid() and a.status='ACTIVE' and a.actor_type='HUMAN' for share;
 if not found then raise exception 'SUPPORT_THREAD_REVOCATION_REQUIRED' using errcode='42501'; end if;
 select * into binding from private.support_gmail_thread_bindings b
   where b.organization_id=p_org and b.id=p_binding for update;
 if not found then raise exception 'SUPPORT_THREAD_REVOCATION_REQUIRED' using errcode='42501'; end if;
 select sc.owner_id into current_owner from public.customer_support_cases sc
   where sc.organization_id=p_org and sc.id=binding.case_id for share;
 if current_owner=caller then
   perform private.assert_native_customer_actor(p_org,caller,array['customer.read','work.execute']);
 else
   perform private.assert_native_customer_actor(p_org,caller,array['organization.manage']);
 end if;
 if binding.revoked_at is not null then return false; end if;
 update private.support_gmail_thread_bindings set revoked_at=clock_timestamp(),revoked_by_actor_id=caller
   where organization_id=p_org and id=p_binding;
 return true;
end
$$;
revoke all on function public.revoke_support_gmail_thread(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_support_gmail_thread(uuid,uuid) to authenticated;

create table private.support_gmail_followup_cues (
 organization_id uuid not null,
 occurrence_id uuid not null,
 event_id uuid not null,
 binding_id uuid not null references private.support_gmail_thread_bindings(id) on delete cascade,
 message_id uuid not null,
 case_id uuid not null,
 owner_id uuid not null,
 occurred_at timestamptz not null,
 primary key(organization_id,message_id)
);
create index support_gmail_followup_owner on private.support_gmail_followup_cues(organization_id,owner_id,occurred_at desc);
alter table private.support_gmail_followup_cues enable row level security;
revoke all on private.support_gmail_followup_cues from public,anon,authenticated,service_role;

create function private.capture_support_gmail_followup_cue()
returns trigger language plpgsql security definer set search_path='' as $fn$
declare candidate jsonb;
begin
 candidate:=private.resolve_support_gmail_candidate(new.organization_id,new.id);
 if candidate is not null then
  insert into private.support_gmail_followup_cues(organization_id,occurrence_id,event_id,binding_id,message_id,case_id,owner_id,occurred_at)
  values(new.organization_id,(candidate->>'occurrenceId')::uuid,new.id,(candidate->>'bindingId')::uuid,
   (candidate->>'messageId')::uuid,(candidate->>'caseId')::uuid,(candidate->>'ownerActorId')::uuid,
   (select m.occurred_at from public.communication_messages m where m.organization_id=new.organization_id and m.id=(candidate->>'messageId')::uuid))
  on conflict(organization_id,message_id) do nothing;
 end if;
 return new;
exception when insufficient_privilege then
 -- A paused capability, revoked policy, or lost owner grants must never break sync.
 return new;
end
$fn$;
revoke all on function private.capture_support_gmail_followup_cue() from public,anon,authenticated,service_role;
create trigger event_support_gmail_followup_cue
 after insert on public.events for each row
 when (new.event_type='COMMUNICATION_MESSAGE_RECEIVED' and new.source='GOOGLE_WORKSPACE')
 execute function private.capture_support_gmail_followup_cue();

create function public.read_support_gmail_thread_binding(p_org uuid,p_seed_message uuid)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare caller uuid; administrator boolean:=false; direct_binding jsonb; source record;
begin
 if auth.uid() is null or auth.jwt()->>'role' is distinct from 'authenticated' then
  raise exception 'SUPPORT_THREAD_READ_FORBIDDEN' using errcode='42501';
 end if;
 select a.id into caller from public.actors a where a.auth_user_id=auth.uid() and a.status='ACTIVE' and a.actor_type='HUMAN';
 perform private.assert_native_customer_actor(p_org,caller,array['customer.read','communication.read']);
 begin
  perform private.assert_native_customer_actor(p_org,caller,array['organization.manage']);
  administrator:=true;
 exception when insufficient_privilege then
  null;
 end;
 -- The original saved seed remains addressable for revocation even if the
 -- provider was disconnected. This endpoint never discloses message text or cues.
 select jsonb_build_object('bindingId',b.id,'caseId',b.case_id) into direct_binding
  from private.support_gmail_thread_bindings b
  join public.customer_support_cases sc on sc.organization_id=b.organization_id and sc.id=b.case_id
  where b.organization_id=p_org and b.seed_message_id=p_seed_message and b.revoked_at is null
    and (administrator or sc.owner_id=caller or b.confirmed_by_actor_id=caller)
  order by b.confirmed_at desc limit 1;
 if direct_binding is not null then return direct_binding; end if;
 -- Another explicit attachment on the same verified thread can manage the
 -- same binding. A contact match alone, or a cross-case attachment, is not enough.
 select * into source from private.lock_verified_gmail_thread_message(p_org,p_seed_message);
 if not found then return null; end if;
 return (
  select jsonb_build_object('bindingId',b.id,'caseId',b.case_id)
   from private.support_gmail_thread_bindings b
   join public.customer_support_cases sc on sc.organization_id=b.organization_id and sc.id=b.case_id and sc.customer_id=b.customer_id
   join private.support_case_evidence_links e on e.organization_id=b.organization_id and e.case_id=b.case_id
    and e.source_kind='communication.message' and e.source_record_id=p_seed_message and e.customer_id_at_attachment=b.customer_id
   where b.organization_id=p_org and b.connection_id=source.connection_id and b.thread_id=source.thread_id
    and b.contact_id=source.contact_id and b.customer_id=source.customer_id and b.revoked_at is null
    and (administrator or sc.owner_id=caller or b.confirmed_by_actor_id=caller)
   order by b.confirmed_at desc limit 1
 );
end
$fn$;

create function public.read_support_gmail_thread_cues(p_org uuid,p_message uuid default null,p_connection uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare caller uuid; row_data record; rechecked jsonb; result jsonb:='[]'::jsonb;
begin
 if auth.uid() is null or auth.jwt()->>'role' is distinct from 'authenticated' then
  raise exception 'SUPPORT_THREAD_READ_FORBIDDEN' using errcode='42501';
 end if;
 select a.id into caller from public.actors a where a.auth_user_id=auth.uid() and a.status='ACTIVE' and a.actor_type='HUMAN';
 perform private.assert_native_customer_actor(p_org,caller,array['customer.read','communication.read']);
 for row_data in select c.*,sc.title,b.connection_id from private.support_gmail_followup_cues c
  join private.support_gmail_thread_bindings b on b.organization_id=c.organization_id and b.id=c.binding_id
  join public.customer_support_cases sc on sc.organization_id=c.organization_id and sc.id=c.case_id
  where c.organization_id=p_org and c.owner_id=caller and sc.owner_id=caller
   and b.revoked_at is null and b.confirmed_by_actor_id=caller and sc.customer_id=b.customer_id
   and sc.status in ('OPEN','ASSIGNED','IN_PROGRESS','WAITING_CUSTOMER')
   and (p_message is null or c.message_id=p_message)
   and (p_connection is null or b.connection_id=p_connection)
   and c.occurred_at>clock_timestamp()-interval '24 hours'
  order by c.occurred_at desc,c.message_id desc
 loop
  begin
   rechecked:=private.resolve_support_gmail_candidate(p_org,row_data.event_id);
   if rechecked->>'bindingId'=row_data.binding_id::text and rechecked->>'ownerActorId'=caller::text
     and rechecked->>'messageId'=row_data.message_id::text then
    result:=result||jsonb_build_array(jsonb_build_object('bindingId',row_data.binding_id,'messageId',row_data.message_id,
     'caseId',row_data.case_id,'connectionId',row_data.connection_id,'title',row_data.title,'occurredAt',row_data.occurred_at));
   end if;
  exception when insufficient_privilege then
   null;
  end;
  exit when jsonb_array_length(result)>=20;
 end loop;
 return result;
end
$fn$;
revoke all on function public.read_support_gmail_thread_binding(uuid,uuid),public.read_support_gmail_thread_cues(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.read_support_gmail_thread_binding(uuid,uuid),public.read_support_gmail_thread_cues(uuid,uuid,uuid) to authenticated;
notify pgrst,'reload schema';
commit;
