-- 153: make party-table privileges explicit for authenticated clients.
-- RLS policies remain the tenant boundary; table grants must not include DELETE.
revoke all privileges on table public.parties from authenticated;
revoke all privileges on table public.party_relationship_types from authenticated;
revoke all privileges on table public.party_relationships from authenticated;
revoke all privileges on table public.party_associations from authenticated;
revoke all privileges on table public.party_engagements from authenticated;
revoke all privileges on table public.party_engagement_participants from authenticated;

grant select, insert, update on table public.parties to authenticated;
grant select, insert, update on table public.party_relationship_types to authenticated;
grant select, insert, update on table public.party_relationships to authenticated;
grant select, insert, update on table public.party_associations to authenticated;
grant select, insert, update on table public.party_engagements to authenticated;
grant select, insert, update on table public.party_engagement_participants to authenticated;
