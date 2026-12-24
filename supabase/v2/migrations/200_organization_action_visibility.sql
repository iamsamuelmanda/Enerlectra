-- Organisation-scoped activity must not depend on Work visibility.
-- Reuse current permissions: requesters can see their own organisation actions;
-- organisation managers can review them across the business. Work-scoped rows
-- retain their existing Work permission rules. No new permission is introduced.

drop policy if exists actions_select_member on public.actions;
create policy actions_select_member on public.actions for select to authenticated
using (
  (select private.is_active_member(organization_id))
  and (
    (scope_type='WORK_ITEM' and (select private.has_org_permission(organization_id,'work.read')))
    or (scope_type='ORGANIZATION' and (
      (requested_by_actor_id=(select private.current_actor_id())
        and (select private.has_org_permission(organization_id,'action.create')))
      or (select private.has_org_permission(organization_id,'organization.manage'))
    ))
  )
);

drop policy if exists actions_update_operator on public.actions;
create policy actions_update_operator on public.actions for update to authenticated
using (
  (select private.is_active_member(organization_id))
  and (
    (select private.has_org_permission(organization_id,'action.create'))
    or (select private.has_org_permission(organization_id,'action.authorize'))
    or (select private.has_org_permission(organization_id,'work.execute'))
  )
  and (
    scope_type='WORK_ITEM'
    or (scope_type='ORGANIZATION' and (
      requested_by_actor_id=(select private.current_actor_id())
      or (select private.has_org_permission(organization_id,'organization.manage'))
    ))
  )
)
with check (
  (select private.is_active_member(organization_id))
  and (
    scope_type='WORK_ITEM'
    or (scope_type='ORGANIZATION' and (
      requested_by_actor_id=(select private.current_actor_id())
      or (select private.has_org_permission(organization_id,'organization.manage'))
    ))
  )
);

-- Inherit exactly the parent action's visibility, including its organisation.
-- The actions SELECT policy above is applied to these subqueries as well.
drop policy if exists action_attempts_select_member on public.action_attempts;
create policy action_attempts_select_member on public.action_attempts for select to authenticated
using (
  (select private.is_active_member(organization_id))
  and exists (
    select 1 from public.actions a
    where a.organization_id=action_attempts.organization_id and a.id=action_attempts.action_id
  )
);

drop policy if exists action_history_select_member on public.action_history;
create policy action_history_select_member on public.action_history for select to authenticated
using (
  (select private.is_active_member(organization_id))
  and exists (
    select 1 from public.actions a
    where a.organization_id=action_history.organization_id and a.id=action_history.action_id
  )
);

notify pgrst, 'reload schema';
