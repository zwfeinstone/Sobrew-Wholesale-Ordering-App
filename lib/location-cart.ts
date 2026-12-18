import {
  cartCustomerStockGroups,
  MAX_CART_ITEM_QUANTITY,
  normalizeCartItems,
  summarizeCart,
  type CartItem,
  type CartProductSnapshot,
} from '@/lib/cart';
import { isRecurringFrequency, type RecurringFrequency } from '@/lib/recurring';

export type DeliveryLocation = {
  id: string;
  name: string | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
};

export type LocationDraft = { locationId: string; items: CartItem[]; notes: string };
export type CheckoutGroup = {
  location_id: string;
  address: Omit<DeliveryLocation, 'id'>;
  items: Pick<CartItem, 'product_id' | 'qty' | 'price_cents'>[];
  notes: string;
};
export type LocationCart = {
  version: 1;
  activeId: string;
  drafts: LocationDraft[];
  // Created when the contents change, shared by all tabs before checkout starts.
  submissionId: string;
  schedule?: { locationId: string; frequency: RecurringFrequency };
  pending?: { groups: CheckoutGroup[]; frequency: RecurringFrequency | null };
};
export const locationCartKey = (storageKey: string, centerId: string) => `${storageKey}:locations:${centerId}`;

export function locationAddress(location: Omit<DeliveryLocation, 'id'>) {
  return [location.address1, location.address2, location.city, [location.state, location.zip].filter(Boolean).join(' ')]
    .filter(Boolean).join(', ');
}

export function normalizeDrafts(drafts: LocationDraft[]) {
  const ids = new Set<string>();
  return drafts.map(({ locationId, items, notes }) => {
    if (typeof locationId !== 'string' || ids.has(locationId) || !Array.isArray(items) || typeof notes !== 'string') {
      throw new Error('Invalid saved location order.');
    }
    ids.add(locationId);
    return { locationId, items: normalizeCartItems(items), notes: notes.slice(0, 5000) };
  }).filter(draft => draft.items.length || draft.notes.trim());
}

export function parseLocationCart(raw: string): LocationCart {
  const cart = JSON.parse(raw);
  if (cart?.version !== 1 || typeof cart.activeId !== 'string' || typeof cart.submissionId !== 'string'
    || (cart.schedule && (typeof cart.schedule.locationId !== 'string' || !isRecurringFrequency(cart.schedule.frequency)))
    || !Array.isArray(cart.drafts) || (cart.pending && (!Array.isArray(cart.pending.groups)
      || (cart.pending.frequency !== null && !isRecurringFrequency(cart.pending.frequency))))) {
    throw new Error('Could not read saved location orders.');
  }
  return { ...cart, drafts: normalizeDrafts(cart.drafts) };
}

export function updateLocationDraft(drafts: LocationDraft[], id: string, change: Partial<Pick<LocationDraft, 'items' | 'notes'>>) {
  const index = drafts.findIndex(draft => draft.locationId === id);
  const next = [...drafts];
  const current = next[index] ?? { locationId: id, notes: '', items: [] };
  next[index < 0 ? next.length : index] = { ...current, ...change };
  return normalizeDrafts(next);
}

// An allocation can supply several variants, and a single SKU can occur at many destinations.
export function locationCartSummary(drafts: LocationDraft[], products: CartProductSnapshot[], locations: DeliveryLocation[]) {
  const catalog = new Map(products.map(product => [product.product_id, product]));
  const byLocation = new Map(locations.map(location => [location.id, location]));
  const issues: string[] = [];
  let pricesChanged = false;
  const current = drafts.map(draft => {
    const location = byLocation.get(draft.locationId);
    const label = location?.name || location?.address1 || 'Delivery';
    if (draft.items.length && !location) issues.push('Choose an active delivery location for each unassigned order.');
    if (draft.items.length > 100) issues.push(`${label} has more than 100 products. Remove some products before submitting.`);
    const items = draft.items.map(item => {
      const product = catalog.get(item.product_id);
      if (!product) {
        issues.push(`${label} — ${item.name} is unavailable. Remove it before placing your order.`);
        return item;
      }
      pricesChanged ||= product.price_cents !== item.price_cents;
      return { ...item, name: product.name, price_cents: product.price_cents };
    });
    return { ...draft, items };
  });
  const allItems = current.flatMap(draft => draft.items);
  const stock = cartCustomerStockGroups(allItems, products);
  const used = new Map(stock.map(group => [group.balance.allocation_id, group.quantity]));
  const available = new Map<string, number>();
  for (const { customer_stock: balance } of products) {
    if (balance) available.set(balance.allocation_id, Math.min(available.get(balance.allocation_id) ?? Infinity, balance.available_quantity));
  }
  for (const { balance, quantity, productName } of stock) {
    const max = available.get(balance.allocation_id)!;
    if (quantity > max) {
      const names = current.filter(d => d.items.some(i => catalog.get(i.product_id)?.customer_stock?.allocation_id === balance.allocation_id))
        .map(d => byLocation.get(d.locationId)?.name || 'Unassigned');
      issues.push(`${productName} · ${names.join(', ')}. ${quantity} requested, ${max} available. Reduce by ${quantity - max}.`);
    }
  }
  const limit = (id: string, product: CartProductSnapshot) => {
    const stockId = product.customer_stock?.allocation_id;
    if (!stockId) return MAX_CART_ITEM_QUANTITY;
    const row = current.find(draft => draft.locationId === id)?.items.find(item => item.product_id === product.product_id);
    return Math.min(MAX_CART_ITEM_QUANTITY, Math.max(0, (available.get(stockId) ?? 0) - (used.get(stockId) ?? 0) + (row?.qty ?? 0)));
  };
  const { itemCount, subtotalCents } = summarizeCart(allItems);
  return { drafts: current, itemCount, subtotalCents, issues: [...new Set(issues)], pricesChanged, limit, stock };
}

export function checkoutGroups(drafts: LocationDraft[], locations: DeliveryLocation[]): CheckoutGroup[] {
  return drafts.filter(draft => draft.items.length).map(({ locationId, items, notes }) => {
    const location = locations.find(loc => loc.id === locationId);
    if (!location) throw new Error('Missing destination');
    const { id, name, address1, address2, city, state, zip } = location;
    return {
      location_id: id, notes: notes.trim(), address: { name, address1, address2, city, state, zip },
      items: items.map(({ product_id, qty, price_cents }) => ({ product_id, qty, price_cents })),
    };
  });
}

const addressFields = ['name', 'address1', 'address2', 'city', 'state', 'zip'] as const;

export function matchesLocationReceipt(cart: LocationCart, id: string, orders: CheckoutGroup[], frequency: string | null) {
  const pending = cart.pending;
  if (!pending || cart.submissionId !== id || frequency !== pending.frequency || orders.length !== pending.groups.length) return false;
  return pending.groups.every(group => {
    const order = orders.find(o => o.location_id === group.location_id);
    if (!order || order.items.length !== group.items.length) return false;
    if (group.notes !== order.notes || addressFields.some(key => (group.address[key] ?? '') !== (order.address[key] ?? ''))) return false;
    const lines = new Map(order.items.map(line => [line.product_id, line]));
    return group.items.every(item => {
      const saved = lines.get(item.product_id);
      return saved?.qty === item.qty && saved.price_cents === item.price_cents;
    });
  });
}
