import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { centerId, checkoutId, sampleCheckout } from './support/checkout-receipt';
import CheckoutConfirmation from '@/app/portal/checkout/confirmation/[id]/page';

const { rpc, clear } = vi.hoisted(() => ({ rpc: vi.fn(), clear: vi.fn() }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('not-found'); } }));
vi.mock('next/link', () => ({
  default: ({ prefetch: _prefetch, ...props }: Record<string, unknown>) => createElement('a', props),
}));
vi.mock('@/lib/auth', () => ({
  requireUser: async () => ({ user: { id: 'buyer' }, profile: { center_id: centerId } }),
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc }) }));
vi.mock('@/components/location-cart', () => ({
  ClearLocationCart: (props: unknown) => { clear(props); return null; },
}));

const { receipt, groups } = sampleCheckout(17, 7);
const render = async (id = checkoutId) => renderToStaticMarkup(await CheckoutConfirmation({ params: Promise.resolve({ id }) }));

beforeEach(() => {
  clear.mockClear();
  rpc.mockReset().mockResolvedValue({ data: receipt, error: null });
});

describe('grouped checkout confirmation', () => {
  it('renders every saved address, item and linked order without querying live stock or history', async () => {
    const html = await render();
    expect(rpc).toHaveBeenCalledExactlyOnceWith('read_portal_checkout', { checkout_id: checkoutId });
    expect(clear).toHaveBeenCalledExactlyOnceWith({
      checkoutId, centerId, storageKey: 'sobrew-cart:buyer', frequency: null,
      confirmedItems: groups.map(({ location_id, address, notes, items }) => ({ location_id, address, notes, items })),
    });
    expect(html).toContain('17 orders placed');
    expect(html).toContain('$13,387.50');
    expect(html).toContain('Coffee &amp; tea 7');
    expect(html).toContain('Leave at &lt;desk&gt; 17');
    for (const order of receipt.orders) {
      expect(html).toContain(order.shipping_name);
      expect(html).toContain(order.shipping_address1);
      expect(html).toContain(`href="/portal/orders/${order.order_id}"`);
    }
    expect(html).not.toContain('Reorder');
  });

  it('uses the saved schedule and billing exception for eligible single orders', async () => {
    const single = sampleCheckout(1).receipt;
    rpc.mockResolvedValueOnce({ data: { ...single, recurring_frequency: '2_weeks' } });
    expect(await render()).toContain('Every 2 weeks');
    const order = single.orders[0];
    Object.assign(order, { held_stock_release: true });
    order.subtotal_cents = order.placed_items[0].line_total_cents = order.placed_items[0].price_cents = 0;
    rpc.mockResolvedValueOnce({ data: single });
    expect(await render()).toContain('No additional invoice');
  });

  it('rejects unrelated or unknown confirmations before clearing any draft', async () => {
    for (const data of [null, { ...receipt, center_id: checkoutId }, { ...receipt, checkout_id: centerId }]) {
      rpc.mockResolvedValueOnce({ data });
      await expect(render()).rejects.toThrow('not-found');
    }
    await expect(render('bad')).rejects.toThrow('not-found');
    expect(rpc).toHaveBeenCalledTimes(3);
    expect(clear).not.toHaveBeenCalled();
  });

  it('preserves the draft and points to history on read failure or invalid receipts', async () => {
    rpc.mockResolvedValueOnce({ error: { code: 'timeout' } }).mockResolvedValueOnce({ data: { ...receipt, orders: [] } });
    for (let i = 0; i < 2; i++) expect(await render()).toContain('Check your order history before submitting again.');
    expect(clear).not.toHaveBeenCalled();
  });
});
