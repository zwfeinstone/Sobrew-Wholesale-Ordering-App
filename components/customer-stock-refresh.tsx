'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { CartProductSnapshot } from '@/lib/cart';
import { portalStockVersion } from '@/lib/portal-stock-version';

/** Only pages displaying finite stock poll, and only while the tab is visible. */
export function CustomerStockRefresh({ enabled, products, cartStorageKey }: {
  enabled: boolean;
  products?: CartProductSnapshot[];
  cartStorageKey?: string;
}) {
  const router = useRouter();
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let lastRefresh = 0;
    let inFlight: AbortController | undefined;
    let version: string | undefined;
    const refresh = async () => {
      if (inFlight || document.visibilityState !== 'visible' || Date.now() - lastRefresh < 5000) return;
      lastRefresh = Date.now();
      // Admin order detail tracks additional fields and still needs the full refresh.
      if (!products || !cartStorageKey || !globalThis.crypto?.subtle) {
        router.refresh();
        return;
      }
      const controller = new AbortController();
      inFlight = controller;
      const timeout = window.setTimeout(() => controller.abort(), 15000);
      try {
        version ??= await portalStockVersion(products, cartStorageKey);
        const response = await fetch('/portal/stock-check', { cache: 'no-store', signal: controller.signal });
        if (response.redirected || response.status === 401 || response.status === 403) {
          if (!controller.signal.aborted) router.refresh();
          return;
        }
        if (!response.ok) throw new Error('Stock check unavailable');
        const result = await response.json();
        if (typeof result?.version !== 'string') throw new Error('Missing stock version');
        if (controller.signal.aborted) return;
        setUnavailable(false);
        if (result.version !== version) router.refresh();
      } catch {
        // Keep drafts intact through network errors. Submission still validates stock.
        if (inFlight) setUnavailable(true);
      } finally {
        window.clearTimeout(timeout);
        inFlight = undefined;
      }
    };
    const interval = window.setInterval(refresh, 30000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      inFlight?.abort();
      inFlight = undefined;
      window.clearInterval(interval);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [enabled, products, cartStorageKey, router]);
  return enabled && unavailable
    ? <p role="status" className="text-sm text-amber-900">Stock updates are delayed. We’ll check again shortly.</p>
    : null;
}
