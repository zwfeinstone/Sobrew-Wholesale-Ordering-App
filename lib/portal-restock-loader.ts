import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import { loadCustomerStockBalances } from '@/lib/customer-stock';
import {
  buildRecurringSummary,
  buildRestockProducts,
  type PortalProductRow,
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

async function loadRecentOrder(supabase: SupabaseClient, centerId: string) {
  const { data, error } = await supabase
    .from('orders')
    .select('id,subtotal_cents,created_at,order_items(id,product_id,product_name_snapshot,qty,unit_price_cents)')
    .eq('center_id', centerId)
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
  const recentOrder = optionalSummary('recent order', loadRecentOrder(supabase, centerId));
  const recurringSummary = optionalSummary('recurring summary', loadRecurringSummary(supabase, centerId));
  const [catalogResult, customerStockBalances] = await Promise.all([
    supabase
      .from('portal_catalog')
      .select('product_id,name,description,image_url,category,current_price_cents'),
    loadCustomerStockBalances(supabase, centerId),
  ]);

  let productRows: PortalProductRow[];
  if (catalogResult.error && isMissingPortalCatalog(catalogResult.error)) {
    console.warn('[quick-restock] portal_catalog is not deployed; using the legacy catalog loader.');
    productRows = await loadLegacyCatalog(supabase, centerId);
  } else {
    throwForQueryError('catalog', catalogResult.error);
    productRows = (catalogResult.data ?? []) as PortalProductRow[];
  }

  return { products: buildRestockProducts(productRows, customerStockBalances), recentOrder, recurringSummary };
}
