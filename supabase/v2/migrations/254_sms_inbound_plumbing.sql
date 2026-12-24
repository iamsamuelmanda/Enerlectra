-- SMS plumbing: one way for any SMS route (other than Africa's Talking, which keeps its own
-- shortcode rules) to file an incoming text.
--
--  - A text from a number saved on exactly one active customer goes on that customer's
--    conversation, as before.
--  - Any other text is kept only when the company chose to keep unknown senders on that
--    connection (configuration.keep_unknown_senders). It is then filed as a "new contact"
--    (UNMATCHED) for staff to link to a customer or ignore. Otherwise it is not stored.
--  - STOP from a known customer opts them out of SMS.
-- p_route names the route inside the contact identity (for the business phone: 'phone').

create function public.customer_sms_inbound(
  p_org uuid, p_connection uuid, p_digest text, p_route text, p_phone text,
  p_provider_id text, p_body text, p_occurred_at timestamptz
) returns text language plpgsql set search_path = '' as $$
declare
  approver uuid;
  keep_unknown boolean;
  matches integer;
  matched_customer uuid;
  customer_name text;
  contact_id uuid;
  contact_customer uuid;
  contact_status text;
  inbound_id uuid;
  external text;
begin
  if p_phone !~ '^\+260[79][0-9]{8}$' or p_route !~ '^[a-z0-9-]{2,30}$' or length(btrim(coalesce(p_body, ''))) = 0
     or length(coalesce(p_provider_id, '')) not between 1 and 220 then
    return 'IGNORED';
  end if;
  external := 'sms-thread:live:' || p_route || ':' || p_phone;

  -- Recheck current scope inside this transaction, not just at the HTTP edge.
  select nullif(conn.configuration->>'inbound_matching_approved_by', '')::uuid,
         coalesce((conn.configuration->>'keep_unknown_senders')::boolean, false)
    into approver, keep_unknown
    from public.integration_connections as conn
    where conn.id = p_connection and conn.organization_id = p_org
      and conn.provider_key <> 'AFRICAS_TALKING_SMS' and conn.status = 'ACTIVE'
      and conn.credential_ciphertext is not null and conn.sms_inbound_digest = p_digest;
  if approver is null then return 'REFUSED'; end if;
  if not exists (select 1 from public.memberships m where m.organization_id = p_org and m.actor_id = approver and m.status = 'ACTIVE') then
    return 'REFUSED';
  end if;

  select count(*) into matches from public.customer_sms_number_matches(p_org, p_phone);
  if matches = 1 then
    select c.id, c.name into matched_customer, customer_name from public.customers c
      where c.organization_id = p_org and public.customer_sms_zambia_number(c.phone) = p_phone and c.status = 'ACTIVE';
  end if;

  if matched_customer is not null then
    insert into public.communication_contacts (organization_id, connection_id, channel, external_contact_id, customer_id, display_name,
      verification_status, verified_by_actor_id, verified_at, metadata)
    values (p_org, p_connection, 'SMS', external, matched_customer, customer_name,
      'VERIFIED', approver, now(), jsonb_build_object('source', 'CUSTOMER_RECORD_PHONE_TEXTED_IN'))
    on conflict (connection_id, channel, external_contact_id) do nothing;
  elsif keep_unknown then
    insert into public.communication_contacts (organization_id, connection_id, channel, external_contact_id, verification_status, metadata)
    values (p_org, p_connection, 'SMS', external, 'UNMATCHED', jsonb_build_object('source', 'UNKNOWN_SENDER'))
    on conflict (connection_id, channel, external_contact_id) do nothing;
  else
    return 'NOT_KEPT';
  end if;

  select contact.id, contact.customer_id, contact.verification_status into contact_id, contact_customer, contact_status
    from public.communication_contacts as contact
    where contact.organization_id = p_org and contact.connection_id = p_connection
      and contact.channel = 'SMS' and contact.external_contact_id = external;
  if contact_id is null or contact_status = 'REJECTED' then return 'NOT_KEPT'; end if;
  -- A number linked to someone other than the one customer who has it now is left for staff.
  if contact_status = 'VERIFIED' and matched_customer is not null and contact_customer <> matched_customer then return 'NOT_KEPT'; end if;
  if contact_status = 'VERIFIED' and matched_customer is null and not keep_unknown then return 'NOT_KEPT'; end if;

  insert into public.communication_messages (organization_id, connection_id, contact_id, channel, direction, provider_message_id,
    message_type, text_body, delivery_status, occurred_at, provenance)
  values (p_org, p_connection, contact_id, 'SMS', 'INBOUND', p_provider_id,
    'text', left(p_body, 1600), 'RECEIVED', p_occurred_at,
    jsonb_build_object('source', 'SMS_INBOUND', 'route', p_route, 'environment', 'live'))
  on conflict (connection_id, provider_message_id) do nothing returning id into inbound_id;
  if inbound_id is null then return 'DUPLICATE'; end if;

  -- The message and STOP take effect together. A resent notification can't restore a withdrawn opt-out.
  if contact_status = 'VERIFIED' and contact_customer is not null and upper(btrim(p_body)) in ('STOP', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT') then
    insert into public.customer_message_opt_outs (organization_id, customer_id, channel, origin, reason)
      values (p_org, contact_customer, 'SMS', 'SMS_STOP', 'Customer requested no further SMS.')
      on conflict (organization_id, customer_id, channel) where withdrawn_at is null do nothing;
  end if;
  return case when contact_status = 'VERIFIED' then 'CUSTOMER' else 'NEW_CONTACT' end;
end;
$$;
revoke all on function public.customer_sms_inbound(uuid, uuid, text, text, text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.customer_sms_inbound(uuid, uuid, text, text, text, text, text, timestamptz) to service_role;
