-- A receipt groups independently fulfilled orders. It is never itself an order.
-- Store the placed snapshots so a retry still has an answer after staff move an
-- order to trash. Recovery already restores every column of the order snapshot.
create table private.portal_checkouts (
  id uuid primary key,
  center_id uuid not null references public.centers(id) on delete cascade,
  submitted_by uuid not null,
  request_hash bytea not null,
  receipt jsonb,
  created_at timestamptz not null default now(),
  customer_name text not null,
  customer_email text not null,
  sales_email text
);
create index portal_checkouts_center_idx on private.portal_checkouts(center_id);
alter table private.portal_checkouts enable row level security;
revoke all on private.portal_checkouts from public, anon, authenticated, service_role;
grant select on private.portal_checkouts to service_role;

alter table public.orders add column checkout_id uuid references private.portal_checkouts(id);
create unique index orders_checkout_location_idx on public.orders(checkout_id, center_location_id)
  where checkout_id is not null;
create index orders_location_latest_idx on public.orders(center_id, center_location_id, created_at desc, id desc)
  where order_kind = 'standard' and order_source = 'portal' and center_location_id is not null;

-- Index 0 is the buyer's combined confirmation. Each positive index points at
-- exactly one child in the immutable receipt, even after order deletion.
create table private.portal_checkout_email_jobs (
  id uuid primary key default gen_random_uuid(),
  checkout_id uuid not null references private.portal_checkouts(id) on delete cascade,
  recipient_index integer not null check (recipient_index between 0 and 100),
  first_claimed_at timestamptz,
  available_at timestamptz not null default now(),
  claim_token uuid,
  attempts integer not null default 0,
  sent_at timestamptz,
  unique (checkout_id, recipient_index)
);
create index portal_checkout_email_pending_idx on private.portal_checkout_email_jobs(available_at, checkout_id, recipient_index)
  where sent_at is null;
alter table private.portal_checkout_email_jobs enable row level security;
revoke all on private.portal_checkout_email_jobs from public, anon, authenticated, service_role;
grant select, update (first_claimed_at, available_at, claim_token, attempts, sent_at)
  on private.portal_checkout_email_jobs to service_role;

