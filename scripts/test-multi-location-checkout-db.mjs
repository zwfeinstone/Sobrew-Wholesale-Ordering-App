// Isolated in-memory PostgreSQL test. No Supabase project or network required.
// CHECKOUT_PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-multi-location-checkout-db.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const modulePath = process.env.CHECKOUT_PGLITE_MODULE;
if (!modulePath) throw new Error('Set CHECKOUT_PGLITE_MODULE to an installed PGlite module.');
const { PGlite } = await import(pathToFileURL(modulePath).href);
const db = new PGlite();
const migration = name => readFile(new URL(`../db/migrations/${name}.sql`, import.meta.url), 'utf8');
const id = n => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const center = id(1), other = id(2), buyer = id(3), colleague = id(4), outsider = id(5), admin = id(6);
const checkout = id(7), foreignLocation = id(8);
const ground = id(20), whole = id(21), prepaid = id(22), allocation = id(23);

async function actor(user, role = 'authenticated') {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user ?? '']);
  if (role) await db.exec(`set role ${role}`);
}
async function rows(statement, args) {
  return (await db.query(statement, args)).rows;
}
async function scalar(statement, args) {
  return Object.values((await rows(statement, args))[0])[0];
}
const place = (groups, key = checkout) => scalar('select public.place_portal_checkout($1,$2)', [key, JSON.stringify(groups)]);
const read = (key = checkout) => scalar('select public.read_portal_checkout($1)', [key]);
const recent = () => rows('select * from public.portal_location_last_orders() order by location_id');
const claim = key => rows('select * from public.claim_portal_checkout_email_jobs($1)', [key]);
const complete = (job, sent) => scalar('select public.complete_portal_checkout_email_job($1,$2,$3)', [job.job_id, job.claim_token, sent]);
const rejects = (request, code, message, location) => assert.rejects(request, error =>
  error.code === code && (!message || error.message === message) && (!location || error.detail === location));

const products = Array.from({ length: 8 }, (_, index) => ({ product_id: id(200 + index), price_cents: 100 + index, qty: index + 1 }));
const groups = Array.from({ length: 100 }, (_, index) => ({
  location_id: id(100 + index), notes: `Dock ${index}`,
  address: { name: `Store ${index}`, address1: `${index + 1} Main`, address2: null, city: 'Chicago', state: 'IL', zip: '60601' },
  items: products.filter((_, n) => n !== index % products.length),
}));
const [a, b] = groups;
const bulk = groups.slice(0, 17);

