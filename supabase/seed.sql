-- Datos semilla ficticios para el entorno local aislado (`bun run db:reset:local`).
--
-- Todo lo que hay aquí es inventado: usuarios con correo `@example.test`,
-- clientes, productos, pedidos y gastos de demostración. No copies datos ni
-- identificadores del proyecto alojado. Los usuarios se crean en el Auth
-- local, así que la app debe usar `bun run dev:local` (no el `.env` con Auth
-- alojado).
--
-- Contraseña de todos los usuarios locales: LocalDev-2026!
--
-- Los pedidos históricos no tienen reservas ni movimientos de inventario: los
-- saldos son fijos de demostración y no reflejan esas entregas. Los pedidos
-- nuevos que se creen en local sí usan el inventario (activado en el seed).
--
-- Clientes y productos llevan `raw_payload` con forma de Siigo México: el
-- simulador local (`scripts/siigo-local.mjs`) los sirve desde esta base.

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
-- Almacenes (antes que productos: el trigger inventory_default_product crea
-- saldos en los almacenes activos). Mismos nombres que producción.
-- ---------------------------------------------------------------------------

insert into public.inventory_warehouses (id, code, name, active)
values
  ('00000000-0000-4000-8200-000000000001', '1', 'Almacén principal', true),
  ('00000000-0000-4000-8200-000000000002', '2', 'Mostrador', true),
  ('00000000-0000-4000-8200-000000000003', '3', 'Igualaciones', true),
  ('00000000-0000-4000-8200-000000000004', '4', 'Carro ventas', true)
on conflict (id) do nothing;

-- Inventario activado, con Mostrador como almacén de los pedidos nuevos.
update public.inventory_settings
set enabled_at = now() - interval '90 days',
    default_order_warehouse_id = '00000000-0000-4000-8200-000000000002',
    version = version + 1
where id = 1;

-- ---------------------------------------------------------------------------
-- Clientes y proveedores (raw_payload con forma de Siigo México)
-- ---------------------------------------------------------------------------

