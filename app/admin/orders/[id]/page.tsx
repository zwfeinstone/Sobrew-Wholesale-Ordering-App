import type { Database } from '@/lib/supabase/schema';
type OrderUpdate = Database['public']['Tables']['orders']['Update'];
import { notFound, redirect } from 'next/navigation';
import Link from 'next/link';
import { ProductThumbnail } from '@/components/product-thumbnail';
import { ChevronDown, List, MapPin, Truck } from 'lucide-react';
import { OrderStatusBadge } from '@/components/order-status';
import { OrderNotes } from '@/components/order-notes';
import { CustomerStockSummary } from '@/components/customer-stock-summary';
import { CustomerStockRefresh } from '@/components/customer-stock-refresh';
import { OrderTrashDialog } from '@/components/order-trash-dialog';
import OrderFulfillmentForm from '@/components/order-fulfillment-form';
import PrintOrderButton from '@/components/print-order-button';
import PendingSubmitButton from '@/components/pending-submit-button';
import { ProductBoxUsageFields, type ProductBoxInventoryOption, type ProductBoxRequiredLine } from '@/components/product-box-usage-fields';
import StatusToast from '@/components/status-toast';
import { requireAdminSectionEdit, requireAdminSectionView } from '@/lib/admin-permissions';
import { requireAdminWriteAccess } from '@/lib/admin-write-access';
import { getCenterLoginEmails } from '@/lib/center-logins';
import { loadCustomerStockBalances } from '@/lib/customer-stock';
import { isHeldStockReleaseForBilling, isZeroPriceHeldStockRelease } from '@/lib/held-stock-billing';
import { snapshotOrderCommissionForShipment } from '@/lib/commissions';
import { sendShippedEmail } from '@/lib/email';
import { centsFromDollars, isWholeCountQuantity, normalizeInventoryNumber, roundWholeCountQuantity } from '@/lib/inventory';
import { snapshotOrderCogsForShipment } from '@/lib/order-cogs';
import { donationCogsCentsForOrder, processingFeeCentsForOrder } from '@/lib/order-fees';
import { getOrderItemSummaries } from '@/lib/order-items';
import { orderAddressLabel, orderActivityLabel } from '@/lib/order-workflow';
import { fulfillShippedOrderBilling } from '@/lib/quickbooks';
import { shipmentTrackingLinesFromFormData } from '@/lib/shipment-tracking';
import { syncShopifyFulfillment, validateShopifyOrderForShipment } from '@/lib/shopify';
import { createClient } from '@/lib/supabase/server';
import { formatAppDateTime, usd } from '@/lib/utils';

export const maxDuration = 300;

const ORDER_STATUSES = ['New', 'Processing', 'Shipped'] as const;

type OrderStatus = (typeof ORDER_STATUSES)[number];

function isOrderStatus(value: string): value is OrderStatus {
  return ORDER_STATUSES.includes(value as OrderStatus);
}

function formatOrderTimestamp(value: string | null) {
  return formatAppDateTime(value);
}

function relatedOne<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

function productBoxLabel(item: { name: string | null; sku: string | null }) {
  return item.sku ? `${item.name || 'Box'} (${item.sku})` : item.name || 'Box';
}

function isBoxSku(value: string | null | undefined) {
  const sku = String(value ?? '').toUpperCase();
  return sku.startsWith('BOX-') || sku.startsWith('MAT-BOX-');
}

function fulfillmentLabel(value: unknown) {
  return value === 'local_delivery' ? 'Local delivery' : 'Carrier shipping';
}

function orderCustomerLabel(order: any) {
  return order.centers?.name || cleanText(order.shipping_company) || cleanText(order.shipping_name) || 'Unknown center';
}

function isMissingFulfillmentMethodColumn(error: unknown) {
  const message = String((error as { message?: unknown } | null)?.message ?? '');
  return message.includes('fulfillment_method') && (
    message.includes('does not exist') ||
    message.includes('schema cache') ||
    message.includes('Could not find')
  );
}

function cleanText(value: unknown) {
  return String(value ?? '').trim();
}

function orderToastHref(id: string, toast: string) {
  return id ? `/admin/orders/${id}?toast=${toast}` : `/admin/orders?toast=${toast}`;
}

async function updateStatus(formData: FormData) {
  'use server';
  const id = String(formData.get('id') ?? '').trim();
  const status = String(formData.get('status') ?? '').trim();
  await requireAdminWriteAccess(orderToastHref(id, 'admin_write_denied'), 'orders');

  if (!id || !isOrderStatus(status)) {
    console.error('[orders] invalid status update request', { orderId: id, requestedStatus: status });
    redirect(orderToastHref(id, 'status_error'));
  }

  const supabase = await createClient();
  if (status === 'Shipped') {
    redirect(orderToastHref(id, 'ship_on_detail_required'));
  }
  const orderUpdateResult = await supabase.from('orders').update({ status }).eq('id', id).neq('status', 'Shipped').is('archived_at', null).select('id');
  if (orderUpdateResult.error || !orderUpdateResult.data?.length) {
    console.error('[orders] status update failed', {
      code: orderUpdateResult.error?.code,
      details: orderUpdateResult.error?.details,
      message: orderUpdateResult.error?.message,
      orderId: id,
      requestedStatus: status,
    });
  }
  const query = new URLSearchParams({
    toast: orderUpdateResult.error || !orderUpdateResult.data?.length ? 'status_error' : 'status_updated',
  });
  redirect(`/admin/orders/${id}?${query.toString()}`);
}

