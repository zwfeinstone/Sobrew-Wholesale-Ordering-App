'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useHasLocationDraft, useLocationCart } from '@/components/location-cart';
import { readCartItems, ReorderButton, useCart } from '@/components/cart-client';
import { normalizeCartItems, type CartItem, type CartProductSnapshot, type ReorderMode } from '@/lib/cart';
import { checkoutCartFingerprint, readCheckoutSubmission } from '@/lib/checkout-submission';
import { updateLocationDraft, type DeliveryLocation } from '@/lib/location-cart';

type Props = {
  centerId: string;
  storageKey: string;
  locations: DeliveryLocation[];
  products: CartProductSnapshot[];
  locationId: string | null;
  items: CartItem[];
  unavailable: number;
  className: string;
};

export function LocationReorder(props: Props) {
  const [open, setOpen] = useState(false);
  const hasDraft = useHasLocationDraft(props.storageKey, props.centerId);
  if (!hasDraft && props.locations.length <= 1 && (!props.locationId || props.locationId === props.locations[0]?.id)) {
    return <ReorderButton products={props.products} items={props.items} storageKey={props.storageKey} label="Reorder & review" className={props.className} />;
  }
  return <>
    <button type="button" className={props.className} disabled={!props.items.length} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      {props.items.length ? 'Reorder & review' : 'Items unavailable'}
    </button>
    {open && <ReorderDialog {...props} single={!hasDraft && props.locations.length === 1} close={() => setOpen(false)} />}
  </>;
}

function ReorderDialog(props: Props & { single: boolean; close: () => void }) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const { locations, locationId, items, unavailable, single, storageKey } = props;
  const cart = useLocationCart(props);
  const singleCart = useCart(storageKey, props.products);
  const [singleError, setSingleError] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [target, setTarget] = useState(locations.some(loc => loc.id === locationId) ? locationId! : '');
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  const previous = !target ? [] : single ? singleCart.items : cart.drafts.find(draft => draft.locationId === target)?.items ?? [];
  const merged = normalizeCartItems([...previous, ...items]);
  const overLimit = previous.some(p => p.qty + (items.find(i => i.product_id === p.product_id)?.qty ?? 0) > 9999);
  const apply = (mode: ReorderMode) => {
    if (!target || !cart.ready || cart.pending) return;
    if (single) {
      // An old order may point at a retired location while the buyer is using
      // the ordinary single cart. Keep the explicit choice in that same cart.
      try {
        if (readCheckoutSubmission(localStorage, storageKey)?.status === 'submitted') {
          setSubmitted(true);
          return;
        }
        if (checkoutCartFingerprint(readCartItems(storageKey)) !== checkoutCartFingerprint(previous)) {
          setSingleError('Your cart changed in another tab. Check your items and try again.');
          return;
        }
        singleCart.addReorderItems(items, mode);
      } catch {
        setSingleError('This browser could not save your changes. Check site storage and try again.');
        return;
      }
    } else {
      const next = mode === 'merge' ? merged : items;
      if (!cart.replaceDrafts(updateLocationDraft(cart.drafts, target, { items: next }), target)) return;
    }
    props.close();
    router.push('/portal/cart');
  };

  return (
    <dialog ref={dialog} aria-label="Reorder by location" onCancel={props.close} className="reorder-dialog m-auto space-y-4 backdrop:bg-black/40">
      <h2 className="text-xl font-semibold">Reorder by location</h2>
      {(cart.error || singleError) && <p role="alert">{cart.error || singleError}</p>}
      {cart.pending || submitted ? <Link className="portal-text-link" href="/portal/cart">Check your last submission before reordering</Link>
        : !locations.length ? <Link className="portal-text-link" href="/portal/settings#delivery-locations">Add a delivery location</Link>
          : <>
            {locationId && !locations.some(loc => loc.id === locationId) && <p>The previous delivery location is no longer available. Choose a new destination.</p>}
            <label className="block">Delivery location
              <select className="input mt-2 w-full" value={target} onChange={event => setTarget(event.target.value)}>
                <option disabled value="">Choose a location</option>
                {locations.map(loc => <option key={loc.id} value={loc.id}>{loc.name} · {loc.address1}</option>)}
              </select>
            </label>
            <p className="text-sm">{items.map(item => `${item.qty} × ${item.name}`).join(', ')}</p>
            {!!unavailable && <p role="status">Some items are no longer available and have been left out.</p>}
            {previous.length > 0 && <p>{single ? 'Merge adds these items to your current cart. Replace removes your current items first.' : 'Only this location’s cart will change. Other locations and notes stay as they are.'}</p>}
            {overLimit && <p role="alert">Merging these items would exceed 9,999 units per product.</p>}
            <button className="btn-primary w-full" type="button" disabled={!cart.ready || !target || overLimit} onClick={() => apply('merge')}>
              {previous.length ? 'Merge & review' : 'Add & review'}
            </button>
            {previous.length > 0 && <button className="btn-secondary w-full" type="button" disabled={!cart.ready} onClick={() => apply('replace')}>Replace & review</button>}
          </>}
      <button type="button" className="portal-text-link" onClick={props.close}>Cancel</button>
    </dialog>
  );
}
