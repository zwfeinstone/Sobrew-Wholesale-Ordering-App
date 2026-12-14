import type { CartProductSnapshot } from '@/lib/cart';

/** Ignore row order and optional presentation fields, while tracking every
 * price, assignment, and balance used to reconcile the customer’s cart. */
export async function portalStockVersion(products: CartProductSnapshot[], cartStorageKey: string) {
  const rows = [...products]
    .sort((a, b) => a.product_id < b.product_id ? -1 : a.product_id > b.product_id ? 1 : 0)
    .map(({ product_id, name, price_cents, customer_stock: stock }) => [
      product_id, name, price_cents,
      stock?.allocation_id, stock?.initial_quantity, stock?.available_quantity,
      stock?.reserved_quantity, stock?.on_hand_quantity, stock?.shared_product_count,
    ]);
  const bytes = new TextEncoder().encode(JSON.stringify([cartStorageKey, rows]));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
}
