-- Disposable authenticated entry point only. Do not apply to shared databases.
-- App roles still have no access to the private writer or link table.
create function public.attach_native_support_evidence(
  p_organization uuid, p_case uuid, p_expected_customer uuid, p_kind text, p_source uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or auth.jwt()->>'role' is distinct from 'authenticated' then
    raise exception 'SUPPORT_EVIDENCE_FORBIDDEN' using errcode='42501';
  end if;
  -- The API flag alone is not authority. Require an explicit tenant opt-in so
  -- this RPC fails closed even if someone calls it without the API.
  perform 1 from public.organization_policies
    where organization_id=p_organization and policy_key='support_evidence_attachment_enabled'
      and status='ACTIVE' and effective_from<=now() and (effective_to is null or effective_to>now())
      and value='true'::jsonb for share;
  if not found then raise exception 'SUPPORT_EVIDENCE_FORBIDDEN' using errcode='42501'; end if;
  return private.attach_support_case_evidence(p_organization,p_case,p_expected_customer,p_kind,p_source);
end;
$$;
revoke all on function public.attach_native_support_evidence(uuid,uuid,uuid,text,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.attach_native_support_evidence(uuid,uuid,uuid,text,uuid) to authenticated;
