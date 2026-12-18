'use client';

import { ProductThumbnail } from '@/components/product-thumbnail';
import Link from 'next/link';
import { Minus, Plus, Trash2 } from 'lucide-react';
import { usd } from '@/lib/utils';
import { productCategoryLabel } from '@/lib/product-categories';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import StatusToast from '@/components/status-toast';
import { CustomerStockSummary } from '@/components/customer-stock-summary';
import { trackProductEvent } from '@/lib/analytics';
import {
  LEGACY_CART_STORAGE_KEY,
  applyReorderItems,
  cartProductQuantityLimit,
  cartCustomerStockGroups,
  reconcileCartItems,
  normalizeCartItems,
  setCartItemQuantity,
  type CartItem,
  type CartProductSnapshot,
  type ReorderMode,
} from '@/lib/cart';
import { createCartStore, EMPTY_CART_SNAPSHOT } from '@/lib/cart-store';
import {
  acknowledgeCheckoutSubmission,
  checkoutCartFingerprint,
  resetCheckoutSubmission,
} from '@/lib/checkout-submission';

export type Item = CartItem;
export type { CartProductSnapshot, ReorderMode } from '@/lib/cart';

export const CART_UPDATED_EVENT = 'sobrew-cart-updated';

type CartUpdateDetail = {
  storageKey: string;
};

const cartStores = new Map<string, ReturnType<typeof createCartStore>>();
const serverCartStore = createCartStore({ readItems: () => [], subscribeToUpdates: () => () => undefined });

function dispatchCartUpdate(storageKey: string) {
  window.dispatchEvent(new CustomEvent<CartUpdateDetail>(CART_UPDATED_EVENT, { detail: { storageKey } }));
}

export function readCartItems(storageKey: string): Item[] {
  if (typeof window === 'undefined') return [];

  try {
    localStorage.removeItem(LEGACY_CART_STORAGE_KEY);
    return normalizeCartItems(JSON.parse(localStorage.getItem(storageKey) ?? '[]'));
  } catch {
    return [];
  }
}

export function saveCartItems(storageKey: string, next: Item[]) {
  const normalized = normalizeCartItems(next);
  const changed = checkoutCartFingerprint(readCartItems(storageKey)) !== checkoutCartFingerprint(normalized);
  localStorage.removeItem(LEGACY_CART_STORAGE_KEY);
  localStorage.setItem(storageKey, JSON.stringify(normalized));
  if (changed) resetCheckoutSubmission(localStorage, storageKey);
  dispatchCartUpdate(storageKey);
}

export function clearCartItems(storageKey: string, preserveSubmission = false) {
  localStorage.removeItem(storageKey);
  localStorage.removeItem(LEGACY_CART_STORAGE_KEY);
  if (!preserveSubmission) resetCheckoutSubmission(localStorage, storageKey);
  dispatchCartUpdate(storageKey);
}

function getCartStore(storageKey: string) {
  if (typeof window === 'undefined') return serverCartStore;
  const existing = cartStores.get(storageKey);
  if (existing) return existing;

  const store = createCartStore({
    readItems: () => readCartItems(storageKey),
    subscribeToUpdates: (refresh) => connectCartStore(storageKey, refresh),
  });
  cartStores.set(storageKey, store);
  return store;
}

function connectCartStore(storageKey: string, refresh: () => void) {
  const syncItems = (event: Event) => {
    if (event instanceof CustomEvent) {
      const detail = event.detail as CartUpdateDetail | undefined;
      if (detail?.storageKey && detail.storageKey !== storageKey) return;
    }
    if (event instanceof StorageEvent && event.key && event.key !== storageKey && event.key !== LEGACY_CART_STORAGE_KEY) {
      return;
    }

    refresh();
  };

  window.addEventListener(CART_UPDATED_EVENT, syncItems);
  window.addEventListener('storage', syncItems);
  window.addEventListener('pageshow', syncItems);
  return () => {
    window.removeEventListener(CART_UPDATED_EVENT, syncItems);
    window.removeEventListener('storage', syncItems);
    window.removeEventListener('pageshow', syncItems);
  };
}

