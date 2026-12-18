import 'server-only';

import { mapWithConcurrency } from '@/lib/async-work';
import { adminOrderCcForAssignedSalesEmail, sendAdminNotificationEmail, sendCheckoutConfirmation } from '@/lib/email';
import { checkoutReceiptFrom } from '@/lib/portal-checkout';
import { supabaseAdmin } from '@/lib/supabase/admin';
import type { Database } from '@/lib/supabase/schema';

type EmailJob = Database['public']['Functions']['claim_portal_checkout_email_jobs']['Returns'][number];

async function sendCheckoutJob(job: EmailJob) {
  const receipt = checkoutReceiptFrom(job.checkout);
  if (!receipt) throw new Error('Invalid checkout email snapshot');
  // The lease token changes on retry. Use the permanent job ID so uncertain
  // deliveries can be retried without sending a second copy.
  const key = `portal-checkout/${job.job_id}`;
  if (job.order_id === null) return sendCheckoutConfirmation(receipt, job.customer_email, key);
  const order = receipt.orders.find(candidate => candidate.order_id === job.order_id);
  if (!order) throw new Error('Missing order in checkout email snapshot');
  return sendAdminNotificationEmail({
    adminCc: adminOrderCcForAssignedSalesEmail(job.sales_email),
    notes: order.notes,
    orderedAt: receipt.created_at,
    customerName: job.customer_name,
    customerEmail: job.customer_email,
    orderId: order.order_id,
    shipping: {
      shipping_name: order.shipping_name,
      shipping_address1: order.shipping_address1,
      shipping_address2: order.shipping_address2,
      shipping_city: order.shipping_city,
      shipping_state: order.shipping_state,
      shipping_zip: order.shipping_zip,
    },
    items: order.placed_items.map(item => ({
      name: item.name, qty: item.qty, price: item.price_cents, line: item.line_total_cents,
    })),
    subtotalCents: order.subtotal_cents,
  }, key);
}

async function deliverJob(job: EmailJob) {
  let sent = false;
  try {
    sent = (await sendCheckoutJob(job)).ok;
  } catch {
    console.error('[checkout] could not prepare email', { jobId: job.job_id });
  }

  try {
    const { error, data } = await supabaseAdmin.rpc('complete_portal_checkout_email_job', {
      p_job_id: job.job_id, p_claim_token: job.claim_token, p_sent: sent,
    });
    if (!error && data === true) return sent;
  } catch {
    // An expired lease is recoverable on the next worker run.
  }
  console.error('[checkout] could not acknowledge email', { jobId: job.job_id });
  return false;
}

/** Called after commit for one checkout, or by the authorized retry cron for due jobs. */
export async function deliverCheckoutEmails(checkoutId: string | null) {
  try {
    const { data, error } = await supabaseAdmin.rpc('claim_portal_checkout_email_jobs', { p_checkout_id: checkoutId });
    if (error) throw error;
    const results = await mapWithConcurrency(data ?? [], 2, deliverJob);
    const sent = results.filter(Boolean).length;
    if (sent < results.length) {
      console.warn('[checkout] email jobs still unconfirmed', {
        jobIds: (data ?? []).filter((_, index) => !results[index]).map(job => job.job_id),
      });
    }
    return { sent, failed: results.length - sent };
  } catch {
    console.error('[checkout] could not load pending email jobs');
    return null;
  }
}
