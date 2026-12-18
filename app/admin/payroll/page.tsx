import Link from 'next/link';
import { CalendarDays, ChevronDown, ClipboardCheck, Download, FileChartColumn } from 'lucide-react';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import PayrollRun, { type PayrollRunRow } from '@/components/payroll-run';
import { recordPayrollPayments } from '@/lib/payroll-payment-actions';
import PayrollCompensationFields from '@/components/payroll-compensation-fields';
import PayrollMonthlyCommissions from '@/components/payroll-monthly-commissions';
import PayrollDeferredPay, { type DeferredPayBankTransaction } from '@/components/payroll-deferred-pay';
import './payroll.css';
import PendingSubmitButton from '@/components/pending-submit-button';
import StatusToast from '@/components/status-toast';
import { recordAdminAuditLog } from '@/lib/admin-audit';
import { adminCanEdit, requireAdminSectionEdit, requireAdminSectionView } from '@/lib/admin-permissions';
import { commissionMonthForDate, commissionMonthLabel, numericPercent } from '@/lib/commissions';
import { isPayrollCommissionMonth, loadPayrollCommissions, recordPayrollCommissionPaid } from '@/lib/payroll-commissions';
import { getCommissionInvoiceEligibility } from '@/lib/commission-invoice-eligibility';
import { loadDeferredPayAccounting } from '@/lib/deferred-pay-accounting-data';
import { isMileageReimbursement } from '@/lib/payroll-mileage';
import { getCurrentMonthlySalaryPayrollWindow, getCurrentPayrollWeekWindow } from '@/lib/payroll-status';
import { calculatePayrollWages, distributePayrollWages, payrollOvertimeContextRange, type PayrollEntryWages } from '@/lib/payroll-wages';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { fetchAllByIds, fetchAllPages } from '@/lib/supabase/pagination';
import {
  LABOR_WORK_TYPES,
  SALARY_LABOR_WORK_TYPES,
  UNASSIGNED_WORK_TYPE,
  completedBreakMinutes,
  compensationTypeLabel,
  dollarsInputFromCents,
  dollarsToCents,
  formatCentralDateInput,
  formatCentralDateTime,
  formatCentralDateTimeInput,
  hoursLabel,
  isLaborWorkType,
  minutesBetween,
  normalizeCompensationType,
  normalizeMoneyCents,
  normalizeSalaryLaborWorkType,
  normalizeSalaryPayFrequency,
  normalizeWorkType,
  paidMinutes,
  parseCentralDateInput,
  parseCentralDateTimeInput,
  salaryCentsForDateRange,
  salaryLaborWorkTypeLabel,
  salaryPayFrequencyLabel,
  wageCentsForMinutes,
  workTypeLabel,
  type LaborWorkType,
  type SalaryLaborWorkType,
  type SalaryPayFrequency,
  type TimeEntryWorkType,
} from '@/lib/time-clock';
import { usd } from '@/lib/utils';

type PayrollTab = 'review' | 'payroll-day' | 'payments' | 'time' | 'reports' | 'settings' | 'export';
type PayrollSettingsView = 'active' | 'deactivated';

type AdminProfileRow = {
  email: string | null;
  full_name: string | null;
  id: string;
  is_active: boolean | null;
};

type ProductionRunLaborRow = {
  actual_labor_cost_cents: number | string | null;
  quantity_produced: number | string | null;
  quantity_voided?: number | string | null;
  status?: string | null;
};

type TimeBreak = {
  break_end_at: string | null;
  break_start_at: string;
  correction_reason?: string | null;
  id: string;
  manual_reason?: string | null;
  notes?: string | null;
  status: string | null;
  void_reason?: string | null;
  voided_at?: string | null;
};

type TimeEntry = {
  admin_profile?: AdminProfileRow | AdminProfileRow[] | null;
  admin_time_breaks?: TimeBreak[];
  clock_in_at: string;
  clock_out_at: string | null;
  correction_request_note: string | null;
  correction_reason: string | null;
  hourly_rate_cents_snapshot: number | string | null;
  id: string;
  locked_at: string | null;
  manual_reason: string | null;
  notes: string | null;
  profile_id: string | null;
  status: string | null;
  void_reason: string | null;
  voided_at: string | null;
  work_type: string | null;
};

type AllocationRow = {
  id: string;
  minutes: number | string | null;
  notes: string | null;
  production_run_id: string | null;
  time_entry_id: string;
  wage_cents: number | string | null;
  work_type: string | null;
};

type TimeSettingRow = {
  active: boolean | null;
  compensation_type: string | null;
  hourly_rate_cents: number | string | null;
  profile_id: string;
  salary_amount_cents: number | string | null;
  salary_frequency: string | null;
  salary_labor_work_type: string | null;
};

type CommissionSettingRow = {
  commission_percent: number | string | null;
  hourly_offset_enabled?: boolean;
  hourly_offset_start_month?: string | null;
  is_sales_rep: boolean | null;
  profile_id: string;
};

type LaborTagAssignmentRow = {
  profile_id: string;
  work_type: string;
};

type PayrollSegment = {
  allocated: boolean;
  entry: TimeEntry;
  minutes: number;
  overtimeMinutes: number;
  overtimePremiumCents: number;
  productionRunId: string | null;
  wageCents: number;
  workType: TimeEntryWorkType;
};

type PayrollReportWorkType = TimeEntryWorkType | SalaryLaborWorkType;

type SalaryPayrollRow = {
  frequency: SalaryPayFrequency;
  profileId: string;
  salaryAmountCents: number;
  salaryCents: number;
  workType: SalaryLaborWorkType;
};

type SalaryPaymentRow = {
  approved_at: string | null;
  id: string;
  notes: string | null;
  paid_at: string | null;
  payroll_month: string;
  period_end_date: string;
  period_start_date: string;
  profile_id: string;
  salary_amount_cents: number | string | null;
  salary_frequency: string | null;
  salary_labor_work_type: string | null;
  salary_pay_cents: number | string | null;
};

type WeeklySalesSpiffRow = {
  adjustment_kind: 'sales_spiff' | 'bonus';
  first_order_id: string | null;
  amount_cents: number | string | null;
  id: string;
  notes: string | null;
  paid_at: string | null;
  profile_id: string | null;
  week_end_date: string;
  week_start_date: string;
};

type EmployeePayrollGroup = {
  entryCount: Set<string>;
  hourlyWageCents: number;
  minutes: number;
  salaryCents: number;
  spiffCents: number;
  workTypes: Map<PayrollReportWorkType, number>;
};

type WorkTypePayrollGroup = {
  entryCount: Set<string>;
  hourlyWageCents: number;
  minutes: number;
  salaryCents: number;
  spiffCents: number;
};

type PayrollLockRow = {
  id: string;
  lock_end_at: string;
  lock_start_at: string;
  locked_at: string | null;
  notes: string | null;
};

type WeeklyPaymentRow = {
  approvedEntryCount: number;
  completedEntryCount: number;
  entryCount: number;
  hourlyWageCents: number;
  lockedEntryCount: number;
  minutes: number;
  overtimeMinutes: number;
  unpaidOvertimePremiumCents: number;
  openEntryCount: number;
  profile: AdminProfileRow | null | undefined;
  profileId: string | null;
  unapprovedEntryCount: number;
  unpaidWageCents: number;
};

const PAYROLL_TABS = [
  { id: 'review', label: 'Payroll', icon: ClipboardCheck },
  { id: 'reports', label: 'Reports', icon: FileChartColumn },
] as const;

const OPEN_SHIFT_ALERT_MINUTES = 12 * 60;
const OPEN_LUNCH_ALERT_MINUTES = 2 * 60;

function payrollHref(params: Record<string, string | null | undefined> = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  const query = search.toString();
  return `/admin/payroll${query ? `?${query}` : ''}`;
}

function formatDateInputLabel(value: string) {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString('en-US', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

function safeReturnHref(formData: FormData, fallback = '/admin/payroll') {
  const value = String(formData.get('return_to') ?? '');
  return value.startsWith('/admin/payroll') ? value : fallback;
}

function stringParam(value: string | string[] | undefined) {
  return typeof value === 'string' ? value : '';
}

function activeTabParam(value: string | string[] | undefined): PayrollTab {
  if (value === 'approvals') return 'review';
  if (value === 'payroll_day') return 'payroll-day';
  if (value === 'pay') return 'payments';
  if (value === 'entries' || value === 'breaks' || value === 'manual') return 'time';
  if (value === 'overview' || value === 'labor' || value === 'production' || value === 'employee' || value === 'work-type' || value === 'exceptions') return 'reports';
  return ['review', 'payroll-day', 'payments', 'time', 'reports', 'settings', 'export'].includes(String(value)) ? value as PayrollTab : 'review';
}

function settingsViewParam(value: string | string[] | undefined): PayrollSettingsView {
  return value === 'deactivated' ? 'deactivated' : 'active';
}

function profileForEntry(entry: TimeEntry) {
  return Array.isArray(entry.admin_profile) ? entry.admin_profile[0] : entry.admin_profile;
}

function profileLabel(profile: AdminProfileRow | null | undefined) {
  return profile?.full_name || profile?.email || 'Former employee';
}

function entryBreaks(entry: TimeEntry) {
  return (entry.admin_time_breaks ?? []) as TimeBreak[];
}

function numericValue(value: unknown) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function activeProductionQuantity(run: ProductionRunLaborRow) {
  if (run.status === 'void') return 0;
  return Math.max(0, numericValue(run.quantity_produced) - numericValue(run.quantity_voided));
}

function percentInputValue(value: number | string | null | undefined) {
  const percent = numericPercent(value);
  return percent.toFixed(percent % 1 === 0 ? 0 : 2);
}

function isDateInput(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function statusTone(status: string | null | undefined) {
  if (status === 'void') return 'bg-rose-50 text-rose-700 ring-rose-100';
  if (status === 'locked') return 'bg-slate-100 text-slate-700 ring-slate-200';
  if (status === 'approved') return 'bg-emerald-50 text-emerald-700 ring-emerald-100';
  if (status === 'open') return 'bg-amber-50 text-amber-700 ring-amber-100';
  return 'bg-teal-50 text-teal-700 ring-teal-100';
}

function tabHref(tab: PayrollTab, params: Record<string, string>) {
  return payrollHref({ ...params, tab });
}

function returnToInput(value: string) {
  return <input name="return_to" type="hidden" value={value} />;
}

function normalizePayrollReportWorkType(value: string | null | undefined): PayrollReportWorkType | '' {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (raw === UNASSIGNED_WORK_TYPE) return UNASSIGNED_WORK_TYPE;
  return SALARY_LABOR_WORK_TYPES.some((workType) => workType.value === raw) ? raw as SalaryLaborWorkType : '';
}

function payrollReportWorkTypeLabel(value: PayrollReportWorkType | string | null | undefined) {
  return String(value ?? '') === 'owner' ? salaryLaborWorkTypeLabel(value) : workTypeLabel(value);
}

function errorMessage(error: string) {
  if (error === 'payroll_commission_separate') return 'Monthly commissions are recorded separately. Review the updated pay run before recording your payment.';
  if (error === 'payroll_payment_invalid') return 'The payment details are incomplete. Refresh payroll and try again.';
  if (error === 'payroll_payment_changed') return 'Payroll changed since this page loaded. Refresh and review the updated amounts before recording payment.';
  if (error === 'payroll_payment_load_error') return 'Unable to verify the full payroll amount. Refresh before recording payment.';
  if (error === 'payroll_payment_partial') return 'Some payment records may have been saved, but the batch could not be completed. Review the refreshed outstanding balances before recording the remainder; do not send the payment again.';
  if (error === 'payroll_payment_error') return 'Unable to record payment. Refresh and review the outstanding balance before retrying.';
  if (error === 'open_breaks') return 'Close open breaks before recording payroll payment.';
  if (error === 'write_denied') return 'You do not have edit access to Payroll.';
  const deferredMessages: Record<string, string> = {
    deferred_pay_permission: 'You do not have edit access to record deferred payroll payments.',
    deferred_pay_accounting_permission: 'Accounting edit access is required to match the bank transaction. You can record the payment without a bank match.',
    deferred_pay_amount_changed: 'The accrued amount changed. Refresh and review the current balance before recording payment.',
    deferred_pay_already_paid: 'That deferred payment has already been recorded. Refresh to review it.',
    deferred_pay_not_due: 'The deferred plan is still accruing or its scheduled payment date has not arrived.',
    deferred_pay_invalid_date: 'Choose the actual payment date, on or after the scheduled payment date and no later than today.',
    deferred_pay_open_shifts: 'Close eligible open shifts and breaks before recording the full lump-sum payment.',
    deferred_pay_no_balance: 'There is no deferred balance available to pay.',
    deferred_pay_already_linked: 'That deferred payment already has a matched bank transaction.',
    deferred_pay_bank_mismatch: 'Choose a dedicated bank outflow for the exact gross payment amount and the same actual payment date.',
    deferred_pay_bank_in_use: 'That bank transaction is already matched to another deferred payment.',
  };
  if (deferredMessages[error]) return deferredMessages[error];
  if (error.startsWith('deferred_pay_')) return 'Unable to save the deferred payment. Refresh the balance and check the actual payment date and any selected bank transaction before trying again.';
  if (error === 'commission_payment_error') return 'Unable to record the commission payment. Refresh and check the monthly amount before trying again.';
  if (error === 'save_error') return 'Unable to save payroll settings.';
  if (error === 'salary_invalid') return 'Choose a valid monthly salary payment.';
  if (error === 'salary_not_ready') return 'That employee is not an active monthly salaried employee.';
  if (error === 'bonus_duplicate') return 'This employee already has a bonus for those dates.';
  if (error === 'bonus_invalid') return 'Choose an active hourly or salaried employee, valid dates, and a positive amount.';
  if (error === 'spiff_invalid') return 'Choose a valid sales SPIFF week, amount, and sales rep.';
  if (error === 'spiff_invoice_unpaid') return 'This first-order SPIFF is on hold until QuickBooks confirms the first order invoice is fully paid.';
  if (error === 'spiff_invoice_error') return 'Unable to verify the first order invoice in QuickBooks. Refresh before recording this SPIFF payment.';
  if (error === 'spiff_not_ready') return 'That employee is not marked as an active sales rep.';
  if (error === 'invalid_time') return 'Check the time values and available unallocated minutes.';
  if (error === 'missing_reason') return 'A reason is required for that change.';
  if (error === 'invalid_work_type') return 'Choose a valid labor tag.';
  if (error === 'open_entries') return 'Close all open shifts before completing payroll.';
  if (error === 'unapproved_entries') return 'Approve completed shifts before completing payroll.';
  return `Could not complete that payroll action (${error}).`;
}

function successMessage(success: string) {
  if (success === 'payroll_payment_recorded') return 'Payroll payments recorded across all included pay types. No funds were transferred.';
  if (success === 'deferred_pay_paid') return 'Deferred lump-sum payment recorded. No funds were transferred.';
  if (success === 'deferred_pay_linked') return 'Deferred payment matched to the bank transaction.';
  if (success === 'commission_paid') return 'Monthly commission marked paid.';
  if (success === 'commission_already_paid') return 'That monthly commission was already marked paid.';
  if (success === 'saved') return 'Payroll settings saved.';
  if (success === 'work_type_updated') return 'Labor tag updated.';
  if (success === 'entry_corrected') return 'Time entry corrected.';
  if (success === 'manual_entry_added') return 'Manual shift added.';
  if (success === 'manual_break_added') return 'Manual lunch/break added.';
  if (success === 'break_corrected') return 'Lunch/break corrected.';
  if (success === 'break_voided') return 'Lunch/break voided.';
  if (success === 'range_locked') return 'Payroll week completed.';
  if (success === 'entries_approved') return 'Completed shifts approved.';
  if (success === 'employee_paid') return 'Employee marked paid for the selected week.';
  if (success === 'employee_already_paid') return 'Employee was already marked paid for the selected week.';
  if (success === 'salary_paid') return 'Monthly salary approved and marked paid.';
  if (success === 'salary_already_paid') return 'Monthly salary was already marked paid.';
  if (success === 'bonus_saved') return 'One-time payroll bonus saved. No payment was sent.';
  if (success === 'spiff_saved') return 'Weekly sales SPIFF saved.';
  if (success === 'spiff_paid') return 'Weekly sales SPIFF marked paid.';
  if (success === 'spiff_already_paid') return 'Weekly sales SPIFF was already marked paid.';
  if (success === 'spiff_unpaid') return 'Weekly sales SPIFF marked unpaid.';
  if (success === 'spiff_already_unpaid') return 'Weekly sales SPIFF was already unpaid.';
  if (success === 'allocation_added') return 'Labor allocation added.';
  if (success === 'allocation_removed') return 'Labor allocation removed.';
  if (success === 'entry_approved') return 'Shift approved.';
  if (success === 'entry_voided') return 'Shift voided.';
  return '';
}

async function markMonthlyCommissionPaid(formData: FormData) {
  'use server';

  const current = await requireAdminSectionEdit('payroll', payrollHref({ error: 'write_denied' }));
  const salesProfileId = String(formData.get('sales_profile_id') ?? '');
  const commissionMonth = String(formData.get('commission_month') ?? '');
  const returnTo = safeReturnHref(formData);
  const result = await recordPayrollCommissionPaid({ commissionMonth, salesProfileId, actorProfileId: current.profile.id,
    expectedPaymentCents: formData.has('payment_amount_cents') ? Number(formData.get('payment_amount_cents')) : undefined,
  });
  const returnUrl = new URL(returnTo, 'http://localhost');
  returnUrl.searchParams.delete('error');
  returnUrl.searchParams.delete('success');
  returnUrl.hash = 'monthly-commissions';
  if (result.error) {
    console.error('[admin-payroll] commission payment failed', result.error);
    returnUrl.searchParams.set('error', 'commission_payment_error');
    redirect(`${returnUrl.pathname}${returnUrl.search}${returnUrl.hash}`);
  }
  if (!result.alreadyPaid && result.payout) {
    await recordAdminAuditLog({
      action: 'monthly_commission_paid', actorProfileId: current.profile.id,
      after: result.payout, before: result.before ?? null, sectionKey: 'payroll',
      supabase: supabaseAdmin, targetProfileId: salesProfileId,
    });
  }
  revalidatePath('/admin/payroll');
  revalidatePath('/admin/sales-admin');
  revalidatePath('/admin/commission');
  returnUrl.searchParams.set('success', result.alreadyPaid ? 'commission_already_paid' : 'commission_paid');
  redirect(`${returnUrl.pathname}${returnUrl.search}${returnUrl.hash}`);
}

async function updatePayrollSettings(formData: FormData) {
  'use server';

  const current = await requireAdminSectionEdit('payroll', payrollHref({ error: 'write_denied', tab: 'settings' }));
  const profileId = String(formData.get('profile_id') ?? '');
  const returnTo = safeReturnHref(formData, payrollHref({ tab: 'settings' }));
  if (!profileId) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=save_error`);

  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('id,email,is_admin')
    .eq('id', profileId)
    .eq('is_admin', true)
    .maybeSingle();

  if (!profile) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=save_error`);

  const selectedTags = formData
    .getAll('labor_tag')
    .map(String)
    .filter(isLaborWorkType);

  const [{ data: beforeTime }, { data: beforeCommission }, { data: beforeTags }] = await Promise.all([
    supabaseAdmin
      .from('admin_time_settings')
      .select('hourly_rate_cents,compensation_type,salary_amount_cents,salary_frequency,salary_labor_work_type')
      .eq('profile_id', profileId)
      .maybeSingle(),
    supabaseAdmin
      .from('admin_commission_settings')
      .select('commission_percent,is_sales_rep')
      .eq('profile_id', profileId)
      .maybeSingle(),
    supabaseAdmin
      .from('admin_labor_tag_assignments')
      .select('work_type')
      .eq('profile_id', profileId),
  ]);

  const hourlyRateCents = dollarsToCents(String(formData.get('hourly_rate') ?? '0'));
  const compensationType = normalizeCompensationType(String(formData.get('compensation_type') ?? 'hourly'));
  const salaryAmountCents = compensationType === 'salary' ? dollarsToCents(String(formData.get('salary_amount') ?? '0')) : 0;
  const salaryFrequency = normalizeSalaryPayFrequency(String(formData.get('salary_frequency') ?? 'annual'));
  const salaryLaborWorkType = normalizeSalaryLaborWorkType(String(formData.get('salary_labor_work_type') ?? 'admin'));
  const commissionPercent = Math.min(100, numericPercent(String(formData.get('commission_percent') ?? '0')));
  const isSalesRep = formData.get('is_sales_rep') === 'on';

  const [timeResult, commissionResult, deleteTagsResult] = await Promise.all([
    supabaseAdmin.from('admin_time_settings').upsert(
      {
        active: true,
        compensation_type: compensationType,
        hourly_rate_cents: hourlyRateCents,
        profile_id: profileId,
        salary_amount_cents: salaryAmountCents,
        salary_frequency: salaryFrequency,
        salary_labor_work_type: salaryLaborWorkType,
        updated_at: new Date().toISOString(),
        updated_by: current.profile.id,
      },
      { onConflict: 'profile_id' }
    ),
    supabaseAdmin.from('admin_commission_settings').upsert(
      {
        active: true,
        commission_percent: commissionPercent,
        is_sales_rep: isSalesRep,
        profile_id: profileId,
        updated_at: new Date().toISOString(),
        updated_by: current.profile.id,
      },
      { onConflict: 'profile_id' }
    ),
    supabaseAdmin.from('admin_labor_tag_assignments').delete().eq('profile_id', profileId),
  ]);

  if (timeResult.error || commissionResult.error || deleteTagsResult.error) {
    redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=save_error`);
  }

  if (selectedTags.length) {
    const insertTagsResult = await supabaseAdmin.from('admin_labor_tag_assignments').insert(
      selectedTags.map((workType) => ({
        assigned_by: current.profile.id,
        profile_id: profileId,
        work_type: workType,
      }))
    );
    if (insertTagsResult.error) {
      redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=save_error`);
    }
  }

  if (normalizeMoneyCents(beforeTime?.hourly_rate_cents) !== hourlyRateCents) {
    await recordAdminAuditLog({
      action: 'payroll_hourly_rate_updated',
      actorProfileId: current.profile.id,
      after: { hourly_rate_cents: hourlyRateCents },
      before: { hourly_rate_cents: beforeTime?.hourly_rate_cents ?? 0 },
      sectionKey: 'payroll',
      supabase: supabaseAdmin,
      targetProfileId: profileId,
    });
  }

  const beforeCompensationType = normalizeCompensationType((beforeTime as TimeSettingRow | null | undefined)?.compensation_type);
  const beforeSalaryAmountCents = normalizeMoneyCents((beforeTime as TimeSettingRow | null | undefined)?.salary_amount_cents);
  const beforeSalaryFrequency = normalizeSalaryPayFrequency((beforeTime as TimeSettingRow | null | undefined)?.salary_frequency);
  const beforeSalaryLaborWorkType = normalizeSalaryLaborWorkType((beforeTime as TimeSettingRow | null | undefined)?.salary_labor_work_type);
  if (
    beforeCompensationType !== compensationType ||
    beforeSalaryAmountCents !== salaryAmountCents ||
    beforeSalaryFrequency !== salaryFrequency ||
    beforeSalaryLaborWorkType !== salaryLaborWorkType
  ) {
    await recordAdminAuditLog({
      action: 'payroll_compensation_updated',
      actorProfileId: current.profile.id,
      after: {
        compensation_type: compensationType,
        salary_amount_cents: salaryAmountCents,
        salary_frequency: salaryFrequency,
        salary_labor_work_type: salaryLaborWorkType,
      },
      before: {
        compensation_type: beforeCompensationType,
        salary_amount_cents: beforeSalaryAmountCents,
        salary_frequency: beforeSalaryFrequency,
        salary_labor_work_type: beforeSalaryLaborWorkType,
      },
      sectionKey: 'payroll',
      supabase: supabaseAdmin,
      targetProfileId: profileId,
    });
  }

  if (numericPercent(beforeCommission?.commission_percent) !== commissionPercent) {
    await recordAdminAuditLog({
      action: 'commission_percent_updated',
      actorProfileId: current.profile.id,
      after: { commission_percent: commissionPercent },
      before: { commission_percent: beforeCommission?.commission_percent ?? 0 },
      sectionKey: 'payroll',
      supabase: supabaseAdmin,
      targetProfileId: profileId,
    });
  }

  if (Boolean(beforeCommission?.is_sales_rep) !== isSalesRep) {
    await recordAdminAuditLog({
      action: 'sales_rep_status_updated',
      actorProfileId: current.profile.id,
      after: { is_sales_rep: isSalesRep },
      before: { is_sales_rep: Boolean(beforeCommission?.is_sales_rep) },
      sectionKey: 'payroll',
      supabase: supabaseAdmin,
      targetProfileId: profileId,
    });
  }

  const beforeTagValues = ((beforeTags ?? []) as Array<{ work_type: string }>).map((row) => row.work_type).sort();
  const afterTagValues = [...selectedTags].sort();
  if (beforeTagValues.join('|') !== afterTagValues.join('|')) {
    await recordAdminAuditLog({
      action: 'labor_tags_updated',
      actorProfileId: current.profile.id,
      after: { labor_tags: afterTagValues },
      before: { labor_tags: beforeTagValues },
      sectionKey: 'payroll',
      supabase: supabaseAdmin,
      targetProfileId: profileId,
    });
  }

  redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}success=saved`);
}

async function updateEntryWorkType(formData: FormData) {
  'use server';
  const current = await requireAdminSectionEdit('payroll', payrollHref({ error: 'write_denied', tab: 'time' }));
  const returnTo = safeReturnHref(formData, payrollHref({ tab: 'time' }));
  const entryId = String(formData.get('entry_id') ?? '');
  const workType = normalizeWorkType(String(formData.get('work_type') ?? ''));
  const reason = String(formData.get('reason') ?? '').trim();
  if (!entryId) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=save_error`);
  if (!reason) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=missing_reason`);

  const before = await supabaseAdmin.from('admin_time_entries').select('id,profile_id,work_type,status').eq('id', entryId).maybeSingle();
  const result = await supabaseAdmin
    .from('admin_time_entries')
    .update({
      correction_reason: reason,
      corrected_at: new Date().toISOString(),
      corrected_by: current.profile.id,
      updated_at: new Date().toISOString(),
      updated_by: current.profile.id,
      work_type: workType,
    })
    .eq('id', entryId);

  if (!result.error) {
    await recordAdminAuditLog({
      action: 'time_entry_work_type_updated',
      actorProfileId: current.profile.id,
      after: { work_type: workType, reason },
      before: before.data,
      sectionKey: 'payroll',
      supabase: supabaseAdmin,
      targetProfileId: before.data?.profile_id ?? null,
    });
  }

  redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}${result.error ? 'error=save_error' : 'success=work_type_updated'}`);
}

