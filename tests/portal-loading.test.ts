import { createElement } from 'react';
import { renderToReadableStream, renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getCenterCartProducts } from '@/lib/center-cart-products';
import { loadPortalRestockData } from '@/lib/portal-restock-loader';
import { portalStockVersion } from '@/lib/portal-stock-version';
import { GET } from '@/app/portal/stock-check/route';
import OrdersPage from '@/app/portal/orders/page';

const state = vi.hoisted(() => ({ rpc: vi.fn(), reorder: vi.fn(), requireUser: vi.fn() }));
vi.mock('@/lib/auth', () => ({ requireUser: state.requireUser }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => database }));
vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => createElement('a', props) }));
vi.mock('@/components/cart-client', () => ({
  ReorderButton: (props: { label: string }) => {
    state.reorder(props);
    return createElement('button', {}, props.label);
  },
}));

const center = 'center-a';
const cartKey = 'sobrew-cart:user-a';
const catalogRow = { product_id: 'coffee', name: 'House Blend', current_price_cents: 3400 };
const product = { product_id: 'coffee', name: 'House Blend', price_cents: 3400 };
const stock = {
  product_id: 'coffee', allocation_id: 'lot', available_quantity: 2,
  initial_quantity: 5, reserved_quantity: 3, on_hand_quantity: 5, shared_product_count: 1,
};
const savedOrder = {
  id: '12345678-order', status: 'Processing', created_at: '2026-11-01T13:00:00Z', subtotal_cents: 3100,
  order_items: [{ product_id: 'coffee', product_name_snapshot: 'Old Blend', qty: 1 }],
};

type Result = { data: unknown[] | null; error: { code: string; message?: string } | null; count?: number };
function deferredResult() {
  let resolve!: (value: Result) => void;
  const promise = new Promise<Result>((finish) => { resolve = finish; });
  return { promise, resolve };
}

const results: Record<string, Result | Promise<Result>> = {};
const queries: Record<string, Query> = {};
class Query {
  constructor(private table: string) { queries[table] = this; }
  select = vi.fn(() => this);
  eq = vi.fn(() => this);
  or = vi.fn(() => this);
  in = vi.fn(() => this);
  order = vi.fn(() => this);
  limit = vi.fn(() => this);
  range = vi.fn(() => this);
  then(resolve: (value: Result) => unknown, reject: (error: unknown) => unknown) {
    return Promise.resolve(results[this.table]).then(resolve, reject);
  }
}

const database = { from: (table: string) => new Query(table), rpc: state.rpc } as unknown as SupabaseClient;
beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(queries)) delete queries[key];
  state.requireUser.mockResolvedValue({ user: { id: 'user-a' }, profile: { center_id: center } });
  state.rpc.mockResolvedValue({ data: [stock], error: null });
  results.portal_catalog = { data: [catalogRow], error: null };
  results.center_locations = { data: [], error: null };
  results.orders = { data: [savedOrder], error: null };
  results.recurring_orders = { data: [], count: 0, error: null };
});
afterEach(() => { vi.restoreAllMocks(); });