with seed_customers (n, person_type, name, commercial_name, rfc, regime, street, colony, postal_code, phone, email, is_customer, is_supplier, is_internal) as (
  values
    (1, 'Physical', '["Laura", "Méndez Ortiz"]', null, 'MEOL850312AB1', '612', 'Av. Reforma 1520', 'Centro', '21000', '6865550101', 'laura.mendez@example.test', true, false, false),
    (2, 'Moral', '["Proveedora de Recubrimientos del Pacífico SA de CV"]', 'Recubrimientos del Pacífico', 'PRP101010AA1', '601', 'Blvd. Industrial 455', 'Parque Industrial', '22500', '6645550102', 'compras@example.test', false, true, false),
    (3, 'Physical', '["Consumo", "interno"]', 'Consumo interno', 'XAXX010101000', '616', 'Calle Interna 1', 'Centro', '21000', '6865550103', 'interno@example.test', true, false, true),
    (4, 'Moral', '["Constructora Valle Dorado SA de CV"]', 'Valle Dorado', 'CVD150620KL3', '601', 'Calz. Independencia 980', 'Nueva', '21100', '6865550104', 'obras@example.test', true, false, false),
    (5, 'Physical', '["Jorge", "Ramírez Soto"]', 'Taller Ramírez', 'RASJ790101QW2', '612', 'Calle Novena 77', 'Pueblo Nuevo', '21120', '6865550105', 'jorge.ramirez@example.test', true, false, false),
    (6, 'Moral', '["Hotelera Bahía Azul SA de CV"]', 'Hotel Bahía Azul', 'HBA090909MN4', '601', 'Av. Costera 3000', 'Zona Hotelera', '22800', '6465550106', 'mantenimiento@example.test', true, false, false),
    (7, 'Physical', '["Ana Sofía", "Castro Luna"]', null, 'CALA920515ZX9', '626', 'Calle Álamo 12', 'Los Pinos', '21230', '6865550107', 'ana.castro@example.test', true, false, false),
    (8, 'Moral', '["Carrocerías del Norte SA de CV"]', 'Carrocerías del Norte', 'CNO120304TR5', '601', 'Carr. San Felipe km 5', 'Ejido Puebla', '21620', '6865550108', 'taller@example.test', true, false, false),
    (9, 'Physical', '["Público", "en general"]', 'Público en general', 'XAXX010101000', '616', 'Sin dirección', 'Centro', '21000', '6865550109', 'mostrador@example.test', true, false, false),
    (10, 'Moral', '["Distribuidora de Solventes Baja SA de CV"]', 'Solventes Baja', 'DSB050505PL7', '601', 'Av. Lázaro Cárdenas 2100', 'Industrial', '21010', '6865550110', 'ventas.solventes@example.test', false, true, false),
    (11, 'Physical', '["Miguel Ángel", "Torres Vega"]', 'Pinturas y Acabados Torres', 'TOVM880808HJ6', '612', 'Calle Río Nilo 45', 'Gonzalez Ortega', '21397', '6865550111', 'miguel.torres@example.test', true, false, false),
    (12, 'Moral', '["Escuela Preparatoria Horizonte AC"]', 'Prepa Horizonte', 'EPH000101AB2', '603', 'Av. Universidad 800', 'Universitaria', '21280', '6865550112', 'administracion@example.test', true, false, false),
    (13, 'Moral', '["Taller de Carrocería CVR"]', 'Taller de Carrocería', 'XAXX010101000', '616', 'Calle Interna 2', 'Centro', '21000', '6865550113', 'carroceria@example.test', true, false, true)
),
rows as (
  select
    ('00000000-0000-4000-8300-' || lpad(n::text, 12, '0'))::uuid as id,
    *,
    case when person_type = 'Physical'
      then name::jsonb ->> 0 || ' ' || (name::jsonb ->> 1)
      else name::jsonb ->> 0
    end as display_name
  from seed_customers
)
insert into public.siigo_customers (
  id, name, display_name, commercial_name, branch_office, person_type, type,
  is_customer, is_supplier, is_internal_order_customer, identification, rfc_id,
  fiscal_regime, active, raw_payload, updated_at
)
select
  id, name::jsonb, display_name, commercial_name, 0, person_type,
  case when is_supplier then 'Supplier' else 'Customer' end,
  is_customer, is_supplier, is_internal, rfc, rfc, regime, true,
  jsonb_strip_nulls(jsonb_build_object(
    'id', id::text,
    'type', case when is_supplier then 'Supplier' else 'Customer' end,
    'person_type', person_type,
    'id_type', jsonb_build_object('code', '13', 'name', 'RFC'),
    'identification', rfc,
    'rfc_id', rfc,
    'branch_office', 0,
    'name', name::jsonb,
    'commercial_name', commercial_name,
    'active', true,
    'vat_responsible', false,
    'fiscal_regime', regime,
    'address', jsonb_build_object(
      'street', street,
      'colony', colony,
      'city', jsonb_build_object(
        'country_code', 'Mex', 'country_name', 'México',
        'state_code', '02', 'state_name', 'Baja California',
        'city_code', '02002', 'city_name', 'Mexicali'
      ),
      'postal_code', postal_code
    ),
    'phones', jsonb_build_array(jsonb_build_object('indicative', '52', 'number', phone)),
    'contacts', jsonb_build_array(jsonb_build_object(
      'first_name', split_part(display_name, ' ', 1),
      'last_name', nullif(substr(display_name, length(split_part(display_name, ' ', 1)) + 2), ''),
      'email', email
    )),
    'metadata', jsonb_build_object('created', now() - interval '1 year', 'last_updated', now())
  )),
  now()
from rows
on conflict (id) do nothing;

-- CVR-21: el cliente interno «Taller de Carrocería» representa a Carrocería de CVR.
update public.siigo_customers
set cvr_workshop_slug = 'carroceria'
where id = '00000000-0000-4000-8300-000000000013';

-- ---------------------------------------------------------------------------
-- Productos con precios e IVA (raw_payload con forma de Siigo México)
-- ---------------------------------------------------------------------------

