'use client';

import Link from 'next/link';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ChevronDown, MapPin, ReceiptText, Trash2 } from 'lucide-react';
import { QuantityStepper } from '@/components/cart-client';
import type { CheckoutFormProps } from '@/components/checkout-form';
import { CustomerStockRefresh } from '@/components/customer-stock-refresh';
import { useLocationCart } from '@/components/location-cart';
import { normalizeCartItems, summarizeCart } from '@/lib/cart';
import { locationAddress, locationCartKey, normalizeDrafts, type LocationCart, type LocationDraft } from '@/lib/location-cart';
import { RECURRING_FREQUENCY_OPTIONS, formatNextRecurringOrderDate, type RecurringFrequency } from '@/lib/recurring';
import { usd } from '@/lib/utils';
import '@/app/location-checkout.css';

const notices = {
  invalid_cart: 'Some products or prices changed. Review your orders before submitting again.',
  location_required: 'A delivery address changed or is no longer available. Check the destination before continuing.',
  stock_unavailable: 'Your shared inventory changed. Check available quantities across all locations.',
  checkout_error: 'We couldn’t place your orders. Your drafts are saved. Please try again.',
  '': '',
};

type ReviewUndo = Pick<LocationCart, 'drafts' | 'activeId' | 'schedule'> & {
  expected: string;
  row: number;
  locationId: string;
  message: string;
};

const rowId = (locationId: string) => 'delivery-' + (locationId || 'unassigned');

// Expand a new issue without collapsing the row under the buyer's cursor
// when their edit resolves the problem.
function expandOnAttach(row: HTMLDetailsElement | null) {
  if (row) row.open = true;
}

function openOrder(locationId: string) {
  const row = document.getElementById(rowId(locationId));
  if (!(row instanceof HTMLDetailsElement)) return;
  row.open = true;
  const header = row.querySelector('summary');
  header?.focus({ preventScroll: true });
  header?.scrollIntoView({ block: 'start' });
}