describe('Restock loading', () => {
  it('only suggests this site’s purchases or legacy orders with no address when one location remains', async () => {
    const id = '77777777-1111-4000-8000-000000000001';
    results.center_locations = { data: [{ id }], error: null };
    const data = await loadPortalRestockData(database, center);
    expect(await data.recentOrder).toEqual(savedOrder);
    expect(queries.orders.eq).toHaveBeenCalledWith('center_id', center);
    expect(queries.orders.or).toHaveBeenCalledWith(
      `center_location_id.eq.${id},and(center_location_id.is.null,shipping_name.is.null,shipping_address1.is.null)`,
    );
  });

  it('loads active addresses in stable order and streams their own recent items with one lookup', async () => {
    const locations = Array.from({ length: 17 }, (_, index) => ({ id: 'site-' + index }));
    results.center_locations = { data: locations, error: null };
    const last = deferredResult();
    state.rpc.mockImplementation(name => name === 'portal_location_last_orders' ? last.promise : { data: [stock], error: null });
    const data = await loadPortalRestockData(database, center);
    expect(data.locations).toEqual(locations);
    expect(queries.center_locations.eq.mock.calls).toEqual([['center_id', center], ['is_active', true]]);
    expect(queries.center_locations.order.mock.calls).toEqual([['name', { ascending: true }], ['id', { ascending: true }]]);
    expect(queries.orders).toBeUndefined();
    expect(state.rpc).toHaveBeenCalledTimes(2);
    expect(state.rpc).toHaveBeenCalledWith('portal_location_last_orders');
    const row = { location_id: 'site-16', items: [{ product_id: 'coffee', qty: 3 }] };
    last.resolve({ data: [{ ...row, notes: 'Old instructions' }, { ...row, location_id: 'inactive' }], error: null });
    expect(await data.lastOrders).toEqual([row]);
  });

  it('keeps ordering available when the optional recent orders function is missing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    results.center_locations = { data: [{ id: 'a' }, { id: 'b' }], error: null };
    state.rpc.mockImplementation(name => name === 'portal_location_last_orders'
      ? { data: null, error: { code: 'PGRST202' } } : { data: [stock], error: null });
    const data = await loadPortalRestockData(database, center);
    expect(data.locations).toHaveLength(2);
    expect(data.products).toHaveLength(1);
    expect(await data.lastOrders).toBeUndefined();
  });

  it('does not fall back to a flat cart when address lookup fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    results.center_locations = { data: null, error: { code: 'timeout' } };
    await expect(loadPortalRestockData(database, center)).rejects.toThrow('Unable to load Quick Restock');
  });

  it('makes verified products available before either optional summary resolves', async () => {
    const lastOrder = deferredResult();
    const schedules = deferredResult();
    results.orders = lastOrder.promise;
    results.recurring_orders = schedules.promise;
    const data = await loadPortalRestockData(database, center);

    expect(data.products[0]).toMatchObject({ ...product, customer_stock: stock });
    expect(state.rpc).toHaveBeenCalledWith('get_customer_stock_balances', { p_center_id: center });
    expect(queries.orders.eq).toHaveBeenCalledWith('center_id', center);
    expect(queries.orders.or).toHaveBeenCalledWith('and(center_location_id.is.null,shipping_name.is.null,shipping_address1.is.null)');
    expect(queries.recurring_orders.eq).toHaveBeenCalledWith('center_id', center);
    expect(queries.recurring_orders.eq).toHaveBeenCalledWith('status', 'active');
    expect(queries.recurring_orders.select).toHaveBeenCalledWith('next_run_at', { count: 'exact' });
    expect(queries.recurring_orders.order).toHaveBeenCalledWith('next_run_at', { ascending: true, nullsFirst: false });
    expect(queries.recurring_orders.limit).toHaveBeenCalledWith(1);
    schedules.resolve({ data: [{ next_run_at: '2026-12-16T12:00:00Z' }], count: 1200, error: null });
    expect(await data.recurringSummary).toEqual({ activeCount: 1200, nextDateLabel: 'Dec 16' });
    lastOrder.resolve({ data: [], error: null });
    expect(await data.recentOrder).toBeNull();
  });

  it('distinguishes summary failures from empty accounts without disabling the catalog', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    results.orders = { data: null, error: { code: 'timeout' } };
    results.recurring_orders = Promise.reject(new Error('network'));
    const data = await loadPortalRestockData(database, center);
    expect(data.products).toHaveLength(1);
    expect(await data.recentOrder).toBeUndefined();
    expect(await data.recurringSummary).toBeUndefined();
  });

  it('never treats an inventory failure as unlimited stock', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    state.rpc.mockResolvedValue({ data: null, error: { code: 'timeout' } });
    await expect(loadPortalRestockData(database, center)).rejects.toThrow('stored bag inventory');
  });
});

