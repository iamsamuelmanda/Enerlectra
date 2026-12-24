-- 127: keep the identity enqueue trigger callable only by the trusted runtime role.
revoke all on function public.enqueue_integration_identity_resolution() from public, anon, authenticated;
grant execute on function public.enqueue_integration_identity_resolution() to service_role;
