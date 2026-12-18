import 'server-only';

import { createHash } from 'node:crypto';
import { env } from '@/lib/env';
import { mapWithConcurrency } from '@/lib/async-work';
import { parseBillingEmail, parseBillingEmailCc } from '@/lib/billing-email';
import { INVOICE_AUDIT_CC } from '@/lib/invoice-email-recipients';
import { isHeldStockReleaseForBilling, type HeldStockSaleBilling } from '@/lib/held-stock-billing';
import { sendInvoicePdfEmail, sendPaymentReceiptEmail } from '@/lib/email';
import {
  performQuickBooksRequest,
  QuickBooksRequestTimeoutError,
  QUICKBOOKS_BINARY_TIMEOUT_MS,
  QUICKBOOKS_PAYMENTS_READ_TIMEOUT_MS,
  QUICKBOOKS_PAYMENTS_WRITE_TIMEOUT_MS,
  QUICKBOOKS_READ_TIMEOUT_MS,
  QUICKBOOKS_TOKEN_TIMEOUT_MS,
  QUICKBOOKS_WRITE_TIMEOUT_MS,
} from '@/lib/quickbooks-request';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import type { Database } from '@/lib/supabase/schema';

const QUICKBOOKS_CONNECTION_ID = 'default';
const QUICKBOOKS_ACCOUNTING_SCOPE = 'com.intuit.quickbooks.accounting';
const QUICKBOOKS_PAYMENT_SCOPE = 'com.intuit.quickbooks.payment';
const QUICKBOOKS_OAUTH_SCOPE = `${QUICKBOOKS_ACCOUNTING_SCOPE} ${QUICKBOOKS_PAYMENT_SCOPE}`;
const DEFAULT_QUICKBOOKS_SALES_TAX_STATES = ['TN'];
const QUICKBOOKS_LINE_TAXABLE_CODE = 'TAX';
const QUICKBOOKS_LINE_NON_TAXABLE_CODE = 'NON';
const QUICKBOOKS_TOKEN_ENDPOINT = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';
const QUICKBOOKS_BUSINESS_TIME_ZONE = 'America/Chicago';
const QUICKBOOKS_DEFAULT_SHIP_VIA = 'UPS';
const QUICKBOOKS_DEFAULT_TRACKING_NOTE = 'See shipped order email';
const QUICKBOOKS_INVOICE_CREATE_MAX_ATTEMPTS = 5;
const QUICKBOOKS_SAVED_PAYMENT_LOOKUP_BATCH_SIZE = 4;
const QUICKBOOKS_CUSTOMER_LIST_BUDGET_MS = 25_000;

type QuickBooksEnvironment = 'production' | 'sandbox';
type CustomerTaxStatus = 'unknown' | 'for_profit' | 'tax_exempt';

type QuickBooksConnection = {
  access_token: string;
  access_token_expires_at: string;
  environment: QuickBooksEnvironment | string;
  realm_id: string;
  refresh_token: string;
  scope?: string | null;
};

type QuickBooksTokenResponse = {
  access_token: string;
  expires_in: number;
  refresh_token: string;
  scope?: string;
  x_refresh_token_expires_in?: number;
};

type QuickBooksRef = {
  name?: string;
  value: string;
};

type QuickBooksOrderItem = {
  line_total_cents: number | string;
  product_name_snapshot: string | null;
  product_id?: string | null;
  products?: {
    name: string | null;
    quickbooks_item_id?: string | null;
    quickbooks_item_name?: string | null;
    sku: string | null;
  } | Array<{
    name: string | null;
    quickbooks_item_id?: string | null;
    quickbooks_item_name?: string | null;
    sku: string | null;
  }> | null;
  qty: number | string;
  unit_price_cents: number | string;
};

type QuickBooksInvoiceCenter = {
  automatic_invoice_only?: boolean;
  billing_email?: string | null;
  billing_email_cc?: string[] | null;
  invoice_recipients_configured_at?: string | null;
  customer_tax_status?: CustomerTaxStatus | string | null;
  id?: string | null;
  quickbooks_customer_id?: string | null;
  quickbooks_display_name?: string | null;
  quickbooks_payment_method_brand?: string | null;
  quickbooks_payment_method_exp_month?: string | null;
  quickbooks_payment_method_exp_year?: string | null;
  quickbooks_payment_method_id?: string | null;
  quickbooks_payment_method_last4?: string | null;
  quickbooks_payment_method_type?: string | null;
  name: string | null;
};

type QuickBooksSalesTaxOrder = {
  centers?: QuickBooksInvoiceCenter | QuickBooksInvoiceCenter[] | null;
  held_stock_sales?: HeldStockSaleBilling | HeldStockSaleBilling[] | null;
  shipping_state: string | null;
};

type QuickBooksOrderBillingSource = {
  order_source?: string | null;
  shopify_order_id?: string | null;
};

type QuickBooksInvoiceOrder = QuickBooksOrderBillingSource & {
  center_id?: string | null;
  centers?: QuickBooksInvoiceCenter | QuickBooksInvoiceCenter[] | null;
  held_stock_sales?: HeldStockSaleBilling | HeldStockSaleBilling[] | null;
  created_at: string | null;
  id: string;
  notes: string | null;
  order_items?: QuickBooksOrderItem[] | null;
  profiles?: { email: string | null; full_name: string | null } | { email: string | null; full_name: string | null }[] | null;
  quickbooks_invoice_id?: string | null;
  shipping_address1: string | null;
  shipping_address2: string | null;
  shipping_city: string | null;
  shipping_company?: string | null;
  shipping_name: string | null;
  shipping_state: string | null;
  shipping_zip: string | null;
  subtotal_cents?: number | string | null;
};

export type QuickBooksPaidInvoiceReconciliationOrder = QuickBooksOrderBillingSource & {
  archived_at?: string | null;
  checkout_id?: string | null;
  centers?: {
    quickbooks_customer_id?: string | null;
  } | Array<{
    quickbooks_customer_id?: string | null;
  }> | null;
  created_at: string | null;
  id: string;
  order_items?: Array<{
    line_total_cents: number | string | null;
  }> | null;
  quickbooks_invoice_id?: string | null;
  quickbooks_payment_id?: string | null;
  shipped_at: string | null;
  subtotal_cents?: number | string | null;
};

type QuickBooksInvoiceRecord = {
  BillEmail?: { Address?: string | null } | null;
  BillEmailCc?: { Address?: string | null } | null;
  CustomerRef?: QuickBooksRef | null;
  DocNumber?: string | null;
  Id?: string | number | null;
  SyncToken?: string | number | null;
};

export type QuickBooksDuplicateDocNumberError = {
  docNumber: string;
  txnId: string | null;
};

export type QuickBooksConnectionStatus = {
  connected: boolean;
  environment: QuickBooksEnvironment;
  grantedScopes: string[];
  missingConfig: string[];
  realmId: string | null;
};

export type QuickBooksCompanyInfo = {
  companyName: string | null;
  email: string | null;
  error: string | null;
  legalName: string | null;
  realmId: string | null;
};

export type CreatedQuickBooksInvoice = {
  amountCents: number;
  customerName: string;
  docNumber: string | null;
  emailCc: string | null;
  emailError: string | null;
  emailRecipients: string | null;
  emailSentAt: string | null;
  emailTo: string | null;
  id: string;
  url: string | null;
};

export type QuickBooksInvoicePdf = {
  content: Buffer;
  filename: string;
};

export type QuickBooksSavedPaymentMethodType = 'card' | 'bank_account' | 'echeck';

export type QuickBooksSavedPaymentMethod = {
  brand?: string | null;
  expMonth?: string | null;
  expYear?: string | null;
  id: string;
  label: string;
  last4?: string | null;
  type: QuickBooksSavedPaymentMethodType;
};

export type QuickBooksSavedPaymentMethodLookup = {
  customerId: string;
  error: string | null;
  method: QuickBooksSavedPaymentMethod | null;
  methodCount: number;
};

export type QuickBooksInvoiceEmailRecipients = {
  all: string[];
  cc: string[];
  display: string | null;
  to: string[];
};

export type CreatedQuickBooksPaidInvoice = CreatedQuickBooksInvoice & {
  paymentChargeId: string;
  paymentChargeStatus: string;
  paymentId: string;
  paymentMethodLabel: string;
  paymentMethodType: QuickBooksSavedPaymentMethodType;
};

export type QuickBooksProductSummary = {
  activeItemCount: number | null;
  error: string | null;
};

export type QuickBooksCatalogItem = {
  active: boolean;
  fullyQualifiedName: string | null;
  id: string;
  name: string;
  sku: string | null;
  syncToken: string | null;
  type: string | null;
};

export type QuickBooksCatalogItemsResult = {
  error: string | null;
  items: QuickBooksCatalogItem[];
  truncated: boolean;
};

export type QuickBooksCustomerAddress = {
  city: string | null;
  line1: string | null;
  line2: string | null;
  postalCode: string | null;
  state: string | null;
};

export type QuickBooksCustomerRecord = {
  active: boolean;
  billAddress: QuickBooksCustomerAddress;
  companyName: string | null;
  displayName: string;
  email: string | null;
  fullyQualifiedName: string | null;
  id: string;
  phone: string | null;
  syncToken: string | null;
};

export type QuickBooksCustomersResult = {
  customers: QuickBooksCustomerRecord[];
  error: string | null;
  truncated: boolean;
};

export type QuickBooksInvoiceReceivableStatus = 'paid' | 'unpaid';

export type QuickBooksInvoiceReceivableTiming = 'paid' | 'overdue' | 'due_today' | 'not_due_yet' | 'unknown';

export type QuickBooksInvoiceReceivable = {
  amountCents: number;
  balanceCents: number;
  customerName: string | null;
  docNumber: string | null;
  dueDate: string | null;
  id: string;
  paidAmountCents: number;
  /** Present only when requested; null means the payment date cannot be verified. */
  paidDate?: string | null;
  status: QuickBooksInvoiceReceivableStatus;
  statusLabel: string;
  timing: QuickBooksInvoiceReceivableTiming;
  timingDays: number | null;
  txnDate: string | null;
};

export type QuickBooksInvoiceReceivablesResult = {
  error: string | null;
  invoices: QuickBooksInvoiceReceivable[];
  missingIds: string[];
};

export type QuickBooksPaidInvoiceMatch = {
  amountCents: number;
  createdAt: string | null;
  docNumber: string | null;
  emailTo: string | null;
  invoiceId: string;
  paymentId: string | null;
  txnDate: string | null;
};

export type QuickBooksPaidInvoiceReconciliation = QuickBooksPaidInvoiceMatch & {
  orderId: string;
};

export type QuickBooksPaidInvoiceReconciliationResult = {
  error: string | null;
  reconciled: QuickBooksPaidInvoiceReconciliation[];
};

export type QuickBooksReceivablesSummary = {
  notDueYetCents: number;
  overdueCents: number;
  paidCents: number;
  unpaidCents: number;
};

export type QuickBooksPortalCenter = {
  billing_address1?: string | null;
  billing_address2?: string | null;
  billing_city?: string | null;
  billing_email?: string | null;
  invoice_recipients_configured_at?: string | null;
  billing_phone?: string | null;
  billing_state?: string | null;
  billing_zip?: string | null;
  id: string;
  is_active: boolean | null;
  legal_name?: string | null;
  name: string | null;
  quickbooks_company_name?: string | null;
  quickbooks_customer_id?: string | null;
  quickbooks_display_name?: string | null;
};

type QuickBooksCenterLocation = {
  address1: string | null;
  address2: string | null;
  city: string | null;
  is_active: boolean | null;
  name: string | null;
  state: string | null;
  zip: string | null;
};

type QuickBooksPortalCenterWithLocations = QuickBooksPortalCenter & {
  center_locations?: QuickBooksCenterLocation[] | null;
};

export type QuickBooksCustomerMatch = {
  centerId: string;
  customer: QuickBooksCustomerRecord | null;
  reasons: string[];
  score: number;
};

export type QuickBooksPortalProduct = {
  active: boolean | null;
  description: string | null;
  id: string;
  name: string | null;
  quickbooks_item_id?: string | null;
  sku: string | null;
};

export type QuickBooksProductResetResult = {
  archiveErrorCount: number;
  archiveErrors: string[];
  createdCount: number;
  inactivatedCount: number;
  productErrorCount: number;
};

export type QuickBooksProductCreateResult = {
  createdCount: number;
  productErrorCount: number;
};

export type QuickBooksSalesTaxSettings = {
  states: string[];
};

export class QuickBooksConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuickBooksConfigurationError';
  }
}

class QuickBooksNoSavedPaymentMethodError extends QuickBooksConfigurationError {}

class QuickBooksInvoiceOnlyCustomerError extends Error {}

class QuickBooksPaymentDeclinedError extends Error {}

function isShopifyPrepaidOrder(order: QuickBooksOrderBillingSource) {
  return order.order_source === 'shopify' || Boolean(order.shopify_order_id);
}

function assertOrderRequiresQuickBooksBilling(order: QuickBooksOrderBillingSource) {
  if (isShopifyPrepaidOrder(order)) {
    throw new Error('This Shopify order is already paid. Do not invoice or charge it in QuickBooks.');
  }
}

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

function amountFromCents(value: number | string | null | undefined) {
  return Number((numericValue(value) / 100).toFixed(2));
}

function amountStringFromCents(value: number | string | null | undefined) {
  return amountFromCents(value).toFixed(2);
}

function centsFromAmount(value: number | string | null | undefined) {
  const parsed = numericValue(value);
  return Math.round(parsed * 100);
}

function invoiceableTotalCents(order: {
  order_items?: Array<{ line_total_cents: number | string | null }> | null;
  subtotal_cents?: number | string | null;
}) {
  const lineTotal = (order.order_items ?? [])
    .reduce((sum, item) => sum + Math.max(0, numericValue(item.line_total_cents)), 0);
  return Math.round(lineTotal || Math.max(0, numericValue(order.subtotal_cents)));
}

function normalizePaymentMethodLast4(value: unknown) {
  return cleanText(value).replace(/\D/g, '').slice(-4);
}

export function normalizeQuickBooksSavedPaymentMethodType(value: unknown): QuickBooksSavedPaymentMethodType | null {
  const normalized = cleanText(value).toLowerCase().replace(/[\s-]+/g, '_');
  if (normalized === 'card' || normalized === 'credit_card' || normalized === 'debit_card') return 'card';
  if (normalized === 'bank' || normalized === 'bank_account' || normalized === 'checking' || normalized === 'ach') return 'bank_account';
  if (normalized === 'echeck' || normalized === 'e_check') return 'echeck';
  return null;
}

export function quickBooksSavedPaymentMethodLabel(method: Partial<QuickBooksInvoiceCenter> | null | undefined) {
  const type = normalizeQuickBooksSavedPaymentMethodType(method?.quickbooks_payment_method_type);
  const brand = cleanText(method?.quickbooks_payment_method_brand);
  const last4 = normalizePaymentMethodLast4(method?.quickbooks_payment_method_last4);
  const fallback = type === 'card' ? 'Saved card' : type === 'bank_account' ? 'Saved bank account' : type === 'echeck' ? 'Saved eCheck' : 'Saved payment method';
  if (brand && last4) return `${brand} ending ${last4}`;
  if (last4) return `${fallback} ending ${last4}`;
  if (brand) return brand;
  return fallback;
}

function savedPaymentMethodForOrder(order: QuickBooksInvoiceOrder): QuickBooksSavedPaymentMethod {
  const center = relatedOne(order.centers);
  const id = cleanText(center?.quickbooks_payment_method_id);
  const type = normalizeQuickBooksSavedPaymentMethodType(center?.quickbooks_payment_method_type);
  if (!id || !type) throw new QuickBooksConfigurationError('Add a saved QuickBooks payment method to this customer before charging automatically.');
  return {
    brand: cleanText(center?.quickbooks_payment_method_brand) || null,
    expMonth: cleanText(center?.quickbooks_payment_method_exp_month) || null,
    expYear: cleanText(center?.quickbooks_payment_method_exp_year) || null,
    id,
    label: quickBooksSavedPaymentMethodLabel(center),
    last4: normalizePaymentMethodLast4(center?.quickbooks_payment_method_last4) || null,
    type,
  };
}

function cachedSavedPaymentMethodForOrder(order: QuickBooksInvoiceOrder): QuickBooksSavedPaymentMethod | null {
  try {
    return savedPaymentMethodForOrder(order);
  } catch {
    return null;
  }
}

function paymentPayloadArray(payload: any, keys: string[]) {
  for (const key of keys) {
    const value = payload?.[key];
    if (Array.isArray(value)) return value;
    if (value && typeof value === 'object') return [value];
  }
  if (Array.isArray(payload)) return payload;
  return [];
}

function paymentEntityIsActive(entity: any) {
  const status = cleanText(entity?.status ?? entity?.Status).toUpperCase();
  return !status || status === 'ACTIVE' || status === 'VALID';
}

function maskedLast4(...values: unknown[]) {
  for (const value of values) {
    const last4 = normalizePaymentMethodLast4(value);
    if (last4) return last4;
  }
  return null;
}

function normalizeStoredCard(card: any): QuickBooksSavedPaymentMethod | null {
  const id = cleanText(card?.id ?? card?.Id);
  if (!id || !paymentEntityIsActive(card)) return null;
  const brand = cleanText(card?.cardType ?? card?.cardBrand ?? card?.brand ?? card?.type ?? card?.Type) || null;
  const last4 = maskedLast4(card?.last4, card?.number, card?.Number, card?.maskedNumber);
  const method = {
    quickbooks_payment_method_brand: brand,
    quickbooks_payment_method_last4: last4,
    quickbooks_payment_method_type: 'card',
  };
  return {
    brand,
    expMonth: cleanText(card?.expMonth ?? card?.ExpMonth) || null,
    expYear: cleanText(card?.expYear ?? card?.ExpYear) || null,
    id,
    label: quickBooksSavedPaymentMethodLabel(method),
    last4,
    type: 'card',
  };
}

