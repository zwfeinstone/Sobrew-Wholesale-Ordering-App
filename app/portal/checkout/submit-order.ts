import { waitUntil } from '@vercel/functions';
import { trackServerProductEvent } from '@/lib/analytics-server';
import { sendOrderEmails } from '@/lib/email';
import { deliverCheckoutEmails } from '@/lib/portal-checkout-emails';
import { UUID_PATTERN, checkoutReceiptFrom, placedItemsFrom } from '@/lib/portal-checkout';
import { isRecurringFrequency } from '@/lib/recurring';
import type { CheckoutGroup } from '@/lib/location-cart';
import type { createClient } from '@/lib/supabase/server';

type CheckoutFailure = 'invalid_cart' | 'location_required' | 'stock_unavailable' | 'checkout_error';

export type PortalCheckoutSubmitResult =
  | { type: 'redirect'; location: string }
  | { type: CheckoutFailure; locationId?: string; rejected?: string; conflict?: string };

type PortalCheckoutProfile = {
  center?: { id: string; name: string | null; is_active?: boolean | null } | null;
  center_id?: string | null;
  email?: string | null;
  full_name?: string | null;
};

type NormalizedCartItem = {
  product_id: string;
  qty: number;
};

type PlacedOrderRow = {
  center_location_id: string | null;
  order_id: string;
  placed_items: unknown;
  shipping_address1: string | null;
  shipping_address2: string | null;
  shipping_city: string | null;
  shipping_name: string | null;
  shipping_state: string | null;
  shipping_zip: string | null;
  subtotal_cents: number;
  was_created: boolean;
};

