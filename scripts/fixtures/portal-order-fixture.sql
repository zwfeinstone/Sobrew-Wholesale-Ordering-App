-- Minimal prerequisite schema for isolated in-memory tests only.
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth; create schema private;
grant usage on schema auth, private to authenticated, service_role;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid;
$$;
create table public.centers(id uuid primary key, name text, is_active boolean default true);
create table public.profiles(id uuid primary key, center_id uuid references public.centers, full_name text,
  email text, is_admin boolean default false, is_active boolean default true, is_superadmin boolean default false);
create function public.is_admin() returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.profiles where id=auth.uid() and is_admin and is_active);
$$;
create function public.is_owner_admin() returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.profiles where id=auth.uid() and is_admin and is_active and is_superadmin);
$$;
create function public.current_center_id() returns uuid language sql stable security definer set search_path='' as $$
  select center_id from public.profiles where id=auth.uid() and is_active;
$$;
create table public.admin_permissions(profile_id uuid,section_key text,can_edit boolean,can_view boolean);
create table public.admin_center_assignments(profile_id uuid,center_id uuid);
create table public.products(id uuid primary key,name text,sku text,description text,image_url text,category text,active boolean default true);
create table public.user_products(center_id uuid,product_id uuid);
create table public.user_product_prices(center_id uuid,product_id uuid,price_cents integer);
create table public.center_locations(id uuid primary key);
create table public.recurring_orders(id uuid primary key,source_order_id uuid,center_id uuid,active boolean default true,status text default 'active');
create table public.recurring_order_items(id uuid primary key default gen_random_uuid(),recurring_order_id uuid references public.recurring_orders,
  product_id uuid references public.products,qty integer,unit_price_cents integer,line_total_cents integer);
create table public.orders(id uuid primary key default gen_random_uuid(),center_id uuid references public.centers,user_id uuid references public.profiles,
  center_location_id uuid,recurring_order_id uuid,shipping_company text,shipping_name text,shipping_address1 text,shipping_address2 text,
  shipping_city text,shipping_state text,shipping_zip text,notes text,status text default 'New',archived_at timestamptz,
  subtotal_cents integer not null default 0,shipping_cost_cents numeric,order_source text not null default 'portal',
  order_kind text not null default 'standard',invoice_status text not null default 'not_invoiced',created_at timestamptz default now(),
  constraint orders_invoice_not_required_source_check check(invoice_status<>'not_required' or order_source='shopify'));
create table public.order_items(id uuid primary key default gen_random_uuid(),order_id uuid references public.orders on delete cascade,
  product_id uuid references public.products,product_name_snapshot text,qty integer not null,unit_price_cents integer not null,
  line_total_cents integer not null,shipping_boxes_used numeric,cogs_snapshot_at timestamptz,cogs_product_cents numeric);
create table public.inventory_items(id uuid primary key,name text,product_id uuid unique references public.products,item_type text,base_unit text,active boolean default true);
create table public.inventory_lots(id uuid primary key,inventory_item_id uuid references public.inventory_items,lot_code text,
  quantity_received numeric,quantity_remaining numeric check(quantity_remaining>=0),unit_cost_cents numeric default 0,
  received_at timestamptz default now(),created_at timestamptz default now());
create table public.production_runs(id uuid primary key,product_id uuid references public.products,finished_lot_id uuid,
  quantity_produced numeric,quantity_voided numeric default 0,status text default 'active');
create table public.inventory_movements(id uuid primary key default gen_random_uuid(),inventory_item_id uuid references public.inventory_items,
  lot_id uuid references public.inventory_lots,movement_type text,quantity_change numeric,unit text,unit_cost_cents numeric default 0,
  order_id uuid references public.orders on delete set null,order_item_id uuid references public.order_items on delete set null,notes text,created_at timestamptz default now());
create table public.order_item_shipping_boxes(id uuid primary key default gen_random_uuid(),order_id uuid references public.orders on delete cascade,
  order_item_id uuid references public.order_items on delete cascade,inventory_item_id uuid references public.inventory_items,quantity numeric,
  unit_cost_cents numeric default 0,total_cost_cents numeric default 0,cogs_estimated boolean default false,consumed_at timestamptz,
  created_at timestamptz default now(),updated_at timestamptz default now());
create table public.order_commission_snapshots(id uuid primary key,order_id uuid references public.orders on delete cascade);
grant all on all tables in schema public to authenticated, service_role;
alter table public.products enable row level security;
create policy product_admin on public.products for all to authenticated using(public.is_admin()) with check(public.is_admin());
create policy product_customer on public.products for select to authenticated using(exists(
  select 1 from public.user_products p where p.product_id=products.id and p.center_id=public.current_center_id()));
alter table public.orders enable row level security;
create policy orders_admin on public.orders for all to authenticated using(public.is_admin()) with check(public.is_admin());
create policy orders_customer_select on public.orders for select to authenticated using(center_id=public.current_center_id());
create policy orders_customer_insert on public.orders for insert to authenticated with check(center_id=public.current_center_id());
alter table public.order_items enable row level security;
create policy items_admin on public.order_items for all to authenticated using(public.is_admin()) with check(public.is_admin());
create policy items_customer_select on public.order_items for select to authenticated using(exists(
  select 1 from public.orders o where o.id=order_items.order_id and o.center_id=public.current_center_id()));
create policy items_customer_insert on public.order_items for insert to authenticated with check(exists(
  select 1 from public.orders o where o.id=order_items.order_id and o.center_id=public.current_center_id()));
alter default privileges in schema public grant all on tables to public,anon,authenticated,service_role;
