import { requireUser } from '@/lib/auth';
import { cartStorageKeyForUser } from '@/lib/cart';
import { getCenterCartProducts } from '@/lib/center-cart-products';
import { portalStockVersion } from '@/lib/portal-stock-version';
import { createClient } from '@/lib/supabase/server';

const headers = { 'Cache-Control': 'private, no-store' };

export async function GET() {
  const { user, profile } = await requireUser();
  const supabase = await createClient();
  try {
    const products = await getCenterCartProducts(supabase, profile.center_id ?? user.id);
    return Response.json({ version: await portalStockVersion(products, cartStorageKeyForUser(user.id)) }, { headers });
  } catch {
    return Response.json({ error: 'Stock check unavailable' }, { status: 503, headers });
  }
}
