-- Unnumbered candidate, after 131. Opt-in only; quiesce old identity workers before activating.
alter table public.integration_identity_resolution_jobs add column if not exists lease_token uuid;
alter table public.integration_identity_resolution_jobs add column if not exists lease_expires_at timestamptz;

create or replace function public.enqueue_integration_identity_resolution()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.entity_type not in ('CUSTOMER', 'ASSET', 'SITE') then return new; end if;
  if tg_op = 'UPDATE' and new.current_payload_hash is not distinct from old.current_payload_hash
      and new.current_normalized is not distinct from old.current_normalized then
    return new;
  end if;
  insert into public.integration_identity_resolution_jobs (
    organization_id, source_record_id, source_payload_hash, status, attempt_count,
    available_at, locked_at, error_code, updated_at
  ) values (
    new.organization_id, new.id, new.current_payload_hash, 'QUEUED', 0,
    now(), null, null, now()
  )
  on conflict (organization_id, source_record_id) do update
    set source_payload_hash = excluded.source_payload_hash,
        status = 'QUEUED', attempt_count = 0, available_at = now(),
        locked_at = null, lease_token = null, lease_expires_at = null, error_code = null, completed_at = null, updated_at = now();
  return new;
end;
$$;
drop trigger if exists integration_source_record_identity_enqueue on public.integration_source_records;
create trigger integration_source_record_identity_enqueue
  after insert or update of current_payload_hash, current_normalized on public.integration_source_records
  for each row execute function public.enqueue_integration_identity_resolution();
revoke all on function public.enqueue_integration_identity_resolution() from public, anon, authenticated;
grant execute on function public.enqueue_integration_identity_resolution() to service_role;

create or replace function public.claim_integration_identity_resolution_jobs(
  p_organization_id uuid default null,
  p_limit integer default 50
)
returns setof public.integration_identity_resolution_jobs
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  return query
  with candidates as (
    select j.id
    from public.integration_identity_resolution_jobs j
    where (p_organization_id is null or j.organization_id = p_organization_id)
      and j.lease_token is null
      and (
        (j.status in ('QUEUED','FAILED') and j.available_at <= now())
        or (j.status = 'PROCESSING' and j.locked_at < now() - interval '5 minutes')
      )
    order by j.created_at
    for update skip locked
    limit greatest(1, least(coalesce(p_limit, 50), 100))
  )
  update public.integration_identity_resolution_jobs j
    set status = 'PROCESSING', attempt_count = j.attempt_count + 1,
        locked_at = now(), updated_at = now()
  from candidates c
  where j.id = c.id
  returning j.*;