-- El bloque DO evita que el lote del seed prepare consultas sobre la tabla
-- temporal antes de crearla.
do $products$
begin
  create temporary table seed_products (
    n int, code text, name text, group_id int, group_name text, brand text,
    unit_code text, unit_name text, price numeric, wholesale numeric, cost numeric
  );

  insert into seed_products values
    (1, 'VIN-BL-19', 'Pintura vinílica blanca 19 L', 1, 'Pinturas', 'Comex', 'XBJ', 'Cubeta', 1890, 1750, 1180),
    (2, 'VIN-BL-4', 'Pintura vinílica blanca 4 L', 1, 'Pinturas', 'Comex', 'XGL', 'Galón', 520, 485, 320),
    (3, 'VIN-HU-19', 'Pintura vinílica hueso 19 L', 1, 'Pinturas', 'Comex', 'XBJ', 'Cubeta', 1890, 1750, 1180),
    (4, 'VIN-GR-4', 'Pintura vinílica gris perla 4 L', 1, 'Pinturas', 'Berel', 'XGL', 'Galón', 495, 460, 300),
    (5, 'ESM-NE-4', 'Esmalte alquidálico negro 4 L', 1, 'Pinturas', 'Berel', 'XGL', 'Galón', 690, 640, 430),
    (6, 'ESM-RO-1', 'Esmalte alquidálico rojo óxido 1 L', 1, 'Pinturas', 'Berel', 'LTR', 'Litro', 215, 199, 128),
    (7, 'ESM-BL-1', 'Esmalte alquidálico blanco 1 L', 1, 'Pinturas', 'Comex', 'LTR', 'Litro', 210, 195, 125),
    (8, 'IMP-AC-19', 'Impermeabilizante acrílico 5 años 19 L', 1, 'Pinturas', 'Fester', 'XBJ', 'Cubeta', 2350, 2190, 1510),
    (9, 'IMP-AC-4', 'Impermeabilizante acrílico 3 años 4 L', 1, 'Pinturas', 'Fester', 'XGL', 'Galón', 560, 520, 350),
    (10, 'SEL-VI-19', 'Sellador vinílico 19 L', 1, 'Pinturas', 'Comex', 'XBJ', 'Cubeta', 980, 910, 590),
    (11, 'PRI-GR-4', 'Primario anticorrosivo gris 4 L', 1, 'Pinturas', 'Berel', 'XGL', 'Galón', 610, 570, 380),
    (12, 'TRA-AM-19', 'Pintura de tráfico amarilla 19 L', 1, 'Pinturas', 'Comex', 'XBJ', 'Cubeta', 3150, 2950, 2050),
    (13, 'THI-ST-1', 'Thinner estándar 1 L', 2, 'Solventes', 'Genérico', 'LTR', 'Litro', 48, 42, 26),
    (14, 'THI-ST-19', 'Thinner estándar 19 L', 2, 'Solventes', 'Genérico', 'XBJ', 'Cubeta', 760, 700, 450),
    (15, 'THI-AM-4', 'Thinner americano 4 L', 2, 'Solventes', 'Genérico', 'XGL', 'Galón', 265, 245, 160),
    (16, 'AGU-RA-1', 'Aguarrás 1 L', 2, 'Solventes', 'Genérico', 'LTR', 'Litro', 72, 66, 41),
    (17, 'REM-PI-1', 'Removedor de pintura 1 L', 2, 'Solventes', 'Berel', 'LTR', 'Litro', 185, 170, 110),
    (18, 'AUT-PR-1', 'Primer automotriz gris 1 L', 4, 'Automotriz', 'PPG', 'LTR', 'Litro', 420, 390, 260),
    (19, 'AUT-BA-1', 'Base color automotriz 1 L', 4, 'Automotriz', 'PPG', 'LTR', 'Litro', 980, 920, 610),
    (20, 'AUT-CL-1', 'Barniz transparente automotriz 1 L', 4, 'Automotriz', 'PPG', 'LTR', 'Litro', 760, 710, 470),
    (21, 'AUT-CA-1', 'Catalizador para barniz 250 ml', 4, 'Automotriz', 'PPG', 'H87', 'Pieza', 310, 290, 190),
    (22, 'AUT-MA-1', 'Masilla poliéster 1 kg', 4, 'Automotriz', '3M', 'KGM', 'Kilogramo', 235, 215, 140),
    (23, 'BRO-4', 'Brocha de cerda 4 pulgadas', 3, 'Complementos', 'Truper', 'H87', 'Pieza', 95, 85, 52),
    (24, 'BRO-2', 'Brocha de cerda 2 pulgadas', 3, 'Complementos', 'Truper', 'H87', 'Pieza', 48, 43, 26),
    (25, 'ROD-9', 'Rodillo de felpa 9 pulgadas', 3, 'Complementos', 'Truper', 'H87', 'Pieza', 135, 122, 78),
    (26, 'CHA-REJ', 'Charola para rodillo', 3, 'Complementos', 'Truper', 'H87', 'Pieza', 65, 58, 35),
    (27, 'LIJ-120', 'Lija de agua grano 120', 3, 'Complementos', '3M', 'H87', 'Pieza', 14, 12, 7),
    (28, 'LIJ-400', 'Lija de agua grano 400', 3, 'Complementos', '3M', 'H87', 'Pieza', 15, 13, 7.5),
    (29, 'CIN-MA-1', 'Cinta masking 1 pulgada', 3, 'Complementos', '3M', 'H87', 'Pieza', 42, 38, 23),
    (30, 'ESP-AE-NE', 'Pintura en aerosol negro mate', 1, 'Pinturas', 'Comex', 'H87', 'Pieza', 89, 80, 48);

  insert into public.siigo_products (
    id, code, name, account_group_id, account_group_name, type, stock_control,
    active, tax_included, unit_code, unit_name, key_code, unit_cost,
    cost_currency, raw_payload, updated_at
  )
  select
    ('00000000-0000-4000-8400-' || lpad(n::text, 12, '0'))::uuid,
    code, name, group_id, group_name, 'Product', false, true, false,
    unit_code, unit_name, '31211500', cost, 'MXN',
    jsonb_build_object(
      'id', '00000000-0000-4000-8400-' || lpad(n::text, 12, '0'),
      'code', code,
      'name', name,
      'account_group', jsonb_build_object('id', group_id, 'name', group_name),
      'type', 'Product',
      'stock_control', false,
      'active', true,
      'tax_classification', 'Taxed',
      'tax_included', false,
      'tax_consumption_value', 0,
      'taxes', jsonb_build_array(jsonb_build_object('id', 1, 'name', 'IVA 16%', 'type', 'IVA', 'percentage', 16)),
      'prices', jsonb_build_array(jsonb_build_object(
        'currency_code', 'MXN',
        'price_list', jsonb_build_array(
          jsonb_build_object('position', 1, 'name', 'Precio de venta', 'value', price),
          jsonb_build_object('position', 2, 'name', 'Mayoreo', 'value', wholesale)
        )
      )),
      'unit', jsonb_build_object('code', unit_code, 'name', unit_name),
      'unit_label', lower(unit_name),
      'key', jsonb_build_object('code', '31211500', 'name', 'Pinturas y tapaporos'),
      'reference', code,
      'description', '',
      'additional_fields', jsonb_build_object('barcode', '', 'brand', brand, 'tariff', '', 'model', ''),
      'available_quantity', 0,
      'warehouses', jsonb_build_array(),
      'metadata', jsonb_build_object('created', now() - interval '1 year', 'last_updated', now())
    ),
    now()
  from seed_products
  on conflict (id) do nothing;

  insert into public.siigo_product_prices (product_id, currency_code, position, name, value, raw_payload)
  select
    ('00000000-0000-4000-8400-' || lpad(n::text, 12, '0'))::uuid, 'MXN', list.position, list.name, list.value,
    jsonb_build_object('position', list.position, 'name', list.name, 'value', list.value)
  from seed_products
  cross join lateral (values (1, 'Precio de venta', price), (2, 'Mayoreo', wholesale)) as list (position, name, value)
  on conflict do nothing;

  insert into public.siigo_product_taxes (product_id, siigo_tax_id, name, type, percentage, raw_payload)
  select
    ('00000000-0000-4000-8400-' || lpad(n::text, 12, '0'))::uuid, 1, 'IVA 16%', 'IVA', 16,
    '{"id": 1, "name": "IVA 16%", "type": "IVA", "percentage": 16}'::jsonb
  from seed_products
  on conflict do nothing;

  -- Existencias: el principal concentra el inventario, Mostrador tiene lo de
  -- venta diaria y Carro ventas unas cuantas piezas. Igualaciones queda en cero.
  update public.inventory_balances as balance
  set quantity = case balance.warehouse_id
    when '00000000-0000-4000-8200-000000000001' then 20 + (seed.n * 7) % 60
    when '00000000-0000-4000-8200-000000000002' then 4 + (seed.n * 5) % 18
    when '00000000-0000-4000-8200-000000000004' then (seed.n * 3) % 6
    else 0
  end
  from seed_products as seed
  where balance.product_id = ('00000000-0000-4000-8400-' || lpad(seed.n::text, 12, '0'))::uuid;
