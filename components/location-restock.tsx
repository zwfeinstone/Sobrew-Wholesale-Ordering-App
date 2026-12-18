'use client';

import Link from 'next/link';
import { ArrowRight, Check, ChevronDown, Copy, History, MapPin, Plus, Search, ShoppingBag, Trash2, X } from 'lucide-react';
import { Suspense, type ReactNode, use, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { QuantityStepper } from '@/components/cart-client';
import { CustomerStockRefresh } from '@/components/customer-stock-refresh';
import { useLocationCart } from '@/components/location-cart';
import type { PortalRestockProduct } from '@/components/portal-restock-workspace';
import { RestockCatalog } from '@/components/restock-catalog';
import { trackProductEvent } from '@/lib/analytics';
import { summarizeCart, type CartProductSnapshot, type CartSummary } from '@/lib/cart';
import { locationAddress, locationCartSummary, updateLocationDraft, type DeliveryLocation, type LocationDraft } from '@/lib/location-cart';
import { fillEmptyLocationDrafts, locationOrderPreviews, type LocationLastOrder } from '@/lib/portal-restock-data';
import { usd } from '@/lib/utils';
import '@/app/location-restock.css';

export type LocationRestockProps = {
  cartStorageKey: string;
  centerId: string;
  locations: DeliveryLocation[];
  products: PortalRestockProduct[];
  lastOrders?: LocationLastOrder[] | Promise<LocationLastOrder[] | undefined>;
  recurringSummarySlot?: ReactNode;
};

type Filter = 'all' | 'filled' | 'empty';
const label = (location: DeliveryLocation) => location.name?.trim() || location.address1 || 'Delivery location';
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

// Native modal behavior keeps keyboard focus inside and returns it to the opener.
function Modal({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} className="lr-modal" aria-label={title} onCancel={close}>
      <div className="lr-between">
        <h2>{title}</h2>
        <button type="button" aria-label="Close" className="lr-icon" onClick={close}><X size={22} /></button>
      </div>
      {children}
    </dialog>
  );
}

