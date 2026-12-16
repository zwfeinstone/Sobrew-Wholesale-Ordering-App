import { normalizeAccessMap, ownerAccessMap } from '@/lib/admin-permission-definitions';

const role = sessionStorage.getItem('staffFixtureRole');
const stallCatalog = location.pathname === '/admin/users/new' && sessionStorage.getItem('staffFixtureCatalogStall') === 'true';
if (stallCatalog) sessionStorage.removeItem('staffFixtureCatalogStall');
const isOwner = !role && !new URLSearchParams(location.search).has('readOnly');
const access = isOwner ? ownerAccessMap() : normalizeAccessMap({
  dashboard: { canView: true }, orders: { canView: true }, centers: { canView: true, canEdit: role === 'sales' },
});
export function adminCanEdit(map: typeof access, key: keyof typeof access) { return map[key].canEdit; }
export async function requireAdminSectionView() {
  return { isOwner, access, user: { id: isOwner ? 'fixture-owner' : 'fixture-reader' } };
}

function line(name: string, qty: number, price: number) {
  return {
    product_name_snapshot: name, qty, unit_price_cents: price, line_total_cents: price * qty,
    products: { name, image_url: null, shipping_box_count_required: name.includes('5 lb') },
  };
}
const house = line('House Blend · Whole bean, 5 lb', 4, 3600);
const decaf = line('Decaf · Ground, 5 lb', 2, 3900);
const dark = line('Dark Roast · Whole bean, 5 lb', 3, 3800);
const packs = line('Medium Roast · 100 filter packs', 1, 9500);

function order(id: string, name: string, status: string, items: ReturnType<typeof line>[], notes = '') {
  return {
    id, center_id: 'center-' + id, centers: { name }, status, order_source: 'portal', order_kind: 'standard', notes,
    archived_at: null, fulfillment_method: 'carrier',
    shipping_company: name, shipping_name: 'Receiving desk', shipping_address1: '1200 Lakeview Drive',
    shipping_city: 'Chicago', shipping_state: 'IL', shipping_zip: '60601', shipping_country: 'US',
    subtotal_cents: items.reduce((total, item) => total + item.line_total_cents, 0),
    order_items: items, schedules: [], profiles: { email: id + '@example.test' },
  };
}
const orders = [
  order('c631ea73', 'Lakeview Recovery', 'New', [house, decaf], 'Please deliver to the north entrance.'),
  order('aa8092f5', 'Harbor House', 'Processing', [dark, packs, decaf], 'Call the front desk on arrival.'),
  order('69da14ef', 'Northside Wellness', 'New', [packs]),
  order('f4ac4411', 'Prairie Health', 'Shipped', [house, dark]),
  { ...order('cad88106', 'Oak Street Coffee', 'New', [decaf]), order_source: 'shopify', shopify_order_name: '#2107' },
  order('50d44ce9', 'Clearwater Lodge', 'Shipped', [house]),
  { ...order('1187b2ca', 'Meadow Center', 'Processing', [line('Tasting set', 1, 0)]), order_kind: 'prospecting_sample' },
  order('fb52312d', 'Elmwood Community', 'New', [dark]),
].map((row, index) => ({ ...row, created_at: new Date(Date.UTC(2026, 11, 14 - index, 16)).toISOString() }));

type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {
  products: [{ id: 'fixture-product', name: 'Meeting Coffee', sku: 'MEETING', category: 'coffee', active: true }],
  orders,
  order_items: orders.flatMap(order => order.order_items.map((item, index) => ({
    ...item, id: order.id + '-' + index, order_id: order.id, product_id: 'coffee-' + index,
  }))),
  centers: orders.map(({ center_id, centers, created_at }, index) => ({
    id: center_id, name: centers.name, is_active: index !== 7, created_at,
  })),
  profiles: orders.slice(2, 6).map(({ id, created_at, center_id }) => ({
    id, created_at, center_id, is_admin: false, is_active: true, last_seen_at: created_at,
  })),
  order_activity: orders.map(({ id, created_at }) => ({
    id: 'activity-' + id, order_id: id, created_at, action: 'received', actor_name: 'Team member',
  })),
  center_locations: orders.map(({ center_id }) => ({
    id: 'main', center_id, is_active: true, name: 'Main office', address1: '1200 Lakeview Drive',
  })),
  inventory_items: ['Small', 'Large'].map(name => ({
    id: name.toLowerCase(), name: name + ' shipping box', sku: 'BOX-' + name.toUpperCase(),
    item_type: 'material_supply', active: true,
  })),
  shopify_order_imports: [], order_item_shipping_boxes: [], recurring_orders: [],
  held_stock_sales: [], customer_stock_product_allocations: [], product_recipes: [],
};

