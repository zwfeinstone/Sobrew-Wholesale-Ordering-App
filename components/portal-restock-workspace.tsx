'use client';

import Link from 'next/link';
import { type ReactNode, useMemo } from 'react';
import { ArrowRight, CalendarSync, History, MapPin, ShoppingBag } from 'lucide-react';
import { usd } from '@/lib/utils';
import { CustomerStockRefresh } from '@/components/customer-stock-refresh';
import type { CustomerStockBalance } from '@/lib/customer-stock';
import {
  CartCatalogSync,
  ReorderButton,
  useCart,
  type Item,
  type CartProductSnapshot,
} from '@/components/cart-client';
import { productCategoryLabel } from '@/lib/product-categories';
import { RestockCatalog } from '@/components/restock-catalog';
import LocationRestock, { type LocationRestockProps } from '@/components/location-restock';
import { useHasLocationDraft } from '@/components/location-cart';
import { locationAddress, type DeliveryLocation } from '@/lib/location-cart';

export type PortalRestockProduct = {
  product_id: string;
  name: string;
  description: string | null;
  image_url: string | null;
  category: string | null;
  price_cents: number;
  customer_stock?: CustomerStockBalance;
};

export type PortalRecentOrder = {
  createdAtLabel: string;
  historicalSubtotalLabel: string;
  itemCount: number;
  items: Item[];
  reorderSubtotalLabel: string;
  reorderTotalChanged: boolean;
  unavailableItemCount: number;
};

export type PortalRecurringSummary = {
  activeCount: number;
  nextDateLabel: string | null;
};

type PortalRestockWorkspaceProps = {
  isAdmin?: boolean;
  cartStorageKey: string;
  centerName: string;
  centerId?: string;
  locations?: DeliveryLocation[];
  lastOrders?: LocationRestockProps['lastOrders'];
  products: PortalRestockProduct[];
  recentOrder?: PortalRecentOrder | null;
  recurringSummary?: PortalRecurringSummary;
  recentOrderSlot?: ReactNode;
  recurringSummarySlot?: ReactNode;
};

function RestockOrderSidebar({ storageKey, products, location }: {
  storageKey: string;
  products: PortalRestockProduct[];
  location?: DeliveryLocation;
}) {
  const { itemCount, items, subtotalCents } = useCart(storageKey);
  const byId = useMemo(() => new Map(products.map((product) => [product.product_id, product])), [products]);
  const count = `${itemCount} item${itemCount === 1 ? '' : 's'}`;
  const review = <>Review order <ArrowRight size={20} aria-hidden="true" /></>;

  return (
    <>
      <aside className="guide-summary" aria-labelledby="restock-order-heading">
        <div className="guide-summary-heading">
          <ShoppingBag aria-hidden="true" />
          <h2 id="restock-order-heading">Your order</h2>
          <span>{count}</span>
        </div>
        {location && (
          <div className="restock-saved-address">
            <MapPin size={19} aria-hidden="true" />
            <div>
              <strong>{location.name || 'Delivery location'}</strong>
              <address>{locationAddress(location)}</address>
            </div>
          </div>
        )}
        {!items.length ? (
          <p className="guide-empty">Add products to see them here.</p>
        ) : (
          <ul className="guide-lines">
            {items.map((item) => {
              const category = byId.get(item.product_id)?.category;
              return (
                <li key={item.product_id}>
                  <span>{item.qty} × {item.name}</span>
                  <strong>{usd(item.price_cents * item.qty)}</strong>
                  {category ? <small>{productCategoryLabel(category)} · {usd(item.price_cents)} each</small> : null}
                </li>
              );
            })}
          </ul>
        )}
        <div className="guide-subtotal" aria-live="polite">
          <span>Subtotal</span><strong>{usd(subtotalCents)}</strong>
        </div>
        {itemCount ? (
          <Link className="btn-primary" href="/portal/cart">{review}</Link>
        ) : (
          <button className="btn-primary" type="button" disabled>{review}</button>
        )}
        <p className="guide-hint">You can edit quantities before placing your order.</p>
      </aside>
      {itemCount ? (
        <Link className="btn-primary guide-mobile-review" href="/portal/cart">
          <span aria-live="polite">{count} · {usd(subtotalCents)}</span>
          <span>{review}</span>
        </Link>
      ) : null}
    </>
  );
}

