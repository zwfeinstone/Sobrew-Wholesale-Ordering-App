import { describe, expect, it } from 'vitest';
import { archiveSelection, filterOrderQueue, toggleArchivePage, visibleOrderPage, type AdminOrderRow } from '@/lib/order-queue';

const rows: AdminOrderRow[] = Array.from({ length: 15 }, (_, index) => ({
  id: `id-${index}`, createdAt: new Date(2026, 10, index + 1).toISOString(), placedLabel: '',
  customerName: `Center ${index}`, email: `buyer${index}@example.com`, notes: index === 1 ? 'Receiving door' : '',
  items: [index === 0 ? 'Ground coffee x 5' : 'Whole bean x 2'], hasRecurring: false,
  status: ['New', 'Processing', 'Shipped'][index % 3], kind: index === 4 ? 'prospecting_sample' : 'standard',
  source: index === 5 ? 'shopify' : 'portal', shopifyOrderName: index === 5 ? '#654' : null, subtotal: index * 200,
}));
const defaults = { sort: 'newest', kind: 'all', query: '', status: '', notesOnly: false };

describe('admin order queue', () => {
  it('finds orders by their saved delivery name or street', () => {
    const deliveries = [{ ...rows[0], recipient: 'Lakeside', address: '416 Mill St' }, rows[1]];
    for (const query of ['LAKESIDE', '416 Mill']) {
      expect(filterOrderQueue(deliveries, { ...defaults, query })).toEqual([deliveries[0]]);
    }
  });
  it.each([['grounD', 0], ['receiving', 1], ['Center 2', 2], ['buyer3@', 3], ['#ID-4', 4], ['#654', 5]])(
    'searches the entire list before slicing pages for %s', (query, index) => {
      const matches = filterOrderQueue(rows, { ...defaults, query });
      expect(visibleOrderPage(matches, 0, 6).visible).toEqual([rows[index]]);
    },
  );
  it('combines status, type and notes, preserving source order', () => {
    expect(filterOrderQueue(rows, { ...defaults, status: 'Open' })).toHaveLength(10);
    expect(filterOrderQueue(rows, { ...defaults, status: 'Processing', notesOnly: true, kind: 'wholesale' })).toEqual([rows[1]]);
    expect(filterOrderQueue(rows, { ...defaults, kind: 'shopify' })).toEqual([rows[5]]);
    expect(filterOrderQueue(rows, { ...defaults, kind: 'sample' })).toEqual([rows[4]]);
    expect(filterOrderQueue(rows, { ...defaults, kind: 'wholesale' })).toHaveLength(13);
    expect(filterOrderQueue(rows, { ...defaults, sort: 'value' })[0].id).toBe('id-14');
    expect(rows[0].id).toBe('id-0');
  });
  it('selects eligible orders on this page only until all matching orders are explicitly chosen', () => {
    const first = visibleOrderPage(rows, 0, 6).visible;
    const second = visibleOrderPage(rows, 1, 6).visible;
    const { pageIds, matching } = archiveSelection(rows, first, []);
    expect(pageIds).toEqual(['id-1', 'id-2', 'id-4', 'id-5']);
    const selected = toggleArchivePage([], pageIds, true);
    expect(selected).toEqual(pageIds);
    const next = archiveSelection(rows, second, selected);
    expect(next.selectedOnPage).toBe(0);
    expect(toggleArchivePage(selected, next.pageIds, true)).toHaveLength(8);
    expect(matching).toHaveLength(10);
    expect(toggleArchivePage(matching, pageIds, false)).toEqual(matching.slice(4));
    expect(archiveSelection(rows, second, matching).selectedOnPage).toBe(4);
  });
  it('removes stale or ineligible orders from the submitted selection after a refresh', () => {
    const refreshed = rows.filter(row => row.id !== 'id-2').map(row => row.id === 'id-1' ? { ...row, status: 'New' } : row);
    const selection = archiveSelection(refreshed, refreshed.slice(0, 6), ['id-1', 'id-2', 'id-5']);
    expect(selection.active).toEqual(['id-5']);
    expect(selection.selectedOnPage).toBe(1);
  });
  it('handles page boundaries and filters that remove the selected page', () => {
    const sorted = filterOrderQueue(rows, { ...defaults, sort: 'oldest' });
    expect(visibleOrderPage(sorted, 1, 6).visible).toEqual(rows.slice(6, 12));
    expect(visibleOrderPage(sorted, 8, 6)).toEqual({ page: 2, start: 12, visible: rows.slice(12) });
    expect(visibleOrderPage([], 8, 6)).toEqual({ page: 0, start: 0, visible: [] });
  });
});
