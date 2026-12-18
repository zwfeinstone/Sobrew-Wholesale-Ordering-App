import Link from 'next/link';
import { Suspense } from 'react';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import BillingEmailRecipientPreview from '@/components/billing-email-recipient-preview';
import InvoicingRefreshButton from '@/components/invoicing-refresh-button';
import InvoicingViewTabs from '@/components/invoicing-view-tabs';
import PendingSubmitButton from '@/components/pending-submit-button';
import { QuickBooksProductResetForm } from '@/components/quickbooks-product-reset-form';
import StatusToast from '@/components/status-toast';
import { adminCanEdit, requireAdminSectionView } from '@/lib/admin-permissions';
import { requireAdminWriteAccess } from '@/lib/admin-write-access';
import { parseBillingEmailCc } from '@/lib/billing-email';
import {
  buildQuickBooksCustomerMatches,
  buildQuickBooksReceivablesSummary,
  clearPortalCenterQuickBooksCustomer,
  createQuickBooksCustomerFromPortalCenter,
  createQuickBooksInvoiceForOrder,
  createQuickBooksPaidInvoiceForOrder,
  disconnectQuickBooksConnection,
  fulfillShippedOrderBilling,
  getQuickBooksActiveCustomers,
  getQuickBooksActiveItems,
  getQuickBooksCompanyInfo,
  getQuickBooksConnectionStatus,
  getQuickBooksInvoiceReceivables,
  getQuickBooksInvoiceEmailRecipientsForOrder,
  getQuickBooksInvoicePdf,
  getQuickBooksProductSummary,
  getQuickBooksSalesTaxSettings,
  getQuickBooksSavedPaymentMethodLookups,
  linkPortalCenterToQuickBooksCustomer,
  normalizeQuickBooksSavedPaymentMethodType,
  QuickBooksConfigurationError,
  quickBooksSavedPaymentMethodLabel,
  reconcileQuickBooksPaidInvoicesForOrders,
  type QuickBooksCustomerRecord,
  resetQuickBooksProductsFromPortal,
  saveQuickBooksSalesTaxSettings,
  shouldCollectQuickBooksSalesTax,
} from '@/lib/quickbooks';
import { sendInvoicePdfEmail, sendPaymentReceiptEmail } from '@/lib/email';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { usd } from '@/lib/utils';

export const maxDuration = 300;

const INVOICING_TIME_ZONE = 'America/Chicago';
const QUICKBOOKS_INVOICING_START = { day: 1, month: 8, year: 2026 };
const QUICKBOOKS_INVOICING_START_LABEL = 'August 1, 2026';
const PROSPECTING_SAMPLE_ORDER_KIND = 'prospecting_sample';
const INVOICING_VIEWS = [
  { id: 'queue', label: 'Ready to Invoice' },
  { id: 'accounts-receivable', label: 'Accounts Receivable' },
  { id: 'sent', label: 'Archived Invoices' },
  { id: 'products', label: 'Products' },
  { id: 'customers', label: 'Customers' },
  { id: 'sales-tax', label: 'Sales Tax' },
] as const;

const US_STATE_OPTIONS = [
  ['AL', 'Alabama'],
  ['AK', 'Alaska'],
  ['AZ', 'Arizona'],
  ['AR', 'Arkansas'],
  ['CA', 'California'],
  ['CO', 'Colorado'],
  ['CT', 'Connecticut'],
  ['DE', 'Delaware'],
  ['DC', 'District of Columbia'],
  ['FL', 'Florida'],
  ['GA', 'Georgia'],
  ['HI', 'Hawaii'],
  ['ID', 'Idaho'],
  ['IL', 'Illinois'],
  ['IN', 'Indiana'],
  ['IA', 'Iowa'],
  ['KS', 'Kansas'],
  ['KY', 'Kentucky'],
  ['LA', 'Louisiana'],
  ['ME', 'Maine'],
  ['MD', 'Maryland'],
  ['MA', 'Massachusetts'],
  ['MI', 'Michigan'],
  ['MN', 'Minnesota'],
  ['MS', 'Mississippi'],
  ['MO', 'Missouri'],
  ['MT', 'Montana'],
  ['NE', 'Nebraska'],
  ['NV', 'Nevada'],
  ['NH', 'New Hampshire'],
  ['NJ', 'New Jersey'],
  ['NM', 'New Mexico'],
  ['NY', 'New York'],
  ['NC', 'North Carolina'],
  ['ND', 'North Dakota'],
  ['OH', 'Ohio'],
  ['OK', 'Oklahoma'],
  ['OR', 'Oregon'],
  ['PA', 'Pennsylvania'],
  ['RI', 'Rhode Island'],
  ['SC', 'South Carolina'],
  ['SD', 'South Dakota'],
  ['TN', 'Tennessee'],
  ['TX', 'Texas'],
  ['UT', 'Utah'],
  ['VT', 'Vermont'],
  ['VA', 'Virginia'],
  ['WA', 'Washington'],
  ['WV', 'West Virginia'],
  ['WI', 'Wisconsin'],
  ['WY', 'Wyoming'],
] as const;

const INVOICE_ORDER_SELECT = 'id,order_source,shopify_order_id,order_kind,archived_at,created_at,shipped_at,subtotal_cents,shipping_company,shipping_name,shipping_state,invoice_status,invoice_error,invoiced_at,quickbooks_invoice_id,quickbooks_invoice_doc_number,quickbooks_invoice_url,quickbooks_invoice_email_to,quickbooks_invoice_email_sent_at,quickbooks_payment_charge_id,quickbooks_payment_error,quickbooks_payment_id,quickbooks_payment_method_label,quickbooks_payment_method_type,quickbooks_payment_status,quickbooks_receipt_email_to,quickbooks_receipt_email_sent_at,profiles(email,full_name),centers(id,name,billing_email_cc,customer_tax_status,quickbooks_customer_id,quickbooks_display_name,quickbooks_payment_method_brand,quickbooks_payment_method_exp_month,quickbooks_payment_method_exp_year,quickbooks_payment_method_id,quickbooks_payment_method_last4,quickbooks_payment_method_type),order_items(qty,line_total_cents,product_name_snapshot,products(name,sku,quickbooks_item_id))';
const INVOICE_QUEUE_SUMMARY_SELECT = 'id,order_source,shopify_order_id,order_kind,invoice_status,subtotal_cents,centers(quickbooks_customer_id),order_items(line_total_cents,products(quickbooks_item_id))';
const INVOICE_ARCHIVE_SUMMARY_SELECT = 'id,subtotal_cents';
const CUSTOMER_SYNC_SELECT = 'id,name,is_active,created_at,quickbooks_customer_id,quickbooks_display_name,quickbooks_company_name,quickbooks_fully_qualified_name,legal_name,billing_email,billing_email_cc,invoice_recipients_configured_at,billing_address1,billing_city,billing_state,billing_zip,quickbooks_sync_status,quickbooks_synced_at,quickbooks_sync_error,quickbooks_mapping_note,quickbooks_payment_method_brand,quickbooks_payment_method_exp_month,quickbooks_payment_method_exp_year,quickbooks_payment_method_id,quickbooks_payment_method_last4,quickbooks_payment_method_note,quickbooks_payment_method_type,quickbooks_payment_method_updated_at';

type SearchParams = Record<string, string | string[] | undefined>;
type InvoicingView = (typeof INVOICING_VIEWS)[number]['id'];

type InvoiceQueueCenter = {
  billing_email_cc?: string[] | null;
  customer_tax_status?: string | null;
  id?: string;
  name: string | null;
  quickbooks_customer_id?: string | null;
  quickbooks_display_name?: string | null;
  quickbooks_payment_method_brand?: string | null;
  quickbooks_payment_method_exp_month?: string | null;
  quickbooks_payment_method_exp_year?: string | null;
  quickbooks_payment_method_id?: string | null;
  quickbooks_payment_method_last4?: string | null;
  quickbooks_payment_method_type?: string | null;
};

type InvoiceQueueOrder = {
  archived_at?: string | null;
  checkout_id?: string | null;
  centers?: InvoiceQueueCenter | InvoiceQueueCenter[] | null;
  created_at: string | null;
  id: string;
  invoice_error: string | null;
  invoice_status: string | null;
  invoiced_at?: string | null;
  order_kind?: string | null;
  order_source?: string | null;
  shopify_order_id?: string | null;
  order_items?: Array<{
    line_total_cents: number | string | null;
    product_name_snapshot: string | null;
    products?: {
      name: string | null;
      quickbooks_item_id?: string | null;
      sku: string | null;
    } | Array<{
      name: string | null;
      quickbooks_item_id?: string | null;
      sku: string | null;
    }> | null;
    qty: number | string | null;
  }> | null;
  profiles?: { email: string | null; full_name: string | null } | { email: string | null; full_name: string | null }[] | null;
  quickbooks_invoice_doc_number?: string | null;
  quickbooks_invoice_email_sent_at?: string | null;
  quickbooks_invoice_email_to?: string | null;
  quickbooks_invoice_id?: string | null;
  quickbooks_invoice_url?: string | null;
  quickbooks_payment_charge_id?: string | null;
  quickbooks_payment_error?: string | null;
  quickbooks_payment_id?: string | null;
  quickbooks_payment_method_label?: string | null;
  quickbooks_payment_method_type?: string | null;
  quickbooks_payment_status?: string | null;
  quickbooks_receipt_email_sent_at?: string | null;
  quickbooks_receipt_email_to?: string | null;
  shipped_at: string | null;
  shipping_company?: string | null;
  shipping_name: string | null;
  shipping_state: string | null;
  subtotal_cents: number | string | null;
};

type ProductSyncRow = {
  active: boolean | null;
  category: string | null;
  description: string | null;
  id: string;
  name: string;
  quickbooks_item_id: string | null;
  quickbooks_item_name: string | null;
  quickbooks_item_type: string | null;
  quickbooks_sync_error: string | null;
  quickbooks_sync_status: string | null;
  quickbooks_synced_at: string | null;
  sku: string | null;
};

type QuickBooksResetStatusRow = {
  quickbooks_product_reset_error: string | null;
  quickbooks_product_reset_error_at: string | null;
  quickbooks_product_reset_last_result: Record<string, unknown> | null;
};

type CustomerSyncRow = {
  billing_address1: string | null;
  billing_city: string | null;
  billing_email: string | null;
  billing_email_cc: string[] | null;
  invoice_recipients_configured_at?: string | null;
  billing_state: string | null;
  billing_zip: string | null;
  created_at: string | null;
  id: string;
  is_active: boolean | null;
  legal_name: string | null;
  name: string;
  quickbooks_company_name: string | null;
  quickbooks_customer_id: string | null;
  quickbooks_display_name: string | null;
  quickbooks_fully_qualified_name: string | null;
  quickbooks_mapping_note: string | null;
  quickbooks_payment_method_brand: string | null;
  quickbooks_payment_method_exp_month: string | null;
  quickbooks_payment_method_exp_year: string | null;
  quickbooks_payment_method_id: string | null;
  quickbooks_payment_method_last4: string | null;
  quickbooks_payment_method_note: string | null;
  quickbooks_payment_method_type: string | null;
  quickbooks_payment_method_updated_at: string | null;
  quickbooks_sync_error: string | null;
  quickbooks_sync_status: string | null;
  quickbooks_synced_at: string | null;
};

function relatedOne<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

function cleanText(value: unknown) {
  return String(value ?? '').trim();
}

function numericValue(value: number | string | null | undefined) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function timeZoneParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    day: '2-digit',
    hour: '2-digit',
    hour12: false,
    minute: '2-digit',
    month: '2-digit',
    second: '2-digit',
    timeZone,
    year: 'numeric',
  }).formatToParts(date);
  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    day: Number(byType.day),
    hour: Number(byType.hour),
    minute: Number(byType.minute),
    month: Number(byType.month),
    second: Number(byType.second),
    year: Number(byType.year),
  };
}

function timeZoneOffsetMs(date: Date, timeZone: string) {
  const parts = timeZoneParts(date, timeZone);
  const utcFromLocalParts = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return utcFromLocalParts - date.getTime();
}

function localDateStartIso({ day, month, year }: { day: number; month: number; year: number }, timeZone = INVOICING_TIME_ZONE) {
  const localMidnightAsUtc = Date.UTC(year, month - 1, day, 0, 0, 0);
  const firstGuess = new Date(localMidnightAsUtc);
  const offset = timeZoneOffsetMs(firstGuess, timeZone);
  return new Date(localMidnightAsUtc - offset).toISOString();
}

function quickBooksInvoicingStartIso(timeZone = INVOICING_TIME_ZONE) {
  return localDateStartIso(QUICKBOOKS_INVOICING_START, timeZone);
}

function formatTimestamp(value: string | null) {
  if (!value) return 'Unknown';
  return new Date(value).toLocaleString('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: INVOICING_TIME_ZONE,
  });
}

function formatDateOnly(value: string | null | undefined) {
  if (!value) return 'Unknown';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return formatTimestamp(value);
  return `${Number(match[2])}/${Number(match[3])}/${match[1].slice(2)}`;
}

function customerLabel(order: InvoiceQueueOrder) {
  return cleanText(relatedOne(order.centers)?.name)
    || cleanText(order.shipping_company)
    || cleanText(order.shipping_name)
    || cleanText(relatedOne(order.profiles)?.full_name)
    || cleanText(relatedOne(order.profiles)?.email)
    || 'Unknown customer';
}

function productLabel(item: NonNullable<InvoiceQueueOrder['order_items']>[number]) {
  return cleanText(relatedOne(item.products)?.name) || cleanText(item.product_name_snapshot) || 'Product';
}

function quickBooksCustomerLabel(customer: QuickBooksCustomerRecord | null | undefined) {
  if (!customer) return 'No suggestion';
  return customer.companyName && customer.companyName !== customer.displayName
    ? `${customer.displayName} (${customer.companyName})`
    : customer.displayName;
}

function quickBooksCustomerAddressLabel(customer: QuickBooksCustomerRecord | null | undefined) {
  if (!customer) return '';
  return [
    customer.billAddress.line1,
    customer.billAddress.line2,
    customer.billAddress.city,
    customer.billAddress.state,
    customer.billAddress.postalCode,
  ].map(cleanText).filter(Boolean).join(', ');
}

function centerBillingAddressLabel(center: CustomerSyncRow) {
  return [
    center.billing_address1,
    center.billing_city,
    center.billing_state,
    center.billing_zip,
  ].map(cleanText).filter(Boolean).join(', ');
}

function missingOrderProductMappings(order: Pick<InvoiceQueueOrder, 'order_items'>) {
  return (order.order_items ?? [])
    .filter((item) => !cleanText(relatedOne(item.products)?.quickbooks_item_id))
    .map(productLabel);
}

function missingOrderCustomerMapping(order: Pick<InvoiceQueueOrder, 'centers'>) {
  return !cleanText(relatedOne(order.centers)?.quickbooks_customer_id);
}

function invoiceableLineItemCount(order: { order_items?: Array<{ line_total_cents: number | string | null }> | null }) {
  return (order.order_items ?? []).filter((item) => numericValue(item.line_total_cents) > 0).length;
}

