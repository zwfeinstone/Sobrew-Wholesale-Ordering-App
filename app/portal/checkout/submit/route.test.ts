import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { centerId, checkoutId, sampleCheckout } from '@/tests/support/checkout-receipt';
import { POST } from './route';

const { rpc, profile } = vi.hoisted(() => ({ rpc: vi.fn(), profile: vi.fn() }));
vi.mock('@/lib/analytics-server', () => ({ trackServerProductEvent: vi.fn() }));
vi.mock('@/lib/portal-checkout-emails', () => ({ deliverCheckoutEmails: vi.fn() }));
vi.mock('@/lib/email', () => ({ sendOrderEmails: vi.fn() }));
vi.mock('@/lib/auth', () => ({ requestUserFromClaims: () => ({ id: 'buyer' }) }));
vi.mock('@/lib/env', () => ({ env: { supabaseUrl: 'https://test.invalid' } }));
vi.mock('@/lib/last-seen', () => ({ scheduleUserLastSeen: vi.fn() }));
vi.mock('@/lib/supabase/verified-claims', () => ({ getVerifiedClaims: async () => ({ data: { claims: {} } }) }));
vi.mock('@/lib/supabase/route', () => ({
  createRouteClient: (_request: unknown, response: { cookies: { set: (key: string, value: string) => void } }) => {
    response.cookies.set('refreshed', 'yes');
    const query = { select: () => query, eq: () => query, maybeSingle: profile };
    return { from: () => query, rpc };
  },
}));
vi.mock('@vercel/functions', () => ({ waitUntil: vi.fn() }));

const { groups, receipt } = sampleCheckout();
async function post() {
  const body = new URLSearchParams({ groups_json: JSON.stringify(groups), submission_id: checkoutId });
  const response = await POST(new NextRequest('https://test.invalid/portal/checkout/submit', { method: 'POST', body }));
  expect(response.status).toBe(303);
  expect(response.cookies.get('refreshed')?.value).toBe('yes');
  return response.headers.get('location');
}

beforeEach(() => {
  rpc.mockReset().mockResolvedValue({ data: receipt, error: null });
  profile.mockReset().mockResolvedValue({ data: { is_active: true, center_id: centerId, centers: { is_active: true } } });
});

describe('grouped checkout redirects', () => {
  it('forwards a successful order group to one confirmation', async () => {
    expect(await post()).toBe(`https://test.invalid/portal/checkout/confirmation/${checkoutId}`);
  });

  it('unlocks the rejected draft and identifies the stale location', async () => {
    const location = groups[1].location_id;
    rpc.mockResolvedValue({ error: { code: '22023', message: 'Delivery address changed', details: location } });
    expect(await post()).toBe(`https://test.invalid/portal/checkout?toast=location_required&location=${location}&rejected=${checkoutId}`);
  });

  it('preserves the draft when the same ID was used with another payload', async () => {
    rpc.mockResolvedValue({ error: { code: '22023', message: 'Checkout submission changed' } });
    expect(await post()).toBe(`https://test.invalid/portal/checkout?toast=checkout_error&conflict=${checkoutId}`);
  });

  it('prevents inactive companies from submitting any checkout', async () => {
    profile.mockResolvedValue({ data: { is_active: true, center_id: centerId, centers: { is_active: false } } });
    expect(await post()).toBe('https://test.invalid/login?inactive=1');
    expect(rpc).not.toHaveBeenCalled();
  });
});