function getServerCartSnapshot() {
  return EMPTY_CART_SNAPSHOT;
}

function useCartQuantity(storageKey: string, productId: string) {
  const store = getCartStore(storageKey);
  const subscribe = useCallback((listener: () => void) => store.subscribeQuantity(productId, listener), [productId, store]);
  const getSnapshot = useCallback(() => store.getQuantity(productId), [productId, store]);
  return useSyncExternalStore(subscribe, getSnapshot, () => 0);
}

function useSetCartQuantity(storageKey: string, products?: CartProductSnapshot[]) {
  return useCallback((product: CartProductSnapshot, quantity: number) => {
    saveCartItems(storageKey, setCartItemQuantity(readCartItems(storageKey), product, quantity, products));
  }, [storageKey, products]);
}

export function useCart(storageKey: string, products?: CartProductSnapshot[]) {
  const store = getCartStore(storageKey);
  const { items, itemCount, subtotalCents } = useSyncExternalStore(store.subscribe, store.getSnapshot, getServerCartSnapshot);
  const setQuantity = useSetCartQuantity(storageKey, products);

  const addReorderItems = useCallback((incoming: Item[], mode: ReorderMode) => {
    // Reorder is an explicit new order intent, even when its quantities match the old cart.
    resetCheckoutSubmission(localStorage, storageKey);
    saveCartItems(storageKey, applyReorderItems(readCartItems(storageKey), incoming, mode, products));
  }, [storageKey, products]);

  const clear = useCallback(() => clearCartItems(storageKey), [storageKey]);

  return {
    addReorderItems,
    clear,
    itemCount,
    items,
    setQuantity,
    subtotalCents,
  };
}

export function CartCatalogSync({ products, storageKey }: { products: CartProductSnapshot[]; storageKey: string }) {
  const [syncMessage, setSyncMessage] = useState('');
  const productSignature = useMemo(
    () => products.map((product) => `${product.product_id}:${product.price_cents}:${product.name}:${product.customer_stock?.allocation_id ?? ''}:${cartProductQuantityLimit(product)}`).join('|'),
    [products]
  );

  useEffect(() => {
    const current = readCartItems(storageKey);
    if (!current.length) return;

    const reconciled = reconcileCartItems(current, products);
    if (!reconciled.changed) return;

    saveCartItems(storageKey, reconciled.items);
    setSyncMessage(
      reconciled.removedCount > 0
        ? 'Your cart was updated to remove unavailable products and refresh current pricing.'
        : 'Your cart was updated to match current pricing and available quantities.'
    );
  }, [productSignature, products, storageKey]);

  return syncMessage ? <StatusToast message={syncMessage} tone="success" /> : null;
}

export function CatalogQuantityControl({
  compact = false,
  product,
  products,
  storageKey,
}: {
  compact?: boolean;
  product: CartProductSnapshot;
  products?: CartProductSnapshot[];
  storageKey: string;
}) {
  const qty = useCartQuantity(storageKey, product.product_id);
  const setQuantity = useSetCartQuantity(storageKey, products);
  const [announcement, setAnnouncement] = useState('');
  const store = getCartStore(storageKey);
  const getLimit = useCallback(() => cartProductQuantityLimit(product, store.getSnapshot().items, products), [product, products, store]);
  const getServerLimit = useCallback(() => cartProductQuantityLimit(product), [product]);
  const quantityLimit = useSyncExternalStore(store.subscribe, getLimit, getServerLimit);

  const updateQuantity = (nextQty: number) => {
    setQuantity(product, nextQty);
    const normalizedQty = Math.min(quantityLimit, Math.max(0, Math.trunc(nextQty)));
    if (normalizedQty > qty) {
      trackProductEvent('portal_item_added', {
        quantity: normalizedQty - qty,
        source: 'catalog',
      });
    }
    setAnnouncement(
      normalizedQty > 0
        ? `${product.name} quantity is now ${normalizedQty}.`
        : `${product.name} removed from your order.`
    );
  };

  if (qty === 0) {
    return (
      <div className={compact ? 'catalog-row-control' : 'catalog-card-actions'}>
        <span className="sr-only" aria-live="polite">{announcement}</span>
        <button
          className="btn-primary catalog-add-button"
          type="button"
          disabled={quantityLimit === 0}
          onClick={() => updateQuantity(1)}
        >
          {quantityLimit > 0 ? <Plus size={18} aria-hidden="true" /> : null}
          {quantityLimit === 0 ? 'Fully allocated' : 'Add'}
          <span className="sr-only"> {product.name} to order</span>
        </button>
      </div>
    );
  }

  return (
    <div className={compact ? 'catalog-row-control' : 'catalog-card-actions'}>
      <span className="sr-only" aria-live="polite">{announcement}</span>
      <QuantityStepper
        item={{ ...product, qty }}
        quantityLimit={quantityLimit}
        onChange={updateQuantity}
      />
    </div>
  );
}

