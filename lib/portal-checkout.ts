import 'server-only';

import { orderAddressLabel, type OrderAddress } from '@/lib/order-workflow';

import type { CheckoutItem, CheckoutOrder, CheckoutReceipt } from '@/lib/checkout-receipt';

export { checkoutBillingDescription, checkoutSubtotal, noAdditionalInvoice, type CheckoutReceipt, type CheckoutOrder } from '@/lib/checkout-receipt';

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function checkoutDestination(order: OrderAddress) {
  return [order.shipping_name, orderAddressLabel(order)].filter(Boolean).join(' · ');
}

export function placedItemsFrom(value: unknown): CheckoutItem[] | null {
  if (!Array.isArray(value) || !value.length) return null;

  const items: CheckoutItem[] = [];
  for (const rawItem of value) {
    if (!rawItem || typeof rawItem !== 'object') return null;
    const item = rawItem as Record<string, unknown>;
    const productId = typeof item.product_id === 'string' ? item.product_id : '';
    const name = typeof item.name === 'string' ? item.name : '';
    const qty = Number(item.qty);
    const priceCents = Number(item.price_cents);
    const lineTotalCents = Number(item.line_total_cents);
    if (
      !UUID_PATTERN.test(productId)
      || !name
      || !Number.isInteger(qty)
      || qty <= 0
      || !Number.isInteger(priceCents)
      || priceCents < 0
      || !Number.isInteger(lineTotalCents)
      || lineTotalCents !== qty * priceCents
    ) {
      return null;
    }
    items.push({
      product_id: productId,
      line_total_cents: lineTotalCents,
      name,
      price_cents: priceCents,
      qty,
    });
  }

  return items;
}

// Read only committed snapshots. Current products, stock and delivery address
// books can all change between submission and a confirmation or email retry.
export function checkoutReceiptFrom(value: unknown): CheckoutReceipt | null {
  if (!value || typeof value !== 'object') return null;
  const receipt = value as CheckoutReceipt;
  if (!UUID_PATTERN.test(receipt.checkout_id) || !UUID_PATTERN.test(receipt.center_id)
    || typeof receipt.created_at !== 'string' || !Array.isArray(receipt.orders)
    || !receipt.orders.length || receipt.orders.length > 100) return null;
  const orders: CheckoutOrder[] = [];
  const ids = new Set<string>();
  const destinations = new Set<string>();
  for (const order of receipt.orders) {
    const lines = placedItemsFrom(order?.placed_items);
    if (!lines || !UUID_PATTERN.test(order.order_id) || ids.has(order.order_id)
      || !UUID_PATTERN.test(order.center_location_id) || destinations.has(order.center_location_id)
      || lines.reduce((sum, line) => sum + line.line_total_cents, 0) !== order.subtotal_cents
      || [order.shipping_name, order.shipping_address1, order.shipping_address2, order.shipping_city,
        order.shipping_state, order.shipping_zip, order.notes, order.submitted_notes].some(field => field != null && typeof field !== 'string')) {
      return null;
    }
    ids.add(order.order_id);
    destinations.add(order.center_location_id);
    orders.push({ ...order, placed_items: lines });
  }
  return { ...receipt, orders };
}