function LocationList({ locations, activeId, summaries, choose }: {
  locations: DeliveryLocation[];
  activeId: string;
  summaries: Map<string, CartSummary>;
  choose: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const list = useRef<HTMLDivElement>(null);
  const filled = locations.filter(location => summaries.has(location.id)).length;
  const filters: [Filter, string][] = [
    ['all', 'All ' + locations.length], ['filled', 'With items ' + filled], ['empty', 'Empty ' + (locations.length - filled)],
  ];
  const term = query.trim().toLocaleLowerCase();
  const matches = locations.filter(location =>
    (filter === 'all' || (filter === 'filled') === summaries.has(location.id))
    && [location.name, locationAddress(location)].join(' ').toLocaleLowerCase().includes(term)
  );

  // Keep the scroll pane mounted through quantity changes. A location change
  // may come from Next empty or a different tab, outside of a filtered list.
  useLayoutEffect(() => {
    setFilter('all');
    setQuery('');
  }, [activeId]);
  useLayoutEffect(() => {
    const pane = list.current!;
    if (query || filter !== 'all') {
      pane.scrollTop = 0;
      return;
    }
    // Wait for a newly opened mobile dialog to have dimensions.
    const frame = requestAnimationFrame(() => {
      const row = pane.querySelector<HTMLElement>('[aria-pressed="true"]');
      if (!row) return;
      const top = row.offsetTop - 4;
      const bottom = row.offsetTop + row.offsetHeight + 4;
      if (top < pane.scrollTop) pane.scrollTop = top;
      else if (bottom > pane.scrollTop + pane.clientHeight) pane.scrollTop = bottom - pane.clientHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [activeId, query, filter]);

  const clear = () => { setQuery(''); setFilter('all'); };
  return (
    <>
      <div className="guide-search">
        <Search size={18} aria-hidden="true" />
        <input
          type="search" placeholder="Find a location" aria-label="Find a location"
          value={query} onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && matches.length === 1) choose(matches[0].id);
          }}
        />
        {query && <button type="button" aria-label="Clear location search" onClick={() => setQuery('')}><X size={17} /></button>}
      </div>
      <div className="lr-filters" role="group" aria-label="Filter locations">
        {filters.map(([key, text]) => (
          <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>{text}</button>
        ))}
      </div>
      <div ref={list} className="lr-list" role="group" aria-label="Delivery locations">
        {matches.map(location => {
          const order = summaries.get(location.id);
          const current = activeId === location.id;
          return (
            <button key={location.id} type="button" aria-pressed={current} onClick={() => { clear(); choose(location.id); }}>
              <span>
                <strong>{label(location)}</strong>
                <small title={locationAddress(location)}>
                  <span className="lr-short-address">{[location.address1, location.address2, location.city].filter(Boolean).join(', ')}</span>
                  <span className="lr-full-address">{locationAddress(location)}</span>
                </small>
              </span>
              <span>{order ? usd(order.subtotalCents) : <small>Empty</small>}{current && <Check size={15} aria-hidden="true" />}</span>
            </button>
          );
        })}
        {!matches.length && <div className="lr-empty">
          <p>No matching locations</p><button type="button" className="portal-text-link" onClick={clear}>Show all locations</button>
        </div>}
      </div>
    </>
  );
}

type Preview = ReturnType<typeof locationOrderPreviews>;
function HistoryPreview({ previews, drafts, products, locations, close, fill }: {
  previews: Preview;
  drafts: LocationDraft[];
  products: PortalRestockProduct[];
  locations: DeliveryLocation[];
  close: () => void;
  fill: (next: LocationDraft[], number: number) => void;
}) {
  const eligible = previews.filter(row => row.items.length).map(row => row.location.id);
  const [selected, setSelected] = useState(() => new Set(eligible));
  const chosen = previews.filter(row => row.items.length && selected.has(row.location.id));
  const next = fillEmptyLocationDrafts(drafts, previews, selected);
  const { issues } = locationCartSummary(next, products, locations);
  const selectAll = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    selectAll.current!.indeterminate = chosen.length > 0 && chosen.length < eligible.length;
  }, [chosen.length, eligible.length]);
  return (
    <Modal close={close} title="Use last orders">
      <p>Fill empty carts with each location’s last order at today’s prices. Existing items and delivery notes stay as they are.</p>
      <label className="lr-select-all">
        <input
          ref={selectAll} type="checkbox" checked={chosen.length > 0 && chosen.length === eligible.length}
          disabled={!eligible.length} onChange={event => setSelected(new Set(event.target.checked ? eligible : []))}
        />
        Select all {count(eligible.length, 'eligible cart')}
      </label>
      <div className="lr-previews">
        {previews.map(({ location, items, unavailable, subtotalCents }) => (
          <label className="lr-preview" key={location.id}>
            <input
              type="checkbox" disabled={!items.length} aria-label={'Fill ' + label(location)}
              checked={!!items.length && selected.has(location.id)}
              onChange={event => {
                const ids = new Set(selected);
                if (event.target.checked) ids.add(location.id);
                else ids.delete(location.id);
                setSelected(ids);
              }}
            />
            <span>
              <strong>{label(location)}</strong>
              <small>{locationAddress(location)}</small>
              {items.map(item => item.qty + ' × ' + item.name).join(', ')}
              {unavailable > 0 && <small className="lr-warning">{count(unavailable, 'item')} unavailable and skipped</small>}
            </span>
            <strong>{usd(subtotalCents)}</strong>
          </label>
        ))}
      </div>
      {!!issues.length && <div className="lr-warning" role="status">{issues.map(issue => <p key={issue}>{issue}</p>)}</div>}
      <div className="lr-between">
        <button type="button" className="portal-text-link" onClick={close}>Cancel</button>
        <button type="button" className="btn-primary" disabled={!chosen.length} onClick={() => fill(next, chosen.length)}>
          Fill {count(chosen.length, 'cart')} · {usd(chosen.reduce((sum, row) => sum + row.subtotalCents, 0))}
        </button>
      </div>
    </Modal>
  );
}

function LastOrders({ lastOrders, locations, products, drafts, fill }: Pick<LocationRestockProps, 'lastOrders' | 'locations' | 'products'> & {
  drafts: LocationDraft[];
  fill: (next: LocationDraft[], number: number) => void;
}) {
  const orders = !lastOrders || Array.isArray(lastOrders) ? lastOrders : use(lastOrders);
  const [open, setOpen] = useState(false);
  const previews = useMemo(() => locationOrderPreviews(locations, drafts, orders ?? [], products), [locations, drafts, orders, products]);
  if (!orders) return <Link className="portal-text-link" href="/portal/orders">Order history</Link>;
  if (!previews.length) return null;
  return (
    <>
      <button type="button" className="btn-secondary" onClick={() => setOpen(true)} aria-haspopup="dialog">
        <History size={18} aria-hidden="true" /> Use last orders
      </button>
      {open && (
        <HistoryPreview
          previews={previews} drafts={drafts} products={products} locations={locations}
          close={() => setOpen(false)} fill={(next, n) => { setOpen(false); fill(next, n); }}
        />
      )}
    </>
  );
}