end
$products$;

-- ---------------------------------------------------------------------------
-- Pedidos, pagos y gastos de los últimos 60 días (tablas que lee el reporte
-- consolidado de CVR). Determinista: el mismo reset produce los mismos datos
-- relativos a la fecha actual.
-- ---------------------------------------------------------------------------

do $$
declare
  customers uuid[] := array[
    '00000000-0000-4000-8300-000000000001', '00000000-0000-4000-8300-000000000004',
    '00000000-0000-4000-8300-000000000005', '00000000-0000-4000-8300-000000000006',
    '00000000-0000-4000-8300-000000000007', '00000000-0000-4000-8300-000000000008',
    '00000000-0000-4000-8300-000000000009', '00000000-0000-4000-8300-000000000011',
    '00000000-0000-4000-8300-000000000012'
  ]::uuid[];
  sellers text[][] := array[
    ['Vendedor Demo', 'vendedor@example.test', 'vendedor'],
    ['Mostrador Demo', 'mostrador@example.test', 'mostrador'],
    ['Admin Demo', 'admin@example.test', 'admin']
  ];
  methods text[] := array['efectivo', 'transferencia', 'tarjeta_debito', 'tarjeta_credito', 'efectivo'];
  i int;
  v_line int;
  v_order uuid;
  v_customer record;
  v_product record;
  v_seller text[];
  v_date date;
  v_status text;
  v_paid boolean;
  v_qty numeric;
  v_line_subtotal numeric;
  v_line_tax numeric;
  v_subtotal numeric;
  v_tax numeric;