async function updateEntryTimes(formData: FormData) {
  'use server';
  const current = await requireAdminSectionEdit('payroll', payrollHref({ error: 'write_denied', tab: 'time' }));
  const returnTo = safeReturnHref(formData, payrollHref({ tab: 'time' }));
  const entryId = String(formData.get('entry_id') ?? '');
  const clockIn = parseCentralDateTimeInput(String(formData.get('clock_in_at') ?? ''));
  const clockOutRaw = String(formData.get('clock_out_at') ?? '').trim();
  const clockOut = clockOutRaw ? parseCentralDateTimeInput(clockOutRaw) : null;
  const reason = String(formData.get('reason') ?? '').trim();
  const workType = normalizeWorkType(String(formData.get('work_type') ?? ''));
  const hourlyRateCents = dollarsToCents(String(formData.get('hourly_rate') ?? '0'));
  if (!entryId || !clockIn || !reason || (clockOutRaw && !clockOut) || (clockOut && clockOut < clockIn)) {
    redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=invalid_time`);
  }

  const before = await supabaseAdmin.from('admin_time_entries').select('*').eq('id', entryId).maybeSingle();
  if (!before.data || before.data.status === 'void') redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=invalid_time`);

  const status = before.data.status === 'locked' ? 'locked' : clockOut ? before.data.status === 'approved' ? 'approved' : 'submitted' : 'open';
  const result = await supabaseAdmin
    .from('admin_time_entries')
    .update({
      clock_in_at: clockIn.toISOString(),
      clock_out_at: clockOut ? clockOut.toISOString() : null,
      corrected_at: new Date().toISOString(),
      corrected_by: current.profile.id,
      correction_reason: reason,
      hourly_rate_cents_snapshot: hourlyRateCents,
      status,
      updated_at: new Date().toISOString(),
      updated_by: current.profile.id,
      work_type: workType,
    })
    .eq('id', entryId);

  if (!result.error) {
    await recordAdminAuditLog({
      action: before.data.status === 'locked' ? 'payroll_locked_entry_corrected' : 'payroll_entry_corrected',
      actorProfileId: current.profile.id,
      after: {
        clock_in_at: clockIn.toISOString(),
        clock_out_at: clockOut ? clockOut.toISOString() : null,
        hourly_rate_cents_snapshot: hourlyRateCents,
        reason,
        status,
        work_type: workType,
      },
      before: before.data,
      sectionKey: 'payroll',
      supabase: supabaseAdmin,
      targetProfileId: before.data.profile_id,
    });
  }

  redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}${result.error ? 'error=save_error' : 'success=entry_corrected'}`);
}

async function addManualEntry(formData: FormData) {
  'use server';
  const current = await requireAdminSectionEdit('payroll', payrollHref({ error: 'write_denied', tab: 'time' }));
  const returnTo = safeReturnHref(formData, payrollHref({ tab: 'time' }));
  const profileId = String(formData.get('profile_id') ?? '');
  const clockIn = parseCentralDateTimeInput(String(formData.get('clock_in_at') ?? ''));
  const clockOut = parseCentralDateTimeInput(String(formData.get('clock_out_at') ?? ''));
  const reason = String(formData.get('reason') ?? '').trim();
  const notes = String(formData.get('notes') ?? '').trim() || null;
  const workType = normalizeWorkType(String(formData.get('work_type') ?? ''));
  let hourlyRateCents = dollarsToCents(String(formData.get('hourly_rate') ?? '0'));
  if (!profileId || !clockIn || !clockOut || clockOut < clockIn || !reason) {
    redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=invalid_time`);
  }

  if (!hourlyRateCents) {
    const { data: setting } = await supabaseAdmin
      .from('admin_time_settings')
      .select('hourly_rate_cents')
      .eq('profile_id', profileId)
      .maybeSingle();
    hourlyRateCents = normalizeMoneyCents(setting?.hourly_rate_cents);
  }

  const result = await supabaseAdmin.from('admin_time_entries').insert({
    clock_in_at: clockIn.toISOString(),
    clock_out_at: clockOut.toISOString(),
    created_by: current.profile.id,
    hourly_rate_cents_snapshot: hourlyRateCents,
    manual_reason: reason,
    notes,
    profile_id: profileId,
    status: 'submitted',
    updated_by: current.profile.id,
    work_type: workType,
  }).select('id').single();

  if (!result.error) {
    await recordAdminAuditLog({
      action: 'payroll_manual_entry_added',
      actorProfileId: current.profile.id,
      after: { ...result.data, clock_in_at: clockIn.toISOString(), clock_out_at: clockOut.toISOString(), reason, work_type: workType },
      sectionKey: 'payroll',
      supabase: supabaseAdmin,
      targetProfileId: profileId,
    });
  }

  redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}${result.error ? 'error=save_error' : 'success=manual_entry_added'}`);
}

async function addManualBreak(formData: FormData) {
  'use server';
  const current = await requireAdminSectionEdit('payroll', payrollHref({ error: 'write_denied', tab: 'time' }));
  const returnTo = safeReturnHref(formData, payrollHref({ tab: 'time' }));
  const entryId = String(formData.get('entry_id') ?? '');
  const breakStart = parseCentralDateTimeInput(String(formData.get('break_start_at') ?? ''));
  const breakEnd = parseCentralDateTimeInput(String(formData.get('break_end_at') ?? ''));
  const reason = String(formData.get('reason') ?? '').trim();
  const notes = String(formData.get('notes') ?? '').trim() || null;
  if (!entryId || !breakStart || !breakEnd || breakEnd < breakStart || !reason) {
    redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=invalid_time`);
  }

  const { data: entry } = await supabaseAdmin
    .from('admin_time_entries')
    .select('id,profile_id,status')
    .eq('id', entryId)
    .maybeSingle();
  if (!entry || entry.status === 'void') redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=invalid_time`);

  const result = await supabaseAdmin.from('admin_time_breaks').insert({
    break_end_at: breakEnd.toISOString(),
    break_start_at: breakStart.toISOString(),
    created_by: current.profile.id,
    manual_reason: reason,
    notes,
    status: 'completed',
    time_entry_id: entryId,
    updated_by: current.profile.id,
  }).select('id').single();

  if (!result.error) {
    await recordAdminAuditLog({
      action: 'payroll_manual_break_added',
      actorProfileId: current.profile.id,
      after: { ...result.data, break_end_at: breakEnd.toISOString(), break_start_at: breakStart.toISOString(), entry_id: entryId, reason },
      sectionKey: 'payroll',
      supabase: supabaseAdmin,
      targetProfileId: entry.profile_id,
    });
  }

  redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}${result.error ? 'error=save_error' : 'success=manual_break_added'}`);
}

async function updateBreakTimes(formData: FormData) {
  'use server';
  const current = await requireAdminSectionEdit('payroll', payrollHref({ error: 'write_denied', tab: 'time' }));
  const returnTo = safeReturnHref(formData, payrollHref({ tab: 'time' }));
  const breakId = String(formData.get('break_id') ?? '');
  const breakStart = parseCentralDateTimeInput(String(formData.get('break_start_at') ?? ''));
  const breakEndRaw = String(formData.get('break_end_at') ?? '').trim();
  const breakEnd = breakEndRaw ? parseCentralDateTimeInput(breakEndRaw) : null;
  const reason = String(formData.get('reason') ?? '').trim();
  if (!breakId || !breakStart || !reason || (breakEndRaw && !breakEnd) || (breakEnd && breakEnd < breakStart)) {
    redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=invalid_time`);
  }

  const before = await supabaseAdmin.from('admin_time_breaks').select('*').eq('id', breakId).maybeSingle();
  if (!before.data || before.data.status === 'void') redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=invalid_time`);
  const { data: entry } = await supabaseAdmin
    .from('admin_time_entries')
    .select('profile_id,status')
    .eq('id', before.data.time_entry_id)
    .maybeSingle();

  const result = await supabaseAdmin
    .from('admin_time_breaks')
    .update({
      break_end_at: breakEnd ? breakEnd.toISOString() : null,
      break_start_at: breakStart.toISOString(),
      corrected_at: new Date().toISOString(),
      corrected_by: current.profile.id,
      correction_reason: reason,
      status: breakEnd ? 'completed' : 'open',
      updated_at: new Date().toISOString(),
      updated_by: current.profile.id,
    })
    .eq('id', breakId);

  if (!result.error) {
    await recordAdminAuditLog({
      action: entry?.status === 'locked' ? 'payroll_locked_break_corrected' : 'payroll_break_corrected',
      actorProfileId: current.profile.id,
      after: { break_end_at: breakEnd ? breakEnd.toISOString() : null, break_start_at: breakStart.toISOString(), reason },
      before: before.data,
      sectionKey: 'payroll',
      supabase: supabaseAdmin,
      targetProfileId: entry?.profile_id ?? null,
    });
  }

  redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}${result.error ? 'error=save_error' : 'success=break_corrected'}`);
}

async function voidBreak(formData: FormData) {
  'use server';
  const current = await requireAdminSectionEdit('payroll', payrollHref({ error: 'write_denied', tab: 'time' }));
  const returnTo = safeReturnHref(formData, payrollHref({ tab: 'time' }));
  const breakId = String(formData.get('break_id') ?? '');
  const reason = String(formData.get('reason') ?? '').trim();
  if (!breakId || !reason) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=missing_reason`);

  const before = await supabaseAdmin.from('admin_time_breaks').select('*').eq('id', breakId).maybeSingle();
  if (!before.data) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=save_error`);
  const { data: entry } = await supabaseAdmin
    .from('admin_time_entries')
    .select('profile_id,status')
    .eq('id', before.data.time_entry_id)
    .maybeSingle();

  const result = await supabaseAdmin
    .from('admin_time_breaks')
    .update({
      status: 'void',
      updated_at: new Date().toISOString(),
      updated_by: current.profile.id,
      void_reason: reason,
      voided_at: new Date().toISOString(),
      voided_by: current.profile.id,
    })
    .eq('id', breakId);

  if (!result.error) {
    await recordAdminAuditLog({
      action: entry?.status === 'locked' ? 'payroll_locked_break_voided' : 'payroll_break_voided',
      actorProfileId: current.profile.id,
      after: { reason, status: 'void' },
      before: before.data,
      sectionKey: 'payroll',
      supabase: supabaseAdmin,
      targetProfileId: entry?.profile_id ?? null,
    });
  }

  redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}${result.error ? 'error=save_error' : 'success=break_voided'}`);
}

async function lockPayrollRange(formData: FormData) {
  'use server';
  const current = await requireAdminSectionEdit('payroll', payrollHref({ error: 'write_denied', tab: 'review' }));
  const returnTo = safeReturnHref(formData, payrollHref({ tab: 'review' }));
  const lockStart = parseCentralDateInput(String(formData.get('lock_start') ?? ''));
  const lockEnd = parseCentralDateInput(String(formData.get('lock_end') ?? ''), true);
  const profileId = String(formData.get('profile_id') ?? '');
  const notes = String(formData.get('notes') ?? '').trim() || null;
  if (!lockStart || !lockEnd || lockEnd < lockStart) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=invalid_time`);

  let reviewQuery = supabaseAdmin
    .from('admin_time_entries')
    .select('id,status,clock_out_at')
    .gte('clock_in_at', lockStart.toISOString())
    .lte('clock_in_at', lockEnd.toISOString())
    .limit(50000);
  if (profileId) reviewQuery = reviewQuery.eq('profile_id', profileId);
  const { data: reviewRows, error: reviewError } = await reviewQuery;
  if (reviewError) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=save_error`);
  const reviewableRows = ((reviewRows ?? []) as Array<{ clock_out_at: string | null; id: string; status: string | null }>).filter((entry) => entry.status !== 'void');
  if (reviewableRows.some((entry) => !entry.clock_out_at)) {
    redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=open_entries`);
  }
  if (reviewableRows.some((entry) => entry.clock_out_at && !['approved', 'locked'].includes(entry.status ?? ''))) {
    redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=unapproved_entries`);
  }

  const lockResult = await supabaseAdmin.from('admin_payroll_locks').insert({
    lock_end_at: lockEnd.toISOString(),
    lock_start_at: lockStart.toISOString(),
    locked_by: current.profile.id,
    notes,
  }).select('id').single();
  if (lockResult.error) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=save_error`);

  const lockableEntryIds = reviewableRows.filter((entry) => entry.clock_out_at).map((entry) => entry.id);
  const updateResult = lockableEntryIds.length
    ? await supabaseAdmin
        .from('admin_time_entries')
        .update({
          locked_at: new Date().toISOString(),
          locked_by: current.profile.id,
          status: 'locked',
          updated_at: new Date().toISOString(),
          updated_by: current.profile.id,
        })
        .in('id', lockableEntryIds)
    : { error: null };

  await recordAdminAuditLog({
    action: 'payroll_range_locked',
    actorProfileId: current.profile.id,
    after: { lock_id: lockResult.data?.id, lock_end_at: lockEnd.toISOString(), lock_start_at: lockStart.toISOString(), profile_id: profileId || null, update_error: updateResult.error?.message ?? null },
    sectionKey: 'payroll',
    supabase: supabaseAdmin,
    targetProfileId: profileId || null,
  });

  redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}${updateResult.error ? 'error=save_error' : 'success=range_locked'}`);
}

async function approveMonthlySalaryPayment(formData: FormData) {
  'use server';
  const current = await requireAdminSectionEdit('payroll', payrollHref({ error: 'write_denied', tab: 'review' }));
  const returnTo = safeReturnHref(formData, payrollHref({ tab: 'review' }));
  const profileId = String(formData.get('profile_id') ?? '');
  const payrollMonth = String(formData.get('payroll_month') ?? '');
  const periodStartDate = String(formData.get('period_start_date') ?? '');
  const periodEndDate = String(formData.get('period_end_date') ?? '');
  const notes = String(formData.get('notes') ?? '').trim() || null;

  if (!profileId || !isDateInput(payrollMonth) || !isDateInput(periodStartDate) || !isDateInput(periodEndDate)) {
    redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=salary_invalid`);
  }

  const [{ data: profile }, { data: setting }, { data: existing }] = await Promise.all([
    supabaseAdmin
      .from('profiles')
      .select('id,email,full_name,is_active')
      .eq('id', profileId)
      .eq('is_admin', true)
      .maybeSingle(),
    supabaseAdmin
      .from('admin_time_settings')
      .select('profile_id,active,compensation_type,salary_amount_cents,salary_frequency,salary_labor_work_type')
      .eq('profile_id', profileId)
      .maybeSingle(),
    supabaseAdmin
      .from('admin_salary_payroll_payments')
      .select('id')
      .eq('profile_id', profileId)
      .eq('payroll_month', payrollMonth)
      .maybeSingle(),
  ]);

  if (existing?.id) {
    redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}success=salary_already_paid`);
  }

  const salaryAmountCents = normalizeMoneyCents(setting?.salary_amount_cents);
  const salaryFrequency = normalizeSalaryPayFrequency(setting?.salary_frequency);
  const salaryLaborWorkType = normalizeSalaryLaborWorkType(setting?.salary_labor_work_type);
  const isActiveMonthlySalary =
    profile &&
    profile.is_active !== false &&
    setting?.active !== false &&
    normalizeCompensationType(setting?.compensation_type) === 'salary' &&
    salaryFrequency === 'monthly' &&
    salaryAmountCents > 0;

  if (!isActiveMonthlySalary) {
    redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=salary_not_ready`);
  }

  const now = new Date().toISOString();
  const result = await supabaseAdmin
    .from('admin_salary_payroll_payments')
    .insert({
      approved_at: now,
      approved_by: current.profile.id,
      created_by: current.profile.id,
      notes,
      paid_at: now,
      paid_by: current.profile.id,
      payroll_month: payrollMonth,
      period_end_date: periodEndDate,
      period_start_date: periodStartDate,
      profile_id: profileId,
      salary_amount_cents: salaryAmountCents,
      salary_frequency: salaryFrequency,
      salary_labor_work_type: salaryLaborWorkType,
      salary_pay_cents: salaryAmountCents,
      updated_at: now,
      updated_by: current.profile.id,
    })
    .select('id')
    .single();

  if (!result.error) {
    await recordAdminAuditLog({
      action: 'salary_payroll_marked_paid',
      actorProfileId: current.profile.id,
      after: {
        payment_id: result.data?.id,
        payroll_month: payrollMonth,
        period_end_date: periodEndDate,
        period_start_date: periodStartDate,
        salary_frequency: salaryFrequency,
        salary_labor_work_type: salaryLaborWorkType,
        salary_pay_cents: salaryAmountCents,
      },
      sectionKey: 'payroll',
      supabase: supabaseAdmin,
      targetProfileId: profileId,
    });
  }

  redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}${result.error ? 'error=save_error' : 'success=salary_paid'}`);
}

