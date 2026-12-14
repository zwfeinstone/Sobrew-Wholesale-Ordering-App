import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CustomerStockRefresh } from '@/components/customer-stock-refresh';

const state = vi.hoisted(() => ({
  cleanup: undefined as (() => void) | undefined,
  refresh: vi.fn(),
  setUnavailable: vi.fn(),
  fetch: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: state.refresh }) }));
vi.mock('@/lib/portal-stock-version', () => ({ portalStockVersion: async () => 'current' }));
vi.mock('react', async (original) => ({
  ...await original<typeof import('react')>(),
  useState: () => [false, state.setUnavailable],
  useEffect: (effect: () => (() => void) | undefined) => { state.cleanup = effect(); },
}));

const props = {
  enabled: true, cartStorageKey: 'sobrew-cart:user-a',
  products: [{ product_id: 'coffee', name: 'House Blend', price_cents: 3200 }],
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setInterval, clearInterval, setTimeout, clearTimeout }));
  vi.stubGlobal('fetch', state.fetch);
});
afterEach(() => {
  state.cleanup?.();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Customer stock updates', () => {
  it('refreshes only on a changed version and ignores hidden tabs and repeated focus events', async () => {
    state.fetch.mockResolvedValueOnce(Response.json({ version: 'current' }))
      .mockResolvedValueOnce(Response.json({ version: 'updated' }));
    CustomerStockRefresh(props);
    await vi.advanceTimersByTimeAsync(30000);
    expect(state.fetch).toHaveBeenCalledWith('/portal/stock-check', expect.objectContaining({ cache: 'no-store' }));
    expect(state.refresh).not.toHaveBeenCalled();
    Object.assign(document, { visibilityState: 'hidden' });
    await vi.advanceTimersByTimeAsync(30000);
    expect(state.fetch).toHaveBeenCalledTimes(1);
    Object.assign(document, { visibilityState: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(1);
    expect(state.fetch).toHaveBeenCalledTimes(2);
    expect(state.refresh).toHaveBeenCalledTimes(1);
  });

  it('leaves the draft in place during a temporary outage and retries', async () => {
    state.fetch.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(Response.json({ version: 'current' }));
    CustomerStockRefresh(props);
    await vi.advanceTimersByTimeAsync(30000);
    expect(state.setUnavailable).toHaveBeenLastCalledWith(true);
    await vi.advanceTimersByTimeAsync(30000);
    expect(state.setUnavailable).toHaveBeenLastCalledWith(false);
    expect(state.refresh).not.toHaveBeenCalled();
  });

  it('preserves admin refresh and stops checking while a submission is in progress', async () => {
    CustomerStockRefresh({ enabled: true });
    await vi.advanceTimersByTimeAsync(30000);
    expect(state.refresh).toHaveBeenCalledTimes(1);
    state.cleanup?.();
    CustomerStockRefresh({ ...props, enabled: false });
    await vi.advanceTimersByTimeAsync(30000);
    expect(state.refresh).toHaveBeenCalledTimes(1);
    expect(state.fetch).not.toHaveBeenCalled();
  });
});