-- Active logins share their company's receipts, just as they share order history.
create function private.read_portal_checkout(p_checkout_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select r.receipt
  from private.portal_checkouts r
  join public.centers c on c.id = r.center_id and c.is_active
  join public.profiles p on p.center_id = c.id and p.is_active
  where r.id = p_checkout_id and p.id = (select auth.uid());
$$;
create function public.read_portal_checkout(checkout_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.read_portal_checkout($1);
$$;
revoke all on function private.read_portal_checkout(uuid), public.read_portal_checkout(uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.read_portal_checkout(uuid), public.read_portal_checkout(uuid) to authenticated;

create function private.place_portal_checkout(p_submission_id uuid, p_groups jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := auth.uid();
  v_center uuid;
  v_name text;
  v_email text;
  v_hash bytea;
  v_receipt jsonb;
  v_group jsonb;
  v_items jsonb;
  v_location public.center_locations%rowtype;
  v_address jsonb;
  v_location_id uuid;
  v_seen uuid[] := '{}';
  v_placed record;
  v_notes text;
  v_invoice_status text;
  v_frequency text;
  v_schedule_id uuid;
  v_orders jsonb[] := '{}';
  v_uuid_pattern constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
  -- Follow the center-first lock order used by the delivery and first-order
  -- triggers. This also serializes checkouts across logins of the same buyer.
  select c.id, coalesce(nullif(c.name,''), p.full_name, p.email, ''),
    coalesce(nullif(btrim(p.email),''), auth.jwt()->>'email','')
    into v_center, v_name, v_email
  from public.profiles p join public.centers c on c.id = p.center_id
  where p.id = v_actor and p.is_active and c.is_active
  for no key update of c for share of p;
  if not found then
    raise exception 'Active center assignment required' using errcode = '42501';
  end if;
  if p_submission_id is null or jsonb_typeof(p_groups) is distinct from 'array'
    or jsonb_array_length(p_groups) not between 1 and 100 then
    raise exception 'Invalid cart' using errcode = '22023';
  end if;

  -- Claim the key before any stock or address checks. An interrupted checkout
  -- must return its original outcome even if inventory or the catalog changed.
  v_hash := sha256(convert_to(p_groups::text, 'UTF8'));
  insert into private.portal_checkouts(id, center_id, submitted_by, request_hash, customer_name, customer_email, sales_email)
    values(p_submission_id, v_center, v_actor, v_hash, v_name, v_email,
      (select rep.email from public.center_sales_assignments a
        join public.profiles rep on rep.id = a.sales_profile_id
        where a.center_id = v_center))
    on conflict (id) do nothing;
  if not found then
    select r.receipt into v_receipt from private.portal_checkouts r
      where r.id = p_submission_id and r.center_id = v_center
        and r.submitted_by = v_actor and r.request_hash = v_hash;
    if v_receipt is null then
      raise exception 'Checkout submission changed' using errcode = '22023';
    end if;
    return v_receipt;
  end if;

  for v_group in select value from jsonb_array_elements(p_groups) loop
    if coalesce(v_group->>'location_id','') !~* v_uuid_pattern then
      raise exception 'Delivery location required' using errcode = '22023';
    end if;
    v_location_id := (v_group->>'location_id')::uuid;
    -- Never permit the single-order routine's zero- or one-location fallback
    -- to silently redirect part of a reviewed checkout.
    select l.* into v_location from public.center_locations l
      where l.id = v_location_id and l.center_id = v_center and l.is_active for share;
    if not found or v_location_id = any(v_seen) then
      raise exception 'Delivery location required' using errcode = '22023', detail = v_location_id::text;
    end if;
    v_seen := array_append(v_seen, v_location_id);
    v_address := v_group->'address';
    if jsonb_typeof(v_address) is distinct from 'object' or
      row(coalesce(v_address->>'name',''), coalesce(v_address->>'address1',''), coalesce(v_address->>'address2',''),
          coalesce(v_address->>'city',''), coalesce(v_address->>'state',''), coalesce(v_address->>'zip',''))
      is distinct from
      row(coalesce(v_location.name,''), coalesce(v_location.address1,''), coalesce(v_location.address2,''),
          coalesce(v_location.city,''), coalesce(v_location.state,''), coalesce(v_location.zip,'')) then
      raise exception 'Delivery address changed' using errcode = '22023', detail = v_location_id::text;
    end if;

    v_items := v_group->'items';
    if jsonb_typeof(v_items) is distinct from 'array' or jsonb_array_length(v_items) not between 1 and 100
       or coalesce(jsonb_typeof(v_group->'notes'),'null') not in ('string','null')
       or length(v_group->>'notes') > 5000 then
      raise exception 'Invalid cart' using errcode = '22023', detail = v_location_id::text;
    end if;
    if exists (
      select 1 from jsonb_array_elements(v_items) i
      where coalesce(i->>'product_id','') !~* v_uuid_pattern
        or jsonb_typeof(i->'qty') is distinct from 'number' or (i->>'qty') !~ '^[1-9][0-9]{0,3}$'
        or jsonb_typeof(i->'price_cents') is distinct from 'number' or (i->>'price_cents') !~ '^[0-9]{1,10}$'
    ) then
      raise exception 'Invalid cart' using errcode = '22023', detail = v_location_id::text;
    end if;
    v_frequency := v_group->>'recurring_frequency';
    if v_frequency is not null and (jsonb_array_length(p_groups) <> 1
      or v_frequency not in ('1_week','2_weeks','3_weeks','4_weeks','5_weeks','6_weeks')
      or exists (select 1 from jsonb_array_elements(v_items) i
          join public.customer_stock_products s on s.product_id = (i->>'product_id')::uuid)) then
      raise exception 'Recurring unavailable' using errcode = '22023', detail = v_location_id::text;
    end if;

    -- The original function validates access, prices the order and snapshots
    -- its items. Its allocation triggers lock and reserve the same pool across
    -- variants and locations. Re-raising rolls back ALL orders and side effects.
    begin
      select * into strict v_placed from public.place_portal_order(
        gen_random_uuid(), v_location_id, v_group->>'notes', v_items
      );
    exception
      when check_violation then
        if sqlerrm ilike '%customer stock unavailable%' then
          raise exception 'Customer stock unavailable' using errcode = '23514', detail = v_location_id::text;
        end if;
        raise;
      when invalid_parameter_value or numeric_value_out_of_range then
        raise exception 'Invalid cart' using errcode = '22023', detail = v_location_id::text;
    end;
    if v_placed.was_created is not true or v_placed.center_location_id is distinct from v_location_id then
      raise exception 'Delivery location required' using errcode = '22023', detail = v_location_id::text;
    end if;
    -- Match the reviewed values to the exact authoritative snapshot, never
    -- using client amounts for an insert or relying on a prior quote lookup.
    if jsonb_array_length(v_placed.placed_items) <> jsonb_array_length(v_items)
       or exists (
         select 1 from jsonb_array_elements(v_items) i
         left join jsonb_array_elements(v_placed.placed_items) actual
           on (actual->>'product_id')::uuid = (i->>'product_id')::uuid
         where actual->'price_cents' is distinct from i->'price_cents'
       ) then
      raise exception 'Cart price changed' using errcode = '22023', detail = v_location_id::text;
    end if;
    update public.orders set checkout_id = p_submission_id where id = v_placed.order_id
      returning notes, invoice_status into v_notes, v_invoice_status;
    -- An approved zero-price catalog item alone does not exempt an order.
    -- Only entirely prepaid releases have a reservation for every line.
    v_orders := array_append(v_orders, to_jsonb(v_placed) || jsonb_build_object(
      -- The saved order notes may also include an automatic delivery notice.
      'notes', v_notes, 'submitted_notes', coalesce(v_group->>'notes',''), 'invoice_status', v_invoice_status,
      'held_stock_release', v_placed.subtotal_cents = 0 and not exists (
        select 1 from public.order_items i
        left join public.customer_stock_reservations r on r.order_item_id = i.id
        where i.order_id = v_placed.order_id and r.order_item_id is null
      )
    ));

    if v_frequency is not null then
      insert into public.recurring_orders(center_id, user_id, source_order_id, frequency, amount_cents, status)
        values(v_center, v_actor, v_placed.order_id, v_frequency, v_placed.subtotal_cents, 'active')
        returning id into v_schedule_id;
      insert into public.recurring_order_items(recurring_order_id, product_id, product_name_snapshot, qty, unit_price_cents, line_total_cents)
        select v_schedule_id, i.product_id, i.product_name_snapshot, i.qty, i.unit_price_cents, i.line_total_cents
          from public.order_items i where i.order_id = v_placed.order_id;
    end if;
  end loop;

  v_receipt := jsonb_build_object('checkout_id', p_submission_id, 'center_id', v_center, 'created_at', now(),
    'recurring_frequency', v_frequency, 'was_created', false, 'orders', v_orders);
  update private.portal_checkouts set receipt = v_receipt where id = p_submission_id;
  insert into private.portal_checkout_email_jobs(checkout_id, recipient_index)
    select p_submission_id, n from generate_series(0, cardinality(v_orders)) n;
  return v_receipt || jsonb_build_object('was_created', true);
end;
$$;
create function public.place_portal_checkout(submission_id uuid, groups jsonb)
returns jsonb language sql volatile security invoker set search_path = '' as $$
  select private.place_portal_checkout($1, $2);
$$;
revoke all on function private.place_portal_checkout(uuid,jsonb), public.place_portal_checkout(uuid,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function private.place_portal_checkout(uuid,jsonb), public.place_portal_checkout(uuid,jsonb) to authenticated;

-- Load only the latest eligible order at each destination. Keep unavailable
-- product IDs so the buyer can review items that cannot currently be reordered.
create function public.portal_location_last_orders()
returns table(location_id uuid, items jsonb)
language sql stable security invoker set search_path = '' as $$
  select l.id, recent.items
  from public.center_locations l
  join public.centers c on c.id = l.center_id and c.is_active
  cross join lateral (
    select lines.items
    from public.orders o
    cross join lateral (
      select jsonb_agg(jsonb_build_object('product_id', i.product_id, 'qty', i.qty) order by i.id) as items
      from public.order_items i where i.order_id = o.id and i.product_id is not null
    ) lines
    where o.center_id = l.center_id and o.center_location_id = l.id and o.order_kind = 'standard'
      and o.order_source = 'portal' and lines.items is not null
      and not exists (select 1 from public.customer_stock_allocations a where a.initial_order_id = o.id)
    order by o.created_at desc, o.id desc limit 1
  ) recent
  where l.is_active and l.center_id = (select public.current_center_id());
$$;
revoke all on function public.portal_location_last_orders() from public, anon, authenticated, service_role;
grant execute on function public.portal_location_last_orders() to authenticated;

-- Workers use the same job ID as the mail-provider idempotency key on retry.
-- A lease can be reclaimed after a crash, but automatic retries stop before
-- the provider's deduplication window ends. Only return a staff job's own order.
create function public.claim_portal_checkout_email_jobs(p_checkout_id uuid)
returns table(job_id uuid, claim_token uuid, checkout jsonb, order_id uuid,
  customer_email text, customer_name text, sales_email text)
language sql volatile security invoker set search_path = '' as $$
  with pending as (
    select j.id from private.portal_checkout_email_jobs j
    where (p_checkout_id is null or j.checkout_id = p_checkout_id)
      and j.sent_at is null and j.available_at <= now()
      and (j.first_claimed_at is null or j.first_claimed_at > now() - interval '23 hours')
    order by j.available_at, j.checkout_id, j.recipient_index
    limit 110 for update skip locked
  ), claimed as (
    update private.portal_checkout_email_jobs j
      set first_claimed_at = coalesce(j.first_claimed_at, now()), claim_token = gen_random_uuid(),
        attempts = j.attempts + 1, available_at = now() + interval '10 minutes'
    from pending where j.id = pending.id
    returning j.id, j.checkout_id, j.recipient_index, j.claim_token
  )
  select j.id, j.claim_token,
    case when j.recipient_index = 0 then c.receipt
      else jsonb_set(c.receipt, '{orders}', jsonb_build_array(child.value)) end,
    (child.value->>'order_id')::uuid, c.customer_email, c.customer_name, c.sales_email
  from claimed j join private.portal_checkouts c on c.id = j.checkout_id
  cross join lateral (select case when j.recipient_index > 0
    then c.receipt->'orders'->(j.recipient_index - 1) end as value) child
  order by j.checkout_id, j.recipient_index;
$$;
create function public.complete_portal_checkout_email_job(p_job_id uuid, p_claim_token uuid, p_sent boolean)
returns boolean language sql volatile security invoker set search_path = '' as $$
  with completed as (
    update private.portal_checkout_email_jobs j set claim_token = null,
      sent_at = case when p_sent then now() end, available_at = now() + interval '5 minutes'
    where j.id = p_job_id and j.sent_at is null and j.claim_token = p_claim_token
    returning j.id
  )
  select exists(select 1 from completed);
$$;
revoke all on function public.claim_portal_checkout_email_jobs(uuid), public.complete_portal_checkout_email_job(uuid,uuid,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.claim_portal_checkout_email_jobs(uuid), public.complete_portal_checkout_email_job(uuid,uuid,boolean)
  to service_role;
notify pgrst, 'reload schema';