async function addWeeklySalesSpiff(formData: FormData) {
  'use server';
  const current = await requireAdminSectionEdit('payroll', payrollHref({ error: 'write_denied', tab: 'payments' }));
  const returnTo = safeReturnHref(formData, payrollHref({ tab: 'payments' }));
  const profileId = String(formData.get('profile_id') ?? '');
  const weekStartDate = String(formData.get('week_start_date') ?? '');
  const weekEndDate = String(formData.get('week_end_date') ?? '');
  const amountCents = dollarsToCents(String(formData.get('amount') ?? '0'));
  const notes = String(formData.get('notes') ?? '').trim() || null;

  if (!profileId || !isDateInput(weekStartDate) || !isDateInput(weekEndDate) || weekEndDate < weekStartDate || amountCents <= 0) {
    redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=spiff_invalid`);
  }

  const [{ data: profile }, { data: setting }] = await Promise.all([
    supabaseAdmin
      .from('profiles')
      .select('id,email,full_name,is_active,is_admin')
      .eq('id', profileId)
      .eq('is_admin', true)
      .maybeSingle(),
    supabaseAdmin
      .from('admin_commission_settings')
      .select('profile_id,active,is_sales_rep')
      .eq('profile_id', profileId)
      .maybeSingle(),
  ]);

  if (!profile || profile.is_active === false || setting?.active === false || !setting?.is_sales_rep) {
    redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=spiff_not_ready`);
  }

  const now = new Date().toISOString();
  const spiffPayload = {
    amount_cents: amountCents,
    created_by: current.profile.id,
    notes,
    profile_id: profileId,
    updated_at: now,
    updated_by: current.profile.id,
    week_end_date: weekEndDate,
    week_start_date: weekStartDate,
  };
  const result = await supabaseAdmin
    .from('admin_weekly_sales_spiffs')
    .insert(spiffPayload)
    .select('id')
    .single();

  if (!result.error) {
    await recordAdminAuditLog({
      action: 'weekly_sales_spiff_saved',
      actorProfileId: current.profile.id,
      after: {
        amount_cents: amountCents,
        notes,
        payment_id: result.data?.id,
        week_end_date: weekEndDate,
        week_start_date: weekStartDate,
      },
      sectionKey: 'payroll',
      supabase: supabaseAdmin,
      targetProfileId: profileId,
    });
  }

  redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}${result.error ? 'error=save_error' : 'success=spiff_saved'}`);
}

async function addWeeklyBonus(formData: FormData) {
  'use server';
  const current = await requireAdminSectionEdit('payroll', payrollHref({ error: 'write_denied', tab: 'payments' }));
  const returnTo = safeReturnHref(formData, payrollHref({ tab: 'payments' }));
  const profileId = String(formData.get('profile_id') ?? '');
  const start = String(formData.get('week_start_date') ?? '');
  const end = String(formData.get('week_end_date') ?? '');
  const rawAmount = String(formData.get('amount') ?? '').trim();
  const cents = dollarsToCents(rawAmount);
  const redirectWith = (key: string) => redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}${key}`);
  if (!profileId || !isDateInput(start) || !isDateInput(end) || end < start ||
      !/^\d{1,7}(?:\.\d{1,2})?$/.test(rawAmount) || !Number.isSafeInteger(cents) || cents <= 0) {
    return redirectWith('error=bonus_invalid');
  }
  const [{ data: profile, error: profileError }, { data: settings, error: settingsError }] = await Promise.all([
    supabaseAdmin.from('profiles').select('id,is_active').eq('id', profileId).eq('is_admin', true).maybeSingle(),
    supabaseAdmin.from('admin_time_settings').select('compensation_type,active').eq('profile_id', profileId).maybeSingle(),
  ]);
  if (profileError || settingsError) return redirectWith('error=save_error');
  if (!profile?.is_active || !settings?.active || !['hourly', 'salary'].includes(settings.compensation_type ?? '')) {
    return redirectWith('error=bonus_invalid');
  }
  const payload = {
    adjustment_kind: 'bonus' as const, profile_id: profileId, amount_cents: cents,
    week_start_date: start, week_end_date: end, paid_at: null,
    notes: String(formData.get('notes') ?? '').trim().slice(0, 500) || null,
    created_by: current.profile.id, updated_by: current.profile.id,
  };
  const result = await supabaseAdmin.from('admin_weekly_sales_spiffs').insert(payload).select('id').single();
  if (result.error) return redirectWith(result.error.code === '23505' ? 'error=bonus_duplicate' : 'error=save_error');
  await recordAdminAuditLog({ action: 'weekly_bonus_saved', actorProfileId: current.profile.id,
    after: { ...payload, payment_id: result.data.id }, sectionKey: 'payroll', supabase: supabaseAdmin, targetProfileId: profileId });
  return redirectWith('success=bonus_saved');
}

async function markWeeklySalesSpiffPaid(formData: FormData) {
  'use server';
  const current = await requireAdminSectionEdit('payroll', payrollHref({ error: 'write_denied', tab: 'payments' }));
  const returnTo = safeReturnHref(formData, payrollHref({ tab: 'payments' }));
  const spiffId = String(formData.get('spiff_id') ?? '');
  if (!spiffId) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=spiff_invalid`);

  const before = await supabaseAdmin
    .from('admin_weekly_sales_spiffs')
    .select('*,first_order_id')
    .eq('id', spiffId)
    .maybeSingle();

  if (before.error || !before.data) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=save_error`);
  if (before.data.paid_at) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}success=spiff_already_paid`);

  if (before.data.first_order_id) {
    const eligibility = await getCommissionInvoiceEligibility([before.data.first_order_id]);
    if (eligibility.error || !eligibility.paidOrderIds.has(before.data.first_order_id)) {
      redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=${eligibility.error ? 'spiff_invoice_error' : 'spiff_invoice_unpaid'}`);
    }
  }

  const now = new Date().toISOString();
  const result = await supabaseAdmin
    .from('admin_weekly_sales_spiffs')
    .update({
      paid_at: now,
      paid_by: current.profile.id,
      updated_at: now,
      updated_by: current.profile.id,
    })
    .eq('id', spiffId)
    .is('paid_at', null)
    .select('id')
    .maybeSingle();

  if (!result.error && !result.data) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}success=spiff_already_paid`);

  if (!result.error) {
    await recordAdminAuditLog({
      action: 'weekly_sales_spiff_marked_paid',
      actorProfileId: current.profile.id,
      after: {
        paid_at: now,
        payment_id: spiffId,
      },
      before: before.data,
      sectionKey: 'payroll',
      supabase: supabaseAdmin,
      targetProfileId: before.data.profile_id ?? null,
    });
  }

  redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}${result.error ? 'error=save_error' : 'success=spiff_paid'}`);
}

async function markWeeklySalesSpiffUnpaid(formData: FormData) {
  'use server';
  const current = await requireAdminSectionEdit('payroll', payrollHref({ error: 'write_denied', tab: 'payments' }));
  const returnTo = safeReturnHref(formData, payrollHref({ tab: 'payments' }));
  const spiffId = String(formData.get('spiff_id') ?? '');
  if (!spiffId) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=spiff_invalid`);

  const before = await supabaseAdmin
    .from('admin_weekly_sales_spiffs')
    .select('*')
    .eq('id', spiffId)
    .maybeSingle();

  if (before.error || !before.data) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=save_error`);
  if (!before.data.paid_at) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}success=spiff_already_unpaid`);

  const now = new Date().toISOString();
  const result = await supabaseAdmin
    .from('admin_weekly_sales_spiffs')
    .update({
      paid_at: null,
      paid_by: null,
      updated_at: now,
      updated_by: current.profile.id,
    })
    .eq('id', spiffId);

  if (!result.error) {
    await recordAdminAuditLog({
      action: 'weekly_sales_spiff_marked_unpaid',
      actorProfileId: current.profile.id,
      after: {
        paid_at: null,
        payment_id: spiffId,
      },
      before: before.data,
      sectionKey: 'payroll',
      supabase: supabaseAdmin,
      targetProfileId: before.data.profile_id ?? null,
    });
  }

  redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}${result.error ? 'error=save_error' : 'success=spiff_unpaid'}`);
}

async function approveCompletedWeekEntries(formData: FormData) {
  'use server';
  const current = await requireAdminSectionEdit('payroll', payrollHref({ error: 'write_denied', tab: 'review' }));
  const returnTo = safeReturnHref(formData, payrollHref({ tab: 'review' }));
  const lockStart = parseCentralDateInput(String(formData.get('lock_start') ?? ''));
  const lockEnd = parseCentralDateInput(String(formData.get('lock_end') ?? ''), true);
  const profileId = String(formData.get('profile_id') ?? '');
  if (!lockStart || !lockEnd || lockEnd < lockStart) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=invalid_time`);

  let entriesQuery = supabaseAdmin
    .from('admin_time_entries')
    .select('id,profile_id,status,clock_out_at')
    .gte('clock_in_at', lockStart.toISOString())
    .lte('clock_in_at', lockEnd.toISOString())
    .not('clock_out_at', 'is', null)
    .limit(50000);
  if (profileId) entriesQuery = entriesQuery.eq('profile_id', profileId);
  const { data: rows, error: rowsError } = await entriesQuery;
  if (rowsError) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=save_error`);

  const entriesToApprove = ((rows ?? []) as Array<{ id: string; profile_id: string; status: string | null }>).filter((entry) => entry.status !== 'void' && !['approved', 'locked'].includes(entry.status ?? ''));
  if (!entriesToApprove.length) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}success=entries_approved`);

  const result = await supabaseAdmin
    .from('admin_time_entries')
    .update({
      approved_at: new Date().toISOString(),
      approved_by: current.profile.id,
      status: 'approved',
      updated_at: new Date().toISOString(),
      updated_by: current.profile.id,
    })
    .in('id', entriesToApprove.map((entry) => entry.id))
    .or('status.is.null,status.not.in.(approved,locked,void)')
    .not('clock_out_at', 'is', null)
    .select('id');

  if (!result.error) {
    await recordAdminAuditLog({
      action: 'time_clock_entries_bulk_approved',
      actorProfileId: current.profile.id,
      after: {
        count: result.data?.length ?? 0,
        lock_end_at: lockEnd.toISOString(),
        lock_start_at: lockStart.toISOString(),
        profile_id: profileId || null,
      },
      sectionKey: 'payroll',
      supabase: supabaseAdmin,
      targetProfileId: profileId || null,
    });
  }

  revalidatePath('/admin', 'layout');
  redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}${result.error ? 'error=save_error' : 'success=entries_approved'}`);
}

async function markEmployeeWeekPaid(formData: FormData) {
  'use server';
  const current = await requireAdminSectionEdit('payroll', payrollHref({ error: 'write_denied', tab: 'payments' }));
  const returnTo = safeReturnHref(formData, payrollHref({ tab: 'payments' }));
  const lockStart = parseCentralDateInput(String(formData.get('lock_start') ?? ''));
  const lockEnd = parseCentralDateInput(String(formData.get('lock_end') ?? ''), true);
  const profileId = String(formData.get('profile_id') ?? '');
  if (!profileId || !lockStart || !lockEnd || lockEnd < lockStart) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=invalid_time`);

  const { data: rows, error: rowsError } = await supabaseAdmin
    .from('admin_time_entries')
    .select('id,profile_id,status,clock_out_at')
    .eq('profile_id', profileId)
    .gte('clock_in_at', lockStart.toISOString())
    .lte('clock_in_at', lockEnd.toISOString())
    .limit(50000);
  if (rowsError) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=save_error`);

  const reviewableRows = ((rows ?? []) as Array<{ clock_out_at: string | null; id: string; profile_id: string; status: string | null }>).filter((entry) => entry.status !== 'void');
  if (!reviewableRows.length) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=invalid_time`);
  if (reviewableRows.some((entry) => !entry.clock_out_at)) {
    redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=open_entries`);
  }
  if (reviewableRows.some((entry) => entry.clock_out_at && !['approved', 'locked'].includes(entry.status ?? ''))) {
    redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=unapproved_entries`);
  }

  const lockableEntryIds = reviewableRows.filter((entry) => entry.status === 'approved').map((entry) => entry.id);
  if (!lockableEntryIds.length) {
    redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}success=employee_already_paid`);
  }

  const now = new Date().toISOString();
  const result = await supabaseAdmin
    .from('admin_time_entries')
    .update({
      locked_at: now,
      locked_by: current.profile.id,
      status: 'locked',
      updated_at: now,
      updated_by: current.profile.id,
    })
    .in('id', lockableEntryIds);

  if (!result.error) {
    await recordAdminAuditLog({
      action: 'payroll_employee_week_marked_paid',
      actorProfileId: current.profile.id,
      after: {
        count: lockableEntryIds.length,
        lock_end_at: lockEnd.toISOString(),
        lock_start_at: lockStart.toISOString(),
        profile_id: profileId,
      },
      sectionKey: 'payroll',
      supabase: supabaseAdmin,
      targetProfileId: profileId,
    });
  }

  redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}${result.error ? 'error=save_error' : 'success=employee_paid'}`);
}

async function approveEntry(formData: FormData) {
  'use server';
  const current = await requireAdminSectionEdit('payroll', payrollHref({ error: 'write_denied', tab: 'review' }));
  const returnTo = safeReturnHref(formData, payrollHref({ tab: 'review' }));
  const entryId = String(formData.get('entry_id') ?? '');
  if (!entryId) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=save_error`);

  const before = await supabaseAdmin.from('admin_time_entries').select('*').eq('id', entryId).maybeSingle();
  if (!before.data || ['void', 'locked'].includes(before.data.status) || !before.data.clock_out_at) {
    redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=invalid_time`);
  }

  const result = await supabaseAdmin
    .from('admin_time_entries')
    .update({
      approved_at: new Date().toISOString(),
      approved_by: current.profile.id,
      status: 'approved',
      updated_at: new Date().toISOString(),
      updated_by: current.profile.id,
    })
    .eq('id', entryId)
    .eq('updated_at', before.data.updated_at)
    .or('status.is.null,status.not.in.(approved,locked,void)')
    .not('clock_out_at', 'is', null)
    .select('id')
    .maybeSingle();

  if (!result.error && result.data) {
    await recordAdminAuditLog({
      action: 'time_clock_entry_approved',
      actorProfileId: current.profile.id,
      after: { status: 'approved' },
      before: before.data,
      sectionKey: 'payroll',
      supabase: supabaseAdmin,
      targetProfileId: before.data.profile_id,
    });
  }

  revalidatePath('/admin', 'layout');
  redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}${result.error || !result.data ? 'error=payroll_payment_changed' : 'success=entry_approved'}`);
}

async function voidEntry(formData: FormData) {
  'use server';
  const current = await requireAdminSectionEdit('payroll', payrollHref({ error: 'write_denied', tab: 'time' }));
  const returnTo = safeReturnHref(formData, payrollHref({ tab: 'time' }));
  const entryId = String(formData.get('entry_id') ?? '');
  const reason = String(formData.get('reason') ?? '').trim();
  if (!entryId || !reason) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=missing_reason`);

  const before = await supabaseAdmin.from('admin_time_entries').select('*').eq('id', entryId).maybeSingle();
  const result = await supabaseAdmin
    .from('admin_time_entries')
    .update({
      status: 'void',
      updated_at: new Date().toISOString(),
      updated_by: current.profile.id,
      void_reason: reason,
      voided_at: new Date().toISOString(),
      voided_by: current.profile.id,
    })
    .eq('id', entryId);

  if (!result.error) {
    await supabaseAdmin.from('admin_time_breaks').update({
      status: 'void',
      updated_at: new Date().toISOString(),
      updated_by: current.profile.id,
      void_reason: `Parent shift voided: ${reason}`,
      voided_at: new Date().toISOString(),
      voided_by: current.profile.id,
    }).eq('time_entry_id', entryId).neq('status', 'void');

    await recordAdminAuditLog({
      action: before.data?.status === 'locked' ? 'time_clock_locked_entry_voided' : 'time_clock_entry_voided',
      actorProfileId: current.profile.id,
      after: { reason, status: 'void' },
      before: before.data,
      sectionKey: 'payroll',
      supabase: supabaseAdmin,
      targetProfileId: before.data?.profile_id ?? null,
    });
  }

  redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}${result.error ? 'error=save_error' : 'success=entry_voided'}`);
}

async function addAllocation(formData: FormData) {
  'use server';
  const current = await requireAdminSectionEdit('payroll', payrollHref({ error: 'write_denied', tab: 'time' }));
  const returnTo = safeReturnHref(formData, payrollHref({ tab: 'time' }));
  const entryId = String(formData.get('entry_id') ?? '');
  const workType = normalizeWorkType(String(formData.get('work_type') ?? ''));
  const productionRunId = workType === 'production' ? String(formData.get('production_run_id') ?? '').trim() || null : null;
  const minutes = Math.max(0, Number.parseFloat(String(formData.get('minutes') ?? '0')) || 0);
  const notes = String(formData.get('notes') ?? '').trim() || null;
  if (!entryId || minutes <= 0) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=invalid_time`);

  const [{ data: entry }, { data: breaks }, { data: existingAllocations }] = await Promise.all([
    supabaseAdmin
      .from('admin_time_entries')
      .select('id,profile_id,clock_in_at,clock_out_at,hourly_rate_cents_snapshot,status')
      .eq('id', entryId)
      .maybeSingle(),
    supabaseAdmin
      .from('admin_time_breaks')
      .select('break_start_at,break_end_at,status')
      .eq('time_entry_id', entryId),
    supabaseAdmin
      .from('admin_time_entry_allocations')
      .select('minutes')
      .eq('time_entry_id', entryId),
  ]);

  if (!entry?.clock_out_at || entry.status === 'void') redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=invalid_time`);

  const entryPaidMinutes = paidMinutes(entry, (breaks ?? []) as TimeBreak[]);
  const alreadyAllocated = (existingAllocations ?? []).reduce((sum: number, allocation: any) => sum + numericValue(allocation.minutes), 0);
  if (minutes > Math.max(0, entryPaidMinutes - alreadyAllocated) + 0.0001) {
    redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=invalid_time`);
  }

  const wageCents = wageCentsForMinutes(minutes, entry.hourly_rate_cents_snapshot);
  const result = await supabaseAdmin.from('admin_time_entry_allocations').insert({
    created_by: current.profile.id,
    minutes,
    notes,
    production_run_id: productionRunId,
    time_entry_id: entryId,
    updated_by: current.profile.id,
    wage_cents: wageCents,
    work_type: workType,
  });

  if (!result.error) {
    await recordAdminAuditLog({
      action: 'time_entry_allocation_added',
      actorProfileId: current.profile.id,
      after: { entry_id: entryId, minutes, production_run_id: productionRunId, wage_cents: wageCents, work_type: workType },
      sectionKey: 'payroll',
      supabase: supabaseAdmin,
      targetProfileId: entry.profile_id,
    });
  }

  redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}${result.error ? 'error=save_error' : 'success=allocation_added'}`);
}

async function removeAllocation(formData: FormData) {
  'use server';
  const current = await requireAdminSectionEdit('payroll', payrollHref({ error: 'write_denied', tab: 'time' }));
  const returnTo = safeReturnHref(formData, payrollHref({ tab: 'time' }));
  const allocationId = String(formData.get('allocation_id') ?? '');
  if (!allocationId) redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}error=save_error`);

  const before = await supabaseAdmin
    .from('admin_time_entry_allocations')
    .select('*,admin_time_entries(profile_id)')
    .eq('id', allocationId)
    .maybeSingle();
  const result = await supabaseAdmin.from('admin_time_entry_allocations').delete().eq('id', allocationId);
  if (!result.error) {
    const parent = Array.isArray((before.data as any)?.admin_time_entries) ? (before.data as any).admin_time_entries[0] : (before.data as any)?.admin_time_entries;
    await recordAdminAuditLog({
      action: 'time_entry_allocation_removed',
      actorProfileId: current.profile.id,
      before: before.data,
      sectionKey: 'payroll',
      supabase: supabaseAdmin,
      targetProfileId: parent?.profile_id ?? null,
    });
  }

  redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}${result.error ? 'error=save_error' : 'success=allocation_removed'}`);
}

