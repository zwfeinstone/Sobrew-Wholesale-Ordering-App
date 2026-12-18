import Link from 'next/link';
import { Suspense } from 'react';
import { PortalRestockWorkspace, RestockRecentOrder, RestockRecurringSummary } from '@/components/portal-restock-workspace';
import { requireUser } from '@/lib/auth';
import { cartStorageKeyForUser } from '@/lib/cart';
import { buildRecentOrderSummary } from '@/lib/portal-restock-data';
import { loadPortalRestockData } from '@/lib/portal-restock-loader';
import { createClient } from '@/lib/supabase/server';

type RestockData = Awaited<ReturnType<typeof loadPortalRestockData>>;

async function RecentOrder({ recentOrder, products, cartStorageKey }: Pick<RestockData, 'recentOrder' | 'products'> & { cartStorageKey: string }) {
  const order = await recentOrder;
  if (order === undefined) {
    return <Link className="restock-recent" href="/portal/orders">View order history</Link>;
  }
  return <RestockRecentOrder recentOrder={buildRecentOrderSummary(order, products)} products={products} cartStorageKey={cartStorageKey} />;
}

async function RecurringSummary({ recurringSummary }: Pick<RestockData, 'recurringSummary'>) {
  const summary = await recurringSummary;
  return summary
    ? <RestockRecurringSummary recurringSummary={summary} />
    : <Link className="restock-recurring" href="/portal/recurring-orders">Manage recurring orders</Link>;
}

export default async function PortalPage() {
  const { user, profile } = await requireUser();
  const supabase = await createClient();
  const centerId = profile.center_id ?? user.id;
  const cartStorageKey = cartStorageKeyForUser(user.id);
  const { products, locations, lastOrders, recentOrder, recurringSummary } = await loadPortalRestockData(supabase, centerId);
  const centerName = !profile.is_admin ? profile.center?.name?.trim() ?? '' : '';

  return (
    <PortalRestockWorkspace
      isAdmin={Boolean(profile.is_admin)}
      cartStorageKey={cartStorageKey}
      centerName={centerName}
      centerId={centerId}
      locations={locations}
      lastOrders={locations.length > 1 ? lastOrders : undefined}
      products={products}
      recentOrderSlot={locations.length <= 1 && (
        <Suspense fallback={<div className="restock-recent" role="status">Loading last order…</div>}>
          <RecentOrder recentOrder={recentOrder} products={products} cartStorageKey={cartStorageKey} />
        </Suspense>
      )}
      recurringSummarySlot={
        <Suspense fallback={<div className="restock-recurring" role="status">Checking schedule…</div>}>
          <RecurringSummary recurringSummary={recurringSummary} />
        </Suspense>
      }
    />
  );
}
