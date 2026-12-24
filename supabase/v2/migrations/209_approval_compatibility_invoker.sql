-- 209: compatibility entry delegates with caller privileges; only the shared
-- decision implementation needs elevated access. CLI scaffold 20261204201940.
begin;
do $check$
begin
 if (select md5(prosrc) from pg_proc where oid='public.decide_agent_approval(uuid,uuid,text,text)'::regprocedure)
   is distinct from '9e6d917cfc911d62d2ff475c9a15f914' then
  raise exception 'APPROVAL_COMPATIBILITY_CHANGED_RECONCILE_FIRST';end if;
end;
$check$;
alter function public.decide_agent_approval(uuid,uuid,text,text) security invoker;
commit;