describe('Order history loading', () => {
  it('shows the saved shipping snapshot even if the location record was deleted', async () => {
    results.orders = { data: [{ ...savedOrder, center_location_id: null, shipping_name: 'Old office', shipping_address1: '41 West St' }], error: null };
    const stream = await renderToReadableStream(await OrdersPage({}));
    await stream.allReady;
    expect(await new Response(stream).text()).toContain('Old office · 41 West St');
    expect(state.reorder).toHaveBeenCalledOnce();
  });

  it('keeps exhausted stock visible in history but leaves it out of a reorder', async () => {
    state.rpc.mockResolvedValue({ data: [{ ...stock, available_quantity: 0 }], error: null });
    results.portal_catalog = { data: [catalogRow, { product_id: 'tea', name: 'Tea', current_price_cents: 1500 }], error: null };
    results.orders = { data: [{ ...savedOrder, order_items: [
      ...savedOrder.order_items, { product_id: 'tea', product_name_snapshot: 'Tea', qty: 2 },
    ] }], error: null };
    const stream = await renderToReadableStream(await OrdersPage({}));
    await stream.allReady;
    expect(await new Response(stream).text()).toContain('Old Blend × 1, Tea × 2');
    expect(state.reorder).toHaveBeenCalledWith(expect.objectContaining({
      items: [{ product_id: 'tea', name: 'Tea', price_cents: 1500, qty: 2 }],
    }));
  });

  it('streams saved lines and pagination before one shared live catalog check and reorders at current prices', async () => {
    const pending = deferredResult();
    results.portal_catalog = pending.promise;
    results.orders = { data: Array.from({ length: 26 }, (_, i) => ({ ...savedOrder, id: 'order-' + i })), error: null };
    const page = await OrdersPage({ searchParams: Promise.resolve({ page: '2' }) });
    expect(queries.orders.eq).toHaveBeenCalledWith('center_id', center);
    expect(queries.orders.range).toHaveBeenCalledWith(25, 50);
    const stream = await renderToReadableStream(page);
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let html = '';
    try {
      while (!html.includes('Checking items')) {
        const part = await reader.read();
        if (part.done) break;
        html += decoder.decode(part.value, { stream: true });
      }
      expect(html).toContain('Old Blend × 1');
      expect(html).toContain('$31.00');
      expect(html).toContain('page=1');
      expect(html).toContain('page=3');
      expect(state.reorder).not.toHaveBeenCalled();
    } finally {
      pending.resolve({ data: [catalogRow], error: null });
    }
    while (!(await reader.read()).done) { /* consume deferred actions */ }
    expect(state.rpc).toHaveBeenCalledTimes(1);
    expect(state.reorder).toHaveBeenCalledTimes(25);
    expect(state.reorder).toHaveBeenCalledWith(expect.objectContaining({
      storageKey: cartKey, items: [{ ...product, qty: 1 }], products: [{ ...product, customer_stock: stock }],
    }));
  });

  it('fills legacy names from the same authorized catalog, retaining snapshots and hiding unavailable names', async () => {
    results.orders = {
      data: [{
        ...savedOrder,
        order_items: [
          { product_id: 'coffee', product_name_snapshot: null, qty: 3 },
          { product_id: 'unavailable', product_name_snapshot: null, qty: 4 },
          { product_id: 'archived', product_name_snapshot: 'Archived roast', qty: 1 },
        ],
      }],
      error: null,
    };
    const stream = await renderToReadableStream(await OrdersPage({}));
    await stream.allReady;
    const html = await new Response(stream).text();
    expect(html).toContain('House Blend × 3, Unknown product × 4, Archived roast × 1');
    expect(queries.products).toBeUndefined();
    expect(state.rpc).toHaveBeenCalledTimes(1);
    expect(state.reorder).toHaveBeenCalledWith(expect.objectContaining({ items: [{ ...product, qty: 3 }] }));
  });

  it('shows a load error instead of an empty history when the order query fails', async () => {
    results.orders = { data: null, error: { code: 'timeout' } };
    const html = renderToStaticMarkup(await OrdersPage({}));
    expect(html).toContain('role="alert"');
    expect(html).not.toContain('No orders yet');
    expect(state.rpc).not.toHaveBeenCalled();
  });
});