export function ReorderButton({
  className = 'btn-secondary w-full sm:w-auto',
  items,
  label = 'Reorder & review',
  products,
  storageKey,
}: {
  className?: string;
  items: Item[];
  products?: CartProductSnapshot[];
  label?: string;
  storageKey: string;
}) {
  const router = useRouter();
  const { addReorderItems, itemCount } = useCart(storageKey, products);
  const reorderItems = products ? reconcileCartItems(items, products).items : items;
  const [dialogOpen, setDialogOpen] = useState(false);
  const [isReordering, setIsReordering] = useState(false);
  const reorderingRef = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const replaceButtonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLElement>(null);

  const closeDialog = useCallback(() => {
    setDialogOpen(false);
    window.setTimeout(() => triggerRef.current?.focus(), 0);
  }, []);

  useEffect(() => {
    if (!dialogOpen) return;
    replaceButtonRef.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeDialog();
      if (event.key !== 'Tab') return;

      const focusable = [...(dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
      ) ?? [])];
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || !dialogRef.current?.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !dialogRef.current?.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [closeDialog, dialogOpen]);

  const finishReorder = (mode: ReorderMode) => {
    if (reorderingRef.current) return;
    reorderingRef.current = true;
    setIsReordering(true);
    addReorderItems(reorderItems, mode);
    trackProductEvent('portal_reorder_added', {
      item_count: items.length,
      quantity: items.reduce((sum, item) => sum + item.qty, 0),
      mode,
    });
    setDialogOpen(false);
    router.push('/portal/cart');
  };

  const startReorder = () => {
    if (itemCount > 0) {
      setDialogOpen(true);
      return;
    }
    finishReorder('replace');
  };

  return (
    <>
      <button
        ref={triggerRef}
        aria-expanded={dialogOpen || undefined}
        aria-haspopup="dialog"
        className={className}
        type="button"
        disabled={!reorderItems.length || isReordering}
        onClick={startReorder}
      >
        {isReordering ? 'Opening cart...' : label}
      </button>
      {dialogOpen ? (
        <div className="reorder-dialog-backdrop" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget) closeDialog();
        }}>
          <section
            ref={dialogRef}
            aria-describedby="reorder-dialog-description"
            aria-labelledby="reorder-dialog-title"
            aria-modal="true"
            className="reorder-dialog"
            role="dialog"
          >
            <span className="eyebrow">Current order found</span>
            <h2 id="reorder-dialog-title" className="mt-4 text-xl font-semibold tracking-tight text-slate-950">How should we add this order?</h2>
            <p id="reorder-dialog-description" className="mt-2 text-sm leading-6 text-slate-600">
              Replace starts fresh with this previous order. Merge adds these items to what is already in your cart.
            </p>
            <div className="mt-5 grid gap-2 sm:grid-cols-2">
              <button ref={replaceButtonRef} className="btn-primary" type="button" disabled={isReordering} onClick={() => finishReorder('replace')}>
                {isReordering ? 'Opening cart...' : 'Replace & review'}
              </button>
              <button className="btn-secondary" type="button" disabled={isReordering} onClick={() => finishReorder('merge')}>
                {isReordering ? 'Opening cart...' : 'Merge & review'}
              </button>
            </div>
            <button className="mt-3 w-full px-4 py-2 text-sm font-semibold text-slate-600 hover:text-slate-950 disabled:cursor-not-allowed disabled:opacity-60" type="button" disabled={isReordering} onClick={closeDialog}>
              Cancel
            </button>
          </section>
        </div>
      ) : null}
    </>
  );
}

