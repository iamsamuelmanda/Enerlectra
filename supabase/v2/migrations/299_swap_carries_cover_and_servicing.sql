-- 299: a swapped unit hands its cover and servicing to its replacement.
-- Before this, warranty cover and maintenance plans stayed on the removed unit, so the unit the customer now
-- has looked uncovered, and servicing was planned for equipment that had already gone back.
-- Nothing changes for units sold over the counter: they have no equipment record, cover or plan here.
-- Swaps recorded before this migration are not changed.
begin;

CREATE OR REPLACE FUNCTION public.swap_stock_unit(p_organization_id uuid, p_actor_id uuid, p_swap_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET row_security TO 'off'
AS $function$
declare product public.stock_products%rowtype; faulty public.stock_units%rowtype; site uuid; from_loc uuid; return_loc uuid;
  claim uuid; support uuid; ref_type text; ref_id uuid; out_id uuid; in_id uuid; new_asset uuid; carried text;
begin
  if p_organization_id is null or p_actor_id is null or p_swap_id is null or jsonb_typeof(p_payload) is distinct from 'object'
    or exists (select 1 from jsonb_object_keys(p_payload) k where k not in ('productId','faultySerial','replacementSerial','fromLocationId','returnLocationId','warrantyClaimId','supportCaseId')) then
    raise exception 'STOCK_SWAP_INVALID';
  end if;
  begin
    select * into product from public.stock_products where organization_id = p_organization_id and id = (p_payload->>'productId')::uuid;
    from_loc := (p_payload->>'fromLocationId')::uuid; return_loc := (p_payload->>'returnLocationId')::uuid;
    claim := nullif(p_payload->>'warrantyClaimId', '')::uuid; support := nullif(p_payload->>'supportCaseId', '')::uuid;
  exception when others then raise exception 'STOCK_SWAP_INVALID';
  end;
  if product.id is null or not product.tracks_serials then raise exception 'STOCK_SWAP_INVALID'; end if;
  select * into faulty from public.stock_units where organization_id = p_organization_id and product_id = product.id
    and upper(serial_number) = upper(btrim(coalesce(p_payload->>'faultySerial', '')));
  out_id := private.derived_uuid(p_swap_id, 'faulty-return'); in_id := private.derived_uuid(p_swap_id, 'replacement');
  if exists (select 1 from public.stock_movements where organization_id = p_organization_id and id = in_id) then
    select asset_id into new_asset from public.stock_units where organization_id = p_organization_id and last_movement_id = in_id and status = 'INSTALLED';
    return jsonb_build_object('returnMovementId', out_id, 'replacementMovementId', in_id, 'replacementAssetId', new_asset);
  end if;
  if faulty.id is null or faulty.status not in ('INSTALLED', 'ISSUED') then raise exception 'STOCK_SWAP_FAULTY_NOT_INSTALLED'; end if;
  -- Installed units are swapped where they stand. A unit that was sold keeps no site, even if it once had one.
  if faulty.status = 'INSTALLED' then
    select site_id into site from public.assets where organization_id = p_organization_id and id = faulty.asset_id;
    if site is null then raise exception 'STOCK_SWAP_FAULTY_NOT_INSTALLED'; end if;
  end if;
  carried := ' (carried over from ' || left(faulty.serial_number, 120) || ')';
  ref_type := case when claim is not null then 'WARRANTY_CLAIM' when support is not null then 'SUPPORT_CASE' end;
  ref_id := coalesce(claim, support);
  perform public.record_stock_movement(p_organization_id, p_actor_id, out_id, jsonb_strip_nulls(jsonb_build_object('productId', product.id,
    'movementType', 'RETURN', 'quantity', 1, 'toLocationId', return_loc, 'serialNumbers', jsonb_build_array(faulty.serial_number), 'condition', 'FAULTY',
    'referenceType', coalesce(ref_type, 'OTHER'), 'referenceId', ref_id, 'referenceText', case when ref_type is null then 'Unit swap' end)));
  perform public.record_stock_movement(p_organization_id, p_actor_id, in_id, jsonb_strip_nulls(jsonb_build_object('productId', product.id,
    'movementType', 'ISSUE', 'quantity', 1, 'fromLocationId', from_loc, 'serialNumbers', jsonb_build_array(btrim(coalesce(p_payload->>'replacementSerial', ''))),
    'installAtSiteId', site, 'referenceType', coalesce(ref_type, 'OTHER'), 'referenceId', ref_id, 'referenceText', case when ref_type is null then 'Unit swap' end)));
  if site is null then
    return jsonb_build_object('returnMovementId', out_id, 'replacementMovementId', in_id, 'replacementAssetId', null);
  end if;
  select asset_id into new_asset from public.stock_units where organization_id = p_organization_id and last_movement_id = in_id;
  update public.assets set metadata = metadata || jsonb_build_object('replacesAssetId', faulty.asset_id) where organization_id = p_organization_id and id = new_asset;
  update public.assets set metadata = metadata || jsonb_build_object('replacedByAssetId', new_asset) where organization_id = p_organization_id and id = faulty.asset_id;
  -- The replacement gets what is left of the cover: same policy, same end date. The old record stays for its claims.
  insert into public.asset_warranty_coverages (organization_id, asset_id, policy_reference, coverage_type, starts_on, ends_on, evidence_reference, status, created_by_actor_id, last_actor_id)
  select c.organization_id, new_asset, c.policy_reference, c.coverage_type, c.starts_on, c.ends_on,
    left(c.evidence_reference, 300 - length(carried)) || carried, 'ACTIVE', p_actor_id, p_actor_id
  from public.asset_warranty_coverages c
  where c.organization_id = p_organization_id and c.asset_id = faulty.asset_id and c.status = 'ACTIVE' and c.ends_on >= pg_catalog.now()::date
  on conflict (organization_id, asset_id, policy_reference) do nothing;
  -- Servicing that is still to come follows the unit in use. The plan keeps its history, interval and next date.
  update public.maintenance_plans set asset_id = new_asset, last_actor_id = p_actor_id, updated_at = pg_catalog.now()
  where organization_id = p_organization_id and asset_id = faulty.asset_id and status in ('OPEN', 'ACTIVE', 'PAUSED');
  return jsonb_build_object('returnMovementId', out_id, 'replacementMovementId', in_id, 'replacementAssetId', new_asset);
end;
$function$;

revoke all on function public.swap_stock_unit(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.swap_stock_unit(uuid, uuid, uuid, jsonb) to service_role;

CREATE OR REPLACE FUNCTION private.warranty_expiry_candidates()
 RETURNS TABLE(organization_id uuid, coverage_id uuid, asset_id uuid, recipient_actor_id uuid, policy_reference text, coverage_type text, ends_on date, days_until_expiry integer, notification_key text)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
with active_coverages as (
  select c.id as coverage_id, c.organization_id, c.asset_id, c.policy_reference,
         c.coverage_type, c.ends_on
  from public.asset_warranty_coverages c
  join public.organizations o on o.id = c.organization_id and o.status = 'ACTIVE'
  join public.organization_capabilities cap on cap.organization_id = c.organization_id
    and cap.capability_key = 'WARRANTY' and cap.status = 'ENABLED'
  where c.status = 'ACTIVE'
    and c.ends_on <= (pg_catalog.now() + interval '30 days')::date
    and c.ends_on >= pg_catalog.now()::date
    -- A unit that was swapped out is no longer in use. Its replacement carries the cover and the reminder.
    and not exists (select 1 from public.assets a where a.organization_id = c.organization_id and a.id = c.asset_id and a.metadata ? 'replacedByAssetId')
),
recipients as (
  select ac.*, m.actor_id as recipient_actor_id
  from active_coverages ac
  join public.memberships m on m.organization_id = ac.organization_id and m.status = 'ACTIVE'
  join public.actors a on a.id = m.actor_id and a.status = 'ACTIVE'
  join public.membership_roles mr on mr.membership_id = m.id
  join public.role_permissions rp on rp.role_id = mr.role_id
  join public.permissions permission on permission.id = rp.permission_id and permission.key = 'asset.read'
),
deduplicated_recipients as (
  select distinct organization_id, coverage_id, asset_id, recipient_actor_id,
         policy_reference, coverage_type, ends_on
  from recipients
)
select r.organization_id, r.coverage_id, r.asset_id, r.recipient_actor_id,
       r.policy_reference, r.coverage_type, r.ends_on,
       (r.ends_on - pg_catalog.now()::date) as days_until_expiry,
       case
         when r.ends_on = pg_catalog.now()::date then 'expired'
         when r.ends_on <= (pg_catalog.now() + interval '7 days')::date then '7day'
         when r.ends_on <= (pg_catalog.now() + interval '14 days')::date then '14day'
         else '30day'
       end as notification_key
from deduplicated_recipients r;
$function$;

revoke all on function private.warranty_expiry_candidates() from public, anon, authenticated;

commit;
