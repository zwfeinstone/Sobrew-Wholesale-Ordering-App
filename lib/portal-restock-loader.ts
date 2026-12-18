import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import { loadCustomerStockBalances } from '@/lib/customer-stock';
import type { DeliveryLocation } from '@/lib/location-cart';
import {
  buildRecurringSummary,
  buildRestockProducts,
  type PortalProductRow,
  type LocationLastOrder,
  type RecentOrderRow,
} from '@/lib/portal-restock-data';

function throwForQueryError(scope: string, error: { message?: string } | null) {
  if (!error) return;
  console.error(`[quick-restock] ${scope} query failed`, { message: error.message });
  throw new Error('Unable to load Quick Restock right now.');
}

export function isMissingPortalCatalog(error: { code?: string; message?: string } | null) {
  if (!error) return false;
  const message = error.message?.toLocaleLowerCase() ?? '';
  return (
    (error.code === '42P01' || error.code === 'PGRST205' || (!error.code && message.includes('schema cache'))) &&
    message.includes('portal_catalog')
  );
}

export async function loadLegacyCatalog(supabase: SupabaseClient, centerId: string): Promise<PortalProductRow[]> {
  const [assignmentsResult, pricesResult] = await Promise.all([
    supabase.from('user_products').select('product_id').eq('center_id', centerId),
    supabase.from('user_product_prices').select('product_id,price_cents,allow_zero_price').eq('center_id', centerId),
  ]);
  throwForQueryError('legacy catalog assignments', assignmentsResult.error);
  throwForQueryError('legacy catalog prices', pricesResult.error);

  const priceByProductId = new Map(
    (pricesResult.data ?? []).filter(price => price.price_cents > 0 || price.price_cents === 0 && price.allow_zero_price).map((price) => [price.product_id as string, Number(price.price_cents)])
  );
  const productIds = [...new Set(
    (assignmentsResult.data ?? [])
      .map((assignment) => assignment.product_id as string)
      .filter((productId) => productId && priceByProductId.has(productId))
  )];
  if (!productIds.length) return [];

  const productsResult = await supabase
    .from('products')
    .select('id,name,description,image_url,category')
    .in('id', productIds)
    .eq('active', true);
  throwForQueryError('legacy catalog products', productsResult.error);

  return (productsResult.data ?? []).flatMap((product) => {
    const priceCents = priceByProductId.get(product.id as string);
    if (!Number.isFinite(priceCents)) return [];
    return [{
      product_id: product.id as string,
      name: product.name as string,
      description: (product.description as string | null) ?? null,
      image_url: (product.image_url as string | null) ?? null,
      category: (product.category as string | null) ?? null,
      current_price_cents: Math.max(0, Math.trunc(priceCents!)),
    }];
  });
}

async function loadRestockLocations(supabase: SupabaseClient, centerId: string): Promise<DeliveryLocation[]> {
  const { data, error } = await supabase
    .from('center_locations')
    .select('id,name,address1,address2,city,state,zip')
    .eq('center_id', centerId)
    .eq('is_active', true)
    .order('name', { ascending: true })
    .order('id', { ascending: true });
  // A failed lookup must never turn a multi-location customer into a single cart.
  throwForQueryError('delivery locations', error);
  return data ?? [];
}

async function loadLocationLastOrders(supabase: SupabaseClient, locations: DeliveryLocation[]): Promise<LocationLastOrder[]> {
  const { data, error } = await supabase.rpc('portal_location_last_orders');
  if (error) throw error;
  const active = new Set(locations.map(location => location.id));
  // Pass only the fields needed to reconstruct carts from the current catalog.
  return (data ?? []).flatMap(({ location_id, items }: LocationLastOrder) => {
    if (!active.has(location_id) || !Array.isArray(items)) return [];
    return [{ location_id, items: items.map(({ product_id, qty }) => ({ product_id, qty })) }];
  });
}

async function loadRecentOrder(supabase: SupabaseClient, centerId: string, locationId?: string) {
  // Removing an address clears its foreign key but retains the shipping snapshot.
  // Only include an unassigned legacy order when it has no saved destination.
  const legacy = 'and(center_location_id.is.null,shipping_name.is.null,shipping_address1.is.null)';
  const { data, error } = await supabase
    .from('orders')
    .select('id,subtotal_cents,created_at,order_items(id,product_id,product_name_snapshot,qty,unit_price_cents)')
    .eq('center_id', centerId)
    .or(locationId ? `center_location_id.eq.${locationId},${legacy}` : legacy)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(1);
  if (error) throw error;
  return (data?.[0] ?? null) as RecentOrderRow | null;
}

async function loadRecurringSummary(supabase: SupabaseClient, centerId: string) {
  // The scheduler uses next_run_at, including manual schedule changes. Count all
  // active schedules but transfer just the earliest scheduled date.
  const { data, count, error } = await supabase
    .from('recurring_orders')
    .select('next_run_at', { count: 'exact' })
    .eq('center_id', centerId)
    .eq('status', 'active')
    .order('next_run_at', { ascending: true, nullsFirst: false })
    .limit(1);
  if (error) throw error;
  if (count == null) throw new Error('Missing active schedule count.');
  return buildRecurringSummary(count, data?.[0]?.next_run_at ?? null);
}

// Attach a rejection handler immediately, before waiting on the catalog. A
// missing summary is different from a successful query with no previous order.
async function optionalSummary<T>(scope: string, query: Promise<T>): Promise<T | undefined> {
  try {
    return await query;
  } catch (error) {
    console.error(`[quick-restock] ${scope} unavailable`, { code: (error as { code?: string })?.code });
    return undefined;
  }
}

export async function loadPortalRestockData(supabase: SupabaseClient, centerId: string) {
  const activeLocations = loadRestockLocations(supabase, centerId);
  const recentOrder = optionalSummary('recent order', activeLocations.then(locations =>
    locations.length > 1 ? null : loadRecentOrder(supabase, centerId, locations[0]?.id)
  ));
  const lastOrders = optionalSummary('location order history', activeLocations.then(locations =>
    locations.length > 1 ? loadLocationLastOrders(supabase, locations) : []
  ));
  const recurringSummary = optionalSummary('recurring summary', loadRecurringSummary(supabase, centerId));
  const [catalogResult, customerStockBalances, locations] = await Promise.all([
    supabase
      .from('portal_catalog')
      .select('product_id,name,description,image_url,category,current_price_cents'),
    loadCustomerStockBalances(supabase, centerId),
    activeLocations,
  ]);

  let productRows: PortalProductRow[];
  if (catalogResult.error && isMissingPortalCatalog(catalogResult.error)) {
    console.warn('[quick-restock] portal_catalog is not deployed; using the legacy catalog loader.');
    productRows = await loadLegacyCatalog(supabase, centerId);
  } else {
    throwForQueryError('catalog', catalogResult.error);
    productRows = (catalogResult.data ?? []) as PortalProductRow[];
  }

  return { products: buildRestockProducts(productRows, customerStockBalances), locations, lastOrders, recentOrder, recurringSummary };
}
