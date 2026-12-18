import { Check } from 'lucide-react';
import Link from 'next/link';
import { ClearLocationCart } from '@/components/location-cart';
import { checkoutBillingDescription, checkoutSubtotal, noAdditionalInvoice, type CheckoutReceipt } from '@/lib/checkout-receipt';
import { orderAddressLabel } from '@/lib/order-workflow';
import { labelForRecurringFrequency } from '@/lib/recurring';
import { formatAppDateTime, usd } from '@/lib/utils';

export function CheckoutReceiptView({ receipt, storageKey }: { receipt: CheckoutReceipt; storageKey: string }) {
  const count = receipt.orders.length;
  const single = count === 1;
  return (
    <section className="portal-receipt" aria-labelledby="confirmation-heading">
      <ClearLocationCart
        storageKey={storageKey}
        checkoutId={receipt.checkout_id}
        centerId={receipt.center_id}
        frequency={receipt.recurring_frequency}
        confirmedItems={receipt.orders.map(order => ({
          location_id: order.center_location_id,
          address: {
            name: order.shipping_name, address1: order.shipping_address1, address2: order.shipping_address2,
            city: order.shipping_city, state: order.shipping_state, zip: order.shipping_zip,
          },
          notes: order.submitted_notes ?? order.notes ?? '',
          items: order.placed_items.map(({ product_id, qty, price_cents }) => ({ product_id, qty, price_cents })),
        }))}
      />
      <div className="receipt-hills" aria-hidden="true"><Check size={36} strokeWidth={3} /></div>
      <h1 className="portal-title" id="confirmation-heading">{single ? 'Order placed' : `${count} orders placed`}</h1>
      <p className="receipt-date">{formatAppDateTime(receipt.created_at)}</p>
      <p className="receipt-saved" role="status">
        {single ? 'Your order is saved. There’s no need to submit it again.' : 'All orders are saved. There’s no need to submit them again.'}
      </p>
      <dl>
        <div>
          <dt>{single ? 'Order subtotal' : `Combined subtotal · ${count} locations`}</dt>
          <dd><strong>{usd(checkoutSubtotal(receipt))}</strong></dd>
        </div>
        {receipt.recurring_frequency && (
          <div>
            <dt>Recurring order</dt>
            <dd><Link href="/portal/recurring-orders" className="portal-text-link">{labelForRecurringFrequency(receipt.recurring_frequency)}</Link></dd>
          </div>
        )}
      </dl>
      <p>{checkoutBillingDescription(receipt)}</p>
      <div className="portal-history-list divide-y divide-stone-300 text-left">
        {receipt.orders.map(order => (
          <article key={order.order_id} aria-labelledby={`destination-${order.order_id}`} className="space-y-2 py-4 [overflow-wrap:anywhere]">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 id={`destination-${order.order_id}`} className="text-lg font-semibold">{order.shipping_name || 'Delivery location'}</h2>
              <Link className="portal-text-link" href={`/portal/orders/${order.order_id}`} prefetch={false}>
                Order #{order.order_id.slice(0, 8)}
              </Link>
            </div>
            <address className="text-sm text-stone-700">{orderAddressLabel(order)}</address>
            <details open={count <= 3}>
              <summary className="min-h-11 cursor-pointer py-2">
                <strong className="float-right tabular-nums">{usd(order.subtotal_cents)}</strong>
                {order.placed_items.length === 1 ? '1 product' : `${order.placed_items.length} products`}
                <span className="sr-only"> for {order.shipping_name || order.shipping_address1 || order.order_id.slice(0, 8)}</span>
              </summary>
              <ul className="space-y-2 pt-2 text-sm">
                {order.placed_items.map(item => (
                  <li key={item.product_id} className="flex justify-between gap-3">
                    <span>{item.qty} × {item.name}</span>
                    <span className="shrink-0 tabular-nums">{usd(item.line_total_cents)}</span>
                  </li>
                ))}
              </ul>
              {order.notes && <p className="mt-3 whitespace-pre-wrap text-sm"><strong>Delivery notes</strong><br />{order.notes}</p>}
            </details>
            {noAdditionalInvoice(order) && <p className="text-sm">No additional invoice required.</p>}
          </article>
        ))}
      </div>
      <div className="receipt-links gap-3">
        <Link href="/portal" className="portal-text-link">Back to Restock</Link>
        <Link href="/portal/orders" className="portal-text-link">View my orders</Link>
      </div>
    </section>
  );
}
