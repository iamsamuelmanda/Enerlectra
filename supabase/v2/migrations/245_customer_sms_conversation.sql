-- Service-only customer SMS conversation and inbound STOP persistence.
alter table public.integration_connections add column sms_inbound_digest text unique;

alter table public.customer_message_opt_outs alter column recorded_by_actor_id drop not null;
alter table public.customer_message_opt_outs add column origin text not null default 'STAFF';
alter table public.customer_message_opt_outs add constraint customer_opt_out_origin_actor
  check ((origin = 'STAFF' and recorded_by_actor_id is not null)
      or (origin = 'SMS_STOP' and channel = 'SMS' and recorded_by_actor_id is null));

create function public.customer_sms_zambia_number(p_phone text)
returns text language sql immutable strict set search_path = '' as $$
  select '+260' || substring(regexp_replace(p_phone, '[^0-9]', '', 'g') from '([79][0-9]{8})$')
  where p_phone ~ '^\s*\+?[0-9 ().-]{7,25}\s*$'
    and regexp_replace(p_phone, '[^0-9]', '', 'g') ~ '^(00260|260|0)?[79][0-9]{8}$';
$$;
revoke all on function public.customer_sms_zambia_number(text) from public, anon, authenticated;
grant execute on function public.customer_sms_zambia_number(text) to service_role;

create index customers_sms_zambia_number_idx
  on public.customers (organization_id, public.customer_sms_zambia_number(phone));

create function public.customer_sms_number_matches(p_org uuid, p_phone text)
returns table (id uuid) language sql stable set search_path = '' as $$
  select c.id from public.customers c
    where c.organization_id = p_org and public.customer_sms_zambia_number(c.phone) = p_phone
    limit 2;
$$;
revoke all on function public.customer_sms_number_matches(uuid,text) from public, anon, authenticated;
grant execute on function public.customer_sms_number_matches(uuid,text) to service_role;

create unique index communication_messages_unresolved_customer_sms_idx
  on public.communication_messages (organization_id, contact_id)
  where channel = 'SMS' and direction = 'OUTBOUND'
    and provenance->>'source' = 'ENERLECTRA_DIRECT_SMS' and delivery_status in ('QUEUED','UNKNOWN');

create function public.customer_sms_receive(
  p_org uuid, p_connection uuid, p_digest text, p_route text, p_environment text, p_phone text,
  p_provider_id text, p_body text, p_occurred_at timestamptz
) returns boolean language plpgsql set search_path = '' as $$
declare
  matched_customer uuid;
  matched_contact uuid;
  inbound_id uuid;
begin
  -- Recheck current scope inside this transaction, not just at the HTTP edge.
  if not exists (
    select 1 from public.integration_connections as conn
    where conn.id = p_connection and conn.organization_id = p_org
      and conn.provider_key = 'AFRICAS_TALKING_SMS' and conn.status = 'ACTIVE'
      and conn.credential_ciphertext is not null and conn.sms_inbound_digest = p_digest
      and conn.configuration->>'reply_shortcode' = p_route
      and conn.configuration->>'environment' = p_environment
  ) then return false; end if;

  select contact.id, contact.customer_id into matched_contact, matched_customer
    from public.communication_contacts as contact
    join public.customers as c on (c.organization_id, c.id) = (contact.organization_id, contact.customer_id)
    where contact.organization_id = p_org and contact.connection_id = p_connection
      and contact.channel = 'SMS' and contact.verification_status = 'VERIFIED'
      and contact.external_contact_id = 'sms-thread:' || p_environment || ':' || p_route || ':' || p_phone
      and public.customer_sms_zambia_number(c.phone) = p_phone
      and c.status = 'ACTIVE'
      and (select count(*) from public.customer_sms_number_matches(p_org, p_phone)) = 1
      -- A contact row alone is not an established conversation.
      and exists (select 1 from public.communication_messages m
        where m.organization_id = p_org and m.connection_id = p_connection
          and m.contact_id = contact.id and m.channel = 'SMS' and m.direction = 'OUTBOUND'
          and m.delivery_status in ('QUEUED','UNKNOWN','SENT','DELIVERED','READ')
          and m.provenance->>'source' = 'ENERLECTRA_DIRECT_SMS');
  if matched_contact is null then return false; end if;

  insert into public.communication_messages (
    organization_id, connection_id, contact_id, channel, direction, provider_message_id,
    message_type, text_body, delivery_status, occurred_at, provenance
  ) values (
    p_org, p_connection, matched_contact, 'SMS', 'INBOUND', p_provider_id,
    'text', p_body, 'RECEIVED', p_occurred_at,
    jsonb_build_object('source','AFRICAS_TALKING_INBOUND','environment',p_environment)
  ) on conflict (connection_id,provider_message_id) do nothing returning id into inbound_id;

  -- The message and STOP take effect together. A retried callback can't restore a withdrawn opt-out.
  -- Sandbox callbacks never change real messaging preferences.
  if inbound_id is not null and p_environment = 'live' and upper(btrim(p_body)) in ('STOP','UNSUBSCRIBE','CANCEL','END','QUIT') then
    insert into public.customer_message_opt_outs
      (organization_id,customer_id,channel,origin,reason)
      values (p_org,matched_customer,'SMS','SMS_STOP','Customer requested no further SMS.')
      on conflict (organization_id,customer_id,channel) where withdrawn_at is null do nothing;
  end if;
  return inbound_id is not null;
end;
$$;
revoke all on function public.customer_sms_receive(uuid,uuid,text,text,text,text,text,text,timestamptz) from public, anon, authenticated;
grant execute on function public.customer_sms_receive(uuid,uuid,text,text,text,text,text,text,timestamptz) to service_role;
