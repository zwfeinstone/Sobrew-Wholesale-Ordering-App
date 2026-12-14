import type {
  PortalRecentOrder,
  PortalRecurringSummary,
  PortalRestockProduct,
} from '@/components/portal-restock-workspace';
import { reconcileCartItems } from '@/lib/cart';
import type { CustomerStockBalance } from '@/lib/customer-stock';
import { formatAppDate, usd } from '@/lib/utils';

export type PortalProductRow = {
  product_id: string;
  name: string;
  description: string | null;
  image_url: string | null;
  category: string | null;
  current_price_cents: number;
};

export type RecentOrderItemRow = {
  id: string;
  product_id: string;
  product_name_snapshot: string | null;
  qty: number;
  unit_price_cents: number | null;
};

export type RecentOrderRow = {
  id: string;
  subtotal_cents: number;
  created_at: string | null;
  order_items: RecentOrderItemRow[] | null;
};

function formatShortDate(value: string | null | undefined) {
  return formatAppDate(value, 'recently', { month: 'short', day: 'numeric' });
}

export function buildRestockProducts(
  productRows: PortalProductRow[],
  customerStockBalances: CustomerStockBalance[] = [],
): PortalRestockProduct[] {
  const stockByProductId = new Map(customerStockBalances.map((balance) => [balance.product_id, balance]));
  return productRows.map((product) => ({
    product_id: product.product_id,
    name: product.name,
    description: product.description,
    image_url: product.image_url,
    category: product.category,
    price_cents: product.current_price_cents,
    ...(stockByProductId.has(product.product_id) ? { customer_stock: stockByProductId.get(product.product_id) } : {}),
  }));
}

export function buildRecentOrderSummary(
  recentOrder: RecentOrderRow | null,
  products: PortalRestockProduct[],
): PortalRecentOrder | null {
  if (!recentOrder) return null;
  const currentProductMap = new Map(products.map((product) => [product.product_id, product]));
  const validOrderItems = (recentOrder.order_items ?? []).filter(
    (item) => Number.isInteger(item.qty) && item.qty > 0
  );
  const availableItems = reconcileCartItems(validOrderItems.flatMap((item) => {
    const product = currentProductMap.get(item.product_id);
    if (!product) return [];
    const qty = item.qty;
    if (qty <= 0) return [];
    return [{
      product_id: item.product_id,
      name: product.name,
      price_cents: product.price_cents,
      qty,
    }];
  }), products).items;
  const availableItemCount = availableItems.reduce((sum, item) => sum + item.qty, 0);
  const originalItemCount = validOrderItems.reduce((sum, item) => sum + item.qty, 0);
  const reorderSubtotalCents = availableItems.reduce(
    (sum, item) => sum + item.qty * item.price_cents,
    0
  );
  const historicalSubtotalCents = Math.max(0, Math.trunc(Number(recentOrder.subtotal_cents) || 0));
  return {
    createdAtLabel: formatShortDate(recentOrder.created_at),
    historicalSubtotalLabel: usd(historicalSubtotalCents),
    itemCount: availableItemCount,
    items: availableItems,
    reorderSubtotalLabel: usd(reorderSubtotalCents),
    reorderTotalChanged: reorderSubtotalCents !== historicalSubtotalCents,
    unavailableItemCount: Math.max(0, originalItemCount - availableItemCount),
  };
}

export function buildRecurringSummary(activeCount: number, nextRunAt: string | null): PortalRecurringSummary {
  return {
    activeCount,
    nextDateLabel: nextRunAt ? formatAppDate(nextRunAt, 'Unknown', { month: 'short', day: 'numeric' }) : null,
  };
}