async function shipOrder(formData: FormData) {
  'use server';
  const id = String(formData.get('id') ?? '');
  await requireAdminWriteAccess(id ? `/admin/orders/${id}?toast=admin_write_denied` : '/admin/orders?toast=admin_write_denied', 'orders');

  const supabase = await createClient();
  const shippingCostInput = String(formData.get('shipping_cost') ?? '').trim();
  if (!id) redirect('/admin/orders?toast=shipping_required');
  if (!shippingCostInput) redirect(`/admin/orders/${id}?toast=shipping_required`);
  let shippingCostCents = 0;
  try {
    shippingCostCents = centsFromDollars(shippingCostInput);
  } catch {
    redirect(`/admin/orders/${id}?toast=shipping_required`);
  }
  const fulfillmentMethod = String(formData.get('fulfillment_method') ?? '');
  const localDeliveryConfirmed = formData.get('local_delivery_zero_confirm') === 'on';
  const zeroBoxesConfirmed = formData.get('zero_boxes_confirmed') === 'on';
  const manualTrackingRows = fulfillmentMethod === 'carrier' ? shipmentTrackingLinesFromFormData(formData) : [];
  if (!['carrier', 'local_delivery'].includes(fulfillmentMethod)) redirect(`/admin/orders/${id}?toast=fulfillment_required`);
  if (fulfillmentMethod === 'carrier' && shippingCostCents <= 0) redirect(`/admin/orders/${id}?toast=shipping_required`);
  if (fulfillmentMethod === 'local_delivery' && shippingCostCents === 0 && !localDeliveryConfirmed) {
    redirect(`/admin/orders/${id}?toast=local_delivery_confirm_required`);
  }

  const { data: order } = await supabase
    .from('orders')
    .select('*,profiles(email,full_name),centers(name)')
    .eq('id', id)
    .single();
  if (!order || order.archived_at) redirect(`/admin/orders/${id}?toast=ship_error`);
  if (order.status === 'Shipped') redirect(`/admin/orders/${id}?toast=order_already_shipped`);
  if (fulfillmentMethod === 'carrier' && !manualTrackingRows.length) {
    redirect(`/admin/orders/${id}?toast=tracking_required`);
  }
  if (order.order_source === 'shopify') {
    const validation = await validateShopifyOrderForShipment(id);
    if (!validation.ok) redirect(`/admin/orders/${id}?toast=shopify_validation_failed`);
  }

  const { data: orderItems, error: orderItemsError } = await supabase
    .from('order_items')
    .select('id,qty,product_id,product_name_snapshot,unit_price_cents,line_total_cents,products(name,shipping_box_count_required)')
    .eq('order_id', id);

  if (orderItemsError) redirect(`/admin/orders/${id}?toast=ship_error`);
  const heldRelease = await isHeldStockReleaseForBilling(supabase, { ...order, order_items: orderItems });
  const processingFeeCents = heldRelease ? 0 : processingFeeCentsForOrder({ orderSource: order.order_source, subtotalCents: order.subtotal_cents, totalPaidCents: order.shopify_total_paid_cents });
  const donationCogsCents = heldRelease ? 0 : donationCogsCentsForOrder({
    orderSource: order.order_source,
    revenueCents: order.subtotal_cents,
    items: orderItems ?? [],
  });

  const requiredOrderItems = (orderItems ?? []).filter((item: any) => relatedOne(item.products)?.shipping_box_count_required);
  if (requiredOrderItems.length) {
    const { data: boxItems, error: boxItemsError } = await supabase
      .from('inventory_items')
      .select('id')
      .eq('item_type', 'material_supply')
      .eq('active', true)
      .or('sku.ilike.BOX-%,sku.ilike.MAT-BOX-%,name.ilike.%box%');

    if (boxItemsError) redirect(`/admin/orders/${id}?toast=ship_error`);
    const validBoxItemIds = new Set((boxItems ?? []).map((item: any) => String(item.id)));

    const boxItemIds = formData.getAll('box_inventory_item_id').map(String);
    const rawQuantities = formData.getAll('box_quantity').map((value) => String(value ?? '').trim());
    const quantities = rawQuantities.map((value) => Math.max(0, Number.parseFloat(value) || 0));
    const submittedUsageByBoxItem = new Map<string, number>();

    for (let index = 0; index < Math.max(boxItemIds.length, quantities.length); index += 1) {
      const boxItemId = boxItemIds[index];
      const quantityInput = rawQuantities[index] ?? '';
      const quantity = quantities[index] ?? 0;
      const anyFieldPresent = Boolean(boxItemId || quantityInput);
      if (!anyFieldPresent) continue;

      if (quantity <= 0) {
        if (fulfillmentMethod === 'local_delivery') continue;
        redirect(`/admin/orders/${id}?toast=zero_boxes_local_delivery_required`);
      }
      if (!isWholeCountQuantity(quantity)) redirect(`/admin/orders/${id}?toast=box_count_required`);

      if (!validBoxItemIds.size) redirect(`/admin/orders/${id}?toast=box_inventory_required`);
      if (!validBoxItemIds.has(boxItemId)) {
        redirect(`/admin/orders/${id}?toast=box_count_required`);
      }

      submittedUsageByBoxItem.set(boxItemId, (submittedUsageByBoxItem.get(boxItemId) ?? 0) + roundWholeCountQuantity(quantity));
    }

    const totalSubmittedQuantity = [...submittedUsageByBoxItem.values()].reduce((sum, quantity) => sum + quantity, 0);
    const requiredLines = (requiredOrderItems as any[]).map((item) => ({
      id: String(item.id),
      qty: Math.max(0, normalizeInventoryNumber(item.qty)),
    }));
    const totalRequiredQty = requiredLines.reduce((sum, item) => sum + item.qty, 0);
    if (totalRequiredQty <= 0) redirect(`/admin/orders/${id}?toast=box_count_required`);

    if (totalSubmittedQuantity <= 0) {
      if (fulfillmentMethod !== 'local_delivery') redirect(`/admin/orders/${id}?toast=zero_boxes_local_delivery_required`);
      if (!zeroBoxesConfirmed) redirect(`/admin/orders/${id}?toast=zero_boxes_confirm_required`);
    }

    const { data: savedUsages, error: savedUsagesError } = await supabase
      .from('order_item_shipping_boxes')
      .select('inventory_item_id,quantity,consumed_at')
      .eq('order_id', id);
    if (savedUsagesError) redirect(`/admin/orders/${id}?toast=box_usage_unavailable`);

    if ((savedUsages ?? []).some((usage) => usage.consumed_at)) {
      // A previous attempt already consumed boxes. Match the entire saved plan,
      // including its unconsumed remainder, before resuming the same snapshot.
      const savedUsageByBoxItem = new Map<string, number>();
      for (const usage of savedUsages ?? []) {
        const quantity = Number(usage.quantity);
        if (!usage.inventory_item_id || !Number.isFinite(quantity) || quantity <= 0) {
          redirect(`/admin/orders/${id}?toast=box_usage_changed`);
        }
        savedUsageByBoxItem.set(usage.inventory_item_id, (savedUsageByBoxItem.get(usage.inventory_item_id) ?? 0) + quantity);
      }
      const unchanged = savedUsageByBoxItem.size === submittedUsageByBoxItem.size
        && [...savedUsageByBoxItem].every(([boxItemId, quantity]) => submittedUsageByBoxItem.get(boxItemId) === quantity);
      if (!unchanged) redirect(`/admin/orders/${id}?toast=box_usage_changed`);
    } else {
      const deleteResult = await supabase
        .from('order_item_shipping_boxes')
        .delete()
        .eq('order_id', id)
        .is('consumed_at', null);
      if (deleteResult.error) redirect(`/admin/orders/${id}?toast=ship_error`);

      const primaryOrderItemId = requiredLines[0]?.id;
      const usageRows = primaryOrderItemId
        ? [...submittedUsageByBoxItem.entries()].map(([boxItemId, quantity]) => ({
          inventory_item_id: boxItemId,
          order_id: id,
          order_item_id: primaryOrderItemId,
          quantity,
        }))
        : [];

      if (usageRows.length) {
        const insertResult = await supabase.from('order_item_shipping_boxes').insert(usageRows);
        if (insertResult.error) redirect(`/admin/orders/${id}?toast=ship_error`);
      }

      for (const line of requiredLines) {
        const boxesUsed = line.id === primaryOrderItemId ? totalSubmittedQuantity : 0;
        const { error: itemError } = await supabase
          .from('order_items')
          .update({ shipping_boxes_used: boxesUsed })
          .eq('id', line.id);
        if (itemError) redirect(`/admin/orders/${id}?toast=ship_error`);
      }
    }
  }

  const cogsResult = await snapshotOrderCogsForShipment({
    donationCogsCents,
    orderId: id,
    orderSource: order.order_source,
    processingFeeCents,
    shippingCostCents,
    supabase,
  });

  if (cogsResult.error) {
    redirect(`/admin/orders/${id}?toast=ship_error`);
  }

  const shippedAt = new Date().toISOString();
  const commissionResult = await snapshotOrderCommissionForShipment({
    orderId: id,
    shippedAt,
    shippingCostCents,
  });

  if (commissionResult.error) {
    console.error('[orders] commission snapshot failed', commissionResult.error);
    redirect(`/admin/orders/${id}?toast=ship_error`);
  }

  const orderUpdatePayload: OrderUpdate = {
    donation_cogs_cents: donationCogsCents,
    fulfillment_method: fulfillmentMethod,
    processing_fee_cents: processingFeeCents,
    shipping_cost_cents: shippingCostCents,
    shipping_tracking_numbers: manualTrackingRows.map((row) => row.trackingCode),
    shipped_at: shippedAt,
    status: 'Shipped',
  };
  let orderUpdateResult = await supabase
    .from('orders')
    .update(orderUpdatePayload)
    .eq('id', id)
    .neq('status', 'Shipped')
    .select('id');

  if (orderUpdateResult.error && isMissingFulfillmentMethodColumn(orderUpdateResult.error)) {
    const fallbackPayload = { ...orderUpdatePayload };
    delete fallbackPayload.fulfillment_method;
    orderUpdateResult = await supabase
      .from('orders')
      .update(fallbackPayload)
      .eq('id', id)
      .neq('status', 'Shipped')
      .select('id');
  }

  if (orderUpdateResult.error) {
    if (orderUpdateResult.error) console.error('[orders] shipment status update failed', orderUpdateResult.error);
    redirect(`/admin/orders/${id}?toast=ship_error`);
  }

  const claimedShipment = Boolean(orderUpdateResult.data?.length);
  if (!claimedShipment) redirect(`/admin/orders/${id}?toast=order_already_shipped`);

  // Shopify already collected payment. Its fulfillment sends the shipping
  // notification; do not create a QuickBooks invoice or send a second email.
  if (order.order_source === 'shopify') {
    const result = await syncShopifyFulfillment(id);
    redirect(`/admin/orders/${id}?toast=${result.status === 'synced' ? 'shopify_shipped' : 'shopify_sync_failed'}`);
  }

  const billing = (async () => {
    try {
      const billingResult = await fulfillShippedOrderBilling(id);
      if (billingResult.status === 'error') {
        console.error('[orders] shipment billing failed', { orderId: id, error: billingResult.error });
      }
      return billingResult.status;
    } catch (error) {
      console.error('[orders] shipment billing failed', { orderId: id, error });
      return 'error' as const;
    }
  })();

  const shippingEmail = (async () => {
    try {
      const items = await getOrderItemSummaries(supabase, id);
      const centerEmails = await getCenterLoginEmails(supabase, (order as any).center_id);
      const orderProfile = relatedOne((order as any).profiles);
      const orderCenter = relatedOne((order as any).centers);
      const emailResult = await sendShippedEmail(
        centerEmails.length ? centerEmails : orderProfile?.email,
        items,
        manualTrackingRows,
        {
          customerName: orderCenter?.name ?? orderProfile?.full_name,
          destination: [order.shipping_name, orderAddressLabel(order)].filter(Boolean).join(' · '),
          orderId: id,
          shippedAt,
          notes: order.notes,
        },
      );
      return emailResult.ok;
    } catch (error) {
      console.error('[orders] shipment email failed', { orderId: id, error });
      return false;
    }
  })();
  const [billingStatus, shippingEmailSent] = await Promise.all([billing, shippingEmail]);

  const toast = billingStatus === 'error'
    ? shippingEmailSent ? 'order_shipped_billing_failed' : 'order_shipped_billing_and_email_failed'
    : !shippingEmailSent
      ? 'order_shipped_email_failed'
      : billingStatus === 'paid'
        ? 'order_shipped_paid'
        : billingStatus === 'invoiced'
          ? 'order_shipped_invoiced'
          : 'order_shipped';
  redirect(`/admin/orders/${id}?toast=${toast}`);
}

