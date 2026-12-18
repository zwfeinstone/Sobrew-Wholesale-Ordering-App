import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CheckoutReceiptView } from '@/components/checkout-receipt';
import { requireUser } from '@/lib/auth';
import { cartStorageKeyForUser } from '@/lib/cart';
import { checkoutReceiptFrom, UUID_PATTERN } from '@/lib/portal-checkout';
import { createClient } from '@/lib/supabase/server';

export default async function CheckoutConfirmation({ params }: { params: Promise<{ id: string }> }) {
  const { user, profile } = await requireUser();
  const centerId = profile.center_id;
  const id = (await params).id.toLowerCase();
  if (!centerId || !UUID_PATTERN.test(id)) return notFound();

  const supabase = await createClient();
  const { data, error } = await supabase.rpc('read_portal_checkout', { checkout_id: id });
  const receipt = checkoutReceiptFrom(data);
  if (error || (data && !receipt)) {
    return (
      <section className="portal-receipt" role="alert">
        <h1 className="portal-title">Confirmation unavailable</h1>
        <p>We couldn’t load this receipt. Check your order history before submitting again.</p>
        <Link className="btn-primary" href={`/portal/checkout/confirmation/${id}`}>Reload confirmation</Link>
        <Link className="portal-text-link" href="/portal/orders">View my orders</Link>
      </section>
    );
  }
  if (!receipt || receipt.checkout_id !== id || receipt.center_id !== centerId) return notFound();

  return <CheckoutReceiptView receipt={receipt} storageKey={cartStorageKeyForUser(user.id)} />;
}