function hasUnresolvedPayment(order: Pick<InvoiceQueueOrder, 'quickbooks_payment_id' | 'quickbooks_payment_charge_id' | 'quickbooks_payment_status'>) {
  return !cleanText(order.quickbooks_payment_id) && Boolean(cleanText(order.quickbooks_payment_charge_id)
    || cleanText(order.quickbooks_payment_status).toUpperCase() === 'CHARGE_PENDING');
}

function orderIsReadyToInvoice(order: InvoiceQueueOrder) {
  return order.order_source !== 'shopify'
    && !order.shopify_order_id
    && order.order_kind !== PROSPECTING_SAMPLE_ORDER_KIND
    && (order.invoice_status === 'not_invoiced' || order.invoice_status === 'invoice_error')
    && !missingOrderCustomerMapping(order)
    && missingOrderProductMappings(order).length === 0
    && invoiceableLineItemCount(order) > 0;
}

function invoicingHref(toast?: string) {
  if (!toast) return '/admin/invoicing';
  return `/admin/invoicing?${new URLSearchParams({ toast }).toString()}`;
}

function productsInvoicingHref(toast: string, error?: string) {
  const params = new URLSearchParams({ toast, view: 'products' });
  if (error) params.set('error', error.slice(0, 500));
  return `/admin/invoicing?${params.toString()}`;
}

function customerRowAnchor(centerId: string) {
  return centerId ? `#qb-center-${encodeURIComponent(centerId)}` : '';
}

function customersInvoicingHref(toast: string, error?: string, centerId?: string) {
  const params = new URLSearchParams({ toast, view: 'customers' });
  if (error) params.set('error', error.slice(0, 500));
  return `/admin/invoicing?${params.toString()}${centerId ? customerRowAnchor(centerId) : ''}`;
}

function invoicingViewParam(value: string | string[] | undefined): InvoicingView {
  return INVOICING_VIEWS.some((view) => view.id === value) ? value as InvoicingView : 'queue';
}

function invoicingViewHref(view: InvoicingView) {
  if (view === 'queue') return '/admin/invoicing';
  return `/admin/invoicing?${new URLSearchParams({ view }).toString()}`;
}

function invoiceNumberLabel(order: InvoiceQueueOrder) {
  return cleanText(order.quickbooks_invoice_doc_number)
    || cleanText(order.quickbooks_invoice_id)
    || (order.invoice_status === 'invoiced' ? 'Manual invoice' : 'Missing invoice number');
}

function quickBooksInvoiceHref(invoiceId: string, environment: string) {
  const host = environment === 'sandbox' ? 'app.sandbox.qbo.intuit.com' : 'app.qbo.intuit.com';
  return `https://${host}/app/invoice?txnId=${encodeURIComponent(invoiceId)}`;
}

function hasQuickBooksPaymentsScope(grantedScopes: string[]) {
  return grantedScopes.includes('com.intuit.quickbooks.payment');
}

