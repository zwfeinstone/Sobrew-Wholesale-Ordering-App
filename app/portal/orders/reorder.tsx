import 'server-only';

import { Suspense } from 'react';
import { LocationReorder } from '@/components/location-reorder';
import { getCenterCartProducts } from '@/lib/center-cart-products';
import type { createClient } from '@/lib/supabase/server';

type SavedLine = { product_id: string | null; product_name_snapshot: string | null; qty: number };
type Catalog = ReturnType<typeof loadReorderCatalog>;
type ReorderProps = { catalog: Catalog; locationId: string | null; lines: SavedLine[]; storageKey: string; className: string };

export async function loadReorderCatalog(supabase: Awaited<ReturnType<typeof createClient>>, centerId: string) {
  try {
    const [products, { data, error }] = await Promise.all([
      getCenterCartProducts(supabase, centerId),
      supabase.from('center_locations').select('id,name,address1,address2,city,state,zip').eq('center_id', centerId).eq('is_active', true),
    ]);
    if (error) throw error;
    const locations = (data ?? []).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    return { products, locations, centerId, byId: new Map(products.map((product) => [product.product_id, product])) };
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

async function ReorderAction({ catalog, locationId, lines, storageKey, className }: ReorderProps) {
  const current = await catalog;
  if (!current) return <span className="text-sm text-slate-600">Reorder temporarily unavailable</span>;
  const items = lines.flatMap(({ product_id, qty }) => {
    const product = product_id && current.byId.get(product_id);
    if (!product || (product.customer_stock && product.customer_stock.available_quantity <= 0)) return [];
    return [{ product_id: product.product_id, name: product.name, price_cents: product.price_cents, qty }];
  });
  return <LocationReorder centerId={current.centerId} locations={current.locations} products={current.products}
    items={items} locationId={locationId} unavailable={lines.length - items.length} storageKey={storageKey} className={className} />;
}

export function OrderReorder(props: ReorderProps) {
  return (
    <Suspense fallback={<button type="button" disabled className={props.className}>Checking items…</button>}>
      <ReorderAction {...props} />
    </Suspense>
  );
}