function normalizeStoredBankAccount(account: any): QuickBooksSavedPaymentMethod | null {
  const id = cleanText(account?.id ?? account?.Id);
  if (!id || !paymentEntityIsActive(account)) return null;
  const brand = cleanText(account?.bankName ?? account?.name ?? account?.Name ?? account?.accountType ?? account?.AccountType) || null;
  const last4 = maskedLast4(account?.last4, account?.accountNumber, account?.AccountNumber, account?.maskedAccountNumber);
  const method = {
    quickbooks_payment_method_brand: brand,
    quickbooks_payment_method_last4: last4,
    quickbooks_payment_method_type: 'bank_account',
  };
  return {
    brand,
    id,
    label: quickBooksSavedPaymentMethodLabel(method),
    last4,
    type: 'bank_account',
  };
}

async function readQuickBooksSavedPaymentCollection(
  connection: QuickBooksConnection,
  customerId: string,
  resource: 'cards' | 'bank-accounts'
) {
  const payload = await quickBooksPaymentsCustomerRequest(
    connection,
    `/customers/${encodeURIComponent(customerId)}/${resource}`
  );
  return resource === 'cards'
    ? paymentPayloadArray(payload, ['cards', 'Cards', 'card', 'Card']).map(normalizeStoredCard).filter((method): method is QuickBooksSavedPaymentMethod => Boolean(method))
    : paymentPayloadArray(payload, ['bankAccounts', 'bankaccounts', 'bank_accounts', 'BankAccounts', 'bankAccount', 'BankAccount']).map(normalizeStoredBankAccount).filter((method): method is QuickBooksSavedPaymentMethod => Boolean(method));
}

async function getQuickBooksSavedPaymentMethodsForCustomer(connection: QuickBooksConnection, customerId: string) {
  const errors: string[] = [];
  const [cards, bankAccounts] = await Promise.all([
    readQuickBooksSavedPaymentCollection(connection, customerId, 'cards').catch((error) => {
      errors.push(errorMessageForSavedPaymentRead('cards', error));
      return [] as QuickBooksSavedPaymentMethod[];
    }),
    readQuickBooksSavedPaymentCollection(connection, customerId, 'bank-accounts').catch((error) => {
      errors.push(errorMessageForSavedPaymentRead('bank accounts', error));
      return [] as QuickBooksSavedPaymentMethod[];
    }),
  ]);
  return { errors, methods: [...cards, ...bankAccounts] };
}

function errorMessageForSavedPaymentRead(resource: string, error: unknown) {
  return `${resource}: ${error instanceof Error ? error.message : 'unavailable'}`;
}

function errorMessageForSavedPaymentLookup(error: unknown) {
  return error instanceof Error ? error.message : 'Saved payment lookup unavailable.';
}

export async function getQuickBooksSavedPaymentMethodLookups(
  customerIds: Array<string | null | undefined>
): Promise<QuickBooksSavedPaymentMethodLookup[]> {
  const uniqueCustomerIds = [...new Set(customerIds.map(cleanText).filter(Boolean))];
  if (!uniqueCustomerIds.length) return [];

  let connection: QuickBooksConnection;
  try {
    connection = await getAuthorizedConnection();
  } catch (error) {
    const message = errorMessageForSavedPaymentLookup(error);
    return uniqueCustomerIds.map((customerId) => ({
      customerId,
      error: message,
      method: null,
      methodCount: 0,
    }));
  }

  return mapWithConcurrency(uniqueCustomerIds, QUICKBOOKS_SAVED_PAYMENT_LOOKUP_BATCH_SIZE, async (customerId): Promise<QuickBooksSavedPaymentMethodLookup> => {
    try {
      const result = await getQuickBooksSavedPaymentMethodsForCustomer(connection, customerId);
      const method = result.methods[0] ?? null;
      return {
        customerId,
        error: method || !result.errors.length ? null : result.errors.join(' '),
        method,
        methodCount: result.methods.length,
      };
    } catch (error) {
      return {
        customerId,
        error: errorMessageForSavedPaymentLookup(error),
        method: null,
        methodCount: 0,
      };
    }
  });
}

async function cacheQuickBooksSavedPaymentMethodForOrder(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  order: QuickBooksInvoiceOrder,
  method: QuickBooksSavedPaymentMethod
) {
  const centerId = cleanText(relatedOne(order.centers)?.id);
  if (!centerId) return;
  await supabase
    .from('centers')
    .update({
      quickbooks_payment_method_brand: method.brand ?? null,
      quickbooks_payment_method_exp_month: method.type === 'card' ? method.expMonth ?? null : null,
      quickbooks_payment_method_exp_year: method.type === 'card' ? method.expYear ?? null : null,
      quickbooks_payment_method_id: method.id,
      quickbooks_payment_method_last4: method.last4 ?? null,
      quickbooks_payment_method_type: method.type,
      quickbooks_payment_method_updated_at: new Date().toISOString(),
    })
    .eq('id', centerId);
}

async function resolveSavedPaymentMethodForOrder(
  connection: QuickBooksConnection,
  supabase: ReturnType<typeof getSupabaseAdmin>,
  order: QuickBooksInvoiceOrder,
  customerRef: QuickBooksRef
): Promise<QuickBooksSavedPaymentMethod> {
  const cachedMethod = cachedSavedPaymentMethodForOrder(order);
  if (cachedMethod) return cachedMethod;

  const result = await getQuickBooksSavedPaymentMethodsForCustomer(connection, customerRef.value);
  const method = result.methods[0];
  if (!method) {
    if (result.errors.length) {
      throw new QuickBooksConfigurationError(`Unable to check saved QuickBooks payment methods. ${result.errors.join(' ')}`);
    }
    throw new QuickBooksNoSavedPaymentMethodError('No saved QuickBooks payment method was found for this customer.');
  }
  await cacheQuickBooksSavedPaymentMethodForOrder(supabase, order, method);
  return method;
}

function normalizeStateCode(value: unknown) {
  return cleanText(value).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2);
}

function normalizeSalesTaxStates(states: unknown) {
  const values = Array.isArray(states) ? states : DEFAULT_QUICKBOOKS_SALES_TAX_STATES;
  const normalized = values
    .map(normalizeStateCode)
    .filter((state) => /^[A-Z]{2}$/.test(state));
  return [...new Set(normalized)].sort();
}

function quickBooksDate(value = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    day: '2-digit',
    month: '2-digit',
    timeZone: QUICKBOOKS_BUSINESS_TIME_ZONE,
    year: 'numeric',
  }).formatToParts(value);
  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${byType.year}-${byType.month}-${byType.day}`;
}

export function shouldCollectQuickBooksSalesTax(order: QuickBooksSalesTaxOrder, taxableStates: string[]) {
  if (relatedOne(order.held_stock_sales)?.tax_exempt === true) return false;
  const center = relatedOne(order.centers);
  if (center?.customer_tax_status !== 'for_profit') return false;
  const shippingState = normalizeStateCode(order.shipping_state);
  return Boolean(shippingState && normalizeSalesTaxStates(taxableStates).includes(shippingState));
}

function getQuickBooksEnvironment(): QuickBooksEnvironment {
  return env.quickBooksEnvironment === 'production' ? 'production' : 'sandbox';
}

function quickBooksApiBaseUrl(environment: QuickBooksEnvironment) {
  return environment === 'production'
    ? 'https://quickbooks.api.intuit.com'
    : 'https://sandbox-quickbooks.api.intuit.com';
}

function quickBooksPaymentsApiBaseUrl(environment: QuickBooksEnvironment) {
  return environment === 'production'
    ? 'https://api.intuit.com/quickbooks/v4/payments'
    : 'https://sandbox.api.intuit.com/quickbooks/v4/payments';
}

function quickBooksPaymentsCustomerApiBaseUrl(environment: QuickBooksEnvironment) {
  return environment === 'production'
    ? 'https://api.intuit.com/quickbooks/v4'
    : 'https://sandbox.api.intuit.com/quickbooks/v4';
}

function quickBooksAppInvoiceUrl(environment: QuickBooksEnvironment, invoiceId: string) {
  const host = environment === 'production' ? 'app.qbo.intuit.com' : 'app.sandbox.qbo.intuit.com';
  return `https://${host}/app/invoice?txnId=${encodeURIComponent(invoiceId)}`;
}

function configuredRedirectUri() {
  return env.quickBooksRedirectUri || `${env.siteUrl.replace(/\/$/, '')}/api/admin/quickbooks/callback`;
}

function getOAuthConfig() {
  const missingConfig: string[] = [];
  if (!env.quickBooksClientId) missingConfig.push('QUICKBOOKS_CLIENT_ID');
  if (!env.quickBooksClientSecret) missingConfig.push('QUICKBOOKS_CLIENT_SECRET');
  return {
    clientId: env.quickBooksClientId,
    clientSecret: env.quickBooksClientSecret,
    environment: getQuickBooksEnvironment(),
    missingConfig,
    redirectUri: configuredRedirectUri(),
  };
}

function requireOAuthConfig() {
  const config = getOAuthConfig();
  if (config.missingConfig.length) {
    throw new QuickBooksConfigurationError(`Missing QuickBooks config: ${config.missingConfig.join(', ')}`);
  }
  return config;
}

function basicAuth(clientId: string, clientSecret: string) {
  return Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
}

function tokenExpiry(secondsFromNow: number | undefined) {
  return new Date(Date.now() + Math.max(0, Number(secondsFromNow ?? 0)) * 1000).toISOString();
}

async function parseJsonResponse(response: Response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

function quickBooksRequestMethod(init: RequestInit) {
  return cleanText(init.method || 'GET').toUpperCase();
}

function quickBooksRequestOperation(path: string) {
  const pathname = path.split('?')[0].toLowerCase();
  if (pathname === '/query') return 'accounting_query';
  if (pathname.includes('/companyinfo/')) return 'company_info';
  if (pathname.includes('/invoice/') && pathname.endsWith('/pdf')) return 'invoice_pdf';
  if (pathname.includes('/invoice/') && pathname.endsWith('/send')) return 'invoice_send';
  if (pathname === '/invoice') return 'invoice_create';
  if (pathname.includes('/invoice/')) return 'invoice_update';
  if (pathname === '/payment') return 'payment_record';
  if (pathname.includes('/customer/')) return 'customer';
  if (pathname.includes('/item/')) return 'item';
  return pathname.split('/').filter(Boolean)[0] || 'accounting_request';
}

function quickBooksHttpFallback(response: Response, fallback: string) {
  if (response.status === 429) return 'QuickBooks is temporarily limiting requests (HTTP 429). Try again in a moment.';
  if (response.status >= 500) return `QuickBooks is temporarily unavailable (HTTP ${response.status}). Try again in a moment.`;
  return `${fallback} (HTTP ${response.status}).`;
}

function quickBooksErrorMessage(payload: any, fallback: string, intuitTid?: string | null) {
  const faultError = payload?.Fault?.Error?.[0];
  const faultMessage = cleanText(faultError?.Message);
  const faultDetail = cleanText(faultError?.Detail);
  const message = faultMessage && faultDetail && faultDetail !== faultMessage
    ? `${faultMessage}: ${faultDetail}`
    : faultMessage || faultDetail || cleanText(payload?.error_description) || cleanText(payload?.error) || fallback;
  return intuitTid ? `${message} (QuickBooks request ${intuitTid})` : message;
}

export function quickBooksDuplicateDocNumberError(
  error: unknown,
  expectedDocNumber: string
): QuickBooksDuplicateDocNumberError | null {
  const expected = cleanText(expectedDocNumber);
  if (!expected) return null;
  const message = error instanceof Error ? error.message : cleanText(error);
  if (!/duplicate document number error/i.test(message)) return null;

  const docNumber = cleanText(message.match(/DocNumber\s*=\s*([^\s,;)]+)/i)?.[1]);
  if (docNumber && docNumber !== expected) return null;
  const txnId = cleanText(message.match(/TxnId\s*=\s*([^\s,)]+)/i)?.[1]) || null;
  return {
    docNumber: docNumber || expected,
    txnId,
  };
}

