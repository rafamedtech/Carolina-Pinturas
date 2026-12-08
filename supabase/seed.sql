-- Datos semilla ficticios para el entorno local aislado (`pnpm db:reset:local`).
--
-- Todo lo que hay aquí es inventado: usuarios con correo `@example.test`,
-- clientes, productos, pedidos y gastos de demostración. No copies datos ni
-- identificadores del proyecto alojado. Los usuarios se crean en el Auth
-- local, así que la app debe usar `pnpm dev:local` (no el `.env` con Auth
-- alojado).
--
-- Contraseña de todos los usuarios locales: LocalDev-2026!
--
-- Los pedidos no tienen reservas ni movimientos de inventario: los saldos son
-- fijos de demostración y no reflejan las entregas.

-- Guard: este seed solo es para una base recién reseteada del Auth local.
-- Si ya existen usuarios que no son de prueba (p. ej. `db reset --linked` o
-- `db push --include-seed` contra el proyecto alojado), se aborta.
do $$
begin
  if exists (select 1 from auth.users where email not like '%@example.test') then
    raise exception 'supabase/seed.sql solo se aplica al Auth local de desarrollo; hay usuarios reales en auth.users.';
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- Usuarios (Auth local) y perfiles de la app
-- ---------------------------------------------------------------------------

with seed_users (id, email, name) as (
  values
    ('00000000-0000-4000-8000-000000000001'::uuid, 'admin@example.test', 'Admin Demo'),
    ('00000000-0000-4000-8000-000000000002'::uuid, 'vendedor@example.test', 'Vendedor Demo'),
    ('00000000-0000-4000-8000-000000000003'::uuid, 'mostrador@example.test', 'Mostrador Demo'),
    ('00000000-0000-4000-8000-000000000004'::uuid, 'repartidor@example.test', 'Repartidor Demo'),
    ('00000000-0000-4000-8000-000000000005'::uuid, 'igualaciones@example.test', 'Igualaciones Demo'),
    ('00000000-0000-4000-8000-000000000006'::uuid, 'consulta@example.test', 'Consulta Demo')
)
insert into auth.users (
  instance_id,
  id,
  aud,
  role,
  email,
  encrypted_password,
  email_confirmed_at,
  raw_app_meta_data,
  raw_user_meta_data,
  created_at,
  updated_at,
  confirmation_token,
  recovery_token,
  email_change,
  email_change_token_new
)
select
  '00000000-0000-0000-0000-000000000000',
  id,
  'authenticated',
  'authenticated',
  email,
  extensions.crypt('LocalDev-2026!', extensions.gen_salt('bf')),
  now(),
  '{"provider": "email", "providers": ["email"]}'::jsonb,
  jsonb_build_object('name', name),
  now(),
  now(),
  '',
  '',
  '',
  ''
from seed_users
on conflict (id) do nothing;

insert into auth.identities (
  id,
  user_id,
  provider_id,
  identity_data,
  provider,
  last_sign_in_at,
  created_at,
  updated_at
)
select
  gen_random_uuid(),
  users.id,
  users.id::text,
  jsonb_build_object('sub', users.id::text, 'email', users.email, 'email_verified', true),
  'email',
  now(),
  now(),
  now()
from auth.users as users
where users.email like '%@example.test'
on conflict do nothing;

-- El trigger private.handle_new_auth_user crea cada perfil con rol vendedor;
-- aquí se asigna el rol de prueba que corresponde.
update public.app_users as app_user
set role = seed.role, name = seed.name, active = true
from (
  values
    ('00000000-0000-4000-8000-000000000001'::uuid, 'admin', 'Admin Demo'),
    ('00000000-0000-4000-8000-000000000002'::uuid, 'vendedor', 'Vendedor Demo'),
    ('00000000-0000-4000-8000-000000000003'::uuid, 'mostrador', 'Mostrador Demo'),
    ('00000000-0000-4000-8000-000000000004'::uuid, 'repartidor', 'Repartidor Demo'),
    ('00000000-0000-4000-8000-000000000005'::uuid, 'igualaciones', 'Igualaciones Demo'),
    ('00000000-0000-4000-8000-000000000006'::uuid, 'consulta', 'Consulta Demo')
) as seed (user_id, role, name)
where app_user.user_id = seed.user_id;

-- La fila «Mostrador» (es_mostrador) ya la crea la migración
-- 20260703180000_add_mostrador_repartidor.sql.
insert into public.repartidores (id, nombre, user_id, activo, es_mostrador)
values
  ('00000000-0000-4000-8100-000000000001', 'Repartidor Demo', '00000000-0000-4000-8000-000000000004', true, false)
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Inventario, clientes y productos (antes que productos: el trigger
-- inventory_default_product crea saldos en los almacenes activos)
-- ---------------------------------------------------------------------------

insert into public.inventory_warehouses (id, code, name, active)
values
  ('00000000-0000-4000-8200-000000000001', 'DEMO-PRINCIPAL', 'Almacén principal demo', true),
  ('00000000-0000-4000-8200-000000000002', 'DEMO-SUCURSAL', 'Sucursal demo', true)
on conflict (id) do nothing;

insert into public.siigo_customers (
  id, name, display_name, raw_payload, updated_at,
  is_customer, is_supplier, is_internal_order_customer
)
values
  ('00000000-0000-4000-8300-000000000001', '["Cliente Demo"]', 'Cliente Demo', '{}', now(), true, false, false),
  ('00000000-0000-4000-8300-000000000002', '["Proveedor Demo"]', 'Proveedor Demo', '{}', now(), false, true, false),
  ('00000000-0000-4000-8300-000000000003', '["Consumo interno demo"]', 'Consumo interno demo', '{}', now(), true, false, true)
