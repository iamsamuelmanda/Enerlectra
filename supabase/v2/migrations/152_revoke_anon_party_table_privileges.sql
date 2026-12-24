-- 152: remove inherited anonymous/public access from the party foundation.
-- The project has broad default grants on public tables; RLS alone does not
-- remove table privileges, so explicitly restrict these tables to authenticated.
revoke all privileges on table public.parties from anon, public;
revoke all privileges on table public.party_relationship_types from anon, public;
revoke all privileges on table public.party_relationships from anon, public;
revoke all privileges on table public.party_associations from anon, public;
revoke all privileges on table public.party_engagements from anon, public;
revoke all privileges on table public.party_engagement_participants from anon, public;