begin
  for i in 1..120 loop
    v_order := ('00000000-0000-4000-8500-' || lpad(i::text, 12, '0'))::uuid;
    v_date := current_date - (i / 2);
    select id, display_name, rfc_id, raw_payload into v_customer
    from public.siigo_customers where id = customers[1 + (i * 7) % array_length(customers, 1)];
    v_seller := sellers[1 + i % 3:1 + i % 3][1:3];
    v_status := case
      when i <= 3 then 'ingresado'
      when i <= 6 then 'confirmado'
      when i <= 8 then 'surtido'
      when i <= 10 then 'en_camino'
      when i % 17 = 0 then 'cancelado'
      else 'entregado'
    end;
    v_paid := v_status = 'entregado' and i % 6 <> 0;

    v_subtotal := 0;
    v_tax := 0;
    insert into public.sales_orders (
      id, status_key, customer_id, customer_name_snapshot, customer_rfc_snapshot,
      customer_payload, order_date, payment_status, payment_method, payment_date,
      warehouse_id, created_by_name, created_by_email, created_by_role,
      updated_by_email, vendedor_nombre, vendedor_email, created_at, updated_at
    ) values (
      v_order, v_status, v_customer.id, v_customer.display_name, v_customer.rfc_id,
      v_customer.raw_payload, v_date,
      case when v_paid then 'pago_recibido' else 'pendiente_pago' end,
      case when v_paid then methods[1 + i % 5] end,
      case when v_paid then v_date end,
      case when i % 5 = 0 then '00000000-0000-4000-8200-000000000001'::uuid else '00000000-0000-4000-8200-000000000002'::uuid end,
      v_seller[1][1], v_seller[1][2], v_seller[1][3], v_seller[1][2],
      v_seller[1][1], v_seller[1][2], v_date + time '10:00' + (i % 8) * interval '1 hour', now()
    ) on conflict (id) do nothing;

    for v_line in 1..(1 + i % 3) loop
      select n, code, name, price into v_product
      from seed_products where n = 1 + (i * 11 + v_line * 5) % 30;
      v_qty := 1 + (i + v_line) % 4;
      v_line_subtotal := round(v_product.price * v_qty, 2);
      v_line_tax := round(v_line_subtotal * 0.16, 2);
      v_subtotal := v_subtotal + v_line_subtotal;
      v_tax := v_tax + v_line_tax;

      insert into public.sales_order_items (
        id, order_id, position, product_id, product_code_snapshot, product_name_snapshot,
        unit_code_snapshot, unit_name_snapshot, product_payload, quantity, unit_price,
        tax_payload, subtotal, tax_amount, total, created_at
      )
      select
        ('00000000-0000-4000-8600-' || lpad((i * 10 + v_line)::text, 12, '0'))::uuid,
        v_order, v_line, stored.id, stored.code, stored.name, stored.unit_code, stored.unit_name,
        stored.raw_payload, v_qty, v_product.price,
        jsonb_build_array(jsonb_build_object('id', 1, 'name', 'IVA 16%', 'type', 'IVA', 'percentage', 16, 'value', v_line_tax)),
        v_line_subtotal, v_line_tax, v_line_subtotal + v_line_tax, now()
      from public.siigo_products as stored
      where stored.id = ('00000000-0000-4000-8400-' || lpad(v_product.n::text, 12, '0'))::uuid
      on conflict (id) do nothing;
    end loop;

    update public.sales_orders as sales_order
    set subtotal = v_subtotal, tax_total = v_tax, total = v_subtotal + v_tax
    where sales_order.id = v_order;

    if v_paid then
      insert into public.sales_order_payments (
        id, order_id, amount, currency_code, payment_date, payment_method, reference,
        created_by_name, created_by_email, created_by_role
      ) values (
        ('00000000-0000-4000-8700-' || lpad(i::text, 12, '0'))::uuid, v_order,
        v_subtotal + v_tax, 'MXN', v_date, methods[1 + i % 5], 'DEMO-' || lpad(i::text, 4, '0'),
        v_seller[1][1], v_seller[1][2], v_seller[1][3]
      ) on conflict (id) do nothing;
    end if;

    insert into public.sales_order_status_history (
      order_id, from_status_key, to_status_key, changed_by_name, changed_by_email, changed_by_role, changed_at
    )
    select v_order, null, v_status, v_seller[1][1], v_seller[1][2], v_seller[1][3], v_date + time '10:00'
    where not exists (select 1 from public.sales_order_status_history where order_id = v_order);
  end loop;

  drop table seed_products;
