import { NextRequest } from 'next/server';
import { requireAdminSectionEdit } from '@/lib/admin-permissions';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { fetchAllPages } from '@/lib/supabase/pagination';
import { calculatePayrollWages, payrollOvertimeContextRange } from '@/lib/payroll-wages';
import {
  completedBreakMinutes,
  formatCentralDateTime,
  hoursFromMinutes,
  isSalaryLaborWorkType,
  normalizeSalaryLaborWorkType,
  parseCentralDateInput,
  salaryCentsForDateRange,
  salaryLaborWorkTypeLabel,
  salaryPayFrequencyLabel,
  UNASSIGNED_WORK_TYPE,
  workTypeLabel,
  type TimeClockBreakRow,
  type TimeClockEntryRow,
} from '@/lib/time-clock';
import { usd } from '@/lib/utils';

type ExportEntry = TimeClockEntryRow & {
  admin_profile?: { email: string | null; full_name: string | null } | { email: string | null; full_name: string | null }[] | null;
  admin_time_breaks?: TimeClockBreakRow[];
  approved_at: string | null;
  clock_in_at: string;
  clock_out_at: string | null;
  correction_request_note: string | null;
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

type ExportAdminProfile = {
  email: string | null;
  full_name: string | null;
  id: string;
};

type ExportTimeSetting = {
  active: boolean | null;
  compensation_type: string | null;
  profile_id: string;
  salary_amount_cents: number | string | null;
  salary_frequency: string | null;
  salary_labor_work_type: string | null;
};

type ExportSalaryPayment = {
  approved_at: string | null;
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

type ExportWeeklySalesSpiff = {
  adjustment_kind: 'sales_spiff' | 'bonus';
  amount_cents: number | string | null;
  notes: string | null;
  paid_at: string | null;
  profile_id: string | null;
  week_end_date: string;
  week_start_date: string;
};

function csvCell(value: unknown) {
  const raw = String(value ?? '');
  return `"${raw.replaceAll('"', '""')}"`;
}

function profileLabel(entry: ExportEntry) {
  const profile = Array.isArray(entry.admin_profile) ? entry.admin_profile[0] : entry.admin_profile;
  return profile?.full_name || profile?.email || 'Former employee';
}

function adminProfileLabel(profile: ExportAdminProfile | null | undefined) {
  return profile?.full_name || profile?.email || 'Former employee';
}

function normalizeExportWorkTypeFilter(value: string | null | undefined) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (raw === UNASSIGNED_WORK_TYPE) return UNASSIGNED_WORK_TYPE;
  return isSalaryLaborWorkType(raw) ? raw : '';
}

export async function GET(request: NextRequest) {
  await requireAdminSectionEdit('payroll', '/admin/payroll?error=write_denied');

  const fromInput = request.nextUrl.searchParams.get('from');
  const toInput = request.nextUrl.searchParams.get('to');
  const adminId = request.nextUrl.searchParams.get('admin');
  const workType = normalizeExportWorkTypeFilter(request.nextUrl.searchParams.get('work_type'));
  const hasWorkTypeFilter = Boolean(workType);
  const from = parseCentralDateInput(fromInput);
  const to = parseCentralDateInput(toInput, true);
  if (!from || !to || to < from) {
    return new Response('Invalid date range', { status: 400 });
  }
  // parseCentralDateInput(..., true) ends at 23:59:59; include its fractional second.
  const endExclusive = new Date(to.getTime() + 1000);
  const overtimeContext = payrollOvertimeContextRange(from, to);

  let query = supabaseAdmin
    .from('admin_time_entries')
    .select('id,profile_id,clock_in_at,clock_out_at,hourly_rate_cents_snapshot,status,notes,correction_request_note,manual_reason,approved_at,locked_at,voided_at,void_reason,work_type,admin_profile:profiles!admin_time_entries_profile_id_fkey(email,full_name),admin_time_breaks(break_start_at,break_end_at,status)')
    .or(`clock_out_at.gt.${overtimeContext.start.toISOString()},clock_in_at.gte.${overtimeContext.start.toISOString()}`)
    .lt('clock_in_at', overtimeContext.endExclusive.toISOString())
    .order('clock_in_at', { ascending: true })
    .order('id', { ascending: true });

  if (adminId) query = query.eq('profile_id', adminId);
  let salaryPaymentsQuery = supabaseAdmin
    .from('admin_salary_payroll_payments')
    .select('profile_id,payroll_month,period_start_date,period_end_date,salary_amount_cents,salary_frequency,salary_labor_work_type,salary_pay_cents,approved_at,paid_at,notes')
    .gte('payroll_month', fromInput ?? '')
    .lte('payroll_month', toInput ?? '')
    .order('payroll_month', { ascending: true })
    .order('id', { ascending: true });

  if (adminId) salaryPaymentsQuery = salaryPaymentsQuery.eq('profile_id', adminId);
  let weeklySalesSpiffsQuery = supabaseAdmin
    .from('admin_weekly_sales_spiffs')
    .select('profile_id,week_start_date,week_end_date,amount_cents,paid_at,notes,adjustment_kind')
    .lte('week_start_date', toInput ?? '')
    .gte('week_end_date', fromInput ?? '')
    .not('paid_at', 'is', null)
    .order('week_start_date', { ascending: true })
    .order('id', { ascending: true });

  if (adminId) weeklySalesSpiffsQuery = weeklySalesSpiffsQuery.eq('profile_id', adminId);

  const [entriesResult, settingsResult, adminsResult, salaryPaymentsResult, weeklySalesSpiffsResult] = await Promise.all([
    fetchAllPages<ExportEntry>(async (from, to) => query.range(from, to)),
    fetchAllPages<ExportTimeSetting>(async (from, to) => supabaseAdmin
      .from('admin_time_settings')
      .select('profile_id,active,compensation_type,salary_amount_cents,salary_frequency,salary_labor_work_type')
      .order('profile_id', { ascending: true })
      .range(from, to)),
    fetchAllPages<ExportAdminProfile>(async (from, to) => supabaseAdmin
      .from('profiles')
      .select('id,email,full_name')
      .eq('is_admin', true)
      .order('id', { ascending: true })
      .range(from, to)),
    fetchAllPages<ExportSalaryPayment>(async (from, to) => salaryPaymentsQuery.range(from, to)),
    fetchAllPages<ExportWeeklySalesSpiff>(async (from, to) => weeklySalesSpiffsQuery.range(from, to)),
  ]);
  const error = [entriesResult, settingsResult, adminsResult, salaryPaymentsResult, weeklySalesSpiffsResult]
    .find((result) => result.error)?.error;
  if (error) {
    console.error('[export-time-entries] payroll records failed', error);
    return new Response('Unable to load all payroll records. Please try again.', { status: 500 });
  }
  // Calculate against complete employee workweeks before narrowing the CSV rows.
  // Earlier work in another date or work-type filter still earns overtime credit.
  const contextEntries = entriesResult.data ?? [];
  const wagesByEntryId = calculatePayrollWages(contextEntries);
  const data = contextEntries.filter((entry) => {
    const clockIn = new Date(entry.clock_in_at);
    return clockIn >= from && clockIn < endExclusive
      && (!hasWorkTypeFilter || entry.work_type === workType);
  });

  const adminById = new Map(((adminsResult.data ?? []) as ExportAdminProfile[]).map((admin) => [admin.id, admin]));
  const salaryRows = ((settingsResult.data ?? []) as ExportTimeSetting[])
    .filter((setting) => setting.active !== false)
    .filter((setting) => setting.compensation_type === 'salary')
    .filter((setting) => !adminId || setting.profile_id === adminId)
    .map((setting) => ({
      ...setting,
      salaryCents: salaryCentsForDateRange({
        end: to,
        salaryAmountCents: setting.salary_amount_cents,
        salaryFrequency: setting.salary_frequency,
        start: from,
      }),
      workType: normalizeSalaryLaborWorkType(setting.salary_labor_work_type),
    }))
    .filter((setting) => setting.salaryCents > 0)
    .filter((setting) => !hasWorkTypeFilter || setting.workType === workType);
  const paidSalaryRows = ((salaryPaymentsResult.data ?? []) as ExportSalaryPayment[])
    .map((payment) => ({
      ...payment,
      workType: normalizeSalaryLaborWorkType(payment.salary_labor_work_type),
    }))
    .filter((payment) => !hasWorkTypeFilter || payment.workType === workType);
  const paidWeeklySalesSpiffs = ((weeklySalesSpiffsResult.data ?? []) as ExportWeeklySalesSpiff[])
    .filter((spiff) => spiff.paid_at)
    .filter(() => !hasWorkTypeFilter || workType === 'sales');

  const rows = [
    [
      'row_type',
      'admin',
      'status',
      'work_type',
      'clock_in',
      'clock_out',
      'lunch_hours',
      'paid_hours',
      'rate_snapshot',
      'estimated_wages',
      'notes',
      'correction_request',
      'manual_reason',
      'approved_at',
      'locked_at',
      'voided_at',
      'void_reason',
      'compensation_type',
      'salary_frequency',
      'payroll_month',
      'paid_at',
      'regular_hours',
      'overtime_hours',
      'overtime_premium',
    ],
    ...((data ?? []) as ExportEntry[]).map((entry) => {
      const breaks = (entry.admin_time_breaks ?? []).filter((entryBreak) => entryBreak.status !== 'void');
      const lunchMinutes = completedBreakMinutes(breaks);
      const pay = wagesByEntryId.get(entry.id);
      const entryPaidMinutes = pay?.minutes ?? 0;
      const rateCents = Number(entry.hourly_rate_cents_snapshot ?? 0);
      return [
        'time_entry',
        profileLabel(entry),
        entry.status ?? '',
        workTypeLabel(entry.work_type),
        formatCentralDateTime(entry.clock_in_at, ''),
        formatCentralDateTime(entry.clock_out_at, ''),
        hoursFromMinutes(lunchMinutes).toFixed(2),
        hoursFromMinutes(entryPaidMinutes).toFixed(2),
        usd(rateCents),
        usd(pay?.wageCents ?? 0),
        entry.notes ?? '',
        entry.correction_request_note ?? '',
        entry.manual_reason ?? '',
        formatCentralDateTime(entry.approved_at, ''),
        formatCentralDateTime(entry.locked_at, ''),
        formatCentralDateTime(entry.voided_at, ''),
        entry.void_reason ?? '',
        'hourly',
        '',
        '',
        '',
        hoursFromMinutes(pay?.regularMinutes ?? 0).toFixed(2),
        hoursFromMinutes(pay?.overtimeMinutes ?? 0).toFixed(2),
        usd(pay?.overtimePremiumCents ?? 0),
      ];
    }),
    ...salaryRows.map((salary) => [
      'salary_estimate',
      adminProfileLabel(adminById.get(salary.profile_id)),
      'salary',
      salaryLaborWorkTypeLabel(salary.workType),
      '',
      '',
      '0.00',
      '0.00',
      usd(Number(salary.salary_amount_cents ?? 0)),
      usd(salary.salaryCents),
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      'salary',
      salaryPayFrequencyLabel(salary.salary_frequency),
      '',
      '',
      '',
      '',
      '',
    ]),
    ...paidSalaryRows.map((salary) => [
      'salary_paid',
      adminProfileLabel(adminById.get(salary.profile_id)),
      'paid',
      salaryLaborWorkTypeLabel(salary.workType),
      '',
      '',
      '0.00',
      '0.00',
      usd(Number(salary.salary_amount_cents ?? 0)),
      usd(Number(salary.salary_pay_cents ?? 0)),
      salary.notes ?? '',
      '',
      '',
      formatCentralDateTime(salary.approved_at, ''),
      '',
      '',
      '',
      'salary',
      salaryPayFrequencyLabel(salary.salary_frequency),
      salary.payroll_month,
      formatCentralDateTime(salary.paid_at, ''),
      '',
      '',
      '',
    ]),
    ...paidWeeklySalesSpiffs.map((spiff) => [
      spiff.adjustment_kind === 'bonus' ? 'bonus_paid' : 'sales_spiff_paid',
      adminProfileLabel(adminById.get(spiff.profile_id ?? '')),
      'paid',
      workTypeLabel('sales'),
      spiff.week_start_date,
      spiff.week_end_date,
      '0.00',
      '0.00',
      '',
      usd(Number(spiff.amount_cents ?? 0)),
      spiff.notes ?? '',
      '',
      '',
      '',
      '',
      '',
      '',
      spiff.adjustment_kind === 'bonus' ? 'bonus' : 'spiff',
      '',
      spiff.week_start_date,
      formatCentralDateTime(spiff.paid_at, ''),
      '',
      '',
      '',
    ]),
  ];

  const csv = rows.map((row) => row.map(csvCell).join(',')).join('\n');
  return new Response(csv, {
    headers: {
      'cache-control': 'no-store',
      'content-disposition': `attachment; filename="time-entries-${fromInput}-to-${toInput}.csv"`,
      'content-type': 'text/csv',
    },
  });
}
