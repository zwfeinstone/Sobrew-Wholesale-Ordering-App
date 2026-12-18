'use client';

import Link from 'next/link';
import { memo, type ReactNode, useDeferredValue, useMemo, useState } from 'react';
import { ChevronDown, Search, X } from 'lucide-react';
import { ProductThumbnail } from '@/components/product-thumbnail';
import { CatalogQuantityControl } from '@/components/cart-client';
import { CustomerStockSummary } from '@/components/customer-stock-summary';
import type { PortalRestockProduct } from '@/components/portal-restock-workspace';
import { usd } from '@/lib/utils';
import {
  PRODUCT_CATEGORY_OPTIONS,
  UNCATEGORIZED_PRODUCT_CATEGORY,
  productCategoryGroupKey,
  productCategoryLabel,
  productCategorySortRank,
  type ProductCategoryGroup,
} from '@/lib/product-categories';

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

const RestockProductRow = memo(function RestockProductRow({ product, products, storageKey, renderQuantity }: {
  product: PortalRestockProduct;
  products: PortalRestockProduct[];
  storageKey: string;
  renderQuantity?: (product: PortalRestockProduct) => ReactNode;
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
      {renderQuantity ? renderQuantity(product) : <CatalogQuantityControl compact product={product} products={products} storageKey={storageKey} />}
      {product.customer_stock ? <CustomerStockSummary balance={product.customer_stock} /> : null}
    </article>
  );
});

export function RestockCatalog({ products, cartStorageKey, isAdmin, renderQuantity }: {
  products: PortalRestockProduct[];
  cartStorageKey: string;
  isAdmin?: boolean;
  renderQuantity?: (product: PortalRestockProduct) => ReactNode;
}) {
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
              <RestockProductRow key={product.product_id} product={product} products={products} storageKey={cartStorageKey} renderQuantity={renderQuantity} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