async function retryShopifyShipment(formData: FormData) {
  'use server';
  const id = cleanText(formData.get('id'));
  await requireAdminWriteAccess(orderToastHref(id, 'admin_write_denied'), 'orders');
  if (!id) redirect('/admin/orders');
  const result = await syncShopifyFulfillment(id);
  redirect(orderToastHref(id, result.status === 'synced' ? 'shopify_shipped' : 'shopify_sync_failed'));
}

async function recheckShopifyOrder(formData: FormData) {
  'use server';
  const id = cleanText(formData.get('id'));
  await requireAdminWriteAccess(orderToastHref(id, 'admin_write_denied'), 'orders');
  if (!id) redirect('/admin/orders');
  const supabase = await createClient();
  const { data: order, error } = await supabase.from('orders').select('id,order_source,status,archived_at').eq('id', id).single();
  if (error || !order || order.order_source !== 'shopify' || order.status === 'Shipped' || order.archived_at) {
    redirect(orderToastHref(id, 'shopify_validation_failed'));
  }
  const result = await validateShopifyOrderForShipment(id);
  redirect(orderToastHref(id, result.ok ? 'shopify_verified' : 'shopify_validation_failed'));
}

async function archiveOrder(formData: FormData) {
  'use server';
  const id = String(formData.get('id') ?? '');
  const current = await requireAdminSectionEdit('orders', id ? `/admin/orders/${id}?toast=admin_write_denied` : '/admin/orders?toast=admin_write_denied');
  if (!current.isOwner) redirect(id ? `/admin/orders/${id}?toast=archive_denied` : '/admin/orders?toast=archive_denied');

  const supabase = await createClient();
  if (!id) redirect('/admin/orders?toast=archive_error');

  const { data: order } = await supabase.from('orders').select('id,status,archived_at').eq('id', id).single();
  if (!order || order.archived_at || (order.status !== 'Processing' && order.status !== 'Shipped')) {
    redirect(`/admin/orders/${id}?toast=archive_error`);
  }

  const archiveResult = await supabase.from('orders').update({ archived_at: new Date().toISOString() }).eq('id', id).is('archived_at', null).select('id');
  redirect(`/admin/orders/${id}?toast=${archiveResult.error || !archiveResult.data?.length ? 'archive_error' : 'archive_success'}`);
}

