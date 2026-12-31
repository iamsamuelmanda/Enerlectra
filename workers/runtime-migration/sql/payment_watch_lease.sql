-- Unnumbered candidate. PostgreSQL is canonical; Worker delivery is a wake only.
begin;
alter table public.integration_mobile_money_collections
 add column payment_watch_lease uuid,
 add column payment_watch_expires_at timestamptz,
 add column payment_watch_connection_fingerprint text;
create index payment_watch_due_idx on public.integration_mobile_money_collections(last_reconciled_at nulls first, initiated_at)
 where posted_at is null;

create function public.claim_payment_watch(p_limit integer default 1,p_lease_seconds integer default 120)
returns table(organization_id uuid,connection_id uuid,reference text,status text,environment text,lease_token uuid)
language plpgsql security definer set search_path='' as $$
begin
 if p_limit not between 1 and 5 or p_lease_seconds not between 30 and 180 then raise exception 'PAYMENT_WATCH_CLAIM_INVALID'; end if;
 return query with due as (
   select c.id, encode(sha256(convert_to(coalesce(i.credential_ciphertext,'')||':'||coalesce(i.configuration->>'environment',''),'UTF8')),'hex') fp
   from public.integration_mobile_money_collections c
   join public.integration_connections i on i.organization_id=c.organization_id and i.id=c.connection_id
   where c.posted_at is null and c.initiated_at<clock_timestamp()-interval '2 minutes'
      and c.initiated_at>clock_timestamp()-interval '7 days'
      and (c.last_reconciled_at is null or c.last_reconciled_at<clock_timestamp()-interval '5 minutes')
      and (c.payment_watch_expires_at is null or c.payment_watch_expires_at<=clock_timestamp())
      and i.status='ACTIVE'
      and (c.status in ('successful','failed') or (c.status='pending' and i.provider_key='PAWAPAY_MOBILE_MONEY'))
   order by c.last_reconciled_at nulls first,c.initiated_at,c.id
   limit p_limit for update of c skip locked
 ), claimed as (
   update public.integration_mobile_money_collections c
      set payment_watch_lease=gen_random_uuid(),payment_watch_expires_at=clock_timestamp()+make_interval(secs=>p_lease_seconds),
          payment_watch_connection_fingerprint=due.fp
   from due where c.id=due.id returning c.*
 )
 select c.organization_id,c.connection_id,c.reference,c.status,c.environment,c.payment_watch_lease from claimed c;
end $$;

-- Check/commit against the current row, under its lock. A webhook/manual result
-- that arrived first stays unchanged. A missing/expired lease or rotated/revoked
-- connection cannot write anything. The existing canonical posting RPC remains
-- the only balance/settlement mutation, in the same atomic transaction.
create function public.finish_payment_watch(p_org uuid,p_connection uuid,p_reference text,p_lease uuid,
 p_result jsonb,p_test_balance boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 c public.integration_mobile_money_collections%rowtype;
 i public.integration_connections%rowtype;
 v_status text; v_reason text; v_environment text; v_post jsonb;
begin
 select * into c from public.integration_mobile_money_collections
  where organization_id=p_org and connection_id=p_connection and reference=p_reference for update;
 if not found or c.payment_watch_lease is distinct from p_lease or p_lease is null
   or c.payment_watch_expires_at is null or c.payment_watch_expires_at<=clock_timestamp()
 then return jsonb_build_object('accepted',false,'reason','LEASE_LOST'); end if;
 select * into i from public.integration_connections where organization_id=p_org and id=p_connection for share;
 if not found or i.status<>'ACTIVE' or c.payment_watch_connection_fingerprint is distinct from
   encode(sha256(convert_to(coalesce(i.credential_ciphertext,'')||':'||coalesce(i.configuration->>'environment',''),'UTF8')),'hex')
 then return jsonb_build_object('accepted',false,'reason','CONNECTION_CHANGED'); end if;
 if p_result is not null and c.status='pending' then
   if i.provider_key<>'PAWAPAY_MOBILE_MONEY' or i.access_scopes->>'read' is distinct from 'true'
     or p_result->>'environment' is distinct from i.configuration->>'environment'
     or (c.environment is not null and c.environment is distinct from p_result->>'environment')
     or coalesce(p_result->>'status','') not in ('pending','successful','failed')
     or jsonb_typeof(p_result->'payload') is distinct from 'object'
   then raise exception 'PAYMENT_WATCH_RESULT_INVALID'; end if;
   v_status:=p_result->>'status';
   v_reason:=p_result->>'failureReason';
   if v_status='successful' and (p_result->>'currency' is distinct from c.currency or (p_result->>'amount')::numeric is distinct from c.amount
       or (p_result->>'operator' is not null and p_result->>'operator' is distinct from c.operator)) then
     v_status:='pending';v_reason:=case when p_result->>'currency' is distinct from c.currency or (p_result->>'amount')::numeric is distinct from c.amount then 'PAWAPAY_AMOUNT_MISMATCH' else 'PAWAPAY_OPERATOR_MISMATCH' end;
   end if;
   update public.integration_mobile_money_collections set
      status=v_status, failure_reason=v_reason,
      provider_reference=case when v_status='pending' and p_result->>'providerReference' is null then provider_reference else p_result->>'providerReference' end,
      provider_payload=p_result->'payload',
      completed_at=case when v_status in ('successful','failed') then coalesce((p_result->>'completedAt')::timestamptz,clock_timestamp()) else completed_at end,
      updated_at=clock_timestamp()
    where id=c.id returning * into c;
 end if;
 if c.status in ('successful','failed') then
   v_environment:=coalesce(c.environment,case when i.provider_key='PAWAPAY_MOBILE_MONEY' then
      case when i.configuration->>'environment' in ('sandbox','production') then i.configuration->>'environment' else 'sandbox' end end);
   v_post:=public.post_provider_collection(p_org,p_connection,p_reference,v_environment,p_test_balance);
 end if;
 update public.integration_mobile_money_collections set payment_watch_lease=null,payment_watch_expires_at=null,
    payment_watch_connection_fingerprint=null,last_reconciled_at=clock_timestamp() where id=c.id;
 return jsonb_build_object('accepted',true,'status',c.status,'posted',v_post);
end $$;
revoke all on function public.claim_payment_watch(integer,integer) from public,anon,authenticated;
revoke all on function public.finish_payment_watch(uuid,uuid,text,uuid,jsonb,boolean) from public,anon,authenticated;
grant execute on function public.claim_payment_watch(integer,integer) to service_role;
grant execute on function public.finish_payment_watch(uuid,uuid,text,uuid,jsonb,boolean) to service_role;
commit;
