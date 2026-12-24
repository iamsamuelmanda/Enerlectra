-- 163: atomically project Gmail source records into channel-neutral communication history.
-- This trigger runs in the same transaction as persist_integration_sync_page, so
-- cursor advancement cannot commit without the corresponding message projection.

create or replace function private.project_gmail_source_record_to_communication_message()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public, private
as $$
declare
  normalized jsonb;
  message_direction text;
  address_value text;
  email_value text;
  display_value text;
  external_contact_value text;
  contact_value uuid;
  occurred_value timestamptz;
  text_value text;
  thread_value text;
  content_value jsonb;
begin
  if new.resource_key <> 'gmail_messages' then
    return new;
  end if;

  normalized := coalesce(new.current_normalized, '{}'::jsonb);
  message_direction := case when upper(coalesce(normalized->>'direction','INBOUND')) = 'OUTBOUND' then 'OUTBOUND' else 'INBOUND' end;
  address_value := case when message_direction = 'OUTBOUND' then coalesce(normalized->>'to','') else coalesce(normalized->>'from','') end;
  email_value := lower((regexp_match(address_value, '[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}', 'i'))[1]);
  display_value := nullif(btrim(regexp_replace(address_value, '<[^>]*>', '', 'g')), '');
  external_contact_value := case when email_value is not null then 'email:' || email_value else null end;
  occurred_value := coalesce(nullif(normalized->>'occurredAt','')::timestamptz,new.source_created_at,new.source_updated_at,new.last_seen_at,now());
  text_value := nullif(left(coalesce(normalized->>'textBody',normalized->>'snippet',''),50000),'');
  thread_value := nullif(normalized->>'threadId','');
  content_value := jsonb_build_object(
    'subject',normalized->>'subject',
    'from',normalized->>'from',
    'to',normalized->>'to',
    'cc',normalized->>'cc',
    'snippet',normalized->>'snippet',
    'threadId',thread_value,
    'attachments',case when jsonb_typeof(normalized->'attachments')='array' then normalized->'attachments' else '[]'::jsonb end
  );

  contact_value := null;
  if external_contact_value is not null then
    insert into public.communication_contacts as cc(
      organization_id,connection_id,channel,external_contact_id,display_name,metadata
    ) values (
      new.organization_id,new.connection_id,'EMAIL',external_contact_value,display_value,
      jsonb_build_object('email',email_value,'provider','GOOGLE_WORKSPACE')
    )
    on conflict (connection_id,channel,external_contact_id)
    do update set
      display_name = coalesce(excluded.display_name,cc.display_name),
      metadata = cc.metadata || excluded.metadata,
      updated_at = now()
    returning id into contact_value;
  end if;

  insert into public.communication_messages as cm(
    organization_id,connection_id,contact_id,channel,direction,provider_message_id,
    message_type,text_body,content,delivery_status,occurred_at,provenance
  ) values (
    new.organization_id,new.connection_id,contact_value,'EMAIL',message_direction,new.external_record_id,
    'EMAIL',text_value,content_value,
    case when message_direction='OUTBOUND' then 'SENT' else 'RECEIVED' end,
    occurred_value,
    jsonb_build_object(
      'provider','GOOGLE_WORKSPACE',
      'source_record_id',new.id,
      'provider_message_id',new.external_record_id,
      'thread_id',thread_value,
      'trust_status','UNTRUSTED_EXTERNAL_DATA',
      'transformation_version',coalesce(new.transformation_version,'google-gmail-v2')
    )
  )
  on conflict (connection_id,provider_message_id)
  do update set
    contact_id = coalesce(excluded.contact_id,cm.contact_id),
    direction = excluded.direction,
    text_body = excluded.text_body,
    content = excluded.content,
    delivery_status = excluded.delivery_status,
    occurred_at = excluded.occurred_at,
    provenance = cm.provenance || excluded.provenance,
    updated_at = now();

  return new;
end;
$$;

drop trigger if exists integration_source_records_gmail_communication_projection on public.integration_source_records;
create trigger integration_source_records_gmail_communication_projection
after insert or update of current_normalized on public.integration_source_records
for each row execute function private.project_gmail_source_record_to_communication_message();

revoke all on function private.project_gmail_source_record_to_communication_message() from public,anon,authenticated;
