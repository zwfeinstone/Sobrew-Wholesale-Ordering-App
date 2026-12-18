import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitUntil } from '@vercel/functions';
import { deliverCheckoutEmails } from '@/lib/portal-checkout-emails';
import { centerId, checkoutId, sampleCheckout } from '@/tests/support/checkout-receipt';
import { submitPortalOrderWithContext } from './submit-order';

vi.mock('@/lib/email', () => ({ sendOrderEmails: vi.fn() }));
vi.mock('@/lib/portal-checkout-emails', () => ({ deliverCheckoutEmails: vi.fn().mockResolvedValue({ sent: 3, failed: 0 }) }));
vi.mock('@/lib/analytics-server', () => ({ trackServerProductEvent: vi.fn() }));
vi.mock('@vercel/functions', () => ({ waitUntil: vi.fn() }));

const { groups, receipt } = sampleCheckout();
const rpc = vi.fn();
const success = { type: 'redirect', location: `/portal/checkout/confirmation/${checkoutId}` };

function submit(payload: unknown, frequency?: string) {
  const formData = new FormData();
  formData.set('submission_id', checkoutId);
  formData.set('groups_json', JSON.stringify(payload));
  if (frequency) {
    formData.set('is_recurring', 'on');
    formData.set('recurring_frequency', frequency);
  }
  return submitPortalOrderWithContext({ formData, user: { id: centerId }, profile: { center_id: centerId }, supabase: { rpc } });
}

beforeEach(() => {
  vi.clearAllMocks();
  rpc.mockReset().mockResolvedValue({ data: receipt, error: null });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

describe('grouped portal submission', () => {
  it('submits 119 lines as 17 distinct location orders in one transaction', async () => {
    const batch = sampleCheckout(17, 7);
    rpc.mockResolvedValue({ data: batch.receipt, error: null });
    expect(await submit(batch.groups)).toEqual(success);
    expect(rpc).toHaveBeenCalledExactlyOnceWith('place_portal_checkout', { submission_id: checkoutId, groups: batch.groups });
    expect(deliverCheckoutEmails).toHaveBeenCalledExactlyOnceWith(checkoutId);
  });

  it('returns the same confirmation without a second notification dispatch on replay', async () => {
    rpc.mockResolvedValueOnce({ data: receipt, error: null }).mockResolvedValue({ data: { ...receipt, was_created: false }, error: null });
    expect(await submit(groups)).toEqual(success);
    expect(await submit(groups)).toEqual(success);
    expect(deliverCheckoutEmails).toHaveBeenCalledExactlyOnceWith(checkoutId);
  });

  it('keeps the committed confirmation available when the background worker cannot start', async () => {
    vi.mocked(waitUntil).mockImplementationOnce(() => { throw new Error('worker unavailable'); });
    expect(await submit(groups)).toEqual(success);
    expect(rpc).toHaveBeenCalledOnce();
  });

  it('forwards an eligible recurring schedule in the same transaction only for one location', async () => {
    const single = sampleCheckout(1);
    rpc.mockResolvedValue({ data: { ...single.receipt, recurring_frequency: '2_weeks' }, error: null });
    expect(await submit(single.groups, '2_weeks')).toEqual(success);
    expect(rpc).toHaveBeenCalledExactlyOnceWith('place_portal_checkout', {
      submission_id: checkoutId, groups: [{ ...single.groups[0], recurring_frequency: '2_weeks' }],
    });
    expect(await submit(groups, '2_weeks')).toEqual({ type: 'invalid_cart', rejected: checkoutId });
    expect(await submit(single.groups, 'bad')).toEqual({ type: 'invalid_cart', rejected: checkoutId });
    expect(rpc).toHaveBeenCalledOnce();
  });

  it('strips extra client fields and ignores unrequested schedules on individual groups', async () => {
    expect(await submit(groups.map(group => ({
      ...group, recurring_frequency: '1_week', subtotal_cents: 0, center_id: 'other',
      items: group.items.map(item => ({ ...item, line_total_cents: 0 })),
    })))).toEqual(success);
    expect(rpc).toHaveBeenCalledExactlyOnceWith('place_portal_checkout', { submission_id: checkoutId, groups });
  });

  it('rejects duplicate locations, malformed addresses, quantities, or excessive payloads before writing', async () => {
    const group = groups[0];
    for (const invalid of [
      [], [group, group], [null], [{}], [{ ...group, address: { name: 'stale' } }],
      [{ ...group, items: [] }], [{ ...group, items: [...group.items, ...group.items] }],
      [{ ...group, items: [{ ...group.items[0], qty: 0 }] }],
      [{ ...group, items: [{ ...group.items[0], price_cents: -1 }] }],
      sampleCheckout(101).groups, sampleCheckout(1, 101).groups,
    ]) {
      expect(await submit(invalid)).toMatchObject({ rejected: checkoutId });
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['22023', 'Delivery address changed', 'location_required'],
    ['22023', 'Delivery location required', 'location_required'],
    ['22023', 'Cart price changed', 'invalid_cart'],
    ['23514', 'Customer stock unavailable', 'stock_unavailable'],
    ['PGRST202', 'Function does not exist', 'checkout_error'],
    ['42883', 'Function does not exist', 'checkout_error'],
  ])('unlocks edits after a confirmed %s rollback for %s', async (code, message, type) => {
    const locationId = groups[1].location_id;
    rpc.mockResolvedValue({ data: null, error: { code, message, details: locationId } });
    expect(await submit(groups)).toEqual({ type, rejected: checkoutId, locationId });
    expect(deliverCheckoutEmails).not.toHaveBeenCalled();
  });

  it('keeps the original submission pending when an outcome is uncertain or conflicts', async () => {
    rpc.mockRejectedValueOnce(new Error('network lost'))
      .mockResolvedValueOnce({ data: null, error: { code: '', message: 'timeout' } })
      .mockResolvedValueOnce({ data: { ...receipt, orders: [] } })
      .mockResolvedValueOnce({ error: { code: '22023', message: 'Checkout submission changed' } });
    for (let i = 0; i < 3; i++) expect(await submit(groups)).toEqual({ type: 'checkout_error' });
    expect(await submit(groups)).toEqual({ type: 'checkout_error', conflict: checkoutId });
    expect(deliverCheckoutEmails).not.toHaveBeenCalled();
  });
});
