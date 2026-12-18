export type CheckoutItem = {
  product_id: string;
  qty: number;
  line_total_cents: number;
  name: string;
  price_cents: number;
};

export type CheckoutOrder = {
  center_location_id: string;
  order_id: string;
  placed_items: CheckoutItem[];
  shipping_address1: string | null;
  shipping_address2: string | null;
  shipping_city: string | null;
  shipping_name: string | null;
  shipping_state: string | null;
  shipping_zip: string | null;
  notes: string | null;
  submitted_notes?: string;
  subtotal_cents: number;
  invoice_status: string | null;
  held_stock_release?: boolean;
};

export type CheckoutReceipt = {
  checkout_id: string;
  center_id: string;
  created_at: string;
  was_created: boolean;
  recurring_frequency: string | null;
  orders: CheckoutOrder[];
};

export function checkoutSubtotal(receipt: CheckoutReceipt) {
  return receipt.orders.reduce((sum, order) => sum + order.subtotal_cents, 0);
}

export function noAdditionalInvoice(order: CheckoutOrder) {
  return order.invoice_status === 'not_required' || order.held_stock_release === true;
}

export function checkoutBillingDescription(receipt: CheckoutReceipt) {
  if (receipt.orders.every(noAdditionalInvoice)) {
    return 'These items are covered by your purchased stock. No additional invoice is required.';
  }
  return receipt.orders.length === 1
    ? 'No payment was collected. We’ll send an invoice or receipt when we process your order.'
    : 'No payment was collected. Each location ships separately. We’ll send an invoice or charge your saved payment method for each billable order.';
}
