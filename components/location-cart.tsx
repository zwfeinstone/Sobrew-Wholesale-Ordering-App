'use client';

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { normalizeCartItems, type CartItem, type CartProductSnapshot } from '@/lib/cart';
import { checkoutCartFingerprint, readCheckoutSubmission, resetCheckoutSubmission, type CheckoutSubmission } from '@/lib/checkout-submission';
import {
  checkoutGroups, locationCartKey, locationCartSummary, matchesLocationReceipt, normalizeDrafts, parseLocationCart, updateLocationDraft,
  type CheckoutGroup, type DeliveryLocation, type LocationCart, type LocationDraft,
} from '@/lib/location-cart';
import type { RecurringFrequency } from '@/lib/recurring';

const UPDATE = 'sobrew-location-cart-updated';
const storageFailure = 'This browser couldn’t save your order. Check site storage and refresh before continuing.';
const changed = 'Your cart changed in another tab. Check the updated order before continuing.';

function subscribe(refresh: () => void) {
  window.addEventListener(UPDATE, refresh);
  window.addEventListener('storage', refresh);
  window.addEventListener('pageshow', refresh);
  return () => {
    window.removeEventListener(UPDATE, refresh);
    window.removeEventListener('storage', refresh);
    window.removeEventListener('pageshow', refresh);
  };
}

function store(key: string, cart: LocationCart | null) {
  if (cart) localStorage.setItem(key, JSON.stringify(cart));
  else localStorage.removeItem(key);
  window.dispatchEvent(new Event(UPDATE));
}

function useStoredCart(key: string) {
  // Subscribe to the serialized value so reads have stable identity even during hydration.
  const raw = useSyncExternalStore(subscribe, () => {
    try { return key ? localStorage.getItem(key) : null; } catch { return ''; }
  }, () => undefined);
  return useMemo(() => {
    try {
      return { raw, saved: raw ? parseLocationCart(raw) : null, failed: raw === '' };
    } catch {
      return { raw, saved: null, failed: true };
    }
  }, [raw]);
}

export function useLocationCartCount(storageKey: string, centerId?: string) {
  const { saved } = useStoredCart(centerId ? locationCartKey(storageKey, centerId) : '');
  return saved?.drafts.reduce((count, draft) => count + draft.items.reduce((n, item) => n + item.qty, 0), 0) ?? 0;
}

export function useHasLocationDraft(storageKey: string, centerId?: string) {
  const { saved } = useStoredCart(centerId ? locationCartKey(storageKey, centerId) : '');
  return !!saved?.drafts.some(draft => draft.items.length) || !!saved?.pending;
}

type Options = {
  storageKey: string;
  centerId: string;
  locations: DeliveryLocation[];
  products: CartProductSnapshot[];
  rejected?: string;
};

// Single checkout keeps its notes in this tab while the customer manages
// addresses. Never attach a previous order's instructions to a different cart.
export function migratedReviewNotes(submission: CheckoutSubmission | null, items: CartItem[], readReview: () => string | null) {
  if (submission?.status !== 'draft' || submission.cartFingerprint !== checkoutCartFingerprint(items)) return '';
  try {
    const review = JSON.parse(readReview() ?? 'null');
    return review?.submissionId === submission.submissionId && typeof review.notes === 'string' ? review.notes : '';
  } catch {
    return '';
  }
}

