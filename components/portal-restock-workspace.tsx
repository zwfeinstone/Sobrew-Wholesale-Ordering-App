'use client';

import { ProductThumbnail } from '@/components/product-thumbnail';
import Link from 'next/link';
import { memo, type ReactNode, useDeferredValue, useMemo, useState } from 'react';
import { ArrowRight, CalendarSync, ChevronDown, History, Search, ShoppingBag, X } from 'lucide-react';
import { usd } from '@/lib/utils';
import { CustomerStockSummary } from '@/components/customer-stock-summary';
import { CustomerStockRefresh } from '@/components/customer-stock-refresh';
import type { CustomerStockBalance } from '@/lib/customer-stock';
import {
  CartCatalogSync,
  CatalogQuantityControl,
  ReorderButton,
  useCart,
  type Item,
  type CartProductSnapshot,
} from '@/components/cart-client';
import {
  PRODUCT_CATEGORY_OPTIONS,
  UNCATEGORIZED_PRODUCT_CATEGORY,
  productCategoryGroupKey,
  productCategoryLabel,
  productCategorySortRank,
  type ProductCategoryGroup,
} from '@/lib/product-categories';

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
  products: PortalRestockProduct[];
  recentOrder?: PortalRecentOrder | null;
  recurringSummary?: PortalRecurringSummary;
  recentOrderSlot?: ReactNode;
  recurringSummarySlot?: ReactNode;
};

const productNameCollator = new Intl.Collator('en-US', { numeric: true, sensitivity: 'base' });

function productMatchesSearch(product: PortalRestockProduct, query: string) {
  if (!query) return true;
  return [product.name, product.description, productCategoryLabel(product.category)]
    .filter((value): value is string => Boolean(value))
    .some((value) => value.toLocaleLowerCase().includes(query));
}

function categoryOptions(products: PortalRestockProduct[]) {
  const productCategories = new Set(products.map((product) => productCategoryGroupKey(product.category)));
  const options: Array<{ label: string; value: ProductCategoryGroup }> = PRODUCT_CATEGORY_OPTIONS
    .filter((option) => productCategories.has(option.value))
    .map((option) => option);
  if (productCategories.has(UNCATEGORIZED_PRODUCT_CATEGORY)) {
    options.push({ label: 'Other', value: UNCATEGORIZED_PRODUCT_CATEGORY });
  }
  return options;
}

const RestockProductRow = memo(function RestockProductRow({ product, products, storageKey }: {
  product: PortalRestockProduct;
  products: PortalRestockProduct[];
  storageKey: string;
}) {
  return (
    <article className="guide-row">
      <ProductThumbnail
        className="guide-photo"
        src={product.image_url}
        name={product.name}
        category={product.category}
        width={88}
        height={88}
        sizes="(max-width: 640px) 58px, 88px"
      />
      <div className="guide-info">
        <h3>{product.name}</h3>
        <p>{product.description || productCategoryLabel(product.category)}</p>
      </div>
      <p className="guide-price">
        {usd(product.price_cents)}
        {product.customer_stock ? <small>Purchased batch</small> : null}
      </p>
      <CatalogQuantityControl compact product={product} products={products} storageKey={storageKey} />
      {product.customer_stock ? <CustomerStockSummary balance={product.customer_stock} /> : null}
    </article>
  );
});