export function RestockRecentOrder({ recentOrder, products, cartStorageKey }: {
  recentOrder: PortalRecentOrder | null;
  products: CartProductSnapshot[];
  cartStorageKey: string;
}) {
  if (!recentOrder) return <p className="restock-recent">Choose products below to build your order.</p>;
  const { itemCount, unavailableItemCount, reorderTotalChanged } = recentOrder;
  return (
    <section className="restock-recent" aria-label="Last order">
      <History size={24} aria-hidden="true" />
      <div className="restock-recent-copy">
        <strong>Last order</strong>
        <span>{recentOrder.createdAtLabel} · {itemCount + unavailableItemCount} item{itemCount + unavailableItemCount === 1 ? '' : 's'} · {recentOrder.historicalSubtotalLabel}</span>
        {!itemCount ? <small>Products from this order are currently unavailable.</small> :
          reorderTotalChanged || unavailableItemCount > 0 ? (
            <small>
              {itemCount} available · {recentOrder.reorderSubtotalLabel} at today’s prices
              {unavailableItemCount > 0 ? ` · ${unavailableItemCount} unavailable` : ''}
            </small>
          ) : null}
      </div>
      {itemCount ? (
        <ReorderButton
          className="btn-secondary"
          items={recentOrder.items}
          products={products}
          label="Reorder"
          storageKey={cartStorageKey}
        />
      ) : <Link className="btn-secondary" href="/portal/orders">View orders</Link>}
    </section>
  );
}

export function RestockRecurringSummary({ recurringSummary }: { recurringSummary: PortalRecurringSummary }) {
  const { activeCount, nextDateLabel } = recurringSummary;
  return (
    <section className="restock-recurring" aria-label="Recurring shipment summary">
      <CalendarSync aria-hidden="true" size={22} />
      <p>
        {nextDateLabel ? (
          <>{activeCount > 1 ? `${activeCount} active · ` : ''}Next recurring order · {nextDateLabel}</>
        ) : activeCount > 0 ? `${activeCount} active recurring shipment${activeCount === 1 ? '' : 's'}` : 'No active recurring shipments'}
      </p>
      <Link className="portal-text-link" href="/portal/recurring-orders">Manage<span className="sr-only"> recurring orders</span></Link>
    </section>
  );
}

export function PortalRestockWorkspace({
  isAdmin = false,
  centerId,
  locations = [],
  lastOrders,
  cartStorageKey,
  products,
  recentOrder = null,
  recurringSummary,
  recentOrderSlot,
  recurringSummarySlot,
}: PortalRestockWorkspaceProps) {
  const hasDrafts = useHasLocationDraft(cartStorageKey, centerId);
  const schedules = recurringSummarySlot ?? (recurringSummary ? <RestockRecurringSummary recurringSummary={recurringSummary} /> : null);
  // Continue editing the same cart if an account drops to a single address.
  // Switching storage formats here would orphan its delivery notes and items.
  if (centerId && (locations.length > 1 || hasDrafts)) {
    return (
      <LocationRestock
        cartStorageKey={cartStorageKey}
        centerId={centerId}
        locations={locations}
        products={products}
        lastOrders={lastOrders}
        recurringSummarySlot={schedules}
      />
    );
  }

  return (
    <div className="order-guide">
      <CustomerStockRefresh cartStorageKey={cartStorageKey} products={products} enabled={products.some((product) => Boolean(product.customer_stock))} />
      <CartCatalogSync products={products} storageKey={cartStorageKey} />
      <div className="guide-heading">
        <h1 className="portal-title">Restock</h1>
        {recentOrderSlot ?? <RestockRecentOrder recentOrder={recentOrder} products={products} cartStorageKey={cartStorageKey} />}
        {schedules}
      </div>
      <div className="guide-layout">
        <RestockCatalog isAdmin={isAdmin} products={products} cartStorageKey={cartStorageKey} />
        <RestockOrderSidebar storageKey={cartStorageKey} products={products} location={locations[0]} />
      </div>
    </div>
  );
}
