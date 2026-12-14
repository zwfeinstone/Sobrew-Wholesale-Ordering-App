import 'server-only';

import { Suspense } from 'react';
import { ReorderButton } from '@/components/cart-client';
import { getCenterCartProducts } from '@/lib/center-cart-products';
import type { createClient } from '@/lib/supabase/server';

type SavedLine = { product_id: string | null; product_name_snapshot: string | null; qty: number };
type Catalog = ReturnType<typeof loadReorderCatalog>;
type ReorderProps = { catalog: Catalog; lines: SavedLine[]; storageKey: string; className: string };

export async function loadReorderCatalog(supabase: Awaited<ReturnType<typeof createClient>>, centerId: string) {
  try {
    const products = await getCenterCartProducts(supabase, centerId);
    return { products, byId: new Map(products.map((product) => [product.product_id, product])) };
  } catch {
    // A temporary pricing or stock outage shouldn't hide saved orders.
    console.error('[order-history] Unable to check current reorder availability.');
    return null;
  }
}

function itemLabels(lines: SavedLine[], current?: Awaited<Catalog>) {
  return lines.map(line => {
    const name = line.product_name_snapshot?.trim() || (line.product_id && current?.byId.get(line.product_id)?.name);
    return `${name || 'Unknown product'} × ${line.qty}`;
  }).join(', ') || 'View order details';
}

async function LegacyItemLabels({ lines, catalog }: { lines: SavedLine[]; catalog: Catalog }) {
  return itemLabels(lines, await catalog);
}

// Use the same permission-scoped lookup as reorder only for old lines without a
// saved name. Receipts with snapshots don't need to wait for the live catalog.
export function SavedOrderLines({ lines, catalog }: { lines: SavedLine[]; catalog: Catalog | null }) {
  const saved = itemLabels(lines);
  if (!catalog || !lines.some(line => line.product_id && !line.product_name_snapshot?.trim())) return saved;
  return <Suspense fallback={saved}><LegacyItemLabels lines={lines} catalog={catalog} /></Suspense>;
}

async function ReorderAction({ catalog, lines, storageKey, className }: ReorderProps) {
  const current = await catalog;
  if (!current) return <span className="text-sm text-slate-600">Reorder temporarily unavailable</span>;
  const items = lines.flatMap(({ product_id, qty }) => {
    const product = product_id && current.byId.get(product_id);
    if (!product) return [];
    return [{ product_id: product.product_id, name: product.name, price_cents: product.price_cents, qty }];
  });
  return <ReorderButton products={current.products} items={items} storageKey={storageKey} label="Reorder & review" className={className} />;
}

export function OrderReorder(props: ReorderProps) {
  return (
    <Suspense fallback={<button type="button" disabled className={props.className}>Checking items…</button>}>
      <ReorderAction {...props} />
    </Suspense>
  );
}
