import { createPagePerformance } from '@/lib/page-performance';
import { PagePerformanceMarker } from '@/components/page-performance';
import DetailRowLimitNotice from '@/components/report-detail-pagination';
import { fetchAllPages, fetchAllByIds } from '@/lib/supabase/pagination';
import { loadRecentOrderPurchaserNames, loadReportCommerce } from '@/lib/admin-report-commerce';
import { loadReportSalesReps } from '@/lib/admin-report-lookups';
import { createReportDataCache } from '@/lib/admin-report-cache';
import { loadReportProductionRuns } from '@/lib/admin-report-preload';
import { RECENT_ORDER_GPM_PAGE_SIZE, recentOrderGpmPageOptions } from '@/lib/recent-order-gpm-page';
import { AdminNavigationForm, AdminNavigationLink, AdminNavigationRetry, AdminNavigationSubmit } from '@/components/admin-navigation';
import { refreshReportData } from './actions';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import PendingSubmitButton from '@/components/pending-submit-button';
import ReportDateRangeFields from '@/components/report-date-range-fields';
import { loadDeferredPayAccounting } from '@/lib/deferred-pay-accounting-data';
import { getSalesScopedCenterIdsForAdmin, scopeCenterRelatedQueryForAdmin, scopeCentersForAdmin } from '@/lib/admin-center-scope';
import { adminCanView, requireAdminSectionView } from '@/lib/admin-permissions';
import { dataNeedsForReport, type AdminReportId } from '@/lib/admin-report-data-needs';
import {
  ADMIN_QUERY_ROW_LIMIT,
  limitReportDetailRows,
  REPORT_DETAIL_ROW_LIMIT,
} from '@/lib/admin-query-limits';
import {
  AI_BUSINESS_QA_PROMPT_VERSION,
  AI_BUSINESS_OVERVIEW_DEFAULT_MODEL,
  AI_BUSINESS_OVERVIEW_PROMPT_VERSION,
  buildBusinessHealthSnapshot,
  generateAiBusinessQaAnswer,
  generateAiBusinessOverviewMarkdown,
  type AiBusinessQaHistoryItem,
  type BusinessHealthSnapshot,
} from '@/lib/ai-business-overview';
import {
  buildGrossProfitSimulator,
  type GrossProfitSimulatorDashboard,
  type GrossProfitSimulatorInputRow,
  type GrossProfitSimulatorLaborRow,
  type GrossProfitSimulatorProductRow,
} from '@/lib/gross-profit-simulator';
import {
  buildLaborPaidGpmSummary,
  type LaborPaidGpmAllocationRow,
  type LaborPaidGpmSalaryPaymentRow,
  type LaborPaidGpmTimeEntryRow,
} from '@/lib/labor-paid-gpm-reporting';
import { payrollOvertimeContextRange } from '@/lib/payroll-wages';
import {
  buildBaselineRanges,
  buildProfitabilityDashboard,
  buildRecentOrderGpmRows,
  type ProfitabilityOrderItemRow,
  type ProfitabilityOrderRow,
  type RecentOrderGpmRow,
} from '@/lib/profitability-reporting';
import {
  centralDateInput,
  emptyProspectingReportAggregate,
  formatRatePercent,
  formatRateWithRatio,
  normalizeProspectingReportAggregate,
  rate,
  type AuthorizedProspectingReportScope,
  type ProspectingReportAggregate,
} from '@/lib/prospecting-reporting';
import {
  addDays,
  buildReportingDashboard,
  defaultRangeForMonth,
  formatDateInput,
  formatMonthInput,
  parseDateInput,
  parseMonthInput,
  startOfDay,
  startOfMonth,
  type CustomerSalesRow,
  type CustomerStatus,
  type InventoryPlanningRow,
  type MetricComparisonRow,
  type ProductSalesRow,
  type ReorderRiskLevel,
  type ReorderRiskRow,
  type ReportingCenterRow,
  type ReportingInventoryItemRow,
  type ReportingInventoryLotRow,
  type ReportingInventoryMovementRow,
  type ReportingOrderItemRow,
  type ReportingOrderRow,
  type ReportingProductRow,
  type ReportingReorderSettingRow,
} from '@/lib/reporting';
import { stageLabel, type ProspectingStage } from '@/lib/prospecting';
import { filterProspectingSalesRepProfiles } from '@/lib/prospecting-sales-reps';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { logServerTiming } from '@/lib/server-performance';
import { convertInventoryQuantity } from '@/lib/inventory';
import { formatAppDateTime, usd } from '@/lib/utils';

const ROW_LIMIT = 12;
const AI_QA_ACTIVE_KEEP_COUNT = 25;
const AI_QA_HISTORY_CONTEXT_LIMIT = 8;
const AI_QA_MAX_QUESTION_LENGTH = 2000;
const AI_QA_PAGE_SIZE = 8;
const REPORTS = [
  { id: 'overview', label: 'Profitability Overview' },
  { id: 'centers', label: 'Center Profitability' },
  { id: 'items', label: 'Item Profitability' },
  { id: 'margin', label: 'Margin Health' },
  { id: 'recent_order_gpm', label: 'Recent Order GPM' },
  { id: 'labor_paid_gpm', label: 'Payroll Labor GPM' },
  { id: 'ai_qa', label: 'AI Q/A About Business' },
  { id: 'ai_overview', label: 'AI Overview' },
  { id: 'simulator', label: 'Gross Profit Simulator' },
  { id: 'production', label: 'Production & COGS' },
  { id: 'inventory', label: 'Inventory Value & Expenses' },
  { id: 'inventory_adjustments', label: 'Inventory Adjustments' },
  { id: 'sales', label: 'Sales & Customers' },
  { id: 'sample_spend', label: 'Sample Spend' },
  { id: 'prospecting', label: 'Prospecting' },
] as const;

type ReportId = AdminReportId;
type SimulatorTab = 'labor' | 'raw' | 'supplies';
type LaborDifferenceTrendInterval = 'day' | 'week' | 'month';

type LaborDifferenceTrendPoint = {
  actualLaborPaidCents: number;
  endExclusive: Date;
  id: string;
  label: string;
  laborDifferenceCents: number;
  productionRunLaborCogsCents: number;
  shippedLaborCogsCents: number;
  start: Date;
};

type AiBusinessReportRow = {
  as_of_date: string;
  generated_at: string;
  generated_by: string | null;
  id: string;
  input_summary_json: BusinessHealthSnapshot | Record<string, unknown> | null;
  model: string;
  prompt_version: string;
  profiles?: AdminRow | AdminRow[] | null;
  report_markdown: string;
};

type AiBusinessQaRow = {
  answer_markdown: string;
  archived_at: string | null;
  as_of_date: string;
  generated_at: string;
  generated_by: string | null;
  id: string;
  model: string;
  profiles?: AdminRow | AdminRow[] | null;
  prompt_version: string;
  question: string;
};

type InventoryAdjustmentInventoryItemRow = {
  base_unit: string | null;
  id: string;
  item_type: string | null;
  name: string | null;
  sku: string | null;
};

type InventoryAdjustmentRow = {
  adjusted_at: string | null;
  adjustment_type: string | null;
  created_at: string | null;
  id: string;
  inventory_item_id: string;
  inventory_items?: InventoryAdjustmentInventoryItemRow | InventoryAdjustmentInventoryItemRow[] | null;
  notes: string | null;
  quantity_change: number | string;
  unit: string | null;
  unit_cost_cents: number | string | null;
};

type InventoryAdjustmentCategoryRow = {
  addedCents: number;
  adjustmentCount: number;
  itemCount: number;
  label: string;
  netCents: number;
  removedCents: number;
  type: string;
};

type InventoryAdjustmentItemRow = {
  addedCents: number;
  addedQuantity: number;
  adjustmentCount: number;
  itemName: string;
  itemType: string;
  itemTypeLabel: string;
  netCents: number;
  netQuantity: number;
  removedCents: number;
  removedQuantity: number;
  topReasons: string;
  unit: string;
};

type InventoryAdjustmentDetailRow = {
  amountCents: number;
  itemName: string;
  itemTypeLabel: string;
  notes: string | null;
  quantityChange: number;
  reason: string;
  recordedAt: Date | null;
  unit: string;
  unitCostCents: number;
};

type InventoryAdjustmentReport = {
  categoryRows: InventoryAdjustmentCategoryRow[];
  detailRows: InventoryAdjustmentDetailRow[];
  itemRows: InventoryAdjustmentItemRow[];
  summary: {
    addedCents: number;
    adjustmentCount: number;
    averageAbsCents: number;
    netCents: number;
    removedCents: number;
    touchedItemCount: number;
  };
};

type SampleBoxRunReportRow = {
  center_id: string | null;
  cogs_estimated: boolean | null;
  fixed_misc_cents: number | string | null;
  fixed_shipping_cents: number | string | null;
  inventory_cogs_cents: number | string | null;
  product_cogs_cents: number | string | null;
  quantity_boxes: number | string;
  sales_profile_id: string | null;
  total_cogs_cents: number | string | null;
};

type SampleBoxSpendSummary = {
  boxes: number;
  estimatedCount: number;
  fixedCents: number;
  inventoryCents: number;
  productCents: number;
  runCount: number;
  totalCents: number;
};

type SampleOrderReportRow = {
  id: string;
  shipped_at: string | null;
  shipping_cost_cents: number | string | null;
  status: string | null;
};

type SampleOrderItemReportRow = {
  cogs_estimated?: boolean | null;
  cogs_product_cents?: number | string | null;
  cogs_shipping_cents?: number | string | null;
  cogs_snapshot_at?: string | null;
  cogs_total_cents?: number | string | null;
  order_id: string;
  product_id: string | null;
  qty: number | string;
};

type SampleProductReportRow = {
  id: string;
  name: string | null;
  sku: string | null;
};

type SampleProductionRunReportRow = {
  actual_labor_cost_cents: number | string | null;
  actual_unit_cost_cents: number | string | null;
  fixed_cost_cents: number | string | null;
  fixed_shipping_label_cost_cents: number | string | null;
  product_id: string;
  produced_at: string | null;
  quantity_produced: number | string | null;
  quantity_voided: number | string | null;
  status: string | null;
};

type SampleSpendOrderSummary = {
  boxes: number;
  estimatedLineCount: number;
  orderCount: number;
  productCogsCents: number;
  productionFixedCents: number;
  productionLaborCents: number;
  productionQuantity: number;
  productionRunCount: number;
  productionShippingLabelCents: number;
  productionValueCents: number;
  sampleProductCount: number;
  shippingCogsCents: number;
  snapshottedLineCount: number;
  totalCents: number;
};

function skippedReportQuery() {
  return Promise.resolve({ data: [] as any[], error: null });
}

type AdminRow = {
  email: string | null;
  full_name: string | null;
  id: string;
  is_active: boolean | null;
};

type ProfitabilityCenterRows = ReturnType<typeof buildProfitabilityDashboard>['centerRows'];
type ProfitabilityItemRows = ReturnType<typeof buildProfitabilityDashboard>['itemRows'];

type CoffeeSoldInventoryItemRow = {
  id: string;
  name: string | null;
  sku?: string | null;
  item_type?: string | null;
  base_unit?: string | null;
};

type CoffeeSoldRecipeComponentRow = {
  component_role?: string | null;
  inventory_item_id: string;
  inventory_items?: CoffeeSoldInventoryItemRow | CoffeeSoldInventoryItemRow[] | null;
  quantity: number | string | null;
  unit: string | null;
};

type CoffeeSoldRecipeRow = {
  output_qty: number | string | null;
  product_id: string;
  product_recipe_components?: CoffeeSoldRecipeComponentRow[] | null;
};

type CoffeeSoldByRawMaterialRow = {
  id: string;
  label: string;
  lineCount: number;
  poundsSold: number;
  productCount: number;
};

type CoffeeSoldByRawMaterialSummary = {
  rows: CoffeeSoldByRawMaterialRow[];
  totalPoundsSold: number;
  unweightedLineCount: number;
  weightedLineCount: number;
};

const RAW_COFFEE_BUCKETS = [
  { id: 'fourth_dimension_medium', label: '4th Dimension Medium' },
  { id: 'meeting_coffee_medium', label: 'Meeting Coffee Medium' },
  { id: 'meeting_coffee_dark', label: 'Meeting Coffee Dark' },
] as const;

function reportIsProfitability(reportId: ReportId) {
  return reportId !== 'sales' && reportId !== 'sample_spend' && reportId !== 'prospecting';
}

function paramsFromRecord(searchParams: Record<string, string | string[] | undefined> | undefined) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams ?? {})) {
    if (Array.isArray(value)) {
      value.forEach((entry) => params.append(key, entry));
    } else if (typeof value === 'string') {
      params.set(key, value);
    }
  }
  return params;
}

function stringParam(value: string | string[] | undefined) {
  return typeof value === 'string' ? value : '';
}

function adminLabel(admin: AdminRow | undefined) {
  return admin?.full_name || admin?.email || 'Unknown admin';
}

function reportParam(value: string | string[] | undefined): ReportId {
  return REPORTS.some((report) => report.id === value) ? value as ReportId : 'overview';
}

function todayCentralDate() {
  return parseDateInput(centralDateInput(new Date())) ?? startOfDay(new Date());
}

async function serverOpenAiApiKey() {
  if (process.env.OPENAI_API_KEY) return process.env.OPENAI_API_KEY;

  if (process.env.NODE_ENV !== 'production') {
    try {
      const { loadEnvConfig } = await import('@next/env');
      loadEnvConfig(process.cwd());
    } catch {
      // Keep the UI error friendly; do not expose local env loading details.
    }
  }

  return process.env.OPENAI_API_KEY;
}

function aiOverviewErrorMessage(code: string | string[] | undefined) {
  if (code === 'invalid_date') return 'Choose a valid as-of date that is not in the future.';
  if (code === 'missing_key') return 'AI report generation is not configured yet. Add the server-only OpenAI key and try again.';
  if (code === 'save_failed') return 'The AI report was generated, but it could not be saved. Please try again.';
  if (code === 'generation_failed') return 'The AI report could not be generated right now. Please try again in a few minutes.';
  return null;
}

function aiQaErrorMessage(code: string | string[] | undefined) {
  if (code === 'empty_question') return 'Ask a business question before generating an answer.';
  if (code === 'question_too_long') return `Keep the question under ${AI_QA_MAX_QUESTION_LENGTH.toLocaleString()} characters.`;
  if (code === 'invalid_date') return 'Choose a valid as-of date that is not in the future.';
  if (code === 'missing_key') return 'AI Q/A is not configured yet. Add the server-only OpenAI key and try again.';
  if (code === 'save_failed') return 'The answer was generated, but it could not be saved. Please try again.';
  if (code === 'generation_failed') return 'The answer could not be generated right now. Please try again in a few minutes.';
  return null;
}

function aiQaViewParam(value: string | string[] | undefined): 'active' | 'archive' {
  return value === 'archive' ? 'archive' : 'active';
}

function positivePageParam(value: string | string[] | undefined) {
  const parsed = typeof value === 'string' ? Number.parseInt(value, 10) : 1;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 1;
}

function aiQaHref({
  asOfDate,
  page = 1,
  view = 'active',
}: {
  asOfDate: Date;
  page?: number;
  view?: 'active' | 'archive';
}) {
  const params = new URLSearchParams();
  params.set('report', 'ai_qa');
  params.set('asOf', formatDateInput(asOfDate));
  params.set('qa_view', view);
  if (page > 1) params.set('qa_page', String(page));
  return `/admin/reports?${params.toString()}`;
}

function aiQaTimestamp(value: string) {
  return formatAppDateTime(value);
}

async function loadAiBusinessSnapshotForReports({
  asOfDate,
  currentAccess,
  supabase,
  today,
}: {
  asOfDate: Date;
  currentAccess: Awaited<ReturnType<typeof requireAdminSectionView>>;
  supabase: Awaited<ReturnType<typeof createClient>>;
  today: Date;
}) {
  const centerScope = await getSalesScopedCenterIdsForAdmin({
    current: currentAccess,
    selectedSalesProfileId: '',
    supabase,
  });
  const asOfDateInput = formatDateInput(asOfDate);
  const asOfEndExclusive = addDays(asOfDate, 1);
  const monthStart = startOfMonth(asOfDate);
  const orderHistoryStart = addDays(monthStart, -120);

  const scopedOrdersQuery = fetchAllPages((from, to) => scopeCenterRelatedQueryForAdmin(
    supabase
      .from('orders')
      .select('id,center_id,status,subtotal_cents,shipping_cost_cents,processing_fee_cents,donation_cogs_cents,created_at,shipped_at')
      .neq('order_kind', 'prospecting_sample')
      .or(`created_at.gte.${orderHistoryStart.toISOString()},shipped_at.gte.${orderHistoryStart.toISOString()}`)
      .lt('created_at', asOfEndExclusive.toISOString())
      .order('created_at', { ascending: false }).order('id').range(from, to),
    'center_id',
    centerScope
  ));
  const scopedCentersQuery = fetchAllPages((from, to) => scopeCentersForAdmin(
    supabase.from('centers').select('id,name,is_active,created_at').order('name', { ascending: true }).order('id').range(from, to),
    centerScope
  ));

  const ordersResult = await scopedOrdersQuery;
  if (ordersResult.error) throw new Error('snapshot_orders_failed');

  const orders = (ordersResult.data ?? []) as Array<ReportingOrderRow & ProfitabilityOrderRow>;
  const orderIds = orders.map((order) => order.id).filter(Boolean);
  const orderItemsQuery = orderIds.length
    ? fetchAllByIds(orderIds, (ids, from, to) => supabase
      .from('order_items')
      .select('id,order_id,product_id,product_name_snapshot,qty,unit_price_cents,line_total_cents,shipping_boxes_used,cogs_material_cents,cogs_labor_cents,cogs_fixed_cents,cogs_tape_cents,cogs_shipping_label_cents,cogs_branding_label_cents,cogs_fixed_other_cents,cogs_product_cents,cogs_shipping_cents,cogs_processing_fee_cents,cogs_donation_cents,cogs_total_cents,cogs_unit_cents,cogs_source,cogs_estimated,cogs_snapshot_at')
      .in('order_id', ids).order('id').range(from, to))
    : skippedReportQuery();

  const [
    orderItemsResult,
    centersResult,
    productsResult,
    inventoryItemsResult,
    inventoryLotsResult,
    reorderSettingsResult,
    productionRunsResult,
    productionRunInputsResult,
    shortageMovementsResult,
    nonInventoryExpensesResult,
    prospectingReportResult,
  ] = await Promise.all([
    orderItemsQuery,
    scopedCentersQuery,
    fetchAllPages((from, to) => supabase.from('products').select('id,name,sku,category,active').order('name', { ascending: true }).order('id').range(from, to)),
    fetchAllPages((from, to) => supabase.from('inventory_items').select('id,name,sku,item_type,base_unit,product_id,active').order('name', { ascending: true }).order('id').range(from, to)),
    fetchAllPages((from, to) => supabase
      .from('inventory_lots')
      .select('inventory_item_id,production_run_id,quantity_remaining,unit_cost_cents,received_at,created_at')
      .or('quantity_remaining.neq.0,unit_cost_cents.gt.0')
      .order('created_at', { ascending: false }).order('id').range(from, to)),
    fetchAllPages((from, to) => supabase.from('inventory_reorder_settings').select('inventory_item_id,reorder_point,target_stock,lead_time_days').order('inventory_item_id').range(from, to)),
    fetchAllPages((from, to) => supabase
      .from('production_runs')
      .select('id,product_id,quantity_produced,quantity_voided,status,estimated_unit_cost_cents,actual_unit_cost_cents,actual_labor_cost_cents,fixed_cost_cents,fixed_tape_cost_cents,fixed_shipping_label_cost_cents,fixed_branding_label_cost_cents,fixed_other_cost_cents,produced_at')
      .lt('produced_at', asOfEndExclusive.toISOString())
      .order('produced_at', { ascending: false }).order('id').range(from, to)),
    fetchAllPages((from, to) => supabase.from('production_run_inputs').select('production_run_id,quantity_expected,quantity_used,cost_cents').order('id').range(from, to)),
    fetchAllPages((from, to) => supabase
      .from('inventory_movements')
      .select('inventory_item_id,quantity_change,unit_cost_cents,created_at')
      .in('movement_type', ['shipment_consume', 'sample_box_consume'])
      .is('lot_id', null)
      .lt('created_at', asOfEndExclusive.toISOString()).order('id').range(from, to)),
    fetchAllPages((from, to) => supabase
      .from('non_inventory_expenses')
      .select('expense_type,amount_cents,spent_at')
      .gte('spent_at', monthStart.toISOString())
      .lt('spent_at', asOfEndExclusive.toISOString()).order('id').range(from, to)),
    getSupabaseAdmin().rpc('admin_prospecting_report_v1', {
      p_as_of_date: asOfDateInput,
      p_center_ids: centerScope,
      p_range_end_exclusive: formatDateInput(asOfEndExclusive),
      p_range_start: formatDateInput(monthStart),
      p_sales_profile_id: currentAccess.isOwner ? null : currentAccess.profile.id,
    }),
  ]);

  if (
    orderItemsResult.error
    || centersResult.error
    || productsResult.error
    || inventoryItemsResult.error
    || inventoryLotsResult.error
    || productionRunsResult.error
    || productionRunInputsResult.error
    || nonInventoryExpensesResult.error
    || shortageMovementsResult.error
    || reorderSettingsResult.error
    || prospectingReportResult.error
  ) {
    throw new Error('snapshot_sources_failed');
  }

  const snapshot = buildBusinessHealthSnapshot({
    asOfDate,
    centers: (centersResult.data ?? []) as ReportingCenterRow[],
    currentDate: today,
    inventoryItems: (inventoryItemsResult.data ?? []) as ReportingInventoryItemRow[],
    inventoryLots: (inventoryLotsResult.data ?? []) as ReportingInventoryLotRow[],
    nonInventoryExpenses: nonInventoryExpensesResult.error ? [] : (nonInventoryExpensesResult.data ?? []),
    orderItems: (orderItemsResult.data ?? []) as Array<ReportingOrderItemRow & ProfitabilityOrderItemRow>,
    orders,
    products: (productsResult.data ?? []) as ReportingProductRow[],
    productionRunInputs: productionRunInputsResult.error ? [] : (productionRunInputsResult.data ?? []),
    productionRuns: productionRunsResult.error ? [] : (productionRunsResult.data ?? []),
    prospectingAggregate: prospectingReportResult.error ? null : normalizeProspectingReportAggregate(prospectingReportResult.data),
    reorderSettings: reorderSettingsResult.error ? [] : (reorderSettingsResult.data ?? []) as ReportingReorderSettingRow[],
    shortageMovements: shortageMovementsResult.error ? [] : (shortageMovementsResult.data ?? []) as ReportingInventoryMovementRow[],
  });

  return { snapshot };
}

async function archiveOldAiBusinessQaRows(supabase: Awaited<ReturnType<typeof createClient>>) {
  const staleRowsResult = await supabase
    .from('admin_ai_business_qa')
    .select('id')
    .is('archived_at', null)
    .order('generated_at', { ascending: false })
    .range(AI_QA_ACTIVE_KEEP_COUNT, AI_QA_ACTIVE_KEEP_COUNT + ADMIN_QUERY_ROW_LIMIT - 1);
  const staleIds = (staleRowsResult.data ?? []).map((row: { id: string }) => row.id);
  if (!staleIds.length) return;

  await supabase
    .from('admin_ai_business_qa')
    .update({ archived_at: new Date().toISOString() })
    .in('id', staleIds)
    .is('archived_at', null);
}

async function askAiBusinessQuestion(formData: FormData) {
  'use server';

  const currentAccess = await requireAdminSectionView('reports');
  if (!adminCanView(currentAccess.access, 'reports_profitability')) {
    redirect('/admin/access-denied?section=reports_profitability');
  }

  const question = String(formData.get('question') ?? '').trim();
  if (!question) redirect('/admin/reports?report=ai_qa&qa_error=empty_question');
  if (question.length > AI_QA_MAX_QUESTION_LENGTH) redirect('/admin/reports?report=ai_qa&qa_error=question_too_long');

  const parsedAsOfDate = parseDateInput(String(formData.get('as_of_date') ?? ''));
  const today = todayCentralDate();
  if (!parsedAsOfDate || parsedAsOfDate > today) {
    redirect('/admin/reports?report=ai_qa&qa_error=invalid_date');
  }

  const asOfDate = startOfDay(parsedAsOfDate);
  const asOfDateInput = formatDateInput(asOfDate);
  const apiKey = await serverOpenAiApiKey();
  if (!apiKey) {
    redirect(`/admin/reports?report=ai_qa&asOf=${asOfDateInput}&qa_error=missing_key`);
  }

  const supabase = await createClient();
  let snapshot: BusinessHealthSnapshot;
  try {
    const loaded = await loadAiBusinessSnapshotForReports({
      asOfDate,
      currentAccess,
      supabase,
      today,
    });
    snapshot = loaded.snapshot;
  } catch {
    redirect(`/admin/reports?report=ai_qa&asOf=${asOfDateInput}&qa_error=generation_failed`);
  }

  const historyResult = await supabase
    .from('admin_ai_business_qa')
    .select('question,answer_markdown,generated_at')
    .order('generated_at', { ascending: false })
    .limit(AI_QA_HISTORY_CONTEXT_LIMIT);
  const history = (historyResult.data ?? []) as AiBusinessQaHistoryItem[];

  let markdown = '';
  let model = process.env.AI_QA_MODEL || AI_BUSINESS_OVERVIEW_DEFAULT_MODEL;
  try {
    const generated = await generateAiBusinessQaAnswer({
      apiKey,
      history,
      model,
      question,
      snapshot,
    });
    markdown = generated.markdown;
    model = generated.model;
  } catch {
    redirect(`/admin/reports?report=ai_qa&asOf=${asOfDateInput}&qa_error=generation_failed`);
  }

  const insertResult = await supabase.from('admin_ai_business_qa').insert({
    answer_markdown: markdown,
    as_of_date: asOfDateInput,
    generated_by: currentAccess.profile.id,
    input_summary_json: snapshot,
    model,
    prompt_version: AI_BUSINESS_QA_PROMPT_VERSION,
    question,
  });

  if (insertResult.error) {
    redirect(`/admin/reports?report=ai_qa&asOf=${asOfDateInput}&qa_error=save_failed`);
  }

  await archiveOldAiBusinessQaRows(supabase);
  redirect(`/admin/reports?report=ai_qa&asOf=${asOfDateInput}&qa_status=answered`);
}

async function generateAiOverviewReport(formData: FormData) {
  'use server';

  const currentAccess = await requireAdminSectionView('reports');
  if (!adminCanView(currentAccess.access, 'reports_profitability')) {
    redirect('/admin/access-denied?section=reports_profitability');
  }

  const parsedAsOfDate = parseDateInput(String(formData.get('as_of_date') ?? ''));
  const today = todayCentralDate();
  if (!parsedAsOfDate || parsedAsOfDate > today) {
    redirect('/admin/reports?report=ai_overview&ai_error=invalid_date');
  }

  const asOfDate = startOfDay(parsedAsOfDate);
  const asOfDateInput = formatDateInput(asOfDate);
  const apiKey = await serverOpenAiApiKey();
  if (!apiKey) {
    redirect(`/admin/reports?report=ai_overview&asOf=${asOfDateInput}&ai_error=missing_key`);
  }

  const supabase = await createClient();
  let snapshot: BusinessHealthSnapshot;
  try {
    ({ snapshot } = await loadAiBusinessSnapshotForReports({ asOfDate, currentAccess, supabase, today }));
  } catch {
    redirect(`/admin/reports?report=ai_overview&asOf=${asOfDateInput}&ai_error=generation_failed`);
  }

  let markdown = '';
  let model = process.env.AI_OVERVIEW_MODEL || AI_BUSINESS_OVERVIEW_DEFAULT_MODEL;
  try {
    const generated = await generateAiBusinessOverviewMarkdown({
      apiKey,
      model,
      snapshot,
    });
    markdown = generated.markdown;
    model = generated.model;
  } catch {
    redirect(`/admin/reports?report=ai_overview&asOf=${asOfDateInput}&ai_error=generation_failed`);
  }

  const insertResult = await supabase.from('admin_ai_business_reports').insert({
    as_of_date: asOfDateInput,
    generated_by: currentAccess.profile.id,
    input_summary_json: snapshot,
    model,
    prompt_version: AI_BUSINESS_OVERVIEW_PROMPT_VERSION,
    report_markdown: markdown,
  });

  if (insertResult.error) {
    redirect(`/admin/reports?report=ai_overview&asOf=${asOfDateInput}&ai_error=save_failed`);
  }

  redirect(`/admin/reports?report=ai_overview&asOf=${asOfDateInput}&ai_status=generated`);
}

