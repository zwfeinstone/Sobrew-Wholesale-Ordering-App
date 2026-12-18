import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkoutId, sampleCheckout } from '@/tests/support/checkout-receipt';
import { deliverCheckoutEmails } from './portal-checkout-emails';
import { GET } from '@/app/api/cron/checkout-emails/route';

const { rpc, send } = vi.hoisted(() => ({ rpc: vi.fn(), send: vi.fn() }));
vi.mock('resend', () => ({ Resend: class { emails = { send }; } }));
vi.mock('@/lib/supabase/admin', () => ({ supabaseAdmin: { rpc } }));
vi.mock('@/lib/env', () => ({ env: { cronSecret: 'test-secret' } }));

const { receipt } = sampleCheckout(17, 7);
const jobs = [null, ...receipt.orders].map((order, index) => ({
  job_id: `job-${index}`, claim_token: `lease-${index}`,
  order_id: order?.order_id ?? null,
  checkout: order ? { ...receipt, orders: [order] } : receipt,
  customer_email: 'buyer@example.com', customer_name: 'Buyer <Team>', sales_email: 'thomas@sobrew.com',
}));
const complete = 'complete_portal_checkout_email_job';

beforeEach(() => {
  vi.stubEnv('RESEND_API_KEY', 'test-key');
  send.mockReset().mockResolvedValue({ data: { id: 'email-1' }, error: null });
  rpc.mockReset().mockResolvedValueOnce({ data: jobs, error: null }).mockResolvedValue({ data: true, error: null });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('checkout email jobs', () => {
  it('delivers a single linked, escaped customer summary plus one destination-specific alert per staff order', async () => {
    expect(await deliverCheckoutEmails(checkoutId)).toEqual({ sent: 18, failed: 0 });
    expect(rpc).toHaveBeenNthCalledWith(1, 'claim_portal_checkout_email_jobs', { p_checkout_id: checkoutId });
    expect(send).toHaveBeenCalledTimes(18);
    const customer = send.mock.calls.filter(([payload]) => payload.to[0] === 'buyer@example.com');
    expect(customer).toHaveLength(1);
    const [[summary, key]] = customer;
    expect(key).toEqual({ idempotencyKey: 'portal-checkout/job-0' });
    expect(summary.cc).toBeUndefined();
    expect(summary.html).toContain('Combined subtotal · $13,387.50');
    expect(summary.html).toContain('Coffee &amp; tea 7');
    expect(summary.html).toContain('Leave at &lt;desk&gt; 17');
    expect(summary.text).toContain('Leave at <desk> 17');
    for (const order of receipt.orders) {
      expect(summary.html).toContain(`href="https://app.sobrew.com/portal/orders/${order.order_id}"`);
      expect(summary.text).toContain(order.shipping_name);
      const alert = send.mock.calls.find(([payload]) => payload.subject === `New Order ${order.order_id}`)?.[0];
      expect(alert).toMatchObject({ to: ['hello@sobrew.com'], cc: ['thomas@sobrew.com'] });
      expect(alert.html).toContain(order.shipping_address1);
      expect(alert.html).toContain('Buyer &lt;Team&gt;');
      expect(alert.text).toContain(order.shipping_name);
    }
    expect(send.mock.calls[1][0].html).not.toContain('Location 17');
    for (const job of jobs) expect(rpc).toHaveBeenCalledWith(complete, {
      p_job_id: job.job_id, p_claim_token: job.claim_token, p_sent: true,
    });
  });

  it('isolates a failed recipient and reuses its provider key and snapshot on later delivery', async () => {
    send.mockResolvedValueOnce({ error: { name: 'validation_error', message: 'rejected' } });
    expect(await deliverCheckoutEmails(checkoutId)).toEqual({ sent: 17, failed: 1 });
    expect(rpc).toHaveBeenCalledWith(complete, { p_job_id: 'job-0', p_claim_token: 'lease-0', p_sent: false });
    rpc.mockResolvedValueOnce({ data: [{ ...jobs[0], claim_token: 'new-lease' }] });
    expect(await deliverCheckoutEmails(null)).toEqual({ sent: 1, failed: 0 });
    expect(send.mock.calls.at(-1)).toEqual(send.mock.calls[0]);
    expect(rpc).toHaveBeenLastCalledWith(complete, { p_job_id: 'job-0', p_claim_token: 'new-lease', p_sent: true });
  });

  it('requires the cron secret before claiming or sending queued messages', async () => {
    const url = 'https://example.org/api/cron/checkout-emails';
    expect((await GET(new Request(url))).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    const result = await GET(new Request(url, { headers: { authorization: 'Bearer test-secret' } }));
    expect(await result.json()).toEqual({ sent: 18, failed: 0 });
    expect(rpc).toHaveBeenNthCalledWith(1, 'claim_portal_checkout_email_jobs', { p_checkout_id: null });
  });
});

describe('checkout email retry backlog', () => {
  const claim = 'claim_portal_checkout_email_jobs';
  const backlog = Array.from({ length: 126 }, (_, i) => ({
    ...jobs[i % jobs.length], job_id: `backlog-${i}`, claim_token: `lease-${i}`,
  }));
  const run = () => GET(new Request('https://example.org/api/cron/checkout-emails', {
    headers: { authorization: 'Bearer test-secret' },
  }));

  it('drains seven 17-location checkouts across claim pages and includes failures in the totals', async () => {
    const remaining = [...backlog];
    rpc.mockReset().mockImplementation(async operation => ({
      data: operation === claim ? remaining.splice(0, 110) : true,
    }));
    send.mockResolvedValueOnce({ error: { name: 'validation_error', message: 'rejected' } });
    const response = await run();
    expect(response.status).toBe(207);
    expect(await response.json()).toEqual({ sent: 125, failed: 1 });
    expect(rpc.mock.calls.filter(([name]) => name === claim)).toHaveLength(2);
    expect(send).toHaveBeenCalledTimes(126);
    expect(new Set(send.mock.calls.map(([, options]) => options.idempotencyKey)).size).toBe(126);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('23-hour'), { page: 1, failed: 1 });
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('unconfirmed'), { jobIds: ['backlog-0'] });
  });

  it('stops before taking another lease if a second page is unlikely to finish', async () => {
    let elapsed = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
    rpc.mockReset().mockImplementation(async operation => {
      elapsed = 140_000;
      return { data: operation === claim ? backlog.slice(0, 110) : true };
    });
    const response = await run();
    expect(response.status).toBe(207);
    expect(await response.json()).toEqual({ sent: 110, failed: 0, incomplete: true });
    expect(rpc.mock.calls.filter(([name]) => name === claim)).toHaveLength(1);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('budget reached'), { sent: 110, failed: 0 });
  });

  it('reports a later claim failure without losing earlier acknowledgements', async () => {
    let page = 0;
    rpc.mockReset().mockImplementation(async operation => {
      if (operation !== claim) return { data: true };
      return ++page === 1 ? { data: backlog.slice(0, 110) } : { error: new Error('queue offline') };
    });
    const response = await run();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ sent: 110, failed: 0, error: 'Email queue unavailable' });
    expect(send).toHaveBeenCalledTimes(110);
  });
});