try {
  await db.exec(await readFile(new URL('./fixtures/portal-order-fixture.sql', import.meta.url), 'utf8'));
  await db.exec(`
    create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
    drop table public.center_locations;
    alter table public.recurring_orders alter column id set default gen_random_uuid(),
      add column user_id uuid, add column frequency text, add column amount_cents integer;
    alter table public.recurring_order_items add column product_name_snapshot text;
    create table public.center_sales_assignments(center_id uuid primary key, sales_profile_id uuid);
    create table public.admin_weekly_sales_spiffs(id uuid primary key default gen_random_uuid(),
      profile_id uuid, week_start_date date, week_end_date date, amount_cents integer,
      paid_at timestamptz, paid_by uuid, notes text, created_by uuid, updated_by uuid);
    create table public.admin_audit_log(id uuid primary key default gen_random_uuid(),
      actor_profile_id uuid, action text, section_key text, target_profile_id uuid,
      after_value jsonb, created_at timestamptz default now());
  `);
  await db.exec(await migration('013_orders_submission_id'));
  await db.exec(await migration('022_center_locations'));
  const restock = await migration('048_quick_restock_performance');
  const placement = restock.match(/create or replace function public\.place_portal_order\([\s\S]*?grant execute on function public\.place_portal_order[\s\S]*?to authenticated;/);
  assert.ok(placement, 'Missing the existing single-order RPC');
  await db.exec(placement[0]);
  for (const name of [
    '20260908184205_recoverable_orders_and_catalog_pricing',
    '20260908192935_reject_negative_order_prices',
    '20260924210943_first_order_sales_spiff',
    '20261009125507_center_order_delivery_updates',
    '20261020231420_customer_held_stock',
    '20261020232822_allow_held_stock_order_archiving',
    '20261021124829_shared_customer_stock_variants',
    '20261218180306_multi_location_checkout',
  ]) await db.exec('begin;\n' + await migration(name) + '\ncommit;');

  await db.exec(`
    insert into public.centers values ('${center}', 'Company', true), ('${other}', 'Other', true);
    insert into public.profiles(id, center_id, is_admin, is_superadmin, email) values
      ('${buyer}', '${center}', false, false, 'buyer@example.com'),
      ('${colleague}', '${center}', false, false, 'colleague@example.com'),
      ('${outsider}', '${other}', false, false, 'other@example.com'),
      ('${admin}', null, true, true, 'sales@example.com');
    insert into public.center_sales_assignments values ('${center}', '${admin}');
    insert into public.admin_audit_log(action, actor_profile_id, after_value)
      values ('center_created', '${admin}', '{"center_id":"${center}", "sales_assigned_to_creator":true}');
    insert into public.center_locations(id,center_id,name,address1,city,state,zip)
      values('${foreignLocation}', '${other}', 'Other', '99 Main', 'Chicago', 'IL', '60601');
  `);
  await db.query(`
    insert into public.center_locations(id,center_id,name,address1,city,state,zip)
      select (g->>'location_id')::uuid, $1, g->'address'->>'name', g->'address'->>'address1', 'Chicago','IL','60601'
      from jsonb_array_elements($2) g`, [center, JSON.stringify(groups)]);
  for (const { product_id, price_cents } of [...products, { product_id: ground, price_cents: 0 }, { product_id: whole, price_cents: 0 }]) {
    await db.query('insert into public.products(id, name) values($1, $2)', [product_id, 'Coffee ' + product_id.slice(-3)]);
    await db.query('insert into public.user_products values($1,$2)', [center, product_id]);
    await db.query('insert into public.user_product_prices values($1,$2,$3,true)', [center, product_id, price_cents]);
  }
  await actor(null, 'anon');
  await rejects(place([a]), '42501');
  await rejects(read(), '42501');
  await rejects(recent(), '42501');
  await actor(null);
  await rejects(place([a]), '42501');
  await actor(buyer);
  await rejects(claim(null), '42501');
  await rejects(rows('select * from private.portal_checkouts'), '42501');
  await rejects(rows('select * from private.portal_checkout_email_jobs'), '42501');
  await rejects(place([]), '22023');
  await rejects(place([...groups, a]), '22023');
  await rejects(place([a, a]), '22023', 'Delivery location required', a.location_id);
  await rejects(place([a, { ...b, location_id: foreignLocation }]), '22023', 'Delivery location required', foreignLocation);
  await rejects(place([a, { ...b, address: { ...b.address, city: 'Different' } }]), '22023', 'Delivery address changed', b.location_id);
  await rejects(place([a, { ...b, items: [{ ...b.items[0], price_cents: 999 }] }]), '22023', 'Cart price changed', b.location_id);
  await rejects(place([a, { ...b, recurring_frequency: '1_week' }]), '22023', 'Recurring unavailable', b.location_id);
  for (const items of [[], {}, Array(101).fill(a.items[0]), [{ ...a.items[0], product_id: id(500) }],
    [{ ...a.items[0], qty: 0 }], [{ ...a.items[0], qty: 1.5 }], [{ ...a.items[0], qty: 10000 }], [{ ...a.items[0], price_cents: null }]]) {
    await rejects(place([a, { ...b, items }]), '22023', 'Invalid cart', b.location_id);
  }
  await actor(null, null);
  for (const table of ['public.orders', 'public.order_items', 'private.portal_checkouts', 'private.portal_checkout_email_jobs', 'public.admin_weekly_sales_spiffs']) {
    assert.equal(Number(await scalar(`select count(*) from ${table}`)), 0);
  }
  await db.query('update public.center_locations set is_active = false where center_id = $1 and id <> $2', [center, a.location_id]);
  await actor(buyer);
  await rejects(place([b]), '22023', 'Delivery location required', b.location_id);
  await actor(null, null);
  await db.exec('update public.center_locations set is_active = true');
  console.log('PASS invalid location, stale address/price, malformed cart and permission checks roll back the whole group');

  await actor(buyer);
  const receipt = await place(bulk);
  assert.equal(receipt.was_created, true);
  assert.equal(receipt.checkout_id, checkout);
  assert.equal(receipt.center_id, center);
  assert.equal(receipt.orders.length, 17);
  assert.equal(Number(await scalar('select count(*) from public.orders')), 17);
  assert.equal(Number(await scalar('select count(distinct submission_id) from public.orders where checkout_id=$1 and submission_id <> $1', [checkout])), 17);
  assert.equal(Number(await scalar('select count(*) from public.order_items')), 119);
  for (const [i, order] of receipt.orders.entries()) {
    assert.equal(order.center_location_id, bulk[i].location_id);
    assert.equal(order.shipping_name, bulk[i].address.name);
    assert.equal(order.notes, bulk[i].notes);
    assert.equal(order.submitted_notes, bulk[i].notes);
    assert.equal(order.held_stock_release, false);
    assert.equal(order.subtotal_cents, bulk[i].items.reduce((sum, item) => sum + item.qty * item.price_cents, 0));
    assert.deepEqual(order.placed_items.map(({ product_id, qty, price_cents }) => ({ product_id, qty, price_cents })), bulk[i].items);
  }
  const frozen = { ...receipt, was_created: false };
  assert.deepEqual(await read(), frozen);
  assert.deepEqual(await place(bulk), frozen);
  await rejects(place([{ ...a, notes: 'Changed' }, ...bulk.slice(1)]), '22023', 'Checkout submission changed');
  await actor(colleague);
  assert.deepEqual(await read(), frozen);
  await rejects(place(bulk), '22023');
  await actor(outsider);
  assert.equal(await read(), null);
  assert.deepEqual(await recent(), []);
  await rejects(place(bulk), '22023');
  await actor(null, null);
  assert.equal(Number(await scalar('select count(*) from public.admin_weekly_sales_spiffs')), 1);
  await db.query('update public.centers set is_active=false where id=$1', [center]);
  await actor(buyer);
  assert.equal(await read(), null);
  assert.deepEqual(await recent(), []);
  await rejects(place(bulk), '42501');
  await actor(null, null);
  await db.exec('update public.centers set is_active=true');
  console.log('PASS 17 orders, 119 lines, one payroll bonus, retry safety and active-company receipt isolation');

  await actor(null, 'service_role');
  const jobs = await claim(checkout);
  assert.equal(jobs.length, 18);
  assert.equal(jobs[0].customer_email, 'buyer@example.com');
  assert.equal(jobs[0].sales_email, 'sales@example.com');
  assert.equal(jobs[0].order_id, null);
  assert.deepEqual(jobs[0].checkout, frozen);
  for (const [index, job] of jobs.slice(1).entries()) {
    assert.equal(job.order_id, frozen.orders[index].order_id);
    assert.deepEqual(job.checkout.orders, [frozen.orders[index]]);
    assert.equal(await complete(job, true), true);
    assert.equal(await complete(job, true), false);
  }
  assert.deepEqual(await claim(null), []);
  assert.equal(await complete(jobs[0], false), true);
  assert.deepEqual(await claim(checkout), []);
  await db.exec("update private.portal_checkout_email_jobs set available_at = now() where sent_at is null");
  const retry = await claim(null);
  assert.equal(retry.length, 1);
  assert.equal(retry[0].job_id, jobs[0].job_id);
  assert.notEqual(retry[0].claim_token, jobs[0].claim_token);
  assert.equal(await complete(jobs[0], true), false);
  await db.exec("update private.portal_checkout_email_jobs set available_at=now(), first_claimed_at=now()-interval '24 hours' where sent_at is null");
  assert.deepEqual(await claim(null), []);
  console.log('PASS one buyer and 17 staff notifications, separate leases, retries, stale tokens and retry cutoff');

  const firstId = frozen.orders[0].order_id;
  await actor(admin);
  await db.query('select public.move_order_to_trash($1,$2)', [firstId, 'Test cleanup']);
  await actor(buyer);
  assert.deepEqual(await place(bulk), frozen);
  assert.equal((await recent()).length, 16);
  await actor(admin);
  await db.query('select public.restore_order_from_trash(id) from public.order_trash where order_id=$1', [firstId]);
  assert.equal(await scalar('select checkout_id from public.orders where id=$1', [firstId]), checkout);
  await actor(buyer);
  const one = { ...a, address: { ...a.address, address2: '' }, items: [a.items[0]], recurring_frequency: '2_weeks' };
  const scheduled = await place([one], id(400));
  assert.equal(scheduled.recurring_frequency, '2_weeks');
  assert.deepEqual(await place([one], id(400)), { ...scheduled, was_created: false });
  await rejects(place([{ ...one, recurring_frequency: '1_week' }], id(400)), '22023');
  assert.equal(Number(await scalar('select count(*) from public.recurring_orders')), 1);
  assert.equal(Number(await scalar('select count(*) from public.recurring_order_items')), 1);
  assert.deepEqual((await recent())[0].items, [{ product_id: a.items[0].product_id, qty: a.items[0].qty }]);
  await actor(null, null);
  await db.query('update public.center_locations set is_active=false where id=$1', [b.location_id]);
  await db.query('update public.center_locations set name=$1 where id=$2', ['Changed', a.location_id]);
  await actor(buyer);
  assert.equal((await recent()).length, 16);
  assert.deepEqual(await place(bulk), frozen);
  await actor(null, null);
  await db.query('update public.center_locations set name=$1 where id=$2', [a.address.name, a.location_id]);
  await db.exec('update public.center_locations set is_active=true');
  console.log('PASS original receipt survives trash, restore and address edits. Last orders and recurrence stay per destination');

  await db.exec(`
    insert into public.orders(id,center_id,user_id,center_location_id,status,subtotal_cents)
      values('${prepaid}','${center}','${admin}','${a.location_id}','Shipped',5000);
    insert into public.order_items(order_id,product_id,qty,unit_price_cents,line_total_cents)
      values('${prepaid}','${ground}',10,500,5000);
    insert into public.inventory_items(id, product_id, item_type, base_unit) values('${id(24)}','${ground}','finished_good','each');
    insert into public.held_stock_sales(order_id,processing_fee_cents) values('${prepaid}',0);
    insert into public.customer_stock_allocations(id,center_id,product_id,initial_order_id,initial_quantity)
      values('${allocation}','${center}','${ground}','${prepaid}',10);
    insert into public.customer_stock_products(product_id,allocation_id) values('${whole}','${allocation}');
  `);
  await actor(buyer);
  assert.deepEqual((await recent())[0].items, [{ product_id: a.items[0].product_id, qty: a.items[0].qty }]);
  const release = (group, product_id, qty) => ({ ...group, items: [{ product_id, qty, price_cents: 0 }] });
  const seven = release(a, ground, 7);
  await rejects(place([{ ...seven, recurring_frequency: '2_weeks' }], id(401)), '22023', 'Recurring unavailable');
  for (const variant of [ground, whole]) {
    await rejects(place([seven, release(b, variant, 5)], id(401)), '23514', 'Customer stock unavailable', b.location_id);
    assert.equal(await read(id(401)), null);
    assert.equal(Number(await scalar('select count(*) from public.customer_stock_reservations')), 0);
  }
  const shared = [seven, release(b, whole, 3)];
  const delivered = await place(shared, id(401));
  assert.deepEqual(delivered.orders.map(order => order.subtotal_cents), [0, 0]);
  assert.deepEqual(delivered.orders.map(order => order.held_stock_release), [true, true]);
  assert.deepEqual(await place(shared, id(401)), { ...delivered, was_created: false });
  assert.equal(Number(await scalar('select sum(quantity) from public.customer_stock_reservations')), 10);
  assert.equal((await place(groups, id(402))).orders.length, 100);
  console.log('PASS shared-stock reservation across locations and variants, no oversell or partial release, 100 destinations accepted');
} finally {
  await db.close();
}
