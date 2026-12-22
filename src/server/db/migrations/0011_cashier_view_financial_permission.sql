-- DEC-22: Grant `order.view_financial` to the Cashier system role on existing databases.
-- Cashier takes payments and must see sales totals and amounts owed.
-- Safe and idempotent on both empty databases (no-op before seed) and seeded databases.
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
CROSS JOIN public.permissions p
WHERE r.key = 'cashier'
  AND p.key = 'order.view_financial'
ON CONFLICT (role_id, permission_id) DO NOTHING;