describe('Stock refresh', () => {
  it('returns only a private account-scoped digest, insensitive to presentation and row order', async () => {
    const other = { product_id: 'tea', name: 'Tea', price_cents: 2000 };
    results.portal_catalog = { data: [catalogRow, { ...other, current_price_cents: other.price_cents }], error: null };
    const response = await GET();
    const products = [other, { ...product, customer_stock: stock, image_url: 'display-only' }];
    const version = await portalStockVersion(products, cartKey);
    expect(await response.json()).toEqual({ version });
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(state.requireUser).toHaveBeenCalledTimes(1);
    expect(state.rpc).toHaveBeenCalledWith('get_customer_stock_balances', { p_center_id: center });
    expect(await portalStockVersion(products, 'sobrew-cart:user-b')).not.toBe(version);
    expect(await portalStockVersion([other, { ...product, customer_stock: { ...stock, available_quantity: 1 } }], cartKey)).not.toBe(version);
    expect(await portalStockVersion([{ ...other, price_cents: 2100 }, products[1]], cartKey)).not.toBe(version);
    expect(await portalStockVersion([products[1]], cartKey)).not.toBe(version);
  });

  it('uses center assignments and valid prices for stock checks and checkout on older installations', async () => {
    results.portal_catalog = { data: null, error: { code: 'PGRST205', message: 'Could not find portal_catalog in the schema cache' } };
    results.user_products = { data: ['coffee', 'free', 'unpriced'].map(product_id => ({ product_id })), error: null };
    results.user_product_prices = { data: [
      { product_id: 'coffee', price_cents: 3400 },
      { product_id: 'free', price_cents: 0, allow_zero_price: true },
      { product_id: 'unpriced', price_cents: 0, allow_zero_price: false },
      { product_id: 'not-assigned', price_cents: 2300 },
    ], error: null };
    results.products = { data: [
      { id: 'coffee', name: 'House Blend', image_url: '/beans.jpg', category: 'Coffee' },
      { id: 'free', name: 'Sample' },
    ], error: null };
    const response = await GET();
    const products = [{ ...product, customer_stock: stock }, { product_id: 'free', name: 'Sample', price_cents: 0 }];
    expect(await response.json()).toEqual({ version: await portalStockVersion(products, cartKey) });
    expect(queries.user_products.eq).toHaveBeenCalledWith('center_id', center);
    expect(queries.user_product_prices.eq).toHaveBeenCalledWith('center_id', center);
    expect(queries.products.in).toHaveBeenCalledWith('id', ['coffee', 'free']);
    expect(queries.products.eq).toHaveBeenCalledWith('active', true);
    expect(await getCenterCartProducts(database, center, { includeImages: true })).toEqual([
      { ...products[0], image_url: '/beans.jpg', category: 'Coffee' },
      { ...products[1], image_url: null, category: null },
    ]);
  });

  it.each(['timeout', '42501', 'PGRST204'])('does not bypass %s catalog errors or intercept authentication redirects', async (code) => {
    results.portal_catalog = { data: null, error: { code, message: 'portal_catalog column unavailable in schema cache' } };
    const response = await GET();
    expect(queries.user_products).toBeUndefined();
    expect(response.status).toBe(503);
    expect(await response.json()).not.toHaveProperty('version');
    state.requireUser.mockRejectedValueOnce(new Error('sign-in'));
    await expect(GET()).rejects.toThrow('sign-in');
  });
});