function savedPaymentMethodInfo(center: InvoiceQueueCenter | CustomerSyncRow | null | undefined) {
  const methodId = cleanText(center?.quickbooks_payment_method_id);
  const methodType = normalizeQuickBooksSavedPaymentMethodType(center?.quickbooks_payment_method_type);
  return {
    id: methodId,
    label: methodId && methodType ? quickBooksSavedPaymentMethodLabel(center) : '',
    type: methodType,
  };
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function toastMessage(toast: string) {
  const messages: Record<string, { message: string; tone: 'error' | 'success' }> = {
    admin_write_denied: { message: 'You do not have permission to invoice orders.', tone: 'error' },
    automatic_billing_complete: { message: 'QuickBooks billing completed and invoice sent.', tone: 'success' },
    automatic_billing_failed: { message: 'QuickBooks billing still needs attention. Review the order error before retrying.', tone: 'error' },
    automatic_billing_not_ready: { message: 'This order is no longer available for automatic billing retry. Refresh the invoice queue.', tone: 'error' },
    billing_cc_saved: { message: 'Billing CC list saved.', tone: 'success' },
    billing_cc_save_failed: { message: 'Unable to save the billing CC list.', tone: 'error' },
    invoice_already_created: { message: 'That order already has a QuickBooks invoice.', tone: 'success' },
    invoice_created: { message: 'QuickBooks invoice created.', tone: 'success' },
    invoice_email_failed: { message: 'QuickBooks invoice was created, but the email was not sent. Fix the billing email or QuickBooks email settings and retry.', tone: 'error' },
    invoice_failed: { message: 'Unable to create that QuickBooks invoice.', tone: 'error' },
    invoice_marked_sent: { message: 'Invoice marked as already sent in QuickBooks.', tone: 'success' },
    invoice_mapping_required: { message: 'Map the QuickBooks customer and every product before invoicing.', tone: 'error' },
    invoice_no_line_items: { message: 'This order has no invoiceable line items.', tone: 'error' },
    invoice_not_ready: { message: `Only standard shipped orders from ${QUICKBOOKS_INVOICING_START_LABEL} or later can be invoiced here. Sample orders are excluded.`, tone: 'error' },
    invoice_download_failed: { message: 'Unable to download that QuickBooks invoice PDF.', tone: 'error' },
    invoice_pdf_failed: { message: 'QuickBooks invoice was created, but the PDF email was not sent. Check the billing email and email settings, then retry.', tone: 'error' },
    invoice_pdf_sent: { message: 'QuickBooks invoice created and PDF emailed.', tone: 'success' },
    invoice_resend_failed: { message: 'Unable to resend that QuickBooks invoice.', tone: 'error' },
    invoice_resend_pdf_failed: { message: 'Unable to resend that invoice PDF.', tone: 'error' },
    invoice_resent: { message: 'QuickBooks invoice resent.', tone: 'success' },
    invoice_pdf_resent: { message: 'Invoice PDF resent.', tone: 'success' },
    payment_already_recorded: { message: 'That order already has a recorded QuickBooks payment.', tone: 'success' },
    payment_failed: { message: 'Unable to charge the saved payment method.', tone: 'error' },
    payment_review_required: { message: 'A payment attempt is unresolved. Check QuickBooks and complete payment recording before sending an unpaid invoice.', tone: 'error' },
    payment_method_failed: { message: 'Unable to save that payment method.', tone: 'error' },
    payment_method_invalid: { message: 'Choose a saved payment type and enter the QuickBooks saved payment ID.', tone: 'error' },
    payment_method_required: { message: 'Add a saved payment method to this customer before charging automatically.', tone: 'error' },
    payment_method_saved: { message: 'Saved payment method updated.', tone: 'success' },
    payment_receipt_failed: { message: 'Payment was recorded, but the receipt email was not sent. Check the billing email and retry from Archived Invoices.', tone: 'error' },
    payment_receipt_sent: { message: 'Payment recorded and receipt emailed.', tone: 'success' },
    product_reset_confirm_required: { message: 'Confirm the live QuickBooks product reset before running it.', tone: 'error' },
    product_reset_failed: { message: 'Unable to reset QuickBooks products.', tone: 'error' },
    product_reset_saved: { message: 'QuickBooks products reset from portal products.', tone: 'success' },
    product_reset_with_errors: { message: 'QuickBooks product reset finished, but some portal products need review.', tone: 'error' },
    customer_mapping_cleared: { message: 'QuickBooks customer mapping cleared.', tone: 'success' },
    customer_created: { message: 'QuickBooks customer created and linked.', tone: 'success' },
    customer_create_failed: { message: 'Unable to create that QuickBooks customer.', tone: 'error' },
    customer_mapping_failed: { message: 'Unable to save that QuickBooks customer mapping.', tone: 'error' },
    customer_mapping_saved: { message: 'QuickBooks customer mapping saved.', tone: 'success' },
    customer_mapping_selection_required: { message: 'Choose a QuickBooks customer to link.', tone: 'error' },
    quickbooks_config_error: { message: 'Add QuickBooks configuration before connecting.', tone: 'error' },
    quickbooks_connect_error: { message: 'Unable to connect QuickBooks.', tone: 'error' },
    quickbooks_connected: { message: 'QuickBooks connected.', tone: 'success' },
    quickbooks_disconnected: { message: 'QuickBooks disconnected. Reconnect the correct company before syncing products.', tone: 'success' },
    quickbooks_not_connected: { message: 'Connect QuickBooks before creating invoices.', tone: 'error' },
    quickbooks_payments_not_authorized: { message: 'Reconnect QuickBooks to authorize Payments before charging saved methods.', tone: 'error' },
    sales_tax_settings_failed: { message: 'Unable to save QuickBooks sales tax settings.', tone: 'error' },
    sales_tax_settings_saved: { message: 'QuickBooks sales tax settings saved.', tone: 'success' },
  };
  return messages[toast] ?? null;
}

async function updateQuickBooksSalesTaxSettings(formData: FormData) {
  'use server';
  await requireAdminWriteAccess('/admin/invoicing?view=sales-tax&toast=admin_write_denied', 'invoicing');
  const selectedStates = formData.getAll('sales_tax_state').map(String);
  try {
    await saveQuickBooksSalesTaxSettings(selectedStates);
  } catch (error) {
    console.error('[invoicing] sales tax settings failed', error);
    redirect('/admin/invoicing?view=sales-tax&toast=sales_tax_settings_failed');
  }
  redirect('/admin/invoicing?view=sales-tax&toast=sales_tax_settings_saved');
}

async function disconnectQuickBooks(formData: FormData) {
  'use server';
  await requireAdminWriteAccess(invoicingHref('admin_write_denied'), 'invoicing');
  const rawView = String(formData.get('view') ?? '').trim();
  const view = rawView === 'accounts-receivable' || rawView === 'sent' || rawView === 'products' || rawView === 'customers' || rawView === 'sales-tax' ? rawView : 'queue';
  await disconnectQuickBooksConnection();
  redirect(`${invoicingViewHref(view)}${view === 'queue' ? '?' : '&'}toast=quickbooks_disconnected`);
}

async function linkQuickBooksCustomer(formData: FormData) {
  'use server';
  await requireAdminWriteAccess('/admin/invoicing?view=customers&toast=admin_write_denied', 'invoicing');
  const centerId = String(formData.get('center_id') ?? '').trim();
  const customerId = String(formData.get('quickbooks_customer_id') ?? '').trim();
  const mappingNote = String(formData.get('quickbooks_mapping_note') ?? '').trim();
  if (!centerId || !customerId) redirect(customersInvoicingHref('customer_mapping_selection_required', undefined, centerId));

  try {
    await linkPortalCenterToQuickBooksCustomer({ centerId, customerId, mappingNote });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to save QuickBooks customer mapping.';
    console.error('[invoicing] customer mapping failed', { centerId, customerId, error });
    redirect(customersInvoicingHref('customer_mapping_failed', message, centerId));
  }
  redirect(customersInvoicingHref('customer_mapping_saved', undefined, centerId));
}

async function createQuickBooksCustomer(formData: FormData) {
  'use server';
  await requireAdminWriteAccess('/admin/invoicing?view=customers&toast=admin_write_denied', 'invoicing');
  const centerId = String(formData.get('center_id') ?? '').trim();
  if (!centerId) redirect(customersInvoicingHref('customer_mapping_selection_required'));

  try {
    await createQuickBooksCustomerFromPortalCenter(centerId);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to create QuickBooks customer.';
    console.error('[invoicing] create QuickBooks customer failed', { centerId, error });
    redirect(customersInvoicingHref('customer_create_failed', message, centerId));
  }
  redirect(customersInvoicingHref('customer_created', undefined, centerId));
}

async function clearQuickBooksCustomerMapping(formData: FormData) {
  'use server';
  await requireAdminWriteAccess('/admin/invoicing?view=customers&toast=admin_write_denied', 'invoicing');
  const centerId = String(formData.get('center_id') ?? '').trim();
  if (!centerId) redirect(customersInvoicingHref('customer_mapping_selection_required'));

  try {
    await clearPortalCenterQuickBooksCustomer(centerId);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to clear QuickBooks customer mapping.';
    console.error('[invoicing] clear customer mapping failed', { centerId, error });
    redirect(customersInvoicingHref('customer_mapping_failed', message, centerId));
  }
  redirect(customersInvoicingHref('customer_mapping_cleared', undefined, centerId));
}

async function saveQuickBooksPaymentMethod(formData: FormData) {
  'use server';
  await requireAdminWriteAccess('/admin/invoicing?view=customers&toast=admin_write_denied', 'invoicing');
  const centerId = cleanText(formData.get('center_id'));
  if (!centerId) redirect(customersInvoicingHref('payment_method_failed'));

  const methodId = cleanText(formData.get('quickbooks_payment_method_id'));
  const methodType = normalizeQuickBooksSavedPaymentMethodType(formData.get('quickbooks_payment_method_type'));
  if (methodId && !methodType) redirect(customersInvoicingHref('payment_method_invalid', undefined, centerId));

  const last4 = cleanText(formData.get('quickbooks_payment_method_last4')).replace(/\D/g, '').slice(-4);
  const expMonth = cleanText(formData.get('quickbooks_payment_method_exp_month')).replace(/\D/g, '').slice(0, 2);
  const expYear = cleanText(formData.get('quickbooks_payment_method_exp_year')).replace(/\D/g, '').slice(0, 4);
  const supabase = getSupabaseAdmin();
  const { error } = await supabase
    .from('centers')
    .update({
      quickbooks_payment_method_brand: methodId ? cleanText(formData.get('quickbooks_payment_method_brand')) || null : null,
      quickbooks_payment_method_exp_month: methodId && methodType === 'card' ? expMonth || null : null,
      quickbooks_payment_method_exp_year: methodId && methodType === 'card' ? expYear || null : null,
      quickbooks_payment_method_id: methodId || null,
      quickbooks_payment_method_last4: methodId ? last4 || null : null,
      quickbooks_payment_method_note: methodId ? cleanText(formData.get('quickbooks_payment_method_note')) || null : null,
      quickbooks_payment_method_type: methodId ? methodType : null,
      quickbooks_payment_method_updated_at: new Date().toISOString(),
    })
    .eq('id', centerId);
  if (error) {
    console.error('[invoicing] payment method save failed', { centerId, error });
    redirect(customersInvoicingHref('payment_method_failed', error.message, centerId));
  }
  redirect(customersInvoicingHref('payment_method_saved', undefined, centerId));
}

async function saveBillingEmailCc(formData: FormData) {
  'use server';
  await requireAdminWriteAccess('/admin/invoicing?view=customers&toast=admin_write_denied', 'invoicing');
  const centerId = cleanText(formData.get('center_id'));
  if (!centerId) redirect(customersInvoicingHref('billing_cc_save_failed'));
  const access = await requireAdminSectionView('invoicing');
  if (access.centerScope !== null && !access.centerScope.includes(centerId)) {
    redirect(customersInvoicingHref('admin_write_denied'));
  }

  try {
    const billingEmailCc = parseBillingEmailCc(formData.get('billing_email_cc'));
    const { data, error } = await getSupabaseAdmin()
      .from('centers')
      .update({
        billing_email_cc: billingEmailCc,
      })
      .eq('id', centerId)
      .select('id')
      .single();
    if (error || !data) throw error ?? new Error('Customer was not found.');
  } catch (error) {
    console.error('[invoicing] billing CC save failed', { centerId, error });
    redirect(customersInvoicingHref('billing_cc_save_failed', errorMessage(error, 'Unable to save the billing CC list.'), centerId));
  }

  revalidatePath('/admin/invoicing');
  redirect(customersInvoicingHref('billing_cc_saved', undefined, centerId));
}

async function resetQuickBooksProducts(formData: FormData) {
  'use server';
  await requireAdminWriteAccess('/admin/invoicing?view=products&toast=admin_write_denied', 'invoicing');
  if (formData.get('confirm_product_reset') !== 'on') {
    redirect('/admin/invoicing?view=products&toast=product_reset_confirm_required');
  }

  const supabase = getSupabaseAdmin();
  const { data: products, error } = await supabase
    .from('products')
    .select('id,name,sku,description,active')
    .order('name', { ascending: true });
  if (error) {
    console.error('[invoicing] product load failed', error);
    redirect('/admin/invoicing?view=products&toast=product_reset_failed');
  }

  let toast: 'product_reset_saved' | 'product_reset_with_errors' = 'product_reset_saved';
  try {
    const result = await resetQuickBooksProductsFromPortal(products ?? []);
    await supabase
      .from('app_settings')
      .update({
        quickbooks_product_reset_error: null,
        quickbooks_product_reset_error_at: null,
        quickbooks_product_reset_last_result: {
          archiveErrorCount: result.archiveErrorCount,
          archiveErrors: result.archiveErrors,
          createdCount: result.createdCount,
          inactivatedCount: result.inactivatedCount,
          productErrorCount: result.productErrorCount,
          ranAt: new Date().toISOString(),
        },
      })
      .neq('id', '00000000-0000-0000-0000-000000000000');
    toast = result.archiveErrorCount || result.productErrorCount ? 'product_reset_with_errors' : 'product_reset_saved';
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to reset QuickBooks products.';
    console.error('[invoicing] product reset failed', error);
    await supabase
      .from('app_settings')
      .update({
        quickbooks_product_reset_error: message,
        quickbooks_product_reset_error_at: new Date().toISOString(),
        quickbooks_product_reset_last_result: null,
      })
      .neq('id', '00000000-0000-0000-0000-000000000000');
    redirect(productsInvoicingHref('product_reset_failed', message));
  }
  redirect(`/admin/invoicing?view=products&toast=${toast}`);
}

async function markInvoiceSentManually(formData: FormData) {
  'use server';
  const orderId = cleanText(formData.get('order_id'));
  const invoiceId = cleanText(formData.get('quickbooks_invoice_id'));
  const invoiceNumber = cleanText(formData.get('quickbooks_invoice_doc_number'));
  await requireAdminWriteAccess(invoicingHref('admin_write_denied'), 'invoicing');
  if (!orderId) redirect(invoicingHref('invoice_not_ready'));

  const supabase = getSupabaseAdmin();
  const startIso = quickBooksInvoicingStartIso();
  const { data: order } = await supabase
    .from('orders')
    .select('id,order_kind,status,created_at,invoice_status')
    .eq('id', orderId)
    .eq('order_source', 'portal')
    .single();

  if (!order || order.order_kind === PROSPECTING_SAMPLE_ORDER_KIND || order.status !== 'Shipped' || !order.created_at || new Date(order.created_at) < new Date(startIso)) {
    redirect(invoicingHref('invoice_not_ready'));
  }

  const quickBooksStatus = await getQuickBooksConnectionStatus();
  const { error } = await supabase
    .from('orders')
    .update({
      invoice_error: null,
      invoice_status: 'invoiced',
      invoiced_at: new Date().toISOString(),
      quickbooks_invoice_doc_number: invoiceNumber || invoiceId || null,
      quickbooks_invoice_id: invoiceId || null,
      quickbooks_invoice_url: invoiceId ? quickBooksInvoiceHref(invoiceId, quickBooksStatus.environment) : null,
      quickbooks_payment_error: null,
    })
    .eq('id', orderId)
    .eq('order_source', 'portal')
    .in('invoice_status', ['not_invoiced', 'invoicing', 'invoice_error']);
  if (error) {
    console.error('[invoicing] manual invoice mark failed', { error, orderId });
    redirect(invoicingHref('invoice_failed'));
  }

  redirect(invoicingHref('invoice_marked_sent'));
}

async function invoiceOrder(formData: FormData) {
  'use server';
  const orderId = String(formData.get('order_id') ?? '').trim();
  const delivery = String(formData.get('delivery') ?? '').trim() === 'pdf' ? 'pdf' : 'quickbooks';
  await requireAdminWriteAccess(invoicingHref('admin_write_denied'), 'invoicing');
  if (!orderId) redirect(invoicingHref('invoice_not_ready'));

  const supabase = getSupabaseAdmin();
  const startIso = quickBooksInvoicingStartIso();
  const { data: order } = await supabase
    .from('orders')
    .select('id,order_kind,status,archived_at,created_at,quickbooks_invoice_id,invoice_status,quickbooks_payment_id,quickbooks_payment_charge_id,quickbooks_payment_status,centers(id,billing_email_cc,quickbooks_customer_id),order_items(line_total_cents,product_name_snapshot,products(name,quickbooks_item_id))')
    .eq('id', orderId)
    .eq('order_source', 'portal')
    .single();

  if (!order || order.order_kind === PROSPECTING_SAMPLE_ORDER_KIND || order.status !== 'Shipped' || !order.created_at || new Date(order.created_at) < new Date(startIso)) {
    redirect(invoicingHref('invoice_not_ready'));
  }
  if (hasUnresolvedPayment(order)) redirect(invoicingHref('payment_review_required'));
  if (order.quickbooks_invoice_id && order.invoice_status !== 'invoice_error') redirect(invoicingHref('invoice_already_created'));
  if (invoiceableLineItemCount(order as any) === 0) {
    await supabase
      .from('orders')
      .update({
        invoice_error: 'This order has no invoiceable line items.',
        invoice_status: 'invoice_error',
      })
      .eq('id', orderId)
      .eq('order_source', 'portal');
    redirect(invoicingHref('invoice_no_line_items'));
  }
  const missingCustomerMapping = !cleanText(relatedOne((order as any).centers)?.quickbooks_customer_id);
  const missingProductMappings = ((order as any).order_items ?? [])
    .filter((item: any) => !cleanText(relatedOne(item.products)?.quickbooks_item_id));
  if (missingCustomerMapping || missingProductMappings.length) {
    redirect(invoicingHref('invoice_mapping_required'));
  }

  const claimQuery = supabase
    .from('orders')
    .update({ invoice_error: null, invoice_status: 'invoicing' })
    .eq('id', orderId)
    .eq('order_source', 'portal')
    .eq('status', 'Shipped')
    .neq('order_kind', PROSPECTING_SAMPLE_ORDER_KIND)
    .in('invoice_status', ['not_invoiced', 'invoice_error']);
  const claimResult = order.quickbooks_invoice_id
    ? await claimQuery.eq('quickbooks_invoice_id', order.quickbooks_invoice_id).select('id').single()
    : await claimQuery.is('quickbooks_invoice_id', null).select('id').single();

  if (claimResult.error || !claimResult.data) redirect(invoicingHref('invoice_already_created'));

  let successToast: 'invoice_created' | 'invoice_email_failed' | 'invoice_pdf_failed' | 'invoice_pdf_sent' = delivery === 'pdf' ? 'invoice_pdf_sent' : 'invoice_created';
  try {
    const invoice = await createQuickBooksInvoiceForOrder(orderId, {
      prepareEmailRecipients: true,
      sendQuickBooksEmail: delivery !== 'pdf',
    });
    let emailError = invoice.emailError;
    let emailSentAt = invoice.emailSentAt;

    if (delivery === 'pdf' && !emailError) {
      if (!invoice.emailTo) {
        emailError = 'Add a billing email before sending the invoice PDF.';
      } else {
        const pdf = await getQuickBooksInvoicePdf(invoice.id);
        const emailResult = await sendInvoicePdfEmail({
          cc: invoice.emailCc,
          customerName: invoice.customerName,
          invoiceNumber: invoice.docNumber || invoice.id,
          orderId,
          pdf,
          to: invoice.emailTo,
        });
        if (emailResult.ok) {
          emailSentAt = new Date().toISOString();
        } else {
          emailError = errorMessage(emailResult.error, 'QuickBooks invoice was created, but the PDF email could not be sent.');
        }
      }
    }

    const { error: updateError } = await supabase
      .from('orders')
      .update({
        invoice_error: emailError,
        invoice_status: emailError ? 'invoice_error' : 'invoiced',
        invoiced_at: new Date().toISOString(),
        quickbooks_invoice_email_sent_at: emailSentAt,
        quickbooks_invoice_email_to: invoice.emailRecipients ?? invoice.emailTo,
        quickbooks_invoice_doc_number: invoice.docNumber,
        quickbooks_invoice_id: invoice.id,
        quickbooks_invoice_url: invoice.url,
      })
      .eq('id', orderId)
      .eq('order_source', 'portal');
    if (updateError) throw updateError;
    if (emailError) successToast = delivery === 'pdf' ? 'invoice_pdf_failed' : 'invoice_email_failed';
  } catch (error) {
    const message = error instanceof QuickBooksConfigurationError
      ? error.message
      : error instanceof Error
        ? error.message
        : 'Unable to create QuickBooks invoice.';
    console.error('[invoicing] invoice failed', { error, orderId });
    await supabase
      .from('orders')
      .update({
        invoice_error: message,
        invoice_status: 'invoice_error',
      })
      .eq('id', orderId)
      .eq('order_source', 'portal');
    redirect(invoicingHref(error instanceof QuickBooksConfigurationError ? 'quickbooks_config_error' : 'invoice_failed'));
  }
  redirect(invoicingHref(successToast));
}

async function retryAutomaticBilling(formData: FormData) {
  'use server';
  const orderId = cleanText(formData.get('order_id'));
  await requireAdminWriteAccess(invoicingHref('admin_write_denied'), 'invoicing');
  if (!orderId) redirect(invoicingHref('invoice_not_ready'));

  const { data: order } = await getSupabaseAdmin().from('orders')
    .select('id,order_kind,status,archived_at,created_at,invoice_status,centers(name,quickbooks_customer_id),order_items(qty,line_total_cents,product_name_snapshot,products(name,sku,quickbooks_item_id))')
    .eq('id', orderId)
    .eq('order_source', 'portal')
    .single();
  if (!order || order.order_kind === PROSPECTING_SAMPLE_ORDER_KIND || order.status !== 'Shipped'
    || order.archived_at || !order.created_at || new Date(order.created_at) < new Date(quickBooksInvoicingStartIso())) {
    redirect(invoicingHref('invoice_not_ready'));
  }
  if (order.invoice_status !== 'invoice_error') redirect(invoicingHref('automatic_billing_not_ready'));
  if (invoiceableLineItemCount(order) === 0) redirect(invoicingHref('invoice_no_line_items'));
  if (missingOrderCustomerMapping(order) || missingOrderProductMappings(order).length) {
    redirect(invoicingHref('invoice_mapping_required'));
  }

  let result: Awaited<ReturnType<typeof fulfillShippedOrderBilling>>;
  try {
    result = await fulfillShippedOrderBilling(orderId);
  } catch (error) {
    console.error('[invoicing] automatic billing retry failed', { orderId, error });
    result = { status: 'error' };
  }
  revalidatePath('/admin/invoicing');
  revalidatePath(`/admin/orders/${orderId}`);
  redirect(invoicingHref(result.status === 'error' ? 'automatic_billing_failed'
    : result.status === 'skipped' ? 'automatic_billing_not_ready' : 'automatic_billing_complete'));
}

async function chargeSavedPaymentForOrder(formData: FormData) {
  'use server';
  const orderId = cleanText(formData.get('order_id'));
  await requireAdminWriteAccess(invoicingHref('admin_write_denied'), 'invoicing');
  if (!orderId) redirect(invoicingHref('invoice_not_ready'));

  const quickBooksStatus = await getQuickBooksConnectionStatus();
  if (!quickBooksStatus.connected) redirect(invoicingHref('quickbooks_not_connected'));
  if (!hasQuickBooksPaymentsScope(quickBooksStatus.grantedScopes)) redirect(invoicingHref('quickbooks_payments_not_authorized'));

  const supabase = getSupabaseAdmin();
  const startIso = quickBooksInvoicingStartIso();
  const { data: order } = await supabase
    .from('orders')
    .select('id,order_kind,status,archived_at,created_at,quickbooks_invoice_id,invoice_status,quickbooks_payment_id,centers(id,billing_email_cc,quickbooks_customer_id,quickbooks_payment_method_id,quickbooks_payment_method_type),order_items(line_total_cents,product_name_snapshot,products(name,quickbooks_item_id))')
    .eq('id', orderId)
    .eq('order_source', 'portal')
    .single();

  if (!order || (order as any).order_kind === PROSPECTING_SAMPLE_ORDER_KIND || (order as any).status !== 'Shipped' || !(order as any).created_at || new Date((order as any).created_at) < new Date(startIso)) {
    redirect(invoicingHref('invoice_not_ready'));
  }
  if (cleanText((order as any).quickbooks_payment_id)) redirect(invoicingHref('payment_already_recorded'));

  const center = relatedOne((order as any).centers);
  if (invoiceableLineItemCount(order as any) === 0) {
    await supabase
      .from('orders')
      .update({
        invoice_error: 'This order has no invoiceable line items.',
        invoice_status: 'invoice_error',
      })
      .eq('id', orderId)
      .eq('order_source', 'portal');
    redirect(invoicingHref('invoice_no_line_items'));
  }
  const missingCustomerMapping = !cleanText(center?.quickbooks_customer_id);
  const missingProductMappings = ((order as any).order_items ?? [])
    .filter((item: any) => !cleanText(relatedOne(item.products)?.quickbooks_item_id));
  if (missingCustomerMapping || missingProductMappings.length) {
    redirect(invoicingHref('invoice_mapping_required'));
  }

  const claimQuery = supabase
    .from('orders')
    .update({
      invoice_error: null,
      invoice_status: 'invoicing',
      quickbooks_payment_error: null,
    })
    .eq('id', orderId)
    .eq('order_source', 'portal')
    .eq('status', 'Shipped')
    .neq('order_kind', PROSPECTING_SAMPLE_ORDER_KIND)
    .is('quickbooks_payment_id', null)
    .in('invoice_status', ['not_invoiced', 'invoice_error']);
  const claimResult = (order as any).quickbooks_invoice_id
    ? await claimQuery.eq('quickbooks_invoice_id', (order as any).quickbooks_invoice_id).select('id').single()
    : await claimQuery.is('quickbooks_invoice_id', null).select('id').single();

  if (claimResult.error || !claimResult.data) redirect(invoicingHref('invoice_already_created'));

  let successToast: 'payment_receipt_sent' | 'payment_receipt_failed' = 'payment_receipt_sent';
  try {
    const invoice = await createQuickBooksPaidInvoiceForOrder(orderId);
    let receiptEmailError: string | null = invoice.emailError;
    let receiptEmailSentAt: string | null = null;

    if (!receiptEmailError && !invoice.emailTo) {
      receiptEmailError = 'Add a billing email before sending the payment receipt.';
    } else if (!receiptEmailError && invoice.emailTo) {
      const pdf = await getQuickBooksInvoicePdf(invoice.id);
      const emailResult = await sendPaymentReceiptEmail({
        amountCents: invoice.amountCents,
        cc: invoice.emailCc,
        customerName: invoice.customerName,
        invoiceNumber: invoice.docNumber || invoice.id,
        orderId,
        paymentMethodLabel: invoice.paymentMethodLabel,
        paymentMethodType: invoice.paymentMethodType,
        paymentStatus: invoice.paymentChargeStatus,
        pdf,
        to: invoice.emailTo,
      });
      if (emailResult.ok) {
        receiptEmailSentAt = new Date().toISOString();
      } else {
        receiptEmailError = errorMessage(emailResult.error, 'Payment was recorded, but the receipt email could not be sent.');
      }
    }

    const { error: updateError } = await supabase
      .from('orders')
      .update({
        invoice_error: null,
        invoice_status: 'invoiced',
        invoiced_at: new Date().toISOString(),
        quickbooks_invoice_doc_number: invoice.docNumber,
        quickbooks_invoice_email_to: invoice.emailRecipients ?? invoice.emailTo,
        quickbooks_invoice_id: invoice.id,
        quickbooks_invoice_url: invoice.url,
        quickbooks_payment_charge_id: invoice.paymentChargeId,
        quickbooks_payment_error: receiptEmailError,
        quickbooks_payment_id: invoice.paymentId,
        quickbooks_payment_method_label: invoice.paymentMethodLabel,
        quickbooks_payment_method_type: invoice.paymentMethodType,
        quickbooks_payment_status: invoice.paymentChargeStatus,
        quickbooks_receipt_email_sent_at: receiptEmailSentAt,
        quickbooks_receipt_email_to: invoice.emailRecipients ?? invoice.emailTo,
      })
      .eq('id', orderId)
      .eq('order_source', 'portal');
    if (updateError) throw updateError;
    if (receiptEmailError) successToast = 'payment_receipt_failed';
  } catch (error) {
    const message = error instanceof QuickBooksConfigurationError
      ? error.message
      : error instanceof Error
        ? error.message
        : 'Unable to charge the saved payment method.';
    console.error('[invoicing] saved payment charge failed', { error, orderId });
    await supabase
      .from('orders')
      .update({
        invoice_error: message,
        invoice_status: 'invoice_error',
        quickbooks_payment_error: message,
      })
      .eq('id', orderId)
      .eq('order_source', 'portal');
    redirect(invoicingHref(error instanceof QuickBooksConfigurationError ? 'quickbooks_config_error' : 'payment_failed'));
  }
  redirect(invoicingHref(successToast));
}

async function resendQuickBooksInvoice(formData: FormData) {
  'use server';
  const orderId = String(formData.get('order_id') ?? '').trim();
  await requireAdminWriteAccess('/admin/invoicing?view=sent&toast=admin_write_denied', 'invoicing');
  if (!orderId) redirect('/admin/invoicing?view=sent&toast=invoice_resend_failed');

  const supabase = getSupabaseAdmin();
  const { data: order, error: readError } = await supabase
    .from('orders')
    .select('id,quickbooks_invoice_id,invoice_status')
    .eq('id', orderId)
    .eq('order_source', 'portal')
    .single();
  if (readError || !order?.quickbooks_invoice_id) redirect('/admin/invoicing?view=sent&toast=invoice_resend_failed');

  let toast: 'invoice_resent' | 'invoice_resend_failed' = 'invoice_resent';
  try {
    const invoice = await createQuickBooksInvoiceForOrder(orderId, { sendQuickBooksEmail: true });
    const { error: updateError } = await supabase
      .from('orders')
      .update({
        invoice_error: invoice.emailError,
        invoice_status: 'invoiced',
        quickbooks_invoice_email_sent_at: invoice.emailSentAt,
        quickbooks_invoice_email_to: invoice.emailRecipients ?? invoice.emailTo,
        quickbooks_invoice_doc_number: invoice.docNumber,
        quickbooks_invoice_id: invoice.id,
        quickbooks_invoice_url: invoice.url,
      })
      .eq('id', orderId)
      .eq('order_source', 'portal');
    if (updateError) throw updateError;
    if (invoice.emailError) toast = 'invoice_resend_failed';
  } catch (error) {
    const message = errorMessage(error, 'Unable to resend that QuickBooks invoice.');
    console.error('[invoicing] QuickBooks invoice resend failed', { error, orderId });
    await supabase
      .from('orders')
      .update({
        invoice_error: message,
        invoice_status: 'invoiced',
      })
      .eq('id', orderId)
      .eq('order_source', 'portal');
    toast = 'invoice_resend_failed';
  }
  redirect(`/admin/invoicing?view=sent&toast=${toast}`);
}

async function resendInvoicePdf(formData: FormData) {
  'use server';
  const orderId = String(formData.get('order_id') ?? '').trim();
  await requireAdminWriteAccess('/admin/invoicing?view=sent&toast=admin_write_denied', 'invoicing');
  if (!orderId) redirect('/admin/invoicing?view=sent&toast=invoice_resend_pdf_failed');

  const supabase = getSupabaseAdmin();
  const { data: order, error: readError } = await supabase
    .from('orders')
    .select('id,quickbooks_invoice_id,quickbooks_invoice_doc_number,profiles(full_name),centers(name)')
    .eq('id', orderId)
    .eq('order_source', 'portal')
    .single();
  if (readError || !order?.quickbooks_invoice_id) redirect('/admin/invoicing?view=sent&toast=invoice_resend_pdf_failed');

  let toast: 'invoice_pdf_resent' | 'invoice_resend_pdf_failed' = 'invoice_pdf_resent';
  try {
    const recipients = await getQuickBooksInvoiceEmailRecipientsForOrder(orderId);
    const pdf = await getQuickBooksInvoicePdf(String((order as any).quickbooks_invoice_id));
    const invoiceNumber = cleanText((order as any).quickbooks_invoice_doc_number) || String((order as any).quickbooks_invoice_id);
    const emailResult = await sendInvoicePdfEmail({
      cc: recipients.cc,
      customerName: cleanText(relatedOne((order as any).centers)?.name) || cleanText(relatedOne((order as any).profiles)?.full_name) || 'there',
      invoiceNumber,
      orderId,
      pdf,
      to: recipients.to,
    });
    if (!emailResult.ok) throw emailResult.error;

    const { error: updateError } = await supabase
      .from('orders')
      .update({
        invoice_error: null,
        invoice_status: 'invoiced',
        quickbooks_invoice_email_sent_at: new Date().toISOString(),
        quickbooks_invoice_email_to: recipients.display,
      })
      .eq('id', orderId)
      .eq('order_source', 'portal');
    if (updateError) throw updateError;
  } catch (error) {
    const message = errorMessage(error, 'Unable to resend that invoice PDF.');
    console.error('[invoicing] invoice PDF resend failed', { error, orderId });
    await supabase
      .from('orders')
      .update({
        invoice_error: message,
        invoice_status: 'invoiced',
      })
      .eq('id', orderId)
      .eq('order_source', 'portal');
    toast = 'invoice_resend_pdf_failed';
  }
  redirect(`/admin/invoicing?view=sent&toast=${toast}`);
}

async function resendPaymentReceipt(formData: FormData) {
  'use server';
  const orderId = cleanText(formData.get('order_id'));
  await requireAdminWriteAccess('/admin/invoicing?view=sent&toast=admin_write_denied', 'invoicing');
  if (!orderId) redirect('/admin/invoicing?view=sent&toast=payment_receipt_failed');

  const supabase = getSupabaseAdmin();
  const { data: order, error: readError } = await supabase
    .from('orders')
    .select('id,subtotal_cents,quickbooks_invoice_id,quickbooks_invoice_doc_number,quickbooks_payment_id,quickbooks_payment_method_label,quickbooks_payment_method_type,quickbooks_payment_status,profiles(full_name),centers(name)')
    .eq('id', orderId)
    .eq('order_source', 'portal')
    .single();
  if (readError || !order?.quickbooks_invoice_id || !order?.quickbooks_payment_id) {
    redirect('/admin/invoicing?view=sent&toast=payment_receipt_failed');
  }

  let toast: 'payment_receipt_sent' | 'payment_receipt_failed' = 'payment_receipt_sent';
  try {
    const recipients = await getQuickBooksInvoiceEmailRecipientsForOrder(orderId);
    const pdf = await getQuickBooksInvoicePdf(String((order as any).quickbooks_invoice_id));
    const invoiceNumber = cleanText((order as any).quickbooks_invoice_doc_number) || String((order as any).quickbooks_invoice_id);
    const emailResult = await sendPaymentReceiptEmail({
      amountCents: Math.round(numericValue((order as any).subtotal_cents)),
      cc: recipients.cc,
      customerName: cleanText(relatedOne((order as any).centers)?.name) || cleanText(relatedOne((order as any).profiles)?.full_name) || 'there',
      invoiceNumber,
      orderId,
      paymentMethodLabel: cleanText((order as any).quickbooks_payment_method_label) || 'saved payment method',
      paymentMethodType: cleanText((order as any).quickbooks_payment_method_type) || 'saved_payment_method',
      paymentStatus: cleanText((order as any).quickbooks_payment_status) || 'RECORDED',
      pdf,
      to: recipients.to,
    });
    if (!emailResult.ok) throw emailResult.error;

    const { error: updateError } = await supabase
      .from('orders')
      .update({
        quickbooks_payment_error: null,
        quickbooks_receipt_email_sent_at: new Date().toISOString(),
        quickbooks_receipt_email_to: recipients.display,
      })
      .eq('id', orderId)
      .eq('order_source', 'portal');
    if (updateError) throw updateError;
  } catch (error) {
    const message = errorMessage(error, 'Unable to resend that payment receipt.');
    console.error('[invoicing] payment receipt resend failed', { error, orderId });
    await supabase
      .from('orders')
      .update({
        quickbooks_payment_error: message,
      })
      .eq('id', orderId)
      .eq('order_source', 'portal');
    toast = 'payment_receipt_failed';
  }
  redirect(`/admin/invoicing?view=sent&toast=${toast}`);
}

export default async function AdminInvoicingPage(props: { searchParams?: Promise<SearchParams> }) {
  const searchParams = await props.searchParams;
  const current = await requireAdminSectionView('invoicing');
  const canInvoice = adminCanEdit(current.access, 'invoicing');
  const activeView = invoicingViewParam(searchParams?.view);
  const toast = typeof searchParams?.toast === 'string' ? searchParams.toast : '';
  const errorDetail = typeof searchParams?.error === 'string' ? searchParams.error : '';
  const selectedToast = toastMessage(toast);
  const quickBooksStatus = await getQuickBooksConnectionStatus();
  const quickBooksPaymentsAuthorized = hasQuickBooksPaymentsScope(quickBooksStatus.grantedScopes);
  return (
    <section className="space-y-6">
      {selectedToast ? <StatusToast message={selectedToast.message} tone={selectedToast.tone} /> : null}

      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <span className="eyebrow">Finance</span>
          <h1 className="page-title mt-3">Invoicing</h1>
          <p className="mt-2 max-w-2xl text-sm text-slate-500">Shipped orders from {QUICKBOOKS_INVOICING_START_LABEL} forward appear here until QuickBooks has an invoice.</p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Link className="btn-secondary text-center" href="/admin/orders" prefetch={false}>Orders</Link>
          {quickBooksStatus.connected ? (
            <form action={disconnectQuickBooks} className="contents">
              <input type="hidden" name="view" value={activeView} />
              <PendingSubmitButton className="btn-secondary text-center" label="Disconnect QuickBooks" pendingLabel="Disconnecting..." />
            </form>
          ) : (
            <a className="btn-primary text-center" href="/api/admin/quickbooks/connect">Connect QuickBooks</a>
          )}
        </div>
      </div>

      {quickBooksStatus.missingConfig.length ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
          Missing {quickBooksStatus.missingConfig.join(', ')}.
        </div>
      ) : null}

      {quickBooksStatus.connected && !quickBooksPaymentsAuthorized ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
          Reconnect QuickBooks to authorize Payments before charging saved cards, checking accounts, or ACH/eCheck methods.
        </div>
      ) : null}

      <InvoicingViewTabs
        activeView={activeView}
        views={INVOICING_VIEWS.map((view) => ({
          ...view,
          href: invoicingViewHref(view.id),
        }))}
      />

      <Suspense key={activeView} fallback={
        <div className="card py-10 text-sm text-slate-600" role="status" aria-live="polite">
          Loading {INVOICING_VIEWS.find((view) => view.id === activeView)?.label.toLowerCase()}...
        </div>
      }>
        <InvoicingContent activeView={activeView} canInvoice={canInvoice} errorDetail={errorDetail} quickBooksStatus={quickBooksStatus} />
      </Suspense>
    </section>
  );
}

