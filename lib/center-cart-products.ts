import type { SupabaseClient } from '@supabase/supabase-js';
import type { CartProductSnapshot } from '@/lib/cart';
import { loadCustomerStockBalances } from '@/lib/customer-stock';
import { isMissingPortalCatalog, loadLegacyCatalog } from '@/lib/portal-restock-loader';

type PortalCatalogRow = {
  product_id: string;
  name: string;
  current_price_cents: number;
  image_url?: string | null;
  category?: string | null;
};

async function loadCartCatalog(supabase: SupabaseClient, centerId: string, includeImages: boolean): Promise<PortalCatalogRow[]> {
  const catalog = supabase.from('portal_catalog');
  const { data, error } = await (includeImages
    ? catalog.select('product_id,name,current_price_cents,image_url,category')
    : catalog.select('product_id,name,current_price_cents'));
  if (isMissingPortalCatalog(error)) return loadLegacyCatalog(supabase, centerId);
  if (error) throw new Error('Unable to load your current order guide. Please refresh before ordering.');
  return data ?? [];
}

export async function getCenterCartProducts(supabase: SupabaseClient, centerId: string, { includeImages = false } = {}): Promise<CartProductSnapshot[]> {
  const [products, balances] = await Promise.all([
    loadCartCatalog(supabase, centerId, includeImages),
    loadCustomerStockBalances(supabase, centerId),
  ]);
  const stockByProductId = new Map(balances.map((balance) => [balance.product_id, balance]));

  return products.map((product) => ({
    product_id: product.product_id,
    name: product.name,
    price_cents: product.current_price_cents,
    ...(includeImages ? { image_url: product.image_url, category: product.category } : {}),
    ...(stockByProductId.has(product.product_id) ? { customer_stock: stockByProductId.get(product.product_id) } : {}),
  }));
}
