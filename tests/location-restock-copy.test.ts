import { describe, expect, it } from 'vitest';
import { migratedReviewNotes } from '@/components/location-cart';
import { previewLocationCopy } from '@/components/location-restock';
import { checkoutCartFingerprint, type CheckoutSubmission } from '@/lib/checkout-submission';
import { type LocationDraft } from '@/lib/location-cart';

const locations = ['Downtown', 'West End', 'Riverside'].map(id => ({
  id, name: id, address1: null, address2: null, city: null, state: null, zip: null,
}));
const coffee = { product_id: 'ground', name: 'House ground', price_cents: 550 };
const tea = { product_id: 'tea', name: 'Tea', price_cents: 400 };
const drafts: LocationDraft[] = [
  { locationId: 'Downtown', items: [{ ...coffee, qty: 3 }], notes: 'Ring bell' },
  { locationId: 'West End', items: [], notes: 'Side door' },
  { locationId: 'Riverside', items: [{ ...tea, qty: 1 }], notes: '' },
];

describe('single checkout becoming a multi-location cart', () => {
  const items = drafts[0].items;
  const submission: CheckoutSubmission = {
    version: 1, submissionId: 'reviewed', cartFingerprint: checkoutCartFingerprint(items), status: 'draft',
  };
  const review = () => JSON.stringify({ submissionId: 'reviewed', notes: 'Front desk\nRing bell' });

  it('copies notes only when this tab reviewed the exact draft', () => {
    expect(migratedReviewNotes(submission, items, review)).toBe('Front desk\nRing bell');
    expect(migratedReviewNotes({ ...submission, submissionId: 'later' }, items, review)).toBe('');
    expect(migratedReviewNotes(submission, [{ ...coffee, qty: 4 }], review)).toBe('');
    expect(migratedReviewNotes({ ...submission, status: 'submitted' }, items, review)).toBe('');
    expect(migratedReviewNotes({ ...submission, status: 'completed' }, items, review)).toBe('');
  });

  it('leaves notes blank when the previous review is missing or unreadable', () => {
    expect(migratedReviewNotes(submission, items, () => null)).toBe('');
    expect(migratedReviewNotes(submission, items, () => '{')).toBe('');
    expect(migratedReviewNotes(submission, items, () => { throw new Error('Storage unavailable'); })).toBe('');
  });
});

describe('copy items into an empty location', () => {
  it('copies current items independently and keeps the destination’s own notes', () => {
    const next = previewLocationCopy('Downtown', 'West End', drafts, locations, [coffee, tea])!;
    expect(next.issues).toEqual([]);
    expect(next.drafts[1]).toEqual({ locationId: 'West End', items: drafts[0].items, notes: 'Side door' });
    next.drafts[1].items[0].qty++;
    expect(next.drafts[0].items[0].qty).toBe(3);
    expect(drafts[1].items).toEqual([]);
    const fresh = previewLocationCopy('Riverside', 'West End', [drafts[2]], locations, [coffee, tea])!;
    expect(fresh.drafts[1]).toEqual({ locationId: 'West End', items: drafts[2].items, notes: '' });
  });

  it('rejects a populated destination, empty source or inactive location', () => {
    expect(previewLocationCopy('Downtown', 'Riverside', drafts, locations, [coffee, tea])).toBeNull();
    expect(previewLocationCopy('West End', 'Downtown', drafts, locations, [coffee, tea])).toBeNull();
    expect(previewLocationCopy('Downtown', 'West End', drafts, locations.slice(1), [coffee, tea])).toBeNull();
    expect(previewLocationCopy('Downtown', 'Unknown', drafts, locations, [coffee, tea])).toBeNull();
  });

  it('checks products and shared inventory for both original and copied quantities', () => {
    const products = [coffee, tea].map(product => ({
      ...product, customer_stock: {
        allocation_id: 'pool', product_id: product.product_id,
        available_quantity: 5, initial_quantity: 5, on_hand_quantity: 5, reserved_quantity: 0,
      },
    }));
    const shortage = previewLocationCopy('Downtown', 'West End', drafts, locations, products)!;
    expect(shortage.issues[0]).toContain('7 requested, 5 available');
    expect(previewLocationCopy('Downtown', 'West End', drafts, locations, [tea])?.issues.join(' ')).toContain('unavailable');
  });
});