async function saveDelivery(formData: FormData) {
  'use server';
  const id = cleanText(formData.get('id'));
  await requireAdminWriteAccess(orderToastHref(id, 'admin_write_denied'), 'orders');
  const supabase = await createClient();
  const { data: order } = await supabase.from('orders').select('id,status,archived_at,center_id').eq('id', id).single();
  if (!order || order.status === 'Shipped' || order.archived_at) redirect(orderToastHref(id, 'delivery_error'));
  const update: OrderUpdate = {};
  const locationId = cleanText(formData.get('location_id'));
  if (locationId) {
    const { data: location } = await supabase.from('center_locations').select('*').eq('id', locationId).eq('center_id', order.center_id!).eq('is_active', true).single();
    if (!location) redirect(orderToastHref(id, 'delivery_error'));
    Object.assign(update, { center_location_id: location.id, shipping_address1: location.address1, shipping_address2: location.address2, shipping_city: location.city, shipping_state: location.state, shipping_zip: location.zip });
  } else {
    for (const field of ['shipping_name','shipping_company','shipping_address1','shipping_address2','shipping_city','shipping_state','shipping_zip','shipping_country'] as const) update[field] = cleanText(formData.get(field)) || null;
  }
  const result = await supabase.from('orders').update(update).eq('id', id).neq('status','Shipped').is('archived_at',null).select('id');
  redirect(orderToastHref(id, result.error || !result.data?.length ? 'delivery_error' : 'delivery_updated'));
}

async function saveNotes(formData: FormData) {
  'use server';
  const id = cleanText(formData.get('id'));
  await requireAdminWriteAccess(orderToastHref(id, 'admin_write_denied'), 'orders');
  const notes = cleanText(formData.get('notes'));
  if (notes.length > 10000) redirect(orderToastHref(id, 'notes_error'));
  const supabase = await createClient();
  const result = await supabase.from('orders').update({ notes }).eq('id', id).select('id');
  redirect(orderToastHref(id, result.error || !result.data?.length ? 'notes_error' : 'notes_updated'));
}

