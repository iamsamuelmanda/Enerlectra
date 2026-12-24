-- pawaPay account verification belongs to the currently stored token and the
-- environment (sandbox or production) it was verified against. Any change to
-- either must be verified again before collections can start.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create function private.invalidate_pawapay_account_on_credential_change()
returns trigger language plpgsql set search_path='' as $$
begin
 if new.provider_key='PAWAPAY_MOBILE_MONEY'
   and (old.provider_key is distinct from new.provider_key
     or old.credential_ciphertext is distinct from new.credential_ciphertext
     or (old.configuration->>'environment') is distinct from (new.configuration->>'environment')) then
  new.configuration:=pg_catalog.jsonb_set(coalesce(new.configuration,'{}'::jsonb),'{account_verified}','false'::jsonb,true);
 end if;
 return new;
end;
$$;
revoke all on function private.invalidate_pawapay_account_on_credential_change() from public,anon,authenticated,service_role;
create trigger invalidate_pawapay_account_on_credential_change
before update of provider_key,credential_ciphertext,configuration on public.integration_connections
for each row execute function private.invalidate_pawapay_account_on_credential_change();

commit;
