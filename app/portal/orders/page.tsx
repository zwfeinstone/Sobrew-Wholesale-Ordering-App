import Link from 'next/link';
import { OrderStatusBadge } from '@/components/order-status';
import { requireUser } from '@/lib/auth';
import { cartStorageKeyForUser } from '@/lib/cart';
import { createClient } from '@/lib/supabase/server';
import { formatAppDateTime, usd } from '@/lib/utils';
import { loadReorderCatalog, OrderReorder, SavedOrderLines } from './reorder';

const PAGE_SIZE = 25;

export default async function OrdersPage(
  props: {
    searchParams?: Promise<Record<string, string | string[] | undefined>>;
  }
) {
  const searchParams = await props.searchParams;
  const { user, profile } = await requireUser();
  const supabase = await createClient();
  const centerId = profile.center_id ?? user.id;
  const cartStorageKey = cartStorageKeyForUser(user.id);
  const pageParam = typeof searchParams?.page === 'string' ? Number(searchParams.page) : 1;
  const page = Number.isInteger(pageParam) && pageParam > 0 ? pageParam : 1;
  const from = (page - 1) * PAGE_SIZE;
  const { data: orderRows, error } = await supabase
    .from('orders')
    .select('id,status,subtotal_cents,created_at,order_items(product_id,product_name_snapshot,qty)')
    .eq('center_id', centerId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .range(from, from + PAGE_SIZE);

  const orders = (orderRows ?? []).slice(0, PAGE_SIZE);
  const hasNextPage = (orderRows?.length ?? 0) > PAGE_SIZE;
  // One shared lookup for the whole page, streamed separately from saved receipts.
  const catalog = orders.length ? loadReorderCatalog(supabase, centerId) : null;

  return (
    <div className="portal-order-history space-y-5">
      <header className="portal-history-heading flex flex-wrap items-center justify-between gap-3">
        <h1 className="page-title">Order history</h1>
        {page > 1 || hasNextPage ? (
          <nav className="flex items-center gap-3 text-sm" aria-label="Order history pages">
            {page > 1 ? <Link href={`/portal/orders?page=${page - 1}`} className="btn-secondary">Previous</Link> : null}
            <span>Page {page}</span>
            {hasNextPage ? <Link href={`/portal/orders?page=${page + 1}`} className="btn-secondary">Next</Link> : null}
          </nav>
        ) : null}
      </header>
      {error ? (
        <p role="alert" className="card text-sm text-red-800">
          We couldn’t load your order history. <Link className="underline" href={`/portal/orders?page=${page}`}>Try again</Link>
        </p>
      ) : !orders.length ? (
        <div className="empty-state">
          <p className="text-lg font-semibold text-slate-950">{page > 1 ? 'No more orders.' : 'No orders yet.'}</p>
          <Link href={page > 1 ? '/portal/orders' : '/portal'} className="btn-secondary mt-4 inline-flex">
            {page > 1 ? 'Back to recent orders' : 'Browse products'}
          </Link>
        </div>
      ) : (
        <section className="portal-history-list divide-y divide-slate-200" aria-label="Past orders">
          {orders.map((order) => (
            <article key={order.id} className="portal-history-row flex flex-col gap-3 py-4 md:flex-row md:items-center md:justify-between">
              <Link href={`/portal/orders/${order.id}`} className="block min-w-0 flex-1">
                <h2 className="text-base font-semibold text-slate-950">
                  {formatAppDateTime(order.created_at)} <span className="text-sm font-normal text-slate-600">#{order.id.slice(0, 8)}</span>
                </h2>
                <p className="mt-1 line-clamp-2 text-sm text-slate-600">
                  <SavedOrderLines lines={order.order_items} catalog={catalog} />
                </p>
              </Link>
              <div className="flex flex-wrap items-center justify-between gap-3 md:justify-end">
                <OrderStatusBadge status={order.status} />
                <span className="text-base font-semibold tabular-nums text-slate-950">{usd(order.subtotal_cents)}</span>
                {catalog ? (
                  <OrderReorder catalog={catalog} lines={order.order_items} storageKey={cartStorageKey} className="btn-secondary w-full sm:w-auto" />
                ) : null}
              </div>
            </article>
          ))}
        </section>
      )}
    </div>
  );
}