function StatTile({ detail, label, value }: { detail: string; label: string; value: string }) {
  return (
    <div className="stat-card">
      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">{label}</p>
      <p className="mt-3 text-2xl font-semibold tracking-tight text-slate-950">{value}</p>
      <p className="mt-2 text-sm leading-6 text-slate-500">{detail}</p>
    </div>
  );
}

function EmptyState({ message }: { message: string }) {
  return <div className="rounded-2xl border border-slate-200 bg-white/60 p-4 text-sm text-slate-600">{message}</div>;
}

function buildSegments(entries: TimeEntry[], allocationsByEntry: Map<string, AllocationRow[]>, wagesByEntry: Map<string, PayrollEntryWages>) {
  const segments: PayrollSegment[] = [];
  for (const entry of entries) {
    if (entry.status === 'void' || entry.status === 'open' || !entry.clock_out_at) continue;
    const pay = wagesByEntry.get(entry.id)!;
    if (pay.minutes <= 0) continue;
    const allocations = (allocationsByEntry.get(entry.id) ?? []).filter((allocation) => numericValue(allocation.minutes) > 0);
    if (allocations.length) {
      const weights = allocations.map((allocation) => numericValue(allocation.minutes));
      const remainingMinutes = Math.max(0, pay.minutes - weights.reduce((sum, minutes) => sum + minutes, 0));
      const parts = distributePayrollWages(pay, [...weights, remainingMinutes]);
      allocations.forEach((allocation, index) => {
        const part = parts[index];
        segments.push({
          allocated: true,
          entry,
          minutes: part.minutes,
          overtimeMinutes: part.overtimeMinutes,
          overtimePremiumCents: part.overtimePremiumCents,
          productionRunId: allocation.production_run_id,
          // Preserve stored allocation base pay; distribute only the overtime premium.
          wageCents: numericValue(allocation.wage_cents) + part.overtimePremiumCents,
          workType: normalizeWorkType(allocation.work_type),
        });
      });
      if (remainingMinutes > 0) {
        const remainder = parts[parts.length - 1];
        segments.push({
          allocated: false, entry, minutes: remainder.minutes,
          overtimeMinutes: remainder.overtimeMinutes, overtimePremiumCents: remainder.overtimePremiumCents,
          productionRunId: null, wageCents: remainder.wageCents, workType: normalizeWorkType(entry.work_type),
        });
      }
      continue;
    }
    segments.push({
      allocated: false,
      entry,
      minutes: pay.minutes,
      overtimeMinutes: pay.overtimeMinutes,
      overtimePremiumCents: pay.overtimePremiumCents,
      productionRunId: null,
      wageCents: pay.wageCents,
      workType: normalizeWorkType(entry.work_type),
    });
  }
  return segments;
}

function groupSegmentsByEmployee(segments: PayrollSegment[]) {
  const grouped = new Map<string | null, EmployeePayrollGroup>();
  for (const segment of segments) {
    const row = grouped.get(segment.entry.profile_id) ?? { entryCount: new Set<string>(), hourlyWageCents: 0, minutes: 0, salaryCents: 0, spiffCents: 0, workTypes: new Map<PayrollReportWorkType, number>() };
    row.entryCount.add(segment.entry.id);
    row.minutes += segment.minutes;
    row.hourlyWageCents += segment.wageCents;
    row.workTypes.set(segment.workType, (row.workTypes.get(segment.workType) ?? 0) + segment.minutes);
    grouped.set(segment.entry.profile_id, row);
  }
  return grouped;
}

function groupSegmentsByWorkType(segments: PayrollSegment[]) {
  const grouped = new Map<PayrollReportWorkType, WorkTypePayrollGroup>();
  for (const segment of segments) {
    const row = grouped.get(segment.workType) ?? { entryCount: new Set<string>(), hourlyWageCents: 0, minutes: 0, salaryCents: 0, spiffCents: 0 };
    row.entryCount.add(segment.entry.id);
    row.minutes += segment.minutes;
    row.hourlyWageCents += segment.wageCents;
    grouped.set(segment.workType, row);
  }
  return grouped;
}

function buildWeeklyPaymentRows(entries: TimeEntry[], segments: PayrollSegment[], adminById: Map<string, AdminProfileRow>) {
  const grouped = new Map<string | null, WeeklyPaymentRow>();
  for (const entry of entries) {
    if (entry.status === 'void') continue;
    const row = grouped.get(entry.profile_id) ?? {
      approvedEntryCount: 0,
      completedEntryCount: 0,
      entryCount: 0,
      hourlyWageCents: 0,
      lockedEntryCount: 0,
      minutes: 0,
      overtimeMinutes: 0,
      unpaidOvertimePremiumCents: 0,
      openEntryCount: 0,
      profile: adminById.get(entry.profile_id ?? ''),
      profileId: entry.profile_id,
      unapprovedEntryCount: 0,
      unpaidWageCents: 0,
    };
    row.entryCount += 1;
    if (!entry.clock_out_at) {
      row.openEntryCount += 1;
    } else {
      row.completedEntryCount += 1;
      if (entry.status === 'locked') row.lockedEntryCount += 1;
      else if (entry.status === 'approved') row.approvedEntryCount += 1;
      else row.unapprovedEntryCount += 1;
    }
    grouped.set(entry.profile_id, row);
  }

  for (const segment of segments) {
    const row = grouped.get(segment.entry.profile_id);
    if (!row) continue;
    row.minutes += segment.minutes;
    row.overtimeMinutes += segment.overtimeMinutes;
    row.hourlyWageCents += segment.wageCents;
    if (segment.entry.status !== 'locked') {
      row.unpaidWageCents += segment.wageCents;
      row.unpaidOvertimePremiumCents += segment.overtimePremiumCents;
    }
  }

  return [...grouped.values()].sort((a, b) => profileLabel(a.profile).localeCompare(profileLabel(b.profile)));
}

function paymentStatus(row: WeeklyPaymentRow) {
  if (row.openEntryCount) return { label: 'Open shift', tone: 'bg-amber-50 text-amber-800 ring-amber-100' };
  if (row.unapprovedEntryCount) return { label: 'Needs approval', tone: 'bg-rose-50 text-rose-700 ring-rose-100' };
  if (row.completedEntryCount > 0 && row.lockedEntryCount === row.completedEntryCount) return { label: 'Paid', tone: 'bg-emerald-50 text-emerald-700 ring-emerald-100' };
  return { label: 'Ready to pay', tone: 'bg-teal-50 text-teal-800 ring-teal-100' };
}

function buildSalaryRows({
  filterWorkType,
  fromDate,
  selectedAdmin,
  timeSettings,
  toDate,
}: {
  filterWorkType: PayrollReportWorkType | '';
  fromDate: Date;
  selectedAdmin: string;
  timeSettings: TimeSettingRow[];
  toDate: Date;
}) {
  const rows: SalaryPayrollRow[] = [];
  for (const setting of timeSettings) {
    if (setting.active === false) continue;
    if (selectedAdmin && setting.profile_id !== selectedAdmin) continue;
    if (normalizeCompensationType(setting.compensation_type) !== 'salary') continue;
    const workType = normalizeSalaryLaborWorkType(setting.salary_labor_work_type);
    if (filterWorkType && workType !== filterWorkType) continue;
    const salaryCents = salaryCentsForDateRange({
      end: toDate,
      salaryAmountCents: setting.salary_amount_cents,
      salaryFrequency: setting.salary_frequency,
      start: fromDate,
    });
    if (salaryCents <= 0) continue;
    rows.push({
      frequency: normalizeSalaryPayFrequency(setting.salary_frequency),
      profileId: setting.profile_id,
      salaryAmountCents: normalizeMoneyCents(setting.salary_amount_cents),
      salaryCents,
      workType,
    });
  }
  return rows;
}

function applySalaryRowsToEmployeeGroups(grouped: Map<string | null, EmployeePayrollGroup>, salaryRows: SalaryPayrollRow[]) {
  for (const salary of salaryRows) {
    const row = grouped.get(salary.profileId) ?? { entryCount: new Set<string>(), hourlyWageCents: 0, minutes: 0, salaryCents: 0, spiffCents: 0, workTypes: new Map<PayrollReportWorkType, number>() };
    row.salaryCents += salary.salaryCents;
    if (!row.workTypes.has(salary.workType)) row.workTypes.set(salary.workType, 0);
    grouped.set(salary.profileId, row);
  }
}

function applySalaryRowsToWorkTypeGroups(grouped: Map<PayrollReportWorkType, WorkTypePayrollGroup>, salaryRows: SalaryPayrollRow[]) {
  for (const salary of salaryRows) {
    const row = grouped.get(salary.workType) ?? { entryCount: new Set<string>(), hourlyWageCents: 0, minutes: 0, salaryCents: 0, spiffCents: 0 };
    row.salaryCents += salary.salaryCents;
    grouped.set(salary.workType, row);
  }
}

function applyWeeklySalesSpiffsToEmployeeGroups(grouped: Map<string | null, EmployeePayrollGroup>, spiffs: WeeklySalesSpiffRow[]) {
  for (const spiff of spiffs) {
    const row = grouped.get(spiff.profile_id) ?? { entryCount: new Set<string>(), hourlyWageCents: 0, minutes: 0, salaryCents: 0, spiffCents: 0, workTypes: new Map<PayrollReportWorkType, number>() };
    row.spiffCents += normalizeMoneyCents(spiff.amount_cents);
    grouped.set(spiff.profile_id, row);
  }
}

function applyWeeklySalesSpiffsToWorkTypeGroups(grouped: Map<PayrollReportWorkType, WorkTypePayrollGroup>, spiffs: WeeklySalesSpiffRow[]) {
  for (const spiff of spiffs) {
    const category = spiff.adjustment_kind === 'bonus' ? UNASSIGNED_WORK_TYPE : 'sales';
    const row = grouped.get(category) ?? { entryCount: new Set<string>(), hourlyWageCents: 0, minutes: 0, salaryCents: 0, spiffCents: 0 };
    row.spiffCents += normalizeMoneyCents(spiff.amount_cents);
    grouped.set(category, row);
  }
}

function WorkTypeSelect({ defaultValue, includeUnassigned = true, name = 'work_type' }: { defaultValue?: string | null; includeUnassigned?: boolean; name?: string }) {
  return (
    <select className="input" name={name} defaultValue={normalizeWorkType(defaultValue)}>
      {includeUnassigned ? <option value={UNASSIGNED_WORK_TYPE}>Unassigned</option> : null}
      {LABOR_WORK_TYPES.map((workType) => (
        <option key={workType.value} value={workType.value}>{workType.label}</option>
      ))}
    </select>
  );
}

