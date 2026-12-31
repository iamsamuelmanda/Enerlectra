-- Unnumbered candidate. 291 must be present first.
begin;
create function private.assert_equipment_check_lease(p_org uuid,p_connection uuid,p_lease uuid,p_credential text)
returns void language plpgsql security invoker set search_path='' as $$
begin
 perform 1 from public.equipment_connection_checks k where k.organization_id=p_org and k.connection_id=p_connection
   and k.lease_token=p_lease and k.lease_expires_at>clock_timestamp() for update;
 if not found then raise exception 'EQUIPMENT_CHECK_LEASE_LOST';end if;
 perform 1 from public.integration_connections c where c.organization_id=p_org and c.id=p_connection and c.status='ACTIVE'
   and c.access_scopes->>'read'='true' and c.credential_ciphertext=p_credential for update;
 if not found then raise exception 'EQUIPMENT_SIGN_IN_CHANGED';end if;
end $$;
create function public.save_equipment_devices_fenced(p_organization_id uuid,p_connection_id uuid,p_lease_token uuid,p_credential_used text,p_devices jsonb)
returns integer language plpgsql security invoker set search_path='' as $$
begin perform private.assert_equipment_check_lease(p_organization_id,p_connection_id,p_lease_token,p_credential_used);
 return public.save_equipment_devices(p_organization_id,p_connection_id,p_devices);end $$;