export async function submitPortalOrderWithContext({
  formData,
  user,
  profile,
  supabase,
}: {
  formData: FormData;
  user: { id: string; email?: string | null };
  profile: PortalCheckoutProfile | null;
  supabase: any;
}): Promise<PortalCheckoutSubmitResult> {
  if (formData.has('groups_json')) return submitGroupedCheckout(formData, supabase);
  const rawCartValue = String(formData.get('cart_json') ?? '[]');
  let parsedCart: unknown;

  try {
    parsedCart = JSON.parse(rawCartValue);
  } catch {
    return { type: 'invalid_cart' };
  }

  if (!Array.isArray(parsedCart) || !parsedCart.length) {
    return { type: 'redirect', location: '/portal/cart' };
  }

  const qtyByProductId = new Map<string, number>();
  for (const rawItem of parsedCart) {
    const productId = typeof rawItem?.product_id === 'string' ? rawItem.product_id.trim() : '';
    const qty = Number(rawItem?.qty);
    if (!UUID_PATTERN.test(productId) || !Number.isInteger(qty) || qty <= 0) {
      return { type: 'invalid_cart' };
    }
    qtyByProductId.set(productId, (qtyByProductId.get(productId) ?? 0) + qty);
  }

  const normalizedCart: NormalizedCartItem[] = [...qtyByProductId.entries()].map(([product_id, qty]) => ({ product_id, qty }));
  if (!normalizedCart.length || normalizedCart.length > 100 || normalizedCart.some((item) => item.qty > 9999)) {
    return { type: 'invalid_cart' };
  }

  const isRecurring = String(formData.get('is_recurring') ?? '') === 'on';
  const recurringFrequency = String(formData.get('recurring_frequency') ?? '');
  if (isRecurring && !isRecurringFrequency(recurringFrequency)) {
    return { type: 'checkout_error' };
  }

  const submissionId = String(formData.get('submission_id') ?? '').trim();
  if (!UUID_PATTERN.test(submissionId)) return { type: 'invalid_cart' };

  const requestedLocationId = String(formData.get('center_location_id') ?? '').trim();
  if (requestedLocationId && !UUID_PATTERN.test(requestedLocationId)) {
    return { type: 'location_required' };
  }

  const { data: placedOrderData, error: placeOrderError } = await supabase
    .rpc('place_portal_order', {
      submission_id: submissionId,
      location_id: requestedLocationId || null,
      notes: String(formData.get('notes') ?? ''),
      items: normalizedCart,
    })
    .single();

  if (placeOrderError) {
    const message = String(placeOrderError.message ?? '').toLowerCase();
    if (message.includes('customer stock unavailable')) return { type: 'stock_unavailable' };
    if (message.includes('delivery location')) return { type: 'location_required' };
    if (placeOrderError.code === '22023' || message.includes('cart') || message.includes('submission id')) {
      return { type: 'invalid_cart' };
    }
    console.error('[checkout] atomic order placement failed', {
      code: placeOrderError.code,
      message: placeOrderError.message,
    });
    return { type: 'checkout_error' };
  }

  const order = placedOrderData as PlacedOrderRow | null;
  if (!order?.order_id) return { type: 'checkout_error' };

  if (order.was_created === false) {
    return { type: 'redirect', location: `/portal/orders/${order.order_id}?toast=order_placed` };
  }

  const cartWithNames = placedItemsFrom(order.placed_items);
  const subtotal = Number(order.subtotal_cents);
  if (!cartWithNames || !Number.isInteger(subtotal) || subtotal < 0) {
    console.error('[checkout] order placed but its server snapshot could not be read', { orderId: order.order_id });
    const toast = isRecurring ? 'order_placed_recurring_error' : 'order_placed';
    return { type: 'redirect', location: `/portal/orders/${order.order_id}?toast=${toast}` };
  }

  let recurringResult: 'none' | 'created' | 'error' = 'none';
  if (isRecurring && isRecurringFrequency(recurringFrequency)) {
    const { data: recurringOrder, error: recurringOrderError } = await supabase
      .from('recurring_orders')
      .insert({
        center_id: profile?.center_id,
        user_id: user.id,
        source_order_id: order.order_id,
        frequency: recurringFrequency,
        amount_cents: subtotal,
        status: 'active',
      })
      .select('id')
      .single();

    if (recurringOrderError || !recurringOrder) {
      recurringResult = 'error';
      console.error('[checkout] failed to create recurring order', recurringOrderError);
    } else {
      const { error: recurringItemsError } = await supabase.from('recurring_order_items').insert(
        cartWithNames.map((item) => ({
          recurring_order_id: recurringOrder.id,
          product_id: item.product_id,
          product_name_snapshot: item.name,
          qty: item.qty,
          unit_price_cents: item.price_cents,
          line_total_cents: item.line_total_cents,
        }))
      );

      if (recurringItemsError) {
        recurringResult = 'error';
        console.error('[checkout] failed to create recurring order items', recurringItemsError);
        await supabase.from('recurring_orders').delete().eq('id', recurringOrder.id);
      } else {
        recurringResult = 'created';
      }
    }
  }

  waitUntil(sendOrderEmails({
    notes: String(formData.get('notes') ?? '').trim().slice(0, 5000),
    centerId: profile?.center_id,
    customerEmail: profile?.email ?? user.email ?? '',
    customerName: profile?.center?.name ?? profile?.full_name ?? profile?.email ?? user.email ?? '',
    orderId: order.order_id,
    shipping: {
      shipping_name: order.shipping_name,
      shipping_address1: order.shipping_address1,
      shipping_address2: order.shipping_address2,
      shipping_city: order.shipping_city,
      shipping_state: order.shipping_state,
      shipping_zip: order.shipping_zip,
    },
    items: cartWithNames.map((item) => ({
      name: item.name,
      qty: item.qty,
      price: item.price_cents,
      line: item.line_total_cents,
    })),
    subtotalCents: subtotal,
  }));

  const toast = recurringResult === 'created'
    ? 'order_placed_recurring_created'
    : recurringResult === 'error'
      ? 'order_placed_recurring_error'
      : 'order_placed';

  trackServerProductEvent('portal_order_submitted', {
    has_recurring_schedule: recurringResult === 'created',
    item_count: cartWithNames.length,
    item_quantity: cartWithNames.reduce((sum, item) => sum + item.qty, 0),
  });
  if (recurringResult === 'created') {
    trackServerProductEvent('portal_recurring_enabled', { item_count: cartWithNames.length });
  }

  return { type: 'redirect', location: `/portal/orders/${order.order_id}?toast=${toast}` };
}

