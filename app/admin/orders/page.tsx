import { createPagePerformance } from '@/lib/page-performance';
import { PagePerformanceMarker } from '@/components/page-performance';
import { Archive, Download, ClipboardList, Trash2, ChevronDown, Ellipsis } from 'lucide-react';
import Link from 'next/link';
import { AdminOrderWorkspace, type AdminOrderRow } from '@/components/admin-order-workspace';
import StatusToast from '@/components/status-toast';
import { requireAdminSectionView } from '@/lib/admin-permissions';
import { createClient } from '@/lib/supabase/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { orderAddressLabel } from '@/lib/order-workflow';
import { ORDER_PREVIEW_SIZE } from '@/lib/order-queue';
import { formatAppDateTime } from '@/lib/utils';

function relatedOne<T>(value: T | T[] | null | undefined): T | null { return Array.isArray(value) ? value[0] ?? null : value ?? null; }
const messages: Record<string, { message: string; tone: 'success' | 'error' }> = {
  status_updated: { message: 'Order status updated.', tone: 'success' },
  status_error: { message: 'Order status could not be updated. Try again.', tone: 'error' },
  archive_success: { message: 'Selected orders archived.', tone: 'success' },
  archive_error: { message: 'Orders could not be archived. Refresh the list and try again.', tone: 'error' },
  archive_unavailable: { message: 'None of the selected orders are available to archive. Only active processing or shipped orders can be archived.', tone: 'error' },
  archive_selection_required: { message: 'Select at least one order to archive.', tone: 'error' },
  archive_selection_limit: { message: 'Select no more than 1,000 orders to archive at a time.', tone: 'error' },
  archive_denied: { message: 'Only superadmins can archive orders.', tone: 'error' },
  trash_error: { message: 'The order could not be moved. It has not been removed; try again.', tone: 'error' },
  trash_reason_required: { message: 'Enter a reason before removing an order.', tone: 'error' },
  admin_write_denied: { message: 'You do not have permission to edit orders.', tone: 'error' },
  ship_on_detail_required: { message: 'Open the order to complete fulfillment details.', tone: 'error' },
};

// Embed the two child collections to avoid the follow-up batches of IDs.
const orderFields = 'id,status,order_source,shopify_order_name,shopify_email,shopify_sync_status,order_kind,shipping_company,shipping_name,shipping_address1,shipping_address2,shipping_city,shipping_state,shipping_zip,shipping_country,created_at,subtotal_cents,notes,profiles(email),centers(name),order_items(product_name_snapshot,qty,line_total_cents,products(name,image_url)),schedules:recurring_orders!recurring_orders_source_order_id_fkey(id)';

async function loadOrders(supabase: Awaited<ReturnType<typeof createClient>>, limit: number): Promise<AdminOrderRow[] | null> {
  const { data, error } = await supabase.from('orders').select(orderFields)
    .is('archived_at', null).order('created_at', { ascending: false }).order('id').limit(limit);
  if (error) return null;
  return (data ?? []).map(order => {
    const lines = (order.order_items ?? []).map(item => ({
      name: item.product_name_snapshot || relatedOne(item.products)?.name || 'Unavailable product',
      qty: item.qty, total: item.line_total_cents, image: relatedOne(item.products)?.image_url,
    }));
    return {
      id: order.id, customerName: relatedOne(order.centers)?.name || order.shipping_company || order.shipping_name || 'Unknown customer',
      email: order.shopify_email || relatedOne(order.profiles)?.email || '', status: order.status || 'New', kind: order.order_kind,
      createdAt: order.created_at || '', placedLabel: formatAppDateTime(order.created_at), subtotal: order.subtotal_cents,
      source: order.order_source, shopifyOrderName: order.shopify_order_name, shopifySyncStatus: order.shopify_sync_status,
      recipient: order.shipping_name || order.shipping_company, address: orderAddressLabel(order), lines,
      notes: order.notes?.trim() || '', items: lines.length ? lines.map(line => `${line.name} x ${line.qty}`) : ['No items'],
      hasRecurring: Boolean(order.schedules?.length),
    };
  });
}

