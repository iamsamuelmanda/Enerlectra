-- Business phone: customer texts that the company's own phone receives.
--
-- The phone receives everything sent to the business SIM. Only a text from a number saved
-- on exactly one active customer is kept, on that customer's conversation. Anything else
-- (personal messages, codes, adverts, unknown numbers) is not stored.
--
-- A customer may text the business phone first, so the conversation contact can be created
-- here. The admin who connected the phone approved this matching when connecting; that
-- approval is recorded on the connection and named as the contact's verifier.

create function public.customer_phone_sms_receive(
  p_org uuid, p_connection uuid, p_digest text, p_phone text,
  p_provider_id text, p_body text, p_occurred_at timestamptz
) returns boolean language plpgsql set search_path = '' as $$
declare
  approver uuid;
  matched_customer uuid;
  customer_name text;
  matched_contact uuid;
  contact_customer uuid;
  contact_status text;
  inbound_id uuid;
  external text := 'sms-thread:live:phone:' || p_phone;
begin
  if p_phone !~ '^\+260[79][0-9]{8}$' or p_provider_id !~ '^phone-in:' or length(btrim(coalesce(p_body, ''))) = 0 then
    return false;
  end if;

  -- Recheck current scope inside this transaction, not just at the HTTP edge.
  select nullif(conn.configuration->>'inbound_matching_approved_by', '')::uuid into approver
    from public.integration_connections as conn
    where conn.id = p_connection and conn.organization_id = p_org
      and conn.provider_key = 'PHONE_SMS_GATEWAY' and conn.status = 'ACTIVE'
      and conn.credential_ciphertext is not null and conn.sms_inbound_digest = p_digest;
  if approver is null then return false; end if;
  if not exists (select 1 from public.memberships m where m.organization_id = p_org and m.actor_id = approver and m.status = 'ACTIVE') then
    return false;
  end if;

  -- Exactly one active customer has this number.
  if (select count(*) from public.customer_sms_number_matches(p_org, p_phone)) <> 1 then return false; end if;
  select c.id, c.name into matched_customer, customer_name from public.customers c
    where c.organization_id = p_org and public.customer_sms_zambia_number(c.phone) = p_phone and c.status = 'ACTIVE';
  if matched_customer is null then return false; end if;

  insert into public.communication_contacts (
    organization_id, connection_id, channel, external_contact_id, customer_id, display_name,
    verification_status, verified_by_actor_id, verified_at, metadata
  ) values (
    p_org, p_connection, 'SMS', external, matched_customer, customer_name,
    'VERIFIED', approver, now(), jsonb_build_object('source', 'CUSTOMER_RECORD_PHONE_TEXTED_IN')
  ) on conflict (connection_id, channel, external_contact_id) do nothing;

  select contact.id, contact.customer_id, contact.verification_status into matched_contact, contact_customer, contact_status
    from public.communication_contacts as contact
    where contact.organization_id = p_org and contact.connection_id = p_connection
      and contact.channel = 'SMS' and contact.external_contact_id = external;
  -- A number already linked to someone else, or under review, is left for staff to sort out.
  if matched_contact is null or contact_customer <> matched_customer or contact_status <> 'VERIFIED' then return false; end if;

  insert into public.communication_messages (
    organization_id, connection_id, contact_id, channel, direction, provider_message_id,
    message_type, text_body, delivery_status, occurred_at, provenance
  ) values (
    p_org, p_connection, matched_contact, 'SMS', 'INBOUND', p_provider_id,
    'text', left(p_body, 1600), 'RECEIVED', p_occurred_at,
    jsonb_build_object('source', 'BUSINESS_PHONE_INBOUND', 'environment', 'live')
  ) on conflict (connection_id, provider_message_id) do nothing returning id into inbound_id;

  -- The message and STOP take effect together. A resent notification can't restore a withdrawn opt-out.
  if inbound_id is not null and upper(btrim(p_body)) in ('STOP', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT') then
    insert into public.customer_message_opt_outs (organization_id, customer_id, channel, origin, reason)
      values (p_org, matched_customer, 'SMS', 'SMS_STOP', 'Customer requested no further SMS.')
      on conflict (organization_id, customer_id, channel) where withdrawn_at is null do nothing;
  end if;
  return inbound_id is not null;
end;
$$;
revoke all on function public.customer_phone_sms_receive(uuid, uuid, text, text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.customer_phone_sms_receive(uuid, uuid, text, text, text, text, timestamptz) to service_role;
