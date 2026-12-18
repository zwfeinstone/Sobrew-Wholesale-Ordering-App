'use client';

import { Archive, ArrowLeft, ArrowRight, ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, Ellipsis, MapPin, MessageSquareText, Search, SlidersHorizontal, X } from 'lucide-react';
import { ProductThumbnail } from '@/components/product-thumbnail';
import Link from 'next/link';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { archiveSelectedOrders } from '@/app/admin/orders/actions';
import { OrderStatusBadge } from '@/components/order-status';
import { OrderTrashDialog } from '@/components/order-trash-dialog';
import PendingSubmitButton from '@/components/pending-submit-button';
import { nextOrderAction } from '@/lib/order-workflow';
import { ORDER_PREVIEW_SIZE, archiveSelection, filterOrderQueue, isArchivable, toggleArchivePage, visibleOrderPage, type AdminOrderRow, type QueueFilters } from '@/lib/order-queue';
import { formatAppDate, usd } from '@/lib/utils';

export type { AdminOrderRow } from '@/lib/order-queue';

type Permissions = { canArchive: boolean; canEdit: boolean };
type QueueProps = Permissions & {
  orders: AdminOrderRow[]; counts: Record<string, number>; viewer?: string;
  initialQuery?: string; initialStatus?: string; fullQueue?: Promise<AdminOrderRow[] | null>;
};
const defaultFilters: QueueFilters = { query: '', status: '', kind: 'all', sort: 'newest', notesOnly: false };
const orderNumber = (order: AdminOrderRow) => order.shopifyOrderName || `#${order.id.slice(0, 8).toUpperCase()}`;

function OrderActions({ order, canEdit, canArchive }: Permissions & { order: AdminOrderRow }) {
  if (!canEdit) return null;
  return <details className="workspace-menu">
    <summary className="icon-button" aria-label={`More actions for ${order.customerName}`}><Ellipsis aria-hidden="true" /></summary>
    <div className="workspace-menu-items">
      <OrderTrashDialog orderId={order.id} customerName={order.customerName} hasRecurring={order.hasRecurring} className="workspace-menu-action" />
      {canArchive && isArchivable(order) ? <form action={archiveSelectedOrders}>
        <input type="hidden" name="order_id" value={order.id} />
        <button type="submit" className="workspace-menu-action"><Archive aria-hidden="true" />Archive</button>
      </form> : null}
    </div>
  </details>;
}

function ProductList({ order }: { order: AdminOrderRow }) {
  return <>
    {order.items.slice(0, 2).map((label, index) => <p key={index}>{label}</p>)}
    {order.items.length > 2 ? <details className="order-products-disclosure">
      <summary className="workspace-text-link order-products-toggle">
        <span className="order-products-expand">+{order.items.length - 2} more</span>
        <span className="order-products-collapse">Show less</span>
        <span className="sr-only"> products for {order.customerName} order {order.id.slice(0, 8)}</span>
        <ChevronDown aria-hidden="true" />
      </summary>
      <div className="order-products-remaining">{order.items.slice(2).map((label, index) => <p key={index}>{label}</p>)}</div>
    </details> : null}
  </>;
}

function OrderPreview({ order, canEdit, canArchive, close, remember }: Permissions & {
  order: AdminOrderRow; close: () => void; remember: () => void;
}) {
  const quantity = order.lines?.reduce((sum, line) => sum + line.qty, 0) ?? order.items.length;
  return <aside id="queue-preview" aria-label="Order preview" className="sb-preview" tabIndex={-1}>
    <header>
      <button type="button" className="sb-preview-back" onClick={close}><ArrowLeft /> Orders</button>
      <h2>Order {orderNumber(order)}</h2>
      <OrderActions order={order} canEdit={canEdit} canArchive={canArchive} />
      <button type="button" className="icon-button sb-preview-close" aria-label="Close preview and show full list" onClick={close}><X /></button>
    </header>
    <div className="sb-preview-content">
      <h3>{order.customerName}</h3>
      <div className="sb-preview-meta"><span>{orderNumber(order)} · </span>{order.placedLabel}<OrderStatusBadge status={order.status} /></div>
      {order.notes ? <p className="sb-queue-note"><MessageSquareText />{order.notes}</p> : null}
      <h4>{quantity} {quantity === 1 ? 'item' : 'items'}</h4>
      {order.lines?.length ? order.lines.map((line, index) => <div key={index} className="sb-preview-line">
        <ProductThumbnail name={line.name} src={line.image} width={54} height={58} sizes="54px" />
        <span>{line.qty} × {line.name}</span><span>{usd(line.total)}</span>
      </div>) : order.items.map((item, index) => <p key={index}>{item}</p>)}
      <div className="sb-preview-total"><strong>Subtotal</strong><strong>{usd(order.subtotal)}</strong></div>
      <div className="sb-preview-delivery">
        <MapPin aria-hidden="true" />
        <div><strong>Delivery address</strong><p>{order.recipient}</p><p>{order.address || 'No delivery address on this order'}</p></div>
      </div>
    </div>
    <Link href={`/admin/orders/${order.id}`} prefetch={false} className="btn-primary" onClick={remember}>
      {canEdit && order.status !== 'Shipped' ? 'Open fulfillment' : 'View order'} <ArrowRight />
    </Link>
  </aside>;
}