end;
$$;
revoke all on function public.claim_integration_identity_resolution_jobs(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_integration_identity_resolution_jobs(uuid, integer) to service_role;


create or replace function public.claim_identity_jobs_fenced(
  p_organization_id uuid default null,
  p_limit integer default 50
)
returns setof public.integration_identity_resolution_jobs
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  return query
  with candidates as (
    select j.id
    from public.integration_identity_resolution_jobs j
    where (p_organization_id is null or j.organization_id = p_organization_id)
      and (
        (j.status in ('QUEUED','FAILED') and j.available_at <= now())
        or (j.status = 'PROCESSING' and ((j.lease_token is null and j.locked_at < now() - interval '5 minutes') or j.lease_expires_at <= now()))
      )
    order by j.created_at
    for update skip locked
    limit greatest(1, least(coalesce(p_limit, 50), 100))
  )
  update public.integration_identity_resolution_jobs j
    set status = 'PROCESSING', attempt_count = j.attempt_count + 1,
        locked_at = now(), lease_token = gen_random_uuid(), lease_expires_at = now() + interval '5 minutes', updated_at = now()
  from candidates c
  where j.id = c.id
  returning j.*;
end;
$$;
revoke all on function public.claim_identity_jobs_fenced(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_identity_jobs_fenced(uuid, integer) to service_role;

create or replace function public.identity_job_write_fenced(
 p_job_id uuid, p_organization_id uuid, p_source_record_id uuid, p_payload_hash text,
 p_lease_token uuid, p_action text, p_value jsonb
) returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare src public.integration_source_records%rowtype; j public.integration_identity_resolution_jobs%rowtype;
 entity text; canonical uuid; candidate_table text; ok boolean; ev jsonb;
begin
 -- Match source trigger's lock ordering: source before job.
 select * into src from public.integration_source_records
 where organization_id=p_organization_id and id=p_source_record_id for share;
 if not found or src.current_payload_hash is distinct from p_payload_hash then raise exception 'IDENTITY_LEASE_LOST'; end if;
 select * into j from public.integration_identity_resolution_jobs
 where organization_id=p_organization_id and id=p_job_id and source_record_id=p_source_record_id for update;
 if not found or j.status <> 'PROCESSING' or p_lease_token is null or j.lease_token is distinct from p_lease_token
   or j.lease_expires_at is null or j.lease_expires_at <= clock_timestamp()
   or j.source_payload_hash is distinct from p_payload_hash
 then raise exception 'IDENTITY_LEASE_LOST'; end if;
 if p_action in ('PROPOSE','CASE') then
   entity := p_value->>'entityType'; canonical := nullif(p_value->>'canonicalEntityId','')::uuid;
   if entity is distinct from src.entity_type or entity not in ('CUSTOMER','ASSET','SITE') then raise exception 'IDENTITY_TARGET_INVALID'; end if;
   if canonical is not null then
     candidate_table := case entity when 'CUSTOMER' then 'customers' when 'ASSET' then 'assets' when 'SITE' then 'sites' end;
     execute format('select exists(select 1 from public.%I where organization_id=$1 and id=$2)',candidate_table)
       into ok using p_organization_id,canonical;
     if not ok then raise exception 'IDENTITY_TARGET_INVALID'; end if;
   end if;
   ev := coalesce(p_value->'evidence','{}'::jsonb) || jsonb_build_object('sourcePayloadHash',p_payload_hash);
 end if;
 if p_action = 'SUPERSEDE' then
   update public.integration_identity_links set status='SUPERSEDED',updated_at=now()
   where organization_id=p_organization_id and source_record_id=p_source_record_id and status in ('PROPOSED','REVIEW');
 elsif p_action='PROPOSE' then
   if canonical is null then raise exception 'IDENTITY_TARGET_INVALID'; end if;
   if exists(select 1 from public.integration_identity_links where organization_id=p_organization_id and source_record_id=p_source_record_id and status='CONFIRMED') then return true; end if;
   insert into public.integration_identity_links(organization_id,source_record_id,canonical_entity_type,canonical_entity_id,match_method,confidence,status,evidence)
   values(p_organization_id,p_source_record_id,entity,canonical,p_value->>'method',(p_value->>'confidence')::numeric,'PROPOSED',ev||'{"requiresHumanConfirmation":true}'::jsonb)
   on conflict(organization_id,source_record_id,canonical_entity_type,canonical_entity_id) do update
     set match_method=excluded.match_method, confidence=excluded.confidence,status='PROPOSED',evidence=excluded.evidence,updated_at=now()
     where integration_identity_links.status in ('PROPOSED','REVIEW','SUPERSEDED')
        or (integration_identity_links.status='REJECTED' and integration_identity_links.evidence->>'sourcePayloadHash' is distinct from p_payload_hash);
 elsif p_action='CASE' then
   insert into public.integration_reconciliation_cases(organization_id,source_record_id,canonical_entity_type,canonical_entity_id,conflict_key,conflict_kind,source_value,canonical_value,evidence,status)
   values(p_organization_id,p_source_record_id,entity,canonical,p_value->>'conflictKey',p_value->>'conflictKind',p_value->'sourceValue',p_value->'canonicalValue',ev,'OPEN')
   on conflict(organization_id,source_record_id,conflict_key) where status in ('OPEN','IN_REVIEW') do update
     set canonical_entity_type=excluded.canonical_entity_type, canonical_entity_id=excluded.canonical_entity_id,
       conflict_kind=excluded.conflict_kind, source_value=excluded.source_value,canonical_value=excluded.canonical_value,
       evidence=excluded.evidence,updated_at=now();
 elsif p_action='COMPLETE' then
   update public.integration_identity_resolution_jobs set status='COMPLETED',completed_at=now(),locked_at=null,
     lease_token=null,lease_expires_at=null,error_code=null,updated_at=now() where id=j.id;
 elsif p_action='FAIL' then
   update public.integration_identity_resolution_jobs set status=case when j.attempt_count>=8 then 'DEAD' else 'FAILED' end,
   available_at=now()+make_interval(secs=>least(60*power(2,greatest(0,j.attempt_count-1)),3600)::double precision),
   locked_at=null,lease_token=null,lease_expires_at=null,error_code=left(p_value->>'code',80),updated_at=now() where id=j.id;
 else raise exception 'IDENTITY_ACTION_INVALID';
 end if;
 return true;
end $$;
revoke all on function public.identity_job_write_fenced(uuid,uuid,uuid,text,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.identity_job_write_fenced(uuid,uuid,uuid,text,uuid,text,jsonb) to service_role;