export default function LocationCheckout({
  actionUrl, cartStorageKey, centerId, locations, products, initialToast, rejected, problemLocation, conflict,
}: CheckoutFormProps & { centerId: string }) {
  const cart = useLocationCart({ storageKey: cartStorageKey, centerId, locations, products, rejected });
  const [undo, setUndo] = useState<ReviewUndo | null>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef<string | null>(null);
  const { schedule, setSchedule } = cart;
  const [sending, setSending] = useState(false);
  const posting = useRef(false);
  const groups = cart.drafts.filter(group => group.items.length);
  const n = groups.length;
  const catalog = new Map(products.map(product => [product.product_id, product]));
  const emptyLocations = locations.filter(location => !groups.some(draft => draft.locationId === location.id));
  const onlyStock = n > 0 && groups.every(group => group.items.every(item => catalog.get(item.product_id)?.customer_stock));
  const canRepeat = n === 1 && !cart.stock.length && locations.some(loc => loc.id === groups[0].locationId);
  const confirmOnce = !!schedule && !cart.pending && !canRepeat;
  const frequency = cart.pending ? cart.snapshot?.frequency : canRepeat && schedule?.locationId === groups[0].locationId ? schedule.frequency : null;
  const conflictId = conflict && conflict === cart.submissionId ? conflict : null;
  const blocked = !cart.ready || !n || sending || !!conflictId || confirmOnce || cart.issues.length > 0;
  const problem = locations.find(location => location.id === problemLocation);
  const issuesByLocation = new Map<string, string>();
  if (!cart.pending) {
    for (const { locationId, items } of groups) {
      if (!locations.some(location => location.id === locationId)) {
        issuesByLocation.set(locationId, 'Choose a delivery location.');
      } else if (items.length > 100) {
        issuesByLocation.set(locationId, 'Reduce this order to 100 products or fewer.');
      } else if (items.some(item => !catalog.has(item.product_id))) {
        issuesByLocation.set(locationId, 'Remove unavailable products.');
      } else if (items.some(item => item.qty > cart.limit(locationId, catalog.get(item.product_id)!))) {
        issuesByLocation.set(locationId, 'Reduce shared stock quantities here or in another order.');
      }
    }
  }
  const firstIssue = groups.find(group => issuesByLocation.has(group.locationId));
  const firstIssueLocation = locations.find(location => location.id === firstIssue?.locationId);
  const canUndo = undo && !cart.pending && undo.expected === JSON.stringify([cart.drafts, schedule]);
  const returnKey = locationCartKey(cartStorageKey, centerId) + ':returnToOrder';
  const openedReview = useRef('');

  useLayoutEffect(() => {
    if (!cart.ready || openedReview.current === returnKey) return;
    openedReview.current = returnKey;
    try {
      const id = sessionStorage.getItem(returnKey);
      if (!id) return;
      sessionStorage.removeItem(returnKey);
      if (!initialToast && !cart.pending && !firstIssue && cart.activeId === id) openOrder(id);
    } catch { /* Opening review at the top is safe when tab storage is unavailable. */ }
  }, [cart.ready, cart.activeId, cart.pending, firstIssue, initialToast, returnKey]);

  useLayoutEffect(() => {
    if (restoreFocus.current !== null) {
      openOrder(restoreFocus.current);
      restoreFocus.current = null;
    } else if (undo) {
      undoButton.current?.focus({ preventScroll: true });
      undoButton.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [undo]);

  useEffect(() => {
    const returned = () => { posting.current = false; setSending(false); };
    window.addEventListener('pageshow', returned);
    return () => window.removeEventListener('pageshow', returned);
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    const invalid = event.currentTarget.querySelector<HTMLInputElement>('.quantity-stepper-input:invalid');
    if (invalid) {
      event.preventDefault();
      const order = invalid.closest('details');
      if (order) order.open = true;
      invalid.focus();
      invalid.reportValidity();
      return;
    }
    if (blocked || posting.current) { event.preventDefault(); return; }
    const request = cart.submit(frequency ?? null);
    if (!request) { event.preventDefault(); return; }
    posting.current = true;
    // Write native fields synchronously. A retry always sends the exact frozen payload.
    const set = (name: string, value: string) => {
      (event.currentTarget.elements.namedItem(name) as HTMLInputElement).value = value;
    };
    set('submission_id', request.id);
    set('groups_json', JSON.stringify(request.groups));
    set('is_recurring', request.frequency ? 'on' : '');
    set('recurring_frequency', request.frequency ?? '');
    setSending(true);
  }

  // Only offer to restore the pre-edit carts while the result still matches.
  // A later quantity change or another tab's work must never be overwritten.
  function changeWithUndo(group: LocationDraft, next: LocationDraft[], message: string, activeId = cart.activeId) {
    const drafts = normalizeDrafts(next);
    const nextSchedule = drafts.some(d => d.locationId === schedule?.locationId && d.items.length) ? schedule : undefined;
    if (cart.replaceDrafts(drafts, activeId)) {
      setUndo({
        message, locationId: group.locationId, row: groups.indexOf(group),
        drafts: cart.drafts, activeId: cart.activeId, schedule,
        expected: JSON.stringify([drafts, nextSchedule]),
      });
    }
  }

  function move(group: LocationDraft, targetId: string) {
    const target = cart.drafts.find(d => d.locationId === targetId);
    const location = locations.find(loc => loc.id === targetId);
    if (!location) return;
    const items = normalizeCartItems([...(target?.items ?? []), ...group.items]);
    const notes = [target?.notes, group.notes].filter(Boolean).join('\n');
    const next = cart.drafts.filter(d => !target || d !== group)
      .map(d => d === (target ?? group) ? { locationId: targetId, items, notes } : d);
    const name = location.name || location.address1 || 'the selected location';
    changeWithUndo(group, next, target?.items.length ? `Merged with ${name}.` : `Assigned to ${name}.`, targetId);
  }

  const edit = (group: LocationDraft) => {
    const id = group.locationId;
    const snapshot = cart.snapshot?.groups.find(entry => entry.location_id === id);
    const destination = snapshot?.address ?? locations.find(location => location.id === id);
    const label = destination?.name || destination?.address1 || 'Unassigned order';
    const issue = issuesByLocation.get(id);
    const { subtotalCents, itemCount } = summarizeCart(group.items);
    const preview = group.items.length > 2
      ? `${itemCount} items across ${group.items.length} products`
      : group.items.map(item => `${item.qty} × ${item.name}`).join(', ');
    return (
      <details className="location-review-order" key={id} id={rowId(id)}
        ref={n === 1 || issue || problemLocation === id ? expandOnAttach : undefined}>
        <summary>
          <span>
            <strong>{label}</strong>
            {destination && <span>{locationAddress(destination)}</span>}
            <span className="location-review-lines">{preview}</span>
            {group.notes && <span className="location-review-note">Notes · {group.notes.length > 100 ? group.notes.slice(0, 100) + '…' : group.notes}</span>}
            {issue && <span className="location-review-problem">{issue}</span>}
          </span>
          <strong>{usd(subtotalCents)}</strong><ChevronDown size={20} aria-hidden />
        </summary>
        <div className="location-review-body">
          {!destination && !cart.pending && (locations.length ? (
            <label className="review-address">Delivery location
              <select value="" onChange={event => move(group, event.target.value)}>
                <option value="" disabled>Choose a location</option>
                {locations.map(loc => {
                  const existing = cart.drafts.find(d => d.locationId === loc.id);
                  const wouldOverflow = existing && ([existing.notes, group.notes].filter(Boolean).join('\n').length > 5000
                    || existing.items.some(i => i.qty + (group.items.find(item => item.product_id === i.product_id)?.qty ?? 0) > 9999));
                  return <option key={loc.id} value={loc.id} disabled={!!wouldOverflow}>{existing?.items.length ? 'Merge with ' : ''}{loc.name} · {loc.address1}{wouldOverflow ? ' (over limit)' : ''}</option>;
                })}
              </select>
            </label>
          ) : <Link href="/portal/settings#delivery-locations" className="portal-text-link">Add a delivery location</Link>)}
          {group.items.map(item => {
            const product = catalog.get(item.product_id);
            const limit = product ? cart.limit(id, product) : item.qty;
            function change(quantity: number) {
              if (quantity > 0) {
                setUndo(null);
                cart.setQuantity(id, product ?? item, quantity);
                return;
              }
              const items = group.items.filter(line => line.product_id !== item.product_id);
              const next = cart.drafts.map(d => d === group ? { ...group, items } : d);
              changeWithUndo(group, next, items.length ? `Removed ${item.name} from ${label}.` : `Removed order for ${label}.`);
            }
            return (
              <div className="location-review-line" key={item.product_id}>
                <div>
                  <strong>{item.name}</strong>
                  <p>{usd(item.price_cents)} each{!product && !cart.pending ? ' · Unavailable' : ''}</p>
                  {!cart.pending && limit < item.qty && <p className="location-review-problem">
                    {limit ? `Only ${limit} available` : 'None available'} if other quantities stay the same.
                  </p>}
                </div>
                {cart.pending || !product ? <span>× {item.qty}</span> :
                  <QuantityStepper item={item} contextLabel={label} requireCorrection quantityLimit={Math.max(item.qty, limit)} onChange={change} />}
                <strong>{usd(item.qty * item.price_cents)}</strong>
                {!cart.pending && <button type="button" className="review-remove" aria-label={`Remove ${item.name} from ${label}`} onClick={() => change(0)}><Trash2 size={18} aria-hidden /></button>}
              </div>
            );
          })}
          {cart.pending && group.notes && <p className="location-review-saved-notes"><strong>Delivery notes</strong><br />{group.notes}</p>}
          {!cart.pending && <>
            <label className="review-notes">Delivery notes for {label}
              <textarea maxLength={5000} rows={2} value={group.notes} onChange={event => {
                setUndo(null);
                cart.setNotes(id, event.target.value);
              }} />
            </label>
            <div className="location-review-actions">
              {destination && <Link href="/portal" className="portal-text-link" onClick={() => {
                cart.select(id);
                try { sessionStorage.setItem(returnKey, id); } catch { /* Optional navigation preference. */ }
              }}>Shop for {label}</Link>}
              <button className="portal-text-link" type="button" onClick={() =>
                changeWithUndo(group, cart.drafts.filter(d => d !== group), `Removed order for ${label}.`)
              }>Remove order<span className="sr-only"> for {label}</span></button>
            </div>
          </>}
        </div>
      </details>
    );
  };

  const undoRow = undo && canUndo && (
    <div className="cart-undo" role="status" key="undo">
      <span>{undo.message}</span>
      <button ref={undoButton} type="button" className="cart-undo-button" onClick={() => {
        if (cart.replaceDrafts(undo.drafts, undo.activeId, { schedule: undo.schedule })) {
          restoreFocus.current = undo.locationId;
          setUndo(null);
        }
      }}>Undo</button>
    </div>
  );
  const rows = groups.map(edit);
  if (undoRow && undo) rows.splice(undo.row, 0, undoRow);
  const action = sending ? 'Submitting…' : cart.pending ? 'Retry submission' : n === 1 ? 'Place order' : `Place ${n} orders`;
  return (
    <form className="order-review location-review" method="post" action={actionUrl} onSubmit={submit} noValidate>
      <CustomerStockRefresh cartStorageKey={cartStorageKey} products={products} enabled={!cart.pending && products.some(product => !!product.customer_stock)} />
      {['submission_id', 'groups_json', 'is_recurring', 'recurring_frequency'].map(name => <input key={name} name={name} type="hidden" />)}
      <header className="review-heading">
        <Link href="/portal" className="portal-text-link"><ArrowLeft size={18} aria-hidden /> Continue shopping</Link>
        <h1 className="portal-title">{n === 1 ? 'Review order' : 'Review orders'}</h1>
      </header>
      {cart.error && <p role="alert" className="checkout-critical-alert">{cart.error}</p>}
      {!cart.ready && !cart.error && <p role="status">Loading your orders…</p>}
      {cart.ready && <>
        {conflictId ? <p className="checkout-critical-alert" role="alert">A different version was already placed. <Link className="underline" href={`/portal/checkout/confirmation/${conflictId}`}>Check the saved orders</Link></p>
          : cart.pending && !sending ? <p className="checkout-critical-alert" role="status">Your submission is awaiting confirmation. Retry the same submission to finish safely without duplicating orders.</p>
            : !sending && initialToast && <p className="checkout-critical-alert" role="alert">{problem?.name && <strong>{problem.name} · </strong>}{notices[initialToast]}</p>}
        {cart.pricesChanged && <p className="checkout-critical-alert" role="status">Prices changed. Review the current subtotals before placing your order.</p>}
        {cart.issues.map(issue => <p className="checkout-critical-alert" role="alert" key={issue}>{issue}</p>)}
        {firstIssue && <button type="button" className="portal-text-link" onClick={() => openOrder(firstIssue.locationId)}>Go to first issue</button>}
        {!n ? <>{undoRow}<div className="empty-state"><p>Your cart is empty.</p><Link href="/portal" className="btn-primary mt-4">Browse products</Link></div></> : (
          <div className="review-grid">
            <section className="review-left" aria-label="Orders by location">
              <div className="review-section-heading">
                <h2><MapPin size={22} aria-hidden />{n} {n === 1 ? 'delivery' : 'deliveries'}</h2>
                {!cart.pending && <Link href="/portal/settings#delivery-locations" className="portal-text-link">Manage locations</Link>}
              </div>
              {n > 3 && <a className="portal-text-link location-review-jump" href="#checkout-totals">
                Skip to order summary · {usd(cart.subtotalCents)} <ChevronDown size={16} aria-hidden />
              </a>}
              <div className="location-review-list">{rows}</div>
              {n > 3 && <a className="portal-text-link location-review-return" href="#checkout-totals">
                Back to order summary · {usd(cart.subtotalCents)}
              </a>}
              {!!emptyLocations.length && !cart.pending && <details className="location-review-skipped">
                <summary>{emptyLocations.length} empty {emptyLocations.length === 1 ? 'location' : 'locations'} skipped</summary>
                <p>{emptyLocations.map(location => location.name || location.address1).join(' · ')}</p>
              </details>}
            </section>
            <aside className="review-summary" id="checkout-totals" tabIndex={-1} aria-label="Order summary">
              <h2>Order summary</h2>
              {confirmOnce ? <div className="review-schedule" role="status">
                <p>You selected a repeat order for {locations.find(loc => loc.id === schedule.locationId)?.name || 'one location'}.
                  {' '}To keep it, leave only that location in your cart and remove any purchased stock.</p>
                <button className="btn-secondary" type="button" onClick={() => setSchedule()}>Continue as one-time</button>
              </div> : cart.pending ? <p>{frequency ? RECURRING_FREQUENCY_OPTIONS.find(option => option.value === frequency)?.label : 'One-time'}</p>
                : canRepeat ? <div className="review-schedule">
                  <label className="flex items-center gap-3">
                    <input type="checkbox" checked={!!frequency} onChange={event => setSchedule(event.target.checked ? { locationId: groups[0].locationId, frequency: '2_weeks' } : undefined)} />
                    Repeat this order
                  </label>
                  {frequency && <label className="review-frequency">Order frequency
                    <select value={frequency} onChange={event => setSchedule({ locationId: groups[0].locationId, frequency: event.target.value as RecurringFrequency })}>
                      {RECURRING_FREQUENCY_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </select>
                    <span>Next order · {formatNextRecurringOrderDate(frequency, new Date())}</span>
                  </label>}
                </div> : <p>{n > 1 ? 'These are one-time orders. Recurring orders can be set up one location at a time.' : cart.stock.length ? 'Deliveries from purchased stock are one-time orders.' : 'Select a delivery location to see scheduling options.'}</p>}
              <div className="review-totals">
                <p>{cart.itemCount} {cart.itemCount === 1 ? 'item' : 'items'} · {n} {n === 1 ? 'order' : 'orders'}</p>
                <div aria-live="polite">{n > 1 ? 'Combined subtotal' : 'Subtotal'} <strong>{usd(cart.subtotalCents)}</strong></div>
                <div className="review-invoice"><ReceiptText aria-hidden size={23} />
                  <p>{onlyStock ? 'These deliveries are included in your purchased stock. No additional invoice is needed.'
                    : 'No payment due now. Each billable order is invoiced or charged separately when it ships.'}</p>
                </div>
                {firstIssue && <section className="location-review-recovery" aria-label="Before checkout">
                  <p>{issuesByLocation.get(firstIssue.locationId)}</p>
                  <button type="button" className="portal-text-link" onClick={() => openOrder(firstIssue.locationId)}>
                    Review {firstIssueLocation?.name || firstIssueLocation?.address1 || 'unassigned order'}
                  </button>
                </section>}
                {conflictId && <Link className="portal-text-link" href={`/portal/checkout/confirmation/${conflictId}`}>Review already placed orders</Link>}
                {cart.error && <p className="checkout-critical-alert">{cart.error}</p>}
                <button type="submit" className="btn-primary" disabled={blocked} aria-busy={sending}>{action}</button>
              </div>
            </aside>
          </div>
        )}
      </>}
    </form>
  );
}