async function tokenRequest(body: URLSearchParams) {
  const config = requireOAuthConfig();
  const { body: payload, response } = await performQuickBooksRequest({
    method: 'POST',
    operation: 'oauth_token',
    service: 'oauth',
    timeoutMs: QUICKBOOKS_TOKEN_TIMEOUT_MS,
  }, async (signal) => {
    const response = await fetch(QUICKBOOKS_TOKEN_ENDPOINT, {
      body,
      headers: {
        Accept: 'application/json',
        Authorization: `Basic ${basicAuth(config.clientId, config.clientSecret)}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      method: 'POST',
      signal,
    });
    return { body: await parseJsonResponse(response), response };
  });
  if (!response.ok) {
    throw new Error(quickBooksErrorMessage(
      payload,
      quickBooksHttpFallback(response, 'QuickBooks authorization failed'),
      response.headers.get('intuit_tid')
    ));
  }
  return payload as QuickBooksTokenResponse;
}

export function buildQuickBooksAuthorizationUrl(state: string) {
  const config = requireOAuthConfig();
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: QUICKBOOKS_OAUTH_SCOPE,
    state,
  });
  return `https://appcenter.intuit.com/connect/oauth2?${params.toString()}`;
}

export async function exchangeQuickBooksAuthorizationCode({
  code,
  connectedBy,
  realmId,
}: {
  code: string;
  connectedBy: string;
  realmId: string;
}) {
  const config = requireOAuthConfig();
  const token = await tokenRequest(new URLSearchParams({
    code,
    grant_type: 'authorization_code',
    redirect_uri: config.redirectUri,
  }));

  const supabase = getSupabaseAdmin();
  const { error } = await supabase.from('quickbooks_connections').upsert({
    access_token: token.access_token,
    access_token_expires_at: tokenExpiry(token.expires_in),
    connected_at: new Date().toISOString(),
    connected_by: connectedBy,
    environment: config.environment,
    id: QUICKBOOKS_CONNECTION_ID,
    realm_id: realmId,
    refresh_token: token.refresh_token,
    refresh_token_expires_at: token.x_refresh_token_expires_in ? tokenExpiry(token.x_refresh_token_expires_in) : null,
    scope: cleanText(token.scope) || QUICKBOOKS_OAUTH_SCOPE,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'id' });
  if (error) throw new Error(`Unable to save QuickBooks connection: ${error.message}`);
}

async function getStoredConnection(): Promise<QuickBooksConnection | null> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from('quickbooks_connections')
    .select('realm_id,environment,access_token,refresh_token,access_token_expires_at,scope')
    .eq('id', QUICKBOOKS_CONNECTION_ID)
    .maybeSingle();
  if (error) throw new Error(`Unable to read QuickBooks connection: ${error.message}`);
  return data as QuickBooksConnection | null;
}

async function refreshConnection(connection: QuickBooksConnection) {
  const token = await tokenRequest(new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: connection.refresh_token,
  }));
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from('quickbooks_connections')
    .update({
      access_token: token.access_token,
      access_token_expires_at: tokenExpiry(token.expires_in),
      refresh_token: token.refresh_token,
      refresh_token_expires_at: token.x_refresh_token_expires_in ? tokenExpiry(token.x_refresh_token_expires_in) : null,
      scope: cleanText(token.scope) || connection.scope || QUICKBOOKS_OAUTH_SCOPE,
      updated_at: new Date().toISOString(),
    })
    .eq('id', QUICKBOOKS_CONNECTION_ID)
    .eq('refresh_token', connection.refresh_token)
    .select('realm_id,environment,access_token,refresh_token,access_token_expires_at,scope')
    .maybeSingle();
  if (error) throw new Error(`Unable to refresh QuickBooks connection: ${error.message}`);
  if (data) return data as QuickBooksConnection;

  // A different server instance won the refresh-token rotation. Never
  // overwrite its newer token; reuse the saved connection instead.
  const latestConnection = await getStoredConnection();
  if (
    latestConnection
    && latestConnection.refresh_token !== connection.refresh_token
    && connectionAccessTokenIsFresh(latestConnection)
  ) {
    return latestConnection;
  }
  throw new Error('QuickBooks connection changed while refreshing. Try again in a moment.');
}

let quickBooksRefreshInFlight: Promise<QuickBooksConnection> | null = null;

function connectionAccessTokenIsFresh(connection: QuickBooksConnection) {
  const expiresAt = new Date(connection.access_token_expires_at).getTime();
  return Number.isFinite(expiresAt) && expiresAt > Date.now() + 2 * 60 * 1000;
}

async function getAuthorizedConnection() {
  requireOAuthConfig();
  const connection = await getStoredConnection();
  if (!connection) throw new QuickBooksConfigurationError('QuickBooks is not connected.');
  if (connectionAccessTokenIsFresh(connection)) return connection;

  if (!quickBooksRefreshInFlight) {
    const refresh = refreshConnection(connection);
    quickBooksRefreshInFlight = refresh;
    void refresh.finally(() => {
      if (quickBooksRefreshInFlight === refresh) quickBooksRefreshInFlight = null;
    }).catch(() => undefined);
  }

  try {
    return await quickBooksRefreshInFlight;
  } catch (error) {
    // Another server invocation may have rotated and saved the refresh token
    // while this one was refreshing. Prefer that newer valid connection over
    // surfacing a false reconnect error.
    const latestConnection = await getStoredConnection().catch(() => null);
    if (
      latestConnection
      && latestConnection.access_token !== connection.access_token
      && connectionAccessTokenIsFresh(latestConnection)
    ) {
      return latestConnection;
    }
    throw error;
  }
}

async function quickBooksRequest(
  connection: QuickBooksConnection,
  path: string,
  init: RequestInit = {},
  requestOptions: { operation?: string; timeoutMs?: number; service?: 'accounting' | 'payments' | 'payments_customer' } = {}
) {
  const environment = connection.environment === 'production' ? 'production' : 'sandbox';
  const service = requestOptions.service ?? 'accounting';
  const separator = path.includes('?') ? '&' : '?';
  const url = service === 'accounting'
    ? `${quickBooksApiBaseUrl(environment)}/v3/company/${encodeURIComponent(connection.realm_id)}${path}${separator}minorversion=${encodeURIComponent(env.quickBooksMinorVersion)}`
    : `${service === 'payments' ? quickBooksPaymentsApiBaseUrl(environment) : quickBooksPaymentsCustomerApiBaseUrl(environment)}${path}`;
  const method = quickBooksRequestMethod(init);
  const timeoutMs = service === 'accounting'
    ? method === 'GET' ? QUICKBOOKS_READ_TIMEOUT_MS : QUICKBOOKS_WRITE_TIMEOUT_MS
    : method === 'GET' ? QUICKBOOKS_PAYMENTS_READ_TIMEOUT_MS : QUICKBOOKS_PAYMENTS_WRITE_TIMEOUT_MS;
  const { body: payload, response } = await performQuickBooksRequest({
    method,
    operation: requestOptions.operation ?? quickBooksRequestOperation(path),
    service,
    signal: init.signal,
    timeoutMs: requestOptions.timeoutMs ?? timeoutMs,
  }, async (signal) => {
    const response = await fetch(url, {
      ...init,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${connection.access_token}`,
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers,
      },
      signal,
    });
    return { body: await parseJsonResponse(response), response };
  });
  if (!response.ok) {
    const fallback = service === 'accounting'
      ? 'QuickBooks request failed'
      : service === 'payments' ? 'QuickBooks Payments request failed' : 'QuickBooks Payments customer request failed';
    const message = quickBooksErrorMessage(
      payload,
      quickBooksHttpFallback(response, fallback),
      response.headers.get('intuit_tid')
    );
    // Only an explicit processor decline is safe to turn into an unpaid invoice.
    // Authentication, rate limits, transport failures and ambiguous results need review.
    if (service === 'payments' && method === 'POST' && ['/charges', '/echecks'].includes(path)
      && [400, 402].includes(response.status)
      && Array.isArray(payload?.errors)
      && payload.errors.some((error: { code?: string; message?: string }) =>
        /\bdeclined\b/i.test(cleanText(error.message)) || /(^|_)declined$/i.test(cleanText(error.code)))) {
      throw new QuickBooksPaymentDeclinedError('QuickBooks Payments declined the saved payment method.');
    }
    throw new Error(message);
  }
  return payload;
}

async function quickBooksBinaryRequest(connection: QuickBooksConnection, path: string, init: RequestInit = {}) {
  const environment = connection.environment === 'production' ? 'production' : 'sandbox';
  const separator = path.includes('?') ? '&' : '?';
  const url = `${quickBooksApiBaseUrl(environment)}/v3/company/${encodeURIComponent(connection.realm_id)}${path}${separator}minorversion=${encodeURIComponent(env.quickBooksMinorVersion)}`;
  const method = quickBooksRequestMethod(init);
  const { body, response } = await performQuickBooksRequest<Buffer | unknown>({
    method,
    operation: quickBooksRequestOperation(path),
    service: 'accounting',
    signal: init.signal,
    timeoutMs: QUICKBOOKS_BINARY_TIMEOUT_MS,
  }, async (signal) => {
    const response = await fetch(url, {
      ...init,
      headers: {
        Accept: 'application/pdf',
        Authorization: `Bearer ${connection.access_token}`,
        ...init.headers,
      },
      signal,
    });
    const body = response.ok
      ? Buffer.from(await response.arrayBuffer())
      : await parseJsonResponse(response);
    return { body, response };
  });
  if (!response.ok) {
    throw new Error(quickBooksErrorMessage(
      body,
      quickBooksHttpFallback(response, 'QuickBooks request failed'),
      response.headers.get('intuit_tid')
    ));
  }
  return body as Buffer;
}

async function quickBooksPaymentsRequest(connection: QuickBooksConnection, path: string, init: RequestInit = {}) {
  return quickBooksRequest(connection, path, init, { service: 'payments' });
}

async function quickBooksPaymentsCustomerRequest(connection: QuickBooksConnection, path: string, init: RequestInit = {}) {
  return quickBooksRequest(connection, path, init, { service: 'payments_customer' });
}

function escapeQueryString(value: string) {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function quickBooksQuery(
  connection: QuickBooksConnection,
  query: string,
  requestOptions: { operation?: string; timeoutMs?: number } = {}
) {
  return quickBooksRequest(connection, `/query?query=${encodeURIComponent(query)}`, {}, requestOptions);
}

async function readQuickBooksCustomer(connection: QuickBooksConnection, customerId: string) {
  const payload = await quickBooksRequest(connection, `/customer/${encodeURIComponent(customerId)}`);
  return payload?.Customer ?? null;
}

async function tryReadQuickBooksCustomer(connection: QuickBooksConnection, customerId: string) {
  try {
    return await readQuickBooksCustomer(connection, customerId);
  } catch (error) {
    console.error('[quickbooks] unable to read customer email defaults', { customerId, error });
    return null;
  }
}

function quickBooksQueryItems(payload: any) {
  const items = payload?.QueryResponse?.Item;
  return Array.isArray(items) ? items : [];
}

function quickBooksQueryCustomers(payload: any) {
  const customers = payload?.QueryResponse?.Customer;
  return Array.isArray(customers) ? customers : [];
}

function quickBooksQueryInvoices(payload: any) {
  const invoices = payload?.QueryResponse?.Invoice;
  return Array.isArray(invoices) ? invoices : [];
}

function normalizeQuickBooksCatalogItem(item: any): QuickBooksCatalogItem | null {
  const id = cleanText(item?.Id);
  if (!id) return null;
  return {
    active: item?.Active !== false,
    fullyQualifiedName: cleanText(item?.FullyQualifiedName) || null,
    id,
    name: cleanText(item?.Name) || `Item ${id}`,
    sku: cleanText(item?.Sku) || null,
    syncToken: cleanText(item?.SyncToken) || null,
    type: cleanText(item?.Type) || null,
  };
}

function normalizeQuickBooksAddress(address: any): QuickBooksCustomerAddress {
  return {
    city: cleanText(address?.City) || null,
    line1: cleanText(address?.Line1) || null,
    line2: cleanText(address?.Line2) || null,
    postalCode: cleanText(address?.PostalCode) || null,
    state: cleanText(address?.CountrySubDivisionCode) || null,
  };
}

function normalizeQuickBooksCustomer(customer: any): QuickBooksCustomerRecord | null {
  const id = cleanText(customer?.Id);
  if (!id) return null;
  return {
    active: customer?.Active !== false,
    billAddress: normalizeQuickBooksAddress(customer?.BillAddr),
    companyName: cleanText(customer?.CompanyName) || null,
    displayName: cleanText(customer?.DisplayName) || cleanText(customer?.FullyQualifiedName) || `Customer ${id}`,
    email: cleanText(customer?.PrimaryEmailAddr?.Address) || null,
    fullyQualifiedName: cleanText(customer?.FullyQualifiedName) || null,
    id,
    phone: cleanText(customer?.PrimaryPhone?.FreeFormNumber) || null,
    syncToken: cleanText(customer?.SyncToken) || null,
  };
}

export function normalizeCustomerMatchText(value: unknown) {
  return cleanText(value)
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\bdba\b/g, ' ')
    .replace(/\b(the|inc|incorporated|llc|l\.l\.c|ltd|co|company|corp|corporation|pllc|lp|llp)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function dateOnlyUtcMs(value: string | null | undefined) {
  const text = cleanText(value);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null;
  return Date.UTC(year, month - 1, day);
}

function daysBetweenDateOnly(left: string, right: string) {
  const leftMs = dateOnlyUtcMs(left);
  const rightMs = dateOnlyUtcMs(right);
  if (leftMs === null || rightMs === null) return null;
  return Math.round((leftMs - rightMs) / 86_400_000);
}

export function normalizeQuickBooksInvoiceReceivable(invoice: any, today = quickBooksDate()): QuickBooksInvoiceReceivable | null {
  const id = cleanText(invoice?.Id);
  if (!id) return null;

  // An omitted or malformed balance is unknown, not proof that an invoice was paid.
  const balance = invoice?.Balance;
  if ((typeof balance !== 'number' && typeof balance !== 'string')
    || (typeof balance === 'string' && !balance.trim())
    || !Number.isFinite(Number(balance))) return null;

  const amountCents = Math.max(0, centsFromAmount(invoice?.TotalAmt));
  const balanceCents = Math.max(0, centsFromAmount(balance));
  const paidAmountCents = Math.max(0, amountCents - balanceCents);
  const dueDate = cleanText(invoice?.DueDate) || null;
  const txnDate = cleanText(invoice?.TxnDate) || null;
  const status: QuickBooksInvoiceReceivableStatus = balanceCents <= 0 ? 'paid' : 'unpaid';
  let timing: QuickBooksInvoiceReceivableTiming = status === 'paid' ? 'paid' : 'unknown';
  let timingDays: number | null = null;
  let statusLabel = 'Paid';

  if (status === 'unpaid') {
    const daysUntilDue = dueDate ? daysBetweenDateOnly(dueDate, today) : null;
    if (daysUntilDue === null) {
      statusLabel = 'Unpaid';
    } else if (daysUntilDue < 0) {
      timing = 'overdue';
      timingDays = Math.abs(daysUntilDue);
      statusLabel = `Overdue ${timingDays} ${timingDays === 1 ? 'day' : 'days'}`;
    } else if (daysUntilDue === 0) {
      timing = 'due_today';
      timingDays = 0;
      statusLabel = 'Due today';
    } else {
      timing = 'not_due_yet';
      timingDays = daysUntilDue;
      statusLabel = `Due in ${timingDays} ${timingDays === 1 ? 'day' : 'days'}`;
    }
  }

  return {
    amountCents,
    balanceCents,
    customerName: cleanText(invoice?.CustomerRef?.name) || null,
    docNumber: cleanText(invoice?.DocNumber) || null,
    dueDate,
    id,
    paidAmountCents,
    status,
    statusLabel,
    timing,
    timingDays,
    txnDate,
  };
}

export function buildQuickBooksReceivablesSummary(invoices: QuickBooksInvoiceReceivable[]): QuickBooksReceivablesSummary {
  return invoices.reduce<QuickBooksReceivablesSummary>((summary, invoice) => {
    if (invoice.status === 'paid') {
      summary.paidCents += invoice.amountCents;
      return summary;
    }

    summary.unpaidCents += invoice.balanceCents;
    if (invoice.timing === 'overdue') {
      summary.overdueCents += invoice.balanceCents;
    } else {
      summary.notDueYetCents += invoice.balanceCents;
    }
    return summary;
  }, {
    notDueYetCents: 0,
    overdueCents: 0,
    paidCents: 0,
    unpaidCents: 0,
  });
}

function invoiceLinkedPaymentId(invoice: any) {
  const linkedTransactions = Array.isArray(invoice?.LinkedTxn) ? invoice.LinkedTxn : [];
  const payment = linkedTransactions.find((txn: any) => cleanText(txn?.TxnType).toLowerCase() === 'payment');
  return cleanText(payment?.TxnId) || null;
}

function invoiceLinkedPaymentIds(invoice: any) {
  const linkedTransactions = Array.isArray(invoice?.LinkedTxn) ? invoice.LinkedTxn : [];
  return [...new Set<string>(linkedTransactions
    .filter((txn: any) => cleanText(txn?.TxnType).toLowerCase() === 'payment')
    .map((txn: any) => cleanText(txn?.TxnId))
    .filter(Boolean))];
}

function verifiedQuickBooksDate(value: unknown) {
  const text = cleanText(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const date = new Date(`${text}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === text ? text : null;
}

function positiveQuickBooksAmountCents(value: unknown) {
  if ((typeof value !== 'number' && typeof value !== 'string')
    || (typeof value === 'string' && !value.trim())
    || !Number.isFinite(Number(value)) || Number(value) <= 0) return null;
  const cents = centsFromAmount(value);
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

/**
 * Use the posting dates of the payments actually allocated to this invoice.
 * Invoice dates and modification timestamps do not establish when cash arrived.
 * Credit adjustments or incomplete allocations cannot establish a cash-paid date.
 */
function quickBooksInvoicePaidDate(invoice: any, paymentsById: ReadonlyMap<string, any>) {
  const amountCents = positiveQuickBooksAmountCents(invoice?.TotalAmt);
  if (!amountCents || Number(invoice?.Balance) !== 0) return null;
  const invoiceId = cleanText(invoice?.Id);
  const paymentIds = invoiceLinkedPaymentIds(invoice);
  if (!invoiceId || !paymentIds.length) return null;

  let appliedCents = 0;
  let paidDate: string | null = null;
  for (const paymentId of paymentIds) {
    const payment = paymentsById.get(paymentId);
    const date = verifiedQuickBooksDate(payment?.TxnDate);
    const totalCents = positiveQuickBooksAmountCents(payment?.TotalAmt);
    if (!date || !totalCents || !Array.isArray(payment?.Line)) return null;

    let paymentAppliedCents = 0;
    let invoiceAppliedCents = 0;
    for (const line of payment.Line) {
      const lineCents = positiveQuickBooksAmountCents(line?.Amount);
      if (!lineCents) return null;
      const links = Array.isArray(line?.LinkedTxn) ? line.LinkedTxn : [];
      // A mixed credit/payment line does not identify how much cash paid this invoice.
      if (links.length !== 1 || cleanText(links[0]?.TxnType).toLowerCase() !== 'invoice'
        || !cleanText(links[0]?.TxnId)) return null;
      paymentAppliedCents += lineCents;
      if (cleanText(links[0]?.TxnId) === invoiceId) invoiceAppliedCents += lineCents;
    }
    if (invoiceAppliedCents <= 0 || paymentAppliedCents > totalCents) return null;
    appliedCents += invoiceAppliedCents;
    if (!paidDate || date > paidDate) paidDate = date;
  }
  return appliedCents === amountCents ? paidDate : null;
}

function quickBooksInvoiceMentionsOrder(invoice: any, orderId: string) {
  const orderText = cleanText(orderId);
  if (!orderText) return false;
  const customerMemo = cleanText(invoice?.CustomerMemo?.value);
  const lineDescriptions = Array.isArray(invoice?.Line)
    ? invoice.Line.map((line: any) => cleanText(line?.Description)).filter(Boolean)
    : [];
  return [
    invoice?.PrivateNote,
    customerMemo,
    ...lineDescriptions,
  ].map(cleanText).some((value) => value.includes(orderText));
}

export function findQuickBooksInvoiceMatchByDocNumber(
  invoices: any[],
  docNumber: string,
  orderId: string
) {
  const expectedDocNumber = cleanText(docNumber);
  if (!expectedDocNumber) return null;
  return invoices.find((invoice) => (
    cleanText(invoice?.DocNumber) === expectedDocNumber
    && quickBooksInvoiceMentionsOrder(invoice, orderId)
  )) ?? null;
}

function quickBooksInvoiceCreatedAt(invoice: any) {
  const value = cleanText(invoice?.MetaData?.CreateTime);
  if (!value) return null;
  const timestamp = new Date(value);
  return Number.isFinite(timestamp.getTime()) ? timestamp.toISOString() : null;
}

export function findQuickBooksPaidInvoiceMatchForOrder(
  order: QuickBooksPaidInvoiceReconciliationOrder,
  invoices: any[]
): QuickBooksPaidInvoiceMatch | null {
  if (isShopifyPrepaidOrder(order)) return null;
  const amountCents = invoiceableTotalCents(order);
  if (amountCents <= 0) return null;

  const paidAmountMatches = invoices
    .map((invoice) => ({ invoice, receivable: normalizeQuickBooksInvoiceReceivable(invoice) }))
    .filter((candidate): candidate is { invoice: any; receivable: QuickBooksInvoiceReceivable } => {
      const receivable = candidate.receivable;
      return Boolean(receivable && receivable.status === 'paid' && receivable.amountCents === amountCents);
    });

  // Several destinations may have the same amount and customer. Even a
  // single paid invoice can belong to a sibling. Only the first line is our
  // order marker, since customer-provided notes can follow it.
  const directOrderMatches = paidAmountMatches.filter(({ invoice }) => order.checkout_id
    ? cleanText(invoice?.PrivateNote).split(/\r?\n/, 1)[0] === `Sobrew order ${order.id}`
    : quickBooksInvoiceMentionsOrder(invoice, order.id));
  const matches = !order.checkout_id && directOrderMatches.length === 0 ? paidAmountMatches : directOrderMatches;
  if (matches.length !== 1) return null;
  const selected = matches[0];

  return {
    amountCents: selected.receivable.amountCents,
    createdAt: quickBooksInvoiceCreatedAt(selected.invoice),
    docNumber: selected.receivable.docNumber,
    emailTo: cleanText(selected.invoice?.BillEmail?.Address) || null,
    invoiceId: selected.receivable.id,
    paymentId: invoiceLinkedPaymentId(selected.invoice),
    txnDate: selected.receivable.txnDate,
  };
}

function quickBooksDateWindowForOrder(order: QuickBooksPaidInvoiceReconciliationOrder) {
  const timestamps = [order.created_at, order.shipped_at]
    .map((value) => new Date(cleanText(value)).getTime())
    .filter((value) => Number.isFinite(value));
  if (!timestamps.length) return null;

  const start = new Date(Math.min(...timestamps) - 86_400_000);
  const end = new Date(Math.max(...timestamps) + 7 * 86_400_000);
  return {
    end: quickBooksDate(end),
    start: quickBooksDate(start),
  };
}

async function readQuickBooksInvoicesForOrderReconciliation(
  connection: QuickBooksConnection,
  order: QuickBooksPaidInvoiceReconciliationOrder
) {
  const customerId = cleanText(relatedOne(order.centers)?.quickbooks_customer_id);
  const dateWindow = quickBooksDateWindowForOrder(order);
  if (!customerId || !dateWindow) return [];

  const invoices: any[] = [];
  for (let startPosition = 1; ; startPosition += 100) {
    const result = await quickBooksQuery(
      connection,
      `SELECT * FROM Invoice WHERE CustomerRef = '${escapeQueryString(customerId)}' AND TxnDate >= '${dateWindow.start}' AND TxnDate <= '${dateWindow.end}' STARTPOSITION ${startPosition} MAXRESULTS 100`
    );
    const page = quickBooksQueryInvoices(result);
    invoices.push(...page);
    if (page.length < 100) return invoices;
  }
}

export async function reconcileQuickBooksPaidInvoicesForOrders(
  orders: QuickBooksPaidInvoiceReconciliationOrder[]
): Promise<QuickBooksPaidInvoiceReconciliationResult> {
  const candidates = orders.filter((order) => (
    !isShopifyPrepaidOrder(order)
    && order.archived_at
    && !cleanText(order.quickbooks_invoice_id)
    && !cleanText(order.quickbooks_payment_id)
    && cleanText(relatedOne(order.centers)?.quickbooks_customer_id)
  ));
  if (!candidates.length) return { error: null, reconciled: [] };

  const reconciled: QuickBooksPaidInvoiceReconciliation[] = [];
  try {
    const connection = await getAuthorizedConnection();
    const environment = connection.environment === 'production' ? 'production' : 'sandbox';
    const supabase = getSupabaseAdmin();
    const groups = new Map<string, QuickBooksPaidInvoiceReconciliationOrder[]>();
    for (const order of candidates) {
      const window = quickBooksDateWindowForOrder(order);
      if (!window) continue;
      const key = JSON.stringify([cleanText(relatedOne(order.centers)?.quickbooks_customer_id), window.start, window.end]);
      const group = groups.get(key) ?? [];
      group.push(order);
      groups.set(key, group);
    }
    // Identical customer/date searches share one result only within this run.
    // Keep database writes sequential and preserve each order's matching window.
    const reads = await mapWithConcurrency([...groups.values()], 4, async (group) => {
      try {
        return { group, invoices: await readQuickBooksInvoicesForOrderReconciliation(connection, group[0]), error: null };
      } catch (error) {
        return { group, invoices: [], error: error instanceof Error ? error.message : 'Unable to read QuickBooks invoices.' };
      }
    });
    const invoicesByOrder = new Map(reads.flatMap((read) => read.group.map((order) => [order.id, read.invoices] as const)));
    for (const order of candidates) {
      const invoices = invoicesByOrder.get(order.id) ?? [];
      const match = findQuickBooksPaidInvoiceMatchForOrder(order, invoices);
      if (!match) continue;

      const { data, error } = await supabase
        .from('orders')
        .update({
          invoice_error: null,
          invoice_status: 'invoiced',
          invoiced_at: match.createdAt ?? new Date().toISOString(),
          quickbooks_invoice_doc_number: match.docNumber,
          quickbooks_invoice_email_to: match.emailTo,
          quickbooks_invoice_id: match.invoiceId,
          quickbooks_invoice_url: quickBooksAppInvoiceUrl(environment, match.invoiceId),
          quickbooks_payment_error: null,
          quickbooks_payment_id: match.paymentId,
          quickbooks_payment_method_label: match.paymentId ? 'QuickBooks payment' : null,
          quickbooks_payment_status: match.paymentId ? 'PAID' : null,
        })
        .eq('id', order.id)
        .eq('order_source', 'portal')
        .is('quickbooks_invoice_id', null)
        .select('id')
        .maybeSingle();
      if (error) throw error;
      if (data) reconciled.push({ ...match, orderId: order.id });
    }

    const readErrors = [...new Set(reads.flatMap((read) => read.error ? [read.error] : []))];
    return { error: readErrors.length ? readErrors.join(' ') : null, reconciled };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : 'Unable to reconcile paid QuickBooks invoices.',
      reconciled,
    };
  }
}

function tokenSet(value: string) {
  return new Set(normalizeCustomerMatchText(value).split(' ').filter((token) => token.length > 1));
}

function sharedDistinctiveTokens(left: string, right: string) {
  const genericTokens = new Set(['health', 'behavioral', 'recovery', 'center', 'services', 'service', 'group', 'clinic']);
  const leftTokens = tokenSet(left);
  const rightTokens = tokenSet(right);
  return [...leftTokens].filter((token) => token.length > 3 && !genericTokens.has(token) && rightTokens.has(token));
}

function tokenOverlapScore(left: string, right: string) {
  const leftTokens = tokenSet(left);
  const rightTokens = tokenSet(right);
  if (!leftTokens.size || !rightTokens.size) return 0;
  let overlap = 0;
  for (const token of leftTokens) {
    if (rightTokens.has(token)) overlap += 1;
  }
  return overlap / Math.max(leftTokens.size, rightTokens.size);
}

function zipPrefix(value: string | null | undefined) {
  return cleanText(value).replace(/\D/g, '').slice(0, 5);
}

export function scoreQuickBooksCustomerMatch(center: QuickBooksPortalCenter, customer: QuickBooksCustomerRecord) {
  const reasons: string[] = [];
  let score = 0;
  const centerName = cleanText(center.name);
  const centerLegalName = cleanText(center.legal_name);
  const customerNames = [
    customer.displayName,
    customer.companyName,
    customer.fullyQualifiedName,
  ].map(cleanText).filter(Boolean);

  const exactName = customerNames.some((name) => normalizeCustomerMatchText(name) === normalizeCustomerMatchText(centerName));
  if (exactName && centerName) {
    score += 80;
    reasons.push('same normalized name');
  }

  if (centerLegalName && customerNames.some((name) => normalizeCustomerMatchText(name) === normalizeCustomerMatchText(centerLegalName))) {
    score += 85;
    reasons.push('legal name match');
  }

  const bestNameOverlap = Math.max(0, ...customerNames.map((name) => tokenOverlapScore(centerName, name)));
  if (!exactName && bestNameOverlap >= 0.5) {
    score += Math.round(bestNameOverlap * 55);
    reasons.push('similar name');
  }

  if (!exactName && bestNameOverlap < 0.5 && customerNames.some((name) => sharedDistinctiveTokens(centerName, name).length > 0)) {
    score += 25;
    reasons.push('shared distinctive name');
  }

  const centerEmail = cleanText(center.billing_email).toLowerCase();
  if (centerEmail && centerEmail === cleanText(customer.email).toLowerCase()) {
    score += 55;
    reasons.push('billing email match');
  }

  const centerZip = zipPrefix(center.billing_zip);
  const customerZip = zipPrefix(customer.billAddress.postalCode);
  if (centerZip && centerZip === customerZip) {
    score += 20;
    reasons.push('ZIP match');
  }

  const centerState = cleanText(center.billing_state).toUpperCase();
  const customerState = cleanText(customer.billAddress.state).toUpperCase();
  if (centerState && centerState === customerState) {
    score += 10;
    reasons.push('state match');
  }

  return { reasons, score };
}

export function buildQuickBooksCustomerMatches(centers: QuickBooksPortalCenter[], customers: QuickBooksCustomerRecord[]) {
  return centers.map((center): QuickBooksCustomerMatch => {
    if (center.quickbooks_customer_id) {
      const mappedCustomer = customers.find((customer) => customer.id === center.quickbooks_customer_id) ?? null;
      return {
        centerId: center.id,
        customer: mappedCustomer,
        reasons: mappedCustomer ? ['already linked'] : ['linked customer was not found in this QuickBooks pull'],
        score: mappedCustomer ? 100 : 0,
      };
    }

    const ranked = customers
      .map((customer) => ({ customer, ...scoreQuickBooksCustomerMatch(center, customer) }))
      .filter((match) => match.score >= 45)
      .sort((a, b) => b.score - a.score);
    const best = ranked[0];
    return {
      centerId: center.id,
      customer: best?.customer ?? null,
      reasons: best?.reasons ?? [],
      score: best?.score ?? 0,
    };
  });
}

function quickBooksItemName(value: unknown) {
  return cleanText(value)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .slice(0, 100)
    || 'Sobrew Product';
}

function archivedQuickBooksItemName(item: QuickBooksCatalogItem, archivedAt: Date) {
  const date = archivedAt.toISOString().slice(0, 10).replaceAll('-', '');
  const suffix = item.id.slice(-8);
  return quickBooksItemName(`Archived ${date} ${suffix} ${item.name}`);
}

function quickBooksItemType() {
  const normalized = cleanText(env.quickBooksProductItemType);
  return ['Service', 'NonInventory'].includes(normalized) ? normalized : 'Service';
}

function quickBooksLineItemRef(item: QuickBooksOrderItem): QuickBooksRef {
  const product = relatedOne(item.products);
  const quickBooksItemId = cleanText(product?.quickbooks_item_id);
  if (quickBooksItemId) {
    return {
      name: cleanText(product?.quickbooks_item_name) || productNameForItem(item),
      value: quickBooksItemId,
    };
  }
  throw new Error(`Map ${productNameForItem(item)} to QuickBooks before invoicing.`);
}

async function resolveProductIncomeAccount(connection: QuickBooksConnection): Promise<QuickBooksRef> {
  if (env.quickBooksIncomeAccountId) {
    return {
      name: env.quickBooksIncomeAccountName || undefined,
      value: env.quickBooksIncomeAccountId,
    };
  }

  const preferredName = cleanText(env.quickBooksIncomeAccountName);
  if (preferredName) {
    const preferredResult = await quickBooksQuery(
      connection,
      `SELECT * FROM Account WHERE Name = '${escapeQueryString(preferredName)}' AND Active = true`
    );
    const preferredAccount = preferredResult?.QueryResponse?.Account?.[0];
    if (preferredAccount?.Id) {
      return {
        name: cleanText(preferredAccount.Name) || preferredName,
        value: String(preferredAccount.Id),
      };
    }
  }

  const result = await quickBooksQuery(connection, "SELECT * FROM Account WHERE AccountType = 'Income' AND Active = true MAXRESULTS 100");
  const accounts = Array.isArray(result?.QueryResponse?.Account) ? result.QueryResponse.Account : [];
  const account = accounts.find((row: any) => /sales|income/i.test(cleanText(row?.Name))) ?? accounts[0];
  if (!account?.Id) {
    throw new QuickBooksConfigurationError('Set QUICKBOOKS_INCOME_ACCOUNT_ID before syncing products. No active QuickBooks income account was found.');
  }
  return {
    name: cleanText(account.Name) || undefined,
    value: String(account.Id),
  };
}

function buildQuickBooksProductPayload(product: QuickBooksPortalProduct, incomeAccountRef: QuickBooksRef) {
  const name = quickBooksItemName(product.name);
  const description = cleanText(product.description);
  const sku = cleanText(product.sku);
  return {
    Active: true,
    Description: description || undefined,
    IncomeAccountRef: incomeAccountRef,
    Name: name,
    Sku: sku || undefined,
    Type: quickBooksItemType(),
    UnitPrice: 0,
  };
}

async function archiveQuickBooksItem(connection: QuickBooksConnection, item: QuickBooksCatalogItem, archivedAt: Date) {
  if (!item.syncToken) throw new Error(`QuickBooks item ${item.name} is missing a sync token.`);
  const updated = await quickBooksRequest(connection, '/item?operation=update', {
    body: JSON.stringify({
      Active: false,
      Id: item.id,
      Name: archivedQuickBooksItemName(item, archivedAt),
      SyncToken: item.syncToken,
      sparse: true,
    }),
    method: 'POST',
  });
  if (!updated?.Item?.Id) throw new Error(`QuickBooks did not archive ${item.name}.`);
}

async function createQuickBooksProductItem(connection: QuickBooksConnection, product: QuickBooksPortalProduct, incomeAccountRef: QuickBooksRef, requestId?: string) {
  const path = requestId ? `/item?requestid=${encodeURIComponent(requestId)}` : '/item';
  const created = await quickBooksRequest(connection, path, {
    body: JSON.stringify(buildQuickBooksProductPayload(product, incomeAccountRef)),
    method: 'POST',
  });
  let item = created?.Item;
  if (!item?.Id) throw new Error(`QuickBooks did not return an item ID for ${product.name ?? product.id}.`);
  if (requestId) {
    // Idempotent responses are historical: a catalog reset may have archived
    // this item since creation. Check its current state before linking it.
    const current = await quickBooksRequest(connection, `/item/${encodeURIComponent(String(item.Id))}`);
    if (!current?.Item?.Id || current.Item.Active === false) {
      throw new Error('The previous QuickBooks item is archived or unavailable. Link an active item in QuickBooks settings or reset the product catalog before retrying.');
    }
    item = current.Item;
  }
  return {
    id: String(item.Id),
    name: cleanText(item.Name) || quickBooksItemName(product.name),
    type: cleanText(item.Type) || quickBooksItemType(),
  };
}

async function recordQuickBooksCreationFailure(table: 'centers' | 'products', id: string, error: unknown) {
  const { error: saveError } = await getSupabaseAdmin()
    .from(table)
    .update({
      quickbooks_sync_error: error instanceof Error ? error.message : 'Unable to sync with QuickBooks. Please retry.',
      quickbooks_sync_status: 'sync_error',
      quickbooks_synced_at: new Date().toISOString(),
    })
    .eq('id', id)
    .is(table === 'centers' ? 'quickbooks_customer_id' : 'quickbooks_item_id', null);
  if (saveError) console.error('[quickbooks] unable to record sync failure', { table, id, message: saveError.message });
}

export async function createMissingQuickBooksProductsFromPortal(products: QuickBooksPortalProduct[]): Promise<QuickBooksProductCreateResult> {
  const activeUnmappedProducts = products
    .filter((product) => product.active !== false && !cleanText(product.quickbooks_item_id))
    .map((product) => ({
      ...product,
      name: quickBooksItemName(product.name),
    }));

  if (!activeUnmappedProducts.length) {
    return { createdCount: 0, productErrorCount: 0 };
  }

  const supabase = getSupabaseAdmin();
  let connection: QuickBooksConnection;
  let incomeAccountRef: QuickBooksRef;
  try {
    connection = await getAuthorizedConnection();
    incomeAccountRef = await resolveProductIncomeAccount(connection);
  } catch (error) {
    await Promise.all(activeUnmappedProducts.map((product) => recordQuickBooksCreationFailure('products', product.id, error)));
    throw error;
  }
  const syncedAt = new Date().toISOString();
  let createdCount = 0;
  let productErrorCount = 0;

  for (const product of activeUnmappedProducts) {
    try {
      // Another creation/retry may already have saved the mapping since the form loaded.
      const { data: current, error: readError } = await supabase.from('products')
        .select('id,name,sku,description,active,quickbooks_item_id').eq('id', product.id).single();
      if (readError || !current) throw new Error(readError?.message || 'Portal product not found.');
      if (current.quickbooks_item_id) { createdCount += 1; continue; }
      if (current.active === false) continue;
      // QuickBooks replays a successful request with the same requestid if the
      // response or local mapping was lost. A catalog reset intentionally uses no key.
      const item = await createQuickBooksProductItem(connection, current, incomeAccountRef, `product-${product.id}`);
      const { error } = await supabase
        .from('products')
        .update({
          quickbooks_item_id: item.id,
          quickbooks_item_name: item.name,
          quickbooks_item_type: item.type,
          quickbooks_sync_error: null,
          quickbooks_sync_status: 'created',
          quickbooks_synced_at: syncedAt,
        })
        .eq('id', product.id);
      if (error) throw error;
      createdCount += 1;
    } catch (error) {
      productErrorCount += 1;
      await recordQuickBooksCreationFailure('products', product.id, error);
    }
  }

  return { createdCount, productErrorCount };
}

function customerNameForOrder(order: QuickBooksInvoiceOrder) {
  return cleanText(relatedOne(order.centers)?.name)
    || cleanText(order.shipping_company)
    || cleanText(order.shipping_name)
    || cleanText(relatedOne(order.profiles)?.full_name)
    || cleanText(relatedOne(order.profiles)?.email)
    || `Sobrew order ${order.id.slice(0, 8)}`;
}

function splitEmailAddresses(value: unknown) {
  return cleanText(value)
    .split(/[,;\n]+/)
    .map((address) => address.trim())
    .filter(Boolean);
}

function emailAddressesFromValue(value: unknown): string[] {
  if (!value) return [];
  if (typeof value === 'string' || typeof value === 'number') return splitEmailAddresses(value);
  if (Array.isArray(value)) return value.flatMap(emailAddressesFromValue);
  if (typeof value === 'object') {
    const objectValue = value as Record<string, unknown>;
    return [
      ...emailAddressesFromValue(objectValue.Address),
      ...emailAddressesFromValue(objectValue.address),
      ...emailAddressesFromValue(objectValue.EmailAddress),
      ...emailAddressesFromValue(objectValue.emailAddress),
      ...emailAddressesFromValue(objectValue.Email),
      ...emailAddressesFromValue(objectValue.email),
      ...emailAddressesFromValue(objectValue.Value),
      ...emailAddressesFromValue(objectValue.value),
    ];
  }
  return [];
}

function uniqueEmailAddresses(addresses: string[]) {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const address of addresses.map(cleanText).filter(Boolean)) {
    const key = address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(address);
  }
  return unique;
}

function emailAddressString(addresses: string[]) {
  return uniqueEmailAddresses(addresses).join(', ');
}

function emailAddressPayload(addresses: string[]) {
  const address = emailAddressString(addresses);
  return address ? { Address: address } : undefined;
}

function hasConfiguredInvoiceRecipients(center: { invoice_recipients_configured_at?: string | null } | null | undefined) {
  return Boolean(center?.invoice_recipients_configured_at);
}

export function buildQuickBooksInvoiceEmailRecipients(
  order: QuickBooksInvoiceOrder,
  quickBooksCustomer?: unknown,
  invoice?: QuickBooksInvoiceRecord | null
): QuickBooksInvoiceEmailRecipients {
  const center = relatedOne(order.centers);
  if (hasConfiguredInvoiceRecipients(center)) {
    // New customers choose their invoice recipients explicitly. Keep that
    // choice independent of login emails and historical QuickBooks contacts.
    const to = [parseBillingEmail(center?.billing_email)];
    const cc = uniqueEmailAddresses([
      ...parseBillingEmailCc(center?.billing_email_cc ?? []),
      INVOICE_AUDIT_CC,
    ]).filter((address) => !to.some((toAddress) => toAddress.toLowerCase() === address.toLowerCase()));
    const all = uniqueEmailAddresses([...to, ...cc]);
    return { all, cc, display: all.length ? emailAddressString(all) : null, to };
  }
  const quickBooksCustomerRecord = quickBooksCustomer && typeof quickBooksCustomer === 'object'
    ? quickBooksCustomer as Record<string, unknown>
    : {};
  const quickBooksPrimaryEmails = uniqueEmailAddresses([
    ...emailAddressesFromValue(quickBooksCustomerRecord.PrimaryEmailAddr),
    ...emailAddressesFromValue(quickBooksCustomerRecord.BillEmail),
  ]);
  // This exception belongs only to invoice delivery. Customer contact sync and
  // other order messages continue to use their existing recipient rules.
  const sendToOrderCreator = [center?.name, center?.quickbooks_display_name,
    quickBooksCustomerRecord.DisplayName, quickBooksCustomerRecord.CompanyName]
    .some((name) => ['cooperriis', 'cooperriishealingcommunity']
      .includes(cleanText(name).toLowerCase().replace(/[^a-z0-9]/g, '')));
  const invoiceEmails = uniqueEmailAddresses(emailAddressesFromValue(invoice?.BillEmail));
  const primaryEmails = sendToOrderCreator
    ? uniqueEmailAddresses(emailAddressesFromValue(relatedOne(order.profiles)?.email))
    : quickBooksPrimaryEmails.length ? quickBooksPrimaryEmails : invoiceEmails;
  const to = primaryEmails.slice(0, 1);
  // QuickBooks stores invoice CC in BillEmailCc. Keep those saved recipients
  // and add the app's optional CC list; an empty app list does not clear QBO CC.
  const billingCc = parseBillingEmailCc(center?.billing_email_cc ?? []);
  const cc = uniqueEmailAddresses([
    ...primaryEmails.slice(1),
    ...(sendToOrderCreator ? quickBooksPrimaryEmails.slice(1) : []),
    ...emailAddressesFromValue(quickBooksCustomerRecord.BillEmailCc),
    ...emailAddressesFromValue(invoice?.BillEmailCc),
    ...billingCc,
    INVOICE_AUDIT_CC,
  ]
    .filter((address) => !to.some((toAddress) => toAddress.toLowerCase() === address.toLowerCase())));
  const all = uniqueEmailAddresses([...to, ...cc]);
  return {
    all,
    cc,
    display: all.length ? emailAddressString(all) : null,
    to,
  };
}

function quickBooksCustomerRefFromCenter(order: QuickBooksInvoiceOrder): QuickBooksRef {
  const center = relatedOne(order.centers);
  const quickBooksCustomerId = cleanText(center?.quickbooks_customer_id);
  if (!quickBooksCustomerId) {
    throw new QuickBooksConfigurationError('Map this portal center to a QuickBooks customer before invoicing.');
  }
  return {
    name: cleanText(center?.quickbooks_display_name) || customerNameForOrder(order),
    value: quickBooksCustomerId,
  };
}

function productNameForItem(item: QuickBooksOrderItem) {
  return cleanText(relatedOne(item.products)?.name) || cleanText(item.product_name_snapshot) || 'Sobrew product';
}

function orderLineDescription(item: QuickBooksOrderItem) {
  const product = relatedOne(item.products);
  const sku = cleanText(product?.sku);
  return sku ? `${productNameForItem(item)} (${sku})` : productNameForItem(item);
}

function addressForOrder(order: QuickBooksInvoiceOrder) {
  const line1 = cleanText(order.shipping_address1);
  const city = cleanText(order.shipping_city);
  const countrySubDivisionCode = cleanText(order.shipping_state);
  const postalCode = cleanText(order.shipping_zip);
  if (!line1 && !city && !countrySubDivisionCode && !postalCode) return undefined;
  return {
    City: city || undefined,
    CountrySubDivisionCode: countrySubDivisionCode || undefined,
    Line1: line1 || undefined,
    Line2: cleanText(order.shipping_address2) || undefined,
    PostalCode: postalCode || undefined,
  };
}

function centerUpdateFromQuickBooksCustomer(customer: QuickBooksCustomerRecord, preserveInvoiceRecipients = false) {
  return {
    billing_address1: customer.billAddress.line1,
    billing_address2: customer.billAddress.line2,
    billing_city: customer.billAddress.city,
    ...(preserveInvoiceRecipients ? {} : { billing_email: customer.email }),
    billing_phone: customer.phone,
    billing_state: customer.billAddress.state,
    billing_zip: customer.billAddress.postalCode,
    legal_name: customer.companyName || customer.displayName,
    quickbooks_company_name: customer.companyName,
    quickbooks_customer_id: customer.id,
    quickbooks_display_name: customer.displayName,
    quickbooks_fully_qualified_name: customer.fullyQualifiedName,
    quickbooks_sync_error: null,
    quickbooks_sync_status: 'matched',
    quickbooks_synced_at: new Date().toISOString(),
  };
}

function quickBooksAddressPayload(address: QuickBooksCustomerAddress | undefined) {
  if (!address) return undefined;
  const line1 = cleanText(address.line1);
  const city = cleanText(address.city);
  const state = cleanText(address.state);
  const postalCode = cleanText(address.postalCode);
  if (!line1 && !city && !state && !postalCode) return undefined;
  return {
    City: city || undefined,
    CountrySubDivisionCode: state || undefined,
    Line1: line1 || undefined,
    Line2: cleanText(address.line2) || undefined,
    PostalCode: postalCode || undefined,
  };
}

function billingAddressFromPortalCenter(center: QuickBooksPortalCenterWithLocations): QuickBooksCustomerAddress | undefined {
  const billingAddress: QuickBooksCustomerAddress = {
    city: cleanText(center.billing_city) || null,
    line1: cleanText(center.billing_address1) || null,
    line2: cleanText(center.billing_address2) || null,
    postalCode: cleanText(center.billing_zip) || null,
    state: cleanText(center.billing_state) || null,
  };
  if (quickBooksAddressPayload(billingAddress)) return billingAddress;

  const fallbackLocation = (center.center_locations ?? []).find((location) => location.is_active !== false) ?? center.center_locations?.[0];
  if (!fallbackLocation) return undefined;
  return {
    city: cleanText(fallbackLocation.city) || null,
    line1: cleanText(fallbackLocation.address1) || null,
    line2: cleanText(fallbackLocation.address2) || null,
    postalCode: cleanText(fallbackLocation.zip) || null,
    state: cleanText(fallbackLocation.state) || null,
  };
}

export function buildQuickBooksCustomerPayloadFromCenter(
  center: QuickBooksPortalCenterWithLocations,
  contactEmails: string[] = []
) {
  const displayName = cleanText(center.name) || `Portal center ${center.id.slice(0, 8)}`;
  const companyName = cleanText(center.legal_name) || displayName;
  const billingEmails = hasConfiguredInvoiceRecipients(center)
    ? [parseBillingEmail(center.billing_email)] : splitEmailAddresses(center.billing_email);
  const email = emailAddressString(billingEmails.length ? billingEmails : contactEmails.flatMap(splitEmailAddresses));
  const phone = cleanText(center.billing_phone);
  const address = quickBooksAddressPayload(billingAddressFromPortalCenter(center));
  return {
    BillAddr: address,
    CompanyName: companyName,
    DisplayName: displayName,
    PreferredDeliveryMethod: email ? 'Email' : undefined,
    PrimaryEmailAddr: email ? { Address: email } : undefined,
    PrimaryPhone: phone ? { FreeFormNumber: phone } : undefined,
    ShipAddr: address,
  };
}

export function buildQuickBooksInvoicePayload(
  order: QuickBooksInvoiceOrder,
  customerRef: QuickBooksRef,
  options: { docNumber?: string; emailRecipients?: QuickBooksInvoiceEmailRecipients; invoiceDate?: Date; taxableStates?: string[] } = {}
) {
  assertOrderRequiresQuickBooksBilling(order);
  const shouldCollectSalesTax = shouldCollectQuickBooksSalesTax(order, options.taxableStates ?? DEFAULT_QUICKBOOKS_SALES_TAX_STATES);
  const lineTaxCode = shouldCollectSalesTax ? QUICKBOOKS_LINE_TAXABLE_CODE : QUICKBOOKS_LINE_NON_TAXABLE_CODE;
  const lineItems = (order.order_items ?? []).map((item) => {
    const qty = Math.max(0, numericValue(item.qty));
    const unitPrice = amountFromCents(item.unit_price_cents);
    const amount = amountFromCents(item.line_total_cents);
    return {
      Amount: amount,
      Description: orderLineDescription(item),
      DetailType: 'SalesItemLineDetail',
      SalesItemLineDetail: {
        ItemRef: quickBooksLineItemRef(item),
        Qty: qty,
        TaxCodeRef: { value: lineTaxCode },
        UnitPrice: unitPrice,
      },
    };
  }).filter((line) => line.Amount > 0);
  if (!lineItems.length) throw new Error('This order has no invoiceable line items.');

  const emailRecipients = options.emailRecipients ?? buildQuickBooksInvoiceEmailRecipients(order);
  const heldStockSale = Boolean(relatedOne(order.held_stock_sales));
  const shippingAddress = addressForOrder(order);
  const privateNoteParts = [`Sobrew order ${order.id}`];
  const orderNotes = cleanText(order.notes);
  if (orderNotes) privateNoteParts.push(orderNotes);

  return {
    BillEmail: emailAddressPayload(emailRecipients.to),
    BillEmailCc: emailAddressPayload(emailRecipients.cc),
    CustomerMemo: {
      value: heldStockSale
        ? 'Purchased items are held at Sobrew for delivery on request. Shipping is included.'
        : `Invoice for Sobrew order ${order.id.slice(0, 8)}.`,
    },
    CustomerRef: customerRef,
    DocNumber: options.docNumber ? cleanText(options.docNumber) : undefined,
    Line: lineItems,
    PrivateNote: privateNoteParts.join('\n'),
    ShipAddr: shippingAddress,
    ...(heldStockSale ? {} : {
      ShipDate: quickBooksDate(options.invoiceDate),
      ShipMethodRef: { value: QUICKBOOKS_DEFAULT_SHIP_VIA },
      TrackingNum: QUICKBOOKS_DEFAULT_TRACKING_NOTE,
    }),
  };
}

export function buildQuickBooksSavedPaymentChargePayload(
  method: QuickBooksSavedPaymentMethod,
  amountCents: number,
  description: string
) {
  const amount = amountStringFromCents(amountCents);
  if (method.type === 'card') {
    return {
      path: '/charges',
      payload: {
        amount,
        capture: true,
        cardOnFile: method.id,
        context: {
          isEcommerce: true,
          mobile: false,
        },
        currency: 'USD',
        description,
      },
    };
  }

  return {
    path: '/echecks',
    payload: {
      amount,
      bankAccountOnFile: method.id,
      context: {
        deviceInfo: {
          id: 'sobrew-portal',
          type: 'server',
        },
        isEcommerce: true,
        mobile: false,
      },
      description,
      paymentMode: 'WEB',
    },
  };
}

export function buildQuickBooksInvoicePaymentPayload({
  amountCents,
  chargeId,
  chargeStatus,
  customerRef,
  invoiceId,
  invoiceNumber,
  paymentMethodLabel,
}: {
  amountCents: number;
  chargeId: string;
  chargeStatus: string;
  customerRef: QuickBooksRef;
  invoiceId: string;
  invoiceNumber: string | null;
  paymentMethodLabel: string;
}) {
  const amount = amountFromCents(amountCents);
  return {
    CustomerRef: customerRef,
    Line: [
      {
        Amount: amount,
        LinkedTxn: [
          {
            TxnId: invoiceId,
            TxnType: 'Invoice',
          },
        ],
      },
    ],
    PaymentRefNum: chargeId,
    PrivateNote: [
      `Sobrew payment ${chargeId}`,
      invoiceNumber ? `Invoice ${invoiceNumber}` : null,
      `QuickBooks Payments status ${chargeStatus || 'unknown'}`,
      paymentMethodLabel,
    ].filter(Boolean).join('\n'),
    TotalAmt: amount,
    TxnDate: quickBooksDate(),
  };
}

async function getQuickBooksInvoice(connection: QuickBooksConnection, invoiceId: string): Promise<QuickBooksInvoiceRecord | null> {
  const result = await quickBooksRequest(connection, `/invoice/${encodeURIComponent(invoiceId)}`);
  return result?.Invoice ?? null;
}

async function updateQuickBooksInvoiceDocNumber(
  connection: QuickBooksConnection,
  invoice: QuickBooksInvoiceRecord,
  docNumber: string
) {
  const invoiceId = cleanText(invoice.Id);
  const syncToken = cleanText(invoice.SyncToken);
  if (!invoiceId || !syncToken) throw new Error('QuickBooks invoice is missing the update token needed to add an invoice number.');
  const result = await quickBooksRequest(connection, '/invoice?operation=update', {
    body: JSON.stringify({
      DocNumber: docNumber,
      Id: invoiceId,
      SyncToken: syncToken,
      sparse: true,
    }),
    method: 'POST',
  });
  return cleanText(result?.Invoice?.DocNumber) || docNumber;
}

async function ensureQuickBooksInvoiceDocNumber(
  connection: QuickBooksConnection,
  invoiceId: string,
  docNumber: string,
  invoice?: QuickBooksInvoiceRecord | null
) {
  const targetDocNumber = cleanText(docNumber);
  if (!targetDocNumber) throw new Error('Assign a portal invoice number before creating the QuickBooks invoice.');
  const existingDocNumber = cleanText(invoice?.DocNumber);
  if (existingDocNumber === targetDocNumber) return existingDocNumber;

  const loadedInvoice = invoice?.SyncToken ? invoice : await getQuickBooksInvoice(connection, invoiceId);
  const loadedDocNumber = cleanText(loadedInvoice?.DocNumber);
  if (loadedDocNumber === targetDocNumber) return loadedDocNumber;

  return updateQuickBooksInvoiceDocNumber(connection, loadedInvoice ?? { Id: invoiceId }, targetDocNumber);
}

async function tryEnsureQuickBooksInvoiceDocNumber(
  connection: QuickBooksConnection,
  invoiceId: string,
  docNumber: string,
  invoice?: QuickBooksInvoiceRecord | null,
  order?: QuickBooksInvoiceOrder
) {
  try {
    if (order) {
      invoice = invoice ?? await readQuickBooksInvoice(connection, invoiceId);
      if (!invoice?.Id) throw new Error('Unable to load the QuickBooks invoice before assigning its number.');
      assertQuickBooksInvoiceCustomer(order, invoice);
    }
    return {
      docNumber: await ensureQuickBooksInvoiceDocNumber(connection, invoiceId, docNumber, invoice),
      error: null,
    };
  } catch (error) {
    return {
      docNumber: null,
      error: error instanceof Error ? error.message : 'QuickBooks invoice was created, but no invoice number could be assigned.',
    };
  }
}

async function findQuickBooksInvoiceForOrderByDocNumber(
  connection: QuickBooksConnection,
  docNumber: string,
  orderId: string
): Promise<QuickBooksInvoiceRecord | null> {
  const result = await quickBooksQuery(
    connection,
    `SELECT * FROM Invoice WHERE DocNumber = '${escapeQueryString(docNumber)}' MAXRESULTS 10`,
    { operation: 'invoice_create_reconcile' }
  );
  return findQuickBooksInvoiceMatchByDocNumber(
    quickBooksQueryInvoices(result),
    docNumber,
    orderId
  ) as QuickBooksInvoiceRecord | null;
}

async function assignQuickBooksInvoiceDocNumber(orderId: string) {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.rpc('assign_quickbooks_invoice_doc_number', { order_id: orderId });
  if (error) throw new Error(`Unable to assign QuickBooks invoice number: ${error.message}`);
  const docNumber = cleanText(data);
  if (!docNumber) throw new Error('Unable to assign QuickBooks invoice number.');
  return docNumber;
}

async function reassignQuickBooksInvoiceDocNumber(orderId: string, staleDocNumber: string) {
  const docNumber = cleanText(staleDocNumber);
  if (!docNumber) throw new Error('Unable to reassign QuickBooks invoice number.');
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from('orders')
    .update({ quickbooks_invoice_doc_number: null })
    .eq('id', orderId)
    .eq('quickbooks_invoice_doc_number', docNumber)
    .is('quickbooks_invoice_id', null)
    .select('id')
    .maybeSingle();
  if (error) throw new Error(`Unable to clear duplicate QuickBooks invoice number: ${error.message}`);
  if (!data) throw new Error('Unable to clear duplicate QuickBooks invoice number for this order.');
  return assignQuickBooksInvoiceDocNumber(orderId);
}

async function readQuickBooksInvoice(connection: QuickBooksConnection, invoiceId: string) {
  const payload = await quickBooksRequest(connection, `/invoice/${encodeURIComponent(invoiceId)}`);
  return payload?.Invoice ?? null;
}

async function updateQuickBooksInvoiceEmailRecipients(
  connection: QuickBooksConnection,
  recipients: QuickBooksInvoiceEmailRecipients,
  invoice: QuickBooksInvoiceRecord | null
) {
  if (!recipients.to.length) throw new Error('Add a primary billing email before sending the QuickBooks invoice.');
  const id = cleanText(invoice?.Id);
  const syncToken = cleanText(invoice?.SyncToken);
  if (!id || !syncToken) throw new Error('QuickBooks invoice is missing the update token needed to add email recipients.');
  if (cleanText(invoice?.BillEmail?.Address) === emailAddressString(recipients.to)
    && cleanText(invoice?.BillEmailCc?.Address) === emailAddressString(recipients.cc)) return;
  await quickBooksRequest(connection, '/invoice?operation=update', {
    body: JSON.stringify({
      BillEmail: emailAddressPayload(recipients.to),
      BillEmailCc: emailAddressPayload(recipients.cc) ?? null,
      Id: id,
      SyncToken: syncToken,
      sparse: true,
    }),
    method: 'POST',
  });
}

async function sendQuickBooksInvoiceEmail(connection: QuickBooksConnection, invoiceId: string, recipients: QuickBooksInvoiceEmailRecipients, requestId?: string) {
  if (!recipients.to.length) throw new Error('Add a primary billing email before sending the QuickBooks invoice.');
  // Send using the invoice's persisted To/CC fields, without a recipient override.
  const path = `/invoice/${encodeURIComponent(invoiceId)}/send${requestId ? `?requestid=${encodeURIComponent(requestId)}` : ''}`;
  await quickBooksRequest(connection, path, {
    headers: {
      'Content-Type': 'application/octet-stream',
    },
    method: 'POST',
  });
  return new Date().toISOString();
}

async function prepareQuickBooksInvoiceEmail(
  connection: QuickBooksConnection,
  invoiceId: string,
  order: QuickBooksInvoiceOrder,
  customer: unknown,
  sendEmail: boolean
) {
  let recipients = buildQuickBooksInvoiceEmailRecipients(order, customer);
  try {
    // Read the invoice's current customer and SyncToken before preparing email,
    // including when reconciling a creation retry.
    const invoice = await readQuickBooksInvoice(connection, invoiceId);
    if (!invoice?.Id) throw new Error('Unable to load QuickBooks invoice email recipients. No invoice was emailed.');
    assertQuickBooksInvoiceCustomer(order, invoice);
    assertHeldStockInvoiceTotal(order, invoice);
    recipients = buildQuickBooksInvoiceEmailRecipients(order, customer, invoice);
    if (!recipients.to.length) throw new Error('Add a primary billing email before sending the invoice.');
    if (sendEmail || hasConfiguredInvoiceRecipients(relatedOne(order.centers))) {
      await updateQuickBooksInvoiceEmailRecipients(connection, recipients, invoice);
    }
    return {
      emailError: null,
      emailSentAt: sendEmail ? await sendQuickBooksInvoiceEmail(connection, invoiceId, recipients) : null,
      recipients,
    };
  } catch (error) {
    return {
      emailError: error instanceof Error ? error.message : 'QuickBooks invoice was created, but the email could not be sent.',
      emailSentAt: null,
      recipients,
    };
  }
}

function assertQuickBooksInvoiceCustomer(order: QuickBooksInvoiceOrder, invoice: QuickBooksInvoiceRecord) {
  const mappedCustomerId = cleanText(relatedOne(order.centers)?.quickbooks_customer_id);
  const invoiceCustomerId = cleanText(invoice.CustomerRef?.value);
  if (!mappedCustomerId || !invoiceCustomerId || invoiceCustomerId !== mappedCustomerId) {
    throw new Error('Check this order’s QuickBooks customer mapping before emailing the invoice.');
  }
}

function assertHeldStockInvoiceTotal(
  order: Parameters<typeof invoiceableTotalCents>[0] & Pick<QuickBooksInvoiceOrder, 'held_stock_sales'>,
  invoice: { TotalAmt?: unknown },
) {
  if (relatedOne(order.held_stock_sales)?.tax_exempt !== true) return;
  const total = Number(invoice.TotalAmt);
  if (!Number.isFinite(total) || Math.round(total * 100) !== invoiceableTotalCents(order)) {
    throw new Error('The held-stock invoice total does not match the approved tax-exempt order. No invoice was emailed. Review it in QuickBooks before retrying.');
  }
}

async function loadQuickBooksInvoiceEmailRecipientsForOrder(orderId: string, requireInvoice: boolean): Promise<QuickBooksInvoiceEmailRecipients> {
  const { data: order, error } = await getSupabaseAdmin()
    .from('orders')
    .select('id,order_source,shopify_order_id,quickbooks_invoice_id,centers(name,billing_email,billing_email_cc,invoice_recipients_configured_at,quickbooks_customer_id),profiles(email,full_name)')
    .eq('id', orderId)
    .single();
  if (error || !order) throw new Error(error?.message || 'Order not found.');
  assertOrderRequiresQuickBooksBilling(order);
  const invoiceId = cleanText(order.quickbooks_invoice_id);
  if (requireInvoice && !invoiceId) throw new Error('Create the QuickBooks invoice before emailing it.');
  const customerId = quickBooksCustomerRefFromCenter(order as QuickBooksInvoiceOrder).value;
  const connection = await getAuthorizedConnection();
  const invoice = invoiceId ? await readQuickBooksInvoice(connection, invoiceId) : null;
  if (invoiceId && !invoice?.Id) throw new Error('Unable to load QuickBooks invoice email recipients. No invoice was emailed.');
  if (invoice) assertQuickBooksInvoiceCustomer(order as QuickBooksInvoiceOrder, invoice);
  const customer = await readQuickBooksCustomer(connection, customerId);
  if (!customer) throw new Error('Unable to load QuickBooks customer email recipients. No invoice was emailed.');
  const recipients = buildQuickBooksInvoiceEmailRecipients(order as QuickBooksInvoiceOrder, customer, invoice);
  if (!recipients.to.length) throw new Error('Add a primary billing email before sending the invoice.');
  return recipients;
}

export async function getQuickBooksInvoiceEmailRecipientsForOrder(orderId: string): Promise<QuickBooksInvoiceEmailRecipients> {
  return loadQuickBooksInvoiceEmailRecipientsForOrder(orderId, true);
}

export async function getQuickBooksInvoiceEmailPreviewForOrder(orderId: string): Promise<QuickBooksInvoiceEmailRecipients> {
  return loadQuickBooksInvoiceEmailRecipientsForOrder(orderId, false);
}

async function downloadQuickBooksInvoicePdf(connection: QuickBooksConnection, invoiceId: string) {
  return quickBooksBinaryRequest(connection, `/invoice/${encodeURIComponent(invoiceId)}/pdf`);
}

export async function getQuickBooksInvoicePdf(invoiceId: string): Promise<Buffer> {
  const cleanInvoiceId = cleanText(invoiceId);
  if (!cleanInvoiceId) throw new Error('Create the QuickBooks invoice before downloading its PDF.');
  const connection = await getAuthorizedConnection();
  return downloadQuickBooksInvoicePdf(connection, cleanInvoiceId);
}

export async function getQuickBooksInvoicePdfForOrder(orderId: string): Promise<QuickBooksInvoicePdf> {
  const supabase = getSupabaseAdmin();
  const { data: order, error } = await supabase
    .from('orders')
    .select('id,order_source,shopify_order_id,quickbooks_invoice_id,quickbooks_invoice_doc_number')
    .eq('id', orderId)
    .single();
  if (error || !order) throw new Error(error?.message || 'Order not found.');
  assertOrderRequiresQuickBooksBilling(order);
  const invoiceId = cleanText((order as any).quickbooks_invoice_id);
  if (!invoiceId) throw new Error('Create the QuickBooks invoice before downloading its PDF.');
  const content = await getQuickBooksInvoicePdf(invoiceId);
  const invoiceNumber = cleanText((order as any).quickbooks_invoice_doc_number) || invoiceId;
  return {
    content,
    filename: `Sobrew-Invoice-${invoiceNumber}.pdf`,
  };
}

/** Read-only provider audit for the explicitly approved held-stock invoice CLI. */
export async function getHeldStockInvoiceAuditForOrder(orderId: string) {
  const { data: order, error } = await getSupabaseAdmin().from('orders')
    .select('id,subtotal_cents,held_stock_sales(invoice_only,tax_exempt),centers(quickbooks_customer_id),quickbooks_invoice_id,order_items(line_total_cents)')
    .eq('id', orderId).single();
  if (error || !order?.quickbooks_invoice_id) throw new Error('The held-stock invoice is not linked to this order.');
  const held = relatedOne(order.held_stock_sales);
  if (!held?.invoice_only || !held.tax_exempt) throw new Error('The order is not an invoice-only, tax-exempt held-stock sale.');
  const invoice = await readQuickBooksInvoice(await getAuthorizedConnection(), order.quickbooks_invoice_id);
  if (!invoice?.Id) throw new Error('The linked QuickBooks invoice is unavailable.');
  const customer = relatedOne(order.centers);
  if (!customer?.quickbooks_customer_id || cleanText(invoice.CustomerRef?.value) !== customer.quickbooks_customer_id) {
    throw new Error('The linked invoice belongs to a different QuickBooks customer.');
  }
  assertHeldStockInvoiceTotal(order, invoice);
  const money = (value: unknown) => value != null && Number.isFinite(Number(value)) ? Math.round(Number(value) * 100) : null;
  return {
    id: cleanText(invoice.Id),
    docNumber: cleanText(invoice.DocNumber),
    amountCents: money(invoice.TotalAmt),
    balanceCents: money(invoice.Balance),
    taxCents: money(invoice.TxnTaxDetail?.TotalTax ?? 0),
    shipDate: cleanText(invoice.ShipDate),
    shipMethod: cleanText(invoice.ShipMethodRef?.value),
    tracking: cleanText(invoice.TrackingNum),
    memo: cleanText(invoice.CustomerMemo?.value),
    lines: (Array.isArray(invoice.Line) ? invoice.Line : [])
      .filter((line: any) => line.DetailType === 'SalesItemLineDetail')
      .map((line: any) => ({
        amountCents: money(line.Amount),
        quantity: Number(line.SalesItemLineDetail?.Qty),
        unitPriceCents: money(line.SalesItemLineDetail?.UnitPrice),
        taxCode: cleanText(line.SalesItemLineDetail?.TaxCodeRef?.value),
      })),
  };
}

export async function getQuickBooksSalesTaxSettings(): Promise<QuickBooksSalesTaxSettings> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from('app_settings')
    .select('quickbooks_sales_tax_states')
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Unable to read QuickBooks sales tax settings: ${error.message}`);
  return {
    states: normalizeSalesTaxStates((data as { quickbooks_sales_tax_states?: string[] | null } | null)?.quickbooks_sales_tax_states),
  };
}

export async function saveQuickBooksSalesTaxSettings(states: string[]): Promise<QuickBooksSalesTaxSettings> {
  const supabase = getSupabaseAdmin();
  const normalizedStates = normalizeSalesTaxStates(states);
  const { data: existing, error: readError } = await supabase
    .from('app_settings')
    .select('id')
    .limit(1)
    .maybeSingle();
  if (readError) throw new Error(`Unable to read app settings: ${readError.message}`);

  const result = existing?.id
    ? await supabase.from('app_settings').update({
        quickbooks_sales_tax_states: normalizedStates,
        updated_at: new Date().toISOString(),
      }).eq('id', existing.id)
    : await supabase.from('app_settings').insert({
        brand_name: 'Sobrew',
        quickbooks_sales_tax_states: normalizedStates,
        updated_at: new Date().toISOString(),
      });

  if (result.error) throw new Error(`Unable to save QuickBooks sales tax settings: ${result.error.message}`);
  return { states: normalizedStates };
}

export async function createQuickBooksInvoiceForOrder(
  orderId: string,
  options: { sendQuickBooksEmail?: boolean; prepareEmailRecipients?: boolean } = {}
): Promise<CreatedQuickBooksInvoice> {
  const sendQuickBooksEmailOption = options.sendQuickBooksEmail ?? true;
  const prepareEmailRecipients = sendQuickBooksEmailOption || options.prepareEmailRecipients === true;
  const supabase = getSupabaseAdmin();
  const { data: order, error } = await supabase
    .from('orders')
    .select('id,center_id,held_stock_sales(invoice_only,tax_exempt),order_source,shopify_order_id,status,archived_at,created_at,notes,subtotal_cents,quickbooks_invoice_id,quickbooks_invoice_doc_number,quickbooks_invoice_url,shipping_company,shipping_name,shipping_address1,shipping_address2,shipping_city,shipping_state,shipping_zip,profiles(email,full_name),centers(name,billing_email,billing_email_cc,invoice_recipients_configured_at,customer_tax_status,quickbooks_customer_id,quickbooks_display_name),order_items(qty,unit_price_cents,line_total_cents,product_id,product_name_snapshot,products(name,sku,quickbooks_item_id,quickbooks_item_name))')
    .eq('id', orderId)
    .single();
  if (error || !order) throw new Error(error?.message || 'Order not found.');
  assertOrderRequiresQuickBooksBilling(order);
  if ((order as any).status !== 'Shipped') throw new Error('Only shipped orders can be invoiced.');
  if (await isHeldStockReleaseForBilling(supabase, order as QuickBooksInvoiceOrder)) {
    throw new Error('This customer stock release has no amount due and does not require an invoice or payment.');
  }

  const connection = await getAuthorizedConnection();
  const environment = connection.environment === 'production' ? 'production' : 'sandbox';
  const customerName = customerNameForOrder(order as QuickBooksInvoiceOrder);
  const customerRef = quickBooksCustomerRefFromCenter(order as QuickBooksInvoiceOrder);
  // Resolve the current primary recipient before preparing an email.
  const quickBooksCustomer = prepareEmailRecipients
    ? await readQuickBooksCustomer(connection, customerRef.value)
    : await tryReadQuickBooksCustomer(connection, customerRef.value);
  if (prepareEmailRecipients && !quickBooksCustomer) {
    throw new Error('Unable to load QuickBooks customer email recipients. No invoice was emailed.');
  }
  const emailRecipients = buildQuickBooksInvoiceEmailRecipients(order as QuickBooksInvoiceOrder, quickBooksCustomer);
  const emailTo = emailAddressString(emailRecipients.to) || null;
  const emailCc = emailAddressString(emailRecipients.cc) || null;
  const amountCents = invoiceableTotalCents(order as QuickBooksInvoiceOrder);
  if ((order as any).quickbooks_invoice_id) {
    const portalDocNumber = await assignQuickBooksInvoiceDocNumber(orderId);
    const docNumberResult = await tryEnsureQuickBooksInvoiceDocNumber(
      connection,
      String((order as any).quickbooks_invoice_id),
      portalDocNumber,
      undefined,
      order as QuickBooksInvoiceOrder
    );
    if (!docNumberResult.docNumber) {
      return {
        amountCents,
        customerName,
        docNumber: null,
        emailCc,
        emailError: `QuickBooks invoice was not emailed because no invoice number could be assigned. ${docNumberResult.error}`,
        emailRecipients: emailRecipients.display,
        emailSentAt: null,
        emailTo,
        id: String((order as any).quickbooks_invoice_id),
        url: cleanText((order as any).quickbooks_invoice_url) || quickBooksAppInvoiceUrl(environment, String((order as any).quickbooks_invoice_id)),
      };
    }
    const emailResult = prepareEmailRecipients
      ? await prepareQuickBooksInvoiceEmail(connection, String((order as any).quickbooks_invoice_id), order as QuickBooksInvoiceOrder, quickBooksCustomer, sendQuickBooksEmailOption)
      : { emailError: null, emailSentAt: null, recipients: emailRecipients };
    return {
      amountCents,
      customerName,
      docNumber: docNumberResult.docNumber,
      emailCc: emailAddressString(emailResult.recipients.cc) || null,
      emailError: emailResult.emailError,
      emailRecipients: emailResult.recipients.display,
      emailSentAt: emailResult.emailSentAt,
      emailTo: emailAddressString(emailResult.recipients.to) || null,
      id: String((order as any).quickbooks_invoice_id),
      url: cleanText((order as any).quickbooks_invoice_url) || quickBooksAppInvoiceUrl(environment, String((order as any).quickbooks_invoice_id)),
    };
  }

  const salesTaxSettings = await getQuickBooksSalesTaxSettings();
  const missingMappedItems = ((order as any).order_items ?? [])
    .filter((item: QuickBooksOrderItem) => !cleanText(relatedOne(item.products)?.quickbooks_item_id))
    .map((item: QuickBooksOrderItem) => productNameForItem(item));
  if (missingMappedItems.length) {
    throw new Error(`Map these products to QuickBooks before invoicing: ${[...new Set(missingMappedItems)].join(', ')}`);
  }
  if (!((order as any).order_items ?? []).some((item: QuickBooksOrderItem) => amountFromCents(item.line_total_cents) > 0)) {
    throw new Error('This order has no invoiceable line items.');
  }
  let portalDocNumber = await assignQuickBooksInvoiceDocNumber(orderId);
  let invoice: QuickBooksInvoiceRecord | null = null;
  for (let attempt = 1; attempt <= QUICKBOOKS_INVOICE_CREATE_MAX_ATTEMPTS; attempt += 1) {
    const invoicePayload = buildQuickBooksInvoicePayload(order as QuickBooksInvoiceOrder, customerRef, { docNumber: portalDocNumber, emailRecipients, taxableStates: salesTaxSettings.states });
    // Legacy customers retain saved QuickBooks CC. Explicit recipient choices
    // are persisted on the invoice and never inherit that saved CC list.
    if (prepareEmailRecipients && !hasConfiguredInvoiceRecipients(relatedOne((order as QuickBooksInvoiceOrder).centers))) {
      delete invoicePayload.BillEmailCc;
    }
    try {
      const requestId = `invoice-${createHash('sha256').update(`${orderId}:${portalDocNumber}`).digest('hex').slice(0, 40)}`;
      const created = await quickBooksRequest(connection, `/invoice?requestid=${requestId}`, {
        body: JSON.stringify(invoicePayload),
        method: 'POST',
      });
      invoice = created?.Invoice ?? null;
      break;
    } catch (error) {
      const duplicateDocNumber = quickBooksDuplicateDocNumberError(error, portalDocNumber);
      if (error instanceof QuickBooksRequestTimeoutError || duplicateDocNumber) {
        const existingInvoice = await findQuickBooksInvoiceForOrderByDocNumber(
          connection,
          portalDocNumber,
          orderId
        ).catch(() => null);
        if (existingInvoice?.Id) {
          invoice = existingInvoice;
          break;
        }
      }
      if (!duplicateDocNumber || attempt >= QUICKBOOKS_INVOICE_CREATE_MAX_ATTEMPTS) throw error;
      portalDocNumber = await reassignQuickBooksInvoiceDocNumber(orderId, duplicateDocNumber.docNumber);
    }
  }
  if (!invoice?.Id) throw new Error('QuickBooks did not return an invoice ID.');
  const docNumberResult = await tryEnsureQuickBooksInvoiceDocNumber(connection, String(invoice.Id), portalDocNumber, invoice, order as QuickBooksInvoiceOrder);
  if (!docNumberResult.docNumber) {
    return {
      amountCents,
      customerName,
      docNumber: null,
      emailCc,
      emailError: `QuickBooks invoice was created, but it was not emailed because no invoice number could be assigned. ${docNumberResult.error}`,
      emailRecipients: emailRecipients.display,
      emailSentAt: null,
      emailTo,
      id: String(invoice.Id),
      url: quickBooksAppInvoiceUrl(environment, String(invoice.Id)),
    };
  }
  const emailResult = prepareEmailRecipients
    ? await prepareQuickBooksInvoiceEmail(connection, String(invoice.Id), order as QuickBooksInvoiceOrder, quickBooksCustomer, sendQuickBooksEmailOption)
    : { emailError: null, emailSentAt: null, recipients: emailRecipients };
  return {
    amountCents,
    customerName,
    docNumber: docNumberResult.docNumber,
    emailCc: emailAddressString(emailResult.recipients.cc) || null,
    emailError: emailResult.emailError,
    emailRecipients: emailResult.recipients.display,
    emailSentAt: emailResult.emailSentAt,
    emailTo: emailAddressString(emailResult.recipients.to) || null,
    id: String(invoice.Id),
    url: quickBooksAppInvoiceUrl(environment, String(invoice.Id)),
  };
}

function paymentChargeRequestId(orderId: string, invoiceId: string, paymentMethodId: string) {
  return `sobrew-${orderId}-${invoiceId}-${paymentMethodId}`
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .slice(0, 50);
}

function paymentChargeWasDeclined(status: string) {
  return ['CANCELLED', 'DECLINED', 'FAILED'].includes(status.toUpperCase());
}

function paymentChargeWasAccepted(status: string, type: QuickBooksSavedPaymentMethodType) {
  return (type === 'card' ? ['CAPTURED', 'SETTLED'] : ['PENDING', 'SUCCEEDED', 'SETTLED'])
    .includes(status.toUpperCase());
}

async function createQuickBooksPaymentCharge(
  connection: QuickBooksConnection,
  orderId: string,
  invoiceId: string,
  method: QuickBooksSavedPaymentMethod,
  amountCents: number,
  description: string
) {
  const request = buildQuickBooksSavedPaymentChargePayload(method, amountCents, description);
  const charge = await quickBooksPaymentsRequest(connection, request.path, {
    body: JSON.stringify(request.payload),
    headers: {
      'Request-Id': paymentChargeRequestId(orderId, invoiceId, method.id),
    },
    method: 'POST',
  });
  const chargeId = cleanText(charge?.id);
  const chargeStatus = cleanText(charge?.status) || 'UNKNOWN';
  if (paymentChargeWasDeclined(chargeStatus)) {
    throw new QuickBooksPaymentDeclinedError(`QuickBooks Payments did not accept the payment: ${chargeStatus}.`);
  }
  if (!chargeId) throw new Error('QuickBooks Payments did not return a payment transaction ID. Check QuickBooks before retrying.');
  return { charge, chargeId, chargeStatus };
}

export async function createQuickBooksPaidInvoiceForOrder(
  orderId: string,
  options: { automatic?: boolean } = {},
): Promise<CreatedQuickBooksPaidInvoice> {
  const cleanOrderId = cleanText(orderId);
  if (!cleanOrderId) throw new Error('Order is required.');

  const supabase = getSupabaseAdmin();
  const { data: order, error } = await supabase
    .from('orders')
    .select('id,center_id,held_stock_sales(invoice_only,tax_exempt),order_source,shopify_order_id,status,archived_at,created_at,notes,subtotal_cents,quickbooks_payment_charge_id,quickbooks_payment_id,quickbooks_payment_status,quickbooks_payment_method_type,quickbooks_payment_method_label,shipping_company,shipping_name,shipping_address1,shipping_address2,shipping_city,shipping_state,shipping_zip,profiles(email,full_name),centers(id,name,automatic_invoice_only,billing_email,billing_email_cc,invoice_recipients_configured_at,customer_tax_status,quickbooks_customer_id,quickbooks_display_name,quickbooks_payment_method_brand,quickbooks_payment_method_exp_month,quickbooks_payment_method_exp_year,quickbooks_payment_method_id,quickbooks_payment_method_last4,quickbooks_payment_method_type),order_items(qty,unit_price_cents,line_total_cents,product_id,product_name_snapshot,products(name,sku,quickbooks_item_id,quickbooks_item_name))')
    .eq('id', cleanOrderId)
    .single();
  if (error || !order) throw new Error(error?.message || 'Order not found.');
  assertOrderRequiresQuickBooksBilling(order);
  if ((order as any).status !== 'Shipped') throw new Error('Only shipped orders can be invoiced.');
  if (await isHeldStockReleaseForBilling(supabase, order as QuickBooksInvoiceOrder)) {
    throw new Error('This customer stock release has no amount due and does not require an invoice or payment.');
  }
  if (cleanText((order as any).quickbooks_payment_id)) {
    throw new Error('This order already has a recorded QuickBooks payment.');
  }

  const connection = await getAuthorizedConnection();
  const customerRef = quickBooksCustomerRefFromCenter(order as QuickBooksInvoiceOrder);
  let paymentChargeId = cleanText(order.quickbooks_payment_charge_id);
  let paymentChargeStatus = cleanText(order.quickbooks_payment_status);
  if (!paymentChargeId && paymentChargeStatus === 'CHARGE_PENDING') {
    throw new Error('A previous QuickBooks charge has an uncertain result. Check QuickBooks and reconcile the payment before retrying or emailing an unpaid invoice.');
  }
  // A recorded charge must be reconciled even if the customer's saved method
  // has since been removed or changed. It must never become an unpaid fallback.
  const recordedMethodType = normalizeQuickBooksSavedPaymentMethodType(order.quickbooks_payment_method_type);
  if (paymentChargeId && !recordedMethodType) {
    throw new Error('Review the recorded QuickBooks charge before retrying: its payment method type is missing.');
  }
  // Only new automatic charges are subject to the saved customer setting. Keep
  // uncertain attempts blocked and reconcile already-recorded charges on retry.
  if (!paymentChargeId && relatedOne((order as QuickBooksInvoiceOrder).held_stock_sales)?.invoice_only === true) {
    throw new QuickBooksInvoiceOnlyCustomerError('This held-stock order is invoice-only. Automatic and manual payment charges are disabled.');
  }
  if (options.automatic && !paymentChargeId && relatedOne((order as QuickBooksInvoiceOrder).centers)?.automatic_invoice_only === true) {
    throw new QuickBooksInvoiceOnlyCustomerError('This customer receives an invoice instead of an automatic payment charge.');
  }
  const method: QuickBooksSavedPaymentMethod = paymentChargeId
    ? { id: '', type: recordedMethodType!, label: cleanText(order.quickbooks_payment_method_label) || 'Saved payment method' }
    : await resolveSavedPaymentMethodForOrder(connection, supabase, order as QuickBooksInvoiceOrder, customerRef);
  const invoice = await createQuickBooksInvoiceForOrder(cleanOrderId, { prepareEmailRecipients: true, sendQuickBooksEmail: false });
  const description = `Sobrew invoice ${invoice.docNumber || invoice.id}`;
  const invoiceAuditUpdate = await supabase
    .from('orders')
    .update({
      quickbooks_invoice_doc_number: invoice.docNumber,
      quickbooks_invoice_email_to: invoice.emailRecipients ?? invoice.emailTo,
      quickbooks_invoice_id: invoice.id,
      quickbooks_invoice_url: invoice.url,
    })
    .eq('id', cleanOrderId);
  if (invoiceAuditUpdate.error) {
    throw new Error(`Unable to save QuickBooks invoice details before payment: ${invoiceAuditUpdate.error.message}`);
  }
  if (invoice.emailError) throw new Error(invoice.emailError);
  // QuickBooks calculates sales tax; the portal subtotal is not the amount due.
  const currentInvoice = await readQuickBooksInvoice(connection, invoice.id);
  if (!currentInvoice?.Id) throw new Error('Unable to verify the QuickBooks invoice amount before payment.');
  assertQuickBooksInvoiceCustomer(order as QuickBooksInvoiceOrder, currentInvoice);
  const amountCents = centsFromAmount(currentInvoice.TotalAmt);
  if (amountCents <= 0 || !Number.isFinite(Number(currentInvoice.TotalAmt))) {
    throw new Error('QuickBooks invoice has no valid total to charge.');
  }
  if (paymentChargeWasDeclined(paymentChargeStatus) || paymentChargeStatus === 'NO_PAYMENT_METHOD') {
    throw new QuickBooksPaymentDeclinedError('The previous payment attempt did not collect payment. Send the existing invoice.');
  }
  if (!paymentChargeId) {
    if (currentInvoice.Balance == null || centsFromAmount(currentInvoice.Balance) !== amountCents) {
      throw new Error('The QuickBooks invoice balance has changed. Review its existing payments before charging.');
    }
    const pendingAudit = await supabase.from('orders').update({
      quickbooks_payment_status: 'CHARGE_PENDING',
      quickbooks_payment_method_type: method.type,
      quickbooks_payment_method_label: method.label,
    }).eq('id', cleanOrderId);
    if (pendingAudit.error) throw new Error(`Unable to save the payment attempt: ${pendingAudit.error.message}`);
    let chargeResult;
    try {
      chargeResult = await createQuickBooksPaymentCharge(
        connection, cleanOrderId, invoice.id, method, amountCents, description
      );
    } catch (error) {
      if (error instanceof QuickBooksPaymentDeclinedError) {
        const { error: auditError } = await supabase.from('orders').update({
          quickbooks_payment_status: 'DECLINED',
          quickbooks_payment_error: error.message,
        }).eq('id', cleanOrderId);
        if (auditError) throw new Error(`Unable to save the declined payment: ${auditError.message}`);
      }
      throw error;
    }
    paymentChargeId = chargeResult.chargeId;
    paymentChargeStatus = chargeResult.chargeStatus;
    const chargeAuditUpdate = await supabase
      .from('orders')
      .update({
        quickbooks_invoice_doc_number: invoice.docNumber,
        quickbooks_invoice_email_to: invoice.emailRecipients ?? invoice.emailTo,
        quickbooks_invoice_id: invoice.id,
        quickbooks_invoice_url: invoice.url,
        quickbooks_payment_charge_id: paymentChargeId,
        quickbooks_payment_charged_at: new Date().toISOString(),
        quickbooks_payment_method_label: method.label,
        quickbooks_payment_method_type: method.type,
        quickbooks_payment_status: paymentChargeStatus,
      })
      .eq('id', cleanOrderId);
    if (chargeAuditUpdate.error) {
      throw new Error(`Unable to save QuickBooks payment charge details: ${chargeAuditUpdate.error.message}`);
    }
  } else {
    const resource = method.type === 'card' ? 'charges' : 'echecks';
    const charge = await quickBooksPaymentsRequest(connection, `/${resource}/${encodeURIComponent(paymentChargeId)}`);
    if (cleanText(charge?.id) !== paymentChargeId || charge?.amount == null
      || centsFromAmount(charge.amount) !== amountCents) {
      throw new Error('The recorded QuickBooks charge does not match the current invoice amount. Reconcile the payment in QuickBooks before retrying.');
    }
    paymentChargeStatus = cleanText(charge.status) || 'UNKNOWN';
  }

  if (!paymentChargeWasAccepted(paymentChargeStatus, method.type)) {
    throw new Error(`QuickBooks payment status is ${paymentChargeStatus || 'unknown'}. Review the payment before retrying or sending an unpaid invoice.`);
  }

  const paymentPayload = buildQuickBooksInvoicePaymentPayload({
    amountCents,
    chargeId: paymentChargeId,
    chargeStatus: paymentChargeStatus,
    customerRef,
    invoiceId: invoice.id,
    invoiceNumber: invoice.docNumber,
    paymentMethodLabel: method.label,
  });
  const paymentRequestId = `payment-${createHash('sha256').update(`${cleanOrderId}:${paymentChargeId}`).digest('hex').slice(0, 40)}`;
  const paymentResult = await quickBooksRequest(connection, `/payment?requestid=${paymentRequestId}`, {
    body: JSON.stringify(paymentPayload),
    method: 'POST',
  });
  const paymentId = cleanText(paymentResult?.Payment?.Id);
  if (!paymentId) throw new Error('QuickBooks did not return a payment ID.');
  const paymentAudit = await supabase.from('orders').update({
    quickbooks_payment_id: paymentId,
    quickbooks_payment_status: paymentChargeStatus,
    quickbooks_payment_error: null,
  }).eq('id', cleanOrderId);
  if (paymentAudit.error) throw new Error(`Unable to save QuickBooks payment details: ${paymentAudit.error.message}`);

  return {
    ...invoice,
    amountCents,
    paymentChargeId,
    paymentChargeStatus,
    paymentId,
    paymentMethodLabel: method.label,
    paymentMethodType: method.type,
  };
}

export type ShippedOrderBillingResult = {
  status: 'paid' | 'invoiced' | 'skipped' | 'error';
  error?: string | null;
};

/** Runs only after fulfillment is saved. The existing invoice queue is also the retry queue. */
export async function fulfillShippedOrderBilling(orderId: string): Promise<ShippedOrderBillingResult> {
  const supabase = getSupabaseAdmin();
  const { data: order, error: claimError } = await supabase.from('orders')
    .update({ invoice_status: 'invoicing', invoice_error: null })
    .eq('id', orderId)
    .eq('status', 'Shipped')
    .eq('order_source', 'portal')
    .neq('order_kind', 'prospecting_sample')
    .is('archived_at', null)
    .in('invoice_status', ['not_invoiced', 'invoice_error'])
    .select('id,center_id,subtotal_cents,held_stock_sales(invoice_only,tax_exempt),order_items(product_id,qty,unit_price_cents,line_total_cents),quickbooks_invoice_id,quickbooks_payment_id,quickbooks_payment_charge_id,quickbooks_payment_status,quickbooks_payment_method_type,quickbooks_payment_method_label,quickbooks_invoice_email_sent_at,quickbooks_receipt_email_sent_at')
    .maybeSingle();
  if (claimError) return { status: 'error', error: `Unable to start automatic billing: ${claimError.message}` };
  if (!order) return { status: 'skipped' };

  const save = async (values: Database['public']['Tables']['orders']['Update']) => {
    const { error } = await supabase.from('orders').update(values).eq('id', orderId);
    if (error) throw new Error(`Unable to save automatic billing details: ${error.message}`);
  };
  try {
    if (await isHeldStockReleaseForBilling(supabase, order)) {
      if (order.quickbooks_invoice_id || order.quickbooks_payment_id || order.quickbooks_payment_charge_id || order.quickbooks_payment_status === 'CHARGE_PENDING') {
        throw new Error('This customer stock release already has billing activity. Review it before marking billing unnecessary.');
      }
      await save({ invoice_status: 'not_required', invoice_error: null });
      return { status: 'skipped' };
    }
    let paid = Boolean(order.quickbooks_payment_id);
    let invoice: CreatedQuickBooksInvoice | undefined;
    let payment: CreatedQuickBooksPaidInvoice | undefined;
    const previousStatus = cleanText(order.quickbooks_payment_status);
    if (!paid && previousStatus !== 'NO_PAYMENT_METHOD' && !paymentChargeWasDeclined(previousStatus)) {
      try {
        payment = await createQuickBooksPaidInvoiceForOrder(orderId, { automatic: true });
        invoice = payment;
        paid = true;
      } catch (error) {
        if (order.quickbooks_payment_charge_id) throw error;
        if (!(error instanceof QuickBooksInvoiceOnlyCustomerError)) {
          if (!(error instanceof QuickBooksNoSavedPaymentMethodError) && !(error instanceof QuickBooksPaymentDeclinedError)) throw error;
          await save({
            quickbooks_payment_status: error instanceof QuickBooksNoSavedPaymentMethodError ? 'NO_PAYMENT_METHOD' : 'DECLINED',
            quickbooks_payment_error: error instanceof QuickBooksPaymentDeclinedError ? error.message : null,
          });
        }
      }
    }
    invoice ??= await createQuickBooksInvoiceForOrder(orderId, { prepareEmailRecipients: true, sendQuickBooksEmail: false });
    // Save the remote ID before delivery, so an email failure retries this invoice.
    await save({
      quickbooks_invoice_doc_number: invoice.docNumber,
      quickbooks_invoice_id: invoice.id,
      quickbooks_invoice_url: invoice.url,
      quickbooks_invoice_email_to: invoice.emailRecipients ?? invoice.emailTo,
    });
    if (invoice.emailError) throw new Error(invoice.emailError);

    // Older automation recorded its paid QuickBooks email in the invoice field.
    // Honor that audit on retry rather than sending those customers another email.
    const emailSentAt = paid
      ? order.quickbooks_receipt_email_sent_at || order.quickbooks_invoice_email_sent_at
      : order.quickbooks_invoice_email_sent_at;
    if (!emailSentAt) {
      const recipients = await getQuickBooksInvoiceEmailRecipientsForOrder(orderId);
      const connection = await getAuthorizedConnection();
      const currentInvoice = await readQuickBooksInvoice(connection, invoice.id);
      assertHeldStockInvoiceTotal(order, currentInvoice ?? {});
      await updateQuickBooksInvoiceEmailRecipients(connection, recipients, currentInvoice);
      const pdf = await downloadQuickBooksInvoicePdf(connection, invoice.id);
      // Use the same Sobrew templates as the manual PDF/receipt actions. A stable
      // Resend key also protects retries during the provider's deduplication window.
      const delivery = {
        cc: recipients.cc,
        customerName: invoice.customerName,
        idempotencyKey: `ship-${paid ? 'receipt' : 'invoice'}-${createHash('sha256').update(`${orderId}:${invoice.id}`).digest('hex').slice(0, 36)}`,
        invoiceNumber: invoice.docNumber || invoice.id,
        orderId,
        pdf,
        to: recipients.to,
      };
      if (paid) {
        let amountCents = payment?.amountCents;
        if (amountCents == null) {
          // The invoice can change after a successful charge. A receipt retry
          // must describe the recorded payment, not today's invoice balance/total.
          const recordedPaymentId = cleanText(order.quickbooks_payment_id);
          const result = await quickBooksRequest(connection, `/payment/${encodeURIComponent(recordedPaymentId)}`);
          const recordedPayment = result?.Payment;
          const lines = Array.isArray(recordedPayment?.Line) ? recordedPayment.Line : [];
          const links = Array.isArray(lines[0]?.LinkedTxn) ? lines[0].LinkedTxn : [];
          amountCents = centsFromAmount(recordedPayment?.TotalAmt);
          if (cleanText(recordedPayment?.Id) !== recordedPaymentId
            || !cleanText(currentInvoice?.CustomerRef?.value)
            || cleanText(recordedPayment?.CustomerRef?.value) !== cleanText(currentInvoice?.CustomerRef?.value)
            || !Number.isFinite(Number(recordedPayment?.TotalAmt)) || amountCents <= 0
            || lines.length !== 1 || centsFromAmount(lines[0]?.Amount) !== amountCents
            || links.length !== 1 || links[0]?.TxnType !== 'Invoice' || cleanText(links[0]?.TxnId) !== invoice.id) {
            throw new Error('Unable to verify the QuickBooks payment receipt amount. Review the recorded payment before retrying.');
          }
        }
        const emailResult = await sendPaymentReceiptEmail({
          ...delivery,
          amountCents,
          paymentMethodLabel: payment?.paymentMethodLabel || cleanText(order.quickbooks_payment_method_label) || 'Saved payment method',
          paymentMethodType: payment?.paymentMethodType || cleanText(order.quickbooks_payment_method_type),
          paymentStatus: payment?.paymentChargeStatus || cleanText(order.quickbooks_payment_status),
        });
        if (!emailResult.ok) throw emailResult.error instanceof Error ? emailResult.error : new Error('Payment was recorded, but the receipt email could not be sent.');
        await save({
          quickbooks_payment_error: null,
          quickbooks_receipt_email_to: recipients.display,
          quickbooks_receipt_email_sent_at: new Date().toISOString(),
        });
      } else {
        const emailResult = await sendInvoicePdfEmail(delivery);
        if (!emailResult.ok) throw emailResult.error instanceof Error ? emailResult.error : new Error('QuickBooks invoice was created, but the PDF email could not be sent.');
        await save({ quickbooks_invoice_email_to: recipients.display, quickbooks_invoice_email_sent_at: new Date().toISOString() });
      }
    }
    await save({ invoice_status: 'invoiced', invoice_error: null, invoiced_at: new Date().toISOString() });
    return { status: paid ? 'paid' : 'invoiced' };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Automatic QuickBooks billing failed.';
    const { error: saveError } = await supabase.from('orders').update({
      invoice_status: 'invoice_error', invoice_error: message,
    }).eq('id', orderId);
    return { status: 'error', error: saveError ? `${message} Unable to save the error: ${saveError.message}` : message };
  }
}

export async function getQuickBooksConnectionStatus(): Promise<QuickBooksConnectionStatus> {
  const config = getOAuthConfig();
  const connection = await getStoredConnection().catch(() => null);
  const connectionEnvironment = connection?.environment === 'production' ? 'production' : connection?.environment === 'sandbox' ? 'sandbox' : null;
  return {
    connected: Boolean(connection?.realm_id),
    environment: connectionEnvironment ?? config.environment,
    grantedScopes: cleanText(connection?.scope).split(/\s+/).filter(Boolean),
    missingConfig: config.missingConfig,
    realmId: connection?.realm_id ?? null,
  };
}

export async function getQuickBooksCompanyInfo(): Promise<QuickBooksCompanyInfo> {
  try {
    const connection = await getAuthorizedConnection();
    const result = await quickBooksRequest(connection, `/companyinfo/${encodeURIComponent(connection.realm_id)}`);
    const company = result?.CompanyInfo;
    return {
      companyName: cleanText(company?.CompanyName) || null,
      email: cleanText(company?.Email?.Address) || null,
      error: null,
      legalName: cleanText(company?.LegalName) || null,
      realmId: connection.realm_id,
    };
  } catch (error) {
    return {
      companyName: null,
      email: null,
      error: error instanceof Error ? error.message : 'Unable to read QuickBooks company info.',
      legalName: null,
      realmId: null,
    };
  }
}

export async function disconnectQuickBooksConnection() {
  const supabase = getSupabaseAdmin();
  const { error } = await supabase
    .from('quickbooks_connections')
    .delete()
    .eq('id', QUICKBOOKS_CONNECTION_ID);
  if (error) throw new Error(`Unable to disconnect QuickBooks: ${error.message}`);
}

export async function getQuickBooksProductSummary(): Promise<QuickBooksProductSummary> {
  try {
    const connection = await getAuthorizedConnection();
    const result = await quickBooksQuery(connection, 'SELECT COUNT(*) FROM Item WHERE Active = true');
    const totalCount = Number(result?.QueryResponse?.totalCount ?? result?.QueryResponse?.TotalCount);
    return {
      activeItemCount: Number.isFinite(totalCount) ? totalCount : null,
      error: null,
    };
  } catch (error) {
    return {
      activeItemCount: null,
      error: error instanceof Error ? error.message : 'Unable to read QuickBooks products.',
    };
  }
}

export async function getQuickBooksInvoiceReceivables(
  invoiceIds: string[],
  options: { includePaymentDates?: boolean } = {},
): Promise<QuickBooksInvoiceReceivablesResult> {
  const uniqueIds = [...new Set(invoiceIds.map(cleanText).filter(Boolean))];
  if (!uniqueIds.length) return { error: null, invoices: [], missingIds: [] };

  try {
    const connection = await getAuthorizedConnection();
    const invoices: QuickBooksInvoiceReceivable[] = [];
    const paidInvoiceRecords = new Map<string, any>();
    const foundIds = new Set<string>();
    const today = quickBooksDate();

    for (let index = 0; index < uniqueIds.length; index += 30) {
      const chunk = uniqueIds.slice(index, index + 30);
      const idList = chunk.map((id) => `'${escapeQueryString(id)}'`).join(',');
      const result = await quickBooksQuery(connection, `SELECT * FROM Invoice WHERE Id IN (${idList}) MAXRESULTS ${chunk.length}`);
      for (const invoice of quickBooksQueryInvoices(result)) {
        const receivable = normalizeQuickBooksInvoiceReceivable(invoice, today);
        if (receivable) {
          foundIds.add(receivable.id);
          if (options.includePaymentDates) {
            receivable.paidDate = null;
            if (receivable.status === 'paid' && receivable.amountCents > 0) paidInvoiceRecords.set(receivable.id, invoice);
          }
          invoices.push(receivable);
        }
      }
    }

    if (options.includePaymentDates) {
      const paymentIds = [...new Set([...paidInvoiceRecords.values()].flatMap(invoiceLinkedPaymentIds))];
      const paymentsById = new Map<string, any>();
      for (let index = 0; index < paymentIds.length; index += 30) {
        const chunk = paymentIds.slice(index, index + 30);
        const idList = chunk.map((id) => `'${escapeQueryString(id)}'`).join(',');
        const result = await quickBooksQuery(connection, `SELECT * FROM Payment WHERE Id IN (${idList}) MAXRESULTS ${chunk.length}`);
        const payments = result?.QueryResponse?.Payment;
        if (Array.isArray(payments)) {
          for (const payment of payments) paymentsById.set(cleanText(payment?.Id), payment);
        }
      }
      for (const invoice of invoices) {
        const record = paidInvoiceRecords.get(invoice.id);
        if (record) invoice.paidDate = quickBooksInvoicePaidDate(record, paymentsById);
      }
    }

    return {
      error: null,
      invoices,
      missingIds: uniqueIds.filter((id) => !foundIds.has(id)),
    };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : 'Unable to pull QuickBooks invoice balances.',
      invoices: [],
      missingIds: [],
    };
  }
}

export async function getQuickBooksActiveCustomers(limit = 1000): Promise<QuickBooksCustomersResult> {
  try {
    const startedAt = Date.now();
    const connection = await getAuthorizedConnection();
    const customers: QuickBooksCustomerRecord[] = [];
    let startPosition = 1;

    while (customers.length < limit) {
      const remainingBudgetMs = QUICKBOOKS_CUSTOMER_LIST_BUDGET_MS - (Date.now() - startedAt);
      if (remainingBudgetMs <= 0) {
        return {
          customers,
          error: `QuickBooks customer list timed out after ${Math.ceil(QUICKBOOKS_CUSTOMER_LIST_BUDGET_MS / 1000)} seconds. Try again in a moment.`,
          truncated: true,
        };
      }

      const pageSize = Math.min(100, limit - customers.length);
      let result;
      try {
        result = await quickBooksQuery(
          connection,
          `SELECT * FROM Customer WHERE Active = true STARTPOSITION ${startPosition} MAXRESULTS ${pageSize}`,
          {
            operation: 'customer_list',
            timeoutMs: Math.max(1, Math.min(QUICKBOOKS_READ_TIMEOUT_MS, remainingBudgetMs)),
          }
        );
      } catch (error) {
        return {
          customers,
          error: error instanceof Error ? error.message : 'Unable to pull QuickBooks customers.',
          truncated: true,
        };
      }
      const pageCustomers = quickBooksQueryCustomers(result)
        .map(normalizeQuickBooksCustomer)
        .filter((customer): customer is QuickBooksCustomerRecord => Boolean(customer));
      customers.push(...pageCustomers);
      if (pageCustomers.length < pageSize) {
        return { customers, error: null, truncated: false };
      }
      startPosition += pageSize;
    }

    return { customers, error: null, truncated: true };
  } catch (error) {
    return {
      customers: [],
      error: error instanceof Error ? error.message : 'Unable to pull QuickBooks customers.',
      truncated: false,
    };
  }
}

export async function linkPortalCenterToQuickBooksCustomer({
  centerId,
  customerId,
  mappingNote,
}: {
  centerId: string;
  customerId: string;
  mappingNote?: string | null;
}) {
  const connection = await getAuthorizedConnection();
  const result = await quickBooksQuery(connection, `SELECT * FROM Customer WHERE Id = '${escapeQueryString(customerId)}'`);
  const customer = quickBooksQueryCustomers(result)
    .map(normalizeQuickBooksCustomer)
    .find((row): row is QuickBooksCustomerRecord => Boolean(row));
  if (!customer) throw new Error('That QuickBooks customer was not found.');

  const supabase = getSupabaseAdmin();
  const { data: center, error: centerError } = await supabase
    .from('centers')
    .select('invoice_recipients_configured_at')
    .eq('id', centerId)
    .single();
  if (centerError || !center) throw new Error(centerError?.message || 'Portal center not found.');
  const { error } = await supabase
    .from('centers')
    .update({
      ...centerUpdateFromQuickBooksCustomer(customer, hasConfiguredInvoiceRecipients(center)),
      quickbooks_mapping_note: cleanText(mappingNote) || null,
    })
    .eq('id', centerId);
  if (error) throw new Error(`Unable to save QuickBooks customer mapping: ${error.message}`);
  return customer;
}

export async function createQuickBooksCustomerFromPortalCenter(centerId: string) {
  const supabase = getSupabaseAdmin();
  try {
    const connection = await getAuthorizedConnection();
    const { data: center, error: centerError } = await supabase
      .from('centers')
      .select('id,name,is_active,legal_name,billing_email,invoice_recipients_configured_at,billing_phone,billing_address1,billing_address2,billing_city,billing_state,billing_zip,quickbooks_customer_id,center_locations(name,address1,address2,city,state,zip,is_active)')
      .eq('id', centerId)
      .single();
    if (centerError || !center) throw new Error(centerError?.message || 'Portal center not found.');
    if (hasConfiguredInvoiceRecipients(center)) parseBillingEmail(center.billing_email);
    if ((center as QuickBooksPortalCenterWithLocations).quickbooks_customer_id) {
      const existing = await quickBooksRequest(connection, `/customer/${encodeURIComponent(center.quickbooks_customer_id!)}`);
      const customer = normalizeQuickBooksCustomer(existing?.Customer);
      if (!customer || !customer.active) throw new Error('The linked QuickBooks customer is inactive or unavailable. Review its mapping before retrying.');
      return customer;
    }

    let contactEmails: string[] = [];
    if (!hasConfiguredInvoiceRecipients(center) && !splitEmailAddresses(center.billing_email).length) {
      const { data: contacts, error: contactsError } = await supabase
        .from('profiles')
        .select('email')
        .eq('center_id', centerId)
        .eq('is_admin', false)
        .eq('is_active', true)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true });
      if (contactsError) throw new Error(`Unable to read customer contact emails: ${contactsError.message}`);
      contactEmails = (contacts ?? []).map((contact) => cleanText(contact.email)).filter(Boolean);
    }
    const payload = buildQuickBooksCustomerPayloadFromCenter(center as QuickBooksPortalCenterWithLocations, contactEmails);
    if (!payload.PrimaryEmailAddr) {
      throw new Error('Add a billing email or an active customer login email before pushing this customer to QuickBooks.');
    }
    const created = await quickBooksRequest(connection, `/customer?requestid=${encodeURIComponent(`center-${centerId}`)}`, {
      body: JSON.stringify(payload),
      method: 'POST',
    });
    if (!created?.Customer?.Id) throw new Error('QuickBooks did not return a customer ID.');
    // A replayed creation response may predate a deactivation or contact edit.
    const current = await quickBooksRequest(connection, `/customer/${encodeURIComponent(String(created.Customer.Id))}`);
    const customer = normalizeQuickBooksCustomer(current?.Customer);
    if (!customer || !customer.active) throw new Error('The QuickBooks customer is inactive or unavailable. Reactivate it or link an active customer in QuickBooks settings.');

    const { error: updateError } = await supabase
      .from('centers')
      .update({
        ...centerUpdateFromQuickBooksCustomer(customer, hasConfiguredInvoiceRecipients(center)),
        quickbooks_mapping_note: 'Created from portal center',
      })
      .eq('id', centerId);
    if (updateError) throw new Error(`QuickBooks customer was created, but the portal mapping could not be saved: ${updateError.message}`);
    return customer;
  } catch (error) {
    await recordQuickBooksCreationFailure('centers', centerId, error);
    throw error;
  }
}

export async function clearPortalCenterQuickBooksCustomer(centerId: string) {
  const supabase = getSupabaseAdmin();
  const { data: center, error: centerError } = await supabase
    .from('centers')
    .select('invoice_recipients_configured_at')
    .eq('id', centerId)
    .single();
  if (centerError || !center) throw new Error(centerError?.message || 'Portal center not found.');
  const { error } = await supabase
    .from('centers')
    .update({
      billing_address1: null,
      billing_address2: null,
      billing_city: null,
      ...(hasConfiguredInvoiceRecipients(center) ? {} : { billing_email: null }),
      billing_phone: null,
      billing_state: null,
      billing_zip: null,
      legal_name: null,
      quickbooks_company_name: null,
      quickbooks_customer_id: null,
      quickbooks_display_name: null,
      quickbooks_fully_qualified_name: null,
      quickbooks_mapping_note: null,
      quickbooks_sync_error: null,
      quickbooks_sync_status: 'unmapped',
      quickbooks_synced_at: null,
    })
    .eq('id', centerId);
  if (error) throw new Error(`Unable to clear QuickBooks customer mapping: ${error.message}`);
}

export async function getQuickBooksActiveItems(limit = 500): Promise<QuickBooksCatalogItemsResult> {
  try {
    const connection = await getAuthorizedConnection();
    const items: QuickBooksCatalogItem[] = [];
    let startPosition = 1;

    while (items.length < limit) {
      const pageSize = Math.min(100, limit - items.length);
      const result = await quickBooksQuery(
        connection,
        `SELECT * FROM Item WHERE Active = true STARTPOSITION ${startPosition} MAXRESULTS ${pageSize}`
      );
      const pageItems = quickBooksQueryItems(result)
        .map(normalizeQuickBooksCatalogItem)
        .filter((item): item is QuickBooksCatalogItem => Boolean(item));
      items.push(...pageItems);
      if (pageItems.length < pageSize) {
        return { error: null, items, truncated: false };
      }
      startPosition += pageSize;
    }

    return { error: null, items, truncated: true };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : 'Unable to pull QuickBooks products.',
      items: [],
      truncated: false,
    };
  }
}

export async function resetQuickBooksProductsFromPortal(products: QuickBooksPortalProduct[]): Promise<QuickBooksProductResetResult> {
  const activePortalProducts = products
    .filter((product) => product.active !== false)
    .map((product) => ({
      ...product,
      name: quickBooksItemName(product.name),
    }));
  if (!activePortalProducts.length) {
    throw new Error('No active portal products were found to sync.');
  }

  const connection = await getAuthorizedConnection();
  const incomeAccountRef = await resolveProductIncomeAccount(connection);
  const supabase = getSupabaseAdmin();
  const archivedAt = new Date();
  const existingItemsResult = await getQuickBooksActiveItems(5000);
  if (existingItemsResult.error) throw new Error(existingItemsResult.error);
  if (existingItemsResult.truncated) {
    throw new Error('QuickBooks has more than 5,000 active items. Narrow the cleanup before running the product reset.');
  }

  const itemsToArchive = existingItemsResult.items.filter((item) => item.type !== 'Category');
  const archiveErrors: string[] = [];
  let inactivatedCount = 0;
  for (const item of itemsToArchive) {
    try {
      await archiveQuickBooksItem(connection, item, archivedAt);
      inactivatedCount += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown QuickBooks archive error.';
      archiveErrors.push(`Unable to inactivate QuickBooks item "${item.name}" (${item.id}): ${message}`);
    }
  }

  await supabase
    .from('products')
    .update({
      quickbooks_item_id: null,
      quickbooks_item_name: null,
      quickbooks_item_type: null,
      quickbooks_sync_error: null,
      quickbooks_sync_status: 'unmapped',
      quickbooks_synced_at: null,
    })
    .not('quickbooks_item_id', 'is', null);

  let createdCount = 0;
  let productErrorCount = 0;
  const syncedAt = new Date().toISOString();
  for (const product of activePortalProducts) {
    try {
      const item = await createQuickBooksProductItem(connection, product, incomeAccountRef);
      const { error } = await supabase
        .from('products')
        .update({
          quickbooks_item_id: item.id,
          quickbooks_item_name: item.name,
          quickbooks_item_type: item.type,
          quickbooks_sync_error: null,
          quickbooks_sync_status: 'created',
          quickbooks_synced_at: syncedAt,
        })
        .eq('id', product.id);
      if (error) throw error;
      createdCount += 1;
    } catch (error) {
      productErrorCount += 1;
      await supabase
        .from('products')
        .update({
          quickbooks_item_id: null,
          quickbooks_item_name: null,
          quickbooks_item_type: null,
          quickbooks_sync_error: error instanceof Error ? error.message : 'Unable to create QuickBooks item.',
          quickbooks_sync_status: 'sync_error',
          quickbooks_synced_at: syncedAt,
        })
        .eq('id', product.id);
    }
  }

  await supabase
    .from('products')
    .update({
      quickbooks_item_id: null,
      quickbooks_item_name: null,
      quickbooks_item_type: null,
      quickbooks_sync_error: null,
      quickbooks_sync_status: 'ignored',
      quickbooks_synced_at: syncedAt,
    })
    .eq('active', false);

  return {
    archiveErrorCount: archiveErrors.length,
    archiveErrors: archiveErrors.slice(0, 10),
    createdCount,
    inactivatedCount,
    productErrorCount,
  };
}