export function useLocationCart({ storageKey, centerId, locations, products, rejected }: Options) {
  const key = locationCartKey(storageKey, centerId);
  const { raw, saved, failed } = useStoredCart(key);
  const [error, setError] = useState('');
  const [initializedKey, setInitializedKey] = useState('');
  const [legacyPending, setLegacyPending] = useState(false);
  // Share cart contents across tabs without switching another tab's destination mid-edit.
  const [tabLocation, setTabLocation] = useState('');
  const selectionKey = key + ':active';
  const preferred = initializedKey === key ? tabLocation : saved?.activeId;
  const activeId = locations.find(location => location.id === preferred)?.id ?? locations[0]?.id ?? '';
  function rememberLocation(id: string) {
    setTabLocation(id);
    try { sessionStorage.setItem(selectionKey, id); } catch { /* In-memory selection still works. */ }
  }
  const ready = raw !== undefined && initializedKey === key && !failed;
  const pending = saved?.pending;
  const summary = useMemo(() => locationCartSummary(saved?.drafts ?? [], pending ? [] : products, locations), [saved, products, locations, pending]);

  useEffect(() => {
    // The server snapshot is undefined. Wait for the browser's cart before
    // enabling edits, especially when a prior single order is still in flight.
    if (raw === undefined || failed) return;
    try {
      if (initializedKey !== key) {
        let selected = activeId;
        try { if (saved) selected = sessionStorage.getItem(selectionKey) || activeId; } catch { /* Optional preference. */ }
        setTabLocation(selected);
      }
      // Old flat carts have no trustworthy destination. Never assign one by position.
      if (locations.length > 1 && localStorage.getItem(key) === raw && !saved?.pending && !saved?.drafts.some(d => d.items.length)) {
        const legacy = normalizeCartItems(JSON.parse(localStorage.getItem(storageKey) ?? '[]'));
        if (legacy.length) {
          const submission = readCheckoutSubmission(localStorage, storageKey);
          if (submission?.status === 'submitted') {
            setInitializedKey('');
            setLegacyPending(true);
            return;
          }
          const notes = migratedReviewNotes(submission, legacy, () => sessionStorage.getItem(`${storageKey}:review`));
          const drafts = updateLocationDraft(saved?.drafts ?? [], '', { items: legacy, notes });
          store(key, { version: 1, activeId, submissionId: crypto.randomUUID(), drafts });
          localStorage.removeItem(storageKey);
          resetCheckoutSubmission(localStorage, storageKey);
          window.dispatchEvent(new CustomEvent('sobrew-cart-updated', { detail: { storageKey } }));
        }
      }
      setLegacyPending(false);
      setInitializedKey(key);
    } catch { setError(storageFailure); }
  }, [activeId, failed, initializedKey, key, locations.length, raw, saved, selectionKey, storageKey]);

  useEffect(() => {
    if (!rejected || !saved?.pending || saved.submissionId !== rejected) return;
    try {
      if (localStorage.getItem(key) === raw) {
        store(key, { ...saved, pending: undefined, submissionId: crypto.randomUUID() });
      }
    } catch { setError(storageFailure); }
  }, [key, raw, rejected, saved]);

  function commit(next: () => LocationCart) {
    if (!ready || pending) return false;
    try {
      if (localStorage.getItem(key) !== raw) { setError(changed); return false; }
      store(key, next());
      setError('');
      return true;
    } catch { setError(storageFailure); return false; }
  }

  function replaceDrafts(drafts: LocationDraft[], selectedId = activeId, restore?: Pick<LocationCart, 'schedule'>) {
    const schedule = restore ? restore.schedule : saved?.schedule;
    const done = commit(() => ({
      version: 1, activeId: selectedId, submissionId: crypto.randomUUID(), drafts: normalizeDrafts(drafts),
      schedule: drafts.some(d => d.locationId === schedule?.locationId && d.items.length) ? schedule : undefined,
    }));
    if (done) rememberLocation(selectedId);
    return done;
  }

  function setSchedule(schedule?: LocationCart['schedule']) {
    if (saved) commit(() => ({ ...saved, submissionId: crypto.randomUUID(), schedule }));
  }

  function select(id: string) {
    if (!locations.some(location => location.id === id)) return;
    if (commit(() => saved ? { ...saved, activeId: id } : { version: 1, drafts: [], activeId: id, submissionId: crypto.randomUUID() })) {
      rememberLocation(id);
    }
  }

  function setQuantity(id: string, product: CartProductSnapshot, quantity: number) {
    if (!Number.isFinite(quantity)) return;
    const existing = summary.drafts.find(draft => draft.locationId === id)?.items ?? [];
    const index = existing.findIndex(item => item.product_id === product.product_id);
    // A stock refresh can put several destinations over the shared limit.
    // Let buyers reduce one at a time without discarding other requested units.
    const ceiling = Math.max(existing[index]?.qty ?? 0, summary.limit(id, product));
    const qty = Math.max(0, Math.min(Math.trunc(quantity), ceiling));
    const items = [...existing];
    if (qty) items[index < 0 ? items.length : index] = { ...product, qty };
    else if (index >= 0) items.splice(index, 1);
    replaceDrafts(updateLocationDraft(summary.drafts, id, { items }));
  }

  function setNotes(id: string, notes: string) {
    replaceDrafts(updateLocationDraft(summary.drafts, id, { notes }));
  }

  function submit(frequency: RecurringFrequency | null) {
    if (!ready || !saved) return null;
    try {
      if (localStorage.getItem(key) !== raw) { setError(changed); return null; }
      if (pending) return { ...pending, id: saved.submissionId };
      if (summary.issues.length || !summary.itemCount) return null;
      const frozen = { groups: checkoutGroups(summary.drafts, locations), frequency };
      if (frequency && (frozen.groups.length !== 1 || summary.stock.length)) return null;
      if (!commit(() => ({ ...saved, drafts: summary.drafts, pending: frozen }))) return null;
      return { ...frozen, id: saved.submissionId };
    } catch { setError(storageFailure); return null; }
  }

  return {
    ...summary, ready, activeId, pending: !!pending || legacyPending, snapshot: pending, submissionId: saved?.submissionId,
    issues: pending ? [] : summary.issues, error: failed ? storageFailure : error,
    schedule: saved?.schedule, setSchedule, select, setQuantity, setNotes, replaceDrafts, submit,
  };
}

export function ClearLocationCart({ storageKey, centerId, checkoutId, confirmedItems, frequency }: {
  storageKey: string; centerId: string; checkoutId: string; confirmedItems: CheckoutGroup[]; frequency: string | null;
}) {
  const [mismatch, setMismatch] = useState(false);
  useEffect(() => {
    const key = locationCartKey(storageKey, centerId);
    try {
      const raw = localStorage.getItem(key);
      const cart = raw && parseLocationCart(raw);
      if (cart && cart.pending && cart.submissionId === checkoutId) {
        if (matchesLocationReceipt(cart, checkoutId, confirmedItems, frequency)) store(key, null);
        else {
          store(key, { ...cart, pending: undefined, submissionId: crypto.randomUUID() });
          setMismatch(true);
        }
      }
    } catch { /* A confirmed order remains readable if browser storage is unavailable. */ }
  }, [storageKey, centerId, checkoutId, confirmedItems, frequency]);
  return mismatch ? <p role="alert">This receipt differs from the saved cart. Review your order history before submitting any remaining items.</p> : null;
}
