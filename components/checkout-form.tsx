'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  CartCatalogSync,
  CheckoutCartField,
  CartTable,
  readCartItems,
  useCart,
  type CartProductSnapshot,
} from '@/components/cart-client';
import CheckoutSubmitButton from '@/components/checkout-submit-button';
import LocationCheckout from '@/components/location-checkout';
import { useHasLocationDraft } from '@/components/location-cart';
import { CustomerStockRefresh } from '@/components/customer-stock-refresh';
import { cartExceedsAvailableStock } from '@/lib/cart';
import { locationCartKey } from '@/lib/location-cart';
import { ArrowLeft, ArrowUpRight, Calendar, Check, MapPin, ReceiptText, RefreshCw } from 'lucide-react';
import { usd } from '@/lib/utils';
import { trackProductEvent } from '@/lib/analytics';
import { checkoutSubmitState } from '@/lib/checkout-submit-state';
import {
  checkoutCartFingerprint,
  readCheckoutSubmission,
  resolveCheckoutSubmission,
  submitCheckoutSubmission,
} from '@/lib/checkout-submission';
import {
  RECURRING_FREQUENCY_OPTIONS,
  formatNextRecurringOrderDate,
  isRecurringFrequency,
  type RecurringFrequency,
} from '@/lib/recurring';

export type CheckoutFormProps = {
  centerId?: string;
  rejected?: string;
  problemLocation?: string;
  conflict?: string;
  actionUrl: string;
  cartStorageKey: string;
  initialToast: '' | 'invalid_cart' | 'checkout_error' | 'location_required' | 'stock_unavailable';
  locations: CheckoutLocationOption[];
  products: CartProductSnapshot[];
};

type CheckoutLocationOption = {
  id: string;
  name: string | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
};

function locationAddressLines(location: CheckoutLocationOption) {
  const cityStateZip = [location.city, location.state, location.zip]
    .map((value) => value?.trim())
    .filter(Boolean)
    .join(', ');
  return [location.address1, location.address2, cityStateZip]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value));
}

function checkoutErrorMessage(initialToast: CheckoutFormProps['initialToast']) {
  if (initialToast === 'invalid_cart') return 'Your order changed. Review the items and try placing it again.';
  if (initialToast === 'checkout_error') return 'We couldn’t confirm your order yet. Your draft is saved. Try again to check its status without placing a second order.';
  if (initialToast === 'location_required') return 'Choose a delivery location before placing your order.';
  if (initialToast === 'stock_unavailable') return 'Your stored bag inventory changed. Your cart has been updated to the available quantity. Review it before placing your order again.';
  return '';
}

export default function CheckoutForm(props: CheckoutFormProps) {
  const hasDrafts = useHasLocationDraft(props.cartStorageKey, props.centerId);
  const { itemCount: singleItems } = useCart(props.cartStorageKey);
  const groupedKey = props.centerId && locationCartKey(props.cartStorageKey, props.centerId);
  const [editingKey, setEditingKey] = useState<string>();
  // Retain the review and its Undo control after removing the final draft,
  // even if the company now has only one active destination.
  useEffect(() => {
    if (hasDrafts) setEditingKey(groupedKey);
    else if (singleItems) setEditingKey(undefined);
  }, [groupedKey, hasDrafts, singleItems]);
  const [legacyRetry, setLegacyRetry] = useState(false);
  useEffect(() => {
    try {
      setLegacyRetry(readCheckoutSubmission(localStorage, props.cartStorageKey)?.status === 'submitted');
    } catch { /* The order form handles unavailable storage. */ }
  }, [props.cartStorageKey]);
  const editing = groupedKey === editingKey && !singleItems;
  if (props.centerId && (hasDrafts || editing || (props.locations.length > 1 && !legacyRetry))) {
    return <LocationCheckout {...props} centerId={props.centerId} />;
  }
  return <SingleCheckoutForm {...props} />;
}

