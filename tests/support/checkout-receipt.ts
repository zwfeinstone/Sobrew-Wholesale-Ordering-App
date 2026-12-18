import type { CheckoutReceipt } from '@/lib/checkout-receipt';
import type { CheckoutGroup } from '@/lib/location-cart';

export const checkoutId = '33333333-3333-4333-8333-333333333333';
export const centerId = '11111111-1111-4111-8111-111111111111';

export function sampleCheckout(count = 2, products = 1) {
  const orders = Array.from({ length: count }, (_, index) => {
    const suffix = String(index + 1).padStart(8, '0');
    return {
      order_id: `${suffix}-1111-4111-8111-111111111111`,
      center_location_id: `${suffix}-2222-4222-8222-222222222222`,
      notes: `Leave at <desk> ${index + 1}`,
      shipping_name: `Location ${index + 1}`,
      shipping_address1: `${index + 1} Main St`,
      shipping_address2: null,
      shipping_city: 'Austin',
      shipping_state: 'TX',
      shipping_zip: '78701',
      placed_items: Array.from({ length: products }, (_, j) => ({
        product_id: `${String(j).padStart(8, '0')}-4444-4444-8444-444444444444`,
        name: `Coffee & tea ${j + 1}`, qty: index + 1, price_cents: 1250, line_total_cents: (index + 1) * 1250,
      })),
      subtotal_cents: products * (index + 1) * 1250,
      invoice_status: 'not_invoiced',
    };
  });
  const receipt = {
    checkout_id: checkoutId, center_id: centerId, was_created: true, recurring_frequency: null,
    created_at: '2026-12-18T18:00:00Z', orders,
  };
  const groups = orders.map(order => ({
    location_id: order.center_location_id,
    notes: order.notes,
    items: order.placed_items.map(({ product_id, qty, price_cents }) => ({ product_id, qty, price_cents })),
    address: {
      name: order.shipping_name, address1: order.shipping_address1, address2: null,
      city: order.shipping_city, state: order.shipping_state, zip: order.shipping_zip,
    },
  }));
  return { receipt, groups };
}

/** Simulate the database's immutable order snapshots for a browser-only submission. */
export function receiptForSubmission(
  center: string,
  data: Record<string, string>,
  catalog: { product_id: string; name: string }[],
): CheckoutReceipt {
  const groups: CheckoutGroup[] = JSON.parse(data.groups_json);
  return {
    checkout_id: data.submission_id,
    center_id: center,
    created_at: '2026-12-18T18:00:00Z',
    was_created: true,
    recurring_frequency: data.recurring_frequency || null,
    orders: groups.map(({ address, location_id, notes, items }, index) => ({
      order_id: `${String(index + 1).padStart(8, '0')}-1111-4111-8111-111111111111`,
      center_location_id: location_id,
      notes,
      submitted_notes: notes,
      shipping_name: address.name,
      shipping_address1: address.address1,
      shipping_address2: address.address2,
      shipping_city: address.city,
      shipping_state: address.state,
      shipping_zip: address.zip,
      placed_items: items.map(item => ({
        ...item,
        name: catalog.find(product => product.product_id === item.product_id)?.name || 'Unknown product',
        line_total_cents: item.qty * item.price_cents,
      })),
      subtotal_cents: items.reduce((total, item) => total + item.qty * item.price_cents, 0),
      invoice_status: 'not_invoiced',
    })),
  };
}