function RestockOrderSidebar({ storageKey, products }: { storageKey: string; products: PortalRestockProduct[] }) {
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
  if (!recentOrder) return <p className="restock-recent">Choose products below to build your first order.</p>;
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
  cartStorageKey,
  products,
  recentOrder = null,
  recurringSummary,
  recentOrderSlot,
  recurringSummarySlot,
}: PortalRestockWorkspaceProps) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<ProductCategoryGroup | 'all'>('all');
  const deferredQuery = useDeferredValue(query.trim().toLocaleLowerCase());

  const availableCategories = useMemo(() => categoryOptions(products), [products]);
  const sortedProducts = useMemo(
    () => [...products].sort((left, right) => {
      const categoryRank = productCategorySortRank(left.category) - productCategorySortRank(right.category);
      return categoryRank || productNameCollator.compare(left.name, right.name);
    }),
    [products]
  );
  const filteredProducts = useMemo(
    () => sortedProducts.filter((product) => (
      (category === 'all' || productCategoryGroupKey(product.category) === category)
      && productMatchesSearch(product, deferredQuery)
    )),
    [category, deferredQuery, sortedProducts]
  );

  const groupedProducts = useMemo(() => {
    const groups = new Map<ProductCategoryGroup, PortalRestockProduct[]>();
    for (const product of filteredProducts) {
      const productCategory = productCategoryGroupKey(product.category);
      const group = groups.get(productCategory);
      if (group) group.push(product);
      else groups.set(productCategory, [product]);
    }
    return [...groups.entries()];
  }, [filteredProducts]);

  return (
    <div className="order-guide">
      <CustomerStockRefresh cartStorageKey={cartStorageKey} products={products} enabled={products.some((product) => Boolean(product.customer_stock))} />
      <CartCatalogSync products={products} storageKey={cartStorageKey} />
      <div className="guide-heading">
        <h1 className="portal-title">Restock</h1>
        {recentOrderSlot ?? <RestockRecentOrder recentOrder={recentOrder} products={products} cartStorageKey={cartStorageKey} />}
        {recurringSummarySlot ?? (recurringSummary ? <RestockRecurringSummary recurringSummary={recurringSummary} /> : null)}
      </div>
      <div className="guide-layout">
        <div className="guide-catalog">
          <section className="guide-filters" aria-label="Filter products">
            <div className="guide-search">
              <Search aria-hidden="true" size={20} />
              <label className="sr-only" htmlFor="restock-search">Search products</label>
              <input
                id="restock-search"
                type="search"
                placeholder="Search products"
                value={query}
                maxLength={80}
                onChange={(event) => setQuery(event.target.value)}
              />
              {query ? (
                <button type="button" aria-label="Clear product search" onClick={() => setQuery('')}><X size={18} aria-hidden="true" /></button>
              ) : null}
            </div>
            <label className="guide-category">
              <span className="sr-only">Product category</span>
              <select value={category} onChange={(event) => setCategory(event.target.value as ProductCategoryGroup | 'all')}>
                <option value="all">All categories</option>
                {availableCategories.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
              <ChevronDown size={18} aria-hidden="true" />
            </label>
          </section>
          <p className="sr-only" aria-live="polite">
            {filteredProducts.length} product{filteredProducts.length === 1 ? '' : 's'} shown.
          </p>
          {!filteredProducts.length ? (
            <div className="empty-state">
              <p className="text-lg font-semibold text-slate-950">{products.length ? 'No products match those filters.' : 'No orderable products assigned yet.'}</p>
              <p className="mt-2 text-sm text-slate-500">{products.length ? 'Try a different search or browse all product types.' : isAdmin ? 'This admin account has no customer catalog assigned.' : 'Your customer catalog needs product assignments and approved prices. Contact your Sobrew representative.'}</p>
              {!products.length && isAdmin ? <Link className="btn-secondary mt-4" href="/admin">Back to admin</Link> : null}
              {products.length ? <button
                className="btn-secondary mt-4"
                type="button"
                onClick={() => {
                  setQuery('');
                  setCategory('all');
                }}
              >
                Reset filters
              </button> : null}
            </div>
          ) : null}
          {groupedProducts.map(([groupCategory, groupProducts]) => (
            <section key={groupCategory} className="guide-group" aria-labelledby={`category-${groupCategory}`}>
              <div className="guide-group-heading">
                <h2 id={`category-${groupCategory}`}>{groupCategory === UNCATEGORIZED_PRODUCT_CATEGORY ? 'Other products' : productCategoryLabel(groupCategory)}</h2>
                <span>{groupProducts.length}</span>
              </div>
              <div className="guide-products">
                {groupProducts.map((product) => (
                  <RestockProductRow key={product.product_id} product={product} products={products} storageKey={cartStorageKey} />
                ))}
              </div>
            </section>
          ))}
        </div>

        <RestockOrderSidebar storageKey={cartStorageKey} products={products} />
      </div>
    </div>
  );
}
