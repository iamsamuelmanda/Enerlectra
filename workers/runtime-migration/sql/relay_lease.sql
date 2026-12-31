-- Unnumbered candidate: add durable fencing to existing byte-preserving relay.
begin;
alter table public.webhook_relay_inbox add column delivery_lease uuid;
-- Old Render callers remain valid for their legacy claims only. They cannot
-- acknowledge a new Worker claim, even after their original two-minute wait.
create or replace function public.claim_relayed_webhooks(p_limit integer)
returns setof public.webhook_relay_inbox language plpgsql security definer set search_path='' as $$
begin
 return query update public.webhook_relay_inbox w set status='DELIVERING',attempts=w.attempts+1,next_attempt_at=now()+interval '2 minutes'
 where w.id in(select id from public.webhook_relay_inbox where status in ('PENDING','DELIVERING') and next_attempt_at<=now()
  and delivery_lease is null order by received_at limit greatest(1,least(coalesce(p_limit,10),50)) for update skip locked) returning w.*;
end $$;
create or replace function public.finish_relayed_webhook(p_id uuid,p_status integer)
returns void language plpgsql security definer set search_path='' as $$
begin
 update public.webhook_relay_inbox w set last_status=p_status,status=case
  when p_status between 200 and 299 then 'DELIVERED' when p_status in (400,401,403,404) then 'REJECTED'
  when w.attempts>=10 then 'FAILED' else 'PENDING' end,
 finished_at=case when p_status between 200 and 299 or p_status in(400,401,403,404) or w.attempts>=10 then now() end,
 next_attempt_at=now()+make_interval(secs=>least(3600,15*power(2,least(w.attempts,8))::integer))
 where w.id=p_id and w.status='DELIVERING' and w.delivery_lease is null;
end $$;
create function public.claim_relayed_webhooks_fenced(p_limit integer default 1)
returns setof public.webhook_relay_inbox language plpgsql security definer set search_path='' as $$
begin
 return query update public.webhook_relay_inbox w set status='DELIVERING',attempts=w.attempts+1,
   next_attempt_at=clock_timestamp()+interval '2 minutes',delivery_lease=gen_random_uuid()
 where w.id in(select id from public.webhook_relay_inbox where status in('PENDING','DELIVERING')
    and next_attempt_at<=clock_timestamp() order by received_at,id limit greatest(1,least(coalesce(p_limit,1),5))
    for update skip locked) returning w.*;
end $$;
create function public.finish_relayed_webhook_fenced(p_id uuid,p_lease uuid,p_status integer)
returns boolean language plpgsql security definer set search_path='' as $$
declare n integer;
begin
 if p_status<0 or p_status>599 or p_status is null then raise exception 'RELAY_STATUS_INVALID';end if;
 update public.webhook_relay_inbox w set last_status=p_status,
  status=case when p_status between 200 and 299 then 'DELIVERED' when p_status in(400,401,403,404) then 'REJECTED'
    when w.attempts>=10 then 'FAILED' else 'PENDING' end,
  finished_at=case when p_status between 200 and 299 or p_status in(400,401,403,404) or w.attempts>=10 then clock_timestamp() end,
  next_attempt_at=clock_timestamp()+make_interval(secs=>least(3600,15*power(2,least(w.attempts,8))::integer)),
  delivery_lease=null
 where w.id=p_id and w.status='DELIVERING' and p_lease is not null and w.delivery_lease=p_lease and w.next_attempt_at>clock_timestamp();
 get diagnostics n=row_count;return n=1;
end $$;
revoke all on function public.claim_relayed_webhooks_fenced(integer) from public,anon,authenticated;
revoke all on function public.finish_relayed_webhook_fenced(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.claim_relayed_webhooks_fenced(integer) to service_role;
grant execute on function public.finish_relayed_webhook_fenced(uuid,uuid,integer) to service_role;
commit;