async function submitGroupedCheckout(
  formData: FormData,
  supabase: Pick<Awaited<ReturnType<typeof createClient>>, 'rpc'>,
): Promise<PortalCheckoutSubmitResult> {
  const submissionId = String(formData.get('submission_id') ?? '').trim().toLowerCase();
  if (!UUID_PATTERN.test(submissionId)) return { type: 'invalid_cart' };
  const reject = (type: CheckoutFailure, locationId?: string): PortalCheckoutSubmitResult => ({
    type, rejected: submissionId, ...(locationId ? { locationId } : {}),
  });

  let parsed: unknown;
  try {
    parsed = JSON.parse(String(formData.get('groups_json')));
  } catch {
    return reject('invalid_cart');
  }
  if (!Array.isArray(parsed) || !parsed.length || parsed.length > 100) return reject('invalid_cart');

  const recurring = formData.get('is_recurring') === 'on';
  const frequency = String(formData.get('recurring_frequency') ?? '');
  if (recurring && (parsed.length !== 1 || !isRecurringFrequency(frequency))) return reject('invalid_cart');

  const groups: (CheckoutGroup & { recurring_frequency?: string })[] = [];
  const locationIds = new Set<string>();
  for (const group of parsed) {
    const locationId = typeof group?.location_id === 'string' ? group.location_id.toLowerCase() : '';
    if (!UUID_PATTERN.test(locationId)) return reject('location_required');
    if (locationIds.has(locationId)) return reject('location_required', locationId);
    locationIds.add(locationId);
    if (!group.address || typeof group.address !== 'object') return reject('location_required', locationId);
    const { name, address1, address2, city, state, zip } = group.address;
    if ([name, address1, address2, city, state, zip].some(field => field !== null && typeof field !== 'string')) {
      return reject('location_required', locationId);
    }
    if (typeof group.notes !== 'string' || group.notes.length > 5000
      || !Array.isArray(group.items) || !group.items.length || group.items.length > 100) {
      return reject('invalid_cart', locationId);
    }
    const productIds = new Set<string>();
    const items: CheckoutGroup['items'] = [];
    for (const item of group.items) {
      const productId = typeof item?.product_id === 'string' ? item.product_id.toLowerCase() : '';
      if (!UUID_PATTERN.test(productId) || productIds.has(productId)
        || !Number.isInteger(item.qty) || item.qty < 1 || item.qty > 9999
        || !Number.isSafeInteger(item.price_cents) || item.price_cents < 0 || item.price_cents > 2147483647) {
        return reject('invalid_cart', locationId);
      }
      productIds.add(productId);
      items.push({ product_id: productId, qty: item.qty, price_cents: item.price_cents });
    }
    groups.push({
      location_id: locationId,
      notes: group.notes,
      items,
      address: { name, address1, address2, city, state, zip },
      ...(recurring ? { recurring_frequency: frequency } : {}),
    });
  }

  let result;
  try {
    result = await supabase.rpc('place_portal_checkout', { submission_id: submissionId, groups });
  } catch {
    console.error('[checkout] grouped placement outcome unknown', { submissionId });
    return { type: 'checkout_error' };
  }
  const { data, error } = result;
  if (error) {
    const locationId = locationIds.has(error.details) ? error.details : undefined;
    const message = String(error.message ?? '').toLowerCase();
    // An existing receipt is authoritative. Never unlock a different draft
    // under its ID, or mistake a lost response for a failed transaction.
    if (message.includes('checkout submission changed')) return { type: 'checkout_error', conflict: submissionId };
    if (error.code === '23514' && message.includes('customer stock unavailable')) return reject('stock_unavailable', locationId);
    if (error.code === '22023' && /delivery (location|address)/.test(message)) return reject('location_required', locationId);
    if (error.code === '22023' || error.code === '22003') return reject('invalid_cart', locationId);
    console.error('[checkout] grouped placement failed', { code: error.code });
    if (['PGRST202', '42883', '42501', '23514', '23503', '40001', '40P01'].includes(error.code)) {
      return reject('checkout_error', locationId);
    }
    return { type: 'checkout_error' };
  }

  const receipt = checkoutReceiptFrom(data);
  if (!receipt || receipt.checkout_id !== submissionId || receipt.orders.length !== groups.length) {
    console.error('[checkout] missing or incomplete grouped receipt', { submissionId });
    return { type: 'checkout_error' };
  }
  if (receipt.was_created) {
    // The transaction queued one customer receipt and one alert per order.
    // A provider outage must never turn a committed checkout into a cart error.
    try {
      waitUntil(deliverCheckoutEmails(receipt.checkout_id));
    } catch {
      console.error('[checkout] immediate email dispatch unavailable, queued for retry', { submissionId });
    }
    const lines = receipt.orders.flatMap(order => order.placed_items);
    trackServerProductEvent('portal_order_submitted', {
      has_recurring_schedule: !!receipt.recurring_frequency,
      location_count: receipt.orders.length,
      item_count: lines.length,
      item_quantity: lines.reduce((sum, item) => sum + item.qty, 0),
    });
    if (receipt.recurring_frequency) trackServerProductEvent('portal_recurring_enabled', { item_count: lines.length });
  }
  return { type: 'redirect', location: `/portal/checkout/confirmation/${receipt.checkout_id}` };
}
