import Link from 'next/link';
import { ArrowRight, Check } from 'lucide-react';
import { formatAppDateTime, usd } from '@/lib/utils';

type OrderConfirmationProps = {
  orderId: string;
  createdAt: string | null;
  subtotalCents: number;
  itemCount: number;
  noInvoice?: boolean;
  recurringStatus: 'none' | 'created' | 'error';
  shipping: {
    shipping_name: string | null;
    shipping_address1: string | null;
    shipping_address2: string | null;
    shipping_city: string | null;
    shipping_state: string | null;
    shipping_zip: string | null;
  };
};

export default function OrderConfirmation({ orderId, createdAt, subtotalCents, itemCount, recurringStatus, shipping, noInvoice = false }: OrderConfirmationProps) {
  const addressLines = [
    shipping.shipping_address1,
    shipping.shipping_address2,
    [shipping.shipping_city, [shipping.shipping_state, shipping.shipping_zip].filter(Boolean).join(' ')].filter(Boolean).join(', '),
  ].filter(Boolean);

  return (
    <section className="portal-receipt" aria-labelledby="order-confirmation-heading">
      <div className="receipt-hills" aria-hidden="true"><Check size={36} strokeWidth={3} /></div>
      <h1 className="portal-title" id="order-confirmation-heading">Order placed</h1>
      <p className="receipt-number">Order #{orderId.slice(0, 8)}</p>
      <p className="receipt-date">{formatAppDateTime(createdAt)}</p>
      <p className="receipt-saved" role="status">Your order is saved. There’s no need to submit it again.</p>
      <dl>
        <div>
          <dt>Order subtotal · {itemCount} item{itemCount === 1 ? '' : 's'}</dt>
          <dd><strong>{usd(subtotalCents)}</strong></dd>
        </div>
        {addressLines.length || shipping.shipping_name ? (
          <div>
            <dt>Delivery location</dt>
            <dd><address>{shipping.shipping_name ? <strong>{shipping.shipping_name}</strong> : null}{addressLines.map((line, index) => <span key={index}>{line}</span>)}</address></dd>
          </div>
        ) : null}
        <div>
          <dt>Order type</dt>
          <dd>{recurringStatus === 'created' ? 'Recurring' : 'One-time'}</dd>
        </div>
      </dl>

      {recurringStatus !== 'none' ? (
        <div className={`order-confirmation-recurring${recurringStatus === 'error' ? ' order-confirmation-recurring-warning' : ''}`} role={recurringStatus === 'error' ? 'alert' : undefined}>
          <strong>{recurringStatus === 'created' ? 'Your recurring schedule is set.' : 'Your order is confirmed. The recurring schedule needs attention.'}</strong>
          <p>{recurringStatus === 'created' ? 'Future orders will be created automatically on your selected schedule.' : 'Only the recurring schedule could not be saved. Please do not place this order again.'}</p>
          <Link href="/portal/recurring-orders">{recurringStatus === 'created' ? 'Manage recurring orders' : 'Review recurring orders'} <ArrowRight size={15} aria-hidden="true" /></Link>
        </div>
      ) : null}

      <p>{noInvoice
        ? 'No additional invoice is required for this order.'
        : subtotalCents === 0
          ? 'No payment was collected. Deliveries from a purchased batch need no additional invoice.'
          : 'No payment was collected. We’ll send an invoice or receipt when we process your order.'}</p>
      <Link className="btn-primary" href="#order-summary">View order</Link>
      <div className="receipt-links">
        <Link className="portal-text-link" href="/portal">Back to Restock</Link>
        <Link className="portal-text-link" href="/portal/orders">View my orders</Link>
      </div>
    </section>
  );
}