export function previewLocationCopy(
  sourceId: string, targetId: string, drafts: LocationDraft[], locations: DeliveryLocation[], products: CartProductSnapshot[]
) {
  const source = drafts.find(draft => draft.locationId === sourceId);
  if (!source?.items.length || drafts.some(draft => draft.locationId === targetId && draft.items.length)
    || !locations.some(location => location.id === sourceId) || !locations.some(location => location.id === targetId)) return null;

  // Updating just the items retains any delivery note already entered here.
  // Validate all destinations together, including variants sharing one stock balance.
  const next = updateLocationDraft(drafts, targetId, { items: source.items });
  return locationCartSummary(next, products, locations);
}

function CopyItems({ locations, products, drafts, active, summaries, apply }: Pick<LocationRestockProps, 'locations' | 'products'> & {
  drafts: LocationDraft[];
  active: DeliveryLocation;
  summaries: Map<string, CartSummary>;
  apply: (next: LocationDraft[], message: string) => void;
}) {
  const [sourceId, setSourceId] = useState('');
  const options = locations.filter(location => location.id !== active.id && summaries.has(location.id));
  if (!options.length) return null;
  const source = options.find(location => location.id === sourceId);
  const preview = source && previewLocationCopy(source.id, active.id, drafts, locations, products);
  const summary = summaries.get(sourceId);
  return (
    <div className="lr-copy">
      <label>
        Copy items from
        <select value={source?.id ?? ''} onChange={event => setSourceId(event.target.value)}>
          <option value="">Choose a location</option>
          {options.map(location => (
            <option key={location.id} value={location.id}>{[label(location), location.address1].filter(Boolean).join(' · ')}</option>
          ))}
        </select>
      </label>
      {source && summary && <small>{count(summary.itemCount, 'item')} · {usd(summary.subtotalCents)} · No notes copied</small>}
      {preview?.issues.length ? <p className="lr-warning" role="status">{preview.issues[0]}</p> : null}
      <button className="btn-secondary" type="button" disabled={!preview || !!preview.issues.length}
        onClick={() => {
          if (!source || !preview || preview.issues.length) return;
          apply(preview.drafts, 'Copied items from ' + label(source) + ' to ' + label(active) + '.');
        }}>
        <Copy size={17} aria-hidden="true" /> Copy items
      </button>
    </div>
  );
}