end
$$;

-- Gastos: renta mensual, servicios, combustible semanal y compras de material.
insert into public.expenses (
  id, expense_date, category, description, provider_id, provider_name_snapshot,
  provider_payload, currency_code, exchange_rate, amount, payment_method,
  created_by_name, created_by_email, created_by_role
)
select
  ('00000000-0000-4000-8800-' || lpad(n::text, 12, '0'))::uuid,
  current_date - day_offset, category, description,
  provider.id, provider.display_name, provider.raw_payload,
  'MXN', 1, amount, payment_method,
  'Admin Demo', 'admin@example.test', 'admin'
from (
  values
    (1, 2, 'Renta y servicios', 'Renta del local', 18500, 'transferencia', 2),
    (2, 32, 'Renta y servicios', 'Renta del local', 18500, 'transferencia', 2),
    (3, 5, 'Renta y servicios', 'Energía eléctrica', 3240, 'transferencia', 2),
    (4, 35, 'Renta y servicios', 'Energía eléctrica', 2980, 'transferencia', 2),
    (5, 1, 'Transporte y combustible', 'Gasolina camioneta de reparto', 1450, 'tarjeta', 10),
    (6, 8, 'Transporte y combustible', 'Gasolina camioneta de reparto', 1380, 'tarjeta', 10),
    (7, 15, 'Transporte y combustible', 'Gasolina camioneta de reparto', 1520, 'tarjeta', 10),
    (8, 22, 'Transporte y combustible', 'Gasolina camioneta de reparto', 1410, 'tarjeta', 10),
    (9, 29, 'Transporte y combustible', 'Gasolina camioneta de reparto', 1395, 'tarjeta', 10),
    (10, 36, 'Transporte y combustible', 'Gasolina camioneta de reparto', 1470, 'tarjeta', 10),
    (11, 10, 'Compra de materiales', 'Bolsas y etiquetas', 860, 'efectivo', 2),
    (12, 40, 'Mantenimiento', 'Mantenimiento de máquina tintométrica', 2600, 'transferencia', 2),
    (13, 18, 'Publicidad', 'Volantes y lona', 1900, 'efectivo', 2),
    (14, 50, 'Otros', 'Papelería', 420, 'efectivo', 2)
) as seed (n, day_offset, category, description, amount, payment_method, provider_n)
join public.siigo_customers as provider
  on provider.id = ('00000000-0000-4000-8300-' || lpad(seed.provider_n::text, 12, '0'))::uuid
on conflict (id) do nothing;