export function QuantityStepper({
  item,
  onChange,
  quantityLimit,
  contextLabel,
  requireCorrection = false,
}: {
  item: Item;
  onChange: (quantity: number) => void;
  quantityLimit: number;
  contextLabel?: string;
  requireCorrection?: boolean;
}) {
  const [draftQuantity, setDraftQuantity] = useState(String(item.qty));
  const [notice, setNotice] = useState('');
  const noticeId = useId();
  const context = contextLabel ? ' · ' + contextLabel : '';
  const cancelCommitRef = useRef(false);

  useEffect(() => {
    setDraftQuantity(String(item.qty));
  }, [item.qty]);

  const commitDraft = (input: HTMLInputElement) => {
    if (cancelCommitRef.current) {
      cancelCommitRef.current = false;
      return;
    }
    const parsedQuantity = Number(draftQuantity);
    if (!input.validity.valid) {
      const limit = parsedQuantity > quantityLimit;
      const range = limit ? `Maximum quantity is ${quantityLimit}.` : 'Enter a whole number of 1 or more.';
      // Never submit a different amount while a grouped checkout is being edited.
      if (requireCorrection) {
        setNotice(range);
        return;
      }
      setNotice(limit ? `Quantity limited to ${quantityLimit}.` : `Kept ${item.qty}. ${range}`);
      if (!limit) {
        setDraftQuantity(String(item.qty));
        return;
      }
    } else {
      setNotice('');
    }
    const nextQuantity = Math.min(quantityLimit, Math.max(1, Math.trunc(parsedQuantity)));
    setDraftQuantity(String(nextQuantity));
    if (nextQuantity !== item.qty) onChange(nextQuantity);
  };

  return (
    <div className="quantity-stepper" role="group" aria-label={`${item.name} quantity in order${context}`}>
      <button
        aria-label={`Decrease ${item.name} quantity${context}`}
        className="quantity-stepper-button"
        type="button"
        onClick={() => { setNotice(''); onChange(item.qty - 1); }}
      >
        <Minus size={18} aria-hidden="true" />
      </button>
      <input
        aria-label={`Quantity for ${item.name}${context}`}
        aria-describedby={notice ? noticeId : undefined}
        className="quantity-stepper-input"
        inputMode="numeric"
        max={quantityLimit}
        min={1}
        step={1}
        required
        type="number"
        value={draftQuantity}
        onFocus={(event) => event.currentTarget.select()}
        onBlur={event => commitDraft(event.currentTarget)}
        onChange={(event) => { setNotice(''); setDraftQuantity(event.target.value); }}
        onKeyDown={(event) => {
          // Enter commits the edit. Only the explicit Place order action submits checkout.
          if (event.key === 'Enter' || event.key === 'Escape') {
            event.preventDefault();
            if (event.key === 'Escape') {
              cancelCommitRef.current = true;
              setNotice('');
              setDraftQuantity(String(item.qty));
            }
            event.currentTarget.blur();
          }
        }}
      />
      <button
        aria-label={`Increase ${item.name} quantity${context}`}
        className="quantity-stepper-button is-positive"
        type="button"
        disabled={item.qty >= quantityLimit}
        onClick={() => { setNotice(''); onChange(item.qty + 1); }}
      >
        <Plus size={18} aria-hidden="true" />
      </button>
      {notice && <span id={noticeId} className="quantity-notice" role="alert">{notice}</span>}
    </div>
  );
}

