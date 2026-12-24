-- Apply least-privilege read permissions to sensitive organization records.
-- Membership alone should not grant access to audit trails, verification evidence,
-- or Ellie recommendations.

drop policy if exists audit_records_select_member on public.audit_records;
create policy audit_records_select_permission
  on public.audit_records
  for select
  to authenticated
  using (
    private.is_active_member(organization_id)
    and private.has_org_permission(organization_id, 'audit.read')
  );

drop policy if exists verifications_select_member on public.verifications;
create policy verifications_select_permission
  on public.verifications
  for select
  to authenticated
  using (
    private.is_active_member(organization_id)
    and private.has_org_permission(organization_id, 'verification.read')
  );

drop policy if exists recommendations_select_member on public.recommendations;
create policy recommendations_select_permission
  on public.recommendations
  for select
  to authenticated
  using (
    private.is_active_member(organization_id)
    and private.has_org_permission(organization_id, 'recommendation.read')
  );
