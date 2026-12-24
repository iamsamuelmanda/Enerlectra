-- 241: Bring existing pay-as-you-go accounts in from a spreadsheet.
--
-- Operators moving from Excel or another PAYGo system already have hundreds
-- of accounts part way through their plan. import_paygo_account opens one
-- account with its opening balance:
-- - the customer is matched by phone number (digits and +) or created;
-- - the device is matched by serial number when one is given;
-- - the amount already paid is recorded as an opening balance payment with
--   reference OPENING-<account number>, and the paid-up date is the one from
--   the old system, not recalculated;
-- - paid in full marks it paid off; below the deposit leaves it waiting.
-- The same account id twice returns the same account.

create or replace function public.import_paygo_account(p_organization_id uuid, p_actor_id uuid, p_account_id uuid, p_payload jsonb)
returns public.paygo_accounts language plpgsql security definer set search_path = '' set row_security = off as $$
declare account public.paygo_accounts%rowtype; plan public.paygo_plans%rowtype; customer uuid; device uuid;
  v_name text; v_phone text; digits text; number text; paid numeric; until timestamptz; serial text; new_status text;
begin
  if p_organization_id is null or p_actor_id is null or p_account_id is null or jsonb_typeof(p_payload) is distinct from 'object'
    or exists (select 1 from jsonb_object_keys(p_payload) k where k not in ('customerName','phone','accountNumber','planName','amountPaid','paidUntil','deviceSerial')) then
    raise exception 'PAYGO_IMPORT_INVALID';
  end if;
  perform private.paygo_guard(p_organization_id, p_actor_id);
  select * into account from public.paygo_accounts where organization_id = p_organization_id and id = p_account_id;
  if found then return account; end if;

  v_name := btrim(coalesce(p_payload->>'customerName', ''));
  v_phone := nullif(btrim(coalesce(p_payload->>'phone', '')), '');
  digits := nullif(regexp_replace(coalesce(v_phone, ''), '[^0-9+]', '', 'g'), '');
  number := nullif(btrim(coalesce(p_payload->>'accountNumber', '')), '');
  serial := nullif(btrim(coalesce(p_payload->>'deviceSerial', '')), '');
  begin
    paid := coalesce(nullif(p_payload->>'amountPaid', '')::numeric, 0);
    until := nullif(p_payload->>'paidUntil', '')::timestamptz;
  exception when others then raise exception 'PAYGO_IMPORT_INVALID';
  end;
  if number is null then raise exception 'PAYGO_IMPORT_ACCOUNT_NUMBER_REQUIRED'; end if;
  if paid < 0 or paid <> round(paid, 2) then raise exception 'PAYGO_AMOUNT_INVALID'; end if;
  select * into plan from public.paygo_plans
  where organization_id = p_organization_id and lower(btrim(paygo_plans.name)) = lower(btrim(coalesce(p_payload->>'planName', ''))) and status = 'ACTIVE';
  if not found then raise exception 'PAYGO_PLAN_INVALID'; end if;

  -- Customer by phone, else a new customer record.
  if digits is not null then
    select id into customer from public.customers
    where organization_id = p_organization_id and regexp_replace(customers.phone, '[^0-9+]', '', 'g') = digits and status = 'ACTIVE'
    order by created_at limit 1;
  end if;
  if customer is null then
    if length(v_name) not between 1 and 200 then raise exception 'PAYGO_IMPORT_CUSTOMER_REQUIRED'; end if;
    insert into public.customers (organization_id, name, phone, status, metadata)
    values (p_organization_id, v_name, v_phone, 'ACTIVE', jsonb_build_object('source', 'paygo_import', 'createdBy', p_actor_id))
    returning id into customer;
  end if;
  if serial is not null then
    select id into device from public.assets
    where organization_id = p_organization_id and upper(regexp_replace(serial_number, '[^A-Za-z0-9]', '', 'g')) = upper(regexp_replace(serial, '[^A-Za-z0-9]', '', 'g'))
    limit 1;
    if device is null then raise exception 'PAYGO_DEVICE_INVALID'; end if;
  end if;

  account := public.open_paygo_account(p_organization_id, p_actor_id, p_account_id,
    jsonb_strip_nulls(jsonb_build_object('customerId', customer, 'planId', plan.id, 'accountNumber', number, 'assetId', device)));
  if paid > 0 then
    new_status := case when paid >= account.full_price then 'PAID_OFF' when paid >= account.deposit_amount then 'ACTIVE' else 'AWAITING_DEPOSIT' end;
    if new_status = 'ACTIVE' and until is null then raise exception 'PAYGO_IMPORT_PAID_UNTIL_REQUIRED'; end if;
    insert into public.paygo_payments (id, organization_id, account_id, amount, currency, received_at, payment_reference, days_bought, paid_until_after, status_after, request_payload, recorded_by_actor_id)
    values (gen_random_uuid(), p_organization_id, account.id, paid, account.currency, pg_catalog.now(), 'OPENING-' || account.account_number, 0,
      case when new_status = 'ACTIVE' then until end, new_status,
      jsonb_build_object('source', 'import', 'openingBalance', true, 'paidUntil', until), p_actor_id);
    update public.paygo_accounts set amount_paid = paid, status = new_status,
      paid_until = case when new_status = 'ACTIVE' then until end,
      activated_at = case when new_status in ('ACTIVE','PAID_OFF') then pg_catalog.now() end,
      paid_off_at = case when new_status = 'PAID_OFF' then pg_catalog.now() end,
      updated_at = pg_catalog.now()
    where organization_id = p_organization_id and id = account.id
    returning * into account;
  end if;
  return account;
exception when unique_violation then
  if sqlerrm like '%paygo_payments_reference_uq%' then raise exception 'PAYGO_PAYMENT_DUPLICATE'; end if;
  raise;
end;
$$;
revoke all on function public.import_paygo_account(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.import_paygo_account(uuid, uuid, uuid, jsonb) to service_role;