export function CartTable({ storageKey, products = [] }: { storageKey: string; products?: CartProductSnapshot[] }) {
  const { clear, itemCount, items, setQuantity } = useCart(storageKey, products);
  const [clearedItems, setClearedItems] = useState<Item[] | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const productMap = useMemo(() => new Map(products.map((product) => [product.product_id, product])), [products]);

  const updateQuantity = (item: Item, quantity: number) => {
    setClearedItems(null);
    const product = productMap.get(item.product_id) ?? item;
    const normalizedQuantity = Math.min(quantity, cartProductQuantityLimit(product, items, products));
    setQuantity(product, normalizedQuantity);
    setAnnouncement(
      normalizedQuantity > 0
        ? `${item.name} quantity is now ${normalizedQuantity}.`
        : `${item.name} removed from your order.`
    );
  };

  const clearOrder = () => {
    setClearedItems(items);
    clear();
    setAnnouncement('Order cleared. Use Undo to restore it.');
  };

  const undoClear = () => {
    if (!clearedItems) return;
    const restored = products.length ? reconcileCartItems(clearedItems, products).items : clearedItems;
    saveCartItems(storageKey, restored);
    setClearedItems(null);
    setAnnouncement('Your order was restored with currently available quantities.');
  };

  return (
    <div className="cart-review space-y-4">
      <p className="sr-only" aria-live="polite">{announcement}</p>
      {clearedItems ? (
        <div className="cart-undo" role="status">
          <span>Your order was cleared.</span>
          <button className="cart-undo-button" type="button" onClick={undoClear}>Undo</button>
        </div>
      ) : null}
      {!items.length ? (
        <div className="empty-state text-center">
          <p className="text-lg font-semibold text-slate-950">Your order is empty.</p>
          <p className="mt-2 text-sm text-slate-500">Add products from Restock to build your next delivery.</p>
          <Link href="/portal" className="btn-secondary mt-4 inline-flex">Browse products</Link>
        </div>
      ) : (
        <>
          <div className="review-section-heading">
            <h2>Items <span className="review-count">{itemCount}</span></h2>
            <button className="portal-text-link" type="button" onClick={clearOrder}>Clear cart</button>
          </div>
          <div className="review-items">
            {items.map((item) => {
              const product: CartProductSnapshot = productMap.get(item.product_id) ?? item;
              return (
                <article key={item.product_id} className="cart-review-row">
                  <ProductThumbnail className="guide-photo" src={product.image_url} name={item.name} category={product.category} width={88} height={88} sizes="(max-width: 640px) 52px, 88px" />
                  <div className="review-item-copy">
                    <h3>{item.name}</h3>
                    {product.category ? <p>{productCategoryLabel(product.category)}</p> : null}
                    <p>{usd(item.price_cents)} each</p>
                  </div>
                  <QuantityStepper
                    item={item}
                    quantityLimit={cartProductQuantityLimit(product, items, products)}
                    onChange={(quantity) => updateQuantity(item, quantity)}
                  />
                  <strong className="review-line-total">{usd(item.qty * item.price_cents)}</strong>
                  <button className="review-remove" type="button" aria-label={`Remove ${item.name}`} onClick={() => updateQuantity(item, 0)}>
                    <Trash2 size={19} aria-hidden="true" />
                  </button>
                </article>
              );
            })}
          </div>
          {cartCustomerStockGroups(items, products).map(({ balance, quantity, productName }) => (
            <CustomerStockSummary key={balance.allocation_id} balance={balance} productName={productName} requestedQuantity={quantity} />
          ))}
        </>
      )}
    </div>
  );
}

export function CheckoutCartField({ storageKey }: { storageKey: string }) {
  const { items } = useCart(storageKey);
  return <input type="hidden" name="cart_json" value={JSON.stringify(items)} />;
}

export function ClearCart({ storageKey, submissionId, orderId }: { storageKey: string; submissionId: string | null; orderId: string }) {
  useEffect(() => {
    try {
      const shouldClear = acknowledgeCheckoutSubmission(localStorage, storageKey, {
        submissionId,
        orderId,
        items: readCartItems(storageKey),
      });
      if (shouldClear) {
        clearCartItems(storageKey, true);
        sessionStorage.removeItem(`${storageKey}:review`);
      }
    } catch {
      // A receipt must never erase an unrelated draft or break the confirmed order page.
    }
  }, [orderId, storageKey, submissionId]);
  return null;
}
