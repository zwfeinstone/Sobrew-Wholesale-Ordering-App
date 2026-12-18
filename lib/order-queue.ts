export const ORDER_PREVIEW_SIZE = 6;

export type AdminOrderRow = {
  id: string; customerName: string; email: string; status: string; kind: string; createdAt: string;
  placedLabel: string; subtotal: number; notes: string; items: string[]; hasRecurring: boolean;
  source?: 'portal' | 'shopify'; shopifyOrderName?: string | null; shopifySyncStatus?: string | null;
  recipient?: string | null; address?: string;
  lines?: { name: string; total: number; qty: number; image?: string | null }[];
};

export type QueueFilters = {
  query: string; status: string; kind: string; sort: string; notesOnly: boolean;
};

export function filterOrderQueue(orders: AdminOrderRow[], filters: QueueFilters) {
  const { status, kind, notesOnly, sort } = filters;
  const search = filters.query.toLowerCase().trim().replace(/^#/, '');
  return orders.filter(order => {
    if (status === 'Open' ? !['New', 'Processing'].includes(order.status) : status && order.status !== status) return false;
    if (notesOnly && !order.notes) return false;
    if (kind === 'shopify' && order.source !== 'shopify') return false;
    if (kind === 'sample' && order.kind !== 'prospecting_sample') return false;
    if (kind === 'wholesale' && (order.kind === 'prospecting_sample' || order.source === 'shopify')) return false;
    return !search || [order.id, order.shopifyOrderName, order.customerName, order.recipient, order.address, order.email, order.notes, ...order.items].join(' ').toLowerCase().includes(search);
  }).sort((a, b) => sort === 'value' ? b.subtotal - a.subtotal : (sort === 'oldest' ? 1 : -1) * a.createdAt.localeCompare(b.createdAt));
}

export function visibleOrderPage(rows: AdminOrderRow[], requestedPage: number, size: number) {
  const page = Math.max(0, Math.min(requestedPage, Math.ceil(rows.length / size) - 1));
  const start = page * size;
  return { page, start, visible: rows.slice(start, start + size) };
}

export const isArchivable = (row: AdminOrderRow) => row.status === 'Processing' || row.status === 'Shipped';

export function archiveSelection(rows: AdminOrderRow[], visible: AdminOrderRow[], selected: string[]) {
  const matching = rows.filter(isArchivable).map(row => row.id);
  const pageIds = visible.filter(isArchivable).map(row => row.id);
  const chosen = new Set(selected);
  // A refresh may have removed an order or moved it back to New.
  const active = matching.filter(id => chosen.has(id));
  const selectedOnPage = pageIds.filter(id => chosen.has(id)).length;
  return { matching, pageIds, active, selectedOnPage };
}

export function toggleArchivePage(selected: string[], pageIds: string[], checked: boolean) {
  const next = new Set(selected);
  for (const id of pageIds) {
    if (checked) next.add(id);
    else next.delete(id);
  }
  return [...next];
}