async function loadInvoiceQueue(supabase: Awaited<ReturnType<typeof createClient>>, view: InvoicingView, startIso: string) {
  const load = (withCheckoutId: boolean) => {
    const query = view !== 'queue'
      ? supabase.from('orders').select(INVOICE_QUEUE_SUMMARY_SELECT)
      : withCheckoutId
        ? supabase.from('orders').select(`checkout_id,${INVOICE_ORDER_SELECT}`)
        : supabase.from('orders').select(INVOICE_ORDER_SELECT);
    return query
      .eq('order_source', 'portal')
      .eq('status', 'Shipped')
      .neq('order_kind', PROSPECTING_SAMPLE_ORDER_KIND)
      .in('invoice_status', ['not_invoiced', 'invoicing', 'invoice_error'])
      .gte('created_at', startIso)
      .order('shipped_at', { ascending: true, nullsFirst: false })
      .order('created_at', { ascending: true });
  };
  const result = await load(true);
  // Pre-migration databases have no grouped orders. Only fall back for this
  // specific missing field, keeping the same order filters in both queries.
  const error = result.error;
  if (view === 'queue' && error && ['42703', 'PGRST204'].includes(error.code) && error.message.includes('checkout_id')) {
    return load(false);
  }
  return result;
}

async function InvoicingContent({ activeView, canInvoice, errorDetail, quickBooksStatus }: {
  activeView: InvoicingView;
  canInvoice: boolean;
  errorDetail: string;
  quickBooksStatus: Awaited<ReturnType<typeof getQuickBooksConnectionStatus>>;
}) {
  const startIso = quickBooksInvoicingStartIso();
  const supabase = await createClient();
  const [quickBooksCompanyInfo, quickBooksProductSummary, quickBooksItemsResult, quickBooksCustomersResult, salesTaxSettings, ordersResult, sentInvoicesResult, receivableOrdersResult, productsResult, centersResult, resetStatusResult] = await Promise.all([
    activeView === 'accounts-receivable' || activeView === 'sent' || activeView === 'products' || activeView === 'customers' ? getQuickBooksCompanyInfo() : Promise.resolve({ companyName: null, email: null, error: null, legalName: null, realmId: null }),
    activeView === 'products' ? getQuickBooksProductSummary() : Promise.resolve({ activeItemCount: null, error: null }),
    activeView === 'products' ? getQuickBooksActiveItems() : Promise.resolve({ error: null, items: [], truncated: false }),
    activeView === 'customers' ? getQuickBooksActiveCustomers() : Promise.resolve({ customers: [], error: null, truncated: false }),
    activeView === 'queue' || activeView === 'sales-tax' ? getQuickBooksSalesTaxSettings() : Promise.resolve({ states: [] }),
    loadInvoiceQueue(supabase, activeView, startIso),
    (activeView === 'sent'
      ? supabase.from('orders').select(INVOICE_ORDER_SELECT)
      : supabase.from('orders').select(INVOICE_ARCHIVE_SUMMARY_SELECT))
      .eq('order_source', 'portal')
      .eq('invoice_status', 'invoiced')
      .order('quickbooks_invoice_email_sent_at', { ascending: false, nullsFirst: false })
      .order('invoiced_at', { ascending: false, nullsFirst: false })
      .limit(100),
    activeView === 'accounts-receivable'
      ? supabase
          .from('orders')
          .select(INVOICE_ORDER_SELECT)
          .eq('order_source', 'portal')
          .not('quickbooks_invoice_id', 'is', null)
          .order('invoiced_at', { ascending: false, nullsFirst: false })
          .order('created_at', { ascending: false })
          .limit(500)
      : Promise.resolve({ data: [], error: null }),
    activeView === 'products'
      ? supabase
          .from('products')
          .select('id,name,sku,description,category,active,quickbooks_item_id,quickbooks_item_name,quickbooks_item_type,quickbooks_sync_status,quickbooks_synced_at,quickbooks_sync_error')
          .order('active', { ascending: false })
          .order('name', { ascending: true })
      : Promise.resolve({ data: [], error: null }),
    activeView === 'customers'
      ? supabase
          .from('centers')
          .select(CUSTOMER_SYNC_SELECT)
          .order('is_active', { ascending: false })
          .order('name', { ascending: true })
      : Promise.resolve({ data: [], error: null }),
    activeView === 'products'
      ? supabase
          .from('app_settings')
          .select('quickbooks_product_reset_error,quickbooks_product_reset_error_at,quickbooks_product_reset_last_result')
          .limit(1)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  const orders = (ordersResult.data ?? []) as InvoiceQueueOrder[];
  const sentInvoices = (sentInvoicesResult.data ?? []) as InvoiceQueueOrder[];
  const receivableOrders = (receivableOrdersResult.data ?? []) as InvoiceQueueOrder[];
  const receivablesResult = activeView === 'accounts-receivable' && quickBooksStatus.connected
    ? await getQuickBooksInvoiceReceivables(receivableOrders.map((order) => order.quickbooks_invoice_id ?? ''))
    : { error: null, invoices: [], missingIds: [] };
  const receivableByInvoiceId = new Map(receivablesResult.invoices.map((invoice) => [invoice.id, invoice]));
  const receivableRows = receivableOrders
    .map((order) => {
      const invoiceId = cleanText(order.quickbooks_invoice_id);
      const receivable = invoiceId ? receivableByInvoiceId.get(invoiceId) ?? null : null;
      return { order, receivable };
    })
    .filter((row) => row.receivable)
    .sort((left, right) => {
      const leftReceivable = left.receivable;
      const rightReceivable = right.receivable;
      if (!leftReceivable || !rightReceivable) return 0;
      const group = (timing: string) => timing === 'overdue' ? 0 : timing === 'not_due_yet' || timing === 'due_today' || timing === 'unknown' ? 1 : 2;
      const groupDelta = group(leftReceivable.timing) - group(rightReceivable.timing);
      if (groupDelta) return groupDelta;
      return (leftReceivable.timingDays ?? 9999) - (rightReceivable.timingDays ?? 9999);
    });
  const receivablesSummary = buildQuickBooksReceivablesSummary(receivablesResult.invoices);
  const unpaidBarTotal = receivablesSummary.unpaidCents || 1;
  const overduePercent = Math.min(100, Math.round((receivablesSummary.overdueCents / unpaidBarTotal) * 100));
  const notDuePercent = receivablesSummary.unpaidCents > 0 ? Math.min(100, Math.max(0, 100 - overduePercent)) : 0;
  const paidPercent = receivablesSummary.paidCents > 0 ? 100 : 0;
  const products = (productsResult.data ?? []) as ProductSyncRow[];
  const centers = (centersResult.data ?? []) as CustomerSyncRow[];
  const quickBooksItems = quickBooksItemsResult.items;
  const quickBooksCustomers = quickBooksCustomersResult.customers;
  const quickBooksCustomerCountLabel = quickBooksCustomersResult.error
    ? '—'
    : quickBooksCustomersResult.truncated
      ? `${quickBooksCustomers.length}+`
      : quickBooksCustomers.length;
  const centersLoadError = activeView === 'customers' && centersResult.error
    ? centersResult.error.message
    : null;
  if (centersLoadError) {
    console.error(JSON.stringify({
      level: 'error',
      message: 'invoicing_customer_centers_query_failed',
      error: centersLoadError,
    }));
  }
  const resetStatus = resetStatusResult.data as QuickBooksResetStatusRow | null;
  const quickBooksPaymentsAuthorized = hasQuickBooksPaymentsScope(quickBooksStatus.grantedScopes);
  const paidInvoiceReconciliation = activeView === 'queue' && quickBooksStatus.connected
    ? await reconcileQuickBooksPaidInvoicesForOrders(orders)
    : { error: null, reconciled: [] };
  const reconciledOrderIds = new Set(paidInvoiceReconciliation.reconciled.map((order) => order.orderId));
  const queueOrders = orders.filter((order) => !reconciledOrderIds.has(order.id));
  const readyOrders = queueOrders.filter(orderIsReadyToInvoice);
  const savedPaymentLookups = activeView === 'queue' && quickBooksStatus.connected && quickBooksPaymentsAuthorized
    ? await getQuickBooksSavedPaymentMethodLookups(
        queueOrders.map((order) => cleanText(relatedOne(order.centers)?.quickbooks_customer_id) || null)
      )
    : [];
  const savedPaymentLookupByCustomerId = new Map(savedPaymentLookups.map((lookup) => [lookup.customerId, lookup]));
  const needsMappingOrders = queueOrders.filter((order) => order.invoice_status !== 'invoicing' && !orderIsReadyToInvoice(order));
  const totalReadyCents = readyOrders.reduce((sum, order) => sum + Math.max(0, numericValue(order.subtotal_cents)), 0);
  const sentInvoiceTotalCents = sentInvoices.reduce((sum, order) => sum + Math.max(0, numericValue(order.subtotal_cents)), 0);
  const waitingCount = queueOrders.filter((order) => order.invoice_status === 'invoicing').length;
  const activeProducts = products.filter((product) => product.active !== false);
  const mappedProducts = activeProducts.filter((product) => Boolean(product.quickbooks_item_id));
  const unmappedProducts = activeProducts.filter((product) => !product.quickbooks_item_id && product.quickbooks_sync_status !== 'ignored');
  const ignoredProducts = activeProducts.filter((product) => product.quickbooks_sync_status === 'ignored');
  const productErrorCount = activeProducts.filter((product) => product.quickbooks_sync_status === 'sync_error').length;
  const activeCenters = centers.filter((center) => center.is_active !== false);
  const mappedCenters = activeCenters.filter((center) => Boolean(center.quickbooks_customer_id));
  const unmappedCenters = activeCenters.filter((center) => !center.quickbooks_customer_id && center.quickbooks_sync_status !== 'ignored');
  const customerMatches = buildQuickBooksCustomerMatches(activeCenters, quickBooksCustomers);
  const customerMatchByCenterId = new Map(customerMatches.map((match) => [match.centerId, match]));
  const customerById = new Map(quickBooksCustomers.map((customer) => [customer.id, customer]));
  const customerErrorCount = activeCenters.filter((center) => center.quickbooks_sync_status === 'sync_error').length;
  const productResetDisabledReasons = [
    !canInvoice ? 'Your admin account needs edit access for Invoicing.' : '',
    !quickBooksStatus.connected ? 'QuickBooks is not connected.' : '',
    quickBooksStatus.missingConfig.length ? `Missing ${quickBooksStatus.missingConfig.join(', ')}.` : '',
    quickBooksProductSummary.error ? quickBooksProductSummary.error : '',
    quickBooksItemsResult.error ? quickBooksItemsResult.error : '',
    !activeProducts.length ? 'There are no active portal products to sync.' : '',
  ].filter(Boolean);

  return (
    <section className="space-y-6">
      <div className="grid gap-4 md:grid-cols-5">
        <div className="stat-card">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">Ready</p>
          <p className="mt-2 text-3xl font-semibold text-slate-950">{readyOrders.length}</p>
          <p className="mt-1 text-sm text-slate-500">{usd(totalReadyCents)}</p>
        </div>
        <div className="stat-card">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">Needs mapping</p>
          <p className="mt-2 text-3xl font-semibold text-slate-950">{needsMappingOrders.length}</p>
          <p className="mt-1 text-sm text-slate-500">Customer or product links missing.</p>
        </div>
        <div className="stat-card">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">QuickBooks</p>
          <p className="mt-2 text-3xl font-semibold text-slate-950">{quickBooksStatus.environment === 'production' ? 'Live' : 'Sandbox'}</p>
          <p className="mt-1 text-sm text-slate-500">{quickBooksCompanyInfo.companyName ?? quickBooksStatus.realmId ?? 'Not connected'}</p>
        </div>
        <div className="stat-card">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">Archived</p>
          <p className="mt-2 text-3xl font-semibold text-slate-950">{sentInvoices.length}</p>
          <p className="mt-1 text-sm text-slate-500">{usd(sentInvoiceTotalCents)}</p>
        </div>
        <div className="stat-card">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">Working</p>
          <p className="mt-2 text-3xl font-semibold text-slate-950">{waitingCount}</p>
          <p className="mt-1 text-sm text-slate-500">Invoice requests in progress.</p>
        </div>
      </div>

      {activeView === 'queue' && paidInvoiceReconciliation.reconciled.length ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900">
          Linked {paidInvoiceReconciliation.reconciled.length} existing paid QuickBooks invoice{paidInvoiceReconciliation.reconciled.length === 1 ? '' : 's'} and removed {paidInvoiceReconciliation.reconciled.length === 1 ? 'it' : 'them'} from Ready to Invoice.
        </div>
      ) : null}

      {activeView === 'queue' && paidInvoiceReconciliation.error ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
          Unable to check QuickBooks for existing paid invoices: {paidInvoiceReconciliation.error}
        </div>
      ) : null}

      {activeView === 'accounts-receivable' ? (
        <div className="space-y-6">
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="stat-card">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">Unpaid</p>
                  <p className="mt-2 text-3xl font-semibold text-slate-950">{usd(receivablesSummary.unpaidCents)}</p>
                  <p className="mt-1 text-sm text-slate-500">Open QuickBooks balances on Sobrew invoices.</p>
                </div>
                <div className="sm:text-right">
                  <p className="text-lg font-semibold text-rose-700">{usd(receivablesSummary.overdueCents)}</p>
                  <p className="text-sm text-slate-500">Overdue</p>
                  <p className="mt-2 text-lg font-semibold text-slate-950">{usd(receivablesSummary.notDueYetCents)}</p>
                  <p className="text-sm text-slate-500">Not due yet</p>
                </div>
              </div>
              <div className="mt-5 flex h-3 overflow-hidden rounded-full bg-slate-200">
                <div className="bg-rose-500" style={{ width: `${overduePercent}%` }} />
                <div className="bg-slate-400" style={{ width: `${notDuePercent}%` }} />
              </div>
            </div>

            <div className="stat-card">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">Paid</p>
                  <p className="mt-2 text-3xl font-semibold text-slate-950">{usd(receivablesSummary.paidCents)}</p>
                  <p className="mt-1 text-sm text-slate-500">Paid Sobrew-created invoices in this view.</p>
                </div>
                <div className="sm:text-right">
                  <p className="text-lg font-semibold text-emerald-700">{receivablesResult.invoices.filter((invoice) => invoice.status === 'paid').length}</p>
                  <p className="text-sm text-slate-500">Paid invoices</p>
                </div>
              </div>
              <div className="mt-5 flex h-3 overflow-hidden rounded-full bg-slate-200">
                <div className="bg-emerald-500" style={{ width: `${paidPercent}%` }} />
              </div>
            </div>
          </div>

          {receivableOrdersResult.error ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-900">
              Unable to load local Sobrew invoices: {receivableOrdersResult.error.message}
            </div>
          ) : null}
          {receivablesResult.error ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
              {receivablesResult.error}
            </div>
          ) : null}
          {receivablesResult.missingIds.length ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
              {receivablesResult.missingIds.length} local invoice {receivablesResult.missingIds.length === 1 ? 'ID was' : 'IDs were'} not found in QuickBooks.
            </div>
          ) : null}
          {quickBooksStatus.connected ? (
            <div className="rounded-xl border border-slate-200 bg-white/70 px-4 py-3 text-sm text-slate-600">
              <p className="font-semibold text-slate-950">Connected QuickBooks company</p>
              <p className="mt-1">
                {quickBooksCompanyInfo.companyName || 'Unknown company'}
                {quickBooksCompanyInfo.legalName && quickBooksCompanyInfo.legalName !== quickBooksCompanyInfo.companyName ? ` - ${quickBooksCompanyInfo.legalName}` : ''}
              </p>
              <p className="mt-1 break-all text-xs text-slate-500">Company ID {quickBooksCompanyInfo.realmId ?? quickBooksStatus.realmId}</p>
              {quickBooksCompanyInfo.error ? <p className="mt-2 text-sm font-medium text-amber-800">{quickBooksCompanyInfo.error}</p> : null}
            </div>
          ) : null}

          <div className="card space-y-5">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
              <div>
                <h2 className="text-xl font-semibold tracking-tight text-slate-950">Accounts receivable</h2>
                <p className="mt-1 text-sm text-slate-500">Live QuickBooks balances for invoices created from Sobrew orders.</p>
              </div>
              <Link className="btn-secondary text-center" href="/admin/invoicing?view=accounts-receivable" prefetch={false}>Refresh balances</Link>
            </div>

            {quickBooksStatus.connected ? (
              receivableRows.length ? (
                <div className="overflow-x-auto">
                  <table className="min-w-[76rem] text-left text-sm">
                    <thead className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">
                      <tr>
                        <th className="px-3 py-2">Date</th>
                        <th className="px-3 py-2">No.</th>
                        <th className="px-3 py-2">Customer</th>
                        <th className="px-3 py-2 text-right">Amount</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="w-44 px-3 py-2 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {receivableRows.map((row) => {
                        const receivable = row.receivable;
                        if (!receivable) return null;
                        const isPaid = receivable.status === 'paid';
                        const statusTone = isPaid
                          ? 'bg-emerald-100 text-emerald-800'
                          : receivable.timing === 'overdue'
                            ? 'bg-rose-100 text-rose-800'
                            : 'bg-amber-100 text-amber-800';
                        return (
                          <tr key={row.order.id} className="align-top">
                            <td className="px-3 py-3 text-slate-600">{formatDateOnly(receivable.txnDate ?? row.order.invoiced_at ?? row.order.created_at)}</td>
                            <td className="px-3 py-3">
                              <p className="font-mono text-sm font-semibold text-slate-950">{receivable.docNumber || invoiceNumberLabel(row.order)}</p>
                              <p className="mt-1 break-all font-mono text-xs text-slate-500">QB {receivable.id}</p>
                            </td>
                            <td className="px-3 py-3">
                              <p className="font-semibold text-slate-950">{receivable.customerName || customerLabel(row.order)}</p>
                              <p className="mt-1 text-xs text-slate-500">Order {row.order.id.slice(0, 8)}</p>
                            </td>
                            <td className="px-3 py-3 text-right">
                              <p className="font-semibold text-slate-950">{usd(receivable.amountCents)}</p>
                              {!isPaid ? <p className="mt-1 text-xs text-slate-500">{usd(receivable.balanceCents)} open</p> : null}
                            </td>
                            <td className="px-3 py-3">
                              <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${statusTone}`}>
                                {receivable.statusLabel}
                              </span>
                              <p className="mt-1 text-xs text-slate-500">
                                {isPaid ? 'Paid in QuickBooks' : receivable.dueDate ? `Due ${formatDateOnly(receivable.dueDate)}` : 'No due date in QuickBooks'}
                              </p>
                            </td>
                            <td className="w-44 px-3 py-3">
                              <div className="flex w-full flex-col gap-2 sm:items-end">
                                <Link className="btn-secondary w-full whitespace-nowrap text-center text-xs" href={`/admin/orders/${row.order.id}`} prefetch={false}>Order</Link>
                                {row.order.quickbooks_invoice_url ? (
                                  <a className="btn-secondary w-full whitespace-nowrap text-center text-xs" href={row.order.quickbooks_invoice_url} target="_blank" rel="noreferrer">QuickBooks</a>
                                ) : null}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="text-sm text-slate-500">No Sobrew-created QuickBooks invoices were found for accounts receivable.</p>
              )
            ) : (
              <p className="text-sm text-slate-500">Connect QuickBooks to pull live invoice balances.</p>
            )}
          </div>
        </div>
      ) : activeView === 'sent' ? (
        <div className="card space-y-5">
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-slate-950">Invoice archive</h2>
            <p className="mt-1 text-sm text-slate-500">Latest invoices recorded from the portal or marked sent manually.</p>
          </div>

          {sentInvoices.length ? (
            <div className="overflow-x-auto">
              <table className="min-w-[86rem] text-left text-sm">
                <thead className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Invoice</th>
                    <th className="px-3 py-2">Customer</th>
                    <th className="px-3 py-2">Amount</th>
                    <th className="px-3 py-2">Created</th>
                    <th className="px-3 py-2">Email</th>
                    <th className="px-3 py-2">Payment</th>
                    <th className="px-3 py-2">Order</th>
                    <th className="px-3 py-2">Shipped</th>
                    <th className="px-3 py-2">Lines</th>
                    <th className="w-44 px-3 py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {sentInvoices.map((order) => {
                    const hasQuickBooksInvoice = Boolean(cleanText(order.quickbooks_invoice_id));
                    const hasRecordedPayment = Boolean(cleanText(order.quickbooks_payment_id));
                    const center = relatedOne(order.centers);
                    return (
                    <tr key={order.id} className="align-top">
                      <td className="px-3 py-3">
                        <p className="font-mono text-sm font-semibold text-slate-950">{invoiceNumberLabel(order)}</p>
                        <p className="mt-1 break-all font-mono text-xs text-slate-500">
                          {hasQuickBooksInvoice ? `QB ${order.quickbooks_invoice_id}` : 'Marked sent manually'}
                        </p>
                      </td>
                      <td className="px-3 py-3">
                        <p className="font-semibold text-slate-950">{customerLabel(order)}</p>
                        <p className="mt-1 text-xs text-slate-500">{relatedOne(order.centers)?.quickbooks_display_name || 'Mapped QuickBooks customer'}</p>
                      </td>
                      <td className="px-3 py-3 font-semibold text-slate-950">{usd(Math.round(numericValue(order.subtotal_cents)))}</td>
                      <td className="px-3 py-3 text-slate-600">{formatTimestamp(order.quickbooks_invoice_email_sent_at ?? order.invoiced_at ?? null)}</td>
                      <td className="max-w-[20rem] px-3 py-3 text-slate-600">
                        <p className="mb-3 break-all">{order.quickbooks_invoice_email_to || '—'}</p>
                        <BillingEmailRecipientPreview centerId={center?.id} connected={quickBooksStatus.connected && hasQuickBooksInvoice} orderId={order.id} />
                      </td>
                      <td className="min-w-[220px] px-3 py-3">
                        {hasRecordedPayment ? (
                          <div>
                            <span className="inline-flex rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-800">
                              {order.quickbooks_payment_status || 'Recorded'}
                            </span>
                            <p className="mt-1 text-xs text-slate-500">{order.quickbooks_payment_method_label || 'Saved payment method'}</p>
                            <p className="mt-1 break-all font-mono text-xs text-slate-500">QB payment {order.quickbooks_payment_id}</p>
                            <p className="mt-1 text-xs text-slate-500">
                              {order.quickbooks_receipt_email_sent_at ? `Receipt sent ${formatTimestamp(order.quickbooks_receipt_email_sent_at)}`
                                : order.quickbooks_invoice_email_sent_at ? `Paid invoice sent ${formatTimestamp(order.quickbooks_invoice_email_sent_at)}` : 'Receipt not sent'}
                            </p>
                            {order.quickbooks_payment_error ? <p className="mt-1 text-xs font-medium text-rose-700">{order.quickbooks_payment_error}</p> : null}
                          </div>
                        ) : (
                          <span className="text-slate-500">Not charged by portal</span>
                        )}
                      </td>
                      <td className="px-3 py-3 text-slate-600">{formatTimestamp(order.created_at)}</td>
                      <td className="px-3 py-3 text-slate-600">{formatTimestamp(order.shipped_at)}</td>
                      <td className="px-3 py-3 text-slate-600">{(order.order_items ?? []).length}</td>
                      <td className="w-44 px-3 py-3">
                        <div className="flex w-full flex-col gap-2 sm:items-end">
                          <Link className="btn-secondary w-full whitespace-nowrap text-center text-xs" href={`/admin/orders/${order.id}`} prefetch={false}>Order</Link>
                          {order.quickbooks_invoice_url ? (
                            <a className="btn-secondary w-full whitespace-nowrap text-center text-xs" href={order.quickbooks_invoice_url} target="_blank" rel="noreferrer">QuickBooks</a>
                          ) : null}
                          <form action="/api/admin/quickbooks/invoices/download" method="post" className="w-full">
                            <input type="hidden" name="order_id" value={order.id} />
                            <input type="hidden" name="view" value="sent" />
                            <button
                              className="btn-secondary w-full whitespace-nowrap text-center text-xs disabled:opacity-60"
                              disabled={!canInvoice || !quickBooksStatus.connected || !hasQuickBooksInvoice}
                              type="submit"
                            >
                              {hasQuickBooksInvoice ? 'Download PDF' : 'Manual invoice'}
                            </button>
                          </form>
                          <form action={resendQuickBooksInvoice} className="w-full">
                            <input type="hidden" name="order_id" value={order.id} />
                            <PendingSubmitButton
                              className="btn-secondary w-full whitespace-nowrap text-center text-xs"
                              disabled={!canInvoice || !quickBooksStatus.connected || !hasQuickBooksInvoice || hasRecordedPayment}
                              disabledLabel={!hasQuickBooksInvoice ? 'Manual invoice' : hasRecordedPayment ? 'Use receipt' : 'Resend invoice'}
                              label="Resend invoice"
                              pendingLabel="Resending..."
                            />
                          </form>
                          <form action={resendInvoicePdf} className="w-full">
                            <input type="hidden" name="order_id" value={order.id} />
                            <PendingSubmitButton
                              className="btn-secondary w-full whitespace-nowrap text-center text-xs"
                              disabled={!canInvoice || !quickBooksStatus.connected || !hasQuickBooksInvoice || hasRecordedPayment}
                              disabledLabel={!hasQuickBooksInvoice ? 'Manual invoice' : hasRecordedPayment ? 'Use receipt' : 'Resend PDF'}
                              label="Resend PDF"
                              pendingLabel="Sending PDF..."
                            />
                          </form>
                          {hasRecordedPayment && hasQuickBooksInvoice ? (
                            <form action={resendPaymentReceipt} className="w-full">
                              <input type="hidden" name="order_id" value={order.id} />
                              <PendingSubmitButton
                                className="btn-secondary w-full whitespace-nowrap text-center text-xs"
                                disabled={!canInvoice || !quickBooksStatus.connected}
                                disabledLabel="Resend receipt"
                                label="Resend receipt"
                                pendingLabel="Sending receipt..."
                              />
                            </form>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-slate-500">No QuickBooks invoices are archived yet.</p>
          )}
        </div>
      ) : activeView === 'sales-tax' ? (
        <div className="card space-y-5">
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-slate-950">Sales tax collection states</h2>
            <p className="mt-1 text-sm text-slate-500">For-profit centers shipping to these states will have QuickBooks invoice lines marked taxable. Tennessee is selected for in-state sales; add other states when Sobrew reaches nexus there.</p>
          </div>
          <form action={updateQuickBooksSalesTaxSettings} className="space-y-5">
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {US_STATE_OPTIONS.map(([code, label]) => (
                <label key={code} className="flex min-h-[3rem] items-center gap-3 rounded-xl border border-slate-200 bg-white/60 px-3 py-2 text-sm font-medium text-slate-700">
                  <input type="checkbox" name="sales_tax_state" value={code} defaultChecked={salesTaxSettings.states.includes(code)} />
                  <span>{code} - {label}</span>
                </label>
              ))}
            </div>
            <PendingSubmitButton className="btn-primary w-full sm:w-auto" label="Save Sales Tax States" pendingLabel="Saving..." />
          </form>
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            Mark each center&apos;s tax profile on the center detail page. Unknown and tax-exempt centers are sent to QuickBooks as non-taxable.
          </div>
        </div>
      ) : activeView === 'customers' ? (
        <div className="space-y-6">
          <div className="grid gap-4 md:grid-cols-4">
            <div className="stat-card">
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">Portal centers</p>
              <p className="mt-2 text-3xl font-semibold text-slate-950">{activeCenters.length}</p>
              <p className="mt-1 text-sm text-slate-500">{centers.length - activeCenters.length} inactive</p>
            </div>
            <div className="stat-card">
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">Mapped</p>
              <p className="mt-2 text-3xl font-semibold text-slate-950">{mappedCenters.length}</p>
              <p className="mt-1 text-sm text-slate-500">QuickBooks customers linked</p>
            </div>
            <div className="stat-card">
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">Unmapped</p>
              <p className="mt-2 text-3xl font-semibold text-slate-950">{unmappedCenters.length}</p>
              <p className="mt-1 text-sm text-slate-500">{customerErrorCount} errors</p>
            </div>
            <div className="stat-card">
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">QuickBooks customers</p>
              <p className="mt-2 text-3xl font-semibold text-slate-950">{quickBooksCustomerCountLabel}</p>
              <p className="mt-1 text-sm text-slate-500">{quickBooksStatus.connected ? quickBooksCustomersResult.error ? 'Unavailable' : 'Active in QuickBooks' : 'Not connected'}</p>
            </div>
          </div>

          {errorDetail ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-900">
              {errorDetail}
            </div>
          ) : null}
          {centersLoadError ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-900">
              Unable to load portal centers: {centersLoadError}
            </div>
          ) : null}
          {quickBooksCustomersResult.error && quickBooksStatus.connected ? (
            <div className="flex flex-col gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900 sm:flex-row sm:items-center sm:justify-between">
              <span>{quickBooksCustomersResult.error}</span>
              <InvoicingRefreshButton label="Try QuickBooks again" pendingLabel="Trying QuickBooks..." />
            </div>
          ) : null}
          {quickBooksCustomersResult.truncated && quickBooksCustomers.length ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
              Showing the first {quickBooksCustomers.length} active QuickBooks customers. Refresh to try loading the rest.
            </div>
          ) : null}
          {quickBooksStatus.connected ? (
            <div className="rounded-xl border border-slate-200 bg-white/70 px-4 py-3 text-sm text-slate-600">
              <p className="font-semibold text-slate-950">Connected QuickBooks company</p>
              <p className="mt-1">
                {quickBooksCompanyInfo.companyName || 'Unknown company'}
                {quickBooksCompanyInfo.legalName && quickBooksCompanyInfo.legalName !== quickBooksCompanyInfo.companyName ? ` - ${quickBooksCompanyInfo.legalName}` : ''}
              </p>
              <p className="mt-1 break-all text-xs text-slate-500">Company ID {quickBooksCompanyInfo.realmId ?? quickBooksStatus.realmId}</p>
              {quickBooksCompanyInfo.error ? <p className="mt-2 text-sm font-medium text-amber-800">{quickBooksCompanyInfo.error}</p> : null}
            </div>
          ) : null}

          <div className="card space-y-4">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
              <div>
                <h2 className="text-xl font-semibold tracking-tight text-slate-950">Customer mapping</h2>
                <p className="mt-1 text-sm text-slate-500">QuickBooks supplies billing details once a match is approved. Invoice recipients chosen during new-customer setup stay as entered.</p>
                <p className="mt-2 text-sm text-slate-500">New customers use the invoice email and optional CC saved during setup. Existing customers keep their QuickBooks recipients, additional app CC, and the CooperRiis order-creator rule.</p>
              </div>
              <InvoicingRefreshButton label="Refresh customers" />
            </div>

            {quickBooksStatus.connected ? (
              <div className="overflow-x-auto">
                <table className="min-w-[92rem] text-left text-sm">
                  <thead className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">
                    <tr>
                      <th className="px-3 py-2">Portal center</th>
                      <th className="px-3 py-2">Current QuickBooks link</th>
                      <th className="px-3 py-2">Suggested match</th>
                      <th className="px-3 py-2">Manual link</th>
                      <th className="px-3 py-2">Saved payment</th>
                      <th className="px-3 py-2">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {centers.map((center) => {
                      const mappedCustomer = center.quickbooks_customer_id ? customerById.get(center.quickbooks_customer_id) ?? null : null;
                      const suggestion = customerMatchByCenterId.get(center.id);
                      const suggestedCustomer = suggestion?.customer ?? null;
                      const isMapped = Boolean(center.quickbooks_customer_id);
                      const paymentMethod = savedPaymentMethodInfo(center);
                      return (
                        <tr key={center.id} id={`qb-center-${center.id}`} className="scroll-mt-24 align-top">
                          <td className="min-w-[220px] px-3 py-3">
                            <p className="font-semibold text-slate-950">{center.name}</p>
                            {center.legal_name && center.legal_name !== center.name ? <p className="mt-1 text-xs text-slate-500">Legal: {center.legal_name}</p> : null}
                            {center.billing_email ? <p className="mt-1 break-all text-xs text-slate-500">{center.invoice_recipients_configured_at ? 'Invoice email: ' : ''}{center.billing_email}</p> : null}
                            {centerBillingAddressLabel(center) ? <p className="mt-1 text-xs text-slate-500">{centerBillingAddressLabel(center)}</p> : null}
                            <span className={`mt-2 inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${center.is_active === false ? 'bg-slate-100 text-slate-600' : 'bg-emerald-100 text-emerald-800'}`}>
                              {center.is_active === false ? 'Inactive' : 'Active'}
                            </span>
                            <form action={saveBillingEmailCc} className="mt-4 space-y-2 border-t border-slate-200 pt-3">
                              <input type="hidden" name="center_id" value={center.id} />
                              <label className="block space-y-1 text-xs font-medium text-slate-700">
                                <span>Billing CC for invoices and receipts (optional)</span>
                                <textarea
                                  className="input min-h-20"
                                  defaultValue={(center.billing_email_cc ?? []).join(', ')}
                                  disabled={!canInvoice}
                                  name="billing_email_cc"
                                  placeholder="name@example.com, other@example.com"
                                  rows={3}
                                />
                              </label>
                              <p className="text-xs text-slate-500">Separate addresses with commas, semicolons, or new lines. {center.invoice_recipients_configured_at ? 'These are the CC recipients for this customer’s invoices. Leave blank to send without CC.' : 'These addresses are added to QuickBooks CC for future sends and resends. Leaving this blank keeps the CC saved in QuickBooks.'}</p>
                              <PendingSubmitButton className="btn-secondary w-full text-xs" disabled={!canInvoice} label="Save billing CC" pendingLabel="Saving..." />
                            </form>
                          </td>
                          <td className="min-w-[220px] px-3 py-3">
                            {isMapped ? (
                              <div>
                                <p className="font-semibold text-slate-950">{center.quickbooks_display_name || mappedCustomer?.displayName || center.quickbooks_customer_id}</p>
                                {center.quickbooks_company_name && center.quickbooks_company_name !== center.quickbooks_display_name ? <p className="mt-1 text-xs text-slate-500">{center.quickbooks_company_name}</p> : null}
                                <p className="mt-1 break-all font-mono text-xs text-slate-500">{center.quickbooks_customer_id}</p>
                                {center.quickbooks_synced_at ? <p className="mt-1 text-xs text-slate-500">Synced {formatTimestamp(center.quickbooks_synced_at)}</p> : null}
                              </div>
                            ) : (
                              <span className="text-slate-500">Not mapped</span>
                            )}
                          </td>
                          <td className="min-w-[260px] px-3 py-3">
                            {suggestedCustomer ? (
                              <div className="space-y-2">
                                <div>
                                  <p className="font-semibold text-slate-950">{quickBooksCustomerLabel(suggestedCustomer)}</p>
                                  {quickBooksCustomerAddressLabel(suggestedCustomer) ? <p className="mt-1 text-xs text-slate-500">{quickBooksCustomerAddressLabel(suggestedCustomer)}</p> : null}
                                  <p className="mt-1 text-xs text-slate-500">Score {suggestion?.score ?? 0} · {(suggestion?.reasons ?? []).join(', ')}</p>
                                </div>
                                {!isMapped ? (
                                  <form action={linkQuickBooksCustomer} className="space-y-2">
                                    <input type="hidden" name="center_id" value={center.id} />
                                    <input type="hidden" name="quickbooks_customer_id" value={suggestedCustomer.id} />
                                    <input type="hidden" name="quickbooks_mapping_note" value={`Approved suggested match: ${(suggestion?.reasons ?? []).join(', ')}`} />
                                    <PendingSubmitButton
                                      className="btn-primary w-full"
                                      disabled={!canInvoice}
                                      label="Approve match"
                                      pendingLabel="Saving..."
                                    />
                                  </form>
                                ) : null}
                              </div>
                            ) : (
                              <span className="text-slate-500">No strong suggestion</span>
                            )}
                          </td>
                          <td className="min-w-[280px] px-3 py-3">
                            <form action={linkQuickBooksCustomer} className="space-y-2">
                              <input type="hidden" name="center_id" value={center.id} />
                              <select className="input h-11" name="quickbooks_customer_id" defaultValue={center.quickbooks_customer_id ?? suggestedCustomer?.id ?? ''}>
                                <option value="">Choose QuickBooks customer</option>
                                {quickBooksCustomers.map((customer) => (
                                  <option key={customer.id} value={customer.id}>
                                    {quickBooksCustomerLabel(customer)}
                                  </option>
                                ))}
                              </select>
                              <input className="input h-11" name="quickbooks_mapping_note" placeholder="Mapping note" defaultValue={center.quickbooks_mapping_note ?? ''} />
                              <PendingSubmitButton
                                className="btn-secondary w-full"
                                disabled={!canInvoice || !quickBooksCustomers.length}
                                label="Save manual link"
                                pendingLabel="Saving..."
                              />
                            </form>
                          </td>
                          <td className="min-w-[300px] px-3 py-3">
                            <form action={saveQuickBooksPaymentMethod} className="space-y-2">
                              <input type="hidden" name="center_id" value={center.id} />
                              {paymentMethod.id ? (
                                <div>
                                  <p className="font-semibold text-slate-950">{paymentMethod.label}</p>
                                  <p className="mt-1 break-all font-mono text-xs text-slate-500">{paymentMethod.id}</p>
                                  {center.quickbooks_payment_method_updated_at ? <p className="mt-1 text-xs text-slate-500">Updated {formatTimestamp(center.quickbooks_payment_method_updated_at)}</p> : null}
                                </div>
                              ) : (
                                <p className="text-slate-500">No saved payment method</p>
                              )}
                              <div className="grid gap-2 sm:grid-cols-2">
                                <select className="input h-11 sm:col-span-2" name="quickbooks_payment_method_type" defaultValue={paymentMethod.type ?? ''}>
                                  <option value="">No automatic payment</option>
                                  <option value="card">Card</option>
                                  <option value="bank_account">Checking / ACH</option>
                                  <option value="echeck">eCheck</option>
                                </select>
                                <input className="input h-11 sm:col-span-2" name="quickbooks_payment_method_id" placeholder="QuickBooks saved payment ID" defaultValue={center.quickbooks_payment_method_id ?? ''} />
                                <input className="input h-11" name="quickbooks_payment_method_brand" placeholder="Brand or bank" defaultValue={center.quickbooks_payment_method_brand ?? ''} />
                                <input className="input h-11" name="quickbooks_payment_method_last4" placeholder="Last 4" defaultValue={center.quickbooks_payment_method_last4 ?? ''} />
                                <input className="input h-11" name="quickbooks_payment_method_exp_month" placeholder="Exp MM" defaultValue={center.quickbooks_payment_method_exp_month ?? ''} />
                                <input className="input h-11" name="quickbooks_payment_method_exp_year" placeholder="Exp YYYY" defaultValue={center.quickbooks_payment_method_exp_year ?? ''} />
                              </div>
                              <input className="input h-11" name="quickbooks_payment_method_note" placeholder="Payment note" defaultValue={center.quickbooks_payment_method_note ?? ''} />
                              <PendingSubmitButton
                                className="btn-secondary w-full"
                                disabled={!canInvoice}
                                label="Save payment method"
                                pendingLabel="Saving..."
                              />
                            </form>
                          </td>
                          <td className="min-w-[150px] px-3 py-3">
                            <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${center.quickbooks_sync_status === 'sync_error' ? 'bg-rose-100 text-rose-800' : isMapped ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>
                              {(center.quickbooks_sync_status ?? 'unmapped').replaceAll('_', ' ')}
                            </span>
                            {center.quickbooks_sync_error ? <p className="mt-2 text-xs font-medium text-rose-700">{center.quickbooks_sync_error}</p> : null}
                            {!isMapped ? (
                              <form action={createQuickBooksCustomer} className="mt-3">
                                <input type="hidden" name="center_id" value={center.id} />
                                <PendingSubmitButton
                                  className="btn-primary w-full"
                                  disabled={!canInvoice || !quickBooksStatus.connected}
                                  label="Create in QuickBooks"
                                  pendingLabel="Creating..."
                                />
                              </form>
                            ) : (
                              <form action={clearQuickBooksCustomerMapping} className="mt-3">
                                <input type="hidden" name="center_id" value={center.id} />
                                <PendingSubmitButton
                                  className="rounded-full border border-rose-200 px-4 py-2.5 text-sm font-semibold text-rose-700 transition-all duration-200 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-70"
                                  disabled={!canInvoice}
                                  label="Clear link"
                                  pendingLabel="Clearing..."
                                />
                              </form>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-slate-500">Connect QuickBooks to pull customers and approve mappings.</p>
            )}

            {quickBooksStatus.connected && !centers.length ? <p className="text-sm text-slate-500">No portal centers found.</p> : null}
            {quickBooksStatus.connected && !quickBooksCustomers.length && !quickBooksCustomersResult.error ? <p className="text-sm text-slate-500">No active QuickBooks customers found.</p> : null}
          </div>
        </div>
      ) : activeView === 'products' ? (
        <div className="space-y-6">
          <div className="grid gap-4 md:grid-cols-4">
            <div className="stat-card">
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">Portal products</p>
              <p className="mt-2 text-3xl font-semibold text-slate-950">{activeProducts.length}</p>
              <p className="mt-1 text-sm text-slate-500">{products.length - activeProducts.length} inactive</p>
            </div>
            <div className="stat-card">
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">Mapped</p>
              <p className="mt-2 text-3xl font-semibold text-slate-950">{mappedProducts.length}</p>
              <p className="mt-1 text-sm text-slate-500">{ignoredProducts.length} ignored</p>
            </div>
            <div className="stat-card">
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">Unmapped</p>
              <p className="mt-2 text-3xl font-semibold text-slate-950">{unmappedProducts.length}</p>
              <p className="mt-1 text-sm text-slate-500">{productErrorCount} errors</p>
            </div>
            <div className="stat-card">
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">QuickBooks items</p>
              <p className="mt-2 text-3xl font-semibold text-slate-950">{quickBooksProductSummary.activeItemCount === null ? '—' : quickBooksProductSummary.activeItemCount}</p>
              <p className="mt-1 text-sm text-slate-500">{quickBooksStatus.connected ? quickBooksProductSummary.error ? 'Unavailable' : 'Active in QuickBooks' : 'Not connected'}</p>
            </div>
          </div>

          {quickBooksProductSummary.error && quickBooksStatus.connected ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
              {quickBooksProductSummary.error}
            </div>
          ) : null}
          {errorDetail ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-900">
              {errorDetail}
            </div>
          ) : null}
          {resetStatus?.quickbooks_product_reset_error ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-900">
              <p>Last reset error{resetStatus.quickbooks_product_reset_error_at ? ` (${formatTimestamp(resetStatus.quickbooks_product_reset_error_at)})` : ''}:</p>
              <p className="mt-1">{resetStatus.quickbooks_product_reset_error}</p>
            </div>
          ) : null}
          {resetStatus?.quickbooks_product_reset_last_result ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900">
              Last reset: {String(resetStatus.quickbooks_product_reset_last_result.inactivatedCount ?? 0)} QuickBooks items inactivated, {String(resetStatus.quickbooks_product_reset_last_result.createdCount ?? 0)} portal products created, {String(resetStatus.quickbooks_product_reset_last_result.archiveErrorCount ?? 0)} archive errors, {String(resetStatus.quickbooks_product_reset_last_result.productErrorCount ?? 0)} product errors.
              {Array.isArray(resetStatus.quickbooks_product_reset_last_result.archiveErrors) && resetStatus.quickbooks_product_reset_last_result.archiveErrors.length ? (
                <ul className="mt-2 list-disc space-y-1 pl-5">
                  {resetStatus.quickbooks_product_reset_last_result.archiveErrors.map((error, index) => (
                    <li key={`${index}-${String(error).slice(0, 40)}`}>{String(error)}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          {quickBooksItemsResult.error && quickBooksStatus.connected ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
              {quickBooksItemsResult.error}
            </div>
          ) : null}
          {quickBooksStatus.connected ? (
            <div className="rounded-xl border border-slate-200 bg-white/70 px-4 py-3 text-sm text-slate-600">
              <p className="font-semibold text-slate-950">Connected QuickBooks company</p>
              <p className="mt-1">
                {quickBooksCompanyInfo.companyName || 'Unknown company'}
                {quickBooksCompanyInfo.legalName && quickBooksCompanyInfo.legalName !== quickBooksCompanyInfo.companyName ? ` - ${quickBooksCompanyInfo.legalName}` : ''}
              </p>
              <p className="mt-1 break-all text-xs text-slate-500">Company ID {quickBooksCompanyInfo.realmId ?? quickBooksStatus.realmId}</p>
              {quickBooksCompanyInfo.error ? <p className="mt-2 text-sm font-medium text-amber-800">{quickBooksCompanyInfo.error}</p> : null}
              <p className="mt-2 text-sm text-slate-500">If this is not your Sobrew QuickBooks company, disconnect and reconnect the correct company before previewing the product reset.</p>
            </div>
          ) : null}

          <div className="card space-y-4">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
              <div>
                <h2 className="text-xl font-semibold tracking-tight text-slate-950">Product sync</h2>
                <p className="mt-1 text-sm text-slate-500">This reset archives active QuickBooks products and creates new QuickBooks items from active portal products.</p>
              </div>
              <Link className="btn-secondary text-center" href="/admin/invoicing?view=products" prefetch={false}>Refresh preview</Link>
            </div>

            <QuickBooksProductResetForm
              action={resetQuickBooksProducts}
              activeProductCount={activeProducts.length}
              disabledReason={productResetDisabledReasons.join(' ')}
              environment={quickBooksStatus.environment}
            />

            <div className="overflow-x-auto">
              <table className="min-w-full text-left text-sm">
                <thead className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Product</th>
                    <th className="px-3 py-2">SKU</th>
                    <th className="px-3 py-2">Portal</th>
                    <th className="px-3 py-2">QuickBooks</th>
                    <th className="px-3 py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {products.map((product) => {
                    const mapped = Boolean(product.quickbooks_item_id);
                    const status = product.quickbooks_sync_status ?? 'unmapped';
                    return (
                      <tr key={product.id} className="align-top">
                        <td className="px-3 py-3">
                          <p className="font-semibold text-slate-950">{product.name}</p>
                          {product.category ? <p className="mt-1 text-xs text-slate-500">{product.category}</p> : null}
                        </td>
                        <td className="px-3 py-3 font-mono text-xs text-slate-600">{product.sku || '—'}</td>
                        <td className="px-3 py-3">
                          <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${product.active === false ? 'bg-slate-100 text-slate-600' : 'bg-emerald-100 text-emerald-800'}`}>
                            {product.active === false ? 'Inactive' : 'Active'}
                          </span>
                        </td>
                        <td className="px-3 py-3">
                          {mapped ? (
                            <div>
                              <p className="font-semibold text-slate-950">{product.quickbooks_item_name || product.name}</p>
                              <p className="mt-1 break-all text-xs text-slate-500">{product.quickbooks_item_id}</p>
                            </div>
                          ) : (
                            <span className="text-slate-500">Not mapped</span>
                          )}
                        </td>
                        <td className="px-3 py-3">
                          <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${status === 'sync_error' ? 'bg-rose-100 text-rose-800' : mapped ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>
                            {status.replaceAll('_', ' ')}
                          </span>
                          {product.quickbooks_sync_error ? <p className="mt-2 text-xs font-medium text-rose-700">{product.quickbooks_sync_error}</p> : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {!products.length ? <p className="text-sm text-slate-500">No portal products found.</p> : null}
          </div>

          <div className="card space-y-4">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
              <div>
                <h2 className="text-xl font-semibold tracking-tight text-slate-950">Existing QuickBooks products</h2>
                <p className="mt-1 text-sm text-slate-500">Active QuickBooks items pulled from the connected company.</p>
              </div>
              {quickBooksItemsResult.truncated ? (
                <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800">Showing first {quickBooksItems.length}</span>
              ) : null}
            </div>

            {quickBooksStatus.connected ? (
              <div className="overflow-x-auto">
                <table className="min-w-full text-left text-sm">
                  <thead className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">
                    <tr>
                      <th className="px-3 py-2">QuickBooks item</th>
                      <th className="px-3 py-2">SKU</th>
                      <th className="px-3 py-2">Type</th>
                      <th className="px-3 py-2">ID</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {quickBooksItems.map((item) => (
                      <tr key={item.id} className="align-top">
                        <td className="px-3 py-3">
                          <p className="font-semibold text-slate-950">{item.name}</p>
                          {item.fullyQualifiedName && item.fullyQualifiedName !== item.name ? (
                            <p className="mt-1 text-xs text-slate-500">{item.fullyQualifiedName}</p>
                          ) : null}
                        </td>
                        <td className="px-3 py-3 font-mono text-xs text-slate-600">{item.sku || '—'}</td>
                        <td className="px-3 py-3">
                          <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">{item.type || 'Item'}</span>
                        </td>
                        <td className="px-3 py-3 break-all font-mono text-xs text-slate-500">{item.id}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-slate-500">Connect QuickBooks to pull existing products.</p>
            )}

            {quickBooksStatus.connected && !quickBooksItems.length && !quickBooksItemsResult.error ? (
              <p className="text-sm text-slate-500">No active QuickBooks products found.</p>
            ) : null}
          </div>
        </div>
      ) : (
        <>
          <div className="space-y-4">
        {queueOrders.map((order) => {
          const isBusy = order.invoice_status === 'invoicing';
          const hasError = order.invoice_status === 'invoice_error';
          const missingMappedProducts = missingOrderProductMappings(order);
          const isTaxable = shouldCollectQuickBooksSalesTax(order, salesTaxSettings.states);
          const center = relatedOne(order.centers);
          const missingCustomerMapping = missingOrderCustomerMapping(order);
          const mappingBlocked = missingCustomerMapping || missingMappedProducts.length > 0;
          const noInvoiceableItems = invoiceableLineItemCount(order) === 0;
          const readyToInvoice = orderIsReadyToInvoice(order);
          const paymentMethod = savedPaymentMethodInfo(center);
          const hasSavedPaymentMethod = Boolean(paymentMethod.id && paymentMethod.type);
          const quickBooksCustomerId = cleanText(center?.quickbooks_customer_id);
          const paymentLookup = quickBooksCustomerId ? savedPaymentLookupByCustomerId.get(quickBooksCustomerId) ?? null : null;
          const quickBooksPaymentMethod = paymentLookup?.method ?? null;
          const paymentLookupError = cleanText(paymentLookup?.error);
          const hasKnownSavedPaymentMethod = hasSavedPaymentMethod || Boolean(quickBooksPaymentMethod);
          const noSavedPaymentFound = Boolean(paymentLookup && !quickBooksPaymentMethod && !paymentLookupError);
          const paymentLookupUnavailable = Boolean(paymentLookup && !quickBooksPaymentMethod && paymentLookupError);
          const hasRecordedPayment = Boolean(cleanText(order.quickbooks_payment_id));
          const unresolvedPayment = hasUnresolvedPayment(order);
          const chargeSavedPaymentDisabled = !canInvoice
            || !readyToInvoice
            || !quickBooksStatus.connected
            || !quickBooksPaymentsAuthorized
            || Boolean(quickBooksStatus.missingConfig.length)
            || hasRecordedPayment
            || noSavedPaymentFound
            || paymentLookupUnavailable;
          const taxStatus = center?.customer_tax_status === 'for_profit'
            ? 'For-profit'
            : center?.customer_tax_status === 'tax_exempt'
              ? 'Tax-exempt'
              : 'Tax profile unknown';
          return (
            <article key={order.id} className="card space-y-4">
              <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="break-words text-xl font-semibold tracking-tight text-slate-950">{customerLabel(order)}</h2>
                    <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${hasError ? 'bg-rose-100 text-rose-800' : isBusy ? 'bg-slate-100 text-slate-700' : mappingBlocked || noInvoiceableItems ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'}`}>
                      {hasError ? 'Invoice error' : isBusy ? 'Invoicing' : noInvoiceableItems ? 'No invoiceable items' : mappingBlocked ? 'Needs mapping' : 'Ready to invoice'}
                    </span>
                    <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${isTaxable ? 'bg-teal-100 text-teal-800' : 'bg-slate-100 text-slate-700'}`}>
                      {isTaxable ? 'Taxable in QuickBooks' : 'Non-taxable in QuickBooks'}
                    </span>
                    {order.archived_at ? (
                      <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">
                        Archived order
                      </span>
                    ) : null}
                    {hasKnownSavedPaymentMethod ? (
                      <span className="rounded-full bg-indigo-100 px-2.5 py-1 text-xs font-semibold text-indigo-800">
                        Saved payment found
                      </span>
                    ) : noSavedPaymentFound ? (
                      <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800">
                        No saved payment
                      </span>
                    ) : paymentLookupUnavailable ? (
                      <span className="rounded-full bg-rose-100 px-2.5 py-1 text-xs font-semibold text-rose-800">
                        Payment lookup unavailable
                      </span>
                    ) : null}
                    {hasRecordedPayment ? (
                      <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-800">
                        Payment recorded
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-2 text-sm text-slate-500">Shipped {formatTimestamp(order.shipped_at)} · Ordered {formatTimestamp(order.created_at)}</p>
                  <p className="mt-1 text-sm text-slate-500">{taxStatus} · Ship-to state {order.shipping_state || 'missing'}</p>
                  {hasSavedPaymentMethod ? <p className="mt-1 text-sm text-slate-500">Saved payment: {paymentMethod.label}</p> : null}
                  {!hasSavedPaymentMethod && quickBooksPaymentMethod ? (
                    <p className="mt-1 text-sm text-slate-500">
                      Saved payment in QuickBooks: {quickBooksPaymentMethod.label}
                      {paymentLookup && paymentLookup.methodCount > 1 ? ` (${paymentLookup.methodCount} saved methods found)` : ''}
                    </p>
                  ) : null}
                  {noSavedPaymentFound ? (
                    <p className="mt-1 text-sm font-medium text-amber-700">No saved card, checking, or ACH/eCheck method found in QuickBooks.</p>
                  ) : null}
                  {paymentLookupUnavailable ? (
                    <p className="mt-1 text-sm font-medium text-rose-700">Saved payment lookup unavailable: {paymentLookupError}</p>
                  ) : null}
                  {!hasSavedPaymentMethod && !quickBooksPaymentMethod && !noSavedPaymentFound && !paymentLookupUnavailable && !missingCustomerMapping ? <p className="mt-1 text-sm text-slate-500">QuickBooks will be checked for a saved card, checking, or ACH/eCheck method before charging.</p> : null}
                  <p className="mt-1 break-all text-sm text-slate-500">Order {order.id}</p>
                  {order.quickbooks_invoice_id ? (
                    <p className="mt-1 text-sm text-slate-500">
                      QuickBooks invoice <span className="font-mono font-semibold text-slate-700">{invoiceNumberLabel(order)}</span>
                    </p>
                  ) : null}
                  {order.quickbooks_payment_charge_id ? (
                    <p className="mt-1 text-sm text-slate-500">
                      QuickBooks payment transaction <span className="font-mono font-semibold text-slate-700">{order.quickbooks_payment_charge_id}</span>
                      {order.quickbooks_payment_status ? ` · ${order.quickbooks_payment_status}` : ''}
                    </p>
                  ) : null}
                  {order.quickbooks_payment_error ? <p className="mt-1 text-sm font-medium text-rose-700">{order.quickbooks_payment_error}</p> : null}
                </div>
                <div className="text-left lg:text-right">
                  <p className="text-2xl font-semibold text-slate-950">{usd(Math.round(numericValue(order.subtotal_cents)))}</p>
                  <p className="mt-1 text-sm text-slate-500">{(order.order_items ?? []).length} line items</p>
                </div>
              </div>

              <div className="grid gap-2 text-sm text-slate-600 sm:grid-cols-2 lg:grid-cols-3">
                {(order.order_items ?? []).slice(0, 6).map((item, index) => (
                  <div key={`${order.id}-${index}`} className="rounded-xl border border-slate-200 bg-white/65 px-3 py-2">
                    <p className="font-semibold text-slate-950">{productLabel(item)}</p>
                    <p className="mt-1">Qty {numericValue(item.qty).toLocaleString()} · {usd(Math.round(numericValue(item.line_total_cents)))}</p>
                  </div>
                ))}
              </div>

              {order.invoice_error ? <p className="text-sm font-medium text-rose-700">{order.invoice_error}</p> : null}
              {missingMappedProducts.length ? (
                <p className="text-sm font-medium text-amber-700">
                  Needs QuickBooks product mapping: {[...new Set(missingMappedProducts)].join(', ')}
                </p>
              ) : null}
              {missingCustomerMapping ? (
                <p className="text-sm font-medium text-amber-700">
                  Needs QuickBooks customer mapping for {customerLabel(order)}.
                </p>
              ) : null}

              <BillingEmailRecipientPreview centerId={center?.id} connected={quickBooksStatus.connected} orderId={order.id} />

              <div className="flex flex-col gap-3 sm:flex-row sm:justify-end">
                <Link className="btn-secondary text-center" href={`/admin/orders/${order.id}`} prefetch={false}>Open order</Link>
                {missingCustomerMapping ? <Link className="btn-secondary text-center" href="/admin/invoicing?view=customers" prefetch={false}>Map customer</Link> : null}
                {missingMappedProducts.length ? <Link className="btn-secondary text-center" href="/admin/invoicing?view=products" prefetch={false}>Map products</Link> : null}
                {hasError && !order.archived_at ? <form action={retryAutomaticBilling}>
                  <input type="hidden" name="order_id" value={order.id} />
                  <PendingSubmitButton
                    className="btn-primary w-full sm:w-auto"
                    disabled={!canInvoice || !readyToInvoice || !quickBooksStatus.connected || Boolean(quickBooksStatus.missingConfig.length)}
                    label="Retry automatic billing"
                    pendingLabel="Retrying billing..."
                  />
                </form> : null}
                <form action={chargeSavedPaymentForOrder}>
                  <input type="hidden" name="order_id" value={order.id} />
                  <PendingSubmitButton
                    className="btn-primary w-full sm:w-auto"
                    disabled={chargeSavedPaymentDisabled}
                    disabledLabel={
                      hasRecordedPayment
                        ? 'Payment recorded'
                        : !canInvoice
                          ? 'No invoicing access'
                          : isBusy
                            ? 'Invoicing...'
                            : noInvoiceableItems
                              ? 'No invoiceable items'
                              : mappingBlocked
                                ? 'Needs mapping'
                                : !quickBooksStatus.connected
                                  ? 'Connect QuickBooks'
                                  : Boolean(quickBooksStatus.missingConfig.length)
                                    ? 'Missing config'
                                    : !quickBooksPaymentsAuthorized
                                      ? 'Reconnect QuickBooks'
                                      : noSavedPaymentFound
                                        ? 'No saved payment'
                                        : paymentLookupUnavailable
                                          ? 'Lookup unavailable'
                                          : 'Charge saved payment'
                    }
                    label={order.quickbooks_payment_charge_id ? 'Record payment & send receipt' : hasKnownSavedPaymentMethod ? 'Charge saved payment & send receipt' : 'Check QuickBooks & charge'}
                    pendingLabel={order.quickbooks_payment_charge_id ? 'Recording...' : hasKnownSavedPaymentMethod ? 'Charging...' : 'Checking...'}
                  />
                </form>
                <form action={invoiceOrder}>
                  <input type="hidden" name="order_id" value={order.id} />
                  <PendingSubmitButton
                    className="btn-primary w-full sm:w-auto"
                    disabled={!canInvoice || !readyToInvoice || !quickBooksStatus.connected || Boolean(quickBooksStatus.missingConfig.length) || hasRecordedPayment || unresolvedPayment}
                    disabledLabel={unresolvedPayment ? 'Review payment first' : hasRecordedPayment ? 'Payment recorded' : isBusy ? 'Invoicing...' : noInvoiceableItems ? 'No invoiceable items' : mappingBlocked ? 'Needs mapping' : 'Create & send invoice'}
                    label="Create & send invoice"
                    pendingLabel="Invoicing..."
                  />
                </form>
                <form action={invoiceOrder}>
                  <input type="hidden" name="order_id" value={order.id} />
                  <input type="hidden" name="delivery" value="pdf" />
                  <PendingSubmitButton
                    className="btn-secondary w-full sm:w-auto"
                    disabled={!canInvoice || !readyToInvoice || !quickBooksStatus.connected || Boolean(quickBooksStatus.missingConfig.length) || hasRecordedPayment || unresolvedPayment}
                    disabledLabel={unresolvedPayment ? 'Review payment first' : hasRecordedPayment ? 'Payment recorded' : isBusy ? 'Invoicing...' : noInvoiceableItems ? 'No invoiceable items' : mappingBlocked ? 'Needs mapping' : 'Send PDF'}
                    label="Create & send PDF"
                    pendingLabel="Sending PDF..."
                  />
                </form>
                <form action="/api/admin/quickbooks/invoices/download" method="post">
                  <input type="hidden" name="order_id" value={order.id} />
                  <button
                    className="btn-secondary w-full sm:w-auto disabled:opacity-60"
                    disabled={!canInvoice || !readyToInvoice || !quickBooksStatus.connected || Boolean(quickBooksStatus.missingConfig.length) || hasRecordedPayment}
                    type="submit"
                  >
                    Create & download PDF
                  </button>
                </form>
              </div>

              <details className="rounded-xl border border-slate-200 bg-white/60 px-4 py-3">
                <summary className="cursor-pointer text-sm font-semibold text-slate-700">Mark sent manually in QuickBooks</summary>
                <form action={markInvoiceSentManually} className="mt-3 grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] lg:items-end">
                  <input type="hidden" name="order_id" value={order.id} />
                  <label className="space-y-1 text-sm font-medium text-slate-700">
                    <span>QuickBooks invoice ID</span>
                    <input className="input h-11" name="quickbooks_invoice_id" placeholder="Optional" />
                  </label>
                  <label className="space-y-1 text-sm font-medium text-slate-700">
                    <span>Invoice number</span>
                    <input className="input h-11" name="quickbooks_invoice_doc_number" placeholder="SO-####" />
                  </label>
                  <PendingSubmitButton
                    className="btn-secondary w-full lg:w-auto"
                    disabled={!canInvoice}
                    label="Mark sent"
                    pendingLabel="Saving..."
                  />
                </form>
              </details>
            </article>
          );
        })}
          </div>

          {!queueOrders.length ? (
            <div className="card text-sm text-slate-600">
              No shipped orders are ready to invoice from {QUICKBOOKS_INVOICING_START_LABEL} forward.
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
