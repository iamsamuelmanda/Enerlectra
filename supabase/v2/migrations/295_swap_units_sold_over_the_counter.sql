-- 295: swap a faulty unit that was sold over the counter.
-- The swap from migration 242 accepted only units installed at a site. A distributor sells to customers
-- with no site here, so a warranty swap was refused and had to be recorded as two loose movements.
-- A unit sold to a customer is now swapped the same way: the faulty one comes back as faulty stock and the
-- replacement goes out against the same claim or case, in one transaction. No site or equipment record is made up.
begin;

CREATE OR REPLACE FUNCTION public.swap_stock_unit(p_organization_id uuid, p_actor_id uuid, p_swap_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET row_security TO 'off'
AS $function$
declare product public.stock_products%rowtype; faulty public.stock_units%rowtype; site uuid; from_loc uuid; return_loc uuid;
  claim uuid; support uuid; ref_type text; ref_id uuid; out_id uuid; in_id uuid; new_asset uuid;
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
  return jsonb_build_object('returnMovementId', out_id, 'replacementMovementId', in_id, 'replacementAssetId', new_asset);
end;
$function$;

revoke all on function public.swap_stock_unit(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.swap_stock_unit(uuid, uuid, uuid, jsonb) to service_role;

commit;
