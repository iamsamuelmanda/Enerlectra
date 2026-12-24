-- 066: explicit authority to generate and persist Ellie recommendations.
-- Reading recommendations does not grant permission to create new records.

insert into public.permissions (key, description)
values ('recommendation.generate', 'Generate and persist Ellie operational recommendations.')
on conflict (key) do nothing;

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
cross join public.permissions p
where r.key = 'OWNER' and p.key = 'recommendation.generate'
on conflict do nothing;

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
cross join public.permissions p
where r.key = 'OPERATOR' and p.key = 'recommendation.generate'
on conflict do nothing;
