-- 297: money received once is counted once, whichever work area records it.
-- Payment follow-ups and pay-as-you-go each refused a repeated reference in their own list, but not in each other's.
-- A business using both could put one bank transfer against an invoice and also top up a pay-as-you-go account with it.
-- The refusals are the ones both already use. Existing records are not touched.
begin;
set local lock_timeout = '5s';

create or replace function private.payment_counted_once()
returns trigger language plpgsql security definer set search_path to '' set row_security to 'off' as $function$
declare reference text := upper(btrim(coalesce(new.payment_reference, '')));
begin
  if reference <> '' then
    -- Two people saving the same reference at the same moment take turns.
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('payment-once:' || new.organization_id::text || ':' || reference, 0));
  end if;
  if tg_table_name = 'paygo_payments' then
    if reference <> '' and exists (select 1 from public.collection_allocations a
        where a.organization_id = new.organization_id and upper(btrim(a.payment_reference)) = reference) then
      raise exception 'PAYGO_PAYMENT_DUPLICATE';
    end if;
    if new.payment_check_id is not null and exists (select 1 from public.payment_reconciliation_cases c
        where c.organization_id = new.organization_id and c.id = new.payment_check_id and c.collection_allocation_id is not null) then
      raise exception 'PAYGO_PAYMENT_CHECK_USED';
    end if;
  elsif reference <> '' and exists (select 1 from public.paygo_payments p
      where p.organization_id = new.organization_id and upper(btrim(p.payment_reference)) = reference) then
    raise exception 'COLLECTION_PAYMENT_REFERENCE_CONFLICT';
  end if;
  return new;
end;
$function$;
revoke all on function private.payment_counted_once() from public, anon, authenticated, service_role;

-- A payment check already used to top up a pay-as-you-go account cannot also be applied to an amount owed.
create or replace function private.payment_check_applied_once()
returns trigger language plpgsql security definer set search_path to '' set row_security to 'off' as $function$
begin
  if exists (select 1 from public.paygo_payments p where p.organization_id = new.organization_id and p.payment_check_id = new.id) then
    raise exception 'COLLECTION_PAYMENT_REFERENCE_CONFLICT';
  end if;
  return new;
end;
$function$;
revoke all on function private.payment_check_applied_once() from public, anon, authenticated, service_role;

create index if not exists collection_allocations_reference_any_case_idx
  on public.collection_allocations (organization_id, upper(btrim(payment_reference)));

create trigger paygo_payment_counted_once before insert on public.paygo_payments
  for each row execute function private.payment_counted_once();
create trigger collection_payment_counted_once before insert on public.collection_allocations
  for each row execute function private.payment_counted_once();
create trigger payment_check_applied_once before update of collection_allocation_id on public.payment_reconciliation_cases
  for each row when (new.collection_allocation_id is not null and old.collection_allocation_id is null)
  execute function private.payment_check_applied_once();

commit;