export default async function AdminOrdersPage(
  props: { searchParams: Promise<Record<string, string | string[] | undefined>> }
) {
  const timing = createPagePerformance('admin_orders');
  const searchParams = await props.searchParams;
  const current = await requireAdminSectionView('orders');
  timing.checkpoint('authentication');
  const supabase = await createClient();
  const statuses = ['New', 'Processing', 'Shipped'];
  const toast = typeof searchParams.toast === 'string' ? searchParams.toast : '';
  timing.checkpoint('preparation');
  const [shopifyImports, rows, ...countResults] = await Promise.all([
    getSupabaseAdmin().from('shopify_order_imports').select('id', { count: 'exact', head: true }).in('status', ['pending', 'error']),
    loadOrders(supabase, ORDER_PREVIEW_SIZE),
    ...statuses.map((status) => supabase.from('orders').select('id', { count: 'exact', head: true }).is('archived_at', null).eq('status', status)),
  ]);
  timing.checkpoint('orders_and_counts');
  if (!rows || countResults.some((result) => result.error)) throw new Error('Order queue could not be loaded.');
  const counts = Object.fromEntries(statuses.map((status, index) => [status, countResults[index].count ?? 0]));
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  // Stream the searchable list independently. Read a complete sorted snapshot,
  // not an offset that could skip an order if the queue changes between reads.
  const fullQueue = total > ORDER_PREVIEW_SIZE ? loadOrders(supabase, 1000).catch(() => null) : undefined;
  const message = messages[toast];
  const removed = ['order_trashed', 'delete_success', 'delete_success_with_recurring'].includes(toast);
  timing.checkpoint('calculations');
  const content = <div className="order-workspace">
    {message ? <StatusToast {...message} /> : null}
    {removed ? <StatusToast message="Order moved to Recently deleted. Its notes and history are recoverable." tone="success" actionHref="/admin/orders/trash" actionLabel="View & restore" persistent /> : null}
    <header className="sb-orders-heading">
      <div><h1 className="page-title">Orders</h1><span>{counts.New + counts.Processing} open</span></div>
      <div className="workspace-heading-actions">
        <a className="btn-secondary sb-wide-action" href="/api/export/orders"><Download aria-hidden="true" />Export CSV</a>
        <details className="workspace-menu">
          <summary className="btn-secondary" aria-label="More order tools"><span className="sb-wide-action">More <ChevronDown aria-hidden="true" /></span><Ellipsis className="sb-small-action" aria-hidden="true" /></summary>
          <div className="workspace-menu-items">
            {current.access.order_form.canView ? <Link className="workspace-menu-action sb-small-action" href="/admin/order-form" prefetch={false}><ClipboardList aria-hidden="true" />Order form</Link> : null}
            <a className="workspace-menu-action sb-small-action" href="/api/export/orders"><Download aria-hidden="true" />Export CSV</a>
            <Link className="workspace-menu-action" href="/admin/orders/shopify" prefetch={false}>Shopify imports</Link>
            {current.access.archived_orders.canView ? <Link className="workspace-menu-action" href="/admin/archived-orders" prefetch={false}><Archive aria-hidden="true" />Archived</Link> : null}
            {current.access.orders.canEdit ? <Link className="workspace-menu-action" href="/admin/orders/trash" prefetch={false}><Trash2 aria-hidden="true" />Recently deleted</Link> : null}
          </div>
        </details>
        {current.access.order_form.canView ? <Link className="btn-primary sb-wide-action" href="/admin/order-form" prefetch={false}><ClipboardList aria-hidden="true" />Order form</Link> : null}
      </div>
    </header>
    {total > 1000 ? <p className="workspace-notice" role="status">Showing the latest 1,000 active orders. Export orders for the complete list.</p> : null}
    {shopifyImports.error ? <p className="workspace-notice warning">Shopify import status is unavailable. <Link href="/admin/orders/shopify" className="workspace-text-link">Review Shopify setup</Link></p> : (shopifyImports.count ?? 0) > 0 ? <p className="workspace-notice warning">{shopifyImports.count} Shopify import{shopifyImports.count === 1 ? '' : 's'} need attention. <Link href="/admin/orders/shopify" className="workspace-text-link">Review imports</Link></p> : null}
    <AdminOrderWorkspace key={JSON.stringify([searchParams.q, searchParams.status])} viewer={current.user?.id} orders={rows} fullQueue={fullQueue} counts={counts} canArchive={current.isOwner} canEdit={current.access.orders.canEdit} initialQuery={typeof searchParams.q === 'string' ? searchParams.q : ''} initialStatus={typeof searchParams.status === 'string' && [...statuses, 'Open'].includes(searchParams.status) ? searchParams.status : ''} />
  </div>;
  timing.checkpoint('jsx_build');
  const sample = timing.finish({ orders: rows.length, items: rows.reduce((n, row) => n + (row.lines?.length ?? 0), 0) });
  return <>{sample ? <PagePerformanceMarker sample={sample} /> : null}{content}</>;
}