function money(value: number) {
  return usd(Math.round(value));
}

function signedMoney(value: number) {
  if (value === 0) return '$0.00';
  return `${value > 0 ? '+' : '-'}${usd(Math.abs(Math.round(value)))}`;
}

function number(value: number, maximumFractionDigits = 0) {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits }).format(value);
}

function compactNumber(value: number) {
  return number(value, value % 1 === 0 ? 0 : 1);
}

function normalizeReportNumber(value: unknown) {
  const parsed = typeof value === 'number' ? value : Number.parseFloat(String(value ?? '0'));
  return Number.isFinite(parsed) ? parsed : 0;
}

function simulatorPercentParam(value: string | string[] | undefined) {
  const parsed = Number.parseFloat(stringParam(value));
  return Number.isFinite(parsed) ? parsed : 0;
}

function simulatorPricePerPoundParam(value: string | string[] | undefined) {
  const rawValue = stringParam(value).trim();
  if (!rawValue) return undefined;
  const parsed = Number.parseFloat(rawValue);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed * 100 : undefined;
}

function simulatorUnitCostOverrides(searchParams: Record<string, string | string[] | undefined> | undefined) {
  const overrides = new Map<string, number>();
  for (const [key, value] of Object.entries(searchParams ?? {})) {
    if (!key.startsWith('sim_item_')) continue;
    const rawValue = stringParam(value).trim();
    if (!rawValue) continue;
    const parsed = Number.parseFloat(rawValue);
    if (Number.isFinite(parsed) && parsed >= 0) {
      overrides.set(key.replace('sim_item_', ''), parsed * 100);
    }
  }
  return overrides;
}

function simulatorLaborOverrides(searchParams: Record<string, string | string[] | undefined> | undefined) {
  const laborMinutesOverrides = new Map<string, number>();
  const laborRateOverridesCents = new Map<string, number>();
  for (const [key, value] of Object.entries(searchParams ?? {})) {
    const rawValue = stringParam(value).trim();
    if (!rawValue) continue;
    const parsed = Number.parseFloat(rawValue);
    if (!Number.isFinite(parsed) || parsed < 0) continue;

    if (key.startsWith('sim_labor_minutes_')) {
      laborMinutesOverrides.set(key.replace('sim_labor_minutes_', ''), parsed);
    }
    if (key.startsWith('sim_labor_rate_')) {
      laborRateOverridesCents.set(key.replace('sim_labor_rate_', ''), parsed * 100);
    }
  }

  return { laborMinutesOverrides, laborRateOverridesCents };
}

function simulatorTabParam(value: string | string[] | undefined): SimulatorTab {
  const raw = stringParam(value);
  if (raw === 'raw' || raw === 'supplies') return raw;
  return 'labor';
}

function unitCostInputValue(overrides: Map<string, number>, itemId: string) {
  const override = overrides.get(itemId);
  return typeof override === 'number' && Number.isFinite(override) ? String(Number((override / 100).toFixed(4))) : '';
}

function laborMinutesInputValue(overrides: Map<string, number>, productId: string) {
  const override = overrides.get(productId);
  return typeof override === 'number' && Number.isFinite(override) ? String(Number(override.toFixed(4))) : '';
}

function laborRateInputValue(overrides: Map<string, number>, productId: string) {
  const override = overrides.get(productId);
  return typeof override === 'number' && Number.isFinite(override) ? String(Number((override / 100).toFixed(4))) : '';
}

function pricePerPoundInputValue(value: number | undefined) {
  return typeof value === 'number' && Number.isFinite(value) ? String(Number((value / 100).toFixed(4))) : '';
}

function PercentInput({ defaultValue, name }: { defaultValue: number; name: string }) {
  return (
    <div className="relative">
      <input
        className="input pr-12 text-right [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        name={name}
        type="number"
        step="0.01"
        defaultValue={String(defaultValue)}
      />
      <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-slate-500">%</span>
    </div>
  );
}

function unitMoney(value: number) {
  return `$${(Math.max(0, value) / 100).toFixed(4)}`;
}

function quantity(value: number) {
  return number(value, value % 1 === 0 ? 0 : 1);
}

function pounds(value: number) {
  return number(value, value % 1 === 0 ? 0 : 2);
}

function percent(value: number) {
  return `${value > 0 ? '+' : ''}${new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(value)}%`;
}

function prospectingStageTone(stage: ProspectingStage) {
  const classes: Record<ProspectingStage, string> = {
    converted: 'bg-emerald-50 text-emerald-800 ring-emerald-100',
    follow_up: 'bg-amber-50 text-amber-800 ring-amber-100',
    interested: 'bg-teal-50 text-teal-800 ring-teal-100',
    lost: 'bg-rose-50 text-rose-800 ring-rose-100',
    new: 'bg-slate-100 text-slate-700 ring-slate-200',
    not_a_fit: 'bg-zinc-100 text-zinc-700 ring-zinc-200',
    recycle_try_later: 'bg-sky-50 text-sky-800 ring-sky-100',
    sample_requested: 'bg-indigo-50 text-indigo-800 ring-indigo-100',
    working: 'bg-blue-50 text-blue-800 ring-blue-100',
  };
  return classes[stage];
}

function relatedOne<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

function inventoryAdjustmentTypeLabel(value: string | null | undefined) {
  if (value === 'raw_coffee') return 'Raw Coffee';
  if (value === 'material_supply' || value === 'supply') return 'Materials & Supplies';
  if (value === 'finished_good') return 'Finished Goods';
  return value ? value.replaceAll('_', ' ') : 'Inventory Item';
}

function inventoryAdjustmentReasonLabel(value: string | null | undefined) {
  const labels: Record<string, string> = {
    count_correction: 'Count Correction',
    damaged: 'Damaged',
    expired: 'Expired',
    lost: 'Lost',
    other: 'Other',
    sample: 'Sample',
    starting_count: 'Starting Count',
  };
  return value ? labels[value] ?? value.replaceAll('_', ' ') : 'Adjustment';
}

function inventoryAdjustmentItemName(item: InventoryAdjustmentInventoryItemRow | null, fallbackId: string) {
  if (!item) return `Unknown item (${fallbackId.slice(0, 8)})`;
  return item.sku ? `${item.name || 'Inventory item'} (${item.sku})` : item.name || 'Inventory item';
}

function buildInventoryAdjustmentReport(rows: InventoryAdjustmentRow[]): InventoryAdjustmentReport {
  const categoryGroups = new Map<string, InventoryAdjustmentCategoryRow & { itemIds: Set<string> }>();
  const itemGroups = new Map<string, InventoryAdjustmentItemRow & { reasonCounts: Map<string, number> }>();
  const detailRows: InventoryAdjustmentDetailRow[] = [];
  const touchedItemIds = new Set<string>();
  let addedCents = 0;
  let removedCents = 0;

  for (const row of rows) {
    const item = relatedOne(row.inventory_items);
    const itemType = item?.item_type === 'supply' ? 'material_supply' : item?.item_type || 'unknown';
    const itemTypeLabel = inventoryAdjustmentTypeLabel(itemType);
    const itemName = inventoryAdjustmentItemName(item, row.inventory_item_id);
    const quantityChange = normalizeReportNumber(row.quantity_change);
    const unitCostCents = normalizeReportNumber(row.unit_cost_cents);
    const amountCents = quantityChange * unitCostCents;
    const absAmountCents = Math.abs(amountCents);
    const reason = inventoryAdjustmentReasonLabel(row.adjustment_type);
    const unit = row.unit || item?.base_unit || '';
    const recordedAt = reportDate(row.adjusted_at) ?? reportDate(row.created_at);

    touchedItemIds.add(row.inventory_item_id);
    if (amountCents >= 0) addedCents += absAmountCents;
    else removedCents += absAmountCents;

    const category = categoryGroups.get(itemType) ?? {
      addedCents: 0,
      adjustmentCount: 0,
      itemCount: 0,
      itemIds: new Set<string>(),
      label: itemTypeLabel,
      netCents: 0,
      removedCents: 0,
      type: itemType,
    };
    category.adjustmentCount += 1;
    category.itemIds.add(row.inventory_item_id);
    category.itemCount = category.itemIds.size;
    category.netCents += amountCents;
    if (amountCents >= 0) category.addedCents += absAmountCents;
    else category.removedCents += absAmountCents;
    categoryGroups.set(itemType, category);

    const itemGroup = itemGroups.get(row.inventory_item_id) ?? {
      addedCents: 0,
      addedQuantity: 0,
      adjustmentCount: 0,
      itemName,
      itemType,
      itemTypeLabel,
      netCents: 0,
      netQuantity: 0,
      reasonCounts: new Map<string, number>(),
      removedCents: 0,
      removedQuantity: 0,
      topReasons: '',
      unit,
    };
    itemGroup.adjustmentCount += 1;
    itemGroup.netCents += amountCents;
    itemGroup.netQuantity += quantityChange;
    itemGroup.reasonCounts.set(reason, (itemGroup.reasonCounts.get(reason) ?? 0) + 1);
    if (quantityChange >= 0) {
      itemGroup.addedQuantity += quantityChange;
      itemGroup.addedCents += absAmountCents;
    } else {
      itemGroup.removedQuantity += Math.abs(quantityChange);
      itemGroup.removedCents += absAmountCents;
    }
    itemGroups.set(row.inventory_item_id, itemGroup);

    detailRows.push({
      amountCents,
      itemName,
      itemTypeLabel,
      notes: row.notes,
      quantityChange,
      reason,
      recordedAt,
      unit,
      unitCostCents,
    });
  }

  const itemRows = [...itemGroups.values()]
    .map(({ reasonCounts, ...row }) => ({
      ...row,
      topReasons: [...reasonCounts.entries()]
        .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
        .slice(0, 3)
        .map(([reason, count]) => `${reason} (${number(count)})`)
        .join(', '),
    }))
    .sort((left, right) => Math.abs(right.netCents) - Math.abs(left.netCents) || left.itemName.localeCompare(right.itemName));

  const categoryRows = [...categoryGroups.values()]
    .map(({ itemIds, ...row }) => row)
    .sort((left, right) => Math.abs(right.netCents) - Math.abs(left.netCents) || left.label.localeCompare(right.label));

  detailRows.sort((left, right) => (right.recordedAt?.getTime() ?? 0) - (left.recordedAt?.getTime() ?? 0));

  return {
    categoryRows,
    detailRows,
    itemRows,
    summary: {
      addedCents,
      adjustmentCount: rows.length,
      averageAbsCents: rows.length ? (addedCents + removedCents) / rows.length : 0,
      netCents: addedCents - removedCents,
      removedCents,
      touchedItemCount: touchedItemIds.size,
    },
  };
}

const UNKNOWN_REP_ID = '__unknown_rep__';
const UNASSIGNED_REP_ID = '__unassigned_rep__';

function reportDate(value: string | null | undefined) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function rawCoffeeBucketForItem(item: CoffeeSoldInventoryItemRow | null) {
  const sku = item?.sku?.toUpperCase() ?? '';
  const name = item?.name?.toLowerCase() ?? '';
  if (sku === 'RAW-COF-FD-MED' || ((name.includes('fourth dimension') || name.includes('4th dimension')) && name.includes('medium'))) {
    return RAW_COFFEE_BUCKETS[0];
  }
  if (sku === 'RAW-COF-MTC-MED' || (name.includes('meeting coffee') && name.includes('medium'))) {
    return RAW_COFFEE_BUCKETS[1];
  }
  if (sku === 'RAW-COF-MTC-DRK' || (name.includes('meeting coffee') && name.includes('dark'))) {
    return RAW_COFFEE_BUCKETS[2];
  }
  const fallbackLabel = item?.name?.replace(/^Raw Coffee\s*-\s*/i, '').trim() || 'Other Raw Coffee';
  return { id: `other_${item?.id ?? fallbackLabel.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`, label: fallbackLabel };
}

function recipeRawCoffeePoundsByBucket(recipe: CoffeeSoldRecipeRow | undefined) {
  if (!recipe) return [];
  const outputQty = normalizeReportNumber(recipe.output_qty) || 1;
  const rows: Array<{ bucket: { id: string; label: string }; poundsPerUnit: number }> = [];

  for (const component of recipe.product_recipe_components ?? []) {
    const inventoryItem = relatedOne(component.inventory_items);
    const itemType = inventoryItem?.item_type === 'supply' ? 'material_supply' : inventoryItem?.item_type;
    const isRawCoffee = component.component_role === 'raw_coffee' || itemType === 'raw_coffee';
    if (!isRawCoffee) continue;

    try {
      const rawCoffeePounds = convertInventoryQuantity(normalizeReportNumber(component.quantity), component.unit ?? 'lb', 'lb');
      if (rawCoffeePounds > 0 && outputQty > 0) {
        rows.push({
          bucket: rawCoffeeBucketForItem(inventoryItem),
          poundsPerUnit: rawCoffeePounds / outputQty,
        });
      }
    } catch {
      // Keep report rendering resilient if an old recipe has an unsupported unit.
    }
  }

  return rows;
}

function buildCoffeeSoldByRawMaterialSummary({
  centerId,
  orderItems,
  orders,
  productId,
  rangeEndExclusive,
  rangeStart,
  recipes,
}: {
  centerId?: string;
  orderItems: ProfitabilityOrderItemRow[];
  orders: ProfitabilityOrderRow[];
  productId?: string;
  rangeEndExclusive: Date;
  rangeStart: Date;
  recipes: CoffeeSoldRecipeRow[];
}): CoffeeSoldByRawMaterialSummary {
  const itemsByOrderId = new Map<string, ProfitabilityOrderItemRow[]>();
  for (const item of orderItems) {
    const rows = itemsByOrderId.get(item.order_id) ?? [];
    rows.push(item);
    itemsByOrderId.set(item.order_id, rows);
  }

  const recipeByProductId = new Map(recipes.map((recipe) => [recipe.product_id, recipe]));
  const rowsByBucket = new Map<string, CoffeeSoldByRawMaterialRow & { productIds: Set<string> }>();
  for (const bucket of RAW_COFFEE_BUCKETS) {
    rowsByBucket.set(bucket.id, { ...bucket, lineCount: 0, poundsSold: 0, productCount: 0, productIds: new Set<string>() });
  }

  let unweightedLineCount = 0;
  let weightedLineCount = 0;

  for (const order of orders) {
    if (order.status !== 'Shipped') continue;
    const orderDate = reportDate(order.shipped_at) ?? reportDate(order.created_at);
    if (!orderDate || orderDate < rangeStart || orderDate >= rangeEndExclusive) continue;
    if (centerId && order.center_id !== centerId) continue;

    for (const item of itemsByOrderId.get(order.id) ?? []) {
      const qty = normalizeReportNumber(item.qty);
      if (qty <= 0) continue;
      if (productId && item.product_id !== productId) continue;

      const rawCoffeeRows = item.product_id ? recipeRawCoffeePoundsByBucket(recipeByProductId.get(item.product_id)) : [];
      if (!rawCoffeeRows.length) {
        unweightedLineCount += 1;
        continue;
      }

      weightedLineCount += 1;
      for (const rawCoffeeRow of rawCoffeeRows) {
        const row = rowsByBucket.get(rawCoffeeRow.bucket.id) ?? {
          id: rawCoffeeRow.bucket.id,
          label: rawCoffeeRow.bucket.label,
          lineCount: 0,
          poundsSold: 0,
          productCount: 0,
          productIds: new Set<string>(),
        };
        row.lineCount += 1;
        row.poundsSold += rawCoffeeRow.poundsPerUnit * qty;
        if (item.product_id) {
          row.productIds.add(item.product_id);
          row.productCount = row.productIds.size;
        }
        rowsByBucket.set(row.id, row);
      }
    }
  }

  const rows = [...rowsByBucket.values()]
    .map(({ productIds, ...row }) => row)
    .filter((row) => RAW_COFFEE_BUCKETS.some((bucket) => bucket.id === row.id) || row.poundsSold > 0)
    .sort((a, b) => {
      const aIndex = RAW_COFFEE_BUCKETS.findIndex((bucket) => bucket.id === a.id);
      const bIndex = RAW_COFFEE_BUCKETS.findIndex((bucket) => bucket.id === b.id);
      if (aIndex >= 0 || bIndex >= 0) return (aIndex >= 0 ? aIndex : 99) - (bIndex >= 0 ? bIndex : 99);
      return b.poundsSold - a.poundsSold || a.label.localeCompare(b.label);
    });

  return {
    rows,
    totalPoundsSold: rows.reduce((sum, row) => sum + row.poundsSold, 0),
    unweightedLineCount,
    weightedLineCount,
  };
}

