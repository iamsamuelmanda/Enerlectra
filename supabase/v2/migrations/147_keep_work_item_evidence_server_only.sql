-- 147: keep completion evidence private to the trusted server runtime.
-- All application reads are tenant-authorized by the server before its
-- service-role query; the table is not a direct authenticated GraphQL surface.
revoke select on public.work_item_evidence from authenticated;