function EntriesTable({
  allocationsByEntry,
  entries,
  returnTo,
  wagesByEntry,
}: {
  allocationsByEntry: Map<string, AllocationRow[]>;
  entries: TimeEntry[];
  returnTo: string;
  wagesByEntry: Map<string, PayrollEntryWages>;
}) {
  if (!entries.length) return <EmptyState message="No time entries found for the selected filters." />;

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[86rem] border-separate border-spacing-y-2 text-left text-sm">
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
            <th className="px-4 py-2">Admin</th>
            <th className="px-4 py-2">Status</th>
            <th className="px-4 py-2">Clock in</th>
            <th className="px-4 py-2">Clock out</th>
            <th className="px-4 py-2">Tag</th>
            <th className="px-4 py-2 text-right">Lunch</th>
            <th className="px-4 py-2 text-right">Paid</th>
            <th className="px-4 py-2 text-right">Wages</th>
            <th className="px-4 py-2">Notes</th>
            <th className="px-4 py-2">Review</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => {
            const breaks = entryBreaks(entry);
            const lunchMinutes = completedBreakMinutes(breaks);
            const entryPay = wagesByEntry.get(entry.id)!;
            const entryPaidMinutes = entryPay.minutes;
            const wageCents = entryPay.wageCents;
            const profile = profileForEntry(entry);
            const allocations = allocationsByEntry.get(entry.id) ?? [];
            const allocatedMinutes = allocations.reduce((sum, allocation) => sum + numericValue(allocation.minutes), 0);
            const remainingMinutes = Math.max(0, entryPaidMinutes - allocatedMinutes);
            return (
              <tr key={entry.id} className="bg-white/70 align-top">
                <td className="rounded-l-xl px-4 py-3">
                  <p className="font-semibold text-slate-950">{profileLabel(profile)}</p>
                  <p className="mt-1 break-all text-xs text-slate-500">{profile?.email}</p>
                </td>
                <td className="px-4 py-3">
                  <span className={`inline-flex rounded-full px-3 py-1 text-xs font-semibold ring-1 ${statusTone(entry.status)}`}>{entry.status ?? 'submitted'}</span>
                </td>
                <td className="px-4 py-3 text-slate-700">{formatCentralDateTime(entry.clock_in_at)}</td>
                <td className="px-4 py-3 text-slate-700">{formatCentralDateTime(entry.clock_out_at)}</td>
                <td className="px-4 py-3 text-slate-700">{workTypeLabel(entry.work_type)}</td>
                <td className="px-4 py-3 text-right text-slate-700">{hoursLabel(lunchMinutes)}</td>
                <td className="px-4 py-3 text-right font-semibold text-slate-950">{hoursLabel(entryPaidMinutes)}{entryPay.overtimeMinutes > 0 ? <p className="mt-1 text-xs font-medium text-teal-800">{hoursLabel(entryPay.overtimeMinutes)} overtime</p> : null}</td>
                <td className="px-4 py-3 text-right font-semibold text-slate-950">{usd(wageCents)}{entryPay.overtimePremiumCents > 0 ? <p className="mt-1 text-xs font-medium text-teal-800">Includes {usd(entryPay.overtimePremiumCents)} OT premium</p> : null}</td>
                <td className="max-w-72 px-4 py-3 text-slate-600">
                  {entry.notes ? <p className="whitespace-pre-line">{entry.notes}</p> : null}
                  {entry.correction_request_note ? <p className="mt-2 rounded-xl bg-amber-50 p-2 text-amber-800">Correction request: {entry.correction_request_note}</p> : null}
                  {entry.manual_reason ? <p className="mt-2 text-xs text-slate-500">Manual: {entry.manual_reason}</p> : null}
                  {entry.void_reason ? <p className="mt-2 text-xs text-rose-700">Void: {entry.void_reason}</p> : null}
                </td>
                <td className="rounded-r-xl px-4 py-3">
                  <details className="space-y-3">
                    <summary className="cursor-pointer font-semibold text-teal-800">Manage</summary>
                    <div className="mt-3 w-80 space-y-4">
                      {entry.status !== 'void' && entry.status !== 'locked' && entry.clock_out_at ? (
                        <form action={approveEntry} className="space-y-2">
                          {returnToInput(returnTo)}
                          <input name="entry_id" type="hidden" value={entry.id} />
                          <PendingSubmitButton className="btn-secondary w-full" label="Approve" pendingLabel="Approving..." />
                        </form>
                      ) : null}
                      <form action={updateEntryWorkType} className="space-y-2">
                        {returnToInput(returnTo)}
                        <input name="entry_id" type="hidden" value={entry.id} />
                        <WorkTypeSelect defaultValue={entry.work_type} />
                        <textarea className="input min-h-20" name="reason" required placeholder="Correction reason" />
                        <PendingSubmitButton className="btn-primary w-full" label="Save Labor Tag" pendingLabel="Saving..." />
                      </form>
                      <form action={updateEntryTimes} className="space-y-2 rounded-2xl border border-slate-200 bg-white/70 p-3">
                        {returnToInput(returnTo)}
                        <input name="entry_id" type="hidden" value={entry.id} />
                        <label className="block text-xs font-semibold uppercase tracking-[0.14em] text-slate-500">
                          Clock in
                          <input className="input mt-2" name="clock_in_at" type="datetime-local" defaultValue={formatCentralDateTimeInput(entry.clock_in_at)} required />
                        </label>
                        <label className="block text-xs font-semibold uppercase tracking-[0.14em] text-slate-500">
                          Clock out
                          <input className="input mt-2" name="clock_out_at" type="datetime-local" defaultValue={formatCentralDateTimeInput(entry.clock_out_at)} />
                        </label>
                        <label className="block text-xs font-semibold uppercase tracking-[0.14em] text-slate-500">
                          Rate snapshot
                          <input className="input mt-2" name="hourly_rate" type="number" min="0" step="0.01" defaultValue={dollarsInputFromCents(entry.hourly_rate_cents_snapshot)} />
                        </label>
                        <WorkTypeSelect defaultValue={entry.work_type} />
                        <textarea className="input min-h-20" name="reason" required placeholder={entry.status === 'locked' ? 'Post-lock correction reason' : 'Correction reason'} />
                        <PendingSubmitButton className="btn-primary w-full" label="Save Time Correction" pendingLabel="Saving..." />
                      </form>
                      {entry.clock_out_at && entry.status !== 'void' ? (
                        <form action={addAllocation} className="space-y-2">
                          {returnToInput(returnTo)}
                          <input name="entry_id" type="hidden" value={entry.id} />
                          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-slate-500">Remaining: {hoursLabel(remainingMinutes)} hours</p>
                          <WorkTypeSelect defaultValue={entry.work_type} />
                          <input className="input" name="minutes" type="number" min="0.01" step="0.01" placeholder="Minutes" />
                          <textarea className="input min-h-16" name="notes" placeholder="Allocation note" />
                          <PendingSubmitButton className="btn-secondary w-full" label="Add Allocation" pendingLabel="Adding..." />
                        </form>
                      ) : null}
                      {allocations.length ? (
                        <div className="space-y-2 rounded-2xl border border-slate-200 bg-white/70 p-3">
                          <p className="font-semibold text-slate-950">Allocations</p>
                          {allocations.map((allocation) => (
                            <div key={allocation.id} className="rounded-xl bg-slate-50 p-2">
                              <p className="text-sm font-semibold text-slate-950">{workTypeLabel(allocation.work_type)} - {hoursLabel(numericValue(allocation.minutes))} hrs</p>
                              <form action={removeAllocation} className="mt-2">
                                {returnToInput(returnTo)}
                                <input name="allocation_id" type="hidden" value={allocation.id} />
                                <PendingSubmitButton className="btn-secondary w-full" label="Remove" pendingLabel="Removing..." />
                              </form>
                            </div>
                          ))}
                        </div>
                      ) : null}
                      {entry.status !== 'void' ? (
                        <form action={voidEntry} className="space-y-2">
                          {returnToInput(returnTo)}
                          <input name="entry_id" type="hidden" value={entry.id} />
                          <input className="input" name="reason" required placeholder="Void shift reason" />
                          <PendingSubmitButton className="btn-secondary w-full" label="Void Shift" pendingLabel="Voiding..." />
                        </form>
                      ) : null}
                    </div>
                  </details>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function BreaksTable({ entries, returnTo }: { entries: TimeEntry[]; returnTo: string }) {
  const rows = entries.flatMap((entry) => entryBreaks(entry).map((entryBreak) => ({ entry, entryBreak })));
  if (!rows.length) return <EmptyState message="No lunch or break records found for the selected filters." />;

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[78rem] border-separate border-spacing-y-2 text-left text-sm">
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
            <th className="px-4 py-2">Admin</th>
            <th className="px-4 py-2">Shift</th>
            <th className="px-4 py-2">Break start</th>
            <th className="px-4 py-2">Break end</th>
            <th className="px-4 py-2 text-right">Duration</th>
            <th className="px-4 py-2">Status</th>
            <th className="px-4 py-2">Manage</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ entry, entryBreak }) => (
            <tr key={entryBreak.id} className="bg-white/70 align-top">
              <td className="rounded-l-xl px-4 py-3">
                <p className="font-semibold text-slate-950">{profileLabel(profileForEntry(entry))}</p>
                <p className="mt-1 text-xs text-slate-500">{workTypeLabel(entry.work_type)}</p>
              </td>
              <td className="px-4 py-3 text-slate-700">
                {formatCentralDateTime(entry.clock_in_at)}<br />
                <span className="text-xs text-slate-500">to {formatCentralDateTime(entry.clock_out_at)}</span>
              </td>
              <td className="px-4 py-3 text-slate-700">{formatCentralDateTime(entryBreak.break_start_at)}</td>
              <td className="px-4 py-3 text-slate-700">{formatCentralDateTime(entryBreak.break_end_at)}</td>
              <td className="px-4 py-3 text-right font-semibold text-slate-950">{hoursLabel(minutesBetween(entryBreak.break_start_at, entryBreak.break_end_at))}</td>
              <td className="px-4 py-3">
                <span className={`inline-flex rounded-full px-3 py-1 text-xs font-semibold ring-1 ${statusTone(entryBreak.status)}`}>{entryBreak.status ?? 'open'}</span>
                {entryBreak.manual_reason ? <p className="mt-2 text-xs text-slate-500">Manual: {entryBreak.manual_reason}</p> : null}
                {entryBreak.void_reason ? <p className="mt-2 text-xs text-rose-700">Void: {entryBreak.void_reason}</p> : null}
              </td>
              <td className="rounded-r-xl px-4 py-3">
                <details>
                  <summary className="cursor-pointer font-semibold text-teal-800">Manage</summary>
                  <div className="mt-3 w-80 space-y-3">
                    <form action={updateBreakTimes} className="space-y-2">
                      {returnToInput(returnTo)}
                      <input name="break_id" type="hidden" value={entryBreak.id} />
                      <input className="input" name="break_start_at" type="datetime-local" defaultValue={formatCentralDateTimeInput(entryBreak.break_start_at)} required />
                      <input className="input" name="break_end_at" type="datetime-local" defaultValue={formatCentralDateTimeInput(entryBreak.break_end_at)} />
                      <textarea className="input min-h-20" name="reason" required placeholder={entry.status === 'locked' ? 'Post-lock correction reason' : 'Correction reason'} />
                      <PendingSubmitButton className="btn-primary w-full" label="Save Break" pendingLabel="Saving..." />
                    </form>
                    {entryBreak.status !== 'void' ? (
                      <form action={voidBreak} className="space-y-2">
                        {returnToInput(returnTo)}
                        <input name="break_id" type="hidden" value={entryBreak.id} />
                        <input className="input" name="reason" required placeholder="Void break reason" />
                        <PendingSubmitButton className="btn-secondary w-full" label="Void Break" pendingLabel="Voiding..." />
                      </form>
                    ) : null}
                  </div>
                </details>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ManualEntriesPanel({
  admins,
  entries,
  returnTo,
  selectedAdmin,
  timeByProfile,
}: {
  admins: AdminProfileRow[];
  entries: TimeEntry[];
  returnTo: string;
  selectedAdmin: string;
  timeByProfile: Map<string, TimeSettingRow>;
}) {
  const completedEntries = entries.filter((entry) => entry.clock_out_at && entry.status !== 'void');

  return (
    <section className="grid gap-5 xl:grid-cols-2">
      <form action={addManualEntry} className="card space-y-4">
        {returnToInput(returnTo)}
        <div>
          <h2 className="text-xl font-semibold text-slate-950">Add manual shift</h2>
          <p className="mt-1 text-sm text-slate-500">Record missed punches, approved corrections, or paid time off.</p>
        </div>
        <label className="space-y-2 text-sm font-medium text-slate-700">
          Employee
          <select className="input" name="profile_id" defaultValue={selectedAdmin}>
            <option value="">Choose admin</option>
            {admins.map((admin) => (
              <option key={admin.id} value={admin.id}>{profileLabel(admin)}{admin.is_active === false ? ' (inactive)' : ''}</option>
            ))}
          </select>
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-2 text-sm font-medium text-slate-700">
            Clock in
            <input className="input" name="clock_in_at" required type="datetime-local" />
          </label>
          <label className="space-y-2 text-sm font-medium text-slate-700">
            Clock out
            <input className="input" name="clock_out_at" required type="datetime-local" />
          </label>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-2 text-sm font-medium text-slate-700">
            Hourly rate
            <input className="input" name="hourly_rate" type="number" min="0" step="0.01" placeholder="Uses employee rate if blank/0" />
          </label>
          <label className="space-y-2 text-sm font-medium text-slate-700">
            Labor tag
            <WorkTypeSelect />
          </label>
        </div>
        <label className="block space-y-2 text-sm font-medium text-slate-700">
          Manual entry reason
          <input className="input" name="reason" list="manual-shift-reasons" required aria-describedby="manual-shift-pto-help" />
        </label>
        <datalist id="manual-shift-reasons">
          <option value="PTO" />
          <option value="Holiday PTO" />
        </datalist>
        <p id="manual-shift-pto-help" className="text-xs text-slate-500">For paid leave, choose PTO or Holiday PTO. Add any details in the notes.</p>
        <textarea className="input min-h-20" name="notes" placeholder="Optional notes" />
        <PendingSubmitButton className="btn-primary w-full sm:w-auto" label="Add Manual Shift" pendingLabel="Adding..." />
      </form>

      <form action={addManualBreak} className="card space-y-4">
        {returnToInput(returnTo)}
        <div>
          <h2 className="text-xl font-semibold text-slate-950">Add manual lunch / break</h2>
          <p className="mt-1 text-sm text-slate-500">Attach unpaid lunch or break time to a completed shift.</p>
        </div>
        <label className="space-y-2 text-sm font-medium text-slate-700">
          Shift
          <select className="input" name="entry_id" required>
            <option value="">Choose shift</option>
            {completedEntries.map((entry) => {
              const profile = profileForEntry(entry);
              const rate = timeByProfile.get(entry.profile_id ?? '');
              return (
                <option key={entry.id} value={entry.id}>
                  {profileLabel(profile)} - {formatCentralDateTime(entry.clock_in_at)} ({dollarsInputFromCents(rate?.hourly_rate_cents)}/hr current)
                </option>
              );
            })}
          </select>
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-2 text-sm font-medium text-slate-700">
            Break start
            <input className="input" name="break_start_at" required type="datetime-local" />
          </label>
          <label className="space-y-2 text-sm font-medium text-slate-700">
            Break end
            <input className="input" name="break_end_at" required type="datetime-local" />
          </label>
        </div>
        <textarea className="input min-h-20" name="reason" required placeholder="Manual break reason" />
        <textarea className="input min-h-20" name="notes" placeholder="Optional notes" />
        <PendingSubmitButton className="btn-primary w-full sm:w-auto" label="Add Break" pendingLabel="Adding..." />
      </form>
    </section>
  );
}

function PaymentsTable({
  canEditPayroll,
  fromInput,
  payments,
  returnTo,
  toInput,
}: {
  canEditPayroll: boolean;
  fromInput: string;
  payments: WeeklyPaymentRow[];
  returnTo: string;
  toInput: string;
}) {
  if (!payments.length) return <EmptyState message="No employees have time entries for this week." />;

  return (
    <div className="overflow-x-auto">
      <table className="payroll-payment-table w-full border-separate border-spacing-y-2 text-left text-sm">
        <thead>
          <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
            <th className="px-4 py-2">Employee</th>
            <th className="px-4 py-2 text-right">Shifts</th>
            <th className="px-4 py-2 text-right">Hours</th>
            <th className="px-4 py-2 text-right">Amount owed</th>
            <th className="px-4 py-2">Status</th>
            <th className="px-4 py-2">Action</th>
          </tr>
        </thead>
        <tbody>
          {payments.map((row) => {
            const status = paymentStatus(row);
            const canMarkPaid = canEditPayroll && Boolean(row.profileId) && row.completedEntryCount > 0 && row.openEntryCount === 0 && row.unapprovedEntryCount === 0 && row.lockedEntryCount < row.completedEntryCount;
            return (
              <tr key={row.profileId} className="bg-white/70 align-top">
                <td data-label="Employee" className="rounded-l-xl px-4 py-3">
                  <p className="font-semibold text-slate-950">{profileLabel(row.profile)}</p>
                  <p className="mt-1 break-all text-xs text-slate-500">{row.profile?.email}</p>
                </td>
                <td data-label="Shifts" className="px-4 py-3 text-right text-slate-700">
                  <p className="font-semibold text-slate-950">{row.completedEntryCount}</p>
                  {row.openEntryCount ? <p className="mt-1 text-xs text-amber-700">{row.openEntryCount} open</p> : null}
                </td>
                <td data-label="Hours" className="px-4 py-3 text-right font-semibold text-slate-950">{hoursLabel(row.minutes)}<p className="mt-1 text-xs font-normal text-slate-500">{hoursLabel(row.minutes - row.overtimeMinutes)} regular · {hoursLabel(row.overtimeMinutes)} OT</p></td>
                <td data-label="Amount owed" className="px-4 py-3 text-right font-semibold text-slate-950">{usd(row.unpaidWageCents)}{row.unpaidOvertimePremiumCents > 0 ? <p className="mt-1 text-xs font-medium text-teal-800">Includes {usd(row.unpaidOvertimePremiumCents)} OT premium</p> : null}</td>
                <td data-label="Status" className="px-4 py-3">
                  <span className={`inline-flex rounded-full px-3 py-1 text-xs font-semibold ring-1 ${status.tone}`}>{status.label}</span>
                  {row.unapprovedEntryCount ? <p className="mt-2 text-xs text-rose-700">{row.unapprovedEntryCount} shift{row.unapprovedEntryCount === 1 ? '' : 's'} need approval</p> : null}
                  {row.lockedEntryCount ? <p className="mt-2 text-xs text-slate-500">{row.lockedEntryCount} already paid</p> : null}
                </td>
                <td data-label="Action" className="rounded-r-xl px-4 py-3">
                  <form action={markEmployeeWeekPaid}>
                    {returnToInput(returnTo)}
                    <input name="profile_id" type="hidden" value={row.profileId ?? ''} />
                    <input name="lock_start" type="hidden" value={fromInput} />
                    <input name="lock_end" type="hidden" value={toInput} />
                    <PendingSubmitButton
                      className="btn-primary w-full"
                      disabled={!canMarkPaid}
                      disabledLabel={!canEditPayroll ? 'View Only' : !row.profileId ? 'Historical record' : row.openEntryCount ? 'Close Shift First' : row.unapprovedEntryCount ? 'Approve First' : 'Paid'}
                      label="Mark paid"
                      pendingLabel="Saving..."
                    />
                  </form>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default async function PayrollPage(
  props: {
    searchParams?: Promise<Record<string, string | string[] | undefined>>;
  }
) {
  const searchParams = await props.searchParams;
  const current = await requireAdminSectionView('payroll');
  const canEditPayroll = adminCanEdit(current.access, 'payroll');
  const canEditAccounting = adminCanEdit(current.access, 'accounting');
  const activeTab = activeTabParam(searchParams?.tab);
  const settingsView = settingsViewParam(searchParams?.settings_view);
  const success = stringParam(searchParams?.success);
  const error = stringParam(searchParams?.error);
  const todayInput = formatCentralDateInput();
  const currentPayrollWeek = getCurrentPayrollWeekWindow();
  const monthlySalaryWindow = getCurrentMonthlySalaryPayrollWindow();
  const commissionMonthParam = stringParam(searchParams?.commission_month);
  const commissionMonthCandidate = /^\d{4}-\d{2}$/.test(commissionMonthParam) ? `${commissionMonthParam}-01` : commissionMonthParam;
  const commissionMonth = isPayrollCommissionMonth(commissionMonthCandidate) ? commissionMonthCandidate : monthlySalaryWindow.payrollMonthInput;
  const isWorkspace = activeTab !== 'reports';
  const showMonthlyCommissions = isWorkspace;
  const showDeferredPay = showMonthlyCommissions || activeTab === 'reports';
  const defaultFrom = activeTab === 'reports' ? `${todayInput.slice(0, 8)}01` : currentPayrollWeek.weekStartInput;
  const defaultTo = activeTab === 'reports' ? todayInput : currentPayrollWeek.weekEndInput;
  const fromInput = stringParam(searchParams?.from) || defaultFrom;
  const toInput = stringParam(searchParams?.to) || defaultTo;
  const selectedAdmin = stringParam(searchParams?.admin);
  const filterWorkType = normalizePayrollReportWorkType(stringParam(searchParams?.work_type));
  const fromDate = parseCentralDateInput(fromInput) ?? parseCentralDateInput(defaultFrom)!;
  const toDate = parseCentralDateInput(toInput, true) ?? parseCentralDateInput(defaultTo, true)!;
  const currentParams = {
    admin: selectedAdmin,
    commission_month: commissionMonthParam ? commissionMonth.slice(0, 7) : '',
    from: fromInput,
    to: toInput,
    work_type: filterWorkType,
  };
  const timeReturnUrl = payrollHref({ ...currentParams, tab: 'time' });
  const settingsReturnUrl = payrollHref({ ...currentParams, settings_view: settingsView, tab: 'settings' });
  const paymentsReturnUrl = payrollHref({ ...currentParams, tab: 'payments' });
  const currentUrl = payrollHref({
    ...currentParams,
    settings_view: settingsView === 'deactivated' ? settingsView : '',
    tab: activeTab,
  });

  if (toDate < fromDate) {
    return (
      <section className="card space-y-4">
        <h1 className="page-title">Payroll</h1>
        <p role="alert" className="text-sm text-rose-700">Choose an end date on or after the start date.</p>
        <form className="grid gap-4 sm:grid-cols-3 sm:items-end" method="get" action="/admin/payroll">
          <input type="hidden" name="tab" value={activeTab} />
          <input type="hidden" name="admin" value={selectedAdmin} />
          <input type="hidden" name="work_type" value={filterWorkType} />
          {currentParams.commission_month ? <input name="commission_month" type="hidden" value={currentParams.commission_month} /> : null}
          <label className="space-y-2 text-sm font-medium text-slate-700">From<input className="input" name="from" type="date" defaultValue={fromInput} required /></label>
          <label className="space-y-2 text-sm font-medium text-slate-700">To<input className="input" name="to" type="date" defaultValue={toInput} required /></label>
          <button className="btn-primary" type="submit">Apply dates</button>
        </form>
      </section>
    );
  }

  const [
    adminsResult,
    timeSettingsResult,
    commissionSettingsResult,
    tagAssignmentsResult,
    productionRunLaborResult,
    payrollLocksResult,
    salaryPaymentsResult,
    weeklySalesSpiffsResult,
    monthlyCommissionsResult,
    deferredPayResult,
  ] = await Promise.all([
    supabaseAdmin
      .from('profiles')
      .select('id,email,full_name,is_active')
      .eq('is_admin', true)
      .order('full_name', { ascending: true }),
    supabaseAdmin
      .from('admin_time_settings')
      .select('profile_id,hourly_rate_cents,active,compensation_type,salary_amount_cents,salary_frequency,salary_labor_work_type'),
    supabaseAdmin
      .from('admin_commission_settings')
      .select('profile_id,commission_percent,is_sales_rep,hourly_offset_enabled,hourly_offset_start_month'),
    supabaseAdmin
      .from('admin_labor_tag_assignments')
      .select('profile_id,work_type'),
    supabaseAdmin
      .from('production_runs')
      .select('quantity_produced,quantity_voided,status,actual_labor_cost_cents')
      .gte('produced_at', fromDate.toISOString())
      .lte('produced_at', toDate.toISOString())
      .limit(50000),
    supabaseAdmin
      .from('admin_payroll_locks')
      .select('id,lock_start_at,lock_end_at,locked_at,notes')
      .order('lock_start_at', { ascending: false })
      .limit(50),
    supabaseAdmin
      .from('admin_salary_payroll_payments')
      .select('id,profile_id,payroll_month,period_start_date,period_end_date,salary_amount_cents,salary_frequency,salary_labor_work_type,salary_pay_cents,approved_at,paid_at,notes')
      .order('payroll_month', { ascending: false })
      .order('paid_at', { ascending: false })
      .limit(500),
    fetchAllPages<WeeklySalesSpiffRow>((from, to) => supabaseAdmin
      .from('admin_weekly_sales_spiffs')
      .select('id,profile_id,week_start_date,week_end_date,amount_cents,paid_at,notes,first_order_id,adjustment_kind')
      .or(`and(week_start_date.lte.${toInput},week_end_date.gte.${fromInput}),and(paid_at.is.null,week_start_date.lte.${toInput})`)
      .order('week_start_date', { ascending: false })
      .order('paid_at', { ascending: false })
      .order('id', { ascending: true }).range(from, to)),
    showMonthlyCommissions ? loadPayrollCommissions({ commissionMonth }) : Promise.resolve({ rows: [], error: null }),
    showDeferredPay ? loadDeferredPayAccounting({
      supabase: supabaseAdmin,
      start: formatCentralDateInput(fromDate),
      end: formatCentralDateInput(toDate),
      profileId: selectedAdmin || undefined,
    }) : Promise.resolve({ data: null, error: null }),
  ]);

  const bankCandidatePlans = showMonthlyCommissions && canEditPayroll && canEditAccounting
    ? (deferredPayResult.data?.plans ?? []).filter((row) => row.plan.payout_date <= todayInput
      && !row.plan.accounting_transaction_id
      && ((!row.plan.paid_at && row.summary.remainingCents > 0) || row.summary.paidCents > 0))
    : [];
  const bankTransactionResultsPromise = Promise.all([
    bankCandidatePlans.length ? fetchAllPages<DeferredPayBankTransaction>((from, to) => supabaseAdmin
    .from('accounting_transactions')
    .select('id,transaction_date,account_name,account_type,merchant_name,original_description,amount_cents,status')
    .in('account_type', ['bank', 'debit_card'])
    .in('status', ['needs_review', 'categorized'])
    .in('amount_cents', [...new Set(bankCandidatePlans.map((row) => row.plan.paid_at ? row.summary.paidCents : row.summary.remainingCents))])
    .gte('transaction_date', bankCandidatePlans.reduce((earliest, row) => row.plan.payout_date < earliest ? row.plan.payout_date : earliest, todayInput))
    .lte('transaction_date', todayInput)
    .order('transaction_date', { ascending: false })
    .order('id')
    .range(from, to)) : Promise.resolve({ data: [], error: null }),
    bankCandidatePlans.length ? fetchAllPages<{ accounting_transaction_id: string | null }>((from, to) => supabaseAdmin
      .from('admin_deferred_pay_plans')
      .select('accounting_transaction_id')
      .not('accounting_transaction_id', 'is', null)
      .order('id')
      .range(from, to)) : Promise.resolve({ data: [], error: null }),
  ]);

  const overtimeContext = payrollOvertimeContextRange(fromDate, toDate);
  const endExclusive = new Date(toDate.getTime() + 1000);
  let entriesQuery = supabaseAdmin
    .from('admin_time_entries')
    .select('id,profile_id,clock_in_at,clock_out_at,hourly_rate_cents_snapshot,status,notes,correction_request_note,manual_reason,correction_reason,voided_at,void_reason,approved_at,locked_at,created_at,work_type,admin_profile:profiles!admin_time_entries_profile_id_fkey(id,email,full_name,is_active),admin_time_breaks(id,break_start_at,break_end_at,status,notes,manual_reason,correction_reason,voided_at,void_reason)')
    .or(`clock_in_at.gte.${overtimeContext.start.toISOString()},clock_out_at.gt.${overtimeContext.start.toISOString()}`)
    .lt('clock_in_at', overtimeContext.endExclusive.toISOString())
    .order('clock_in_at', { ascending: false })
    .order('id', { ascending: false });
  if (selectedAdmin) entriesQuery = entriesQuery.eq('profile_id', selectedAdmin);

  const [entriesResult, [bankTransactionsResult, linkedBankTransactionsResult]] = await Promise.all([
    fetchAllPages<TimeEntry>((from, to) => entriesQuery.range(from, to)),
    bankTransactionResultsPromise,
  ]);
  const linkedBankTransactions = new Set(linkedBankTransactionsResult.data.map((plan) => plan.accounting_transaction_id));
  const contextEntries = entriesResult.data;
  const entries = contextEntries.filter((entry) => {
    const clockIn = new Date(entry.clock_in_at);
    return clockIn >= fromDate && clockIn < endExclusive
      && (!selectedAdmin || entry.profile_id === selectedAdmin)
      && (!filterWorkType || normalizeWorkType(entry.work_type) === filterWorkType);
  });
  const entryIds = (isWorkspace ? contextEntries.filter((entry) => new Date(entry.clock_in_at) >= fromDate && new Date(entry.clock_in_at) < endExclusive) : entries).map((entry) => entry.id);
  const allocationsResult = await fetchAllByIds<AllocationRow>(entryIds, (ids, from, to) => supabaseAdmin
    .from('admin_time_entry_allocations')
    .select('id,time_entry_id,work_type,production_run_id,minutes,wage_cents,notes')
    .in('time_entry_id', ids)
    .order('id', { ascending: true })
    .range(from, to));

  if (entriesResult.error || allocationsResult.error) {
    console.error('[admin-payroll] page load failed', {
      allocationsError: allocationsResult.error,
      entriesError: entriesResult.error,
    });
    return (
      <div className="space-y-6">
        <section className="panel">
          <span className="eyebrow">Payroll</span>
          <h1 className="page-title mt-4">Payroll</h1>
          <p className="page-subtitle mt-3">The payroll data could not be loaded.</p>
        </section>
        <section className="card text-sm text-red-700">Refresh the page after confirming the latest migrations and Supabase schema cache are current.</section>
      </div>
    );
  }
  if (salaryPaymentsResult.error) {
    console.error('[admin-payroll] salary payment records failed', { error: salaryPaymentsResult.error });
  }
  if (weeklySalesSpiffsResult.error) {
    console.error('[admin-payroll] weekly sales spiff records failed', { error: weeklySalesSpiffsResult.error });
  }
  if (productionRunLaborResult.error) {
    console.error('[admin-payroll] cogs report cards failed', {
      productionRunLaborError: productionRunLaborResult.error,
    });
  }

  const admins = ((adminsResult.data ?? []) as AdminProfileRow[]).sort((a, b) => profileLabel(a).localeCompare(profileLabel(b)));
  const activeAdmins = admins.filter((admin) => admin.is_active !== false);
  const deactivatedAdmins = admins.filter((admin) => admin.is_active === false);
  const settingsAdmins = (settingsView === 'deactivated' ? deactivatedAdmins : activeAdmins).filter((admin) => !selectedAdmin || admin.id === selectedAdmin);
  const activeSettingsHref = payrollHref({ ...currentParams, tab: 'settings' });
  const deactivatedSettingsHref = payrollHref({ ...currentParams, settings_view: 'deactivated', tab: 'settings' });
  const adminById = new Map(admins.map((admin) => [admin.id, admin]));
  const timeSettings = (timeSettingsResult.data ?? []) as TimeSettingRow[];
  const timeByProfile = new Map(timeSettings.map((setting) => [setting.profile_id, setting]));
  const commissionByProfile = new Map(((commissionSettingsResult.data ?? []) as CommissionSettingRow[]).map((setting) => [setting.profile_id, setting]));
  const salesRepAdmins = admins.filter((admin) => admin.is_active !== false && Boolean(commissionByProfile.get(admin.id)?.is_sales_rep));
  const tagsByProfile = new Map<string, Set<LaborWorkType>>();
  for (const assignment of (tagAssignmentsResult.data ?? []) as LaborTagAssignmentRow[]) {
    if (!isLaborWorkType(assignment.work_type)) continue;
    const tags = tagsByProfile.get(assignment.profile_id) ?? new Set<LaborWorkType>();
    tags.add(assignment.work_type);
    tagsByProfile.set(assignment.profile_id, tags);
  }

  const allocations = (allocationsResult.data ?? []) as AllocationRow[];
  const allocationsByEntry = new Map<string, AllocationRow[]>();
  for (const allocation of allocations) {
    const rows = allocationsByEntry.get(allocation.time_entry_id) ?? [];
    rows.push(allocation);
    allocationsByEntry.set(allocation.time_entry_id, rows);
  }
  const payrollLocks = (payrollLocksResult.data ?? []) as PayrollLockRow[];
  const salaryPayments = salaryPaymentsResult.error ? [] : (salaryPaymentsResult.data ?? []) as SalaryPaymentRow[];
  const weeklySalesSpiffs = weeklySalesSpiffsResult.error ? [] : (weeklySalesSpiffsResult.data ?? []) as WeeklySalesSpiffRow[];
  const salaryPaymentsByProfileMonth = new Map(salaryPayments.map((payment) => [`${payment.profile_id}:${payment.payroll_month}`, payment]));
  const wagesByEntry = calculatePayrollWages(contextEntries);
  const segments = buildSegments(entries, allocationsByEntry, wagesByEntry);
  const salaryRows = buildSalaryRows({ filterWorkType, fromDate, selectedAdmin, timeSettings, toDate });
  const monthlySalaryRows = timeSettings
    .filter((setting) => setting.active !== false)
    .filter((setting) => normalizeCompensationType(setting.compensation_type) === 'salary')
    .filter((setting) => normalizeSalaryPayFrequency(setting.salary_frequency) === 'monthly')
    .filter((setting) => normalizeMoneyCents(setting.salary_amount_cents) > 0)
    .filter((setting) => !selectedAdmin || setting.profile_id === selectedAdmin)
    .map((setting) => ({
      payment: salaryPaymentsByProfileMonth.get(`${setting.profile_id}:${monthlySalaryWindow.payrollMonthInput}`) ?? null,
      profile: adminById.get(setting.profile_id),
      profileId: setting.profile_id,
      salaryAmountCents: normalizeMoneyCents(setting.salary_amount_cents),
      salaryFrequency: normalizeSalaryPayFrequency(setting.salary_frequency),
      workType: normalizeSalaryLaborWorkType(setting.salary_labor_work_type),
    }))
    .filter((row) => row.profile?.is_active !== false)
    .filter((row) => isWorkspace || !filterWorkType || row.workType === filterWorkType);
  const monthlySalaryDueRows = monthlySalaryRows.filter((row) => !row.payment?.paid_at);
  const monthlySalaryPaidRows = monthlySalaryRows.filter((row) => row.payment?.paid_at);
  const monthlySalaryDueCents = monthlySalaryDueRows.reduce((sum, row) => sum + row.salaryAmountCents, 0);
  const monthlySalaryTotalCents = monthlySalaryRows.reduce((sum, row) => sum + row.salaryAmountCents, 0);
  const selectedSalaryPaymentRows = salaryPayments
    .filter((payment) => payment.payroll_month >= fromInput && payment.payroll_month <= toInput)
    .filter((payment) => !selectedAdmin || payment.profile_id === selectedAdmin)
    .filter((payment) => !filterWorkType || normalizeSalaryLaborWorkType(payment.salary_labor_work_type) === filterWorkType);
  const selectedSalaryPaidCents = selectedSalaryPaymentRows.reduce((sum, payment) => sum + normalizeMoneyCents(payment.salary_pay_cents), 0);
  const selectedWeeklySalesSpiffs = weeklySalesSpiffs
    .filter((spiff) => spiff.week_start_date <= toInput && (spiff.week_end_date >= fromInput || Boolean((spiff.first_order_id || isMileageReimbursement(spiff)) && !spiff.paid_at)))
    .filter((spiff) => !selectedAdmin || spiff.profile_id === selectedAdmin)
    .filter((row) => isWorkspace || !filterWorkType || filterWorkType === (row.adjustment_kind === 'bonus' ? UNASSIGNED_WORK_TYPE : 'sales'));
  const selectedPaidWeeklySalesSpiffs = selectedWeeklySalesSpiffs.filter((spiff) => spiff.paid_at);
  const spiffInvoiceEligibility = await getCommissionInvoiceEligibility(selectedWeeklySalesSpiffs
    .filter((spiff) => !spiff.paid_at && spiff.first_order_id)
    .map((spiff) => spiff.first_order_id as string));
  const spiffIsPayable = (spiff: WeeklySalesSpiffRow) => !spiff.first_order_id || spiffInvoiceEligibility.paidOrderIds.has(spiff.first_order_id);
  const selectedUnpaidWeeklySalesSpiffs = selectedWeeklySalesSpiffs.filter((spiff) => !spiff.paid_at && spiffIsPayable(spiff));
  const selectedPaidSalesSpiffCents = selectedPaidWeeklySalesSpiffs.reduce((sum, spiff) => sum + normalizeMoneyCents(spiff.amount_cents), 0);
  const selectedUnpaidSalesSpiffCents = selectedUnpaidWeeklySalesSpiffs.reduce((sum, spiff) => sum + normalizeMoneyCents(spiff.amount_cents), 0);
  const byEmployee = groupSegmentsByEmployee(segments);
  const byWorkType = groupSegmentsByWorkType(segments);
  applySalaryRowsToEmployeeGroups(byEmployee, salaryRows);
  applySalaryRowsToWorkTypeGroups(byWorkType, salaryRows);
  applyWeeklySalesSpiffsToEmployeeGroups(byEmployee, selectedPaidWeeklySalesSpiffs);
  applyWeeklySalesSpiffsToWorkTypeGroups(byWorkType, selectedPaidWeeklySalesSpiffs);
  const paymentEntries = contextEntries.filter((entry) => new Date(entry.clock_in_at) >= fromDate && new Date(entry.clock_in_at) < endExclusive && (!selectedAdmin || entry.profile_id === selectedAdmin));
  const paymentSegments = buildSegments(paymentEntries, allocationsByEntry, wagesByEntry);
  const weeklyPaymentRows = buildWeeklyPaymentRows(isWorkspace ? paymentEntries : entries, isWorkspace ? paymentSegments : segments, adminById);
  const weeklyPaymentByProfile = new Map(weeklyPaymentRows.map((row) => [row.profileId, row]));
  const paymentDataError = Boolean(adminsResult.error || timeSettingsResult.error || salaryPaymentsResult.error || weeklySalesSpiffsResult.error || spiffInvoiceEligibility.error);
  const salaryByProfile = new Map(monthlySalaryRows.map((row) => [row.profileId, row]));
  const runProfileIds = new Set<string | null>(selectedAdmin ? [selectedAdmin] : activeAdmins.map((admin) => admin.id));
  for (const row of weeklyPaymentRows) runProfileIds.add(row.profileId);
  for (const row of selectedWeeklySalesSpiffs) runProfileIds.add(row.profile_id);
  for (const row of monthlySalaryRows) runProfileIds.add(row.profileId);
  const runRows: PayrollRunRow[] = [...runProfileIds].map((profileId): PayrollRunRow => {
    const payment = weeklyPaymentByProfile.get(profileId);
    const employeeEntries = paymentEntries.filter((entry) => entry.profile_id === profileId && entry.status !== 'void');
    const unpaidEntries = employeeEntries.filter((entry) => entry.status !== 'locked');
    const openBreakCount = unpaidEntries.flatMap(entryBreaks).filter((entryBreak) => entryBreak.status !== 'void' && !entryBreak.break_end_at).length;
    const spiffs = selectedUnpaidWeeklySalesSpiffs.filter((row) => row.profile_id === profileId);
    const salary = salaryByProfile.get(profileId ?? '');
    const wagesCents = Math.round(payment?.unpaidWageCents ?? 0);
    const spiffCents = Math.round(spiffs.reduce((sum, row) => sum + normalizeMoneyCents(row.amount_cents), 0));
    const salaryCents = Math.round(salary && !salary.payment?.paid_at ? salary.salaryAmountCents : 0);
    const bonusCents = Math.round(spiffs.filter((row) => row.adjustment_kind === 'bonus').reduce((sum, row) => sum + normalizeMoneyCents(row.amount_cents), 0));
    const totalCents = wagesCents + spiffCents + salaryCents;
    const paid = totalCents === 0 && Boolean(payment?.lockedEntryCount || salary?.payment?.paid_at || selectedPaidWeeklySalesSpiffs.some((row) => row.profile_id === profileId));
    return {
      id: profileId, name: profileLabel(payment?.profile ?? adminById.get(profileId ?? '')),
      minutes: payment?.minutes ?? 0, overtimeMinutes: payment?.overtimeMinutes ?? 0,
      overtimePremiumCents: payment?.unpaidOvertimePremiumCents ?? 0,
      shiftCount: payment?.completedEntryCount ?? 0,
      wagesCents, spiffCents: spiffCents - bonusCents, bonusCents, salaryCents, totalCents, paid,
      approvalCount: payment?.unapprovedEntryCount ?? 0, openCount: payment?.openEntryCount ?? 0, openBreakCount,
      heldSpiffCount: selectedWeeklySalesSpiffs.filter((row) => row.profile_id === profileId && !row.paid_at && !spiffIsPayable(row)).length,
      ready: !paymentDataError && Boolean(profileId) && !payment?.openEntryCount && !payment?.unapprovedEntryCount && !openBreakCount && (totalCents > 0 || unpaidEntries.length > 0),
      snapshot: { profileId: profileId ?? '', entryIds: unpaidEntries.map((entry) => entry.id), spiffIds: spiffs.map((spiff) => spiff.id), wagesCents, spiffCents, salaryCents, commissionCents: 0, payrollMonth: monthlySalaryWindow.payrollMonthInput },
      shifts: employeeEntries.length ? <div className="space-y-2">{employeeEntries.map((entry) => <div key={entry.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-slate-50 p-3 text-xs">
        <div><p className="font-medium text-slate-800">{formatCentralDateTime(entry.clock_in_at)} – {formatCentralDateTime(entry.clock_out_at, 'Still clocked in')}</p><p className="mt-1 text-slate-500">{workTypeLabel(entry.work_type)} · {hoursLabel(wagesByEntry.get(entry.id)?.minutes ?? 0)} paid hours · {hoursLabel(completedBreakMinutes(entryBreaks(entry)))} break hours · {entry.status === 'locked' ? 'Paid' : entry.status}</p>{entry.correction_request_note ? <p className="mt-1 text-amber-800">Correction request: {entry.correction_request_note}</p> : null}</div>
        <div className="flex items-center gap-3">{canEditPayroll && entry.clock_out_at && !['approved', 'locked'].includes(entry.status ?? '') ? <form action={approveEntry}>{returnToInput(currentUrl)}<input name="entry_id" type="hidden" value={entry.id} /><PendingSubmitButton className="btn-secondary" label="Approve" pendingLabel="Approving…" /></form> : null}<Link className="font-medium text-teal-800 underline" href={`${payrollHref({ ...currentParams, admin: profileId ?? '', work_type: '', tab: 'time' })}#time-corrections`}>Manage shift</Link></div>
      </div>)}</div> : null,
    };
  }).sort((a, b) => {
    const rank = (row: PayrollRunRow) => row.openCount || row.openBreakCount || row.approvalCount ? 0 : row.ready ? 1 : row.totalCents > 0 ? 2 : 3;
    return rank(a) - rank(b) || a.name.localeCompare(b.name);
  });

  const totalPaidMinutes = segments.reduce((sum, segment) => sum + segment.minutes, 0);
  const totalOvertimeMinutes = segments.reduce((sum, segment) => sum + segment.overtimeMinutes, 0);
  const totalOvertimePremiumCents = segments.reduce((sum, segment) => sum + segment.overtimePremiumCents, 0);
  const totalHourlyWages = segments.reduce((sum, segment) => sum + segment.wageCents, 0);
  const totalSalaryPay = salaryRows.reduce((sum, salary) => sum + salary.salaryCents, 0);
  const totalPay = totalHourlyWages + totalSalaryPay + selectedPaidSalesSpiffCents;
  const totalLunchMinutes = entries.reduce((sum, entry) => sum + completedBreakMinutes(entryBreaks(entry)), 0);
  const productionHourlyWages = segments.filter((segment) => segment.workType === 'production').reduce((sum, segment) => sum + segment.wageCents, 0);
  const productionSalaryPay = salaryRows.filter((salary) => salary.workType === 'production').reduce((sum, salary) => sum + salary.salaryCents, 0);
  const productionPayrollWages = productionHourlyWages + productionSalaryPay;
  const productionSegments = segments.filter((segment) => segment.workType === 'production');
  const productionPaidMinutes = productionSegments.reduce((sum, segment) => sum + segment.minutes, 0);
  const productionRunLaborCogs = productionRunLaborResult.error ? 0 : ((productionRunLaborResult.data ?? []) as ProductionRunLaborRow[]).reduce((sum, run) => {
    const originalQuantity = numericValue(run.quantity_produced);
    const activeRatio = originalQuantity > 0 ? activeProductionQuantity(run) / originalQuantity : 0;
    return sum + numericValue(run.actual_labor_cost_cents) * activeRatio;
  }, 0);
  const laborDifference = productionPayrollWages - productionRunLaborCogs;
  const productionRunCogsDetail = selectedAdmin || filterWorkType
    ? 'Date range only; admin and tag filters do not apply to production runs.'
    : 'Labor COGS recorded into production runs.';
  const laborDifferenceDetail = selectedAdmin || filterWorkType
    ? 'Filtered production labor paid minus date-only production run labor COGS.'
    : 'Production labor paid minus production run labor COGS.';

  const now = new Date();
  const openEntries = entries.filter((entry) => !entry.clock_out_at && entry.status !== 'void');
  const longOpenEntries = openEntries.filter((entry) => ((now.getTime() - new Date(entry.clock_in_at).getTime()) / 60000) >= OPEN_SHIFT_ALERT_MINUTES);
  const longOpenBreaks = openEntries.flatMap((entry) =>
    entryBreaks(entry)
      .filter((entryBreak) => !entryBreak.break_end_at && entryBreak.status !== 'void')
      .filter((entryBreak) => ((now.getTime() - new Date(entryBreak.break_start_at).getTime()) / 60000) >= OPEN_LUNCH_ALERT_MINUTES)
      .map((entryBreak) => ({ entry, entryBreak }))
  );
  const unassignedEntries = entries.filter((entry) => normalizeWorkType(entry.work_type) === UNASSIGNED_WORK_TYPE && entry.status !== 'void');
  const employeesWithoutTags = admins.filter((admin) => !(tagsByProfile.get(admin.id)?.size));
  const unapprovedEntries = entries.filter((entry) => entry.clock_out_at && !['approved', 'locked', 'void'].includes(entry.status ?? ''));
  const manualEntries = entries.filter((entry) => Boolean(entry.manual_reason));
  const correctedEntries = entries.filter((entry) => Boolean(entry.correction_reason));
  const voidedEntries = entries.filter((entry) => entry.status === 'void');
  const productionByDayEmployee = new Map<string, { dateInput: string; entryCount: Set<string>; minutes: number; profileId: string | null; wageCents: number }>();
  for (const segment of productionSegments) {
    const dateInput = formatCentralDateInput(segment.entry.clock_in_at);
    const key = `${dateInput}:${segment.entry.profile_id}`;
    const row = productionByDayEmployee.get(key) ?? { dateInput, entryCount: new Set<string>(), minutes: 0, profileId: segment.entry.profile_id, wageCents: 0 };
    row.entryCount.add(segment.entry.id);
    row.minutes += segment.minutes;
    row.wageCents += segment.wageCents;
    productionByDayEmployee.set(key, row);
  }
  const productionDailyRows = [...productionByDayEmployee.values()].sort((a, b) => `${b.dateInput}:${profileLabel(adminById.get(b.profileId ?? ''))}`.localeCompare(`${a.dateInput}:${profileLabel(adminById.get(a.profileId ?? ''))}`));
  const rangeHasCoveringLock = payrollLocks.some((lock) => new Date(lock.lock_start_at) <= fromDate && new Date(lock.lock_end_at) >= toDate);
  const canCompletePayroll = !rangeHasCoveringLock && openEntries.length === 0 && unapprovedEntries.length === 0;

  return (
    <div className="payroll-workspace min-w-0 space-y-5">
      {successMessage(success) ? <StatusToast message={successMessage(success)} tone="success" /> : null}
      {error ? <StatusToast message={errorMessage(error)} tone="error" /> : null}
      {salaryPaymentsResult.error ? <section className="card text-sm text-red-700">Salary payment records are not available yet. Run the monthly salary payroll migration to approve and mark salary paid.</section> : null}
      {weeklySalesSpiffsResult.error ? <section className="card text-sm text-red-700">Weekly sales SPIFF records are not available yet. Run the weekly sales SPIFF migration to save and report SPIFF payouts.</section> : null}

      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="page-title">Payroll</h1>
          <p className="mt-1 text-sm text-slate-600">One place to approve shifts and record payroll.</p>
        </div>
        <div className="flex items-center gap-3">
          {!canEditPayroll ? <span className="rounded-full bg-slate-100 px-3 py-1 text-sm font-medium text-slate-600">View only</span> : null}
          <span className="hidden sm:inline"><Link className="btn-secondary gap-2" href={`${tabHref('export', currentParams)}#payroll-export`}><Download size={16} aria-hidden="true" /> Export</Link></span>
        </div>
      </header>

      <nav aria-label="Payroll sections" className="payroll-nav">
        {PAYROLL_TABS.map((tab) => (
          <Link key={tab.id} aria-current={(isWorkspace ? 'review' : 'reports') === tab.id ? 'page' : undefined} href={tabHref(tab.id, currentParams)}>
            <tab.icon size={17} aria-hidden="true" />
            {tab.label}
            {tab.id === 'review' && openEntries.length + unapprovedEntries.length > 0 ? <span className="payroll-count">{openEntries.length + unapprovedEntries.length}</span> : null}
          </Link>
        ))}
      </nav>

      <section className="card space-y-4" aria-label="Pay period and filters">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <CalendarDays className="text-teal-700" size={20} aria-hidden="true" />
            <div><p className="text-xs font-semibold uppercase tracking-wider text-slate-500">{activeTab === 'reports' ? 'Report period' : 'Selected period'} · Central time</p><p className="mt-1 font-semibold text-slate-950">{formatDateInputLabel(fromInput)}{fromInput.slice(0, 4) !== toInput.slice(0, 4) ? `, ${fromInput.slice(0, 4)}` : ''} – {formatDateInputLabel(toInput)}, {toInput.slice(0, 4)}</p></div>
          </div>
          <div className="flex flex-wrap gap-2 text-sm font-medium">
            <Link className="payroll-shortcut" href={payrollHref({ ...currentParams, tab: activeTab, from: currentPayrollWeek.weekStartInput, to: currentPayrollWeek.weekEndInput })}>Current week</Link>
            <Link className="payroll-shortcut" href={payrollHref({ ...currentParams, tab: activeTab, from: `${todayInput.slice(0, 8)}01`, to: todayInput })}>Month to date</Link>
          </div>
        </div>
        <details className="payroll-disclosure" open={Boolean(selectedAdmin || filterWorkType) || fromInput !== defaultFrom || toInput !== defaultTo}>
          <summary className="flex cursor-pointer items-center gap-2 text-sm font-semibold text-slate-700"><ChevronDown className="payroll-chevron" size={16} aria-hidden="true" />Custom dates & employee filters{selectedAdmin || filterWorkType ? <span className="payroll-count">{[selectedAdmin, filterWorkType].filter(Boolean).length} active</span> : null}</summary>
        <form className="mt-4 grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-5">
          <input name="tab" type="hidden" value={activeTab} />

          {settingsView === 'deactivated' ? <input name="settings_view" type="hidden" value="deactivated" /> : null}
          <>
            <label className="grid gap-1.5 text-sm font-medium text-slate-700">From<input className="input" name="from" type="date" defaultValue={fromInput} required /></label>
            <label className="grid gap-1.5 text-sm font-medium text-slate-700">To<input className="input" name="to" type="date" defaultValue={toInput} required /></label>
          </>
          <label className="grid gap-1.5 text-sm font-medium text-slate-700">
            Employee
            <select className="input" name="admin" defaultValue={selectedAdmin}>
              <option value="">All employees</option>
              {admins.map((admin) => <option key={admin.id} value={admin.id}>{profileLabel(admin)}{admin.is_active === false ? ' (inactive)' : ''}</option>)}
            </select>
          </label>
          <label className="grid gap-1.5 text-sm font-medium text-slate-700">
            Labor tag
            <select className="input" name="work_type" defaultValue={filterWorkType}>
              <option value="">All tags</option>
              <option value={UNASSIGNED_WORK_TYPE}>Unassigned</option>
              {SALARY_LABOR_WORK_TYPES.map((workType) => <option key={workType.value} value={workType.value}>{workType.label}</option>)}
            </select>
          </label>
          {isWorkspace ? <label className="grid gap-1.5 text-sm font-medium text-slate-700">Commission month<input className="input" name="commission_month" type="month" defaultValue={commissionMonth.slice(0, 7)} max={commissionMonthForDate().slice(0, 7)} /></label> : null}
          <button className="btn-primary" type="submit">Apply filters</button>
          <Link className="btn-secondary" href={payrollHref({ tab: activeTab, settings_view: settingsView === 'deactivated' ? settingsView : '', from: fromInput, to: toInput, commission_month: currentParams.commission_month })}>Reset filters</Link>
        </form>
        </details>
        {isWorkspace && filterWorkType ? <p className="text-xs text-slate-500">Labor tags filter time details and reports. The payment list includes all tags so its totals match the payments recorded.</p> : null}
      </section>

      {isWorkspace ? <PayrollRun rows={runRows} canEdit={canEditPayroll} loadError={paymentDataError}
        from={fromInput} to={toInput} salaryPeriod={`${formatDateInputLabel(monthlySalaryWindow.periodStartInput)} – ${formatDateInputLabel(monthlySalaryWindow.periodEndInput)}, ${monthlySalaryWindow.periodEndInput.slice(0, 4)}`}
        returnTo={currentUrl} selectedAdmin={selectedAdmin} approveAction={approveCompletedWeekEntries} paymentAction={recordPayrollPayments} /> : null}

      {showDeferredPay ? <details className="card payroll-disclosure" open={!isWorkspace || Boolean(deferredPayResult.error)}><summary className="payroll-tool-summary"><span>Deferred hourly pay <span className="ml-2 text-sm font-normal text-slate-500">{usd(deferredPayResult.data?.plans.reduce((sum, row) => sum + (row.plan.payout_date <= todayInput ? row.summary.remainingCents : 0), 0) ?? 0)} due</span></span><ChevronDown className="payroll-chevron" size={18} aria-hidden="true" /></summary><div className="mt-4"><PayrollDeferredPay
        summary={deferredPayResult.data}
        error={Boolean(deferredPayResult.error)}
        canEditPayroll={canEditPayroll}
        canEditAccounting={canEditAccounting}
        returnTo={currentUrl}
        mode={activeTab === 'reports' ? 'report' : 'payments'}
        bankTransactions={bankTransactionsResult.data.filter((transaction) => !linkedBankTransactions.has(transaction.id))}
        bankTransactionsError={Boolean(bankTransactionsResult.error || linkedBankTransactionsResult.error)}
      /></div></details> : null}

      {showMonthlyCommissions ? <details id="commission-details" className="card payroll-disclosure"><summary className="payroll-tool-summary"><span>Commission details & month history</span><ChevronDown className="payroll-chevron" size={18} aria-hidden="true" /></summary><div className="mt-4"><PayrollMonthlyCommissions
        action={markMonthlyCommissionPaid}
        canEdit={canEditPayroll}
        commissionMonth={commissionMonth}
        currentMonth={commissionMonthForDate()}
        error={Boolean(monthlyCommissionsResult.error)}
        profiles={adminById}
        rows={monthlyCommissionsResult.rows}
        salesProfileIds={[...commissionByProfile.values()].filter((setting) => setting.is_sales_rep && adminById.get(setting.profile_id)?.is_active !== false).map((setting) => setting.profile_id)}
        selectedAdmin={selectedAdmin}
        currentParams={currentParams}
        activeTab={activeTab}
        returnTo={currentUrl}
      /></div></details> : null}

      {activeTab === 'reports' ? (
        <section className="space-y-5">
          <div className="grid gap-4 md:grid-cols-3">
            <StatTile label="Production Payroll Before Deferred Pay" value={usd(productionPayrollWages)} detail="Production-tagged payroll wages. Deferred earnings are shown separately above." />
            <StatTile label="Production Run Labor COGS" value={usd(productionRunLaborCogs)} detail={productionRunCogsDetail} />
            <StatTile label="Labor Difference" value={usd(laborDifference)} detail={laborDifferenceDetail} />
          </div>
          <div className="payroll-metrics grid grid-cols-2 gap-3 xl:grid-cols-4">
            <StatTile label="Paid Hours" value={hoursLabel(totalPaidMinutes)} detail={`${hoursLabel(totalOvertimeMinutes)} overtime hours included.`} />
            <StatTile label="Unpaid Lunch" value={hoursLabel(totalLunchMinutes)} detail="Completed, non-void lunch time." />
            <StatTile label="Estimated Wages" value={usd(totalHourlyWages)} detail={`Includes ${usd(totalOvertimePremiumCents)} overtime premium.`} />
            <StatTile label="Open Issues" value={String(longOpenEntries.length + longOpenBreaks.length + unapprovedEntries.length)} detail="Long open shifts/lunches and unapproved shifts." />
          </div>
          <div className="payroll-metrics grid grid-cols-2 gap-3 xl:grid-cols-5">
            <StatTile label="Estimated Salary" value={usd(totalSalaryPay)} detail="Prorated estimate for salaried employees in range." />
            <StatTile label="Paid Salary Records" value={usd(selectedSalaryPaidCents)} detail={`${selectedSalaryPaymentRows.length} salary payment record${selectedSalaryPaymentRows.length === 1 ? '' : 's'} in range.`} />
            <StatTile label="Paid incentives & bonuses" value={usd(selectedPaidSalesSpiffCents)} detail={`${selectedPaidWeeklySalesSpiffs.length} paid payroll adjustment${selectedPaidWeeklySalesSpiffs.length === 1 ? '' : 's'} in range.`} />
            <StatTile label="Pay Before Deferred Accrual" value={usd(totalPay)} detail="Hourly wages, estimated salary, and paid sales SPIFFs for the selected filters. Deferred earnings above include all labor tags." />
            <StatTile label="Production Hours" value={hoursLabel(productionPaidMinutes)} detail="Hours clocked or allocated to Production." />
          </div>
        </section>
      ) : null}

      {activeTab === 'reports' ? (
        <section className="space-y-5">
          <section className="card space-y-4">
            <h2 className="text-xl font-semibold text-slate-950">Labor by employee</h2>
            {!byEmployee.size ? <EmptyState message="No completed time entries found for the selected filters." /> : null}
            <div className="overflow-x-auto">
              <table className="w-full min-w-[58rem] border-separate border-spacing-y-2 text-left text-sm">
                <thead>
                  <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
                    <th className="px-4 py-2">Employee</th>
                    <th className="px-4 py-2 text-right">Entries</th>
                    <th className="px-4 py-2 text-right">Paid hours</th>
                    <th className="px-4 py-2 text-right">Hourly</th>
                    <th className="px-4 py-2 text-right">Salary</th>
                    <th className="px-4 py-2 text-right">SPIFFs</th>
                    <th className="px-4 py-2 text-right">Total</th>
                    <th className="px-4 py-2">Top tags</th>
                  </tr>
                </thead>
                <tbody>
                  {[...byEmployee.entries()].map(([profileId, row]) => {
                    const topTags = [...row.workTypes.entries()]
                      .sort((a, b) => b[1] - a[1])
                      .map(([workType, minutes]) => `${payrollReportWorkTypeLabel(workType)} ${hoursLabel(minutes)}h`)
                      .join(', ');
                    return (
                      <tr key={profileId} className="bg-white/70">
                        <td className="rounded-l-xl px-4 py-3 font-semibold text-slate-950">{profileLabel(adminById.get(profileId ?? ''))}</td>
                        <td className="px-4 py-3 text-right text-slate-700">{row.entryCount.size}</td>
                        <td className="px-4 py-3 text-right text-slate-700">{hoursLabel(row.minutes)}<p className="mt-1 text-xs text-slate-500">{hoursLabel(weeklyPaymentByProfile.get(profileId)?.overtimeMinutes ?? 0)} OT</p></td>
                        <td className="px-4 py-3 text-right text-slate-700">{usd(row.hourlyWageCents)}</td>
                        <td className="px-4 py-3 text-right text-slate-700">{usd(row.salaryCents)}</td>
                        <td className="px-4 py-3 text-right text-slate-700">{usd(row.spiffCents)}</td>
                        <td className="px-4 py-3 text-right font-semibold text-slate-950">{usd(row.hourlyWageCents + row.salaryCents + row.spiffCents)}</td>
                        <td className="rounded-r-xl px-4 py-3 text-slate-600">{topTags || 'None'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <section className="card space-y-4">
            <h2 className="text-xl font-semibold text-slate-950">Paid salary records</h2>
            {!selectedSalaryPaymentRows.length ? <EmptyState message="No paid monthly salary records found for the selected filters." /> : null}
            {selectedSalaryPaymentRows.length ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[52rem] border-separate border-spacing-y-2 text-left text-sm">
                  <thead>
                    <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
                      <th className="px-4 py-2">Employee</th>
                      <th className="px-4 py-2">Paid month</th>
                      <th className="px-4 py-2">Labor tag</th>
                      <th className="px-4 py-2 text-right">Amount</th>
                      <th className="px-4 py-2">Paid</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedSalaryPaymentRows.map((payment) => (
                      <tr key={payment.id} className="bg-white/70">
                        <td className="rounded-l-xl px-4 py-3 font-semibold text-slate-950">{profileLabel(adminById.get(payment.profile_id))}</td>
                        <td className="px-4 py-3 text-slate-700">{formatDateInputLabel(payment.period_start_date)} to {formatDateInputLabel(payment.period_end_date)}</td>
                        <td className="px-4 py-3 text-slate-700">{salaryLaborWorkTypeLabel(payment.salary_labor_work_type)}</td>
                        <td className="px-4 py-3 text-right font-semibold text-slate-950">{usd(normalizeMoneyCents(payment.salary_pay_cents))}</td>
                        <td className="rounded-r-xl px-4 py-3 text-slate-700">{formatCentralDateTime(payment.paid_at, 'Not paid')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>

          <section className="card space-y-4">
            <h2 className="text-xl font-semibold text-slate-950">Paid sales SPIFF records</h2>
            {!selectedPaidWeeklySalesSpiffs.length ? <EmptyState message="No paid weekly sales SPIFF records found for the selected filters." /> : null}
            {selectedPaidWeeklySalesSpiffs.length ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[52rem] border-separate border-spacing-y-2 text-left text-sm">
                  <thead>
                    <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
                      <th className="px-4 py-2">Sales person</th>
                      <th className="px-4 py-2">Week</th>
                      <th className="px-4 py-2 text-right">Amount</th>
                      <th className="px-4 py-2">Paid</th>
                      <th className="px-4 py-2">Notes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedPaidWeeklySalesSpiffs.map((spiff) => (
                      <tr key={spiff.id} className="bg-white/70">
                        <td className="rounded-l-xl px-4 py-3 font-semibold text-slate-950">{profileLabel(adminById.get(spiff.profile_id ?? ''))}</td>
                        <td className="px-4 py-3 text-slate-700">{formatDateInputLabel(spiff.week_start_date)} to {formatDateInputLabel(spiff.week_end_date)}</td>
                        <td className="px-4 py-3 text-right font-semibold text-slate-950">{usd(normalizeMoneyCents(spiff.amount_cents))}</td>
                        <td className="px-4 py-3 text-slate-700">{formatCentralDateTime(spiff.paid_at, 'Not paid')}</td>
                        <td className="rounded-r-xl px-4 py-3 text-slate-600">{spiff.adjustment_kind === 'bonus' ? 'Bonus' : 'Incentive'}{spiff.notes ? `: ${spiff.notes}` : ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>

          <section className="card space-y-4">
            <h2 className="text-xl font-semibold text-slate-950">Labor by tag</h2>
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {[UNASSIGNED_WORK_TYPE, ...SALARY_LABOR_WORK_TYPES.map((workType) => workType.value)].map((workType) => {
                const row = byWorkType.get(workType as PayrollReportWorkType) ?? { entryCount: new Set<string>(), hourlyWageCents: 0, minutes: 0, salaryCents: 0, spiffCents: 0 };
                const totalCents = row.hourlyWageCents + row.salaryCents + row.spiffCents;
                return (
                  <StatTile
                    key={workType}
                    label={payrollReportWorkTypeLabel(workType)}
                    value={usd(totalCents)}
                    detail={`${hoursLabel(row.minutes)} paid hours across ${row.entryCount.size} shift(s).${row.salaryCents ? ` Salary ${usd(row.salaryCents)}.` : ''}${row.spiffCents ? ` Incentives/bonuses ${usd(row.spiffCents)}.` : ''}`}
                  />
                );
              })}
            </div>
          </section>

          <section className="card space-y-4">
            <div>
              <h2 className="text-xl font-semibold text-slate-950">Production hours by day</h2>
              <p className="mt-1 text-sm text-slate-500">Production is counted from time entries or allocations tagged as Production.</p>
            </div>
            {!productionDailyRows.length ? <EmptyState message="No Production-tagged hours found for the selected filters." /> : null}
            {productionDailyRows.length ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[44rem] border-separate border-spacing-y-2 text-left text-sm">
                  <thead>
                    <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
                      <th className="px-4 py-2">Date</th>
                      <th className="px-4 py-2">Employee</th>
                      <th className="px-4 py-2 text-right">Entries</th>
                      <th className="px-4 py-2 text-right">Hours</th>
                      <th className="px-4 py-2 text-right">Wages</th>
                    </tr>
                  </thead>
                  <tbody>
                    {productionDailyRows.map((row) => (
                      <tr key={`${row.dateInput}-${row.profileId}`} className="bg-white/70">
                        <td className="rounded-l-xl px-4 py-3 font-semibold text-slate-950">{formatDateInputLabel(row.dateInput)}</td>
                        <td className="px-4 py-3 text-slate-700">{profileLabel(adminById.get(row.profileId ?? ''))}</td>
                        <td className="px-4 py-3 text-right text-slate-700">{row.entryCount.size}</td>
                        <td className="px-4 py-3 text-right font-semibold text-slate-950">{hoursLabel(row.minutes)}</td>
                        <td className="rounded-r-xl px-4 py-3 text-right font-semibold text-slate-950">{usd(row.wageCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>

          <section className="grid gap-5 xl:grid-cols-2">
            <div className="card space-y-3">
              <h2 className="text-xl font-semibold text-slate-950">Needs review</h2>
              {!longOpenEntries.length && !longOpenBreaks.length && !unassignedEntries.length && !unapprovedEntries.length ? <EmptyState message="No major exceptions found for this range." /> : null}
              {longOpenEntries.map((entry) => <p key={entry.id} className="text-sm text-amber-800">{profileLabel(profileForEntry(entry))} has an open shift from {formatCentralDateTime(entry.clock_in_at)}.</p>)}
              {longOpenBreaks.map(({ entry, entryBreak }) => <p key={entryBreak.id} className="text-sm text-amber-800">{profileLabel(profileForEntry(entry))} has an open lunch from {formatCentralDateTime(entryBreak.break_start_at)}.</p>)}
              {unassignedEntries.map((entry) => <p key={entry.id} className="text-sm text-slate-700">{profileLabel(profileForEntry(entry))} has unassigned labor from {formatCentralDateTime(entry.clock_in_at)}.</p>)}
              {unapprovedEntries.map((entry) => <p key={entry.id} className="text-sm text-slate-700">{profileLabel(profileForEntry(entry))} has an unapproved shift from {formatCentralDateTime(entry.clock_in_at)}.</p>)}
            </div>
            <div className="card space-y-3">
              <h2 className="text-xl font-semibold text-slate-950">Audit signals</h2>
              <p className="text-sm text-slate-600">Employees without tags: {employeesWithoutTags.length}</p>
              <p className="text-sm text-slate-600">Manual entries: {manualEntries.length}</p>
              <p className="text-sm text-slate-600">Corrected entries: {correctedEntries.length}</p>
              <p className="text-sm text-slate-600">Voided entries: {voidedEntries.length}</p>
            </div>
          </section>
        </section>
      ) : null}

      {isWorkspace ? <details id="time-corrections" className="card payroll-disclosure" open={activeTab === 'time'}>
        <summary className="payroll-tool-summary"><span>Time & corrections <span className="ml-2 text-sm font-normal text-slate-500">Shifts, breaks & labor allocations</span></span><ChevronDown className="payroll-chevron" size={18} aria-hidden="true" /></summary>
        <div className="mt-4 space-y-4">      {isWorkspace ? (
        <section className="card space-y-5">
          <div>
            <h2 className="text-xl font-semibold text-slate-950">Entries & corrections</h2>
            <p className="mt-1 text-sm text-slate-500">Correct times, tags, rate snapshots, approve entries, void bad punches, and split labor across work types.</p><p className="mt-2 text-xs text-slate-500">Overtime starts after 40 worked hours per employee each Monday–Sunday week (Central time) and pays 1.5× the shift’s hourly rate. PTO stays at the regular rate. PTO and unpaid breaks are excluded from the 40 worked hours.</p>
          </div>
          <fieldset disabled={!canEditPayroll} className="min-w-0"><EntriesTable allocationsByEntry={allocationsByEntry} entries={entries} returnTo={timeReturnUrl} wagesByEntry={wagesByEntry} /></fieldset>
        </section>
      ) : null}

      {isWorkspace ? (
        <section className="card space-y-5">
          <div>
            <h2 className="text-xl font-semibold text-slate-950">Breaks / lunch</h2>
            <p className="mt-1 text-sm text-slate-500">Correct lunch and unpaid break records or void bad break punches.</p>
          </div>
          <fieldset disabled={!canEditPayroll} className="min-w-0"><BreaksTable entries={entries} returnTo={timeReturnUrl} /></fieldset>
        </section>
      ) : null}

      {isWorkspace ? (
        <details className="card payroll-disclosure" id="manual-time">
          <summary className="flex cursor-pointer items-center justify-between gap-3 font-semibold text-slate-950">Add a missing shift or break <ChevronDown className="payroll-chevron" size={18} aria-hidden="true" /></summary>
          <fieldset disabled={!canEditPayroll} className="mt-4 min-w-0"><ManualEntriesPanel admins={admins} entries={entries} returnTo={timeReturnUrl} selectedAdmin={selectedAdmin} timeByProfile={timeByProfile} /></fieldset>
        </details>
      ) : null}

</div></details> : null}

      {isWorkspace ? <details id="payment-adjustments" className="card payroll-disclosure" open={activeTab === 'payments'}>
        <summary className="payroll-tool-summary"><span>Incentives, individual payments & history</span><ChevronDown className="payroll-chevron" size={18} aria-hidden="true" /></summary>
        <div className="mt-4 space-y-4">
          {canEditPayroll && !weeklySalesSpiffsResult.error ? <form action={addWeeklyBonus} className="card space-y-4">
            {returnToInput(paymentsReturnUrl)}
            <h2 className="text-xl font-semibold text-slate-950">Add one-time bonus</h2>
            <p className="text-sm text-slate-600">Adds a separate bonus to the selected pay period without sending a payment or changing hours.</p>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="text-sm">Bonus employee<select className="input" name="profile_id" required defaultValue="">
                <option value="">Choose employee</option>
                {activeAdmins.filter((admin) => { const setting = timeByProfile.get(admin.id); return setting?.active && ['hourly', 'salary'].includes(setting.compensation_type ?? ''); }).map((admin) => <option key={admin.id} value={admin.id}>{profileLabel(admin)}</option>)}
              </select></label>
              <label className="text-sm">Bonus period start<input className="input" type="date" name="week_start_date" defaultValue={fromInput} required /></label>
              <label className="text-sm">Bonus period end<input className="input" type="date" name="week_end_date" defaultValue={toInput} required /></label>
              <label className="text-sm">Bonus amount<input className="input" type="number" name="amount" min="0.01" step="0.01" required /></label>
            </div>
            <input aria-label="Bonus note" className="input" name="notes" maxLength={500} placeholder="Optional note" />
            <PendingSubmitButton className="btn-primary" label="Save bonus" pendingLabel="Saving…" />
          </form> : null}
          <section className="grid gap-5 xl:grid-cols-[0.85fr_1.15fr]">
            {canEditPayroll ? (
              <form action={addWeeklySalesSpiff} className="card space-y-4">
                {returnToInput(paymentsReturnUrl)}
                <div>
                  <h2 className="text-xl font-semibold text-slate-950">Add sales incentive (SPIFF)</h2>
                  <p className="mt-1 text-sm text-slate-500">
                    {formatDateInputLabel(fromInput)} to {formatDateInputLabel(toInput)}
                  </p>
                </div>
                <label className="space-y-2 text-sm font-medium text-slate-700">
                  Sales person
                  <select className="input" name="profile_id" defaultValue={salesRepAdmins.some((admin) => admin.id === selectedAdmin) ? selectedAdmin : ''} required>
                    <option value="">Choose sales rep</option>
                    {salesRepAdmins.map((admin) => (
                      <option key={admin.id} value={admin.id}>{profileLabel(admin)}</option>
                    ))}
                  </select>
                </label>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-2 text-sm font-medium text-slate-700">
                    Week start
                    <input className="input" name="week_start_date" type="date" defaultValue={fromInput} required />
                  </label>
                  <label className="space-y-2 text-sm font-medium text-slate-700">
                    Week end
                    <input className="input" name="week_end_date" type="date" defaultValue={toInput} required />
                  </label>
                </div>
                <label className="space-y-2 text-sm font-medium text-slate-700">
                  Amount
                  <input className="input" name="amount" type="number" min="0.01" step="0.01" required />
                </label>
                <textarea aria-label="Sales incentive note" className="input min-h-20" name="notes" placeholder="Optional note" />
                <PendingSubmitButton
                  className="btn-primary w-full sm:w-auto"
                  disabled={!salesRepAdmins.length || Boolean(weeklySalesSpiffsResult.error)}
                  disabledLabel={weeklySalesSpiffsResult.error ? 'Migration Required' : 'No Sales Reps'}
                  label="Save SPIFF"
                  pendingLabel="Saving..."
                />
              </form>
            ) : (
              <section className="card space-y-3">
                <h2 className="text-xl font-semibold text-slate-950">Add sales incentive (SPIFF)</h2>
                <p className="text-sm text-slate-500">View only</p>
              </section>
            )}

            <section className="card space-y-4">
              <div>
                <h2 className="text-xl font-semibold text-slate-950">Weekly incentives & bonuses</h2>
                <p className="mt-1 text-sm text-slate-500">
                  {usd(selectedUnpaidSalesSpiffCents)} due and {usd(selectedPaidSalesSpiffCents)} paid. New first-order SPIFFs from September 30, 2026 require a fully paid first invoice and carry forward until paid. Existing SPIFFs keep their original rules.
                </p>
              </div>
              {!selectedWeeklySalesSpiffs.length ? <EmptyState message="No payroll adjustments found for the selected filters." /> : null}
              {selectedWeeklySalesSpiffs.length ? (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[56rem] border-separate border-spacing-y-2 text-left text-sm">
                    <thead>
                      <tr className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
                        <th className="px-4 py-2">Sales person</th>
                        <th className="px-4 py-2">Week</th>
                        <th className="px-4 py-2 text-right">Amount</th>
                        <th className="px-4 py-2">Paid</th>
                        <th className="px-4 py-2">Notes</th>
                        <th className="px-4 py-2">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedWeeklySalesSpiffs.map((spiff) => (
                        <tr key={spiff.id} className="bg-white/70">
                          <td className="rounded-l-xl px-4 py-3 font-semibold text-slate-950">{profileLabel(adminById.get(spiff.profile_id ?? ''))}</td>
                          <td className="px-4 py-3 text-slate-700">{formatDateInputLabel(spiff.week_start_date)} to {formatDateInputLabel(spiff.week_end_date)}</td>
                          <td className="px-4 py-3 text-right font-semibold text-slate-950">{usd(normalizeMoneyCents(spiff.amount_cents))}</td>
                          <td className="px-4 py-3 text-slate-700">
                            {spiff.paid_at ? formatCentralDateTime(spiff.paid_at) : !spiffIsPayable(spiff) ? (
                              <span className="text-sm text-amber-800">{spiffInvoiceEligibility.error ? 'Invoice verification unavailable' : 'Awaiting invoice payment'}</span>
                            ) : (
                              <span className="inline-flex rounded-full bg-rose-50 px-3 py-1 text-xs font-semibold uppercase tracking-[0.12em] text-rose-700 ring-1 ring-rose-100">Not paid</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-slate-600">{spiff.adjustment_kind === 'bonus' ? 'Bonus' : 'Incentive'}{spiff.notes ? `: ${spiff.notes}` : ''}</td>
                          <td className="rounded-r-xl px-4 py-3">
                            {spiff.paid_at && canEditPayroll ? (
                              <form action={markWeeklySalesSpiffUnpaid}>
                                {returnToInput(paymentsReturnUrl)}
                                <input name="spiff_id" type="hidden" value={spiff.id} />
                                <PendingSubmitButton className="btn-secondary w-full" label="Mark Unpaid" pendingLabel="Saving..." />
                              </form>
                            ) : spiff.paid_at ? (
                              <span className="text-sm text-slate-500">Paid</span>
                            ) : !spiffIsPayable(spiff) ? (
                              <Link className="text-sm font-medium text-teal-800 underline" href="/admin/invoicing?view=accounts-receivable">Check invoice</Link>
                            ) : canEditPayroll ? (
                              <form action={markWeeklySalesSpiffPaid}>
                                {returnToInput(paymentsReturnUrl)}
                                <input name="spiff_id" type="hidden" value={spiff.id} />
                                <PendingSubmitButton className="btn-primary w-full" label="Mark Paid" pendingLabel="Saving..." />
                              </form>
                            ) : (
                              <span className="text-sm text-slate-500">View only</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </section>
          </section>

          <details className="card payroll-disclosure"><summary className="payroll-tool-summary">Hourly-only payment records<ChevronDown className="payroll-chevron" size={18} aria-hidden="true" /></summary><div className="mt-4"><PaymentsTable canEditPayroll={canEditPayroll} fromInput={fromInput} payments={weeklyPaymentRows} returnTo={paymentsReturnUrl} toInput={toInput} /></div></details>
          <fieldset disabled={!canEditPayroll} className="min-w-0 space-y-4">
          <details id="monthly-salary" className="card payroll-disclosure" >
            <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-3">
              <span><span className="block text-lg font-semibold text-slate-950">Monthly salary payroll</span><span className="mt-1 block text-sm text-slate-500">{formatDateInputLabel(monthlySalaryWindow.periodStartInput)} – {formatDateInputLabel(monthlySalaryWindow.periodEndInput)} · Separate from the selected weekly period</span></span>
              <span className="flex items-center gap-3"><span className="text-sm font-semibold text-teal-800">{monthlySalaryDueRows.length ? `${usd(monthlySalaryDueCents)} to record` : 'Up to date'}</span><ChevronDown size={18} className="payroll-chevron" aria-hidden="true" /></span>
            </summary>
            <div className="mt-5 space-y-4">
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start">
              <div>
                <h2 className="text-base font-semibold text-slate-950">Salary payments</h2>
                <p className="mt-1 text-sm text-slate-600">
                  {formatDateInputLabel(monthlySalaryWindow.periodStartInput)} to {formatDateInputLabel(monthlySalaryWindow.periodEndInput)}.
                </p>
              </div>
              <span className={`w-fit rounded-full px-3 py-1 text-sm font-semibold ${monthlySalaryDueRows.length ? 'bg-white text-rose-800 ring-1 ring-rose-100' : 'bg-emerald-100 text-emerald-800'}`}>
                {monthlySalaryDueRows.length ? 'Payment not recorded' : 'Complete'}
              </span>
            </div>
            <div className="payroll-metrics grid grid-cols-2 gap-3 xl:grid-cols-4">
              <StatTile label="Monthly Employees" value={String(monthlySalaryRows.length)} detail="Active monthly salaried employees." />
              <StatTile label="Awaiting payment" value={String(monthlySalaryDueRows.length)} detail="Missing paid records for the month." />
              <StatTile label="Paid Records" value={String(monthlySalaryPaidRows.length)} detail="Approved and marked paid." />
              <StatTile label="Amount Due" value={usd(monthlySalaryDueCents)} detail={`${usd(monthlySalaryTotalCents)} total monthly salary.`} />
            </div>
            {!monthlySalaryRows.length ? <EmptyState message="No active monthly salaried employees found." /> : null}
            {monthlySalaryRows.length ? (
              <div className="space-y-2">
                {monthlySalaryRows.map((row) => (
                  <div key={row.profileId} className="grid gap-3 rounded-2xl border border-slate-200 bg-white/70 p-4 lg:grid-cols-[minmax(0,1fr)_8rem_9rem_14rem] lg:items-center">
                    <div>
                      <p className="font-semibold text-slate-950">{profileLabel(row.profile)}</p>
                      <p className="mt-1 text-sm text-slate-500">{salaryLaborWorkTypeLabel(row.workType)} salary for {formatDateInputLabel(monthlySalaryWindow.periodStartInput)} to {formatDateInputLabel(monthlySalaryWindow.periodEndInput)}</p>
                    </div>
                    <p className="text-sm font-semibold text-slate-950 lg:text-right">{usd(row.salaryAmountCents)}</p>
                    <span className={`w-fit rounded-full px-3 py-1 text-xs font-semibold uppercase tracking-[0.12em] ${row.payment?.paid_at ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-100' : 'bg-rose-50 text-rose-700 ring-1 ring-rose-100'}`}>
                      {row.payment?.paid_at ? 'Paid' : 'Due'}
                    </span>
                    {row.payment?.paid_at ? (
                      <p className="text-sm text-slate-500">Paid {formatCentralDateTime(row.payment.paid_at)}</p>
                    ) : canEditPayroll ? (
                      <form action={approveMonthlySalaryPayment} className="space-y-2">
                        {returnToInput(paymentsReturnUrl)}
                        <input name="profile_id" type="hidden" value={row.profileId ?? ''} />
                        <input name="payroll_month" type="hidden" value={monthlySalaryWindow.payrollMonthInput} />
                        <input name="period_start_date" type="hidden" value={monthlySalaryWindow.periodStartInput} />
                        <input name="period_end_date" type="hidden" value={monthlySalaryWindow.periodEndInput} />
                        <input aria-label="Salary payment note" className="input" name="notes" placeholder="Optional note" />
                        <PendingSubmitButton className="btn-primary w-full" label="Approve & Mark Paid" pendingLabel="Saving..." />
                      </form>
                    ) : (
                      <p className="text-sm text-slate-500">View only</p>
                    )}
                  </div>
                ))}
              </div>
            ) : null}
            {salaryPayments.length ? (
              <details className="rounded-2xl border border-slate-200 bg-white/60 p-4">
                <summary className="cursor-pointer text-sm font-semibold text-slate-700">Recent salary payment records</summary>
                <div className="mt-3 space-y-2">
                  {salaryPayments.slice(0, 10).map((payment) => (
                    <div key={payment.id} className="grid gap-2 rounded-xl border border-slate-200 bg-white/70 p-3 text-sm sm:grid-cols-[minmax(0,1fr)_8rem_12rem] sm:items-center">
                      <div>
                        <p className="font-semibold text-slate-950">{profileLabel(adminById.get(payment.profile_id))}</p>
                        <p className="mt-1 text-slate-500">{formatDateInputLabel(payment.period_start_date)} to {formatDateInputLabel(payment.period_end_date)}</p>
                      </div>
                      <p className="font-semibold text-slate-950 sm:text-right">{usd(normalizeMoneyCents(payment.salary_pay_cents))}</p>
                      <p className="text-slate-500">Paid {formatCentralDateTime(payment.paid_at, 'Not paid')}</p>
                    </div>
                  ))}
                </div>
              </details>
            ) : null}
            </div>
          </details>

          <section className="grid gap-5 xl:grid-cols-[0.9fr_1.1fr]">
            <form action={lockPayrollRange} className="card space-y-4">
              {returnToInput(paymentsReturnUrl)}
              <div>
                <h2 className="text-xl font-semibold text-slate-950">Complete payroll week</h2>
                <p className="mt-1 text-sm text-slate-500">Locks all shifts in this range and marks their hourly pay as paid. Complete this after paying your team; no money is transferred here.</p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-2 text-sm font-medium text-slate-700">
                  Week start
                  <input className="input" name="lock_start" type="date" defaultValue={fromInput} required />
                </label>
                <label className="space-y-2 text-sm font-medium text-slate-700">
                  Week end
                  <input className="input" name="lock_end" type="date" defaultValue={toInput} required />
                </label>
              </div>
              <label className="space-y-2 text-sm font-medium text-slate-700">
                Employee
                <select className="input" name="profile_id" defaultValue={selectedAdmin}>
                  <option value="">All employees</option>
                  {admins.map((admin) => (
                    <option key={admin.id} value={admin.id}>{profileLabel(admin)}{admin.is_active === false ? ' (inactive)' : ''}</option>
                  ))}
                </select>
              </label>
              <textarea aria-label="Payroll completion note" className="input min-h-20" name="notes" placeholder="Optional lock note" />
              <PendingSubmitButton
                className="btn-primary w-full sm:w-auto"
                disabled={!canCompletePayroll}
                disabledLabel={rangeHasCoveringLock ? 'Week Completed' : openEntries.length ? 'Close Open Shifts First' : 'Approve Shifts First'}
                label="Complete Payroll Week"
                pendingLabel="Completing..."
              />
            </form>

            <details className="card payroll-disclosure">
              <summary className="cursor-pointer text-lg font-semibold text-slate-950">Completed payroll periods ({payrollLocks.length})</summary>
              {!payrollLocks.length ? <EmptyState message="No payroll ranges have been locked yet." /> : null}
              <div className="space-y-2">
                {payrollLocks.map((lock) => (
                  <div key={lock.id} className="rounded-2xl border border-slate-200 bg-white/65 p-4">
                    <p className="font-semibold text-slate-950">{formatCentralDateTime(lock.lock_start_at)} to {formatCentralDateTime(lock.lock_end_at)}</p>
                    <p className="mt-1 text-sm text-slate-500">Locked {formatCentralDateTime(lock.locked_at)}{lock.notes ? ` - ${lock.notes}` : ''}</p>
                  </div>
                ))}
              </div>
            </details>
          </section>
          </fieldset>
        </div>
      </details> : null}

      {isWorkspace ? (
        <details id="employee-settings" className="card payroll-disclosure" open={activeTab === 'settings'}><summary className="payroll-tool-summary"><span>Employee settings</span><ChevronDown className="payroll-chevron" size={18} aria-hidden="true" /></summary><section className="mt-4 space-y-4">
          <section className="card space-y-4">
            <div className="space-y-2">
              <h2 className="text-xl font-semibold text-slate-950">Rates, commissions, and labor tags</h2>
              <p className="text-sm text-slate-500">Hourly rates snapshot when employees clock in. Salary pay is prorated into the selected payroll date range. Commission rates and gross profit snapshot when orders ship. Commission is earned in the month the invoice is fully paid.</p>
            </div>
            <nav aria-label="Payroll settings account views" className="flex flex-wrap gap-2">
              <Link
                className={`rounded-2xl border px-4 py-2 text-sm font-semibold transition-all duration-200 ${settingsView === 'active' ? 'border-teal-200 bg-teal-50 text-teal-900' : 'border-slate-200 bg-white/70 text-slate-700 hover:border-teal-100 hover:bg-white'}`}
                href={`${activeSettingsHref}#employee-settings`}
              >
                Active ({activeAdmins.length})
              </Link>
              <Link
                className={`rounded-2xl border px-4 py-2 text-sm font-semibold transition-all duration-200 ${settingsView === 'deactivated' ? 'border-teal-200 bg-teal-50 text-teal-900' : 'border-slate-200 bg-white/70 text-slate-700 hover:border-teal-100 hover:bg-white'}`}
                href={`${deactivatedSettingsHref}#employee-settings`}
              >
                Deactivated ({deactivatedAdmins.length})
              </Link>
            </nav>
          </section>
          {!admins.length ? <EmptyState message="No admin employees found." /> : null}
          {admins.length && !settingsAdmins.length ? <EmptyState message={selectedAdmin ? 'No employees match this filter in the selected account view. Reset filters or switch between Active and Deactivated.' : settingsView === 'deactivated' ? 'No deactivated admin employees found.' : 'No active admin employees found.'} /> : null}
          {settingsAdmins.map((admin) => {
            const timeSetting = timeByProfile.get(admin.id);
            const commissionSetting = commissionByProfile.get(admin.id);
            const employeeTags = tagsByProfile.get(admin.id) ?? new Set<LaborWorkType>();
            return (
              <details key={admin.id} className="card payroll-disclosure" open={Boolean(selectedAdmin)}>
                <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-4">
                  <span className="min-w-0"><span className="block text-base font-semibold text-slate-950">{profileLabel(admin)}</span><span className="mt-1 block break-all text-sm text-slate-500">{admin.email}</span></span>
                  <span className="flex items-center gap-4"><span className="text-right text-sm"><span className="block font-semibold text-slate-800">{normalizeCompensationType(timeSetting?.compensation_type) === 'salary' ? `${usd(normalizeMoneyCents(timeSetting?.salary_amount_cents))} · ${salaryPayFrequencyLabel(timeSetting?.salary_frequency)}` : `${usd(normalizeMoneyCents(timeSetting?.hourly_rate_cents))} / hour`}</span><span className="mt-1 block text-slate-500">{admin.is_active === false ? 'Inactive' : compensationTypeLabel(timeSetting?.compensation_type)}{commissionSetting?.is_sales_rep ? ' · Sales rep' : ''} · {canEditPayroll ? 'Edit settings' : 'View settings'}</span></span><ChevronDown size={18} className="payroll-chevron" aria-hidden="true" /></span>
                </summary>
                <form action={updatePayrollSettings} className="mt-5 border-t border-slate-200 pt-5">
                  {returnToInput(settingsReturnUrl)}
                  <input type="hidden" name="profile_id" value={admin.id} />
                  {commissionSetting?.hourly_offset_enabled ? (
                    <p className="mb-4 rounded-xl bg-teal-50 p-3 text-sm text-teal-900">
                      Monthly commission pays only the amount above base hourly wages for the same month
                      {commissionSetting.hourly_offset_start_month ? `, starting ${commissionMonthLabel(commissionSetting.hourly_offset_start_month)}` : ''}.
                      {' '}First-order SPIFFs are separate. Saving these settings preserves this rule.
                    </p>
                  ) : null}
                  <PayrollCompensationFields
                    key={`${timeSetting?.compensation_type}:${timeSetting?.hourly_rate_cents}:${timeSetting?.salary_amount_cents}:${timeSetting?.salary_frequency}:${timeSetting?.salary_labor_work_type}:${commissionSetting?.commission_percent}:${commissionSetting?.is_sales_rep}:${[...employeeTags].sort().join(',')}`}
                    initialCompensationType={normalizeCompensationType(timeSetting?.compensation_type)}
                    initialHourlyRate={dollarsInputFromCents(timeSetting?.hourly_rate_cents)}
                    initialSalaryAmount={dollarsInputFromCents(timeSetting?.salary_amount_cents)}
                    initialSalaryFrequency={normalizeSalaryPayFrequency(timeSetting?.salary_frequency)}
                    initialSalaryLaborWorkType={normalizeSalaryLaborWorkType(timeSetting?.salary_labor_work_type)}
                    initialCommissionPercent={percentInputValue(commissionSetting?.commission_percent)}
                    initialIsSalesRep={Boolean(commissionSetting?.is_sales_rep)}
                    initialLaborTags={[...employeeTags]}
                    canEdit={canEditPayroll}
                  />
                </form>
              </details>
            );
          })}
        </section></details>
      ) : null}

      {isWorkspace ? (
        <details id="payroll-export" className="card payroll-disclosure" open={activeTab === 'export'}>
          <summary className="payroll-tool-summary"><span>Export payroll</span><Download size={18} aria-hidden="true" /></summary><div className="mt-4 space-y-4">
          <p className="text-sm text-slate-500">The time-entry export includes salary rows, labor tags, lunch time, paid hours, pay amounts, and review metadata. The deferred-pay export shows earned amounts, payments, and opening and closing liabilities for the selected employee and dates; all labor tags are included.</p>
          {canEditPayroll ? <div className="flex flex-wrap gap-3"><Link
            className="btn-primary w-full sm:w-fit"
            href={`/api/export/time-entries?from=${encodeURIComponent(fromInput)}&to=${encodeURIComponent(toInput)}${selectedAdmin ? `&admin=${encodeURIComponent(selectedAdmin)}` : ''}${filterWorkType ? `&work_type=${encodeURIComponent(filterWorkType)}` : ''}`}
          >
            Export CSV
          </Link><Link
            className="btn-secondary w-full sm:w-fit"
            href={`/api/export/deferred-pay?from=${encodeURIComponent(fromInput)}&to=${encodeURIComponent(toInput)}${selectedAdmin ? `&admin=${encodeURIComponent(selectedAdmin)}` : ''}`}
          >Export deferred pay CSV</Link></div> : <p className="text-sm text-slate-600">Payroll edit access is required to download exports.</p>}
        </div></details>
      ) : null}
    </div>
  );
}