create function public.record_connected_fault_fenced(p_organization_id uuid,p_connection_id uuid,p_lease_token uuid,p_credential_used text,
 p_external_device_id text,p_source_event_id text,p_code text,p_title text,p_severity text,p_observed_at timestamptz,p_cleared_at timestamptz,p_details jsonb default '{}'::jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
begin perform private.assert_equipment_check_lease(p_organization_id,p_connection_id,p_lease_token,p_credential_used);
 return public.record_connected_fault(p_organization_id,p_connection_id,p_external_device_id,p_source_event_id,p_code,p_title,p_severity,p_observed_at,p_cleared_at,p_details);end $$;
create function public.refresh_equipment_credential_fenced(p_organization_id uuid,p_connection_id uuid,p_lease_token uuid,p_credential_used text,p_credential_new text)
returns boolean language plpgsql security invoker set search_path='' as $$
begin perform private.assert_equipment_check_lease(p_organization_id,p_connection_id,p_lease_token,p_credential_used);
 if p_credential_new is null or length(p_credential_new)=0 then raise exception 'EQUIPMENT_CREDENTIAL_INVALID';end if;
 update public.integration_connections set credential_ciphertext=p_credential_new where organization_id=p_organization_id and id=p_connection_id;
 return found;end $$;
-- Same signature as 291, but an expired or rotated credential cannot advance
-- the next due time or the faults cursor. A later valid claim does the work.
create or replace function public.finish_equipment_check(p_connection_id uuid,p_lease_token uuid,p_credential_used text,
 p_error_code text,p_next_check_at timestamptz,p_faults_since timestamptz,p_devices_checked boolean,p_sign_in_ended boolean)
returns boolean language plpgsql security invoker set search_path='' as $$
declare v_org uuid;
begin
 select k.organization_id into v_org from public.equipment_connection_checks k where k.connection_id=p_connection_id
 and k.lease_token=p_lease_token and k.lease_expires_at>clock_timestamp() for update;
 if not found then return false;end if;
 perform 1 from public.integration_connections c where c.organization_id=v_org and c.id=p_connection_id
  and c.status='ACTIVE' and c.credential_ciphertext=p_credential_used for update;
 if not found then return false;end if;
 update public.equipment_connection_checks k set lease_token=null,lease_expires_at=null,next_check_at=p_next_check_at,
  failure_count=case when p_error_code is null then 0 else k.failure_count+1 end,
  faults_since=case when p_error_code is null then coalesce(p_faults_since,k.faults_since) else k.faults_since end,
  devices_checked_at=case when p_error_code is null and p_devices_checked then now() else k.devices_checked_at end,
  last_success_at=case when p_error_code is null then now() else k.last_success_at end
  where k.connection_id=p_connection_id and k.organization_id=v_org;
 update public.integration_connections c set sync_status=case when p_error_code is null then 'HEALTHY' when p_sign_in_ended then 'ERROR' else 'DEGRADED' end,
   last_error_code=p_error_code,last_sync_at=case when p_error_code is null then now() else c.last_sync_at end,updated_at=now()
  where c.organization_id=v_org and c.id=p_connection_id;
 return true;end $$;
do $$declare f text;begin foreach f in array array[
 'private.assert_equipment_check_lease(uuid,uuid,uuid,text)',
 'public.save_equipment_devices_fenced(uuid,uuid,uuid,text,jsonb)',
 'public.record_connected_fault_fenced(uuid,uuid,uuid,text,text,text,text,text,text,timestamptz,timestamptz,jsonb)',
 'public.refresh_equipment_credential_fenced(uuid,uuid,uuid,text,text)'
 ] loop execute 'revoke all on function '||f||' from public,anon,authenticated';execute 'grant execute on function '||f||' to service_role';end loop;end $$;
commit;

create or replace function public.claim_equipment_connections_fenced(p_provider_keys text[], p_limit integer default 3, p_lease_seconds integer default 300, p_organization_id uuid default null)
returns table (connection_id uuid, organization_id uuid, provider_key text, credential_ciphertext text, lease_token uuid,
  faults_since timestamptz, devices_checked_at timestamptz, failure_count integer)
language plpgsql security invoker set search_path = '' as $$
begin
  -- Serialize bounded claim decisions, not provider calls; at most one active Victron account.
  perform pg_catalog.pg_advisory_xact_lock(2036721981,3);
  insert into public.equipment_connection_checks (connection_id, organization_id)
  select c.id, c.organization_id from public.integration_connections c
   where c.provider_key = any(p_provider_keys) and c.status = 'ACTIVE' and c.credential_ciphertext is not null and c.access_scopes->>'read'='true'
       and (p_organization_id is null or c.organization_id=p_organization_id)
  on conflict on constraint equipment_connection_checks_pkey do nothing;

  return query
  with due as (
    select k.connection_id from public.equipment_connection_checks k
      join public.integration_connections c on c.organization_id = k.organization_id and c.id = k.connection_id
     where c.provider_key = any(p_provider_keys) and c.status = 'ACTIVE' and c.credential_ciphertext is not null and c.access_scopes->>'read'='true'
       and (p_organization_id is null or c.organization_id=p_organization_id)
       and c.sync_status <> 'ERROR'
       and k.next_check_at <= pg_catalog.now()
       and (c.provider_key <> 'VICTRON_VRM' or not exists (select 1 from public.equipment_connection_checks busy join public.integration_connections bc on bc.id=busy.connection_id where bc.provider_key='VICTRON_VRM' and busy.lease_expires_at>pg_catalog.now()))
       and (k.lease_expires_at is null or k.lease_expires_at < pg_catalog.now())
     order by k.next_check_at
     limit 1
     for update of k skip locked
  ), claimed as (
    update public.equipment_connection_checks k
       set lease_token = gen_random_uuid(),
           lease_expires_at = pg_catalog.now() + make_interval(secs => greatest(30, least(coalesce(p_lease_seconds,300), 1800)))
      from due where k.connection_id = due.connection_id
    returning k.*
  )
  select x.connection_id, x.organization_id, c.provider_key, c.credential_ciphertext, x.lease_token,
         x.faults_since, x.devices_checked_at, x.failure_count
    from claimed x join public.integration_connections c on c.organization_id = x.organization_id and c.id = x.connection_id;
end $$;


revoke all on function public.claim_equipment_connections_fenced(text[],integer,integer,uuid) from public,anon,authenticated;
grant execute on function public.claim_equipment_connections_fenced(text[],integer,integer,uuid) to service_role;
