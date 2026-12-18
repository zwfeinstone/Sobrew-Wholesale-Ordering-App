import { describe, expect, it } from 'vitest';
import { cartStorageKeyForUser, type CartProductSnapshot } from '@/lib/cart';
import {
  checkoutGroups, locationCartKey, locationCartSummary, matchesLocationReceipt, normalizeDrafts,
  parseLocationCart, updateLocationDraft, type LocationCart, type LocationDraft,
} from '@/lib/location-cart';

const sites = ['Downtown', 'West End', 'Riverside'].map((name, index) => ({
  id: String(index), name, address1: (index + 1) + ' Main', address2: null, city: 'Nashville', state: 'TN', zip: '37201',
}));
const ground = { product_id: 'g', name: 'Ground', price_cents: 1000 };
const whole = { product_id: 'w', name: 'Whole bean', price_cents: 1200 };
const catalog = [ground, whole];
const drafts: LocationDraft[] = [
  { locationId: '0', items: [{ ...ground, qty: 7 }], notes: ' Front desk ' },
  { locationId: '1', items: [{ ...ground, qty: 3 }, { ...whole, qty: 2 }], notes: '' },
  { locationId: '2', items: [], notes: 'Gate' },
];

describe('browser drafts by destination', () => {
  it('isolates login and company, including when an account changes companies', () => {
    const key = locationCartKey(cartStorageKeyForUser('buyer'), 'company');
    expect(locationCartKey(cartStorageKeyForUser('other'), 'company')).not.toBe(key);
    expect(locationCartKey(cartStorageKeyForUser('buyer'), 'other')).not.toBe(key);
  });

  it('edits each destination independently, combining duplicate products only within that order', () => {
    const next = updateLocationDraft(drafts, '1', { items: [{ ...whole, qty: 2 }, { ...whole, qty: 4 }] });
    expect(next[0]).toEqual(drafts[0]);
    expect(next[1].items).toEqual([{ ...whole, qty: 6 }]);
    expect(drafts[1].items).toHaveLength(2);
    expect(next[2].notes).toBe('Gate');
    expect(checkoutGroups(next, sites)).toEqual([
      { location_id: '0', notes: 'Front desk', address: expect.objectContaining({ name: 'Downtown' }), items: [{ product_id: 'g', qty: 7, price_cents: 1000 }] },
      { location_id: '1', notes: '', address: expect.objectContaining({ name: 'West End' }), items: [{ product_id: 'w', qty: 6, price_cents: 1200 }] },
    ]);
  });

  it('blocks duplicate destinations and unreadable versions', () => {
    expect(() => normalizeDrafts([drafts[0], drafts[0]])).toThrow();
    expect(() => parseLocationCart('{"version":2}')).toThrow();
  });

  it('keeps missing locations and unavailable lines visible, flags price changes, and will not send an unassigned draft', () => {
    const summary = locationCartSummary(drafts, [{ ...ground, price_cents: 1500 }], sites.slice(1));
    expect(summary.pricesChanged).toBe(true);
    expect(summary.issues).toEqual([expect.stringMatching(/active delivery/), expect.stringMatching(/West End.*Whole bean is unavailable/)]);
    expect(summary.subtotalCents).toBe(17400);
    expect(() => checkoutGroups(summary.drafts, sites.slice(1))).toThrow('Missing destination');
  });

  it('counts the same SKU across sites and related variants against the tightest shared balance', () => {
    const stock: CartProductSnapshot[] = catalog.map((product, i) => ({
      ...product, customer_stock: {
        allocation_id: 'shared', product_id: product.product_id, available_quantity: i ? 10 : 12,
        initial_quantity: 12, on_hand_quantity: 12, reserved_quantity: i ? 2 : 0,
      },
    }));
    const summary = locationCartSummary(drafts, stock, sites);
    expect(summary.stock).toHaveLength(1);
    expect(summary.issues).toEqual([expect.stringContaining('Downtown, West End. 12 requested, 10 available. Reduce by 2.')]);
    expect(summary.limit('0', stock[0])).toBe(5);
    expect(summary.limit('1', stock[0])).toBe(1);
    expect(summary.limit('1', stock[1])).toBe(0);
    expect(summary.itemCount).toBe(12);
    expect(summary.drafts).toEqual(drafts);
    const adjusted = updateLocationDraft(drafts, '0', { items: [{ ...ground, qty: 5 }] });
    expect(locationCartSummary(adjusted, stock, sites).issues).toEqual([]);
  });

  it('clears only the confirmed submission with matching destination, lines, notes and frequency', () => {
    const groups = checkoutGroups(drafts, sites);
    const saved: LocationCart = { version: 1, activeId: '0', submissionId: 'id', drafts, pending: { groups, frequency: null } };
    const accepted = { ...groups[0], address: { ...groups[0].address, address2: '' } };
    expect(matchesLocationReceipt(saved, 'id', [groups[1], accepted], null)).toBe(true);
    expect(matchesLocationReceipt(saved, 'old', groups, null)).toBe(false);
    expect(matchesLocationReceipt(saved, 'id', groups, '2_weeks')).toBe(false);
    expect(matchesLocationReceipt(saved, 'id', [groups[0]], null)).toBe(false);
    for (const change of [{ address: { ...groups[0].address, zip: '99999' } }, { notes: 'Other' }, { location_id: '2' }, { items: [{ ...groups[0].items[0], qty: 6 }] }]) {
      expect(matchesLocationReceipt(saved, 'id', [{ ...groups[0], ...change }, groups[1]], null)).toBe(false);
    }
  });
});
