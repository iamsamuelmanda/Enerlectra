# Agent approval RPC security exception

## Decision

`public.decide_agent_approval(uuid, uuid, text, text)` is an intentional authenticated-user entry point and remains `SECURITY DEFINER`. Supabase's `authenticated_security_definer_function_executable` advisor finding is therefore an expected review item for this RPC, not a finding that should be silenced by removing the permission the product workflow requires.

The function is the database transaction boundary for a human decision on a pending agent approval. The application invokes it from `POST /api/agent-approvals/:approvalId/decision` using a request-scoped Supabase client carrying the caller's access token.

## Required controls

The current implementation in migration `100_resume_approval_step_for_action_execution.sql` must retain all of the following:

1. `SECURITY DEFINER` with an empty `search_path`; all database objects are schema-qualified.
2. A non-null active actor resolved by `private.current_actor_id()`.
3. An approval lookup constrained by both approval ID and the organization ID resolved by the API, followed by an active-membership check.
4. `action.authorize` checked in the database with `private.has_org_permission(...)`; the API route independently resolves tenant context and checks the same permission before calling the RPC.
5. A tenant-scoped run lookup and checks that the run is waiting for approval and the approval is still pending.
6. Separation of duties: the actor deciding cannot be the approval requester or the action requester.
7. The approval step must belong to the same tenant and run and be in `WAITING_APPROVAL`.
8. Expiry, action status, and consequence-class checks before authorizing an action.
9. Decision, action authorization, run/step transition, and wakeup creation remain in one database transaction.

## Grants

The intended ACL is narrow and explicit:

- `EXECUTE` granted to `authenticated` because an authorized human operator makes the decision.
- `EXECUTE` revoked from `PUBLIC`, `anon`, and `service_role`.
- No broad table grants are implied by this function grant.

Do not revoke `authenticated` execution or convert this RPC to `SECURITY INVOKER` as an isolated advisor fix. Either change would break the request-scoped approval workflow or alter its transaction/privilege model. Any future redesign must replace this entry point with an equally authenticated, tenant-bound, permission-checked transaction before changing the grant.

## Regression requirements

The approval security contract test must fail if the migration loses the definer/search-path hardening, the explicit grants, or any of the authorization and separation-of-duties predicates; it must also fail if the API route stops resolving tenant context and checking `action.authorize` before the RPC call.

The Supabase advisor warning remains visible as a documented exception. Re-review this decision whenever the RPC signature, grants, caller identity resolution, tenant resolver, or approval lifecycle changes.