export function AdminOrderWorkspace({ orders, fullQueue, counts, canArchive, canEdit, viewer, initialQuery = '', initialStatus = '' }: QueueProps) {
  const [loaded, setLoaded] = useState<{ source: QueueProps['fullQueue']; rows: AdminOrderRow[] | null }>();
  useEffect(() => {
    if (!fullQueue) return;
    let active = true;
    void fullQueue.then(rows => { if (active) setLoaded({ source: fullQueue, rows }); });
    return () => { active = false; };
  }, [fullQueue]);
  const waiting = Boolean(fullQueue && loaded?.source !== fullQueue);
  const failed = Boolean(fullQueue && !waiting && !loaded?.rows);
  const all = fullQueue && !waiting && loaded?.rows ? loaded.rows : orders;
  const [filters, setFilters] = useState({ ...defaultFilters, query: initialQuery, status: initialStatus });
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [requestedPage, changePage] = useState(0);
  const [size, setSize] = useState(ORDER_PREVIEW_SIZE);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [showList, setShowList] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [scrollTo, setScrollTo] = useState<number | null>(null);
  const priorScroll = useRef(0);
  const { query, status, sort, kind, notesOnly } = filters;
  const deferredQuery = useDeferredValue(query);
  const rows = useMemo(() => filterOrderQueue(all, { query: deferredQuery, status, sort, kind, notesOnly }), [all, status, sort, kind, notesOnly, deferredQuery]);
  const { page, start, visible } = visibleOrderPage(rows, requestedPage, size);
  // A live insert may move the chosen order off this page. Never silently
  // replace an explicit selection with a different customer's order.
  const preview = showList ? null : previewId ? rows.find(row => row.id === previewId) : visible[0];
  const { matching, pageIds, active, selectedOnPage } = archiveSelection(rows, visible, selected);
  const archiveBusy = waiting || query !== deferredQuery;
  const allOnPage = pageIds.length > 0 && selectedOnPage === pageIds.length;
  const pageCheckbox = <input type="checkbox"
    aria-label="Select archivable orders on this page"
    title="Select Processing and Shipped orders on this page"
    ref={input => { if (input) input.indeterminate = selectedOnPage > 0 && !allOnPage; }}
    disabled={archiveBusy || !pageIds.length}
    checked={allOnPage}
    onChange={event => setSelected(toggleArchivePage(active, pageIds, event.target.checked))} />;
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  const activeFilters = notesOnly || kind !== 'all' || sort !== 'newest';
  const hasFilters = Boolean(query || status || activeFilters);
  const storageKey = `sobrew.order-queue.${viewer}`;

  // Keep only the view, never the orders. Reload order data and permissions on return.
  function remember() {
    if (!viewer) return;
    try {
      const state = { filters, page, size, showList, previewId: preview?.id, y: previewId && isSinglePane() ? priorScroll.current : window.scrollY, at: Date.now() };
      sessionStorage.setItem(storageKey, JSON.stringify(state));
    } catch { /* Storage can be disabled. */ }
  }
  useEffect(() => {
    if (!viewer) return;
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null');
      sessionStorage.removeItem(storageKey);
      if (!saved || Date.now() - saved.at > 30 * 60_000 || (initialStatus && initialStatus !== saved.filters.status)
        || (initialQuery && initialQuery !== saved.filters.query) || typeof saved.filters?.query !== 'string'
        || ![ORDER_PREVIEW_SIZE, 25, 50, 1000].includes(saved.size) || !Number.isInteger(saved.page)) return;
      setFilters(saved.filters);
      changePage(saved.page);
      setSize(saved.size);
      setShowList(Boolean(saved.showList));
      setPreviewId(isSinglePane() ? null : saved.previewId ?? null);
      setScrollTo(saved.y);
    } catch { /* Start with the default view if there is no usable snapshot. */ }
  }, [viewer, storageKey, initialQuery, initialStatus]);
  useEffect(() => {
    if (waiting || scrollTo == null || query !== deferredQuery) return;
    const frame = requestAnimationFrame(() => { window.scrollTo(0, scrollTo); setScrollTo(null); });
    return () => cancelAnimationFrame(frame);
  }, [waiting, scrollTo, query, deferredQuery]);

  function updateFilters(changes: Partial<QueueFilters>) {
    setFilters(current => ({ ...current, ...changes }));
    setPreviewId(null);
    changePage(0);
    setSelected([]);
  }
  function isSinglePane() {
    return window.matchMedia('(max-width: 1149px)').matches;
  }
  function openPreview(id: string) {
    priorScroll.current = window.scrollY;
    setPreviewId(id);
    setShowList(false);
    if (isSinglePane()) requestAnimationFrame(() => {
      document.getElementById('queue-preview')?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    });
  }
  function closePreview() {
    setPreviewId(null);
    if (isSinglePane()) setScrollTo(priorScroll.current);
    else setShowList(true);
    requestAnimationFrame(() => document.getElementById(`preview-${preview?.id}`)?.focus({ preventScroll: true }));
  }
  function goToPage(pageIndex: number) {
    changePage(pageIndex);
    setPreviewId(null);
    document.getElementById('order-queue')?.scrollIntoView({ block: 'nearest' });
  }

  return <div id="order-queue" className={`sb-queue${previewId && preview ? ' is-open' : ''}${preview ? ' has-preview' : ''}`} onKeyDown={event => {
    if (event.key === 'Escape' && previewId && !document.querySelector('dialog[open]')) closePreview();
  }}>
    <div className="workspace-tabs" role="tablist" aria-label="Order status">
      {['', 'New', 'Processing', 'Shipped'].map(value => <button key={value} type="button" role="tab" aria-selected={status === value} onClick={() => updateFilters({ status: value })}>
        {value || 'All'}<span>{value ? counts[value] ?? 0 : total}</span>
      </button>)}
    </div>
    <div className="sb-queue-toolbar">
      <label className="workspace-search"><Search aria-hidden="true" /><input type="search" value={query} onChange={event => updateFilters({ query: event.target.value })} placeholder="Search customer, location, product or order" aria-label="Search orders" /></label>
      <button className="icon-button sb-toggle-filters" type="button" aria-label="Order filters" aria-expanded={filtersOpen} aria-controls="order-filters" onClick={() => setFiltersOpen(!filtersOpen)}><SlidersHorizontal /></button>
      <div id="order-filters" className={filtersOpen ? 'expanded' : ''}>
        <select className="input" value={kind} onChange={event => updateFilters({ kind: event.target.value })} aria-label="Order type"><option value="all">All types</option><option value="wholesale">Wholesale</option><option value="shopify">Shopify</option><option value="sample">Samples</option></select>
        <label><input type="checkbox" checked={notesOnly} onChange={event => updateFilters({ notesOnly: event.target.checked })} /> Notes only</label>
        <select className="input" value={sort} onChange={event => updateFilters({ sort: event.target.value })} aria-label="Sort orders"><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="value">Highest value</option></select>
      </div>
      {hasFilters ? <button type="button" className="icon-button" title="Clear filters" aria-label="Clear filters" onClick={() => updateFilters(defaultFilters)}><X /></button> : null}
    </div>
    {status === 'Open' ? <p className="workspace-notice">Showing open orders (New and Processing). <button type="button" className="workspace-text-link" onClick={() => updateFilters({ status: '' })}>Show all</button></p> : null}
    {failed ? <p role="alert" className="workspace-notice is-error">Only the first {orders.length} orders loaded. <button type="button" onClick={() => location.reload()}>Reload orders</button></p> : null}
    {canArchive && pageIds.length > 0 ? <label className="mb-3 flex min-h-10 items-center gap-2 text-sm md:hidden">
      {pageCheckbox} Select eligible orders on this page
    </label> : null}
    {canArchive && active.length > 0 ? <form action={archiveSelectedOrders} className="order-bulk-bar flex-wrap">
      {active.map(id => <input key={id} type="hidden" name="order_id" value={id} />)}
      <strong role="status">{active.length} selected{active.length > selectedOnPage ? ` · ${active.length - selectedOnPage} on other pages` : ''}</strong>
      {allOnPage && active.length < matching.length && !failed ? <button type="button" className="workspace-text-link" disabled={archiveBusy} onClick={() => setSelected(matching)}>
        Select all {matching.length} eligible orders across pages
      </button> : null}
      <PendingSubmitButton className="btn-secondary" disabled={archiveBusy} label={`Archive ${active.length} ${active.length === 1 ? 'order' : 'orders'}`} pendingLabel="Archiving..." />
      <button type="button" className="workspace-text-link" onClick={() => setSelected([])}>Clear selection</button>
    </form> : null}
    <div className="sb-queue-body">
      <div className="sb-queue-list">
        <div role="table" aria-label="Orders" aria-busy={waiting}>
          <div className={`sb-queue-row sb-queue-labels${canArchive ? ' with-select' : ''}`} role="row">
            {canArchive ? <div role="columnheader">{pageCheckbox}</div> : null}
            <div role="columnheader">Customer</div><div role="columnheader" className="sb-queue-products">Products</div><div role="columnheader">Placed</div><div role="columnheader">Status</div><div role="columnheader">Subtotal</div><div role="columnheader" className="sb-queue-actions">Actions</div>
          </div>
          {visible.map(order => <div key={order.id} className={`sb-queue-row${canArchive ? ' with-select' : ''}${preview?.id === order.id ? ' current' : ''}`} role="row">
            {canArchive ? <div role="cell" className="sb-queue-check"><input type="checkbox" disabled={archiveBusy || !isArchivable(order)} checked={active.includes(order.id)} onChange={event => setSelected(toggleArchivePage(active, [order.id], event.target.checked))} aria-label={`Select ${order.customerName} order ${order.id.slice(0, 8)}`} /></div> : null}
            <div role="cell" className="sb-queue-customer">
              <button type="button" id={`preview-${order.id}`} aria-expanded={preview?.id === order.id && !!previewId} aria-label={`Preview ${order.customerName} order ${orderNumber(order)}`} onClick={() => openPreview(order.id)}>
                {order.customerName} {order.notes ? <MessageSquareText aria-label="Delivery instructions" /> : null}
              </button>
              <p>{orderNumber(order)}<span> · {formatAppDate(order.createdAt, 'Unknown', { day: 'numeric', month: 'short' })}</span></p>
              {order.source !== 'shopify' && order.recipient && order.recipient !== order.customerName && <p>{order.recipient}</p>}
              {order.source === 'shopify' ? <span className="workspace-badge">Paid in Shopify</span> : order.kind === 'prospecting_sample' ? <span className="workspace-badge">Sample</span> : null}
              {order.source === 'shopify' && order.status === 'Shipped' && order.shopifySyncStatus !== 'synced' ? <p className="text-rose-700">Shopify sync needs attention</p> : null}
            </div>
            <div role="cell" className="sb-queue-products order-products-column"><ProductList order={order} /></div>
            <div role="cell" className="sb-queue-date" title={order.placedLabel}>{formatAppDate(order.createdAt, 'Unknown', { day: 'numeric', month: 'short' })}</div>
            <div role="cell" className="sb-queue-status"><OrderStatusBadge status={order.status} /></div>
            <div role="cell" className="sb-queue-price">{usd(order.subtotal)}</div>
            <div role="cell" className="sb-queue-actions">
              <Link className="btn-secondary" href={`/admin/orders/${order.id}`} prefetch={false} onClick={remember}>{nextOrderAction(order.status)}<ArrowUpRight /></Link>
              <OrderActions order={order} canEdit={canEdit} canArchive={canArchive} />
            </div>
            {order.notes ? <div role="cell" className="sb-queue-note"><MessageSquareText />{order.notes}</div> : null}
          </div>)}
        </div>
        {!visible.length && !waiting && !failed ? <div className="workspace-empty"><h2>{hasFilters ? 'No orders match this view' : 'No active orders'}</h2><p>{hasFilters ? 'Try another filter or search.' : 'New orders will appear here.'}</p>{hasFilters ? <button type="button" className="btn-secondary" onClick={() => updateFilters(defaultFilters)}>Clear filters</button> : null}</div> : null}
        <footer>
          <span role="status">{waiting ? 'Loading more orders…' : `${rows.length ? start + 1 : 0}–${start + visible.length} of ${rows.length} orders`}</span>
          <select aria-label="Orders per page" value={size} onChange={event => { setSize(Number(event.target.value)); goToPage(0); }}>
            {[ORDER_PREVIEW_SIZE, 25, 50, 1000].map(n => <option key={n} value={n}>{n === 1000 ? 'All' : n}</option>)}
          </select>
          <button type="button" className="icon-button" disabled={!page || waiting} aria-label="Previous orders" onClick={() => goToPage(page - 1)}><ChevronLeft /></button>
          <button type="button" className="icon-button" disabled={start + size >= rows.length || waiting} aria-label="Next orders" onClick={() => goToPage(page + 1)}><ChevronRight /></button>
        </footer>
      </div>
      {preview ? <OrderPreview key={preview.id} order={preview} canArchive={canArchive} canEdit={canEdit} close={closePreview} remember={remember} /> : null}
    </div>
  </div>;
}
