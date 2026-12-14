import { createRoot } from 'react-dom/client';
import CheckoutForm from '@/components/checkout-form';
import OrderConfirmation from '@/components/order-confirmation';
import { ClearCart, readCartItems, saveCartItems } from '@/components/cart-client';
import { PortalRestockWorkspace } from '@/components/portal-restock-workspace';
import { OrderStatusBadge, OrderStatusTimeline } from '@/components/order-status';
import { OrderNotes } from '@/components/order-notes';
import { readCheckoutSubmission, resolveCheckoutSubmission } from '@/lib/checkout-submission';
import type { CartItem, CartProductSnapshot } from '@/lib/cart';
import { PortalMobileNav } from '@/components/portal-mobile-nav';
import '@/app/globals.css';
import '@/app/workspace.css';
import '@/app/brand.css';
import '@/app/portal-design.css';

declare global {
  interface Window {
    checkoutFixture: {
      cartStorageKey: string;
      otherCartStorageKey: string;
      calls: Record<string, string>[];
      completeOrder: (() => void) | null;
      setCartQuantity: (quantity: number) => void;
      setSharedQuantities: (ground: number, whole: number) => void;
      readCart: () => CartItem[];
      readSubmission: () => ReturnType<typeof readCheckoutSubmission>;
    };
  }
}

const cartStorageKey = 'sobrew-cart:fixture-customer';
const otherCartStorageKey = 'sobrew-cart:another-customer';
const orderId = '4a13baf3-1111-4111-8111-111111111111';
const query = new URLSearchParams(location.search);
const sharedStock = query.get('shared_stock') === '1';
const heldStock = query.get('held_stock') === '1' || sharedStock;
const product: CartProductSnapshot = { product_id: '22222222-2222-4222-8222-222222222222', name: sharedStock ? 'Custom 8-ounce bags - Ground' : heldStock ? 'Custom 8-ounce bags' : 'Meeting Coffee Medium Roast Ground - 5 lb', price_cents: heldStock ? 0 : 4000 };
if (heldStock) product.customer_stock = { allocation_id: 'batch', product_id: product.product_id, initial_quantity: 1000, available_quantity: Number(query.get('available') ?? (sharedStock ? 1000 : 900)), reserved_quantity: sharedStock ? 0 : 100, on_hand_quantity: 1000, shared_product_count: sharedStock ? 2 : 1 };
const wholeProduct: CartProductSnapshot = { ...product, product_id: '44444444-4444-4444-8444-444444444444', name: 'Custom 8-ounce bags - Whole Bean', customer_stock: product.customer_stock ? { ...product.customer_stock, product_id: '44444444-4444-4444-8444-444444444444' } : undefined };
const regularCatalog = [
  { product_id: 'broad', name: 'Broad Highway', description: 'Medium roast · 5 lb', price_cents: 4200 },
  { product_id: 'curious', name: 'Curious Phenomenon', description: 'Dark roast · 5 lb', price_cents: 4800 },
  { product_id: 'fourth', name: 'Fourth Dimension', description: 'Medium roast · 5 lb', price_cents: 4400 },
  { product_id: 'mental', name: 'Mental Twist', description: 'Light roast · 5 lb', price_cents: 4600 },
].map(row => ({ ...row, category: 'whole_bean', image_url: null }));
const regularOrder = [{ ...regularCatalog[0], qty: 2 }, { ...regularCatalog[1], qty: 1 }];
const fromGuide = !heldStock && (location.pathname === '/portal' || localStorage.getItem('regular-fixture') === '1');
if (fromGuide) localStorage.setItem('regular-fixture', '1');
const products = fromGuide ? regularCatalog : sharedStock ? [product, wholeProduct] : [product];
const items = sharedStock ? [{ ...product, qty: 100 }, { ...wholeProduct, qty: 50 }] : [{ ...product, qty: 4 }];
const shipping = {
  shipping_name: 'Augustine Recovery',
  shipping_address1: '123 Recovery Way',
  shipping_address2: null,
  shipping_city: 'St. Augustine',
  shipping_state: 'FL',
  shipping_zip: '32084',
};
const isConfirmation = location.pathname.startsWith('/portal/orders/');
const recurringStatus = query.get('recurring') === 'error' ? 'error' : query.get('recurring') === 'created' ? 'created' : 'none';

// Seed once so reloading a completed receipt never manufactures a fresh cart.
if (!localStorage.getItem('checkout-fixture-initialized')) {
  saveCartItems(cartStorageKey, fromGuide ? regularOrder : items);
  saveCartItems(otherCartStorageKey, [{ ...product, qty: 2 }]);
  localStorage.setItem('checkout-fixture-initialized', '1');
}