export default function LocationRestock({ cartStorageKey, centerId, locations, products, lastOrders, recurringSummarySlot }: LocationRestockProps) {
  const cart = useLocationCart({ storageKey: cartStorageKey, centerId, locations, products });
  const { drafts, activeId } = cart;
  const [picker, setPicker] = useState(false);
  const [panel, setPanel] = useState<'products' | 'cart'>('products');
  const editor = useRef<HTMLDivElement>(null);
  const [undo, setUndo] = useState<{ previous: LocationDraft[]; snapshot: string; message: string } | null>(null);
  const activeIndex = locations.findIndex(location => location.id === activeId);
  const active = locations[activeIndex];
  const catalog = useMemo(() => new Map(products.map(product => [product.product_id, product])), [products]);
  const summaries = new Map(drafts.filter(draft => draft.items.length).map(draft => [draft.locationId, summarizeCart(draft.items)]));
  const order = summaries.get(activeId) ?? summarizeCart([]);
  const notes = drafts.find(draft => draft.locationId === activeId)?.notes ?? '';
  const quantities = new Map(order.items.map(item => [item.product_id, item.qty]));
  const next = locations.slice(activeIndex + 1).concat(locations.slice(0, activeIndex)).find(location => !summaries.has(location.id));
  const invalid = drafts.some(draft => draft.items.length && !locations.some(location => location.id === draft.locationId));
  const undoButton = useRef<HTMLButtonElement>(null);
  const showUndo = !!undo && JSON.stringify(drafts) === undo.snapshot;
  useLayoutEffect(() => { if (showUndo) undoButton.current?.focus(); }, [showUndo]);

  if (!cart.ready && !cart.pending) {
    return cart.error
      ? <p className="checkout-critical-alert" role="alert">{cart.error} <Link href="/portal/orders" className="portal-text-link">Order history</Link></p>
      : <p role="status">Loading your carts…</p>;
  }
  if (cart.pending || invalid || !active) {
    return (
      <div role="alert" className="checkout-critical-alert">
        {cart.error || (cart.pending
          ? 'Check the status of your last checkout before editing these carts.'
          : 'Choose a delivery location for your saved items before you continue.')}
        {!cart.pending && !locations.length && <>{' '}<Link className="portal-text-link" href="/portal/settings#delivery-locations">Add a delivery location</Link></>}
        {' '}<Link className="portal-text-link" href="/portal/cart">Review saved carts</Link>
      </div>
    );
  }

  // The phone view scrolls with the page. Return to the beginning of the
  // chosen catalog or cart if the address bar was pinned partway down.
  const showPanel = (nextPanel: 'products' | 'cart') => {
    setPanel(nextPanel);
    const pane = editor.current;
    const bar = pane?.firstElementChild;
    if (pane && bar && pane.getBoundingClientRect().top + 1 < bar.getBoundingClientRect().top) {
      pane.scrollIntoView({ block: 'start' });
    }
  };
  const choose = (id: string) => {
    cart.select(id);
    showPanel('products');
    setPicker(false);
  };
  const list = <LocationList locations={locations} activeId={activeId} summaries={summaries} choose={choose} />;
  const update = (product: CartProductSnapshot, quantity: number) => {
    setUndo(null);
    cart.setQuantity(activeId, product, quantity);
  };
  const applyWithUndo = (next: LocationDraft[], message: string) => {
    if (cart.replaceDrafts(next)) setUndo({ previous: drafts, snapshot: JSON.stringify(next), message });
  };
  const destination = <span><strong>{label(active)}</strong><small>
    <span className="lr-short-address">{[active.address1, active.address2, active.city].filter(Boolean).join(', ') || locationAddress(active)}</span>
    <span className="lr-full-address">{locationAddress(active)}</span>
  </small></span>;
  const single = locations.length === 1;
  return (
    <div className="location-restock">
      <CustomerStockRefresh cartStorageKey={cartStorageKey} products={products} enabled={products.some(product => product.customer_stock)} />
      <div className="lr-heading">
        <h1 className="portal-title">Restock</h1>
        <button type="button" className="lr-skip" onClick={() => {
          showPanel('products');
          requestAnimationFrame(() => editor.current?.querySelector<HTMLInputElement>('#restock-search')?.focus());
        }}>Skip to products</button>
        {summaries.size > 0 && <Link href="/portal/cart" className="lr-skip">Skip to review</Link>}
        {recurringSummarySlot}
        <Suspense fallback={<span role="status">Checking last orders…</span>}>
          <LastOrders lastOrders={lastOrders} locations={locations} drafts={drafts} products={products} fill={(next, number) => {
            applyWithUndo(next, 'Filled ' + count(number, 'cart') + ' from previous orders.');
          }} />
        </Suspense>
      </div>
      {showUndo && (
        <div className="lr-notice lr-between" role="status">
          {undo.message}
          <button ref={undoButton} type="button" className="portal-text-link" onClick={() => {
            cart.replaceDrafts(undo.previous);
            setUndo(null);
          }}>Undo</button>
        </div>
      )}
      {cart.error && <p role="alert" className="checkout-critical-alert">{cart.error}</p>}
      {!!cart.issues.length && <div role="alert" className="checkout-critical-alert">{cart.issues.map(issue => <p key={issue}>{issue}</p>)}</div>}
      <div className={single ? 'lr-workspace lr-single' : 'lr-workspace'}>
        {!single && <aside className="lr-locations" aria-label="Locations">
          <div className="lr-between"><h2>Locations <span className="review-count">{locations.length}</span></h2>
            <Link href="/portal/settings#delivery-locations" className="portal-text-link">Manage</Link>
          </div>
          {list}
        </aside>}
        <div className="lr-editor" ref={editor}>
          <div className="lr-destination">
            <div className="lr-between">
              <h2 className="lr-desktop"><MapPin size={21} aria-hidden="true" />{destination}</h2>
              {!single && <button className="lr-switch" type="button" onClick={() => setPicker(true)} aria-haspopup="dialog"
                aria-label={'Change location, currently ' + label(active)}>
                {destination}<ChevronDown size={20} aria-hidden="true" />
              </button>}
              {next && <button className="btn-secondary" type="button" onClick={() => choose(next.id)}>
                Next empty <ArrowRight size={16} aria-hidden="true" />
              </button>}
            </div>
            <div className="lr-tabs" role="group" aria-label="Order view">
              <button type="button" aria-pressed={panel === 'products'} onClick={() => showPanel('products')}>Products</button>
              <button type="button" aria-pressed={panel === 'cart'} onClick={() => showPanel('cart')}>In cart · {order.itemCount}</button>
            </div>
          </div>
          <div className="lr-panes" data-panel={panel}>
            <RestockCatalog key={activeId} cartStorageKey={cartStorageKey} products={products} renderQuantity={product => {
              const qty = quantities.get(product.product_id) ?? 0;
              const limit = cart.limit(activeId, product);
              return (
                <div className="catalog-row-control">
                  {qty ? <QuantityStepper item={{ ...product, qty }} contextLabel={label(active) + ' catalog'}
                    quantityLimit={Math.max(qty, limit)} onChange={value => update(product, value)} />
                  : <button
                    className="btn-primary catalog-add-button" type="button" disabled={!limit}
                    aria-label={(limit ? 'Add ' : 'Fully allocated, ') + product.name + ' to ' + label(active)}
                    onClick={event => {
                      const control = event.currentTarget.parentElement;
                      update(product, 1);
                      if (!event.detail) requestAnimationFrame(() => control?.querySelector<HTMLInputElement>('input')?.focus());
                      trackProductEvent('portal_item_added', { quantity: 1, source: 'catalog' });
                    }}
                  >
                    {limit ? <><Plus size={16} aria-hidden="true" /> Add</> : 'Fully allocated'}
                  </button>}
                </div>
              );
            }} />
            <section className="lr-cart" aria-label={'Cart for ' + label(active)} key={'cart:' + activeId}>
              <div className="lr-between">
                <h2><ShoppingBag size={19} aria-hidden="true" /> In cart</h2>
                <span aria-live="polite">{count(order.itemCount, 'item')}</span>
              </div>
              {!order.items.length ? (
                <div className="lr-empty">
                  <strong>Start an order for {label(active)}</strong>
                  <p>Choose products from the catalog.</p>
                  <button className="portal-text-link" type="button" onClick={() => showPanel('products')}>Browse products</button>
                  <CopyItems active={active} locations={locations} products={products} drafts={drafts} summaries={summaries} apply={applyWithUndo} />
                </div>
              ) : (
                <ul className="lr-lines">
                  {order.items.map(item => {
                    const product = catalog.get(item.product_id);
                    return (
                      <li key={item.product_id}>
                        <div className="lr-between"><strong>{item.name}</strong><strong>{usd(item.price_cents * item.qty)}</strong></div>
                        <small>{product ? usd(item.price_cents) + ' each' : 'Unavailable'}</small>
                        <div className="lr-between">
                          {product && <QuantityStepper item={item} contextLabel={label(active) + ' cart'} quantityLimit={Math.max(item.qty, cart.limit(activeId, product))}
                            onChange={qty => update(product, qty)} />}
                          <button className="lr-icon" type="button" aria-label={'Remove ' + item.name}
                            onClick={() => update(product ?? item, 0)}><Trash2 size={19} aria-hidden="true" /></button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
              <div className="lr-between lr-subtotal"><span>{label(active)} subtotal</span><strong>{usd(order.subtotalCents)}</strong></div>
              <label className="review-notes">
                Delivery notes for {label(active)}
                <textarea rows={2} maxLength={5000} placeholder="Add a note (optional)" value={notes}
                  onChange={event => { setUndo(null); cart.setNotes(activeId, event.target.value); }} />
              </label>
            </section>
          </div>
        </div>
      </div>
      {!single && picker && <Modal title="Locations" close={() => setPicker(false)}>
        {list}
        <Link href="/portal/settings#delivery-locations" className="portal-text-link">Manage locations</Link>
      </Modal>}
      <div className="lr-review" aria-live="polite">
        {single ? <div><strong>{count(cart.itemCount, 'item')}</strong></div> : <div>
          <strong>{summaries.size} of {locations.length} locations with items</strong>
          <small>{count(cart.itemCount, 'item')} across {count(summaries.size, 'order')}</small>
        </div>}
        <div><small>{single ? 'Subtotal' : 'Combined subtotal'}</small><strong>{usd(cart.subtotalCents)}</strong></div>
        {summaries.size
          ? <Link href="/portal/cart" className="btn-primary">Review {single ? 'order' : count(summaries.size, 'order')} <ArrowRight size={18} aria-hidden="true" /></Link>
          : <button type="button" className="btn-primary" disabled>Review orders</button>}
      </div>
    </div>
  );
}