on conflict (id) do nothing;

insert into public.siigo_products (
  id, code, name, type, active, stock_control, account_group_name,
  unit_cost, cost_currency, raw_payload, updated_at
)
values
  ('00000000-0000-4000-8400-000000000001', 'DEMO-001', 'Pintura vinílica blanca demo 19 L', 'Product', true, true, 'Pinturas demo', 850, 'MXN', '{}', now()),
  ('00000000-0000-4000-8400-000000000002', 'DEMO-002', 'Esmalte rojo demo 4 L', 'Product', true, true, 'Pinturas demo', 420, 'MXN', '{}', now()),
  ('00000000-0000-4000-8400-000000000003', 'DEMO-003', 'Thinner demo 1 L', 'Product', true, true, 'Solventes demo', 3.5, 'USD', '{}', now())
on conflict (id) do nothing;

update public.inventory_balances as balance
set quantity = seed.quantity
from (
  values
    ('00000000-0000-4000-8200-000000000001'::uuid, '00000000-0000-4000-8400-000000000001'::uuid, 12),
    ('00000000-0000-4000-8200-000000000001'::uuid, '00000000-0000-4000-8400-000000000002'::uuid, 30),
    ('00000000-0000-4000-8200-000000000001'::uuid, '00000000-0000-4000-8400-000000000003'::uuid, 80),
    ('00000000-0000-4000-8200-000000000002'::uuid, '00000000-0000-4000-8400-000000000001'::uuid, 4)
) as seed (warehouse_id, product_id, quantity)
where balance.warehouse_id = seed.warehouse_id
  and balance.product_id = seed.product_id;

-- ---------------------------------------------------------------------------
-- Pedidos, pagos y gastos (tablas que lee el reporte consolidado de CVR)
-- ---------------------------------------------------------------------------

insert into public.sales_orders (
  id, status_key, customer_id, customer_name_snapshot, customer_payload,
  order_date, subtotal, tax_total, total, payment_status, warehouse_id,
  created_by_name, created_by_email, created_by_role, updated_by_email,
  vendedor_nombre, vendedor_email, updated_at
)
values
  (
    '00000000-0000-4000-8500-000000000001', 'entregado',
    '00000000-0000-4000-8300-000000000001', 'Cliente Demo', '{}',
    current_date - 3, 1700, 272, 1972, 'pago_recibido',
    '00000000-0000-4000-8200-000000000001',
    'Vendedor Demo', 'vendedor@example.test', 'vendedor', 'vendedor@example.test',
    'Vendedor Demo', 'vendedor@example.test', now()
  ),
  (
    '00000000-0000-4000-8500-000000000002', 'confirmado',
    '00000000-0000-4000-8300-000000000001', 'Cliente Demo', '{}',
    current_date - 1, 420, 67.2, 487.2, 'pendiente_pago',
    '00000000-0000-4000-8200-000000000001',
    'Mostrador Demo', 'mostrador@example.test', 'mostrador', 'mostrador@example.test',
    'Vendedor Demo', 'vendedor@example.test', now()
  )
on conflict (id) do nothing;

insert into public.sales_order_items (
  id, order_id, position, product_id, product_code_snapshot, product_name_snapshot,
  product_payload, quantity, unit_price, tax_payload, subtotal, tax_amount, total
)
values
  (
    '00000000-0000-4000-8600-000000000001', '00000000-0000-4000-8500-000000000001', 1,
    '00000000-0000-4000-8400-000000000001', 'DEMO-001', 'Pintura vinílica blanca demo 19 L',
    '{}', 2, 850, '[{"name": "IVA", "type": "IVA", "percentage": 16, "value": 272}]', 1700, 272, 1972
  ),
  (
    '00000000-0000-4000-8600-000000000002', '00000000-0000-4000-8500-000000000002', 1,
    '00000000-0000-4000-8400-000000000002', 'DEMO-002', 'Esmalte rojo demo 4 L',
    '{}', 1, 420, '[{"name": "IVA", "type": "IVA", "percentage": 16, "value": 67.2}]', 420, 67.2, 487.2
  )
on conflict (id) do nothing;

insert into public.sales_order_payments (
  id, order_id, amount, currency_code, payment_date, payment_method, reference,
  created_by_name, created_by_email, created_by_role
)
values
  (
    '00000000-0000-4000-8700-000000000001', '00000000-0000-4000-8500-000000000001',
    1972, 'MXN', current_date - 3, 'efectivo', 'DEMO-PAGO-1',
    'Vendedor Demo', 'vendedor@example.test', 'vendedor'
  )
on conflict (id) do nothing;

insert into public.expenses (
  id, expense_date, category, description, provider_id, provider_name_snapshot,
  provider_payload, currency_code, exchange_rate, amount, payment_method,
  created_by_name, created_by_email, created_by_role
)
values
  (
    '00000000-0000-4000-8800-000000000001', current_date - 2, 'Renta y servicios',
    'Gasto de demostración', '00000000-0000-4000-8300-000000000002', 'Proveedor Demo',
    '{}', 'MXN', 1, 1500, 'transferencia',
    'Admin Demo', 'admin@example.test', 'admin'
  )
on conflict (id) do nothing;
