-- 173: self-service session inventory and individual session revocation.
-- Access tokens remain valid until JWT expiry; deleting auth.sessions prevents refresh.
create table public.security_session_events (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users(id) on delete cascade,
 session_id uuid not null,
 event_type text not null check(event_type in ('SESSION_REVOKED')),
 created_at timestamptz not null default pg_catalog.now()
);
create index security_session_events_user_created_idx on public.security_session_events(user_id,created_at desc);
alter table public.security_session_events enable row level security;
alter table public.security_session_events force row level security;
create policy security_session_events_read_own on public.security_session_events for select to authenticated using(user_id=(select auth.uid()));
revoke all on public.security_session_events from anon;
revoke insert,update,delete on public.security_session_events from authenticated;
grant select on public.security_session_events to authenticated;
grant select,insert on public.security_session_events to service_role;
create trigger security_session_events_immutable before update or delete on public.security_session_events for each row execute function private.reject_append_only_event_mutation();

create or replace function public.list_my_auth_sessions()
returns jsonb language sql stable security definer set search_path=''
as $$
 select coalesce(jsonb_agg(jsonb_build_object(
  'session_id',s.id,'created_at',s.created_at,'last_refreshed_at',coalesce(s.refreshed_at,s.updated_at),
  'user_agent',s.user_agent,'aal',s.aal,'has_mfa_factor',s.factor_id is not null,
  'is_current',s.id=nullif(auth.jwt()->>'session_id','')::uuid
 ) order by coalesce(s.refreshed_at,s.updated_at,s.created_at) desc),'[]'::jsonb)
 from auth.sessions s where s.user_id=(select auth.uid()) and (s.not_after is null or s.not_after>pg_catalog.now())
$$;
revoke all on function public.list_my_auth_sessions() from public,anon;
grant execute on function public.list_my_auth_sessions() to authenticated;

create or replace function public.revoke_my_auth_session(p_session_id uuid)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare v_user_id uuid:=auth.uid(); v_current_session_id uuid:=nullif(auth.jwt()->>'session_id','')::uuid; v_revoked_session_id uuid;
begin
 if v_user_id is null then raise exception 'AUTHENTICATED_USER_REQUIRED'; end if;
 if p_session_id is null then raise exception 'SESSION_ID_REQUIRED'; end if;
 if p_session_id=v_current_session_id then raise exception 'CURRENT_SESSION_CANNOT_BE_REVOKED'; end if;
 delete from auth.sessions where id=p_session_id and user_id=v_user_id returning id into v_revoked_session_id;
 if v_revoked_session_id is null then raise exception 'SESSION_NOT_FOUND'; end if;
 insert into public.security_session_events(user_id,session_id,event_type) values(v_user_id,v_revoked_session_id,'SESSION_REVOKED');
 return jsonb_build_object('success',true,'session_id',v_revoked_session_id);
end
$$;
revoke all on function public.revoke_my_auth_session(uuid) from public,anon;
grant execute on function public.revoke_my_auth_session(uuid) to authenticated;