function SingleCheckoutForm({ actionUrl, cartStorageKey, initialToast, locations, products }: CheckoutFormProps) {
  const router = useRouter();
  const [submissionId, setSubmissionId] = useState('');
  const [clientError, setClientError] = useState('');
  const [isRecurring, setIsRecurring] = useState(false);
  const [frequency, setFrequency] = useState<RecurringFrequency>('2_weeks');
  const [selectedLocationId, setSelectedLocationId] = useState(locations.length === 1 ? locations[0].id : '');
  const [notes, setNotes] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const { itemCount, items, subtotalCents } = useCart(cartStorageKey);
  const productMap = useMemo(() => new Map(products.map((product) => [product.product_id, product])), [products]);
  const containsCustomerStock = items.some((item) => Boolean(productMap.get(item.product_id)?.customer_stock));
  const onlyCustomerStock = items.length > 0 && items.every((item) => Boolean(productMap.get(item.product_id)?.customer_stock));
  const recurringEnabled = isRecurring && !containsCustomerStock;
  const cartFingerprint = checkoutCartFingerprint(items);
  const selectedLocation = locations.find((location) => location.id === selectedLocationId) ?? null;
  const { disabled: checkoutDisabled, disabledLabel } = checkoutSubmitState({
    hasSelectedLocation: Boolean(selectedLocation),
    itemCount,
    locationCount: locations.length,
    submissionId,
  });
  const reviewKey = `${cartStorageKey}:review`;
  const errorMessage = clientError || checkoutErrorMessage(initialToast);
  const nextRecurringDate = useMemo(
    () => recurringEnabled ? formatNextRecurringOrderDate(frequency, new Date()) : '',
    [frequency, recurringEnabled]
  );

  useEffect(() => {
    try {
      const submission = resolveCheckoutSubmission(localStorage, cartStorageKey, readCartItems(cartStorageKey));
      setSubmissionId(submission?.submissionId ?? '');
      setClientError('');
    } catch {
      setSubmissionId('');
      setClientError('Your browser couldn’t prepare checkout. Please reload this page before placing your order.');
    }
  }, [cartFingerprint, cartStorageKey]);

  // A temporary, per-tab draft keeps checkout details through address edits and retry.
  // A different cart submission must never inherit a previous recurring selection.
  useEffect(() => {
    if (!submissionId) return;
    try {
      const saved = JSON.parse(sessionStorage.getItem(reviewKey) || 'null');
      if (saved?.submissionId !== submissionId) return;
      if (typeof saved.notes === 'string') setNotes(saved.notes);
      if (locations.some((location) => location.id === saved.locationId)) setSelectedLocationId(saved.locationId);
      if (isRecurringFrequency(saved.frequency)) setFrequency(saved.frequency);
      setIsRecurring(saved.recurring === true);
      sessionStorage.removeItem(reviewKey);
    } catch {
      // Optional draft recovery must not prevent ordering.
    }
  }, [locations, reviewKey, submissionId]);

  const rememberReview = (id: string) => {
    try {
      sessionStorage.setItem(reviewKey, JSON.stringify({
        submissionId: id, notes, locationId: selectedLocationId, recurring: recurringEnabled, frequency,
      }));
    } catch {
      // The submission identity is managed independently in localStorage.
    }
  };

  useEffect(() => {
    const restoreCheckout = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      submittingRef.current = false;
      setIsSubmitting(false);
      try {
        const submission = readCheckoutSubmission(localStorage, cartStorageKey);
        if (submission?.status === 'completed') {
          router.replace(`/portal/orders/${submission.orderId}?toast=order_placed`);
        }
      } catch {
        // The regular preparation/submit path presents storage errors to the customer.
      }
    };
    window.addEventListener('pageshow', restoreCheckout);
    return () => window.removeEventListener('pageshow', restoreCheckout);
  }, [cartStorageKey, router]);

  useEffect(() => {
    trackProductEvent('portal_checkout_started', { available_locations: locations.length });
  }, [locations.length]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    if (checkoutDisabled || submittingRef.current) {
      event.preventDefault();
      return;
    }
    // A quantity may have been capped when the buyer clicked Place order.
    // Give them a chance to review that change before accepting a smaller order.
    const adjusted = event.currentTarget.querySelector<HTMLInputElement>('.quantity-stepper-input[aria-describedby]');
    if (adjusted) {
      event.preventDefault();
      adjusted.focus();
      return;
    }
    try {
      const currentItems = readCartItems(cartStorageKey);
      if (!currentItems.length) {
        event.preventDefault();
        const previous = readCheckoutSubmission(localStorage, cartStorageKey);
        router.replace(previous?.status === 'completed'
          ? `/portal/orders/${previous.orderId}?toast=order_placed`
          : '/portal/cart');
        return;
      }
      if (checkoutCartFingerprint(currentItems) !== cartFingerprint) {
        event.preventDefault();
        setClientError('Your cart changed in another tab. Review your updated cart before placing this order.');
        router.refresh();
        return;
      }
      if (cartExceedsAvailableStock(currentItems, products)) {
        event.preventDefault();
        setClientError('The combined quantity exceeds your shared bag inventory. Review the updated cart before placing this order.');
        router.refresh();
        return;
      }
      const submission = submitCheckoutSubmission(localStorage, cartStorageKey, currentItems);
      if (!submission || submission.status === 'completed') {
        event.preventDefault();
        if (submission?.orderId) router.replace(`/portal/orders/${submission.orderId}?toast=order_placed`);
        return;
      }
      // Native form posting reads the DOM immediately, before React flushes state updates.
      const field = event.currentTarget.elements.namedItem('submission_id') as HTMLInputElement;
      field.value = submission.submissionId;
      setSubmissionId(submission.submissionId);
      rememberReview(submission.submissionId);
    } catch {
      event.preventDefault();
      setClientError('Your browser couldn’t prepare checkout. Please reload this page before placing your order.');
      return;
    }
    submittingRef.current = true;
    setIsSubmitting(true);
  };

  const subtotal = usd(subtotalCents);
  // A stock change can invalidate multiple quantity fields at once. Let the
  // submission guard reject and reconcile that cart before native field checks.
  const needsStockReview = containsCustomerStock && cartExceedsAvailableStock(items, products);
  return (
    <form action={actionUrl} method="post" className="order-review" noValidate={needsStockReview} onSubmit={handleSubmit}>
      <CustomerStockRefresh
        cartStorageKey={cartStorageKey}
        products={products}
        enabled={!isSubmitting && products.some((product) => Boolean(product.customer_stock))}
      />
      <CartCatalogSync products={products} storageKey={cartStorageKey} />
      <CheckoutCartField storageKey={cartStorageKey} />
      <input type="hidden" name="submission_id" value={submissionId} />

      <header className="review-heading">
        <Link href="/portal" className="portal-text-link" onClick={() => rememberReview(submissionId)}><ArrowLeft size={18} aria-hidden="true" /> Continue shopping</Link>
        <h1 className="portal-title">Review order</h1>
      </header>
      {errorMessage ? <div className="checkout-critical-alert" role="alert">{errorMessage}</div> : null}

      <div className="review-grid">
        <div className="review-left" inert={isSubmitting}>
          <CartTable storageKey={cartStorageKey} products={products} />
          {itemCount > 0 ? (
            <>
              <section className="review-location" aria-labelledby="checkout-delivery-heading">
                <div className="review-section-heading">
                  <h2 id="checkout-delivery-heading"><MapPin aria-hidden="true" size={23} /> Delivery location</h2>
                  <Link
                    className="portal-text-link"
                    href="/portal/settings#delivery-locations"
                    onClick={() => rememberReview(submissionId)}
                  >
                    {locations.length ? 'Manage locations' : 'Add location'} <ArrowUpRight size={16} aria-hidden="true" />
                  </Link>
                </div>
                {locations.length ? (
                  <div className="review-address">
                    {locations.length > 1 ? (
                      <select
                        name="center_location_id"
                        aria-label="Delivery location"
                        required
                        value={selectedLocationId}
                        onChange={(event) => setSelectedLocationId(event.target.value)}
                      >
                        <option value="" disabled>Choose a location</option>
                        {locations.map((location) => (
                          <option key={location.id} value={location.id}>{location.name || 'Delivery location'}</option>
                        ))}
                      </select>
                    ) : (
                      <>
                        <input type="hidden" name="center_location_id" value={selectedLocationId} />
                        <strong>{selectedLocation?.name || 'Delivery location'}</strong>
                      </>
                    )}
                    {selectedLocation ? (
                      <address>{locationAddressLines(selectedLocation).join(', ')}</address>
                    ) : <p>Choose a location to review its delivery address.</p>}
                  </div>
                ) : <p>No saved locations. You can add a delivery address to your account.</p>}
              </section>
              <div className="review-notes">
                <label htmlFor="checkout-notes">Order notes <span>(optional)</span></label>
                <textarea
                  id="checkout-notes"
                  name="notes"
                  rows={2}
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  placeholder="Delivery notes or special handling"
                />
              </div>
            </>
          ) : null}
        </div>

        {itemCount > 0 ? (
          <section className="review-summary" aria-labelledby="review-summary-heading">
            <h2 id="review-summary-heading">Order summary</h2>
            <div className="review-schedule" inert={isSubmitting}>
              <div className="review-type">
                <button type="button" onClick={() => setIsRecurring(false)} aria-pressed={!recurringEnabled}>
                  {!recurringEnabled ? <Check size={22} aria-hidden="true" /> : null} One-time
                </button>
                <label className="review-recurring">
                  <input
                    aria-label="Make this order recurring"
                    checked={recurringEnabled}
                    disabled={containsCustomerStock}
                    name="is_recurring"
                    type="checkbox"
                    onChange={(event) => setIsRecurring(event.target.checked)}
                  />
                  <RefreshCw size={19} aria-hidden="true" />
                  <span className="review-desktop-repeat">Recurring</span>
                  <span className="review-mobile-repeat">Repeat this order</span>
                  <span aria-hidden="true" className="review-switch" />
                </label>
              </div>
              {recurringEnabled ? (
                <div className="review-frequency">
                  <label htmlFor="checkout-recurring-frequency">Repeat this order</label>
                  <select
                    id="checkout-recurring-frequency"
                    name="recurring_frequency"
                    value={frequency}
                    onChange={(event) => setFrequency(event.target.value as RecurringFrequency)}
                  >
                    {RECURRING_FREQUENCY_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                  <p>Next automatic order <strong>{nextRecurringDate}</strong></p>
                </div>
              ) : containsCustomerStock ? (
                <p>Your purchased bags have a fixed remaining quantity. Recurring orders are unavailable for this cart.</p>
              ) : <p className="review-once"><Calendar aria-hidden="true" size={19} /> This order won’t repeat.</p>}
            </div>
            <div className="review-totals">
              <p>{itemCount} item{itemCount === 1 ? '' : 's'} <span>{subtotal}</span></p>
              <div aria-live="polite">Subtotal <strong>{subtotal}</strong></div>
              <div className="review-invoice">
                <ReceiptText aria-hidden="true" size={25} />
                <p>{onlyCustomerStock
                  ? 'This delivery is included in your purchased batch. Sobrew covers boxes and shipping. No additional invoice will be sent.'
                  : 'No payment due now. We’ll send an invoice or receipt when we process your order.'}</p>
              </div>
              <CheckoutSubmitButton disabled={checkoutDisabled} disabledLabel={disabledLabel} pending={isSubmitting} />
              {isSubmitting ? (
                <p className="review-pending" role="status">
                  Sending your order… Please keep this page open. We’ll show your confirmation next.
                </p>
              ) : null}
            </div>
          </section>
        ) : null}
      </div>
    </form>
  );
}