class ReadOnlyQuery {
  private rows: Row[];
  private limitValue = Infinity;
  private offset = 0;
  private ordering: { key: string; ascending: boolean }[] = [];
  private signal?: AbortSignal;
  constructor(private table: string) {
    if (!Object.hasOwn(tables, table)) throw new Error('Unexpected fixture table: ' + table);
    this.rows = [...tables[table]];
  }
  select() { return this; }
  not(key: string, _op: string, value: unknown) { return this.neq(key, value); }
  range(from: number, to: number) {
    this.offset = from;
    this.limitValue = Math.min(3, to - from + 1); // Exercise directory pagination even on small sets.
    return this;
  }
  or() { return this; } // All synthetic inventory items are boxes.
  private filter(matches: (row: Row) => boolean) { this.rows = this.rows.filter(matches); return this; }
  is(key: string, value: unknown) { return this.eq(key, value); }
  eq(key: string, value: unknown) { return this.filter(row => row[key] === value); }
  neq(key: string, value: unknown) { return this.filter(row => row[key] !== value); }
  in(key: string, values: unknown[]) { return this.filter(row => values.includes(row[key])); }
  gte(key: string, value: string) { return this.filter(row => String(row[key]) >= value); }
  lt(key: string, value: string) { return this.filter(row => String(row[key]) < value); }
  order(key: string, { ascending = true } = {}) { this.ordering.push({ key, ascending }); return this; }
  limit(limit: number) { this.limitValue = limit; return this; }
  single() { return Promise.resolve({ data: this.rows[0], error: null }); }
  abortSignal(signal: AbortSignal) { this.signal = signal; return this; }
  then(resolve: (result: { data: Row[]; count: number; error: null } | { data: null; error: { code: string } }) => void) {
    if (this.table === 'products' && stallCatalog) {
      const fail = () => resolve({ data: null, error: { code: 'fixture-aborted' } });
      if (this.signal?.aborted) fail();
      else this.signal?.addEventListener('abort', fail, { once: true });
      return;
    }
    for (const { key, ascending } of this.ordering.reverse()) {
      this.rows.sort((a, b) => (ascending ? 1 : -1) * String(a[key]).localeCompare(String(b[key]), 'en', { numeric: true }));
    }
    resolve({ data: this.rows.slice(this.offset, this.offset + this.limitValue), count: this.rows.length, error: null });
  }
}

export function getSupabaseAdmin() { return { from: (table: string) => new ReadOnlyQuery(table) }; }
export async function createClient() { return getSupabaseAdmin(); }
export async function getAssignedCenterIdsForAdmin() { return null; }
export function scopeCenterRelatedQueryForAdmin(query: ReadOnlyQuery) { return query; }
export async function getCachedNewOrderCount() { return orders.filter(order => order.status === 'New').length; }
export async function getCachedPayrollStatus() {
  return { weekly: { needsApproval: false }, monthlySalary: { needsApproval: false } };
}

// Any unexpected invocation stops before a write or external service can run.
async function blockedAction(): Promise<never> { throw new Error('Action unavailable in the isolated staff fixture'); }
export {
  blockedAction as requireAdminSectionEdit, blockedAction as requireAdminWriteAccess,
  blockedAction as getCenterLoginEmails, blockedAction as snapshotOrderCommissionForShipment,
  blockedAction as sendShippedEmail, blockedAction as snapshotOrderCogsForShipment,
  blockedAction as fulfillShippedOrderBilling, blockedAction as syncShopifyFulfillment,
  blockedAction as validateShopifyOrderForShipment,
};