function dateLabel(value: Date | null, fallback = 'Not enough history') {
  if (!value) return fallback;
  return value.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function monthLabel(value: Date) {
  return value.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

function shortMonthLabel(value: Date) {
  return value.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

function daysLabel(value: number | null) {
  if (value === null) return 'Not enough history';
  const rounded = Math.round(value * 10) / 10;
  return `${number(rounded, Number.isInteger(rounded) ? 0 : 1)} day${rounded === 1 ? '' : 's'}`;
}

function riskTone(risk: ReorderRiskLevel) {
  if (risk === 'High risk') return 'bg-rose-50 text-rose-700 ring-rose-100';
  if (risk === 'Medium risk') return 'bg-amber-50 text-amber-700 ring-amber-100';
  return 'bg-emerald-50 text-emerald-700 ring-emerald-100';
}

function statusTone(status: CustomerStatus) {
  if (status === 'Growing' || status === 'Active' || status === 'New' || status === 'Reactivated') return 'bg-emerald-50 text-emerald-700 ring-emerald-100';
  if (status === 'At risk' || status === 'Declining') return 'bg-amber-50 text-amber-700 ring-amber-100';
  return 'bg-rose-50 text-rose-700 ring-rose-100';
}

function inventoryTone(label: string) {
  if (label === 'Expected stockout' || label === 'Low stock') return 'bg-rose-50 text-rose-700 ring-rose-100';
  if (label === 'Reorder suggested' || label === 'Not tracked') return 'bg-amber-50 text-amber-700 ring-amber-100';
  return 'bg-emerald-50 text-emerald-700 ring-emerald-100';
}

function valueForMetric(row: MetricComparisonRow, key: 'current' | 'previous' | 'change') {
  if (row.format === 'currency') {
    return key === 'change' ? signedMoney(row[key]) : money(row[key]);
  }
  return key === 'change' ? `${row.change > 0 ? '+' : ''}${number(row.change, 1)}` : number(row[key], 1);
}

function StatTile({
  detail,
  label,
  value,
}: {
  detail: string;
  label: string;
  value: string;
}) {
  return (
    <div className="stat-card">
      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">{label}</p>
      <p className="mt-3 text-2xl font-semibold tracking-tight text-slate-950 sm:text-3xl">{value}</p>
      <p className="mt-2 text-sm leading-6 text-slate-500">{detail}</p>
    </div>
  );
}

function SectionHeading({
  action,
  eyebrow,
  subtitle,
  title,
}: {
  action?: React.ReactNode;
  eyebrow: string;
  subtitle: string;
  title: string;
}) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">{eyebrow}</p>
        <h2 className="mt-2 text-xl font-semibold tracking-tight text-slate-950">{title}</h2>
        <p className="mt-1 text-sm leading-6 text-slate-500">{subtitle}</p>
      </div>
      {action}
    </div>
  );
}

function EmptyState({ message }: { message: string }) {
  return (
    <div className="rounded-xl border border-dashed border-slate-200 bg-white/55 px-4 py-8 text-center text-sm text-slate-500">
      {message}
    </div>
  );
}


function MetricComparisonTable({ rows }: { rows: MetricComparisonRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[48rem] border-separate border-spacing-y-2 text-left text-sm">
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
            <th className="px-4 py-2">Metric</th>
            <th className="px-4 py-2 text-right">Selected month</th>
            <th className="px-4 py-2 text-right">Previous month</th>
            <th className="px-4 py-2 text-right">Change</th>
            <th className="px-4 py-2 text-right">Percent</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className="bg-white/65">
              <td className="rounded-l-xl px-4 py-3 font-semibold text-slate-950">{row.label}</td>
              <td className="px-4 py-3 text-right text-slate-700">{valueForMetric(row, 'current')}</td>
              <td className="px-4 py-3 text-right text-slate-700">{valueForMetric(row, 'previous')}</td>
              <td className={`px-4 py-3 text-right font-semibold ${row.change >= 0 ? 'text-teal-800' : 'text-rose-700'}`}>{valueForMetric(row, 'change')}</td>
              <td className={`rounded-r-xl px-4 py-3 text-right font-semibold ${row.percentChange >= 0 ? 'text-teal-800' : 'text-rose-700'}`}>{percent(row.percentChange)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ProductTable({ rows }: { rows: ProductSalesRow[] }) {
  if (!rows.length) return <EmptyState message="No product sales found for the selected filters." />;

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[62rem] border-separate border-spacing-y-2 text-left text-sm">
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
            <th className="px-4 py-2">Product</th>
            <th className="px-4 py-2 text-right">Units</th>
            <th className="px-4 py-2 text-right">Quantity</th>
            <th className="px-4 py-2 text-right">Revenue</th>
            <th className="px-4 py-2 text-right">Share</th>
            <th className="px-4 py-2 text-right">Orders</th>
            <th className="px-4 py-2 text-right">MoM</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, ROW_LIMIT).map((row) => (
            <tr key={row.productId} className="bg-white/65">
              <td className="rounded-l-xl px-4 py-3 font-semibold text-slate-950">{row.productName}</td>
              <td className="px-4 py-3 text-right text-slate-700">{quantity(row.unitsSold)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{quantity(row.quantitySold)}</td>
              <td className="px-4 py-3 text-right font-semibold text-slate-950">{money(row.revenueCents)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{percent(row.percentOfRevenue).replace('+', '')}</td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.orderCount)}</td>
              <td className={`rounded-r-xl px-4 py-3 text-right font-semibold ${row.growthPercent >= 0 ? 'text-teal-800' : 'text-rose-700'}`}>{percent(row.growthPercent)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CustomerTable({ rows }: { rows: CustomerSalesRow[] }) {
  if (!rows.length) return <EmptyState message="No customer sales found for the selected filters." />;

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[78rem] border-separate border-spacing-y-2 text-left text-sm">
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
            <th className="px-4 py-2">Customer</th>
            <th className="px-4 py-2 text-right">This month</th>
            <th className="px-4 py-2 text-right">Last month</th>
            <th className="px-4 py-2 text-right">Change</th>
            <th className="px-4 py-2 text-right">Orders</th>
            <th className="px-4 py-2 text-right">AOV</th>
            <th className="px-4 py-2">First order</th>
            <th className="px-4 py-2">Last order</th>
            <th className="px-4 py-2 text-right">Lifetime</th>
            <th className="px-4 py-2">Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, ROW_LIMIT).map((row) => (
            <tr key={row.centerId} className="bg-white/65">
              <td className="rounded-l-xl px-4 py-3">
                <Link href={`/admin/users/${row.centerId}`} className="font-semibold text-slate-950 hover:text-teal-700">{row.centerName}</Link>
              </td>
              <td className="px-4 py-3 text-right font-semibold text-slate-950">{money(row.revenueThisMonthCents)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{money(row.revenueLastMonthCents)}</td>
              <td className={`px-4 py-3 text-right font-semibold ${row.changeCents >= 0 ? 'text-teal-800' : 'text-rose-700'}`}>{signedMoney(row.changeCents)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.orderCount)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{money(row.averageOrderValueCents)}</td>
              <td className="px-4 py-3 text-slate-700">{dateLabel(row.firstOrderDate, 'Never')}</td>
              <td className="px-4 py-3 text-slate-700">{dateLabel(row.lastOrderDate, 'Never')}</td>
              <td className="px-4 py-3 text-right font-semibold text-slate-950">{money(row.lifetimeRevenueCents)}</td>
              <td className="rounded-r-xl px-4 py-3">
                <span className={`inline-flex rounded-full px-3 py-1 text-xs font-semibold ring-1 ${statusTone(row.status)}`}>{row.status}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ReorderTable({ rows }: { rows: ReorderRiskRow[] }) {
  if (!rows.length) return <EmptyState message="No customer reorder history found yet." />;

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[70rem] border-separate border-spacing-y-2 text-left text-sm">
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
            <th className="px-4 py-2">Customer</th>
            <th className="px-4 py-2 text-right">Avg gap</th>
            <th className="px-4 py-2">Last order</th>
            <th className="px-4 py-2">Expected next</th>
            <th className="px-4 py-2 text-right">Since last</th>
            <th className="px-4 py-2">Risk</th>
            <th className="px-4 py-2">Suggested action</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, ROW_LIMIT).map((row) => (
            <tr key={row.centerId} className="bg-white/65">
              <td className="rounded-l-xl px-4 py-3">
                <Link href={`/admin/users/${row.centerId}`} className="font-semibold text-slate-950 hover:text-teal-700">{row.centerName}</Link>
              </td>
              <td className="px-4 py-3 text-right text-slate-700">{daysLabel(row.averageDaysBetweenOrders)}</td>
              <td className="px-4 py-3 text-slate-700">{dateLabel(row.lastOrderDate, 'Never')}</td>
              <td className="px-4 py-3 text-slate-700">{dateLabel(row.expectedNextOrderDate)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{daysLabel(row.daysSinceLastOrder)}</td>
              <td className="px-4 py-3">
                <span className={`inline-flex rounded-full px-3 py-1 text-xs font-semibold ring-1 ${riskTone(row.riskLevel)}`}>{row.riskLevel}</span>
              </td>
              <td className="rounded-r-xl px-4 py-3 text-slate-700">{row.suggestedAction}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function InventoryTable({ rows, unavailable }: { rows: InventoryPlanningRow[]; unavailable: boolean }) {
  if (unavailable) {
    return <EmptyState message="Inventory planning data is unavailable until the inventory migrations are applied." />;
  }
  if (!rows.length) return <EmptyState message="No inventory demand could be forecast from the selected data." />;

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[74rem] border-separate border-spacing-y-2 text-left text-sm">
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
            <th className="px-4 py-2">Product or item</th>
            <th className="px-4 py-2 text-right">Available</th>
            <th className="px-4 py-2 text-right">Avg weekly usage</th>
            <th className="px-4 py-2 text-right">Forecast demand</th>
            <th className="px-4 py-2">Runout</th>
            <th className="px-4 py-2 text-right">Recommended qty</th>
            <th className="px-4 py-2">Warning</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, ROW_LIMIT).map((row) => (
            <tr key={row.productId} className="bg-white/65">
              <td className="rounded-l-xl px-4 py-3">
                <p className="font-semibold text-slate-950">{row.productName}</p>
                <p className="mt-1 text-xs text-slate-500">{row.inventoryItemName ?? 'No linked inventory item'}</p>
              </td>
              <td className="px-4 py-3 text-right text-slate-700">
                {row.currentAvailableQty === null ? 'Not tracked' : `${quantity(row.currentAvailableQty)} ${row.unitLabel}`}
              </td>
              <td className="px-4 py-3 text-right text-slate-700">{quantity(row.averageWeeklyUsageQty)}</td>
              <td className="px-4 py-3 text-right font-semibold text-slate-950">{quantity(row.forecastedMonthlyDemandQty)}</td>
              <td className="px-4 py-3 text-slate-700">{dateLabel(row.estimatedRunoutDate, 'No runout estimate')}</td>
              <td className="px-4 py-3 text-right font-semibold text-teal-800">{quantity(row.recommendedReorderQty)}</td>
              <td className="rounded-r-xl px-4 py-3">
                <span className={`inline-flex rounded-full px-3 py-1 text-xs font-semibold ring-1 ${inventoryTone(row.warningLabel)}`}>{row.warningLabel}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ProductRankList({ emptyLabel, rows }: { emptyLabel: string; rows: ProductSalesRow[] }) {
  if (!rows.length) return <EmptyState message={emptyLabel} />;
  const max = Math.max(...rows.map((row) => row.revenueCents), 1);

  return (
    <div className="space-y-3">
      {rows.map((row) => (
        <div key={row.productId} className="grid grid-cols-[minmax(0,1fr)_6rem] items-center gap-3 rounded-xl border border-slate-200/70 bg-white/60 px-4 py-3 text-sm">
          <div className="min-w-0">
            <p className="truncate font-semibold text-slate-950">{row.productName}</p>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100">
              <div className="h-full rounded-full bg-teal-700" style={{ width: `${Math.max((row.revenueCents / max) * 100, row.revenueCents > 0 ? 8 : 0)}%` }} />
            </div>
          </div>
          <div className="text-right">
            <p className="font-semibold text-slate-950">{money(row.revenueCents)}</p>
            <p className="mt-1 text-xs text-slate-500">{quantity(row.quantitySold)} sold</p>
          </div>
        </div>
      ))}
    </div>
  );
}

function ReportNav({
  activeReport,
  reports,
  searchParams,
}: {
  activeReport: ReportId;
  reports: (typeof REPORTS)[number][];
  searchParams: URLSearchParams;
}) {
  return (
    <section className="card">
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        {reports.map((report) => {
          const params = new URLSearchParams(searchParams);
          params.set('report', report.id);
          // Other tabs materialize their default comparison dates in their
          // links. Don't turn those into shipment filters on first entry.
          if (activeReport !== 'recent_order_gpm' && report.id === 'recent_order_gpm') {
            params.delete('rangeStart');
            params.delete('rangeEnd');
          }
          return (
            <AdminNavigationLink
              key={report.id}
              label={report.label}
              aria-current={activeReport === report.id ? 'page' : undefined}
              href={`/admin/reports?${params.toString()}`}
              prefetch={false}
              className={`rounded-xl border px-4 py-3 text-sm font-semibold transition-all duration-200 ${
                activeReport === report.id
                  ? 'border-teal-200 bg-teal-50 text-teal-900'
                  : 'border-slate-200 bg-white/70 text-slate-700 hover:border-teal-200 hover:text-teal-800'
              }`}
            >
              {report.label}
            </AdminNavigationLink>
          );
        })}
      </div>
    </section>
  );
}

function InlineMarkdown({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return (
    <>
      {parts.map((part, index) => {
        if (part.startsWith('**') && part.endsWith('**')) {
          return <strong key={index} className="font-semibold text-slate-950">{part.slice(2, -2)}</strong>;
        }
        return <span key={index}>{part}</span>;
      })}
    </>
  );
}

function AiOverviewMarkdown({ markdown }: { markdown: string }) {
  const blocks: ReactNode[] = [];
  let listItems: string[] = [];
  let orderedItems: string[] = [];

  const flushLists = () => {
    if (listItems.length) {
      const items = listItems;
      blocks.push(
        <ul key={`ul-${blocks.length}`} className="list-disc space-y-2 pl-6 text-sm leading-7 text-slate-700">
          {items.map((item, index) => <li key={index}><InlineMarkdown text={item} /></li>)}
        </ul>
      );
      listItems = [];
    }
    if (orderedItems.length) {
      const items = orderedItems;
      blocks.push(
        <ol key={`ol-${blocks.length}`} className="list-decimal space-y-2 pl-6 text-sm leading-7 text-slate-700">
          {items.map((item, index) => <li key={index}><InlineMarkdown text={item} /></li>)}
        </ol>
      );
      orderedItems = [];
    }
  };

  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      flushLists();
      continue;
    }

    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    if (heading) {
      flushLists();
      const level = heading[1].length;
      const title = heading[2].replace(/\*\*/g, '');
      if (level <= 1) {
        blocks.push(<h2 key={`h-${blocks.length}`} className="text-xl font-semibold text-slate-950">{title}</h2>);
      } else if (level === 2) {
        blocks.push(<h3 key={`h-${blocks.length}`} className="pt-3 text-lg font-semibold text-slate-950">{title}</h3>);
      } else {
        blocks.push(<h4 key={`h-${blocks.length}`} className="pt-2 text-base font-semibold text-slate-900">{title}</h4>);
      }
      continue;
    }

    const unordered = /^[-*]\s+(.+)$/.exec(line);
    if (unordered) {
      orderedItems = [];
      listItems.push(unordered[1]);
      continue;
    }

    const ordered = /^\d+\.\s+(.+)$/.exec(line);
    if (ordered) {
      listItems = [];
      orderedItems.push(ordered[1]);
      continue;
    }

    flushLists();
    blocks.push(
      <p key={`p-${blocks.length}`} className="text-sm leading-7 text-slate-700">
        <InlineMarkdown text={line} />
      </p>
    );
  }

  flushLists();

  return <div className="space-y-4">{blocks}</div>;
}

function MarginValue({ value }: { value: number }) {
  return <span className={value >= 0 ? 'text-teal-800' : 'text-rose-700'}>{percent(value).replace('+', '')}</span>;
}

function RecentOrderGpmTable({ rows }: { rows: RecentOrderGpmRow[] }) {
  if (!rows.length) return <EmptyState message="No shipped orders with COGS are available yet." />;

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[54rem] border-separate border-spacing-y-2 text-left text-sm">
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
            <th className="px-4 py-2">Order</th>
            <th className="px-4 py-2">Customer</th>
            <th className="px-4 py-2">Shipped</th>
            <th className="px-4 py-2 text-right">Revenue</th>
            <th className="px-4 py-2 text-right">COGS</th>
            <th className="px-4 py-2 text-right">GPM $</th>
            <th className="px-4 py-2 text-right">GPM %</th>
            <th className="px-4 py-2 text-right">Lines</th>
            <th className="px-4 py-2 text-right">Estimated</th>
          </tr>
        </thead>
        <tbody className="align-top">
          {rows.map((row) => (
            <tr key={row.id} className="bg-white/65">
              <td className="rounded-l-xl px-4 py-3 font-semibold text-slate-950">
                <Link className="underline-offset-4 hover:underline" href={`/admin/orders/${row.id}`}>{row.id.slice(0, 8)}</Link>
              </td>
              <td className="px-4 py-3 text-slate-700">{row.centerName}</td>
              <td className="px-4 py-3 text-slate-700">{dateLabel(row.orderDate)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{money(row.revenueCents)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{money(row.totalCogsCents)}</td>
              <td className={`px-4 py-3 text-right font-semibold ${row.grossProfitCents >= 0 ? 'text-teal-800' : 'text-rose-700'}`}>{money(row.grossProfitCents)}</td>
              <td className="px-4 py-3 text-right font-semibold"><MarginValue value={row.marginPercent} /></td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.lineCount)}</td>
              <td className="rounded-r-xl px-4 py-3 text-right text-slate-700">{number(row.estimatedLineCount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CogsSplitGrid({ current }: { current: ReturnType<typeof buildProfitabilityDashboard>['current'] }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      <StatTile label="Material COGS" value={money(current.materialCents)} detail="Coffee, bags, boxes, and tracked recipe inputs." />
      <StatTile label="Labor COGS" value={money(current.laborCents)} detail="Production labor snapshotted into finished goods." />
      <StatTile label="Fixed Packaging" value={money(current.fixedCents)} detail="Tape, labels, and legacy fixed recipe costs." />
      <StatTile label="Shipping COGS" value={money(current.shippingCogsCents)} detail="Required shipping cost allocated from shipped orders." />
      <StatTile label="Processing Fees" value={money(current.processingFeeCogsCents)} detail="2.99% plus 30 cents per shipped order." />
      <StatTile label="Donation COGS" value={money(current.donationCogsCents)} detail="Shopify: $1 per bag. Wholesale: 1% of shipped order revenue." />
    </div>
  );
}

function CenterProfitabilityTableHead() {
  return (
    <thead>
      <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
        <th className="px-4 py-2">Center</th>
        <th className="px-4 py-2 text-right">Revenue</th>
        <th className="px-4 py-2 text-right">Material</th>
        <th className="px-4 py-2 text-right">Labor</th>
        <th className="px-4 py-2 text-right">Fixed</th>
        <th className="px-4 py-2 text-right">Shipping</th>
        <th className="px-4 py-2 text-right">Fees</th>
        <th className="px-4 py-2 text-right">Donation</th>
        <th className="px-4 py-2 text-right">Gross profit</th>
        <th className="px-4 py-2 text-right">Margin</th>
        <th className="px-4 py-2 text-right">Orders</th>
        <th className="px-4 py-2 text-right">AOV</th>
        <th className="px-4 py-2 text-right">Estimated lines</th>
      </tr>
    </thead>
  );
}

function CenterProfitabilityRows({ rows }: { rows: ProfitabilityCenterRows }) {
  return (
    <>
      {rows.map((row) => (
        <tr key={row.id} className="bg-white/65">
          <td className="rounded-l-xl px-4 py-3 font-semibold text-slate-950">{row.name}</td>
          <td className="px-4 py-3 text-right text-slate-700">{money(row.revenueCents)}</td>
          <td className="px-4 py-3 text-right text-slate-700">{money(row.materialCents)}</td>
          <td className="px-4 py-3 text-right text-slate-700">{money(row.laborCents)}</td>
          <td className="px-4 py-3 text-right text-slate-700">{money(row.fixedCents)}</td>
          <td className="px-4 py-3 text-right text-slate-700">{money(row.shippingCogsCents)}</td>
          <td className="px-4 py-3 text-right text-slate-700">{money(row.processingFeeCogsCents)}</td>
          <td className="px-4 py-3 text-right text-slate-700">{money(row.donationCogsCents)}</td>
          <td className={`px-4 py-3 text-right font-semibold ${row.grossProfitCents >= 0 ? 'text-teal-800' : 'text-rose-700'}`}>{money(row.grossProfitCents)}</td>
          <td className="px-4 py-3 text-right font-semibold"><MarginValue value={row.marginPercent} /></td>
          <td className="px-4 py-3 text-right text-slate-700">{number(row.orderCount)}</td>
          <td className="px-4 py-3 text-right text-slate-700">{money(row.averageOrderValueCents)}</td>
          <td className="rounded-r-xl px-4 py-3 text-right text-slate-700">{number(row.estimatedLineCount)}</td>
        </tr>
      ))}
    </>
  );
}

function CenterProfitabilityTable({ rows }: { rows: ProfitabilityCenterRows }) {
  if (!rows.length) return <EmptyState message="No shipped center profitability found for the selected range." />;

  const previewRows = rows.slice(0, ROW_LIMIT);
  const remainingRows = rows.slice(ROW_LIMIT);

  return (
    <div className="space-y-3">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[94rem] border-separate border-spacing-y-2 text-left text-sm">
          <CenterProfitabilityTableHead />
          <tbody>
            <CenterProfitabilityRows rows={previewRows} />
          </tbody>
        </table>
      </div>
      {remainingRows.length ? (
        <details className="rounded-xl border border-slate-200/70 bg-white/50">
          <summary className="cursor-pointer px-4 py-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="font-semibold text-slate-950">Show all centers</p>
                <p className="mt-1 text-sm text-slate-500">
                  Showing the top {number(previewRows.length)} by gross profit. Expand to review {number(remainingRows.length)} more center{remainingRows.length === 1 ? '' : 's'}.
                </p>
              </div>
              <span className="w-fit rounded-full bg-white px-3 py-1 text-sm font-semibold text-slate-700 ring-1 ring-slate-200">
                {number(rows.length)} centers
              </span>
            </div>
          </summary>
          <div className="border-t border-slate-200/70 px-4 pb-4 pt-3">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[94rem] border-separate border-spacing-y-2 text-left text-sm">
                <CenterProfitabilityTableHead />
                <tbody>
                  <CenterProfitabilityRows rows={remainingRows} />
                </tbody>
              </table>
            </div>
          </div>
        </details>
      ) : null}
    </div>
  );
}

function ItemProfitabilityTableHead({ showAveragePricePerPound = false }: { showAveragePricePerPound?: boolean }) {
  return (
    <thead>
      <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
        <th className="px-4 py-2">Item</th>
        <th className="px-4 py-2 text-right">Units</th>
        <th className="px-4 py-2 text-right">Revenue</th>
        <th className="px-4 py-2 text-right">Rev/unit</th>
        {showAveragePricePerPound ? <th className="px-4 py-2 text-right">Avg price/lb</th> : null}
        <th className="px-4 py-2 text-right">Product COGS/unit</th>
        <th className="px-4 py-2 text-right">Shipping</th>
        <th className="px-4 py-2 text-right">Fees</th>
        <th className="px-4 py-2 text-right">Donation</th>
        <th className="px-4 py-2 text-right">Profit before order costs</th>
        <th className="px-4 py-2 text-right">Profit after COGS</th>
        <th className="px-4 py-2 text-right">Margin after COGS</th>
        <th className="px-4 py-2 text-right">Orders</th>
        <th className="px-4 py-2 text-right">Estimated lines</th>
      </tr>
    </thead>
  );
}

function ItemProfitabilityRows({
  rows,
  showAveragePricePerPound = false,
}: {
  rows: ProfitabilityItemRows;
  showAveragePricePerPound?: boolean;
}) {
  return (
    <>
      {rows.map((row) => (
        <tr key={row.id} className="bg-white/65">
          <td className="rounded-l-xl px-4 py-3 font-semibold text-slate-950">{row.name}</td>
          <td className="px-4 py-3 text-right text-slate-700">{quantity(row.unitsSold)}</td>
          <td className="px-4 py-3 text-right text-slate-700">{money(row.revenueCents)}</td>
          <td className="px-4 py-3 text-right text-slate-700">{money(row.revenuePerUnitCents)}</td>
          {showAveragePricePerPound ? (
            <td className="px-4 py-3 text-right text-slate-700">{row.coffeePoundsSold > 0 ? money(row.averagePricePerPoundCents) : 'N/A'}</td>
          ) : null}
          <td className="px-4 py-3 text-right text-slate-700">{money(row.productCogsPerUnitCents)}</td>
          <td className="px-4 py-3 text-right text-slate-700">{money(row.shippingCogsCents)}</td>
          <td className="px-4 py-3 text-right text-slate-700">{money(row.processingFeeCogsCents)}</td>
          <td className="px-4 py-3 text-right text-slate-700">{money(row.donationCogsCents)}</td>
          <td className={`px-4 py-3 text-right font-semibold ${row.grossProfitBeforeShippingCents >= 0 ? 'text-teal-800' : 'text-rose-700'}`}>{money(row.grossProfitBeforeShippingCents)}</td>
          <td className={`px-4 py-3 text-right font-semibold ${row.grossProfitAfterShippingCents >= 0 ? 'text-teal-800' : 'text-rose-700'}`}>{money(row.grossProfitAfterShippingCents)}</td>
          <td className="px-4 py-3 text-right font-semibold"><MarginValue value={row.marginAfterShippingPercent} /></td>
          <td className="px-4 py-3 text-right text-slate-700">{number(row.orderCount)}</td>
          <td className="rounded-r-xl px-4 py-3 text-right text-slate-700">{number(row.estimatedLineCount)}</td>
        </tr>
      ))}
    </>
  );
}

function ItemProfitabilityTable({
  rows,
  showAveragePricePerPound = false,
}: {
  rows: ProfitabilityItemRows;
  showAveragePricePerPound?: boolean;
}) {
  if (!rows.length) return <EmptyState message="No shipped item profitability found for the selected range." />;

  return (
    <div className="overflow-x-auto">
      <table className={`w-full border-separate border-spacing-y-2 text-left text-sm ${showAveragePricePerPound ? 'min-w-[96rem]' : 'min-w-[90rem]'}`}>
        <ItemProfitabilityTableHead showAveragePricePerPound={showAveragePricePerPound} />
        <tbody>
          <ItemProfitabilityRows rows={rows} showAveragePricePerPound={showAveragePricePerPound} />
        </tbody>
      </table>
    </div>
  );
}


function metricValue(row: ReturnType<typeof buildProfitabilityDashboard>['marginHealth']['salesMetrics'][number], value: number) {
  if (row.format === 'currency') return money(value);
  if (row.format === 'percent') return `${number(value, 1)}%`;
  return number(value, 1);
}

function metricChange(row: ReturnType<typeof buildProfitabilityDashboard>['marginHealth']['salesMetrics'][number]) {
  if (row.format === 'currency') return signedMoney(row.changeValue);
  if (row.format === 'percent') return `${row.changeValue > 0 ? '+' : ''}${number(row.changeValue, 1)} pts`;
  return `${row.changeValue > 0 ? '+' : ''}${number(row.changeValue, 1)}`;
}

function impactTone(value: number) {
  return value >= 0 ? 'text-teal-800' : 'text-rose-700';
}

function MarginHealthMetricTable({
  rows,
}: {
  rows: ReturnType<typeof buildProfitabilityDashboard>['marginHealth']['salesMetrics'];
}) {
  if (!rows.length) return <EmptyState message="No margin health metrics found for the selected range." />;

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[66rem] border-separate border-spacing-y-2 text-left text-sm">
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
            <th className="px-4 py-2">Driver</th>
            <th className="px-4 py-2 text-right">Current</th>
            <th className="px-4 py-2 text-right">8-week baseline</th>
            <th className="px-4 py-2 text-right">Previous range</th>
            <th className="px-4 py-2 text-right">Change</th>
            <th className="px-4 py-2 text-right">Est. impact</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className="bg-white/65">
              <td className="rounded-l-xl px-4 py-3">
                <p className="font-semibold text-slate-950">{row.label}</p>
                <p className="mt-1 text-xs leading-5 text-slate-500">{row.detail}</p>
              </td>
              <td className="px-4 py-3 text-right font-semibold text-slate-950">{metricValue(row, row.currentValue)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{metricValue(row, row.baselineValue)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{metricValue(row, row.previousValue)}</td>
              <td className={`px-4 py-3 text-right font-semibold ${impactTone(row.changeValue)}`}>{metricChange(row)}</td>
              <td className={`rounded-r-xl px-4 py-3 text-right font-semibold ${impactTone(row.estimatedImpactCents)}`}>{signedMoney(row.estimatedImpactCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MarginLeakTable({
  emptyLabel,
  rows,
}: {
  emptyLabel: string;
  rows: ReturnType<typeof buildProfitabilityDashboard>['marginHealth']['productLeaks'];
}) {
  if (!rows.length) return <EmptyState message={emptyLabel} />;

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[58rem] border-separate border-spacing-y-2 text-left text-sm">
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
            <th className="px-4 py-2">Product or center</th>
            <th className="px-4 py-2 text-right">Revenue</th>
            <th className="px-4 py-2 text-right">Current margin</th>
            <th className="px-4 py-2 text-right">8-week margin</th>
            <th className="px-4 py-2 text-right">Change</th>
            <th className="px-4 py-2 text-right">Est. impact</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, ROW_LIMIT).map((row) => (
            <tr key={row.id} className="bg-white/65">
              <td className="rounded-l-xl px-4 py-3">
                <p className="font-semibold text-slate-950">{row.label}</p>
                <p className="mt-1 text-xs uppercase tracking-[0.14em] text-slate-500">{row.status === 'new' ? 'New in current range' : row.status}</p>
              </td>
              <td className="px-4 py-3 text-right font-semibold text-slate-950">{money(row.currentRevenueCents)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.currentMarginPercent, 1)}%</td>
              <td className="px-4 py-3 text-right text-slate-700">{row.baselineMarginPercent === null ? 'New' : `${number(row.baselineMarginPercent, 1)}%`}</td>
              <td className={`px-4 py-3 text-right font-semibold ${row.marginPointChange === null ? 'text-slate-500' : impactTone(row.marginPointChange)}`}>
                {row.marginPointChange === null ? 'New' : `${row.marginPointChange > 0 ? '+' : ''}${number(row.marginPointChange, 1)} pts`}
              </td>
              <td className={`rounded-r-xl px-4 py-3 text-right font-semibold ${impactTone(row.estimatedImpactCents)}`}>{signedMoney(row.estimatedImpactCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CogsTimingGrid({
  centerId,
  productId,
  summary,
}: {
  centerId?: string;
  productId?: string;
  summary: ReturnType<typeof buildProfitabilityDashboard>['marginHealth']['cogsTiming'];
}) {
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <StatTile label="Shipped COGS" value={money(summary.shippedTotalCogsCents)} detail={`${money(summary.shippedProductCogsCents)} product COGS; ${money(summary.shippedLaborCogsCents)} labor recognized on shipped lines.`} />
        <StatTile label="Production COGS Created" value={money(summary.productionActualCogsCents)} detail={`${money(summary.productionLaborCogsCents)} labor created in production runs during the selected range.`} />
        <StatTile label="Finished Inventory Value" value={money(summary.inventoryFinishedValueCents)} detail={`${quantity(summary.netFinishedUnits)} net units; ${quantity(summary.positiveFinishedUnits)} units in positive lots.`} />
        <StatTile label="Labor Still In Inventory" value={money(summary.inventoryFinishedLaborCents)} detail="Estimated labor COGS currently held in finished-good inventory." />
        <StatTile label="Lotless Shortages" value={quantity(summary.lotlessShortageUnits)} detail="Shipment or sample consumption netted into visible inventory without an exact lot split." />
        <StatTile label="Timing Lens" value={summary.productionActualCogsCents > summary.shippedProductCogsCents ? 'Building' : 'Drawing down'} detail="Compares production COGS created to product COGS recognized on shipments." />
      </div>
      {summary.hasEstimatedInventoryLabor || centerId ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-sm leading-6 text-amber-900">
          {summary.hasEstimatedInventoryLabor ? 'Finished inventory labor includes an estimate where lotless shortage movements are netted against positive production lots. ' : ''}
          {centerId ? 'Production and inventory timing are not center-specific, so the center filter only affects shipped margin.' : ''}
          {productId ? 'The product filter is applied to shipped margin, production timing, and finished-good inventory timing.' : ''}
        </div>
      ) : null}
    </div>
  );
}

const LABOR_TREND_DAY_MS = 24 * 60 * 60 * 1000;

function trendPeriodDays(rangeStart: Date, rangeEndExclusive: Date) {
  return Math.max(1, Math.round((startOfDay(rangeEndExclusive).getTime() - startOfDay(rangeStart).getTime()) / LABOR_TREND_DAY_MS));
}

function laborTrendInterval(rangeStart: Date, rangeEndExclusive: Date): LaborDifferenceTrendInterval {
  const days = trendPeriodDays(rangeStart, rangeEndExclusive);
  if (days <= 45) return 'day';
  if (days <= 180) return 'week';
  return 'month';
}

function compactDateLabel(value: Date) {
  return value.toLocaleDateString('en-US', { day: 'numeric', month: 'short' });
}

function laborTrendBucketLabel(start: Date, endExclusive: Date, interval: LaborDifferenceTrendInterval) {
  if (interval === 'month') return shortMonthLabel(start);
  const endInclusive = addDays(endExclusive, -1);
  if (formatDateInput(start) === formatDateInput(endInclusive)) return compactDateLabel(start);
  return `${compactDateLabel(start)}-${compactDateLabel(endInclusive)}`;
}

function laborTrendBuckets(rangeStart: Date, rangeEndExclusive: Date) {
  const interval = laborTrendInterval(rangeStart, rangeEndExclusive);
  const buckets: Array<{ endExclusive: Date; id: string; label: string; start: Date }> = [];
  let cursor = startOfDay(rangeStart);

  while (cursor < rangeEndExclusive) {
    const next =
      interval === 'month'
        ? new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1)
        : addDays(cursor, interval === 'week' ? 7 : 1);
    const endExclusive = next > rangeEndExclusive ? rangeEndExclusive : next;
    buckets.push({
      endExclusive,
      id: `${formatDateInput(cursor)}-${formatDateInput(addDays(endExclusive, -1))}`,
      label: laborTrendBucketLabel(cursor, endExclusive, interval),
      start: cursor,
    });
    cursor = endExclusive;
  }

  return buckets;
}

function dateInRange(value: string | null | undefined, start: Date, endExclusive: Date) {
  if (!value) return false;
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date >= start && date < endExclusive;
}

function laterDate(first: Date, second: Date) {
  return first > second ? first : second;
}

function earlierDate(first: Date, second: Date) {
  return first < second ? first : second;
}

function overlapDays(start: Date, endExclusive: Date) {
  if (endExclusive <= start) return 0;
  return Math.max(0, Math.round((startOfDay(endExclusive).getTime() - startOfDay(start).getTime()) / LABOR_TREND_DAY_MS));
}

function salaryPaymentCentsForBucket({
  bucketEndExclusive,
  bucketStart,
  payment,
  rangeEndExclusive,
  rangeStart,
}: {
  bucketEndExclusive: Date;
  bucketStart: Date;
  payment: LaborPaidGpmSalaryPaymentRow;
  rangeEndExclusive: Date;
  rangeStart: Date;
}) {
  const salaryCents = normalizeReportNumber(payment.salary_pay_cents);
  if (salaryCents <= 0) return 0;
  const periodStart = parseDateInput(payment.period_start_date ?? undefined);
  const periodEnd = parseDateInput(payment.period_end_date ?? undefined);

  if (!periodStart || !periodEnd) {
    return dateInRange(payment.paid_at, bucketStart, bucketEndExclusive) ? salaryCents : 0;
  }

  const periodEndExclusive = addDays(periodEnd, 1);
  const selectedStart = laterDate(periodStart, rangeStart);
  const selectedEndExclusive = earlierDate(periodEndExclusive, rangeEndExclusive);
  const selectedDays = overlapDays(selectedStart, selectedEndExclusive);
  if (selectedDays <= 0) return 0;

  const bucketOverlapStart = laterDate(selectedStart, bucketStart);
  const bucketOverlapEndExclusive = earlierDate(selectedEndExclusive, bucketEndExclusive);
  const bucketDays = overlapDays(bucketOverlapStart, bucketOverlapEndExclusive);
  return bucketDays > 0 ? salaryCents * (bucketDays / selectedDays) : 0;
}

function buildLaborDifferenceTrend({
  allocations,
  centers,
  entries,
  overtimeContextEntries,
  orderItems,
  orders,
  products,
  productionRuns,
  rangeEndExclusive,
  rangeStart,
  salaryPayments,
}: {
  allocations: LaborPaidGpmAllocationRow[];
  centers: ReportingCenterRow[];
  entries: LaborPaidGpmTimeEntryRow[];
  overtimeContextEntries: LaborPaidGpmTimeEntryRow[];
  orderItems: ProfitabilityOrderItemRow[];
  orders: ProfitabilityOrderRow[];
  products: ReportingProductRow[];
  productionRuns: any[];
  rangeEndExclusive: Date;
  rangeStart: Date;
  salaryPayments: LaborPaidGpmSalaryPaymentRow[];
}): LaborDifferenceTrendPoint[] {
  return laborTrendBuckets(rangeStart, rangeEndExclusive).map((bucket) => {
    const bucketDashboard = buildProfitabilityDashboard({
      centerId: undefined,
      centers,
      inventoryItems: [],
      inventoryLots: [],
      nonInventoryExpenses: [],
      orderItems,
      orders,
      productId: undefined,
      productionRunInputs: [],
      productionRuns,
      products,
      rangeEndExclusive: bucket.endExclusive,
      rangeStart: bucket.start,
      recipes: [],
      shortageMovements: [],
    });
    const bucketEntries = entries.filter((entry) => dateInRange(entry.clock_in_at, bucket.start, bucket.endExclusive));
    const bucketSalaryPayments = salaryPayments
      .map((payment) => ({
        ...payment,
        paid_at: payment.paid_at ?? bucket.start.toISOString(),
        salary_pay_cents: salaryPaymentCentsForBucket({
          bucketEndExclusive: bucket.endExclusive,
          bucketStart: bucket.start,
          payment,
          rangeEndExclusive,
          rangeStart,
        }),
      }))
      .filter((payment) => normalizeReportNumber(payment.salary_pay_cents) > 0);
    const summary = buildLaborPaidGpmSummary({
      allocations,
      current: bucketDashboard.current,
      entries: bucketEntries,
      overtimeContextEntries,
      productionRunLaborCogsCents: bucketDashboard.productionSummary.laborCostCents,
      productionRuns,
      salaryPayments: bucketSalaryPayments,
    });

    return {
      ...bucket,
      actualLaborPaidCents: summary.actualLaborPaidCents,
      laborDifferenceCents: summary.laborDifferenceCents,
      productionRunLaborCogsCents: summary.productionRunLaborCogsCents,
      shippedLaborCogsCents: summary.shippedLaborCogsCents,
    };
  });
}

function LaborDifferenceTrendChart({ points }: { points: LaborDifferenceTrendPoint[] }) {
  if (!points.length) return <EmptyState message="No labor difference data found for the selected range." />;

  const values = points.map((point) => point.laborDifferenceCents);
  const maxValue = Math.max(...values, 0);
  const minValue = Math.min(...values, 0);
  const valueRange = maxValue - minValue;
  const domainPadding = valueRange > 0 ? valueRange * 0.14 : 100;
  const domainMin = minValue - domainPadding;
  const domainMax = maxValue + domainPadding;
  const width = 760;
  const height = 260;
  const chartLeft = 74;
  const chartRight = 22;
  const chartTop = 24;
  const chartBottom = 42;
  const chartWidth = width - chartLeft - chartRight;
  const chartHeight = height - chartTop - chartBottom;
  const xFor = (index: number) => chartLeft + (points.length === 1 ? chartWidth / 2 : (index / (points.length - 1)) * chartWidth);
  const yFor = (value: number) => chartTop + ((domainMax - value) / (domainMax - domainMin || 1)) * chartHeight;
  const path = points
    .map((point, index) => `${index === 0 ? 'M' : 'L'} ${xFor(index).toFixed(2)} ${yFor(point.laborDifferenceCents).toFixed(2)}`)
    .join(' ');
  const zeroY = yFor(0);
  const lastPoint = points[points.length - 1];
  const highPoint = points.reduce((best, point) => point.laborDifferenceCents > best.laborDifferenceCents ? point : best, points[0]);
  const lowPoint = points.reduce((best, point) => point.laborDifferenceCents < best.laborDifferenceCents ? point : best, points[0]);
  const stroke = lastPoint.laborDifferenceCents <= 0 ? '#0f766e' : '#be123c';
  const labelIndexes = [...new Set([0, Math.floor((points.length - 1) / 2), points.length - 1])];
  const axisLabels = [
    { id: 'max', value: maxValue },
    { id: 'zero', value: 0 },
    { id: 'min', value: minValue },
  ].filter((label, index, labels) => labels.findIndex((candidate) => Math.round(candidate.value) === Math.round(label.value)) === index);

  return (
    <section className="card space-y-4">
      <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">Labor difference trend</p>
          <h2 className="mt-2 text-xl font-semibold text-slate-950">Labor difference over time</h2>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-500">Completed production payroll minus production run labor COGS, before deferred pay accrual, bucketed across the selected range.</p>
        </div>
        <div className="grid w-full gap-3 sm:grid-cols-3 xl:w-auto xl:min-w-[36rem]">
          <div className="min-w-0 rounded-xl border border-slate-200/70 bg-white/60 px-4 py-3">
            <p className="whitespace-nowrap text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">Latest</p>
            <p className="mt-2 whitespace-nowrap text-lg font-semibold tabular-nums tracking-tight text-slate-950">{signedMoney(lastPoint.laborDifferenceCents)}</p>
            <p className="mt-1 text-xs text-slate-500">{lastPoint.label}</p>
          </div>
          <div className="min-w-0 rounded-xl border border-slate-200/70 bg-white/60 px-4 py-3">
            <p className="whitespace-nowrap text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">High</p>
            <p className="mt-2 whitespace-nowrap text-lg font-semibold tabular-nums tracking-tight text-slate-950">{signedMoney(highPoint.laborDifferenceCents)}</p>
            <p className="mt-1 text-xs text-slate-500">{highPoint.label}</p>
          </div>
          <div className="min-w-0 rounded-xl border border-slate-200/70 bg-white/60 px-4 py-3">
            <p className="whitespace-nowrap text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">Low</p>
            <p className="mt-2 whitespace-nowrap text-lg font-semibold tabular-nums tracking-tight text-slate-950">{signedMoney(lowPoint.laborDifferenceCents)}</p>
            <p className="mt-1 text-xs text-slate-500">{lowPoint.label}</p>
          </div>
        </div>
      </div>

      <div className="overflow-x-auto">
        <svg
          aria-label="Labor difference over time"
          className="h-72 w-full min-w-[42rem]"
          role="img"
          viewBox={`0 0 ${width} ${height}`}
        >
          <line x1={chartLeft} x2={width - chartRight} y1={yFor(maxValue)} y2={yFor(maxValue)} stroke="#e2e8f0" strokeDasharray="4 8" />
          <line x1={chartLeft} x2={width - chartRight} y1={zeroY} y2={zeroY} stroke="#94a3b8" strokeWidth="1.2" />
          <line x1={chartLeft} x2={width - chartRight} y1={yFor(minValue)} y2={yFor(minValue)} stroke="#e2e8f0" strokeDasharray="4 8" />
          {axisLabels.map((label) => (
            <text key={label.id} x={chartLeft - 10} y={yFor(label.value) + 4} textAnchor="end" className="fill-slate-500 text-[11px] font-semibold">
              {signedMoney(label.value)}
            </text>
          ))}
          <path d={path} fill="none" stroke={stroke} strokeLinecap="round" strokeLinejoin="round" strokeWidth="4" />
          {points.map((point, index) => (
            <circle key={point.id} cx={xFor(index)} cy={yFor(point.laborDifferenceCents)} r="4.5" fill="#ffffff" stroke={stroke} strokeWidth="3" />
          ))}
          {labelIndexes.map((index) => (
            <text key={points[index].id} x={xFor(index)} y={height - 12} textAnchor={index === 0 ? 'start' : index === points.length - 1 ? 'end' : 'middle'} className="fill-slate-500 text-[11px] font-semibold">
              {points[index].label}
            </text>
          ))}
        </svg>
      </div>

      <div className="grid gap-2 text-xs text-slate-500 sm:grid-cols-3 xl:grid-cols-6">
        {points.slice(-6).map((point) => (
          <div key={`${point.id}-summary`} className="rounded-xl bg-white/55 px-3 py-2 text-center">
            <div className="font-semibold text-slate-700">{point.label}</div>
            <div className="mt-1 whitespace-nowrap tabular-nums">{signedMoney(point.laborDifferenceCents)}</div>
          </div>
        ))}
      </div>
    </section>
  );
}

function LaborPaidGpmReport({
  summary,
  trend,
}: {
  summary: ReturnType<typeof buildLaborPaidGpmSummary>;
  trend: LaborDifferenceTrendPoint[];
}) {
  const gpmDelta = summary.actualLaborGpmPercent - summary.shippedGpmPercent;
  const gpmDeltaLabel = `${gpmDelta > 0 ? '+' : ''}${number(gpmDelta, 1)}`;
  const reviewCount = summary.unlockedProductionEntryCount + summary.unapprovedProductionEntryCount;
  const comparisonRows = [
    {
      label: 'Revenue',
      shipped: money(summary.revenueCents),
      actual: money(summary.revenueCents),
      accrued: money(summary.revenueCents),
    },
    {
      label: 'COGS before labor',
      shipped: money(summary.totalCogsBeforeLaborCents),
      actual: money(summary.totalCogsBeforeLaborCents),
      accrued: money(summary.totalCogsBeforeLaborCents),
    },
    {
      label: 'Labor',
      shipped: money(summary.shippedLaborCogsCents),
      actual: money(summary.actualLaborPaidCents),
      accrued: money(summary.accruedLaborCostCents),
    },
    {
      label: 'Total COGS',
      shipped: money(summary.shippedTotalCogsCents),
      actual: money(summary.actualTotalCogsCents),
      accrued: money(summary.accrualTotalCogsCents),
    },
    {
      label: 'Gross profit',
      shipped: money(summary.shippedGrossProfitCents),
      actual: money(summary.actualGrossProfitCents),
      accrued: money(summary.accrualGrossProfitCents),
    },
    {
      label: 'GPM',
      shipped: `${number(summary.shippedGpmPercent, 1)}%`,
      actual: `${number(summary.actualLaborGpmPercent, 1)}%`,
      accrued: `${number(summary.accrualGpmPercent, 1)}%`,
    },
  ];

  return (
    <section className="space-y-6">
      <SectionHeading
        eyebrow="Payroll labor GPM"
        title="Production payroll margin"
        subtitle="Compares shipped-order GPM with completed Production-tagged hourly payroll and recorded salary for the selected work period. Completed wages include shifts awaiting approval or payment."
      />

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <StatTile label="Revenue" value={money(summary.revenueCents)} detail="Shipped order revenue in the selected range." />
        <StatTile label="Shipped-COGS GPM" value={`${number(summary.shippedGpmPercent, 1)}%`} detail={`${money(summary.shippedGrossProfitCents)} gross profit using order-line COGS.`} />
        <StatTile label="Payroll GPM Before Deferred Pay" value={`${number(summary.actualLaborGpmPercent, 1)}%`} detail={`${gpmDeltaLabel} points versus shipped-COGS GPM.`} />
        <StatTile label="Completed Payroll Labor" value={money(summary.actualLaborPaidCents)} detail={`${money(summary.hourlyLaborPaidCents)} hourly and ${money(summary.salaryLaborPaidCents)} recorded salary. This is a work-period cost, not confirmed cash paid.`} />
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <StatTile label="Shipped Labor COGS" value={money(summary.shippedLaborCogsCents)} detail="Labor already recognized on shipped order lines." />
        <StatTile label="Labor Difference Before Deferred Pay" value={signedMoney(summary.laborDifferenceCents)} detail="Completed production payroll minus production run labor COGS." />
        <StatTile label="Production Hours" value={`${number(summary.productionHours, 2)} hrs`} detail={`${number(summary.hourlyEntryCount)} completed Production-tagged time entr${summary.hourlyEntryCount === 1 ? 'y' : 'ies'}.`} />
        <StatTile label="Production Run Labor COGS" value={money(summary.productionRunLaborCogsCents)} detail="Actual labor stored on production runs in the range." />
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <StatTile label="Deferred Production Pay Earned" value={money(summary.deferredProductionAccruedCents)} detail="Additional production compensation earned in this period, regardless of payout date." />
        <StatTile label="Production Labor Including Deferred Pay" value={money(summary.accruedLaborCostCents)} detail="Completed payroll plus deferred production expense. Other labor tags remain operating expenses in Accounting." />
        <StatTile label="GPM Including Deferred Production Pay" value={`${number(summary.accrualGpmPercent, 1)}%`} detail={`${money(summary.accrualGrossProfitCents)} gross profit in this labor-cost comparison. Deferred payouts settle the payable without adding another expense.`} />
      </div>

      <LaborDifferenceTrendChart points={trend} />

      {reviewCount ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 text-sm leading-6 text-amber-900">
          {summary.unlockedProductionEntryCount ? `${number(summary.unlockedProductionEntryCount)} Production time entr${summary.unlockedProductionEntryCount === 1 ? 'y is' : 'ies are'} not locked. ` : ''}
          {summary.unapprovedProductionEntryCount ? `${number(summary.unapprovedProductionEntryCount)} Production time entr${summary.unapprovedProductionEntryCount === 1 ? 'y is' : 'ies are'} not approved or locked. ` : ''}
          Review payroll if this period should be final.
        </div>
      ) : null}

      <section className="card space-y-4">
        <h2 className="text-xl font-semibold text-slate-950">GPM comparison</h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[42rem] border-separate border-spacing-y-2 text-left text-sm">
            <thead>
              <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
                <th className="px-4 py-2">Line</th>
                <th className="px-4 py-2 text-right">Normal reports GPM</th>
                <th className="px-4 py-2 text-right">Completed payroll</th>
                <th className="px-4 py-2 text-right">Including deferred production pay</th>
              </tr>
            </thead>
            <tbody>
              {comparisonRows.map((row) => (
                <tr key={row.label} className="bg-white/70">
                  <td className="rounded-l-xl px-4 py-3 font-semibold text-slate-950">{row.label}</td>
                  <td className="px-4 py-3 text-right text-slate-700">{row.shipped}</td>
                  <td className="px-4 py-3 text-right text-slate-700">{row.actual}</td>
                  <td className="rounded-r-xl px-4 py-3 text-right font-semibold text-slate-950">{row.accrued}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </section>
  );
}

function ProductionCogsTable({ rows }: { rows: ReturnType<typeof buildProfitabilityDashboard>['productionRows'] }) {
  if (!rows.length) return <EmptyState message="No production runs found for the selected range." />;

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[72rem] border-separate border-spacing-y-2 text-left text-sm">
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
            <th className="px-4 py-2">Product</th>
            <th className="px-4 py-2">Produced</th>
            <th className="px-4 py-2 text-right">Qty</th>
            <th className="px-4 py-2 text-right">Actual cost</th>
            <th className="px-4 py-2 text-right">Estimated cost</th>
            <th className="px-4 py-2 text-right">Variance</th>
            <th className="px-4 py-2 text-right">Material</th>
            <th className="px-4 py-2 text-right">Labor</th>
            <th className="px-4 py-2 text-right">Fixed</th>
            <th className="px-4 py-2 text-right">Usage variance</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, ROW_LIMIT).map((row) => (
            <tr key={row.id} className="bg-white/65">
              <td className="rounded-l-xl px-4 py-3 font-semibold text-slate-950">{row.productName}</td>
              <td className="px-4 py-3 text-slate-700">{dateLabel(row.producedAt, 'Unknown')}</td>
              <td className="px-4 py-3 text-right text-slate-700">{quantity(row.quantityProduced)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{money(row.actualCostCents)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{money(row.estimatedCostCents)}</td>
              <td className={`px-4 py-3 text-right font-semibold ${row.varianceCents <= 0 ? 'text-teal-800' : 'text-rose-700'}`}>{signedMoney(row.varianceCents)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{money(row.materialCostCents)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{money(row.laborCostCents)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{money(row.fixedCostCents)}</td>
              <td className="rounded-r-xl px-4 py-3 text-right text-slate-700">{quantity(row.materialUsageVarianceQty)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CoffeeSoldByRawMaterialGrid({ summary }: { summary: CoffeeSoldByRawMaterialSummary }) {
  if (!summary.weightedLineCount) {
    return <EmptyState message="No shipped coffee pounds could be calculated for the selected range." />;
  }

  return (
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
      <StatTile
        label="Coffee Pounds Sold"
        value={`${pounds(summary.totalPoundsSold)} lb`}
        detail={`${number(summary.weightedLineCount)} weighted shipped line${summary.weightedLineCount === 1 ? '' : 's'}.`}
      />
      {summary.rows.map((row) => (
        <StatTile
          key={row.id}
          label={row.label}
          value={`${pounds(row.poundsSold)} lb`}
          detail={`${number(row.lineCount)} shipped line${row.lineCount === 1 ? '' : 's'} from ${number(row.productCount)} product${row.productCount === 1 ? '' : 's'}.`}
        />
      ))}
    </div>
  );
}

function InventoryValueTable({ rows }: { rows: ReturnType<typeof buildProfitabilityDashboard>['inventoryRows'] }) {
  if (!rows.length) return <EmptyState message="No inventory value data found." />;

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[62rem] border-separate border-spacing-y-2 text-left text-sm">
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
            <th className="px-4 py-2">Item</th>
            <th className="px-4 py-2">Type</th>
            <th className="px-4 py-2 text-right">Qty on hand</th>
            <th className="px-4 py-2 text-right">Inventory value</th>
            <th className="px-4 py-2 text-right">Avg cost</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, ROW_LIMIT).map((row) => (
            <tr key={row.id} className="bg-white/65">
              <td className="rounded-l-xl px-4 py-3 font-semibold text-slate-950">{row.name}</td>
              <td className="px-4 py-3 text-slate-700">{row.itemType.replaceAll('_', ' ')}</td>
              <td className={`px-4 py-3 text-right font-semibold ${row.quantityOnHand < 0 ? 'text-rose-700' : 'text-slate-700'}`}>{quantity(row.quantityOnHand)} {row.unitLabel}</td>
              <td className={`px-4 py-3 text-right font-semibold ${row.valueCents < 0 ? 'text-rose-700' : 'text-slate-950'}`}>{money(row.valueCents)}</td>
              <td className="rounded-r-xl px-4 py-3 text-right text-slate-700">{money(row.averageUnitCostCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function InventoryAdjustmentCategoryTable({ rows }: { rows: InventoryAdjustmentCategoryRow[] }) {
  if (!rows.length) return <EmptyState message="No inventory adjustments found for the selected range." />;

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[54rem] border-separate border-spacing-y-2 text-left text-sm">
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
            <th className="px-4 py-2">Category</th>
            <th className="px-4 py-2 text-right">Adjustments</th>
            <th className="px-4 py-2 text-right">Items affected</th>
            <th className="px-4 py-2 text-right">Added value</th>
            <th className="px-4 py-2 text-right">Removed value</th>
            <th className="px-4 py-2 text-right">Net impact</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.type} className="bg-white/65">
              <td className="rounded-l-xl px-4 py-3 font-semibold text-slate-950">{row.label}</td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.adjustmentCount)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.itemCount)}</td>
              <td className="px-4 py-3 text-right font-semibold text-emerald-700">{money(row.addedCents)}</td>
              <td className="px-4 py-3 text-right font-semibold text-rose-700">{money(row.removedCents)}</td>
              <td className={`rounded-r-xl px-4 py-3 text-right font-semibold ${row.netCents >= 0 ? 'text-teal-800' : 'text-rose-700'}`}>{signedMoney(row.netCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function InventoryAdjustmentItemTable({ rows }: { rows: InventoryAdjustmentItemRow[] }) {
  if (!rows.length) return <EmptyState message="No item-level adjustments found for the selected range." />;

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[86rem] border-separate border-spacing-y-2 text-left text-sm">
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
            <th className="px-4 py-2">Item</th>
            <th className="px-4 py-2">Category</th>
            <th className="px-4 py-2">Reasons</th>
            <th className="px-4 py-2 text-right">Adjustments</th>
            <th className="px-4 py-2 text-right">Added qty</th>
            <th className="px-4 py-2 text-right">Removed qty</th>
            <th className="px-4 py-2 text-right">Net qty</th>
            <th className="px-4 py-2 text-right">Added value</th>
            <th className="px-4 py-2 text-right">Removed value</th>
            <th className="px-4 py-2 text-right">Net impact</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={`${row.itemType}-${row.itemName}`} className="bg-white/65">
              <td className="rounded-l-xl px-4 py-3 font-semibold text-slate-950">{row.itemName}</td>
              <td className="px-4 py-3 text-slate-700">{row.itemTypeLabel}</td>
              <td className="px-4 py-3 text-slate-700">{row.topReasons || 'Adjustment'}</td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.adjustmentCount)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{quantity(row.addedQuantity)} {row.unit}</td>
              <td className="px-4 py-3 text-right text-slate-700">{quantity(row.removedQuantity)} {row.unit}</td>
              <td className={`px-4 py-3 text-right font-semibold ${row.netQuantity >= 0 ? 'text-slate-700' : 'text-rose-700'}`}>
                {row.netQuantity > 0 ? '+' : ''}{quantity(row.netQuantity)} {row.unit}
              </td>
              <td className="px-4 py-3 text-right font-semibold text-emerald-700">{money(row.addedCents)}</td>
              <td className="px-4 py-3 text-right font-semibold text-rose-700">{money(row.removedCents)}</td>
              <td className={`rounded-r-xl px-4 py-3 text-right font-semibold ${row.netCents >= 0 ? 'text-teal-800' : 'text-rose-700'}`}>{signedMoney(row.netCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function InventoryAdjustmentDetailTable({ rows }: { rows: InventoryAdjustmentDetailRow[] }) {
  if (!rows.length) return <EmptyState message="No adjustment log entries found for the selected range." />;

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[82rem] border-separate border-spacing-y-2 text-left text-sm">
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
            <th className="px-4 py-2">Recorded</th>
            <th className="px-4 py-2">Item</th>
            <th className="px-4 py-2">Category</th>
            <th className="px-4 py-2">Reason</th>
            <th className="px-4 py-2">Notes</th>
            <th className="px-4 py-2 text-right">Quantity</th>
            <th className="px-4 py-2 text-right">Unit cost</th>
            <th className="px-4 py-2 text-right">Dollar impact</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={`${row.itemName}-${row.recordedAt?.toISOString() ?? index}-${index}`} className="bg-white/65">
              <td className="rounded-l-xl px-4 py-3 text-slate-700">{row.recordedAt ? dateLabel(row.recordedAt) : 'Unknown'}</td>
              <td className="px-4 py-3 font-semibold text-slate-950">{row.itemName}</td>
              <td className="px-4 py-3 text-slate-700">{row.itemTypeLabel}</td>
              <td className="px-4 py-3 text-slate-700">{row.reason}</td>
              <td className="px-4 py-3 text-slate-700">{row.notes || '—'}</td>
              <td className={`px-4 py-3 text-right font-semibold ${row.quantityChange >= 0 ? 'text-teal-800' : 'text-rose-700'}`}>
                {row.quantityChange > 0 ? '+' : ''}{quantity(row.quantityChange)} {row.unit}
              </td>
              <td className="px-4 py-3 text-right text-slate-700">{money(row.unitCostCents)}</td>
              <td className={`rounded-r-xl px-4 py-3 text-right font-semibold ${row.amountCents >= 0 ? 'text-teal-800' : 'text-rose-700'}`}>{signedMoney(row.amountCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FixedExpenseTable({ rows }: { rows: ReturnType<typeof buildProfitabilityDashboard>['fixedExpenseComparisonRows'] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[44rem] border-separate border-spacing-y-2 text-left text-sm">
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
            <th className="px-4 py-2">Expense</th>
            <th className="px-4 py-2 text-right">Recipe COGS used</th>
            <th className="px-4 py-2 text-right">Spend recorded</th>
            <th className="px-4 py-2 text-right">Spend variance</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label} className="bg-white/65">
              <td className="rounded-l-xl px-4 py-3 font-semibold text-slate-950">{row.label}</td>
              <td className="px-4 py-3 text-right text-slate-700">{money(row.imputedCogsCents)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{money(row.expenseSpendCents)}</td>
              <td className={`rounded-r-xl px-4 py-3 text-right font-semibold ${row.varianceCents <= 0 ? 'text-teal-800' : 'text-rose-700'}`}>{signedMoney(row.varianceCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function simulatorItemTypeLabel(value: string) {
  if (value === 'raw_coffee') return 'Raw coffee';
  if (value === 'material_supply' || value === 'supply') return 'Materials & supplies';
  return value.replaceAll('_', ' ');
}

function SimulatorInputTable({
  emptyMessage = 'No recipe material inputs were found for the selected shipped orders.',
  overrides,
  rows,
}: {
  emptyMessage?: string;
  overrides: Map<string, number>;
  rows: GrossProfitSimulatorInputRow[];
}) {
  if (!rows.length) return <EmptyState message={emptyMessage} />;

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[84rem] border-separate border-spacing-y-2 text-left text-sm">
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
            <th className="px-4 py-2">Input</th>
            <th className="px-4 py-2">Type</th>
            <th className="px-4 py-2 text-right">Usage</th>
            <th className="px-4 py-2 text-right">Current unit cost</th>
            <th className="px-4 py-2 text-right">Scenario unit cost</th>
            <th className="px-4 py-2 text-right">Override unit cost</th>
            <th className="px-4 py-2 text-right">Scenario COGS</th>
            <th className="px-4 py-2 text-right">Profit impact</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className="bg-white/65">
              <td className="rounded-l-xl px-4 py-3">
                <p className="font-semibold text-slate-950">{row.name}</p>
                <p className="mt-1 text-xs text-slate-500">
                  {row.sku ? `${row.sku} - ` : ''}{number(row.productCount)} product{row.productCount === 1 ? '' : 's'}
                </p>
              </td>
              <td className="px-4 py-3 text-slate-700">{simulatorItemTypeLabel(row.itemType)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{quantity(row.quantityUsed)} {row.baseUnit}</td>
              <td className="px-4 py-3 text-right text-slate-700">{unitMoney(row.actualUnitCostCents)}</td>
              <td className="px-4 py-3 text-right font-semibold text-slate-950">{unitMoney(row.simulatedUnitCostCents)}</td>
              <td className="px-4 py-3 text-right">
                <input
                  className="input ml-auto w-32 text-right"
                  name={`sim_item_${row.id}`}
                  placeholder={(row.actualUnitCostCents / 100).toFixed(4)}
                  step="0.0001"
                  min="0"
                  type="number"
                  defaultValue={unitCostInputValue(overrides, row.id)}
                />
              </td>
              <td className="px-4 py-3 text-right text-slate-700">{money(row.simulatedCostCents)}</td>
              <td className={`rounded-r-xl px-4 py-3 text-right font-semibold ${row.grossProfitImpactCents >= 0 ? 'text-teal-800' : 'text-rose-700'}`}>{signedMoney(row.grossProfitImpactCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SimulatorLaborTable({
  laborMinutesOverrides,
  laborRateOverrides,
  rows,
}: {
  laborMinutesOverrides: Map<string, number>;
  laborRateOverrides: Map<string, number>;
  rows: GrossProfitSimulatorLaborRow[];
}) {
  if (!rows.length) return <EmptyState message="No products with shipped order lines were found for the selected simulator range." />;

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[92rem] border-separate border-spacing-y-2 text-left text-sm">
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
            <th className="px-4 py-2">Product</th>
            <th className="px-4 py-2 text-right">Units</th>
            <th className="px-4 py-2 text-right">Current minutes</th>
            <th className="px-4 py-2 text-right">Scenario minutes</th>
            <th className="px-4 py-2 text-right">Current rate/hr</th>
            <th className="px-4 py-2 text-right">Scenario rate/hr</th>
            <th className="px-4 py-2 text-right">Scenario labor COGS</th>
            <th className="px-4 py-2 text-right">Profit impact</th>
            <th className="px-4 py-2 text-right">Unpriced lines</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className="bg-white/65">
              <td className="rounded-l-xl px-4 py-3">
                <p className="font-semibold text-slate-950">{row.name}</p>
                <p className="mt-1 text-xs text-slate-500">{number(row.lineCount)} shipped line{row.lineCount === 1 ? '' : 's'} - {money(row.revenueCents)} revenue</p>
              </td>
              <td className="px-4 py-3 text-right text-slate-700">{quantity(row.unitsSold)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{row.hasRecipe ? quantity(row.baselineLaborMinutes) : 'No recipe'}</td>
              <td className="px-4 py-3 text-right">
                <input
                  className="input ml-auto w-32 text-right"
                  disabled={!row.hasRecipe}
                  min="0"
                  name={`sim_labor_minutes_${row.id}`}
                  placeholder={row.hasRecipe ? String(Number(row.simulatedLaborMinutes.toFixed(4))) : ''}
                  step="0.01"
                  type="number"
                  defaultValue={laborMinutesInputValue(laborMinutesOverrides, row.id)}
                />
              </td>
              <td className="px-4 py-3 text-right text-slate-700">{row.hasRecipe ? money(row.baselineLaborRateCents) : 'No recipe'}</td>
              <td className="px-4 py-3 text-right">
                <input
                  className="input ml-auto w-32 text-right"
                  disabled={!row.hasRecipe}
                  min="0"
                  name={`sim_labor_rate_${row.id}`}
                  placeholder={row.hasRecipe ? String(Number((row.simulatedLaborRateCents / 100).toFixed(4))) : ''}
                  step="0.01"
                  type="number"
                  defaultValue={laborRateInputValue(laborRateOverrides, row.id)}
                />
              </td>
              <td className="px-4 py-3 text-right text-slate-700">{money(row.simulatedLaborCents)}</td>
              <td className={`px-4 py-3 text-right font-semibold ${row.grossProfitImpactCents >= 0 ? 'text-teal-800' : 'text-rose-700'}`}>{signedMoney(row.grossProfitImpactCents)}</td>
              <td className="rounded-r-xl px-4 py-3 text-right text-slate-700">{number(row.unresolvedLineCount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SimulatorProductTable({ rows }: { rows: GrossProfitSimulatorProductRow[] }) {
  if (!rows.length) return <EmptyState message="No simulated product rows found for the selected month." />;

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[104rem] border-separate border-spacing-y-2 text-left text-sm">
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
            <th className="px-4 py-2">Product</th>
            <th className="px-4 py-2 text-right">Units</th>
            <th className="px-4 py-2 text-right">Pounds</th>
            <th className="px-4 py-2 text-right">Revenue</th>
            <th className="px-4 py-2 text-right">Scenario revenue</th>
            <th className="px-4 py-2 text-right">Actual GP</th>
            <th className="px-4 py-2 text-right">Scenario material/supply</th>
            <th className="px-4 py-2 text-right">Scenario labor</th>
            <th className="px-4 py-2 text-right">Simulated GP</th>
            <th className="px-4 py-2 text-right">Profit impact</th>
            <th className="px-4 py-2 text-right">Unweighted</th>
            <th className="px-4 py-2 text-right">Unpriced lines</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, ROW_LIMIT).map((row) => (
            <tr key={row.id} className="bg-white/65">
              <td className="rounded-l-xl px-4 py-3 font-semibold text-slate-950">{row.name}</td>
              <td className="px-4 py-3 text-right text-slate-700">{quantity(row.unitsSold)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{pounds(row.coffeePoundsSold)} lb</td>
              <td className="px-4 py-3 text-right text-slate-700">{money(row.revenueCents)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{money(row.simulatedRevenueCents)}</td>
              <td className={`px-4 py-3 text-right font-semibold ${row.actualGrossProfitCents >= 0 ? 'text-teal-800' : 'text-rose-700'}`}>{money(row.actualGrossProfitCents)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{money(row.simulatedMaterialCents)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{money(row.simulatedLaborCents)}</td>
              <td className={`px-4 py-3 text-right font-semibold ${row.simulatedGrossProfitCents >= 0 ? 'text-teal-800' : 'text-rose-700'}`}>{money(row.simulatedGrossProfitCents)}</td>
              <td className={`px-4 py-3 text-right font-semibold ${row.grossProfitImpactCents >= 0 ? 'text-teal-800' : 'text-rose-700'}`}>{signedMoney(row.grossProfitImpactCents)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.unweightedLineCount)}</td>
              <td className="rounded-r-xl px-4 py-3 text-right text-slate-700">{number(row.unresolvedLineCount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function GrossProfitSimulatorReport({
  detailPage,
  activeTab,
  centerId,
  dashboard,
  laborPercentDelta,
  laborMinutesOverrides,
  laborRateOverrides,
  materialSupplyPercentDelta,
  monthValue,
  overrides,
  productId,
  rangeEndInput,
  rangeStartInput,
  rawCoffeePercentDelta,
  resetHref,
  salesRepId,
  scenarioPricePerPoundCents,
}: {
  detailPage: number;
  activeTab: SimulatorTab;
  centerId?: string;
  dashboard: GrossProfitSimulatorDashboard;
  laborPercentDelta: number;
  laborMinutesOverrides: Map<string, number>;
  laborRateOverrides: Map<string, number>;
  materialSupplyPercentDelta: number;
  monthValue: string;
  overrides: Map<string, number>;
  productId?: string;
  rangeEndInput: string;
  rangeStartInput: string;
  rawCoffeePercentDelta: number;
  resetHref: string;
  salesRepId?: string;
  scenarioPricePerPoundCents?: number;
}) {
  const rawCoffeeRows = dashboard.inputRows.filter((row) => row.itemType === 'raw_coffee');
  const materialSupplyRows = dashboard.inputRows.filter((row) => row.itemType === 'material_supply' || row.itemType === 'supply');

  return (
    <>
      <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
        <StatTile label="Total Revenue" value={money(dashboard.revenueCents)} detail={`${signedMoney(dashboard.revenueImpactCents)} scenario revenue change.`} />
        <StatTile label="Simulated Revenue" value={money(dashboard.simulatedRevenueCents)} detail="Weighted coffee lines use the scenario price per pound." />
        <StatTile label="Pounds Sold" value={`${pounds(dashboard.coffeePoundsSold)} lb`} detail={`${money(dashboard.weightedRevenueCents)} weighted coffee revenue.`} />
        <StatTile label="Avg Price / lb Sold" value={money(dashboard.actualPricePerPoundCents)} detail={`${number(dashboard.unweightedLineCount)} unweighted line${dashboard.unweightedLineCount === 1 ? '' : 's'}.`} />
        <StatTile label="Actual Gross Profit" value={money(dashboard.actualGrossProfitCents)} detail={`${percent(dashboard.actualMarginPercent).replace('+', '')} actual margin.`} />
        <StatTile label="Simulated Gross Profit" value={money(dashboard.simulatedGrossProfitCents)} detail={`${percent(dashboard.simulatedMarginPercent).replace('+', '')} simulated margin.`} />
        <StatTile label="Profit Change" value={signedMoney(dashboard.grossProfitChangeCents)} detail={`${number(dashboard.orderCount)} shipped order${dashboard.orderCount === 1 ? '' : 's'} in scenario.`} />
        <StatTile label="Material/Supply COGS" value={money(dashboard.simulatedMaterialSupplyCents)} detail={`${signedMoney(dashboard.simulatedMaterialSupplyCents - dashboard.actualMaterialSupplyCents)} versus actual material and box-supply COGS.`} />
        <StatTile label="Labor COGS" value={money(dashboard.simulatedLaborCents)} detail={`${signedMoney(dashboard.simulatedLaborCents - dashboard.actualLaborCents)} versus actual labor COGS.`} />
        <StatTile label="Unpriced Lines" value={number(dashboard.unresolvedLineCount)} detail="Lines without a usable recipe remain unchanged." />
      </section>

      <section className="card space-y-5">
        <SectionHeading
          eyebrow="Gross profit simulator"
          title="Labor and material what-if"
          subtitle="Recipe labor minutes, material costs, shipping box supplies, and weighted coffee-line revenue can move; tape, labels, shipping, processing, donation, and unweighted revenue stay actual."
          action={dashboard.appliedOverrideCount ? <span className="rounded-full bg-teal-50 px-3 py-1 text-sm font-semibold text-teal-800">{dashboard.appliedOverrideCount} override{dashboard.appliedOverrideCount === 1 ? '' : 's'}</span> : null}
        />
        <form>
          <input type="hidden" name="report" value="simulator" />
          <input type="hidden" name="detail_page" value={detailPage} />
          <input type="hidden" name="month" value={monthValue} />
          <input type="hidden" name="rangeStart" value={rangeStartInput} />
          <input type="hidden" name="rangeEnd" value={rangeEndInput} />
          {productId ? <input type="hidden" name="product" value={productId} /> : null}
          {centerId ? <input type="hidden" name="center" value={centerId} /> : null}
          {salesRepId ? <input type="hidden" name="sales_rep" value={salesRepId} /> : null}

          <div className="space-y-5 [&:has(#sim-tab-labor:checked)_.sim-tab-label-labor]:border-teal-200 [&:has(#sim-tab-labor:checked)_.sim-tab-label-labor]:bg-teal-50 [&:has(#sim-tab-labor:checked)_.sim-tab-label-labor]:text-teal-900 [&:has(#sim-tab-raw:checked)_.sim-tab-label-raw]:border-teal-200 [&:has(#sim-tab-raw:checked)_.sim-tab-label-raw]:bg-teal-50 [&:has(#sim-tab-raw:checked)_.sim-tab-label-raw]:text-teal-900 [&:has(#sim-tab-supplies:checked)_.sim-tab-label-supplies]:border-teal-200 [&:has(#sim-tab-supplies:checked)_.sim-tab-label-supplies]:bg-teal-50 [&:has(#sim-tab-supplies:checked)_.sim-tab-label-supplies]:text-teal-900">
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
              <label className="space-y-2 text-sm font-medium text-slate-700">
                Scenario price / lb sold
                <div className="relative">
                  <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-slate-500">$</span>
                  <input
                    className="input pl-7 text-right"
                    min="0"
                    name="sim_price_per_lb"
                    placeholder={dashboard.actualPricePerPoundCents > 0 ? String(Number((dashboard.actualPricePerPoundCents / 100).toFixed(2))) : ''}
                    step="0.01"
                    type="number"
                    defaultValue={pricePerPoundInputValue(scenarioPricePerPoundCents)}
                  />
                </div>
              </label>
              <StatTile label="Weighted Revenue" value={money(dashboard.weightedRevenueCents)} detail={`${pounds(dashboard.coffeePoundsSold)} lb from raw coffee recipes.`} />
              <StatTile label="Scenario Revenue Change" value={signedMoney(dashboard.revenueImpactCents)} detail={`${money(dashboard.simulatedRevenueCents)} simulated total revenue.`} />
              <StatTile label="Unweighted Lines" value={number(dashboard.unweightedLineCount)} detail="No raw coffee recipe weight found for price-per-pound." />
            </div>

            <input className="peer/labor sr-only" id="sim-tab-labor" name="sim_tab" type="radio" value="labor" defaultChecked={activeTab === 'labor'} />
            <input className="peer/raw sr-only" id="sim-tab-raw" name="sim_tab" type="radio" value="raw" defaultChecked={activeTab === 'raw'} />
            <input className="peer/supplies sr-only" id="sim-tab-supplies" name="sim_tab" type="radio" value="supplies" defaultChecked={activeTab === 'supplies'} />

            <div className="grid gap-2 sm:grid-cols-3" role="tablist" aria-label="Simulator categories">
              <label
                className="sim-tab-label-labor cursor-pointer rounded-xl border border-slate-200 bg-white/70 px-4 py-3 text-center text-sm font-semibold text-slate-700 transition-colors hover:border-teal-200 hover:text-teal-800 peer-checked/labor:border-teal-200 peer-checked/labor:bg-teal-50 peer-checked/labor:text-teal-900"
                htmlFor="sim-tab-labor"
              >
                Labor
              </label>
              <label
                className="sim-tab-label-raw cursor-pointer rounded-xl border border-slate-200 bg-white/70 px-4 py-3 text-center text-sm font-semibold text-slate-700 transition-colors hover:border-teal-200 hover:text-teal-800 peer-checked/raw:border-teal-200 peer-checked/raw:bg-teal-50 peer-checked/raw:text-teal-900"
                htmlFor="sim-tab-raw"
              >
                Raw Materials
              </label>
              <label
                className="sim-tab-label-supplies cursor-pointer rounded-xl border border-slate-200 bg-white/70 px-4 py-3 text-center text-sm font-semibold text-slate-700 transition-colors hover:border-teal-200 hover:text-teal-800 peer-checked/supplies:border-teal-200 peer-checked/supplies:bg-teal-50 peer-checked/supplies:text-teal-900"
                htmlFor="sim-tab-supplies"
              >
                Materials & Supplies
              </label>
            </div>

            <div className="hidden space-y-5 peer-checked/labor:block">
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                <label className="space-y-2 text-sm font-medium text-slate-700">
                  All labor minutes change
                  <PercentInput name="sim_labor_delta" defaultValue={laborPercentDelta} />
                </label>
                <StatTile label="Labor Impact" value={signedMoney(dashboard.laborImpactCents)} detail={`${money(dashboard.laborScenarioCents)} scenario recipe labor COGS.`} />
                <StatTile label="Scenario Labor COGS" value={money(dashboard.simulatedLaborCents)} detail={`${signedMoney(dashboard.simulatedLaborCents - dashboard.actualLaborCents)} versus actual labor COGS.`} />
                <StatTile label="Labor Products" value={number(dashboard.laborRows.length)} detail="Products with shipped lines in this simulator scope." />
              </div>
              <SimulatorLaborTable rows={dashboard.laborRows} laborMinutesOverrides={laborMinutesOverrides} laborRateOverrides={laborRateOverrides} />
            </div>

            <div className="hidden space-y-5 peer-checked/raw:block">
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                <label className="space-y-2 text-sm font-medium text-slate-700">
                  Raw coffee change
                  <PercentInput name="sim_raw_delta" defaultValue={rawCoffeePercentDelta} />
                </label>
                <StatTile label="Raw Coffee Impact" value={signedMoney(dashboard.rawCoffeeImpactCents)} detail={`${money(dashboard.rawCoffeeScenarioCents)} scenario raw coffee COGS.`} />
                <StatTile label="Raw Inputs" value={number(rawCoffeeRows.length)} detail="Active raw inputs; shipped usage is shown in the table." />
              </div>
              <SimulatorInputTable
                emptyMessage="No active raw coffee inputs were found."
                rows={rawCoffeeRows}
                overrides={overrides}
              />
            </div>

            <div className="hidden space-y-5 peer-checked/supplies:block">
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                <label className="space-y-2 text-sm font-medium text-slate-700">
                  Materials & supplies change
                  <PercentInput name="sim_material_delta" defaultValue={materialSupplyPercentDelta} />
                </label>
                <StatTile label="Supply Impact" value={signedMoney(dashboard.materialSupplyImpactCents)} detail={`${money(dashboard.materialSupplyScenarioCents)} scenario material and box-supply COGS.`} />
                <StatTile label="Supply Inputs" value={number(materialSupplyRows.length)} detail="Active materials and supplies; shipped usage is shown in the table." />
              </div>
              <SimulatorInputTable
                emptyMessage="No active materials or supplies were found."
                rows={materialSupplyRows}
                overrides={overrides}
              />
            </div>
          </div>

          <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center">
            <PendingSubmitButton className="btn-primary w-full sm:w-auto" label="Run simulation" pendingLabel="Running..." />
            <Link href={resetHref} className="btn-secondary w-full sm:w-auto">Clear simulation</Link>
          </div>
        </form>
      </section>

      <section className="card space-y-5">
        <SectionHeading
          eyebrow="Product impact"
          title="Which products move gross profit"
          subtitle="Product rows apply price-per-pound revenue, recipe-minute labor, material, and shipping-box supply scenarios while non-simulated COGS stay actual."
        />
        <SimulatorProductTable rows={limitReportDetailRows(dashboard.productRows, detailPage)} />
        <DetailRowLimitNotice total={dashboard.productRows.length} />
      </section>
    </>
  );
}

function prospectingRepLabel(repId: string, profilesById: Map<string, AdminRow>) {
  if (repId === UNASSIGNED_REP_ID) return 'Unassigned';
  if (repId === UNKNOWN_REP_ID) return 'Unknown rep';
  return adminLabel(profilesById.get(repId));
}

function prospectingRate(numerator: number, denominator: number) {
  return formatRateWithRatio(rate(numerator, denominator));
}

function ProspectingRepTable({
  profilesById,
  rows,
}: {
  profilesById: Map<string, AdminRow>;
  rows: ProspectingReportAggregate['reps'];
}) {
  if (!rows.length) return <EmptyState message="No prospecting activity found for the selected period and rep filter." />;

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[74rem] border-separate border-spacing-y-2 text-left text-sm">
        <caption className="sr-only">Prospecting activity and conversion rates by sales rep.</caption>
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
            <th className="px-4 py-2">Rep</th>
            <th className="px-4 py-2 text-right">New Leads</th>
            <th className="px-4 py-2 text-right">Calls</th>
            <th className="px-4 py-2 text-right">Live %</th>
            <th className="px-4 py-2 text-right">Samples</th>
            <th className="px-4 py-2 text-right">Calls → Sample</th>
            <th className="px-4 py-2 text-right">Won</th>
            <th className="px-4 py-2 text-right">Win %</th>
            <th className="px-4 py-2 text-right">Boxes</th>
            <th className="px-4 py-2 text-right">Sample COGS</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.rep_key} className="bg-white/65">
              <td className="rounded-l-xl px-4 py-3 font-semibold text-slate-950">{prospectingRepLabel(row.rep_key, profilesById)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.new_leads)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.calls)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{formatRatePercent(rate(row.live_contacts, row.calls).percent)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.sample_requests)}</td>
              <td className="px-4 py-3 text-right font-semibold text-slate-950">{formatRatePercent(rate(row.phone_sample_requests, row.calls).percent)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.deals_won)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{formatRatePercent(rate(row.deals_won, row.deals_won + row.deals_lost).percent)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{compactNumber(row.sample_boxes)}</td>
              <td className="rounded-r-xl px-4 py-3 text-right font-semibold text-slate-950">{money(row.sample_cogs_cents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ProspectingPipelineTable({ rows, total }: { rows: ProspectingReportAggregate['stages']; total: number }) {
  if (!total) return <EmptyState message="No current prospecting leads match the selected rep filter." />;

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[42rem] border-separate border-spacing-y-2 text-left text-sm">
        <caption className="sr-only">Current prospecting lead count and share by stage.</caption>
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
            <th className="px-4 py-2">Stage</th>
            <th className="px-4 py-2 text-right">Leads</th>
            <th className="px-4 py-2 text-right">Share</th>
          </tr>
        </thead>
        <tbody>
          {rows.filter((row) => row.count > 0).map((row) => (
            <tr key={row.stage} className="bg-white/65">
              <td className="rounded-l-xl px-4 py-3">
                <span className={`inline-flex rounded-full px-3 py-1 text-xs font-semibold ring-1 ${prospectingStageTone(row.stage)}`}>{stageLabel(row.stage)}</span>
              </td>
              <td className="px-4 py-3 text-right font-semibold text-slate-950">{number(row.count)}</td>
              <td className="rounded-r-xl px-4 py-3 text-right text-slate-700">{formatRatePercent(rate(row.count, total).percent)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ProspectingSourceTable({ rows }: { rows: ProspectingReportAggregate['sources'] }) {
  if (!rows.length) return <EmptyState message="No prospecting source rows found for the selected period." />;

  const labels: Record<string, string> = {
    lead_activity: 'Lead activity log',
    leads_created: 'Leads created',
    followup_blocks: 'Legacy follow-up blocks',
    prospecting_blocks: 'Legacy prospecting blocks',
    sample_box_runs: 'Sample box runs',
  };

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[70rem] border-separate border-spacing-y-2 text-left text-sm">
        <caption className="sr-only">Aggregated source rows used to build this Prospecting report.</caption>
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
            <th className="px-4 py-2">Source</th>
            <th className="px-4 py-2 text-right">Rows</th>
            <th className="px-4 py-2 text-right">Calls</th>
            <th className="px-4 py-2 text-right">Emails</th>
            <th className="px-4 py-2 text-right">Texts</th>
            <th className="px-4 py-2 text-right">Notes</th>
            <th className="px-4 py-2 text-right">Follow-ups</th>
            <th className="px-4 py-2 text-right">Samples</th>
            <th className="px-4 py-2 text-right">Won</th>
            <th className="px-4 py-2 text-right">Lost</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.source} className="bg-white/65">
              <td className="rounded-l-xl px-4 py-3 font-semibold text-slate-950">{labels[row.source] ?? row.source}</td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.source_rows)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.calls)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.emails)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.texts)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.notes)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.followups)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.sample_requests)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.deals_won)}</td>
              <td className="rounded-r-xl px-4 py-3 text-right text-slate-700">{number(row.deals_lost)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ProspectingChannelTable({ rows }: { rows: ProspectingReportAggregate['channels'] }) {
  if (!rows.length) return <EmptyState message="No channel activity was logged for the selected period." />;
  const labels: Record<string, string> = { phone: 'Call', email: 'Email', text: 'Text' };

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[68rem] border-separate border-spacing-y-2 text-left text-sm">
        <caption className="sr-only">Initial outreach, samples, follow-ups, and outcomes by channel.</caption>
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
            <th className="px-4 py-2">Channel</th>
            <th className="px-4 py-2 text-right">Attempts</th>
            <th className="px-4 py-2 text-right">Live contacts</th>
            <th className="px-4 py-2 text-right">Samples</th>
            <th className="px-4 py-2 text-right">Sample rate</th>
            <th className="px-4 py-2 text-right">Follow-ups</th>
            <th className="px-4 py-2 text-right">Won</th>
            <th className="px-4 py-2 text-right">Lost</th>
            <th className="px-4 py-2 text-right">Win rate</th>
          </tr>
        </thead>
        <tbody>
          {rows.filter((row) => ['phone', 'email', 'text'].includes(row.channel)).map((row) => (
            <tr key={row.channel} className="bg-white/65">
              <td className="rounded-l-xl px-4 py-3 font-semibold text-slate-950">{labels[row.channel] ?? row.channel}</td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.attempts)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{row.channel === 'phone' ? number(row.live_contacts) : '—'}</td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.sample_requests)}</td>
              <td className="px-4 py-3 text-right font-semibold text-slate-950">{formatRatePercent(rate(row.sample_requests, row.attempts).percent)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.followups)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.deals_won)}</td>
              <td className="px-4 py-3 text-right text-slate-700">{number(row.deals_lost)}</td>
              <td className="rounded-r-xl px-4 py-3 text-right text-slate-700">{formatRatePercent(rate(row.deals_won, row.deals_won + row.deals_lost).percent)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ProspectingPhoneFunnel({ period }: { period: ProspectingReportAggregate['period'] }) {
  const steps = [
    { label: 'Call attempts', value: period.call_attempts, detail: 'Initial phone outreach logged in the selected period.' },
    { label: 'Live contacts', value: period.live_contacts, detail: prospectingRate(period.live_contacts, period.call_attempts) },
    { label: 'Contact-sourced samples', value: period.live_contact_sample_requests, detail: prospectingRate(period.live_contact_sample_requests, period.live_contacts) },
  ];

  return (
    <div className="grid gap-3 sm:grid-cols-3" aria-label="Phone conversion funnel">
      {steps.map((step, index) => (
        <div key={step.label} className="relative rounded-xl border border-slate-200/80 bg-white/65 p-4">
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">Step {index + 1}</p>
          <p className="mt-2 font-semibold text-slate-950">{step.label}</p>
          <p className="mt-3 text-2xl font-semibold tracking-tight text-slate-950">{number(step.value)}</p>
          <p className="mt-1 text-sm text-slate-500">{step.detail}</p>
        </div>
      ))}
    </div>
  );
}

function ProspectingReport({
  profilesById,
  salesProfileId,
  summary,
}: {
  profilesById: Map<string, AdminRow>;
  salesProfileId: string | null;
  summary: ProspectingReportAggregate;
}) {
  const period = summary.period;
  const pipeline = summary.pipeline_snapshot;
  const selectedRepName = salesProfileId ? prospectingRepLabel(salesProfileId, profilesById) : 'all reps';
  const averageSampleCost = period.sample_boxes > 0 ? money(period.sample_cogs_cents / period.sample_boxes) : '—';
  const touchedLeadSampleRate = rate(period.sample_requests, period.tracked_unique_leads);

  return (
    <>
      <section className="space-y-5">
        <SectionHeading
          eyebrow="Selected period"
          title="Selected-period performance"
          subtitle={`Exact activity and outcomes recorded for ${selectedRepName}. Percentages include their raw numerator and denominator.`}
        />
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <StatTile label="New Leads" value={number(period.new_leads)} detail={`Created in range; grouped by current assignee.`} />
          <StatTile label="Call Attempts" value={number(period.call_attempts)} detail={`${number(period.calls_voicemail)} voicemail, ${number(period.calls_no_answer)} no answer.`} />
          <StatTile label="Live Contact Rate" value={prospectingRate(period.live_contacts, period.call_attempts)} detail="Live conversations divided by initial call attempts." />
          <StatTile label="Sample Requests" value={number(period.sample_requests)} detail={`${number(period.phone_sample_requests)} phone, ${number(period.email_sample_requests)} email, ${number(period.text_sample_requests)} text.`} />
          <StatTile label="Touched → Sample" value={formatRateWithRatio(touchedLeadSampleRate)} detail={`${number(period.tracked_unique_leads)} worked lead${period.tracked_unique_leads === 1 ? '' : 's'}; ${number(period.sample_requests)} sample request${period.sample_requests === 1 ? '' : 's'}.`} />
          <StatTile label="Calls → Sample" value={prospectingRate(period.phone_sample_requests, period.call_attempts)} detail="Phone-attributed sample requests divided by call attempts." />
          <StatTile label="Deals Won" value={number(period.deals_won)} detail={`${prospectingRate(period.deals_won, period.deals_won + period.deals_lost)} decided outcomes; ${number(period.deals_lost)} lost.`} />
        </div>
      </section>

      <section className="grid gap-5 xl:grid-cols-[1.2fr_0.8fr]">
        <div className="card space-y-5">
          <SectionHeading
            eyebrow="Phone funnel"
            title="From call attempts to samples"
            subtitle="Follow-up phone calls are excluded because the legacy follow-up source does not record sample outcomes."
          />
          <ProspectingPhoneFunnel period={period} />
        </div>
        <div className="card space-y-5">
          <SectionHeading
            eyebrow="Sample operations"
            title="Boxes sent and cost"
            subtitle="Operational totals only; sample runs are not yet linked to individual lead requests."
          />
          <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-1">
            <StatTile label="Boxes Sent" value={compactNumber(period.sample_boxes)} detail={`${number(period.sample_runs)} recorded run${period.sample_runs === 1 ? '' : 's'}.`} />
            <StatTile label="Sample COGS" value={money(period.sample_cogs_cents)} detail="Total recorded sample-box cost in range." />
            <StatTile label="Average Cost / Box" value={averageSampleCost} detail="Shown only when at least one box was recorded." />
          </div>
        </div>
      </section>

      <section className="card space-y-5">
        <SectionHeading
          eyebrow="Channel efficiency"
          title="Outreach, samples, and follow-up outcomes"
          subtitle="Initial sample conversion and follow-up win rates use separate denominators so the percentages stay meaningful."
        />
        <ProspectingChannelTable rows={summary.channels} />
      </section>

      <section className="space-y-5">
        <SectionHeading
          eyebrow="Current snapshot"
          title="Current pipeline snapshot"
          subtitle={`Exact current lead health for ${selectedRepName}; these values are not limited by the selected activity period.`}
          action={pipeline.unassigned_open ? <span className="rounded-full bg-amber-50 px-3 py-1 text-sm font-semibold text-amber-800">{number(pipeline.unassigned_open)} unassigned open lead{pipeline.unassigned_open === 1 ? '' : 's'}</span> : null}
        />
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-6">
          <StatTile label="Total Leads" value={number(pipeline.total_leads)} detail="Every current unarchived lead, including terminal stages." />
          <StatTile label="Open Pipeline" value={number(pipeline.open_pipeline)} detail={`${number(pipeline.active_queue)} leads remain in the active calling queue.`} />
          <StatTile label="Untouched Open" value={number(pipeline.untouched_open)} detail={`${formatRatePercent(rate(pipeline.untouched_open, pipeline.open_pipeline).percent)} have no call or email activity.`} />
          <StatTile label="Unassigned Open" value={number(pipeline.unassigned_open)} detail={`${formatRatePercent(rate(pipeline.unassigned_open, pipeline.open_pipeline).percent)} of the open pipeline.`} />
          <StatTile label="Leads Beyond New" value={number(pipeline.leads_beyond_new)} detail={`${formatRatePercent(rate(pipeline.leads_beyond_new, pipeline.open_pipeline).percent)} activation; ${number(pipeline.hubspot_ready)} HubSpot-ready.`} />
          <StatTile label="Follow-ups Due" value={number(pipeline.due_today)} detail={`${number(pipeline.overdue_followups)} overdue as of today.`} />
        </div>
        <div className="card space-y-5">
          <SectionHeading
            eyebrow="Stage distribution"
            title="Current lead database by stage"
            subtitle="Stage shares use the exact current lead total, including terminal maintenance stages."
          />
          <ProspectingPipelineTable rows={summary.stages} total={pipeline.total_leads} />
        </div>
      </section>

      <section className="card space-y-5">
        <SectionHeading
          eyebrow="Rep performance"
          title="Prospecting by sales rep"
          subtitle="Lead wins are credited to the assigned rep; losses use the rep assigned before closure. Calls and sample requests are credited to the person who logged them."
        />
        <ProspectingRepTable rows={summary.reps} profilesById={profilesById} />
      </section>

      <details className="card group space-y-5">
        <summary className="cursor-pointer list-none font-semibold text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:ring-offset-4">
          How totals are calculated
          <span className="ml-2 text-sm font-normal text-slate-500">Aggregated source audit</span>
        </summary>
        <p className="text-sm leading-6 text-slate-500">
          Legacy daily blocks and newer lead-level activity remain separate and are added once. They cannot be deduplicated across systems because legacy rows do not identify individual leads.
          {' '}Legacy blocks use their creator, new leads use the current assignee, and sample boxes use their saved sales profile. Each lead location counts separately, including locations with the same decision maker.
        </p>
        <ProspectingSourceTable rows={summary.sources} />
      </details>
    </>
  );
}

function SampleSpendReport({ summary }: { summary: SampleSpendOrderSummary }) {
  const averageSpendPerBox = summary.boxes > 0 ? money(summary.totalCents / summary.boxes) : '—';
  const estimatedLineDetail = summary.estimatedLineCount
    ? `${number(summary.estimatedLineCount)} line${summary.estimatedLineCount === 1 ? '' : 's'} used estimated COGS.`
    : 'No estimated sample order COGS in this range.';

  return (
    <>
      <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Boxes Sent"
          value={quantity(summary.boxes)}
          detail={`${number(summary.orderCount)} shipped sample order${summary.orderCount === 1 ? '' : 's'} in range.`}
        />
        <StatTile
          label="Total Sample Spend"
          value={money(summary.totalCents)}
          detail="Product COGS plus shipping COGS on shipped sample orders."
        />
        <StatTile
          label="Average Spend / Box"
          value={averageSpendPerBox}
          detail={summary.boxes > 0 ? 'Total spend divided by boxes sent.' : 'No sample boxes recorded in range.'}
        />
        <StatTile
          label="Estimated Lines"
          value={number(summary.estimatedLineCount)}
          detail={estimatedLineDetail}
        />
      </section>

      <section className="card space-y-5">
        <SectionHeading
          eyebrow="Sample spend"
          title="Shipped sample order cost breakdown"
          subtitle="Spend is recognized when prospecting sample orders ship, using the saved order-line COGS snapshot."
        />
        <div className="grid gap-3 sm:grid-cols-3">
          <StatTile label="Product COGS" value={money(summary.productCogsCents)} detail="Coffee, materials, labor, and fixed production COGS on shipped sample boxes." />
          <StatTile label="Shipping COGS" value={money(summary.shippingCogsCents)} detail="Shipping costs allocated to shipped sample orders." />
          <StatTile label="Snapshotted Lines" value={number(summary.snapshottedLineCount)} detail="Sample order lines with saved COGS snapshots." />
        </div>
      </section>

      <section className="card space-y-5">
        <SectionHeading
          eyebrow="Sample production"
          title="Sample box production runs"
          subtitle="Production value shows sample-box inventory created in the selected range and is not added again to shipped sample spend."
        />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          <StatTile label="Runs" value={number(summary.productionRunCount)} detail={`${number(summary.sampleProductCount)} active sample box product${summary.sampleProductCount === 1 ? '' : 's'} tracked.`} />
          <StatTile label="Boxes Produced" value={quantity(summary.productionQuantity)} detail="Net produced units after voids." />
          <StatTile label="Production Value" value={money(summary.productionValueCents)} detail="Quantity produced multiplied by actual unit cost." />
          <StatTile label="Labor In Runs" value={money(summary.productionLaborCents)} detail="Actual labor recorded on sample box production runs." />
          <StatTile label="Shipping Labels" value={money(summary.productionShippingLabelCents)} detail={`${money(summary.productionFixedCents)} total fixed production cost.`} />
        </div>
      </section>
    </>
  );
}

function CriticalReportError({ message }: { message: string }) {
  return (
    <div className="space-y-6">
      <section className="panel">
        <span className="eyebrow">Reports</span>
        <h1 className="page-title mt-4">Reporting dashboard</h1>
        <p className="page-subtitle mt-3">The report data could not be loaded.</p>
      </section>
      <section role="alert" className="card border-rose-200 bg-rose-50/70 text-sm leading-6 text-rose-800">
        <p className="font-semibold">Unable to load reporting data.</p>
        <p className="mt-1">{message}</p>
        <AdminNavigationRetry />
      </section>
    </div>
  );
}

export default async function AdminReportsPage(
  props: {
    searchParams?: Promise<Record<string, string | string[] | undefined>>;
  }
) {
  const timing = createPagePerformance('admin_report');
  const searchParams = await props.searchParams;
  const reportStartedAt = performance.now();
  const currentAccess = await requireAdminSectionView('reports');
  timing.checkpoint('authentication');
  const supabase = await createClient();
  const canViewSalesReports = adminCanView(currentAccess.access, 'reports_sales');
  const canViewProfitabilityReports = adminCanView(currentAccess.access, 'reports_profitability');
  const canViewPayroll = adminCanView(currentAccess.access, 'payroll');
  const canViewLaborPaidGpmReport = canViewProfitabilityReports && canViewPayroll;
  const allowedReports = REPORTS.filter((report) => {
    if (report.id === 'labor_paid_gpm') return canViewLaborPaidGpmReport;
    return reportIsProfitability(report.id) ? canViewProfitabilityReports : canViewSalesReports;
  });
  if (!allowedReports.length) {
    redirect('/admin/access-denied?section=reports');
  }

  const requestedReport = reportParam(searchParams?.report);
  const fallbackReport = allowedReports[0].id;
  const activeReport = allowedReports.some((report) => report.id === requestedReport) ? requestedReport : fallbackReport;
  if (activeReport !== requestedReport) {
    const redirectParams = paramsFromRecord(searchParams);
    redirectParams.set('report', activeReport);
    redirect(`/admin/reports?${redirectParams.toString()}`);
  }
  const dataNeeds = dataNeedsForReport(activeReport);
  const detailPage = Number(stringParam(searchParams?.detail_page) || 1);

  timing.checkpoint('preparation');
  const requestedSalesRepId = stringParam(searchParams?.sales_rep);
  const needsSalesReps = currentAccess.isOwner && activeReport !== 'labor_paid_gpm'
    && (!['ai_overview', 'ai_qa'].includes(activeReport) || Boolean(requestedSalesRepId));
  // Rep membership selects the authorized data scope, so validate a requested
  // rep against the database on every visit, even when display data is cached.
  const selectedRepQuery = needsSalesReps && requestedSalesRepId
    ? timing.measure('sales_reps', loadReportSalesReps(supabase)) : null;
  let selectedSalesRepId = '';
  // Only a requested rep filter depends on this lookup. Unfiltered report data
  // can load alongside the dropdown, with errors still checked before rendering.
  if (selectedRepQuery) {
    const result = await selectedRepQuery;
    if (result.error) return <CriticalReportError message={result.error.message} />;
    const rows = result.data as AdminRow[];
    const eligibleReps = activeReport === 'prospecting' ? filterProspectingSalesRepProfiles(rows) : rows;
    if (eligibleReps.some((admin) => admin.id === requestedSalesRepId)) selectedSalesRepId = requestedSalesRepId;
  }
  timing.checkpoint('rep_selection');
  const centerScope = await getSalesScopedCenterIdsForAdmin({ current: currentAccess, selectedSalesProfileId: selectedSalesRepId, supabase });

  // Only raw query data is shared. Authentication, report permissions and the
  // effective center scope above are resolved afresh before every cache read.
  const reportData = createReportDataCache(currentAccess, centerScope);
  const salesRepsQuery = selectedRepQuery ?? timing.measure('sales_reps', needsSalesReps
    ? reportData.read('sales_reps', null, () => loadReportSalesReps(supabase)) : skippedReportQuery());

  timing.checkpoint('scope');
  const now = new Date();
  const selectedMonth = parseMonthInput(searchParams?.month, now);
  const defaultRange = defaultRangeForMonth(selectedMonth);
  const parsedRangeStart = parseDateInput(searchParams?.rangeStart);
  const parsedRangeEnd = parseDateInput(searchParams?.rangeEnd);
  const rangeStart = parsedRangeStart ?? defaultRange.rangeStart;
  const rangeEndExclusive =
    parsedRangeEnd && parsedRangeEnd >= rangeStart
      ? addDays(parsedRangeEnd, 1)
      : defaultRange.rangeEndExclusive;
  const parsedAiOverviewAsOfDate = parseDateInput(searchParams?.asOf);
  const aiOverviewAsOfDate = parsedAiOverviewAsOfDate && parsedAiOverviewAsOfDate <= todayCentralDate()
    ? parsedAiOverviewAsOfDate
    : todayCentralDate();
  const prospectingReportProfileId = currentAccess.isOwner
    ? selectedSalesRepId || null
    : currentAccess.profile.id;
  const prospectingReportScope: AuthorizedProspectingReportScope = {
    salesProfileId: prospectingReportProfileId,
    centerIds: centerScope,
  };

  const baseline = buildBaselineRanges(rangeStart, rangeEndExclusive);
  const comparisonStart = new Date(Math.min(baseline.previousStart.getTime(), baseline.trailingStart.getTime()));
  timing.checkpoint('range_preparation');
  const centersQuery = dataNeeds.coreCommerce ? reportData.read('centers', null, () => fetchAllPages((from, to) => scopeCentersForAdmin(
    supabase.from('centers').select('id,name,is_active,created_at').order('name', { ascending: true }).order('id').range(from, to),
    centerScope
  ))) : skippedReportQuery();
  const productsQuery = dataNeeds.coreCommerce
    ? reportData.read('products', null, () => fetchAllPages((from, to) => supabase.from('products').select('id,name,sku,category,active').order('name', { ascending: true }).order('id').range(from, to)))
    : skippedReportQuery();
  const recentOrderPage = recentOrderGpmPageOptions(searchParams?.rangeStart, searchParams?.rangeEnd, searchParams?.gpmPage);
  const requestedProductId = stringParam(searchParams?.product);
  const requestedCenterId = stringParam(searchParams?.center);
  const loadCommerce = (recentFilters: { productId?: string; centerId?: string } = {}) => {
    const options = {
      centerScope,
      shippedRange: dataNeeds.salesDashboard || activeReport === 'recent_order_gpm'
        ? undefined : { start: comparisonStart, endExclusive: rangeEndExclusive },
      recentOrders: activeReport === 'recent_order_gpm' ? { ...recentOrderPage.options, ...recentFilters, error: recentOrderPage.error } : undefined,
    };
    // Overview and Center Profitability share the same source window. Product
    // and customer display filters are reapplied to these rows on every render;
    // recent-order filters are part of the database query and its cache key.
    return reportData.read('commerce', {
      shippedRange: options.shippedRange, recentOrders: options.recentOrders, selectedSalesRepId,
    }, () => loadReportCommerce(supabase, options));
  };
  const commerceQuery = !dataNeeds.coreCommerce
    ? Promise.resolve({ orders: { data: [], error: null }, orderItems: { data: [], error: null }, recentPage: undefined })
    : activeReport === 'recent_order_gpm' && (requestedProductId || requestedCenterId)
      // Preserve existing behavior: unknown or inaccessible filter IDs are ignored.
      ? Promise.all([productsQuery, centersQuery]).then(([products, centers]) => loadCommerce({
        productId: products.data?.some((row) => row.id === requestedProductId) ? requestedProductId : undefined,
        centerId: centers.data?.some((row) => row.id === requestedCenterId) ? requestedCenterId : undefined,
      }))
      : loadCommerce();
  const productionRunsQuery = !dataNeeds.productionRuns ? skippedReportQuery()
    : activeReport === 'recent_order_gpm'
      ? commerceQuery.then(({ orderItems }) => {
        const fallbackProductIds = [...new Set(orderItems.data
          .filter((item) => !item.cogs_snapshot_at && Number(item.qty) > 0 && item.product_id)
          .map((item) => item.product_id!))].sort();
        // Keep all historical runs for fallback products. A newer void/zero-cost
        // run must not hide an older viable cost, regardless of report dates.
        return timing.measure('production_runs', fallbackProductIds.length
          ? reportData.read('production_runs', { productIds: fallbackProductIds }, () => loadReportProductionRuns(supabase, fallbackProductIds))
          : skippedReportQuery());
      })
      : timing.measure('production_runs', reportData.read('production_runs', { productIds: null }, () => loadReportProductionRuns(supabase)));
  const prospectingReportStartedAt = performance.now();
  const prospectingReportQuery = dataNeeds.prospecting
    ? getSupabaseAdmin().rpc('admin_prospecting_report_v1', {
      p_range_start: formatDateInput(rangeStart),
      p_range_end_exclusive: formatDateInput(rangeEndExclusive),
      p_as_of_date: centralDateInput(now),
      p_sales_profile_id: prospectingReportScope.salesProfileId,
      p_center_ids: prospectingReportScope.centerIds,
    })
    : skippedReportQuery();

  const [
    commerceResult,
    centersResult,
    productsResult,
    inventoryItemsResult,
    inventoryLotsResult,
    reorderSettingsResult,
    productionRunsResult,
    productionRunInputsResult,
    shortageMovementsResult,
    inventoryAdjustmentsResult,
    nonInventoryExpensesResult,
    sampleBoxRunsResult,
    recipeResult,
    shippingBoxUsagesResult,
    prospectingReportResult,
    deferredPayResult,
    salesRepsResult,
  ] = await Promise.all([
    timing.measure('commerce', commerceQuery),
    timing.measure('centers', dataNeeds.coreCommerce ? centersQuery : skippedReportQuery()),
    productsQuery,
    dataNeeds.inventoryValuation
      ? fetchAllPages((from, to) => supabase.from('inventory_items').select('id,name,sku,item_type,base_unit,product_id,active').order('name', { ascending: true }).order('id').range(from, to))
      : skippedReportQuery(),
    dataNeeds.inventoryValuation
      ? fetchAllPages((from, to) => supabase
        .from('inventory_lots')
        .select('inventory_item_id,production_run_id,quantity_remaining,unit_cost_cents,received_at,created_at')
        .or('quantity_remaining.neq.0,unit_cost_cents.gt.0')
        .order('created_at', { ascending: false }).order('id').range(from, to))
      : skippedReportQuery(),
    dataNeeds.reorderSettings
      ? fetchAllPages((from, to) => supabase.from('inventory_reorder_settings').select('inventory_item_id,reorder_point,target_stock,lead_time_days').order('inventory_item_id').range(from, to))
      : skippedReportQuery(),
    productionRunsQuery,
    dataNeeds.productionInputs
      ? fetchAllPages((from, to) => supabase.from('production_run_inputs').select('production_run_id,quantity_expected,quantity_used,cost_cents').order('id').range(from, to))
      : skippedReportQuery(),
    dataNeeds.shortageMovements
      ? fetchAllPages((from, to) => supabase.from('inventory_movements').select('inventory_item_id,quantity_change,unit_cost_cents').in('movement_type', ['shipment_consume', 'sample_box_consume']).is('lot_id', null).order('id').range(from, to))
      : skippedReportQuery(),
    dataNeeds.inventoryAdjustments
      ? fetchAllPages((from, to) => supabase
        .from('inventory_adjustments')
        .select('id,inventory_item_id,adjustment_type,quantity_change,unit,unit_cost_cents,notes,adjusted_at,created_at,inventory_items(id,name,sku,item_type,base_unit)')
        .gte('adjusted_at', rangeStart.toISOString())
        .lt('adjusted_at', rangeEndExclusive.toISOString())
        .order('adjusted_at', { ascending: false })
        .order('created_at', { ascending: false }).order('id').range(from, to))
      : skippedReportQuery(),
    dataNeeds.nonInventoryExpenses
      ? fetchAllPages((from, to) => supabase
        .from('non_inventory_expenses')
        .select('expense_type,amount_cents,spent_at')
        .gte('spent_at', rangeStart.toISOString())
        .lt('spent_at', rangeEndExclusive.toISOString()).order('id').range(from, to))
      : skippedReportQuery(),
    dataNeeds.sampleBoxes
      ? fetchAllPages((from, to) => supabase
        .from('sample_box_runs')
        .select('id,center_id,sales_profile_id,quantity_boxes,inventory_cogs_cents,product_cogs_cents,fixed_shipping_cents,fixed_misc_cents,total_cogs_cents,cogs_estimated,sent_at')
        .gte('sent_at', rangeStart.toISOString())
        .lt('sent_at', rangeEndExclusive.toISOString()).order('id').range(from, to))
      : skippedReportQuery(),
    dataNeeds.productRecipes
      ? fetchAllPages((from, to) => supabase
        .from('product_recipes')
        .select('product_id,output_qty,waste_percent,labor_minutes,labor_rate_cents,product_recipe_components(inventory_item_id,quantity,unit,component_role,inventory_items(id,name,sku,item_type,base_unit))').order('id').range(from, to))
      : skippedReportQuery(),
    activeReport === 'simulator'
      ? fetchAllPages((from, to) => supabase
        .from('order_item_shipping_boxes')
        .select('order_item_id,inventory_item_id,quantity,unit_cost_cents,total_cost_cents,inventory_items(id,name,sku,item_type,base_unit,active)')
        .gte('consumed_at', rangeStart.toISOString())
        .lt('consumed_at', rangeEndExclusive.toISOString()).order('id').range(from, to))
      : skippedReportQuery(),
    prospectingReportQuery,
    dataNeeds.laborPaidGpm && canViewPayroll
      ? loadDeferredPayAccounting({
        supabase: getSupabaseAdmin(),
        start: formatDateInput(rangeStart),
        end: formatDateInput(addDays(rangeEndExclusive, -1)),
        now,
      })
      : Promise.resolve({ data: null, error: null }),
    salesRepsQuery,
  ]);

  timing.checkpoint('main_data');
  if (salesRepsResult.error) return <CriticalReportError message={salesRepsResult.error.message} />;
  const salesRepRows = (salesRepsResult.data ?? []) as AdminRow[];
  const salesReps = (activeReport === 'prospecting' ? filterProspectingSalesRepProfiles(salesRepRows) : salesRepRows)
    .sort((a, b) => adminLabel(a).localeCompare(adminLabel(b)));
  if (deferredPayResult.error) {
    return <CriticalReportError message="Deferred payroll expense and liability could not be loaded. Refresh the report before using its totals." />;
  }

  const { orders: ordersResult, orderItems: orderItemsResult } = commerceResult;
  const recentPage = commerceResult.recentPage;
  let sampleOrders: SampleOrderReportRow[] = [];
  let sampleOrderItems: SampleOrderItemReportRow[] = [];
  let sampleProducts: SampleProductReportRow[] = [];
  let sampleProductionRuns: SampleProductionRunReportRow[] = [];
  let sampleSpendLoadError: string | null = null;

  if (dataNeeds.sampleOrders) {
    const [sampleProductsResult, sampleOrdersResult] = await Promise.all([
      fetchAllPages((from, to) => supabase
        .from('products')
        .select('id,name,sku')
        .eq('category', 'sample_boxes')
        .order('name', { ascending: true }).order('id').range(from, to)),
      fetchAllPages((from, to) => supabase
        .from('orders')
        .select('id,status,shipping_cost_cents,shipped_at')
        .eq('order_kind', 'prospecting_sample')
        .eq('status', 'Shipped')
        .gte('shipped_at', rangeStart.toISOString())
        .lt('shipped_at', rangeEndExclusive.toISOString())
        .order('shipped_at', { ascending: false }).order('id').range(from, to)),
    ]);

    if (sampleProductsResult.error || sampleOrdersResult.error) {
      sampleSpendLoadError = sampleProductsResult.error?.message || sampleOrdersResult.error?.message || 'The Sample Spend report could not be loaded.';
    } else {
      sampleProducts = (sampleProductsResult.data ?? []) as SampleProductReportRow[];
      sampleOrders = (sampleOrdersResult.data ?? []) as SampleOrderReportRow[];
      const sampleProductIds = sampleProducts.map((product) => product.id);
      const sampleOrderIds = sampleOrders.map((order) => order.id);
      const [sampleOrderItemsResult, sampleProductionRunsResult] = await Promise.all([
        sampleOrderIds.length
          ? fetchAllByIds(sampleOrderIds, (ids, from, to) => supabase
            .from('order_items')
            .select('order_id,product_id,qty,cogs_product_cents,cogs_shipping_cents,cogs_total_cents,cogs_snapshot_at,cogs_estimated')
            .in('order_id', ids).order('id').range(from, to))
          : skippedReportQuery(),
        sampleProductIds.length
          ? fetchAllPages((from, to) => supabase
            .from('production_runs')
            .select('product_id,quantity_produced,quantity_voided,status,actual_unit_cost_cents,actual_labor_cost_cents,fixed_cost_cents,fixed_shipping_label_cost_cents,produced_at')
            .in('product_id', sampleProductIds)
            .gte('produced_at', rangeStart.toISOString())
            .lt('produced_at', rangeEndExclusive.toISOString())
            .order('produced_at', { ascending: false }).order('id').range(from, to))
          : skippedReportQuery(),
      ]);

      if (sampleOrderItemsResult.error || sampleProductionRunsResult.error) {
        sampleSpendLoadError = sampleOrderItemsResult.error?.message || sampleProductionRunsResult.error?.message || 'The Sample Spend report could not be loaded.';
      } else {
        sampleOrderItems = (sampleOrderItemsResult.data ?? []) as SampleOrderItemReportRow[];
        sampleProductionRuns = (sampleProductionRunsResult.data ?? []) as SampleProductionRunReportRow[];
      }
    }
  }

  let laborPaidTimeEntries: LaborPaidGpmTimeEntryRow[] = [];
  let laborPaidOvertimeContextEntries: LaborPaidGpmTimeEntryRow[] = [];
  let laborPaidAllocations: LaborPaidGpmAllocationRow[] = [];
  let laborPaidSalaryPayments: LaborPaidGpmSalaryPaymentRow[] = [];
  let laborPaidLoadError: string | null = null;

  if (dataNeeds.laborPaidGpm) {
    const payrollSupabase = getSupabaseAdmin();
    const rangeEndInput = formatDateInput(addDays(rangeEndExclusive, -1));
    const overtimeContext = payrollOvertimeContextRange(rangeStart, new Date(rangeEndExclusive.getTime() - 1));
    const [timeEntriesResult, salaryPaymentsResult] = await Promise.all([
      fetchAllPages((from, to) => payrollSupabase
        .from('admin_time_entries')
        .select('id,profile_id,clock_in_at,clock_out_at,hourly_rate_cents_snapshot,status,manual_reason,locked_at,work_type,admin_time_breaks(break_start_at,break_end_at,status)')
        .or(`clock_in_at.gte.${overtimeContext.start.toISOString()},clock_out_at.gt.${overtimeContext.start.toISOString()}`)
        .lt('clock_in_at', overtimeContext.endExclusive.toISOString()).order('id').range(from, to)),
      fetchAllPages((from, to) => payrollSupabase
        .from('admin_salary_payroll_payments')
        .select('id,paid_at,period_start_date,period_end_date,salary_labor_work_type,salary_pay_cents')
        .not('paid_at', 'is', null)
        .lte('period_start_date', rangeEndInput)
        .gte('period_end_date', formatDateInput(rangeStart)).order('id').range(from, to)),
    ]);

    if (timeEntriesResult.error || salaryPaymentsResult.error) {
      laborPaidLoadError = 'The Payroll Labor GPM report could not load payroll records.';
    } else {
      laborPaidOvertimeContextEntries = (timeEntriesResult.data ?? []) as LaborPaidGpmTimeEntryRow[];
      laborPaidTimeEntries = laborPaidOvertimeContextEntries.filter((entry) => dateInRange(entry.clock_in_at, rangeStart, rangeEndExclusive));
      laborPaidSalaryPayments = (salaryPaymentsResult.data ?? []) as LaborPaidGpmSalaryPaymentRow[];
      const entryIds = laborPaidTimeEntries.map((entry) => entry.id);
      if (entryIds.length) {
        const allocationsResult = await fetchAllByIds(entryIds, (ids, from, to) => payrollSupabase
          .from('admin_time_entry_allocations')
          .select('time_entry_id,work_type,minutes,wage_cents')
          .in('time_entry_id', ids).order('id').range(from, to));
        if (allocationsResult.error) {
          laborPaidLoadError = 'The Payroll Labor GPM report could not load payroll allocations.';
        } else {
          laborPaidAllocations = (allocationsResult.data ?? []) as LaborPaidGpmAllocationRow[];
        }
      }
    }
  }

  timing.checkpoint('extra_data');
  if (laborPaidLoadError) {
    return <CriticalReportError message={laborPaidLoadError} />;
  }

  if (ordersResult.error || orderItemsResult.error || centersResult.error || productsResult.error) {
    return (
      <CriticalReportError
        message={ordersResult.error?.message || orderItemsResult.error?.message || centersResult.error?.message || productsResult.error?.message || 'Unknown reporting query error.'}
      />
    );
  }
  if (dataNeeds.prospecting && prospectingReportResult.error) {
    return <CriticalReportError message={prospectingReportResult.error.message || 'The Prospecting aggregate could not be loaded.'} />;
  }
  if (sampleSpendLoadError) {
    return <CriticalReportError message={sampleSpendLoadError} />;
  }
  if (activeReport === 'simulator' && shippingBoxUsagesResult.error) {
    return <CriticalReportError message={shippingBoxUsagesResult.error.message || 'The simulator shipping box usage could not be loaded.'} />;
  }
  if (dataNeeds.inventoryAdjustments && inventoryAdjustmentsResult.error) {
    return <CriticalReportError message={inventoryAdjustmentsResult.error.message || 'The inventory adjustment report could not be loaded.'} />;
  }

  const supportingInputError = [
    dataNeeds.productionRuns && productionRunsResult.error,
    dataNeeds.productionInputs && productionRunInputsResult.error,
    dataNeeds.inventoryValuation && (inventoryItemsResult.error || inventoryLotsResult.error),
    dataNeeds.productRecipes && recipeResult.error,
    dataNeeds.nonInventoryExpenses && nonInventoryExpensesResult.error,
    dataNeeds.shortageMovements && shortageMovementsResult.error,
    dataNeeds.reorderSettings && reorderSettingsResult.error,
    dataNeeds.sampleBoxes && sampleBoxRunsResult.error,
  ].find((error) => error);
  if (supportingInputError) {
    return <CriticalReportError message={supportingInputError.message || 'Required reporting data could not be loaded.'} />;
  }

  const centers = (centersResult.data ?? []) as ReportingCenterRow[];
  const products = (productsResult.data ?? []) as ReportingProductRow[];
  const selectedProductId = stringParam(searchParams?.product);
  const selectedCenterId = stringParam(searchParams?.center);
  const productId = activeReport !== 'labor_paid_gpm' && products.some((product) => product.id === selectedProductId) ? selectedProductId : undefined;
  const centerId = activeReport !== 'labor_paid_gpm' && centers.some((center) => center.id === selectedCenterId) ? selectedCenterId : undefined;
  const inventoryUnavailable = Boolean(dataNeeds.inventoryValuation && (inventoryItemsResult.error || inventoryLotsResult.error));
  const dashboard = buildReportingDashboard({
    centers,
    filters: {
      selectedMonth,
      rangeStart,
      rangeEndExclusive,
      productId,
      centerId,
    },
    inventoryItems: !dataNeeds.salesDashboard || inventoryUnavailable ? [] : ((inventoryItemsResult.data ?? []) as ReportingInventoryItemRow[]),
    inventoryLots: !dataNeeds.salesDashboard || inventoryUnavailable ? [] : ((inventoryLotsResult.data ?? []) as ReportingInventoryLotRow[]),
    shortageMovements: !dataNeeds.salesDashboard || shortageMovementsResult.error ? [] : ((shortageMovementsResult.data ?? []) as ReportingInventoryMovementRow[]),
    now,
    orderItems: dataNeeds.salesDashboard ? (orderItemsResult.data ?? []) as ReportingOrderItemRow[] : [],
    orders: dataNeeds.salesDashboard ? (ordersResult.data ?? []) as ReportingOrderRow[] : [],
    products: dataNeeds.salesDashboard ? products : [],
    reorderSettings: !dataNeeds.reorderSettings || reorderSettingsResult.error ? [] : ((reorderSettingsResult.data ?? []) as ReportingReorderSettingRow[]),
  });
  const profitabilityDashboard = buildProfitabilityDashboard({
    centerId,
    centers: dataNeeds.productionRuns ? centers : [],
    inventoryItems: !dataNeeds.inventoryValuation || inventoryUnavailable ? [] : ((inventoryItemsResult.data ?? []) as any[]),
    inventoryLots: !dataNeeds.inventoryValuation || inventoryUnavailable ? [] : ((inventoryLotsResult.data ?? []) as any[]),
    nonInventoryExpenses: !dataNeeds.nonInventoryExpenses || nonInventoryExpensesResult.error ? [] : ((nonInventoryExpensesResult.data ?? []) as any[]),
    orderItems: dataNeeds.productionRuns ? (orderItemsResult.data ?? []) as ProfitabilityOrderItemRow[] : [],
    orders: dataNeeds.productionRuns ? (ordersResult.data ?? []) as ProfitabilityOrderRow[] : [],
    productId,
    productionRunInputs: !dataNeeds.productionInputs || productionRunInputsResult.error ? [] : ((productionRunInputsResult.data ?? []) as any[]),
    productionRuns: !dataNeeds.productionRuns || productionRunsResult.error ? [] : ((productionRunsResult.data ?? []) as any[]),
    products: dataNeeds.productionRuns ? products : [],
    rangeEndExclusive,
    rangeStart,
    recipes: !dataNeeds.productRecipes || recipeResult.error ? [] : ((recipeResult.data ?? []) as any[]),
    shortageMovements: !dataNeeds.shortageMovements || shortageMovementsResult.error ? [] : ((shortageMovementsResult.data ?? []) as any[]),
  });
  const laborPaidGpmSummary = buildLaborPaidGpmSummary({
    allocations: dataNeeds.laborPaidGpm ? laborPaidAllocations : [],
    current: profitabilityDashboard.current,
    deferredProductionAccruedCents: dataNeeds.laborPaidGpm ? deferredPayResult.data?.productionAccruedCents ?? 0 : 0,
    entries: dataNeeds.laborPaidGpm ? laborPaidTimeEntries : [],
    overtimeContextEntries: dataNeeds.laborPaidGpm ? laborPaidOvertimeContextEntries : [],
    productionRunLaborCogsCents: profitabilityDashboard.productionSummary.laborCostCents,
    productionRuns: dataNeeds.laborPaidGpm && !productionRunsResult.error ? (productionRunsResult.data ?? []) as any[] : [],
    salaryPayments: dataNeeds.laborPaidGpm ? laborPaidSalaryPayments : [],
  });
  const laborPaidGpmTrend = dataNeeds.laborPaidGpm
    ? buildLaborDifferenceTrend({
      allocations: laborPaidAllocations,
      centers,
      entries: laborPaidTimeEntries,
      overtimeContextEntries: laborPaidOvertimeContextEntries,
      orderItems: (orderItemsResult.data ?? []) as ProfitabilityOrderItemRow[],
      orders: (ordersResult.data ?? []) as ProfitabilityOrderRow[],
      products,
      productionRuns: productionRunsResult.error ? [] : (productionRunsResult.data ?? []) as any[],
      rangeEndExclusive,
      rangeStart,
      salaryPayments: laborPaidSalaryPayments,
    })
    : [];
  const recentOrders = (ordersResult.data ?? []) as ProfitabilityOrderRow[];
  const recentOrderGpmRows = activeReport === 'recent_order_gpm'
    ? buildRecentOrderGpmRows({
      centerId,
      centers,
      limit: RECENT_ORDER_GPM_PAGE_SIZE,
      orderItems: (orderItemsResult.data ?? []) as ProfitabilityOrderItemRow[],
      orders: recentOrders,
      purchaserNames: await loadRecentOrderPurchaserNames(getSupabaseAdmin(), recentOrders),
      productId,
      products,
      productionRuns: productionRunsResult.error ? [] : ((productionRunsResult.data ?? []) as any[]),
    })
    : [];
  const inventoryAdjustmentReport = buildInventoryAdjustmentReport(
    dataNeeds.inventoryAdjustments ? (inventoryAdjustmentsResult.data ?? []) as InventoryAdjustmentRow[] : []
  );
  const rawCoffeePercentDelta = simulatorPercentParam(searchParams?.sim_raw_delta);
  const materialSupplyPercentDelta = simulatorPercentParam(searchParams?.sim_material_delta);
  const laborPercentDelta = simulatorPercentParam(searchParams?.sim_labor_delta);
  const scenarioPricePerPoundCents = simulatorPricePerPoundParam(searchParams?.sim_price_per_lb);
  const itemUnitCostOverrides = simulatorUnitCostOverrides(searchParams);
  const { laborMinutesOverrides, laborRateOverridesCents } = simulatorLaborOverrides(searchParams);
  const simulatorTab = simulatorTabParam(searchParams?.sim_tab);
  const simulatorDashboard = buildGrossProfitSimulator({
    actual: profitabilityDashboard.current,
    centers: activeReport === 'simulator' ? centers : [],
    inventoryItems: activeReport !== 'simulator' || inventoryUnavailable ? [] : ((inventoryItemsResult.data ?? []) as any[]),
    inventoryLots: activeReport !== 'simulator' || inventoryUnavailable ? [] : ((inventoryLotsResult.data ?? []) as any[]),
    orderItems: activeReport === 'simulator' ? (orderItemsResult.data ?? []) as ProfitabilityOrderItemRow[] : [],
    orders: activeReport === 'simulator' ? (ordersResult.data ?? []) as ProfitabilityOrderRow[] : [],
    params: {
      centerId,
      itemUnitCostOverridesCents: itemUnitCostOverrides,
      laborMinutesOverrides,
      laborPercentDelta,
      laborRateOverridesCents,
      materialSupplyPercentDelta,
      productId,
      rangeEndExclusive,
      rangeStart,
      rawCoffeePercentDelta,
      scenarioPricePerPoundCents,
    },
    products: activeReport === 'simulator' ? products : [],
    recipes: activeReport !== 'simulator' || recipeResult.error ? [] : ((recipeResult.data ?? []) as any[]),
    shippingBoxUsages: activeReport !== 'simulator' || shippingBoxUsagesResult.error ? [] : ((shippingBoxUsagesResult.data ?? []) as any[]),
  });
  const coffeeSoldByRawMaterialSummary = buildCoffeeSoldByRawMaterialSummary({
    centerId,
    orderItems: activeReport === 'production' ? (orderItemsResult.data ?? []) as ProfitabilityOrderItemRow[] : [],
    orders: activeReport === 'production' ? (ordersResult.data ?? []) as ProfitabilityOrderRow[] : [],
    productId,
    rangeEndExclusive,
    rangeStart,
    recipes: activeReport !== 'production' || recipeResult.error ? [] : ((recipeResult.data ?? []) as CoffeeSoldRecipeRow[]),
  });
  const sampleBoxRuns = (sampleBoxRunsResult.error ? [] : (sampleBoxRunsResult.data ?? []) as SampleBoxRunReportRow[]).filter((run) => {
    if (selectedSalesRepId && run.sales_profile_id !== selectedSalesRepId) return false;
    if (!currentAccess.isOwner && run.sales_profile_id !== currentAccess.profile.id) return false;
    if (centerScope !== null && run.center_id && !centerScope.includes(run.center_id)) return false;
    return true;
  });
  const sampleBoxSummary = sampleBoxRuns.reduce<SampleBoxSpendSummary>(
    (summary, run) => {
      summary.boxes += normalizeReportNumber(run.quantity_boxes);
      summary.inventoryCents += normalizeReportNumber(run.inventory_cogs_cents);
      summary.productCents += normalizeReportNumber(run.product_cogs_cents);
      summary.fixedCents += normalizeReportNumber(run.fixed_shipping_cents) + normalizeReportNumber(run.fixed_misc_cents);
      summary.runCount += 1;
      summary.totalCents += normalizeReportNumber(run.total_cogs_cents);
      if (run.cogs_estimated) summary.estimatedCount += 1;
      return summary;
    },
    { boxes: 0, estimatedCount: 0, fixedCents: 0, inventoryCents: 0, productCents: 0, runCount: 0, totalCents: 0 }
  );
  const sampleProductIds = new Set(sampleProducts.map((product) => product.id));
  const sampleOrderProductLines = sampleOrderItems.filter((item) => item.product_id && sampleProductIds.has(item.product_id));
  const sampleOrderShippingCents = sampleOrders.reduce((sum, order) => sum + normalizeReportNumber(order.shipping_cost_cents), 0);
  const sampleSpendLineSummary = sampleOrderProductLines.reduce(
    (summary, item) => {
      const productCogsCents = normalizeReportNumber(item.cogs_product_cents);
      const shippingCogsCents = normalizeReportNumber(item.cogs_shipping_cents);
      const totalCogsCents = normalizeReportNumber(item.cogs_total_cents);
      summary.boxes += normalizeReportNumber(item.qty);
      summary.estimatedLineCount += item.cogs_estimated ? 1 : 0;
      summary.productCogsCents += productCogsCents;
      summary.shippingCogsCents += shippingCogsCents;
      summary.snapshottedLineCount += item.cogs_snapshot_at ? 1 : 0;
      summary.totalCents += totalCogsCents || productCogsCents + shippingCogsCents;
      return summary;
    },
    { boxes: 0, estimatedLineCount: 0, productCogsCents: 0, shippingCogsCents: 0, snapshottedLineCount: 0, totalCents: 0 }
  );
  const sampleShippingCogsCents = sampleSpendLineSummary.shippingCogsCents || sampleOrderShippingCents;
  const sampleTotalCents = sampleSpendLineSummary.productCogsCents + sampleShippingCogsCents;
  const sampleProductionSummary = sampleProductionRuns.reduce(
    (summary, run) => {
      if (run.status === 'void') return summary;
      const quantityProduced = Math.max(0, normalizeReportNumber(run.quantity_produced) - normalizeReportNumber(run.quantity_voided));
      summary.productionFixedCents += normalizeReportNumber(run.fixed_cost_cents);
      summary.productionLaborCents += normalizeReportNumber(run.actual_labor_cost_cents);
      summary.productionQuantity += quantityProduced;
      summary.productionRunCount += 1;
      summary.productionShippingLabelCents += normalizeReportNumber(run.fixed_shipping_label_cost_cents);
      summary.productionValueCents += quantityProduced * normalizeReportNumber(run.actual_unit_cost_cents);
      return summary;
    },
    { productionFixedCents: 0, productionLaborCents: 0, productionQuantity: 0, productionRunCount: 0, productionShippingLabelCents: 0, productionValueCents: 0 }
  );
  const sampleSpendSummary: SampleSpendOrderSummary = {
    boxes: sampleSpendLineSummary.boxes,
    estimatedLineCount: sampleSpendLineSummary.estimatedLineCount,
    orderCount: sampleOrders.length,
    productCogsCents: sampleSpendLineSummary.productCogsCents,
    productionFixedCents: sampleProductionSummary.productionFixedCents,
    productionLaborCents: sampleProductionSummary.productionLaborCents,
    productionQuantity: sampleProductionSummary.productionQuantity,
    productionRunCount: sampleProductionSummary.productionRunCount,
    productionShippingLabelCents: sampleProductionSummary.productionShippingLabelCents,
    productionValueCents: sampleProductionSummary.productionValueCents,
    sampleProductCount: sampleProducts.length,
    shippingCogsCents: sampleShippingCogsCents,
    snapshottedLineCount: sampleSpendLineSummary.snapshottedLineCount,
    totalCents: sampleTotalCents,
  };
  const prospectingProfileRows = [
    ...salesReps,
    currentAccess.profile as AdminRow,
  ].filter((profile): profile is AdminRow => Boolean(profile?.id));
  const prospectingProfilesById = new Map(prospectingProfileRows.map((profile) => [profile.id, profile]));
  const prospectingSummary = dataNeeds.prospecting
    ? normalizeProspectingReportAggregate(prospectingReportResult.data)
    : emptyProspectingReportAggregate();
  if (dataNeeds.prospecting) {
    logServerTiming('admin_prospecting_report', prospectingReportStartedAt, {
      rep_scoped: Boolean(prospectingReportScope.salesProfileId),
      total_leads: prospectingSummary.pipeline_snapshot.total_leads,
    });
  }
  timing.checkpoint('calculations');
  const aiOverviewReportResult = activeReport === 'ai_overview'
    ? await supabase
      .from('admin_ai_business_reports')
      .select('id,as_of_date,report_markdown,input_summary_json,model,prompt_version,generated_by,generated_at,profiles(id,email,full_name,is_active)')
      .eq('as_of_date', formatDateInput(aiOverviewAsOfDate))
      .order('generated_at', { ascending: false })
      .limit(1)
    : { data: [] as AiBusinessReportRow[], error: null };
  const aiOverviewReport = ((aiOverviewReportResult.data ?? []) as AiBusinessReportRow[])[0] ?? null;
  const aiOverviewGeneratedBy = relatedOne(aiOverviewReport?.profiles);
  const aiQaView = aiQaViewParam(searchParams?.qa_view);
  const aiQaPage = positivePageParam(searchParams?.qa_page);
  const aiQaFrom = (aiQaPage - 1) * AI_QA_PAGE_SIZE;
  const aiQaTo = aiQaFrom + AI_QA_PAGE_SIZE - 1;
  let aiQaQuery = activeReport === 'ai_qa'
    ? supabase
      .from('admin_ai_business_qa')
      .select('id,as_of_date,question,answer_markdown,model,prompt_version,generated_by,generated_at,archived_at,profiles(id,email,full_name,is_active)', { count: 'exact' })
      .order(aiQaView === 'archive' ? 'archived_at' : 'generated_at', { ascending: false })
      .range(aiQaFrom, aiQaTo)
    : null;
  if (aiQaQuery && aiQaView === 'archive') {
    aiQaQuery = aiQaQuery.not('archived_at', 'is', null);
  } else if (aiQaQuery) {
    aiQaQuery = aiQaQuery.is('archived_at', null);
  }
  const aiQaResult = aiQaQuery
    ? await aiQaQuery
    : { count: 0, data: [] as AiBusinessQaRow[], error: null };
  const aiQaRows = (aiQaResult.data ?? []) as AiBusinessQaRow[];
  const aiQaTotal = aiQaResult.count ?? 0;
  const aiQaHasPrevious = aiQaPage > 1;
  const aiQaHasNext = aiQaFrom + aiQaRows.length < aiQaTotal;
  const hasCommerceOrders = (ordersResult.data?.length ?? 0) > 0;
  const rangeEndInput = formatDateInput(addDays(rangeEndExclusive, -1));
  const activeFilterCount = activeReport === 'prospecting'
    ? [selectedSalesRepId, parsedRangeStart, parsedRangeEnd].filter(Boolean).length
    : [productId, centerId, selectedSalesRepId, parsedRangeStart, parsedRangeEnd].filter(Boolean).length;
  const navParams = new URLSearchParams();
  navParams.set('report', activeReport);
  navParams.set('month', formatMonthInput(selectedMonth));
  if (activeReport === 'recent_order_gpm') {
    if (parsedRangeStart) navParams.set('rangeStart', formatDateInput(parsedRangeStart));
    if (parsedRangeEnd) navParams.set('rangeEnd', formatDateInput(parsedRangeEnd));
  } else {
    navParams.set('rangeStart', formatDateInput(rangeStart));
    navParams.set('rangeEnd', rangeEndInput);
  }
  if (activeReport === 'ai_overview') navParams.set('asOf', formatDateInput(aiOverviewAsOfDate));
  if (activeReport === 'ai_qa') {
    navParams.set('asOf', formatDateInput(aiOverviewAsOfDate));
    navParams.set('qa_view', aiQaView);
  }
  if (productId) navParams.set('product', productId);
  if (centerId) navParams.set('center', centerId);
  if (selectedSalesRepId) navParams.set('sales_rep', selectedSalesRepId);
  const recentOrderTotal = recentPage?.total ?? 0;
  const recentOrderPageNumber = recentPage?.page ?? 1;
  const recentOrderPageCount = Math.max(1, Math.ceil(recentOrderTotal / RECENT_ORDER_GPM_PAGE_SIZE));
  const recentOrderPageHref = (page: number) => {
    const params = new URLSearchParams(navParams);
    params.set('gpmPage', String(page));
    return `/admin/reports?${params.toString()}#shipped-order-gpm`;
  };
  const simulatorResetParams = new URLSearchParams(navParams);
  simulatorResetParams.set('report', 'simulator');
  const simulatorResetHref = `/admin/reports?${simulatorResetParams.toString()}`;
  const reportsTitle = canViewProfitabilityReports
    ? 'Profitability, COGS, sales, and inventory reporting.'
    : 'Sales and customer reporting.';
  const reportsSubtitle = canViewProfitabilityReports
    ? 'Start with margin by center and item, then drill into production costs, inventory value, expenses, and customer sales history.'
    : 'Track revenue, order pace, product movement, customer activity, reorder timing, and demand planning.';

  timing.checkpoint('saved_ai_and_presentation');
  logServerTiming('admin_report', reportStartedAt, {
    report: activeReport,
    detail_limit: REPORT_DETAIL_ROW_LIMIT,
  });

  const content = (
    <div className="space-y-6">
      <section className="panel">
        <div className="grid gap-6 lg:grid-cols-[1.15fr_0.85fr] lg:items-end">
          <div>
            <span className="eyebrow">Reports</span>
            <h1 className="page-title mt-4">{reportsTitle}</h1>
            <p className="page-subtitle mt-3">{reportsSubtitle}</p>
            <form action={refreshReportData} className="mt-4 flex flex-wrap items-center gap-3">
              <PendingSubmitButton className="btn-secondary" label="Refresh data" pendingLabel="Refreshing..." />
              <p className="text-sm text-slate-500">Each visit reuses data for up to 30 seconds. Refresh for the latest totals.</p>
            </form>
          </div>
          <AdminNavigationForm key={navParams.toString()} className={activeReport === 'ai_overview' || activeReport === 'ai_qa' ? 'hidden' : 'rounded-xl border border-slate-200/70 bg-white/60 p-4'}>
            <input type="hidden" name="report" value={activeReport} />
            <div className="grid gap-3 sm:grid-cols-2">
              {activeReport === 'recent_order_gpm' ? (
                <>
                  <label className="space-y-2 text-sm font-medium text-slate-700">
                    Shipped from
                    <input className="input" type="date" name="rangeStart" defaultValue={parsedRangeStart ? formatDateInput(parsedRangeStart) : ''} />
                  </label>
                  <label className="space-y-2 text-sm font-medium text-slate-700">
                    Shipped through
                    <input className="input" type="date" name="rangeEnd" defaultValue={parsedRangeEnd ? formatDateInput(parsedRangeEnd) : ''} />
                  </label>
                </>
              ) : (
                <ReportDateRangeFields
                  monthValue={formatMonthInput(selectedMonth)}
                  rangeEndValue={rangeEndInput}
                  rangeStartValue={formatDateInput(rangeStart)}
                />
              )}
              {activeReport !== 'prospecting' && activeReport !== 'sample_spend' && activeReport !== 'ai_overview' && activeReport !== 'ai_qa' && activeReport !== 'inventory_adjustments' && activeReport !== 'labor_paid_gpm' ? (
                <>
                  <label className="space-y-2 text-sm font-medium text-slate-700">
                    Product
                    <select className="input" name="product" defaultValue={productId ?? ''}>
                      <option value="">All products</option>
                      {products.map((product) => (
                        <option key={product.id} value={product.id}>{product.name || product.sku || 'Unnamed product'}</option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-2 text-sm font-medium text-slate-700 sm:col-span-2">
                    Customer
                    <select className="input" name="center" defaultValue={centerId ?? ''}>
                      <option value="">All customers</option>
                      {centers.map((center) => (
                        <option key={center.id} value={center.id}>{center.name || 'Unnamed center'}</option>
                      ))}
                    </select>
                  </label>
                </>
              ) : null}
              {currentAccess.isOwner && activeReport !== 'labor_paid_gpm' ? (
                <label className="space-y-2 text-sm font-medium text-slate-700 sm:col-span-2">
                  Sales rep
                  <select className="input" name="sales_rep" defaultValue={selectedSalesRepId}>
                    <option value="">All sales reps</option>
                    {salesReps.map((admin) => (
                      <option key={admin.id} value={admin.id}>{adminLabel(admin)}</option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>
            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
              <AdminNavigationSubmit className="btn-primary w-full sm:w-auto" />
              <AdminNavigationLink href={`/admin/reports?report=${activeReport}`} label="reset reports" className="btn-secondary w-full sm:w-auto">Reset</AdminNavigationLink>
            </div>
            <p className="mt-3 text-sm leading-6 text-slate-500">
              {activeReport === 'prospecting'
                ? `${REPORTS.find((report) => report.id === activeReport)?.label}. Using ${dateLabel(rangeStart)} through ${dateLabel(addDays(rangeEndExclusive, -1))}.`
                : activeReport === 'sample_spend'
                  ? `${REPORTS.find((report) => report.id === activeReport)?.label}. Using ${dateLabel(rangeStart)} through ${dateLabel(addDays(rangeEndExclusive, -1))}.`
                : activeReport === 'inventory_adjustments'
                  ? `${REPORTS.find((report) => report.id === activeReport)?.label}. Using ${dateLabel(rangeStart)} through ${dateLabel(addDays(rangeEndExclusive, -1))}.`
                : activeReport === 'recent_order_gpm'
                  ? `Shipment dates are inclusive and use Central time. Leave either date blank for an open-ended range, or both blank for all time.`
                : activeReport === 'labor_paid_gpm'
                  ? `${REPORTS.find((report) => report.id === activeReport)?.label}. Using ${dateLabel(rangeStart)} through ${dateLabel(addDays(rangeEndExclusive, -1))}; payroll labor is date-range based.`
                : activeReport === 'margin'
                  ? `${REPORTS.find((report) => report.id === activeReport)?.label}. Using ${dateLabel(rangeStart)} through ${dateLabel(addDays(rangeEndExclusive, -1))}; normalized against trailing 8 weeks and the previous equal-length range.`
                  : `${REPORTS.find((report) => report.id === activeReport)?.label}. Using ${dateLabel(rangeStart)} through ${dateLabel(addDays(rangeEndExclusive, -1))}; sales comparisons still compare ${monthLabel(selectedMonth)} with ${monthLabel(dashboard.previousMonthStart)}.`}
            </p>
          </AdminNavigationForm>
        </div>
      </section>

      <ReportNav activeReport={activeReport} reports={allowedReports} searchParams={navParams} />

      {dataNeeds.coreCommerce && activeReport !== 'recent_order_gpm' && !hasCommerceOrders ? (
        <section className="card">
          <EmptyState message="No orders were found for this report." />
        </section>
      ) : null}

      {activeReport === 'ai_overview' ? (
        <section className="space-y-5">
          <div className="card">
            <div className="grid gap-5 lg:grid-cols-[1fr_24rem] lg:items-end">
              <SectionHeading
                eyebrow="AI Overview"
                title="Business health as of a specific date"
                subtitle="Choose an as-of date and generate a saved owner-level report. The AI sees a structured Sobrew metrics snapshot, not raw database rows."
              />
              <form action={generateAiOverviewReport} className="rounded-xl border border-slate-200/70 bg-slate-50/80 p-4">
                <label className="space-y-2 text-sm font-medium text-slate-700">
                  As-of date
                  <input
                    className="input"
                    max={formatDateInput(todayCentralDate())}
                    name="as_of_date"
                    type="date"
                    defaultValue={formatDateInput(aiOverviewAsOfDate)}
                  />
                </label>
                <PendingSubmitButton className="btn-primary mt-4 w-full" label="Generate AI report" pendingLabel="Generating report..." />
              </form>
            </div>
            {searchParams?.ai_status === 'generated' ? (
              <div className="mt-4 rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-900">
                AI overview generated and saved for {dateLabel(aiOverviewAsOfDate)}.
              </div>
            ) : null}
            {aiOverviewErrorMessage(searchParams?.ai_error) ? (
              <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
                {aiOverviewErrorMessage(searchParams?.ai_error)}
              </div>
            ) : null}
            {aiOverviewReportResult.error ? (
              <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-900">
                Saved AI reports are not available yet. Apply the new Supabase migration, then this tab will reopen saved reports by date.
              </div>
            ) : null}
          </div>

          <div className="card">
            {aiOverviewReport ? (
              <div className="space-y-5">
                <div className="flex flex-col gap-3 border-b border-slate-200 pb-5 lg:flex-row lg:items-start lg:justify-between">
                  <div>
                    <span className="eyebrow">Saved report</span>
                    <h2 className="mt-2 text-xl font-semibold text-slate-950">AI Overview for {dateLabel(aiOverviewAsOfDate)}</h2>
                    <p className="mt-2 text-sm text-slate-600">
                      Generated {formatAppDateTime(aiOverviewReport.generated_at)} by {adminLabel(aiOverviewGeneratedBy ?? undefined)}.
                    </p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
                    <p><span className="font-semibold text-slate-800">Model:</span> {aiOverviewReport.model}</p>
                    <p className="mt-1"><span className="font-semibold text-slate-800">Prompt:</span> {aiOverviewReport.prompt_version}</p>
                  </div>
                </div>
                {Array.isArray((aiOverviewReport.input_summary_json as BusinessHealthSnapshot | null)?.data_coverage_notes)
                  && (aiOverviewReport.input_summary_json as BusinessHealthSnapshot).data_coverage_notes.length ? (
                    <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                      <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">Data coverage notes</p>
                      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-6 text-slate-600">
                        {(aiOverviewReport.input_summary_json as BusinessHealthSnapshot).data_coverage_notes.map((note, index) => (
                          <li key={index}>{note}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                <AiOverviewMarkdown markdown={aiOverviewReport.report_markdown} />
              </div>
            ) : (
              <EmptyState message={`No saved AI overview for ${dateLabel(aiOverviewAsOfDate)} yet. Choose the date and generate one to save the snapshot.`} />
            )}
          </div>
        </section>
      ) : null}

      {activeReport === 'ai_qa' ? (
        <section className="space-y-5">
          <div className="card">
            <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
              <SectionHeading
                eyebrow="AI Q/A"
                title="Ask about the business"
                subtitle="Answers use the current reporting snapshot, recent saved Q/A context, and the strategic business prompt."
              />
              <form action={askAiBusinessQuestion} className="rounded-xl border border-slate-200/70 bg-slate-50/80 p-4">
                <label className="space-y-2 text-sm font-medium text-slate-700">
                  As-of date
                  <input
                    className="input"
                    max={formatDateInput(todayCentralDate())}
                    name="as_of_date"
                    type="date"
                    defaultValue={formatDateInput(aiOverviewAsOfDate)}
                  />
                </label>
                <label className="mt-4 block space-y-2 text-sm font-medium text-slate-700">
                  Question
                  <textarea
                    className="input min-h-32 resize-y"
                    maxLength={AI_QA_MAX_QUESTION_LENGTH}
                    name="question"
                    placeholder="What should we do about pricing, hiring, cash, customers, or growth?"
                    required
                  />
                </label>
                <PendingSubmitButton className="btn-primary mt-4 w-full" label="Ask AI" pendingLabel="Answering..." />
              </form>
            </div>
            {searchParams?.qa_status === 'answered' ? (
              <div className="mt-4 rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-900">
                Answer generated and saved.
              </div>
            ) : null}
            {aiQaErrorMessage(searchParams?.qa_error) ? (
              <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
                {aiQaErrorMessage(searchParams?.qa_error)}
              </div>
            ) : null}
            {aiQaResult.error ? (
              <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-900">
                Saved AI Q/A is not available yet. Apply the new Supabase migration, then this tab will show saved questions and answers.
              </div>
            ) : null}
          </div>

          <div className="card space-y-5">
            <SectionHeading
              eyebrow={aiQaView === 'archive' ? 'Archive' : 'Recent Q/A'}
              title={aiQaView === 'archive' ? 'Archived business answers' : 'Saved business answers'}
              subtitle={`${number(aiQaTotal)} saved answer${aiQaTotal === 1 ? '' : 's'} in this view. Older active answers are archived automatically after ${number(AI_QA_ACTIVE_KEEP_COUNT)} active entries.`}
              action={
                <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
                  <Link className={aiQaView === 'active' ? 'btn-primary text-center' : 'btn-secondary text-center'} href={aiQaHref({ asOfDate: aiOverviewAsOfDate, view: 'active' })}>Recent</Link>
                  <Link className={aiQaView === 'archive' ? 'btn-primary text-center' : 'btn-secondary text-center'} href={aiQaHref({ asOfDate: aiOverviewAsOfDate, view: 'archive' })}>Archive</Link>
                </div>
              }
            />

            {!aiQaRows.length ? (
              <EmptyState message={aiQaView === 'archive' ? 'No archived AI Q/A yet.' : 'No AI business questions have been saved yet.'} />
            ) : null}

            <div className="space-y-4">
              {aiQaRows.map((row, index) => {
                const generatedBy = relatedOne(row.profiles);
                return (
                  <details key={row.id} className="rounded-xl border border-slate-200/70 bg-white/70 px-4 py-3" open={index === 0}>
                    <summary className="cursor-pointer list-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:ring-offset-4">
                      <div className="flex flex-col gap-2 lg:flex-row lg:items-start lg:justify-between">
                        <div>
                          <p className="font-semibold leading-6 text-slate-950">{row.question}</p>
                          <p className="mt-1 text-xs text-slate-500">
                            Asked {aiQaTimestamp(row.generated_at)} by {adminLabel(generatedBy ?? undefined)} · As of {dateLabel(parseDateInput(row.as_of_date))} · {row.model}
                          </p>
                        </div>
                        {row.archived_at ? (
                          <span className="w-fit rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700">Archived</span>
                        ) : null}
                      </div>
                    </summary>
                    <div className="mt-4 border-t border-slate-200 pt-4">
                      <AiOverviewMarkdown markdown={row.answer_markdown} />
                    </div>
                  </details>
                );
              })}
            </div>

            <div className="flex flex-col items-start gap-3 border-t border-slate-200 pt-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm text-slate-500">Page {number(aiQaPage)}</p>
              <div className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row">
                {aiQaHasPrevious ? (
                  <Link className="btn-secondary text-center" href={aiQaHref({ asOfDate: aiOverviewAsOfDate, page: aiQaPage - 1, view: aiQaView })}>Previous</Link>
                ) : null}
                {aiQaHasNext ? (
                  <Link className="btn-secondary text-center" href={aiQaHref({ asOfDate: aiOverviewAsOfDate, page: aiQaPage + 1, view: aiQaView })}>Next</Link>
                ) : null}
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {activeReport === 'overview' ? (
        <>
          <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
            <StatTile label="Revenue" value={money(profitabilityDashboard.current.revenueCents)} detail={`${number(profitabilityDashboard.current.orderCount)} shipped order${profitabilityDashboard.current.orderCount === 1 ? '' : 's'} in range.`} />
            <StatTile label="Product COGS" value={money(profitabilityDashboard.current.productCogsCents)} detail="Material, labor, and fixed production COGS." />
            <StatTile label="Shipping COGS" value={money(profitabilityDashboard.current.shippingCogsCents)} detail="Order shipping cost allocated to lines." />
            <StatTile label="Processing Fees" value={money(profitabilityDashboard.current.processingFeeCogsCents)} detail="Payment processing COGS on shipped orders." />
            <StatTile label="Donation COGS" value={money(profitabilityDashboard.current.donationCogsCents)} detail="Shopify: $1 per bag. Wholesale: 1% of shipped order revenue." />
            <StatTile label="Gross Profit" value={money(profitabilityDashboard.current.grossProfitCents)} detail={`${profitabilityDashboard.current.estimatedLineCount} estimated line${profitabilityDashboard.current.estimatedLineCount === 1 ? '' : 's'} in this range.`} />
            <StatTile label="Margin" value={`${percent(profitabilityDashboard.current.marginPercent).replace('+', '')}`} detail={`${signedMoney(profitabilityDashboard.current.grossProfitCents - profitabilityDashboard.previous.grossProfitCents)} vs previous range.`} />
          </section>
          <section className="card space-y-5">
            <SectionHeading
              eyebrow="COGS split"
              title="Where product cost is landing"
              subtitle="COGS comes from shipped order item snapshots; older shipped lines without snapshots are marked as estimated."
            />
            <CogsSplitGrid current={profitabilityDashboard.current} />
          </section>
          <section className="grid gap-5 xl:grid-cols-2">
            <div className="card space-y-5">
              <SectionHeading eyebrow="Best centers" title="Top center profit" subtitle="Highest gross profit after product, shipping, processing, and donation COGS." />
              <CenterProfitabilityTable rows={profitabilityDashboard.centerRows.slice(0, 6)} />
            </div>
            <div className="card space-y-5">
              <SectionHeading eyebrow="Best items" title="Top item profit" subtitle="Highest gross profit after allocated shipping." />
              <ItemProfitabilityTable rows={profitabilityDashboard.itemRows.slice(0, 6)} />
            </div>
          </section>
        </>
      ) : null}

      {activeReport === 'centers' ? (
        <section className="card space-y-5">
          <SectionHeading
            eyebrow="Center profitability"
            title="Profit by customer or center"
            subtitle="Revenue, COGS split, shipping COGS, gross profit, margin, order count, and estimated line visibility."
          />
          <CenterProfitabilityTable rows={limitReportDetailRows(profitabilityDashboard.centerRows, detailPage)} />
          <DetailRowLimitNotice total={profitabilityDashboard.centerRows.length} />
        </section>
      ) : null}

      {activeReport === 'items' ? (
        <section className="card space-y-5">
          <SectionHeading
            eyebrow="Item profitability"
            title="Profit by product"
            subtitle="Item-level revenue, average price per raw coffee pound sold, product COGS before shipping, allocated shipping COGS, profit, and margin."
          />
          <ItemProfitabilityTable rows={profitabilityDashboard.itemRows} showAveragePricePerPound />
        </section>
      ) : null}

      {activeReport === 'margin' ? (
        <section className="space-y-5">
          <div className="card space-y-5">
            <SectionHeading
              eyebrow="Margin health"
              title="Is the business getting healthier?"
              subtitle={`Selected range compared with a trailing 8-week baseline (${dateLabel(profitabilityDashboard.marginHealth.baselineRange.trailingStart)} through ${dateLabel(addDays(profitabilityDashboard.marginHealth.baselineRange.trailingEndExclusive, -1))}) and the immediately previous equal-length range.`}
            />
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <StatTile label="Gross Margin" value={`${number(profitabilityDashboard.current.marginPercent, 1)}%`} detail={`${money(profitabilityDashboard.current.grossProfitCents)} gross profit on shipped orders.`} />
              <StatTile label="Profit / $1k Revenue" value={money((profitabilityDashboard.current.marginPercent / 100) * 100000)} detail="Normalizes profit quality so revenue swings do not hide margin health." />
              <StatTile label="Revenue / Day" value={metricValue(profitabilityDashboard.marginHealth.salesMetrics[0], profitabilityDashboard.marginHealth.salesMetrics[0]?.currentValue ?? 0)} detail={`${metricChange(profitabilityDashboard.marginHealth.salesMetrics[0])} versus the trailing 8-week baseline.`} />
              <StatTile label="Orders / Day" value={metricValue(profitabilityDashboard.marginHealth.salesMetrics[1], profitabilityDashboard.marginHealth.salesMetrics[1]?.currentValue ?? 0)} detail={`${metricChange(profitabilityDashboard.marginHealth.salesMetrics[1])} versus the trailing 8-week baseline.`} />
            </div>
          </div>

          <div className="card space-y-5">
            <SectionHeading eyebrow="Sales strength" title="Pace, order size, and density" subtitle="These are normalized by days and orders so the report does not compare a partial month to a full month." />
            <MarginHealthMetricTable rows={profitabilityDashboard.marginHealth.salesMetrics} />
          </div>

          <div className="card space-y-5">
            <SectionHeading eyebrow="Unit economics" title="Margin drivers at current revenue" subtitle="Estimated impact shows what each driver is worth at current revenue or volume versus the trailing 8-week baseline." />
            <MarginHealthMetricTable rows={profitabilityDashboard.marginHealth.unitEconomicsRows} />
          </div>

          <section className="grid gap-5 xl:grid-cols-2">
            <div className="card space-y-5">
              <SectionHeading eyebrow="Top margin leaks" title="Products pulling margin down" subtitle="Ranked by margin-rate decline multiplied by current revenue." />
              <MarginLeakTable rows={profitabilityDashboard.marginHealth.productLeaks} emptyLabel="No product-level margin leaks found for the selected range." />
            </div>
            <div className="card space-y-5">
              <SectionHeading eyebrow="Top margin leaks" title="Centers pulling margin down" subtitle="Ranked by margin-rate decline multiplied by current revenue." />
              <MarginLeakTable rows={profitabilityDashboard.marginHealth.centerLeaks} emptyLabel="No center-level margin leaks found for the selected range." />
            </div>
          </section>

          <div className="card space-y-5">
            <SectionHeading eyebrow="COGS timing" title="Is timing hiding the answer?" subtitle="Compares COGS recognized on shipments, COGS created in production, and value still sitting in finished-good inventory." />
            <CogsTimingGrid centerId={centerId} productId={productId} summary={profitabilityDashboard.marginHealth.cogsTiming} />
          </div>
        </section>
      ) : null}

      {activeReport === 'recent_order_gpm' ? (
        <section id="shipped-order-gpm" className="card space-y-5">
          <SectionHeading
            eyebrow="Recent Order GPM"
            title="Shipped orders"
            subtitle="Revenue includes Shopify shipping collected, but excludes sales tax. Margin still deducts carrier costs, product costs, processing, and donations. Product filters allocate shipping revenue across the order."
          />
          {recentOrderPage.error ? (
            <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm font-semibold text-rose-800">{recentOrderPage.error}</p>
          ) : (
            <>
              <RecentOrderGpmTable rows={recentOrderGpmRows} />
              {recentOrderTotal > 0 ? (
                <nav aria-label="Shipped orders pagination" className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm text-slate-600">
                    Showing {number((recentOrderPageNumber - 1) * RECENT_ORDER_GPM_PAGE_SIZE + 1)}–{number(Math.min(recentOrderTotal, recentOrderPageNumber * RECENT_ORDER_GPM_PAGE_SIZE))} of {number(recentOrderTotal)} orders
                    {' · '}Page {number(recentOrderPageNumber)} of {number(recentOrderPageCount)}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {recentOrderPageNumber > 1 ? (
                      <AdminNavigationLink href={recentOrderPageHref(recentOrderPageNumber - 1)} className="btn-secondary" label="Previous shipped orders page">Previous</AdminNavigationLink>
                    ) : null}
                    {recentOrderPageNumber < recentOrderPageCount ? (
                      <AdminNavigationLink href={recentOrderPageHref(recentOrderPageNumber + 1)} className="btn-secondary" label="Next shipped orders page">Next</AdminNavigationLink>
                    ) : null}
                  </div>
                </nav>
              ) : null}
            </>
          )}
        </section>
      ) : null}

      {activeReport === 'labor_paid_gpm' ? (
        <LaborPaidGpmReport summary={laborPaidGpmSummary} trend={laborPaidGpmTrend} />
      ) : null}

      {activeReport === 'simulator' ? (
        <GrossProfitSimulatorReport
          detailPage={detailPage}
          activeTab={simulatorTab}
          centerId={centerId}
          dashboard={simulatorDashboard}
          laborPercentDelta={laborPercentDelta}
          laborMinutesOverrides={laborMinutesOverrides}
          laborRateOverrides={laborRateOverridesCents}
          materialSupplyPercentDelta={materialSupplyPercentDelta}
          monthValue={formatMonthInput(selectedMonth)}
          overrides={itemUnitCostOverrides}
          productId={productId}
          rangeEndInput={rangeEndInput}
          rangeStartInput={formatDateInput(rangeStart)}
          rawCoffeePercentDelta={rawCoffeePercentDelta}
          resetHref={simulatorResetHref}
          salesRepId={selectedSalesRepId}
          scenarioPricePerPoundCents={scenarioPricePerPoundCents}
        />
      ) : null}

      {activeReport === 'production' ? (
        <>
          <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
            <StatTile label="Runs" value={number(profitabilityDashboard.productionSummary.runCount)} detail={`${quantity(profitabilityDashboard.productionSummary.quantityProduced)} finished units produced.`} />
            <StatTile label="Actual COGS" value={money(profitabilityDashboard.productionSummary.actualCostCents)} detail="Total actual cost snapshotted into production lots." />
            <StatTile label="Estimated COGS" value={money(profitabilityDashboard.productionSummary.estimatedCostCents)} detail="Expected recipe cost before actual usage." />
            <StatTile label="Variance" value={signedMoney(profitabilityDashboard.productionSummary.varianceCents)} detail="Actual production cost minus estimate." />
            <StatTile label="Labor" value={money(profitabilityDashboard.productionSummary.laborCostCents)} detail={`${money(profitabilityDashboard.productionSummary.fixedCostCents)} fixed packaging in runs.`} />
          </section>
          <section className="card space-y-5">
            <SectionHeading
              eyebrow="Coffee sold"
              title="Pounds sold by raw material"
              subtitle="Uses shipped order lines and each product recipe's raw coffee weight, without applying waste or shrinkage."
              action={coffeeSoldByRawMaterialSummary.unweightedLineCount ? <span className="rounded-full bg-amber-50 px-3 py-1 text-sm font-semibold text-amber-800">{number(coffeeSoldByRawMaterialSummary.unweightedLineCount)} unweighted line{coffeeSoldByRawMaterialSummary.unweightedLineCount === 1 ? '' : 's'}</span> : null}
            />
            <CoffeeSoldByRawMaterialGrid summary={coffeeSoldByRawMaterialSummary} />
          </section>
          <section className="card space-y-5">
            <SectionHeading
              eyebrow="Production & COGS"
              title="Expected versus actual run cost"
              subtitle="Shows actual production cost, estimated recipe cost, labor, fixed packaging, and material usage variance."
            />
            <ProductionCogsTable rows={limitReportDetailRows(profitabilityDashboard.productionRows, detailPage)} />
            <DetailRowLimitNotice total={profitabilityDashboard.productionRows.length} />
          </section>
        </>
      ) : null}

      {activeReport === 'inventory' ? (
        <>
          <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
            <StatTile label="Raw Coffee Value" value={money(profitabilityDashboard.inventorySummary.rawCoffeeValueCents)} detail="Remaining raw coffee lot value." />
            <StatTile label="Materials Value" value={money(profitabilityDashboard.inventorySummary.materialSupplyValueCents)} detail="Tracked materials and supplies on hand." />
            <StatTile label="Sellable Value" value={money(profitabilityDashboard.inventorySummary.sellableValueCents)} detail="Finished goods value including negative shipment and sample shortages." />
            <StatTile label="Negative Items" value={number(profitabilityDashboard.inventorySummary.negativeSellableCount)} detail="Sellable products below zero on hand." />
            <StatTile label="Sample Box COGS" value={money(sampleBoxSummary.totalCents)} detail={`${quantity(sampleBoxSummary.boxes)} sample boxes; shown as prospecting expense only.`} />
          </section>
          <section className="grid gap-5 xl:grid-cols-[1.1fr_0.9fr]">
            <div className="card space-y-5">
              <SectionHeading
                eyebrow="Inventory value"
                title="Stock value by item"
                subtitle="Raw coffee, materials, and sellable inventory stay separated; sellable items can show negative when shipped short."
              />
              <InventoryValueTable rows={limitReportDetailRows(profitabilityDashboard.inventoryRows, detailPage)} />
              <DetailRowLimitNotice total={profitabilityDashboard.inventoryRows.length} />
            </div>
            <div className="card space-y-5">
              <SectionHeading
                eyebrow="Non-inventory expenses"
                title="Spend versus recipe-imputed COGS"
                subtitle="Tape and labels are visible as spend, but not deducted again from gross margin."
              />
              <FixedExpenseTable rows={profitabilityDashboard.fixedExpenseComparisonRows} />
            </div>
          </section>
          <section className="card space-y-5">
            <SectionHeading
              eyebrow="Sample / Prospecting Expense"
              title="Sample box COGS"
              subtitle="Sample boxes consume inventory and finished products, but stay separate from shipped-order gross margin and commissions."
            />
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
              <StatTile label="Total Sample COGS" value={money(sampleBoxSummary.totalCents)} detail={`${sampleBoxSummary.estimatedCount} estimated sample line${sampleBoxSummary.estimatedCount === 1 ? '' : 's'} in range.`} />
              <StatTile label="Coffee & Materials" value={money(sampleBoxSummary.inventoryCents)} detail="Raw coffee and packaging consumed FIFO." />
              <StatTile label="Finished Products" value={money(sampleBoxSummary.productCents)} detail="Included products and special add-ons." />
              <StatTile label="Fixed Costs" value={money(sampleBoxSummary.fixedCents)} detail="Sample shipping and miscellaneous costs." />
              <StatTile label="Boxes Sent" value={quantity(sampleBoxSummary.boxes)} detail="Sample boxes recorded in the selected range." />
            </div>
          </section>
        </>
      ) : null}

      {activeReport === 'sample_spend' ? (
        <SampleSpendReport summary={sampleSpendSummary} />
      ) : null}

      {activeReport === 'inventory_adjustments' ? (
        <>
          <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
            <StatTile
              label="Net Impact"
              value={signedMoney(inventoryAdjustmentReport.summary.netCents)}
              detail="Added value minus removed value for the selected range."
            />
            <StatTile
              label="Added Value"
              value={money(inventoryAdjustmentReport.summary.addedCents)}
              detail="Dollar value added through count corrections, starting counts, and other positive adjustments."
            />
            <StatTile
              label="Removed Value"
              value={money(inventoryAdjustmentReport.summary.removedCents)}
              detail="Dollar value removed through lost, damaged, expired, sample, or other negative adjustments."
            />
            <StatTile
              label="Adjustments"
              value={number(inventoryAdjustmentReport.summary.adjustmentCount)}
              detail={`${number(inventoryAdjustmentReport.summary.touchedItemCount)} item${inventoryAdjustmentReport.summary.touchedItemCount === 1 ? '' : 's'} affected.`}
            />
            <StatTile
              label="Avg Dollar Move"
              value={money(inventoryAdjustmentReport.summary.averageAbsCents)}
              detail="Average absolute dollar value per adjustment entry."
            />
          </section>

          <section className="card space-y-5">
            <SectionHeading
              eyebrow="Inventory categories"
              title="Dollar impact by inventory type"
              subtitle="Separates raw coffee, materials and supplies, and finished goods so operational corrections do not get blended together."
            />
            <InventoryAdjustmentCategoryTable rows={inventoryAdjustmentReport.categoryRows} />
          </section>

          <section className="card space-y-5">
            <SectionHeading
              eyebrow="Items"
              title="Adjustment totals by item"
              subtitle="Shows quantity changes and dollar impact per item, with additions and removals kept separate before netting."
            />
            <InventoryAdjustmentItemTable rows={limitReportDetailRows(inventoryAdjustmentReport.itemRows, detailPage)} />
            <DetailRowLimitNotice total={inventoryAdjustmentReport.itemRows.length} />
          </section>

          <section className="card space-y-5">
            <SectionHeading
              eyebrow="Adjustment log"
              title="Individual inventory adjustment entries"
              subtitle="Every loaded adjustment in the selected range with reason, notes, quantity, unit cost, and signed dollar impact."
            />
            <InventoryAdjustmentDetailTable rows={limitReportDetailRows(inventoryAdjustmentReport.detailRows, detailPage)} />
            <DetailRowLimitNotice total={inventoryAdjustmentReport.detailRows.length} />
          </section>
        </>
      ) : null}

      {activeReport === 'sales' ? (
        <>
      <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
        <StatTile label="Revenue Today" value={money(dashboard.dailySnapshot.revenueTodayCents)} detail={`${number(dashboard.dailySnapshot.ordersToday)} order${dashboard.dailySnapshot.ordersToday === 1 ? '' : 's'} today.`} />
        <StatTile label="MTD Revenue" value={money(dashboard.dailySnapshot.revenueMonthToDateCents)} detail={`${signedMoney(dashboard.dailySnapshot.revenueComparedToSameDayLastMonthCents)} vs same day last month.`} />
        <StatTile label="MTD Orders" value={number(dashboard.dailySnapshot.ordersMonthToDate)} detail={`${dashboard.dailySnapshot.orderComparedToSameDayLastMonth >= 0 ? '+' : ''}${number(dashboard.dailySnapshot.orderComparedToSameDayLastMonth)} vs same day last month.`} />
        <StatTile label="Projected Revenue" value={money(dashboard.dailySnapshot.projectedMonthEndRevenueCents)} detail={`${number(dashboard.dailySnapshot.projectedMonthEndOrders)} projected month-end orders.`} />
        <StatTile label="Due Customers" value={number(dashboard.dailySnapshot.customersDueOrOverdue)} detail={`Top product this month: ${dashboard.dailySnapshot.topProductThisMonth}.`} />
      </section>

      <section className="card space-y-5">
        <SectionHeading
          eyebrow="Month over month"
          title={`${shortMonthLabel(dashboard.monthStart)} versus ${shortMonthLabel(dashboard.previousMonthStart)}`}
          subtitle="Calendar-month sales comparison with revenue, order volume, product quantity, order value, and customer movement."
          action={activeFilterCount ? <span className="rounded-full bg-teal-50 px-3 py-1 text-sm font-semibold text-teal-800">{activeFilterCount} filter{activeFilterCount === 1 ? '' : 's'}</span> : null}
        />
        <MetricComparisonTable rows={dashboard.monthComparisonRows} />
      </section>

      <section className="grid gap-5 xl:grid-cols-[0.95fr_1.05fr]">
        <div className="card space-y-5">
          <SectionHeading
            eyebrow="Month to date"
            title={`Through day ${dashboard.mtdComparison.selectedPeriodEndDay}`}
            subtitle={`Compares ${shortMonthLabel(dashboard.monthStart)} through day ${dashboard.mtdComparison.selectedPeriodEndDay} with ${shortMonthLabel(dashboard.previousMonthStart)} through day ${dashboard.mtdComparison.previousPeriodEndDay}.`}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <StatTile label="Current MTD Revenue" value={money(dashboard.mtdComparison.current.revenueCents)} detail={`${percent(dashboard.mtdComparison.revenuePercentAhead)} versus same day last month.`} />
            <StatTile label="Last Month Same Day" value={money(dashboard.mtdComparison.previous.revenueCents)} detail={`${number(dashboard.mtdComparison.previous.orderCount)} orders through the comparison day.`} />
            <StatTile label="Current MTD Orders" value={number(dashboard.mtdComparison.current.orderCount)} detail={`${percent(dashboard.mtdComparison.orderPercentAhead)} versus same day last month.`} />
            <StatTile label="Projected Orders" value={number(dashboard.mtdComparison.projectedOrderCount)} detail={`${money(dashboard.mtdComparison.projectedRevenueCents)} projected revenue at current pace.`} />
          </div>
        </div>

        <div className="card space-y-5">
          <SectionHeading
            eyebrow="Forecast"
            title={`${monthLabel(dashboard.monthStart)} month-end forecast`}
            subtitle={dashboard.forecast.method}
            action={<span className="rounded-full bg-slate-100 px-3 py-1 text-sm font-semibold text-slate-700">{dashboard.forecast.confidence} confidence</span>}
          />
          {dashboard.forecast.fallbackMessage ? (
            <EmptyState message={dashboard.forecast.fallbackMessage} />
          ) : (
            <div className="grid gap-3 sm:grid-cols-3">
              <StatTile label="Forecast Revenue" value={money(dashboard.forecast.forecastRevenueCents)} detail={`${money(dashboard.forecast.currentPaceRevenueCents)} from current pace.`} />
              <StatTile label="Forecast Orders" value={number(dashboard.forecast.forecastOrderCount)} detail={`${dashboard.forecast.historicalMonthsUsed} historical month${dashboard.forecast.historicalMonthsUsed === 1 ? '' : 's'} with orders.`} />
              <StatTile label="Historical Average" value={money(dashboard.forecast.historicalAverageRevenueCents)} detail="Prior three-month average revenue." />
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[42rem] border-separate border-spacing-y-2 text-left text-sm">
              <thead>
                <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
                  <th className="px-4 py-2">Product demand</th>
                  <th className="px-4 py-2 text-right">Forecast qty</th>
                  <th className="px-4 py-2 text-right">Recommended qty</th>
                  <th className="px-4 py-2 text-right">Prior month</th>
                  <th className="px-4 py-2">Confidence</th>
                </tr>
              </thead>
              <tbody>
                {dashboard.forecast.productDemand.slice(0, 6).map((row) => (
                  <tr key={row.productId} className="bg-white/65">
                    <td className="rounded-l-xl px-4 py-3 font-semibold text-slate-950">{row.productName}</td>
                    <td className="px-4 py-3 text-right text-slate-700">{quantity(row.forecastQty)}</td>
                    <td className="px-4 py-3 text-right font-semibold text-teal-800">{number(row.recommendedQty)}</td>
                    <td className="px-4 py-3 text-right text-slate-700">{quantity(row.priorMonthQty)}</td>
                    <td className="rounded-r-xl px-4 py-3 text-slate-700">{row.confidence}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!dashboard.forecast.productDemand.length ? <EmptyState message="No product demand forecast is available for the selected filters." /> : null}
        </div>
      </section>

      <section className="grid gap-5 xl:grid-cols-[1fr_0.8fr]">
        <div className="card space-y-5">
          <SectionHeading
            eyebrow="Product sales"
            title="Product-level revenue and demand"
            subtitle="Range-based product sales with month-over-month product growth and decline."
          />
          <ProductTable rows={limitReportDetailRows(dashboard.productSalesRows, detailPage)} />
          <DetailRowLimitNotice total={dashboard.productSalesRows.length} />
        </div>
        <div className="grid gap-5">
          <div className="card space-y-4">
            <SectionHeading eyebrow="Top selling" title="Top products" subtitle="Highest revenue in the selected range." />
            <ProductRankList rows={dashboard.topSellingProducts} emptyLabel="No top products yet for this range." />
          </div>
          <div className="card space-y-4">
            <SectionHeading eyebrow="Slow moving" title="Lowest movement" subtitle="Products with the least selected-range sales activity." />
            <ProductRankList rows={dashboard.slowMovingProducts} emptyLabel="No slow-moving product data yet." />
          </div>
        </div>
      </section>

      <section className="card space-y-5">
        <SectionHeading
          eyebrow="Customer sales"
          title="Customer revenue and status"
          subtitle="Customer-level revenue, order count, lifetime revenue, first and last order dates, and automatically calculated status."
        />
        <CustomerTable rows={limitReportDetailRows(dashboard.customerSalesRows, detailPage)} />
        <DetailRowLimitNotice total={dashboard.customerSalesRows.length} />
      </section>

      <section className="card space-y-5">
        <SectionHeading
          eyebrow="Reorder risk"
          title="Customers due or overdue for another order"
          subtitle="Order history estimates each customer's normal cadence and highlights accounts past their reorder window."
        />
        <ReorderTable rows={limitReportDetailRows(dashboard.reorderRiskRows, detailPage)} />
        <DetailRowLimitNotice total={dashboard.reorderRiskRows.length} />
      </section>

      <section className="card space-y-5">
        <SectionHeading
          eyebrow="Inventory planning"
          title="Product demand and stock coverage"
          subtitle="Forecasted product demand, current available finished goods when tracked, runout timing, and rounded whole-unit recommendations."
        />
        <InventoryTable rows={limitReportDetailRows(dashboard.inventoryPlanningRows, detailPage)} unavailable={inventoryUnavailable} />
        <DetailRowLimitNotice total={dashboard.inventoryPlanningRows.length} />
      </section>
        </>
      ) : null}

      {activeReport === 'prospecting' ? (
        <ProspectingReport
          profilesById={prospectingProfilesById}
          salesProfileId={prospectingReportScope.salesProfileId}
          summary={prospectingSummary}
        />
      ) : null}
    </div>
  );
  timing.checkpoint('jsx_build');
  const sample = timing.finish({ orders: ordersResult.data?.length ?? 0, items: orderItemsResult.data?.length ?? 0, production_runs: productionRunsResult.data?.length ?? 0, production_inputs: productionRunInputsResult.data?.length ?? 0, cache_hits: reportData.stats.hits, cache_misses: reportData.stats.misses });
  return <>{sample ? <PagePerformanceMarker sample={sample} /> : null}{content}</>;
}
