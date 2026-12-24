-- Webhook relay: WhatsApp and payment notifications are accepted at Cloudflare and kept here
-- until the API server can process them, so a notification is not lost while the server is
-- asleep, restarting or briefly blocked.
--
--  - The Cloudflare Worker can only call relay_webhook(). It holds a relay secret and the
--    public (anon) key, never the service key. The function checks the secret against a hash
--    and can only add a row; it cannot read anything back.
--  - The original bytes and the provider's signature headers are kept exactly, so the server
--    verifies and routes each notification with its existing code, as if it arrived directly.
--  - The server claims rows with claim_relayed_webhooks() and records the outcome with
--    finish_relayed_webhook(). Both are for the service role only.

create table public.webhook_relay_inbox (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider in ('WHATSAPP', 'LENCO', 'PAWAPAY')),
  path text not null check (path ~ '^/api/integrations/(whatsapp/webhook|mobile-money/lenco|mobile-money/pawapay/[0-9a-f-]{36})$'),
  headers jsonb not null default '{}'::jsonb check (jsonb_typeof(headers) = 'object'),
  body_base64 text not null check (length(body_base64) between 1 and 400000),
  body_sha256 text not null check (body_sha256 ~ '^[0-9a-f]{64}$'),
  status text not null default 'PENDING' check (status in ('PENDING', 'DELIVERING', 'DELIVERED', 'REJECTED', 'FAILED')),
  attempts integer not null default 0,
  last_status integer,
  received_at timestamptz not null default now(),
  next_attempt_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (provider, path, body_sha256)
);
create index webhook_relay_inbox_due on public.webhook_relay_inbox (next_attempt_at) where status in ('PENDING', 'DELIVERING');
alter table public.webhook_relay_inbox enable row level security;
revoke all on public.webhook_relay_inbox from anon, authenticated;

-- Only the hash of the relay secret is stored. Set it with:
--   insert into private.webhook_relay_secret (secret_sha256) values (encode(extensions.digest('<secret>', 'sha256'), 'hex'));
create schema if not exists private;
create table private.webhook_relay_secret (
  secret_sha256 text primary key check (secret_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);
revoke all on private.webhook_relay_secret from anon, authenticated;

create function public.relay_webhook(p_secret text, p_provider text, p_path text, p_headers jsonb, p_body_base64 text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  body bytea;
  allowed text[] := array['content-type', 'x-hub-signature-256', 'x-lenco-signature', 'signature', 'signature-input', 'content-digest', 'x-request-id'];
  kept jsonb := '{}'::jsonb;
  name text;
begin
  if p_secret is null or length(p_secret) < 32 or not exists (
    select 1 from private.webhook_relay_secret s
    where s.secret_sha256 = encode(extensions.digest(p_secret, 'sha256'), 'hex')
  ) then
    return 'REFUSED';
  end if;
  if p_provider not in ('WHATSAPP', 'LENCO', 'PAWAPAY') or p_body_base64 is null or length(p_body_base64) not between 1 and 400000 then
    return 'INVALID';
  end if;
  begin
    body := decode(p_body_base64, 'base64');
  exception when others then
    return 'INVALID';
  end;
  -- Keep only headers that carry the provider's signature or describe the body.
  if jsonb_typeof(p_headers) = 'object' then
    foreach name in array allowed loop
      if jsonb_typeof(p_headers -> name) = 'string' and length(p_headers ->> name) <= 2000 then
        kept := kept || jsonb_build_object(name, p_headers ->> name);
      end if;
    end loop;
  end if;
  insert into public.webhook_relay_inbox (provider, path, headers, body_base64, body_sha256)
  values (p_provider, p_path, kept, p_body_base64, encode(extensions.digest(body, 'sha256'), 'hex'))
  on conflict (provider, path, body_sha256) do nothing;
  return 'STORED';
exception when check_violation then
  return 'INVALID';
end;
$$;
revoke all on function public.relay_webhook(text, text, text, jsonb, text) from public;
grant execute on function public.relay_webhook(text, text, text, jsonb, text) to anon;

-- The server takes up to p_limit due notifications. A claim lasts two minutes; a claim that is
-- not finished (the server stopped mid-delivery) becomes due again after that.
create function public.claim_relayed_webhooks(p_limit integer)
returns setof public.webhook_relay_inbox language plpgsql security definer set search_path = '' as $$
begin
  return query
  update public.webhook_relay_inbox w
     set status = 'DELIVERING', attempts = w.attempts + 1, next_attempt_at = now() + interval '2 minutes'
   where w.id in (
     select id from public.webhook_relay_inbox
      where status in ('PENDING', 'DELIVERING') and next_attempt_at <= now()
      order by received_at
      limit greatest(1, least(coalesce(p_limit, 10), 50))
      for update skip locked)
  returning w.*;
end;
$$;

-- 2xx: delivered. 400/401/403/404: the server refused it, so it is not retried.
-- Anything else: retried with growing waits, then marked failed after 10 attempts.
create function public.finish_relayed_webhook(p_id uuid, p_status integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.webhook_relay_inbox w
     set last_status = p_status,
         status = case
           when p_status between 200 and 299 then 'DELIVERED'
           when p_status in (400, 401, 403, 404) then 'REJECTED'
           when w.attempts >= 10 then 'FAILED'
           else 'PENDING' end,
         finished_at = case when p_status between 200 and 299 or p_status in (400, 401, 403, 404) or w.attempts >= 10 then now() end,
         next_attempt_at = now() + make_interval(secs => least(3600, 15 * power(2, least(w.attempts, 8))::integer))
   where w.id = p_id and w.status = 'DELIVERING';
end;
$$;
revoke all on function public.claim_relayed_webhooks(integer) from public, anon, authenticated;
revoke all on function public.finish_relayed_webhook(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_relayed_webhooks(integer) to service_role;
grant execute on function public.finish_relayed_webhook(uuid, integer) to service_role;