export default async function AdminOrderDetail(
  props: {
    params: Promise<{ id: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
  }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const current = await requireAdminSectionView('orders');
  const canArchiveOrders = current.isOwner;
  const supabase = await createClient();
  const toast = typeof searchParams.toast === 'string' ? searchParams.toast : '';
  const { data: order } = await supabase.from('orders').select('*,profiles(email,full_name),centers(name)').eq('id', params.id).single();
  if (!order) return notFound();
  const [
    itemsResult,
    shippingBoxUsagesResult,
    boxItemsResult,
    { data: heldSales, error: heldSalesError },
    { count: recurringCount },
    { data: locations },
    activityResult,
  ] = await Promise.all([
    supabase.from('order_items').select('id,qty,unit_price_cents,line_total_cents,product_id,product_name_snapshot,shipping_boxes_used,cogs_product_cents,cogs_shipping_cents,cogs_processing_fee_cents,cogs_donation_cents,cogs_total_cents,cogs_source,cogs_estimated,cogs_snapshot_at,products(name,shipping_box_count_required,image_url)').eq('order_id', order.id),
    supabase.from('order_item_shipping_boxes').select('order_item_id,inventory_item_id,quantity,total_cost_cents,cogs_estimated,inventory_items(name,sku)').eq('order_id', order.id),
    supabase.from('inventory_items').select('id,name,sku').eq('item_type', 'material_supply').eq('active', true).or('sku.ilike.BOX-%,sku.ilike.MAT-BOX-%,name.ilike.%box%').order('name', { ascending: true }),
    supabase.from('held_stock_sales').select('*').eq('order_id', order.id),
    supabase.from('recurring_orders').select('id', { count: 'exact', head: true }).eq('source_order_id', order.id),
    order.center_id ? supabase.from('center_locations').select('*').eq('center_id', order.center_id).eq('is_active', true).order('name') : Promise.resolve({ data: [] }),
    supabase.from('order_activity').select('*').eq('order_id', order.id).order('created_at', { ascending: false }).limit(50),
  ]);
  const items = itemsResult.data ?? [];
  const productIds = [...new Set(items.map(item => item.product_id).filter((id): id is string => Boolean(id)))];
  const { data: stockAllocations, error: stockError } = productIds.length
    ? await supabase.from('customer_stock_product_allocations').select('*').in('product_id', productIds)
    : { data: [], error: null };
  if (heldSalesError || stockError) throw new Error('Unable to load held inventory details.');
  const heldSale = heldSales?.[0];
  const heldRelease = isZeroPriceHeldStockRelease({ ...order, order_items: items }, stockAllocations ?? []);
  const productStockBalances = stockAllocations?.length && order.center_id
    ? (await loadCustomerStockBalances(supabase, order.center_id)).filter(balance => productIds.includes(balance.product_id))
    : [];
  const stockBalances = [...new Map(productStockBalances.map(balance => [balance.allocation_id, balance])).values()];
  const allocationIds = [...new Set((stockAllocations ?? []).map(allocation => allocation.allocation_id))];
  const { data: batchProducts, error: batchProductsError } = allocationIds.length
    ? await supabase.from('customer_stock_product_allocations').select('allocation_id,product_id').in('allocation_id', allocationIds)
    : { data: [], error: null };
  if (batchProductsError) throw new Error('Unable to load shared batch products.');
  const batchAllocationByProduct = new Map((batchProducts ?? []).map(product => [product.product_id, product.allocation_id]));
  const { data: batchCostItems, error: batchCostError } = batchAllocationByProduct.size
    ? await supabase.from('order_items').select('order_id,product_id,cogs_total_cents,orders(status,archived_at)').in('product_id', [...batchAllocationByProduct.keys()])
    : { data: [], error: null };
  if (batchCostError) throw new Error('Unable to load custom batch expenses.');
  const batchCosts = new Map(allocationIds.map(allocationId => [allocationId,
    (batchCostItems ?? []).filter(item => item.product_id && batchAllocationByProduct.get(item.product_id) === allocationId && relatedOne(item.orders)?.status === 'Shipped')
      .reduce((sum, item) => sum + normalizeInventoryNumber(item.cogs_total_cents), 0)]));
  const shippingBoxUsages = shippingBoxUsagesResult.error ? [] : (shippingBoxUsagesResult.data ?? []);
  const boxItems = boxItemsResult.error ? [] : (boxItemsResult.data ?? []);
  const orderNotes = typeof order.notes === 'string' ? order.notes.trim() : '';
  const requiredBoxItems = (items ?? []).filter((item: any) => relatedOne(item.products)?.shipping_box_count_required);
  const productBoxRequiredLines: ProductBoxRequiredLine[] = requiredBoxItems.map((item: any) => {
    const product = relatedOne(item.products);
    return {
      id: item.id,
      label: `${product?.name || item.product_name_snapshot || 'Unknown product'} x ${item.qty}`,
    };
  });
  const nonRequiredBoxRecipeProductIds = [
    ...new Set(
      (items as any[])
        .filter((item) => item.product_id && !relatedOne(item.products)?.shipping_box_count_required)
        .map((item) => String(item.product_id))
    ),
  ];
  const { data: nonRequiredBoxRecipes } = productBoxRequiredLines.length && nonRequiredBoxRecipeProductIds.length
    ? await supabase
        .from('product_recipes')
        .select('product_id,product_recipe_components(component_role,inventory_items(sku))')
        .in('product_id', nonRequiredBoxRecipeProductIds)
    : { data: [] };
  const recipeBoxProductIds = new Set(
    ((nonRequiredBoxRecipes ?? []) as any[])
      .filter((recipe) => (recipe.product_recipe_components ?? []).some((component: any) => {
        const componentItem = relatedOne(component.inventory_items);
        return component.component_role === 'box' || isBoxSku(componentItem?.sku);
      }))
      .map((recipe) => String(recipe.product_id))
  );
  const recipeBoxCoveredLabels = [
    ...new Set(
      (items as any[])
        .filter((item) => item.product_id && recipeBoxProductIds.has(String(item.product_id)))
        .map((item) => {
          const product = relatedOne(item.products);
          return `${product?.name || item.product_name_snapshot || 'Unknown product'} x ${item.qty}`;
        })
    ),
  ];
  const productBoxOptions: ProductBoxInventoryOption[] = (boxItems as any[]).map((item) => ({
    id: item.id,
    label: productBoxLabel(item),
  }));
  const processingFeePreviewCents = heldSale?.processing_fee_cents ?? (heldRelease ? 0 : processingFeeCentsForOrder({ orderSource: order.order_source, subtotalCents: order.subtotal_cents, totalPaidCents: order.shopify_total_paid_cents }));
  const donationCogsPreviewCents = heldSale?.donation_cogs_cents ?? (heldRelease ? 0 : donationCogsCentsForOrder({
    orderSource: order.order_source,
    revenueCents: order.subtotal_cents,
    items,
  }));
  const fulfillmentMethod = order.fulfillment_method === 'local_delivery' ? 'local_delivery' : 'carrier';
  const shippingBoxSummaryByItem = new Map<string, { label: string; quantity: number }>();
  for (const usage of shippingBoxUsages as any[]) {
    const boxItem = relatedOne(usage.inventory_items);
    const label = productBoxLabel(boxItem ?? { name: null, sku: null });
    const key = String(usage.inventory_item_id ?? label);
    const current = shippingBoxSummaryByItem.get(key) ?? { label, quantity: 0 };
    current.quantity += Math.max(0, normalizeInventoryNumber(usage.quantity));
    shippingBoxSummaryByItem.set(key, current);
  }
  const shippingBoxSummary = [...shippingBoxSummaryByItem.values()].sort((a, b) => a.label.localeCompare(b.label));
  const savedBoxUsages = [...shippingBoxSummaryByItem].map(([inventoryItemId, usage]) => ({ inventoryItemId, quantity: usage.quantity }));

  const quantity = items.reduce((sum, item) => sum + item.qty, 0);
  const canEdit = current.isOwner || current.access.orders.canEdit;
  const editableDelivery = canEdit && order.status !== 'Shipped' && !order.archived_at;
  const additionalToasts: Record<string, [string, 'success' | 'error']> = {
    order_restored: ['Order restored. Linked recurring schedules remain paused.', 'success'],
    delivery_updated: ['Delivery address updated.', 'success'], delivery_error: ['Delivery address was not saved. Check the location and order status.', 'error'],
    notes_updated: ['Delivery notes saved.', 'success'], notes_error: ['Delivery notes were not saved.', 'error'],
    order_already_shipped: ['This order is already shipped. No additional billing or shipping email was triggered.', 'success'],
    order_shipped_paid: ['Order shipped, payment recorded through QuickBooks, and shipping email sent.', 'success'],
    order_shipped_invoiced: ['Order shipped, QuickBooks PDF invoice sent, and shipping email sent.', 'success'],
    order_shipped_email_failed: ['Order shipped, but the shipping email failed. Do not ship it again; contact the customer directly.', 'error'],
    order_shipped_billing_failed: ['Order shipped and shipping email sent, but QuickBooks billing needs attention. Review Invoicing before retrying billing. Do not ship it again.', 'error'],
    order_shipped_billing_and_email_failed: ['Order shipped, but QuickBooks billing needs attention and the shipping email failed. Review Invoicing and contact the customer. Do not ship it again.', 'error'],
    shopify_shipped: [fulfillmentMethod === 'carrier' ? 'Order shipped and tracking synced to Shopify. No invoice is needed.' : 'Local delivery / pickup marked fulfilled in Shopify. No invoice is needed.', 'success'],
    shopify_sync_failed: ['Fulfillment saved in the portal. Shopify needs attention; use Retry Shopify sync below.', 'error'],
    shopify_verified: ['Shopify verified. This order is ready to ship.', 'success'],
    shopify_validation_failed: ['The order could not be verified for shipping in Shopify. Review the Shopify message below and try again.', 'error'],
    box_usage_unavailable: ['Saved box usage could not be checked. Try again before shipping.', 'error'],
    box_usage_changed: ['Boxes were already consumed during an earlier shipping attempt. Use the same box types and quantities shown on this order to retry, or review the saved packaging before making changes.', 'error'],
  };

  return <div className="order-detail-workspace space-y-6">

      {toast === 'status_updated' ? <StatusToast message="Order status updated." tone="success" /> : null}
      {toast === 'status_error' ? <StatusToast message="Order status update failed." tone="error" /> : null}
      {toast === 'ship_on_detail_required' ? <StatusToast message="Use the shipping form to enter shipping cost before marking this order shipped." tone="error" /> : null}
      {toast === 'shipping_required' ? <StatusToast message="Carrier shipping requires a shipping cost greater than $0.00." tone="error" /> : null}
      {toast === 'tracking_required' ? <StatusToast message="Carrier shipping requires at least one tracking number." tone="error" /> : null}
      {toast === 'fulfillment_required' ? <StatusToast message="Choose carrier shipping or local delivery before marking this order shipped." tone="error" /> : null}
      {toast === 'local_delivery_confirm_required' ? <StatusToast message="Confirm this was a local delivery before recording $0.00 shipping." tone="error" /> : null}
      {toast === 'zero_boxes_local_delivery_required' ? <StatusToast message="0 boxes is only allowed when fulfillment method is Local delivery." tone="error" /> : null}
      {toast === 'zero_boxes_confirm_required' ? <StatusToast message="Confirm this local delivery has 0 boxes before marking it shipped." tone="error" /> : null}
      {toast === 'box_count_required' ? <StatusToast message="Product box size and quantity are required unless this is a confirmed local delivery with 0 boxes." tone="error" /> : null}
      {toast === 'box_inventory_required' ? <StatusToast message="Create or receive an active box material before shipping this order." tone="error" /> : null}
      {toast === 'order_shipped' ? <StatusToast message="Order shipped, COGS recorded, and customer email sent." tone="success" /> : null}
      {toast === 'ship_error' ? <StatusToast message="Unable to ship this order." tone="error" /> : null}
      {toast === 'archive_success' ? <StatusToast message="Order archived." tone="success" /> : null}
      {toast === 'archive_error' ? <StatusToast message="Unable to archive this order." tone="error" /> : null}
      {toast === 'archive_denied' ? <StatusToast message="Only superadmins can archive orders." tone="error" /> : null}
      {toast === 'delete_error' ? <StatusToast message="Unable to delete this order." tone="error" /> : null}
      {toast === 'admin_write_denied' ? <StatusToast message="You do not have permission to edit orders." tone="error" /> : null}
      {toast === 'sample_order_created' ? <StatusToast message="Sample order created for production." tone="success" /> : null}

    {additionalToasts[toast] ? <StatusToast message={additionalToasts[toast][0]} tone={additionalToasts[toast][1]} /> : null}
    <header className="sb-detail-heading">
      <div className="sb-detail-title">
        <h1 className="page-title">{orderCustomerLabel(order)}</h1>
        {editableDelivery ? <form action={updateStatus} className="sb-status-edit" data-status={order.status}><input type="hidden" name="id" value={order.id} /><label className="sr-only" htmlFor="order-status">Order status</label><select id="order-status" className="input" name="status" defaultValue={order.status || 'New'}><option>New</option><option>Processing</option></select><PendingSubmitButton className="btn-secondary" label="Update" pendingLabel="Saving..." /></form> : <OrderStatusBadge status={order.status} />}
      </div>
      <div className="workspace-heading-actions">
        <PrintOrderButton />
        {canEdit && !heldSale ? <details className="workspace-menu">
          <summary className="btn-secondary">More <ChevronDown /></summary>
          <div className="workspace-menu-items">
          {canArchiveOrders && !heldSale && !order.archived_at && ['Processing','Shipped'].includes(order.status || '') ? <form action={archiveOrder}><input type="hidden" name="id" value={order.id} /><PendingSubmitButton className="workspace-menu-action" label="Archive order" pendingLabel="Archiving..." /></form> : null}
          {canEdit && !heldSale ? <OrderTrashDialog orderId={order.id} customerName={orderCustomerLabel(order)} hasRecurring={(recurringCount ?? 0) > 0} className="workspace-menu-action" /> : null}
          </div>
        </details> : null}
      </div>
      <p>Order #{order.id.slice(0, 8).toUpperCase()} · {formatOrderTimestamp(order.created_at)} · {order.order_kind === 'prospecting_sample' ? 'Sample order' : order.order_source === 'shopify' ? 'Shopify' : 'Wholesale'}</p>
    </header>
    {stockBalances.length ? <section className="order-detail-section" aria-label="Customer held inventory">
      <CustomerStockRefresh enabled />
      <h2 className="text-lg font-semibold">Customer held inventory</h2>
      <p className="mt-2 text-sm text-slate-600">{heldSale ? 'Billed and held at Sobrew. The initial Shipped status closes the sale; physical deliveries are recorded on later release orders.' : 'Release of previously billed bags. Sobrew covers the boxes and freight; no additional charge for these bags.'}</p>
      {stockBalances.map(balance => {
        const allocation = stockAllocations?.find(row => row.allocation_id === balance.allocation_id);
        return <div key={balance.allocation_id}>
          <CustomerStockSummary balance={balance} productName={items.find(item => item.product_id === balance.product_id)?.product_name_snapshot ?? undefined} />
          <p className="mt-2 text-sm">Recorded batch costs, including shipped releases: <strong>{usd(Math.round(batchCosts.get(balance.allocation_id) ?? 0))}</strong>. Future delivery costs are pending.</p>
          {allocation && allocation.initial_order_id !== order.id ? <Link className="text-sm underline" href={`/admin/orders/${allocation.initial_order_id}`}>View original batch sale</Link> : null}
        </div>;
      })}
    </section> : null}
    {order.order_source === 'shopify' ? <section className="order-detail-section space-y-2" aria-label="Shopify order">
      <p className="font-semibold">Shopify {order.shopify_order_name} <span className="workspace-badge">Paid in Shopify</span></p>
      <p className="text-sm text-slate-600">No invoice or additional payment is needed.</p>
      <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <div><dt className="text-slate-500">Original merchandise revenue</dt><dd className="font-semibold">{usd(order.subtotal_cents)}</dd></div>
        <div><dt className="text-slate-500">Original shipping collected (revenue)</dt><dd className="font-semibold">{order.shopify_shipping_collected_cents == null ? 'Not imported' : usd(order.shopify_shipping_collected_cents)}</dd></div>
        <div><dt className="text-slate-500">Original sales tax collected (liability)</dt><dd className="font-semibold">{order.shopify_tax_collected_cents == null ? 'Not imported' : usd(order.shopify_tax_collected_cents)}</dd></div>
        <div><dt className="text-slate-500">Original customer payment before refunds</dt><dd className="font-semibold">{order.shopify_total_paid_cents == null ? 'Not imported' : usd(order.shopify_total_paid_cents)}</dd></div>
      </dl>
      <p className="text-sm text-amber-800">Original checkout amounts only. Later refunds, returns, chargebacks and tax remittances are excluded; reconcile those adjustments in Shopify and accounting.</p>
      <p className="text-sm text-slate-600">Customer shipping is revenue. Enter the actual carrier cost separately in fulfillment. Sales tax is excluded from revenue and COGS.</p>
      {order.shopify_total_paid_cents == null ? <p className="text-sm text-amber-800">Checkout totals have not been imported for this older order. The processing fee estimate currently uses merchandise only.</p> : null}
      {order.status === 'Shipped' ? <p className="text-sm">{order.shopify_sync_status === 'synced' ? fulfillmentMethod === 'carrier' ? 'Shipment and tracking synced to Shopify.' : 'Local delivery / pickup fulfilled in Shopify.' : 'Fulfillment saved. Shopify sync is pending.'}</p> : null}
      {order.shopify_sync_error ? <p className="text-sm text-rose-700" role="alert">{order.shopify_sync_error}</p> : null}
      {editableDelivery ? <form action={recheckShopifyOrder}><input type="hidden" name="id" value={order.id} /><PendingSubmitButton className="btn-secondary" label="Recheck Shopify" pendingLabel="Checking Shopify..." /></form> : null}
      {canEdit && order.status === 'Shipped' && order.shopify_sync_status !== 'synced' ? <form action={retryShopifyShipment}><input type="hidden" name="id" value={order.id} /><PendingSubmitButton className="btn-secondary" label="Retry Shopify sync" pendingLabel="Syncing..." /></form> : null}
    </section> : null}
    {order.order_kind !== 'prospecting_sample' && !heldRelease && items.some(item => item.unit_price_cents === 0) ? <p className="workspace-notice warning">This standard order includes $0 items. Verify that complimentary pricing is intentional before fulfillment.</p> : null}
    {order.archived_at ? <p className="workspace-notice">Archived {formatOrderTimestamp(order.archived_at)}</p> : null}
    <div className="order-detail-columns">
      <div className="min-w-0 space-y-6">
        <section className="order-detail-section sb-detail-products">
          <header><h2>Products</h2><span>{quantity} {quantity === 1 ? 'item' : 'items'}</span></header>
          {items.map(item => {
            const product = relatedOne(item.products);
            return <div key={item.id}>
              <ProductThumbnail width={74} height={82} sizes="74px" src={product?.image_url} name={item.product_name_snapshot || product?.name || ''} />
              <div><strong>{item.product_name_snapshot || product?.name || 'Unknown product'}</strong>
                {item.cogs_snapshot_at ? <p className="mt-1 text-xs text-slate-500">COGS {usd(Math.round(normalizeInventoryNumber(item.cogs_total_cents)))} ({item.cogs_estimated ? 'estimated' : 'actual'})</p> : null}
              </div>
              <span>{item.qty} × {usd(item.unit_price_cents)}</span>
              <strong>{usd(item.line_total_cents)}</strong>
            </div>;
          })}
          <footer><strong>Subtotal</strong><strong>{usd(order.subtotal_cents)}</strong></footer>
        </section>
        <section id="delivery-address" className="order-detail-section">
          <h2 className="text-lg font-semibold"><MapPin /> Delivery address (optional)</h2>
          <p className="mt-3 font-medium">{order.shipping_company || order.shipping_name || 'Recipient missing'}</p>
          {order.shipping_company && order.shipping_name ? <p className="text-sm">{order.shipping_name}</p> : null}
          <p className="mt-1 text-sm text-slate-600">{orderAddressLabel(order) || 'No delivery address on this order'}</p>
          {editableDelivery ? <details className="mt-4"><summary className="cursor-pointer text-sm font-semibold">Edit address</summary>
            {locations?.length ? <form action={saveDelivery} className="flex flex-wrap items-end gap-3 mt-4"><input type="hidden" name="id" value={order.id} /><label className="workspace-field flex-1">Saved location<select className="input" name="location_id" required defaultValue=""><option value="" disabled>Select location</option>{locations.map(location => <option key={location.id} value={location.id}>{location.name} - {location.address1}</option>)}</select></label><PendingSubmitButton className="btn-secondary" label="Use location" pendingLabel="Saving..." /></form> : null}
            <form action={saveDelivery} className="delivery-grid mt-4"><input type="hidden" name="id" value={order.id} />
              {([['shipping_name','Recipient'],['shipping_company','Company'],['shipping_address1','Street address'],['shipping_address2','Apartment / suite'],['shipping_city','City'],['shipping_state','State'],['shipping_zip','ZIP'],['shipping_country','Country code']] as const).map(([field,label]) => <label key={field} className="workspace-field">{label}<input className="input" name={field} defaultValue={order[field] || ''} /></label>)}
              <div><PendingSubmitButton className="btn-secondary" label="Save address" pendingLabel="Saving..." /></div>
            </form>
          </details> : null}
          <OrderNotes notes={orderNotes} />
          {canEdit ? <details className="mt-3">
            <summary className="cursor-pointer text-sm font-semibold">{orderNotes ? 'Edit delivery notes' : 'Add delivery notes'}</summary>
            <form action={saveNotes} className="space-y-3 mt-3">
              <input type="hidden" name="id" value={order.id} />
              <label className="sr-only" htmlFor="delivery-notes">Delivery notes</label>
              <textarea className="input" id="delivery-notes" name="notes" rows={3} maxLength={10000} defaultValue={order.notes || ''} />
              <PendingSubmitButton className="btn-secondary" label="Save notes" pendingLabel="Saving..." />
            </form>
          </details> : !orderNotes ? <p className="mt-2 text-sm text-slate-500">No delivery notes</p> : null}
        </section>
        <details className="order-detail-section print-hidden sb-activity" id="activity">
          <summary><List /> Activity <ChevronDown /></summary>
          {activityResult.error ? <p className="workspace-notice warning">Activity is unavailable.</p> : !activityResult.data?.length ? <p className="text-sm text-slate-500">Order placed {formatOrderTimestamp(order.created_at)}. Earlier changes were not recorded.</p> : activityResult.data.map(event => <details key={event.id} className="order-activity-row"><summary className="cursor-pointer"><strong>{orderActivityLabel(event.action)}</strong><span>{event.actor_name || 'System'} · {formatOrderTimestamp(event.created_at)}</span></summary>{event.action === 'notes_updated' ? <div className="mt-3 text-sm"><p className="text-slate-500">Previous notes</p><p className="whitespace-pre-wrap">{String((event.before_value as Record<string, unknown>)?.notes || 'None')}</p></div> : null}</details>)}
        </details>
      </div>
      <aside className="order-fulfillment-panel">
        <h2><Truck /> Fulfillment</h2>
        <p className="text-sm text-slate-500 mb-4 break-all">{order.shopify_email || order.profiles?.email || 'No customer login'}</p>
        {editableDelivery ? <>
          {shippingBoxSummary.length ? <div className="mb-4 text-sm" aria-label="Saved product boxes"><p className="font-semibold">Saved product boxes</p>{shippingBoxSummary.map(usage => <p key={usage.label}>{usage.quantity} x {usage.label}</p>)}</div> : null}
          <OrderFulfillmentForm action={shipOrder} orderId={order.id} prepaidShopify={order.order_source === 'shopify'} hasRequiredBoxLines={productBoxRequiredLines.length > 0}>
            {productBoxRequiredLines.length ? <ProductBoxUsageFields key={JSON.stringify(savedBoxUsages)} initialUsages={savedBoxUsages} boxItems={productBoxOptions} recipeBoxCoveredLabels={recipeBoxCoveredLabels} requiredLines={productBoxRequiredLines} /> : null}
            <details className="sb-fees"><summary>Fees and donation <ChevronDown /></summary><div className="fulfillment-fees"><p>Processing fee <strong>{usd(processingFeePreviewCents)}</strong></p><p>Donation ({order.order_source === 'shopify' ? '$1 per bag' : '1% of revenue'}) <strong>{usd(donationCogsPreviewCents)}</strong></p>{order.order_source === 'shopify' ? <p className="text-xs text-slate-500">Estimated at 2.99% + $0.30{order.shopify_total_paid_cents == null ? ' of merchandise' : ' of the original customer payment, including shipping and tax, before refunds'}. Reconcile to actual Shopify fees.</p> : null}</div></details>
          </OrderFulfillmentForm>
        </> : <div className="space-y-3 text-sm"><p>{fulfillmentLabel(fulfillmentMethod)}</p>{order.shipped_at ? <p>Shipped {formatOrderTimestamp(order.shipped_at)}</p> : null}<p>Shipping COGS: {heldSale && order.shipping_cost_cents == null ? 'Pending future deliveries' : usd(Math.round(normalizeInventoryNumber(order.shipping_cost_cents)))}</p><p>Processing COGS: {usd(Math.round(normalizeInventoryNumber(order.processing_fee_cents)))}</p><p>Donation COGS: {usd(Math.round(normalizeInventoryNumber(order.donation_cogs_cents)))}</p>{shippingBoxSummary.map(usage => <p key={usage.label}>{usage.quantity} x {usage.label}</p>)}</div>}
        {order.shipping_tracking_numbers?.length ? <div className="mt-4 text-sm"><p className="font-semibold">Tracking numbers</p>{order.shipping_tracking_numbers.map((tracking) => <p key={tracking} className="break-all">{tracking}</p>)}</div> : null}

      </aside>
    </div>
  </div>;
}