window.checkoutFixture = {
  cartStorageKey,
  otherCartStorageKey,
  calls: [],
  completeOrder: null,
  setCartQuantity(quantity) {
    saveCartItems(cartStorageKey, [{ ...product, qty: quantity }]);
    resolveCheckoutSubmission(localStorage, cartStorageKey, readCartItems(cartStorageKey));
  },
  setSharedQuantities(ground, whole) {
    saveCartItems(cartStorageKey, [{ ...product, qty: ground }, { ...wholeProduct, qty: whole }]);
    resolveCheckoutSubmission(localStorage, cartStorageKey, readCartItems(cartStorageKey));
  },
  readCart: () => readCartItems(cartStorageKey),
  readSubmission: () => readCheckoutSubmission(localStorage, cartStorageKey),
};

// React's delegated handler runs first. Record only submissions it permits, then
// prevent the browser's POST. No action URL, live API, or database is contacted.
document.addEventListener('submit', (event) => {
  if (!(event.target instanceof HTMLFormElement) || event.defaultPrevented) return;
  event.preventDefault();
  const data = Object.fromEntries(Array.from(new FormData(event.target).entries(), ([name, value]) => [name, String(value)]));
  window.checkoutFixture.calls.push(data);
  sessionStorage.setItem('checkout-fixture-accepted-posts', String(Number(sessionStorage.getItem('checkout-fixture-accepted-posts') || 0) + 1));
  window.checkoutFixture.completeOrder = () => {
    const params = new URLSearchParams({ submission_id: data.submission_id, toast: 'order_placed' });
    if (data.is_recurring === 'on') params.set('recurring', 'created');
    location.assign(`/portal/orders/${orderId}?${params}`);
  };
});

createRoot(document.getElementById('fixture-root')!).render(
  <div className="portal-shell">
    <header className="portal-header">
      <div className="portal-header-inner">
        <a href="/portal" className="portal-wordmark" aria-label="Sobrew Ordering · Restock">
          <img src="/sobrew-logo.png" alt="" width={64} height={64} />
          <span>Sobrew<small>Wholesale</small></span>
        </a>
        <PortalMobileNav storageKey={cartStorageKey} accountName={shipping.shipping_name} isAdmin={false}>
          <button type="button">Log out</button>
        </PortalMobileNav>
      </div>
    </header>
    <main className="portal-main">
      {isConfirmation ? (
        <div className="space-y-6">
          <ClearCart storageKey={cartStorageKey} submissionId={query.get('submission_id')} orderId={orderId} />
          <OrderConfirmation orderId={orderId} createdAt={fromGuide ? "2026-12-14T16:00:00Z" : "2026-09-30T15:59:00Z"} subtotalCents={fromGuide ? 13200 : 16000} itemCount={fromGuide ? 3 : 4} recurringStatus={recurringStatus} shipping={shipping} />
          <section id="order-summary" className="card">
            <div className="flex items-center justify-between gap-3"><h2 className="text-xl font-semibold text-slate-950">Order summary</h2><OrderStatusBadge status="New" /></div>
            <div className="mt-6"><OrderStatusTimeline status="New" /></div>
          </section>
          <OrderNotes notes={fromGuide ? 'Use the side entrance.' : 'Deliver to the receiving entrance.'} />
          <div className="card space-y-3">
            {(fromGuide ? regularOrder : items).map(item =>
              <div key={item.product_id} className="flex flex-col gap-2 border-b border-slate-100 pb-3 last:border-b-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
                <span>{item.name} × {item.qty}</span><strong>${(item.price_cents * item.qty / 100).toFixed(2)}</strong>
              </div>
            )}
          </div>
        </div>
      ) : fromGuide && location.pathname === '/portal' ? (
        <PortalRestockWorkspace cartStorageKey={cartStorageKey} centerName={shipping.shipping_name} products={regularCatalog}
          recentOrder={{ createdAtLabel: 'Dec 7', itemCount: 3, items: regularOrder, historicalSubtotalLabel: '$132.00', reorderSubtotalLabel: '$132.00', reorderTotalChanged: false, unavailableItemCount: 0 }}
          recurringSummary={{ activeCount: 1, nextDateLabel: 'Dec 21' }} />
      ) : heldStock && location.pathname === '/portal' ? (
        <PortalRestockWorkspace cartStorageKey={cartStorageKey} centerName="Momentum Recovery" products={products.map((entry) => ({ ...entry, category: 'ground', description: sharedStock ? 'Medium roast · your shared purchased batch' : 'Ground medium roast · your purchased batch', image_url: null }))} recentOrder={null} recurringSummary={{ activeCount: 0, nextDateLabel: null }} />
      ) : (
        <CheckoutForm
          actionUrl="/portal/checkout/submit"
          cartStorageKey={cartStorageKey}
          initialToast={query.get('toast') === 'checkout_error' ? 'checkout_error' : ''}
          locations={[{ id: '33333333-3333-4333-8333-333333333333', name: shipping.shipping_name, address1: shipping.shipping_address1, address2: null, city: shipping.shipping_city, state: shipping.shipping_state, zip: shipping.shipping_zip }]}
          products={products}
        />
      )}
    </main>
  </div>,
);
