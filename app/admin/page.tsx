import { createPagePerformance } from '@/lib/page-performance';
import { PagePerformanceMarker } from '@/components/page-performance';
import Link from 'next/link';
import { ArrowRight, Box, ChevronRight, Clock3, Factory, PackagePlus, Truck } from 'lucide-react';
import { DashboardFilter } from '@/components/dashboard-filter';
import { OrderStatusBadge } from '@/components/order-status';
import { TrackedLink } from '@/components/tracked-link';
import { getAssignedCenterIdsForAdmin, scopeCenterRelatedQueryForAdmin } from '@/lib/admin-center-scope';
import { canViewAdminSection } from '@/lib/admin-permission-definitions';
import { getCachedNewOrderCount } from '@/lib/admin-order-status';
import { requireAdminSectionView } from '@/lib/admin-permissions';
import { ADMIN_QUERY_ROW_LIMIT, queryReachedAdminRowLimit } from '@/lib/admin-query-limits';
import { getCachedPayrollStatus } from '@/lib/payroll-status';
import { addDays, addMonths, formatDateInput, startOfDay, startOfMonth } from '@/lib/reporting';
import { createClient } from '@/lib/supabase/server';
import { formatAppDate, formatAppDateTime, usd } from '@/lib/utils';

const TIME_RANGE_OPTIONS = [
  { value: 'week', label: 'This week' },
  { value: 'month', label: 'This month' },
  { value: 'year', label: 'This year' },
  { value: 'previous_years', label: 'Previous years' },
  { value: 'lifetime', label: 'Lifetime' },
] as const;

const PAGE_SIZE = 8;
const QUEUE_SORT = [
  { value: 'oldest', label: 'Oldest first' },
  { value: 'newest', label: 'Newest first' },
  { value: 'value', label: 'Highest value' },
];

type TimeRange = (typeof TIME_RANGE_OPTIONS)[number]['value'];

type MetricRow = {
  created_at: string | null;
  subtotal_cents?: number | null;
};

type Bucket = {
  key: string;
  label: string;
  value: number;
};

type ChartBucket = Bucket & {
  displayValue: string;
};

function normalizeTimeRange(value: string | string[] | undefined): TimeRange {
  return TIME_RANGE_OPTIONS.some((option) => option.value === value) ? (value as TimeRange) : 'month';
}

function startOfWeek(date: Date) {
  const calendarDate = new Date(`${formatDateInput(date)}T00:00:00Z`);
  return addDays(startOfDay(date), -calendarDate.getUTCDay());
}

function startOfYear(date: Date) {
  const monthIndex = Number(formatDateInput(date).slice(5, 7)) - 1;
  return addMonths(startOfMonth(date), -monthIndex);
}

function formatBucketLabel(date: Date, range: TimeRange) {
  if (range === 'week') return formatAppDate(date, '', { weekday: 'short' });
  if (range === 'month') return formatAppDate(date, '', { month: 'short', day: 'numeric' });
  return formatAppDate(date, '', { month: 'short' });
}

function keyForDate(date: Date, range: TimeRange) {
  const centralDate = formatDateInput(date);
  if (range === 'week' || range === 'month') return centralDate;
  if (range === 'year') return centralDate.slice(0, 7);
  return centralDate.slice(0, 4);
}

function getRangeBounds(range: TimeRange, now: Date) {
  // Match Reports: current periods run through today in Central time.
  const end = addDays(startOfDay(now), 1);
  if (range === 'week') return { start: startOfWeek(now), end };
  if (range === 'month') return { start: startOfMonth(now), end };
  if (range === 'year') return { start: startOfYear(now), end };
  if (range === 'previous_years') return { start: null as Date | null, end: startOfYear(now) };
  return { start: null as Date | null, end: null as Date | null };
}

function applyRangeToQuery(query: any, column: string, range: TimeRange, now: Date) {
  const { start, end } = getRangeBounds(range, now);
  let nextQuery = query;
  if (start) nextQuery = nextQuery.gte(column, start.toISOString());
  if (end) nextQuery = nextQuery.lt(column, end.toISOString());
  return nextQuery;
}

function excludeSampleOrders<T extends { neq(column: 'order_kind', value: string): unknown }>(query: T): T {
  return query.neq('order_kind', 'prospecting_sample') as T;
}

function buildPredefinedBuckets(range: TimeRange, now: Date): Bucket[] | null {
  if (range === 'week') {
    const start = startOfWeek(now);
    return Array.from({ length: 7 }, (_, index) => {
      const date = addDays(start, index);
      return { key: keyForDate(date, range), label: formatBucketLabel(date, range), value: 0 };
    });
  }

  if (range === 'month') {
    const start = startOfMonth(now);
    const dayCount = Number(formatDateInput(now).slice(8, 10));
    return Array.from({ length: dayCount }, (_, index) => {
      const date = addDays(start, index);
      return { key: keyForDate(date, range), label: formatBucketLabel(date, range), value: 0 };
    });
  }

  if (range === 'year') {
    const start = startOfYear(now);
    const monthCount = Number(formatDateInput(now).slice(5, 7));
    return Array.from({ length: monthCount }, (_, monthIndex) => {
      const date = addMonths(start, monthIndex);
      return { key: keyForDate(date, range), label: formatBucketLabel(date, range), value: 0 };
    });
  }

  return null;
}

function buildBuckets(rows: MetricRow[], range: TimeRange, now: Date, getValue: (row: MetricRow) => number) {
  const predefined = buildPredefinedBuckets(range, now);
  if (predefined) {
    const bucketMap = new Map(predefined.map((bucket) => [bucket.key, bucket]));
    for (const row of rows) {
      if (!row.created_at) continue;
      const date = new Date(row.created_at);
      if (Number.isNaN(date.getTime())) continue;
      const bucket = bucketMap.get(keyForDate(date, range));
      if (bucket) bucket.value += getValue(row);
    }
    return predefined;
  }

  const yearMap = new Map<number, number>();
  for (const row of rows) {
    if (!row.created_at) continue;
    const date = new Date(row.created_at);
    if (Number.isNaN(date.getTime())) continue;
    const year = Number(keyForDate(date, range));
    yearMap.set(year, (yearMap.get(year) ?? 0) + getValue(row));
  }

  return [...yearMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([year, value]) => ({ key: String(year), label: String(year), value }));
}

function formatCompactCurrency(cents: number) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(cents / 100);
}

function formatDateInputLabel(value: string) {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString('en-US', {
    day: 'numeric',
    month: 'short',
  });
}

function StatChart({ buckets, color }: { buckets: ChartBucket[]; color: string }) {
  if (!buckets.length) return <div className="sb-chart-empty">No data for this range yet.</div>;
  const max = Math.max(...buckets.map(bucket => bucket.value), 1);
  const width = 320;
  const height = 74;
  const step = width / buckets.length;
  const barWidth = Math.min(20, step * 0.65);
  return <div className="sb-chart">
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      {buckets.map((bucket, index) => {
        const barHeight = Math.max(1, bucket.value / max * height);
        return <rect key={bucket.key} x={step * (index + 0.5) - barWidth / 2} y={height - barHeight} width={barWidth} height={barHeight} rx="2" fill={color}>
          <title>{`${bucket.label} · ${bucket.displayValue}`}</title>
        </rect>;
      })}
    </svg>
    <details>
      <summary>View breakdown</summary>
      <div>{buckets.map(bucket => <div key={bucket.key}>
        <div className="font-semibold text-slate-700">{bucket.label}</div>
        <div className="mt-1">{bucket.displayValue}</div>
      </div>)}</div>
    </details>
  </div>;
}

function StatCard({
  title,
  value,
  tone,
  description,
  buckets,
  filterField,
  filterValue,
  otherFilters,
  bucketFormatter,
}: {
  title: string;
  value: string;
  tone: string;
  description: string;
  buckets: Bucket[];
  filterField: string;
  filterValue: TimeRange;
  otherFilters: Record<string, string>;
  bucketFormatter?: (value: number) => string;
}) {
  const chartBuckets: ChartBucket[] = buckets.map((bucket) => ({
    ...bucket,
    displayValue: bucketFormatter ? bucketFormatter(bucket.value) : bucket.value.toLocaleString(),
  }));

  return (
    <section className="card space-y-5">
      <div className="sb-stat-header">
        <p>{title}</p>
        <DashboardFilter label={`${title} range`} name={filterField} value={filterValue} keep={otherFilters} options={TIME_RANGE_OPTIONS} />
      </div>
      <p className="sb-stat-value">{value}</p>
      <p className="sr-only">{description}</p>
      <StatChart buckets={chartBuckets} color={tone} />
    </section>
  );
}

export default async function AdminDashboard(
  props: {
    searchParams?: Promise<Record<string, string | string[] | undefined>>;
  }
) {
  const timing = createPagePerformance('admin_dashboard');
  const searchParams = await props.searchParams;
  const currentAccess = await requireAdminSectionView('dashboard');
  timing.checkpoint('authentication');
  const supabase = await createClient();
  const centerScope = await getAssignedCenterIdsForAdmin({ current: currentAccess, supabase });
  timing.checkpoint('scope');
  const now = new Date();
  const queueSort = QUEUE_SORT.find(option => option.value === searchParams?.queueSort)?.value ?? 'oldest';

  const ordersRange = normalizeTimeRange(searchParams?.ordersRange);
  const revenueRange = normalizeTimeRange(searchParams?.revenueRange);
  const usersRange = normalizeTimeRange(searchParams?.usersRange);

  const ordersMetricQuery = scopeCenterRelatedQueryForAdmin(
    excludeSampleOrders(
      applyRangeToQuery(
        supabase.from('orders').select('created_at,center_id,subtotal_cents'),
        'created_at',
        ordersRange,
        now
      )
    ),
    'center_id',
    centerScope
  ).limit(ADMIN_QUERY_ROW_LIMIT);
  const sharesOrderMetricRange = ordersRange === revenueRange;
  const revenueMetricQuery = sharesOrderMetricRange
    ? Promise.resolve({ data: null as MetricRow[] | null, error: null })
    : scopeCenterRelatedQueryForAdmin(
      excludeSampleOrders(
        applyRangeToQuery(
          supabase.from('orders').select('created_at,center_id,subtotal_cents'),
          'created_at',
          revenueRange,
          now
        )
      ),
      'center_id',
      centerScope
    ).limit(ADMIN_QUERY_ROW_LIMIT);
  const usersMetricQuery = scopeCenterRelatedQueryForAdmin(
    applyRangeToQuery(supabase.from('profiles').select('created_at,center_id'), 'created_at', usersRange, now),
    'center_id',
    centerScope
  ).limit(ADMIN_QUERY_ROW_LIMIT);
  // Fulfillment includes samples, just like the Orders queue. Keep them
  // excluded from the commercial order and revenue charts above.
  const activeStatusCount = (status: string) => scopeCenterRelatedQueryForAdmin(
    supabase.from('orders').select('id', { head: true, count: 'exact' })
      .eq('status', status).is('archived_at', null),
    'center_id',
    centerScope
  );
  const shippedOrdersQuery = applyRangeToQuery(activeStatusCount('Shipped'), 'created_at', ordersRange, now);
  const queueQuery = () => scopeCenterRelatedQueryForAdmin(
    supabase.from('orders')
      .select('id,status,order_kind,created_at,center_id,subtotal_cents,shipping_name,shipping_company,shopify_email,profiles(email),centers(name),order_items(product_name_snapshot,products(name))')
      .is('archived_at', null),
    'center_id',
    centerScope
  );
  const workQueueQuery = queueQuery()
    .in('status', ['New', 'Processing'])
    .order(queueSort === 'value' ? 'subtotal_cents' : 'created_at', { ascending: queueSort === 'oldest' })
    .limit(PAGE_SIZE);
  const recentOrdersQuery = queueQuery().order('created_at', { ascending: false }).limit(PAGE_SIZE);

  timing.checkpoint('preparation');
  const [
    newOrders,
    { count: processingOrders },
    { count: shippedOrders },
    { data: workQueue },
    payrollStatus,
    { data: orderMetricRows },
    { data: revenueMetricRows },
    { data: userMetricRows },
  ] = await Promise.all([
    centerScope === null ? getCachedNewOrderCount() : activeStatusCount('New').then(result => result.count ?? 0),
    activeStatusCount('Processing'),
    shippedOrdersQuery,
    workQueueQuery,
    canViewAdminSection(currentAccess.access, 'payroll') ? getCachedPayrollStatus() : null,
    ordersMetricQuery,
    revenueMetricQuery,
    usersMetricQuery,
  ]);

  timing.checkpoint('main_data');
  const queueOrders = workQueue?.length ? workQueue : (await recentOrdersQuery).data ?? [];
  const effectiveRevenueMetricRows = sharesOrderMetricRange ? orderMetricRows : revenueMetricRows;
  const orderBuckets = buildBuckets((orderMetricRows ?? []) as MetricRow[], ordersRange, now, () => 1);
  const revenueBuckets = buildBuckets((effectiveRevenueMetricRows ?? []) as MetricRow[], revenueRange, now, (row) => row.subtotal_cents ?? 0);
  const userBuckets = buildBuckets((userMetricRows ?? []) as MetricRow[], usersRange, now, () => 1);

  const totalRevenueCents = ((effectiveRevenueMetricRows ?? []) as MetricRow[]).reduce((sum, row) => sum + (row.subtotal_cents ?? 0), 0);
  const metricRowsLimited = [orderMetricRows, effectiveRevenueMetricRows, userMetricRows].some(queryReachedAdminRowLimit);
  const activeOrderCount = (newOrders ?? 0) + (processingOrders ?? 0);

  const operationsLinks = [
    canViewAdminSection(currentAccess.access, 'inventory')
      ? { href: '/admin/inventory', label: 'Inventory health', copy: 'Review stock, shortages, and reserved product.' }
      : null,
    canViewAdminSection(currentAccess.access, 'receiving')
      ? { href: '/admin/receiving', label: 'Receive stock', copy: 'Record new coffee, supplies, and expenses.' }
      : null,
    canViewAdminSection(currentAccess.access, 'planning')
      ? { href: '/admin/planning', label: 'Plan production', copy: 'Turn order demand into the next production run.' }
      : null,
  ].filter((link): link is { href: string; label: string; copy: string } => Boolean(link));

  timing.checkpoint('calculations');
  const content = (
    <div className="sb-dashboard">
      {metricRowsLimited ? (
        <section className="rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-sm leading-6 text-amber-900" role="status">
          A dashboard chart reached the 1,000-row safety limit. Choose a shorter range for complete chart totals while database aggregate loaders are being introduced.
        </section>
      ) : null}
      <header className="sb-orders-heading">
        <div><h1 className="page-title">Today at Sobrew</h1><span>{formatAppDate(now, '', { weekday: 'long', month: 'short', day: 'numeric' })}</span></div>
        <TrackedLink event="admin_attention_opened" href="/admin/orders?status=Open" properties={{ target: 'order_queue' }} className="btn-primary">Open orders <ArrowRight /></TrackedLink>
      </header>
      <nav className="sb-metrics" aria-label="Order counts">
        <Link href="/admin/orders?status=New"><i /><strong>{newOrders ?? 0}</strong> New</Link>
        <Link href="/admin/orders?status=Processing"><i /><strong>{processingOrders ?? 0}</strong> Processing</Link>
        <Link href="/admin/orders?status=Open"><i /><strong>{activeOrderCount}</strong> Open</Link>
        <Link href="/admin/orders?status=Shipped"><Truck /><strong>{shippedOrders ?? 0}</strong> Shipped {TIME_RANGE_OPTIONS.find(option => option.value === ordersRange)?.label.toLowerCase()}</Link>
      </nav>
      <div className="sb-daily">
        <section className="sb-priority">
          <header>
            <h2>{workQueue?.length ? 'Priority queue' : 'Recent orders'}</h2>
            {workQueue?.length ? <DashboardFilter name="queueSort" label="Priority queue order" value={queueSort} options={QUEUE_SORT} keep={{ ordersRange, revenueRange, usersRange }} /> : null}
          </header>
          {queueOrders.length ? <div className="sb-priority-list">{queueOrders.map(order => {
            const product = order.order_items?.[0];
            return <TrackedLink key={order.id} href={`/admin/orders/${order.id}`} event="admin_attention_opened"
              properties={{ target: 'order_detail', status: order.status ?? 'unknown' }} className="sb-priority-row">
              <span>
                <strong>{order.centers?.name || order.shipping_company || order.shipping_name || 'Unknown customer'}</strong>
                <small>#{order.id.slice(0, 8).toUpperCase()} · {order.order_kind === 'prospecting_sample' ? 'Sample · ' : ''}{usd(order.subtotal_cents)}</small>
              </span>
              <time title={formatAppDateTime(order.created_at)}>{formatAppDate(order.created_at, 'Unknown', { day: 'numeric', month: 'short' })}</time>
              <OrderStatusBadge status={order.status} />
              <span>{order.status === 'Shipped' ? 'View' : order.status === 'Processing' ? 'Fulfill' : 'Review'} <ArrowRight /></span>
              <small className="sb-priority-info">{product?.products?.name || product?.product_name_snapshot || 'Unknown product'} · {order.shopify_email || order.profiles?.email || 'No login email on file'}</small>
            </TrackedLink>;
          })}</div> : <p className="sb-chart-empty">No open orders need attention.</p>}
          <Link className="sb-view-orders" href={workQueue?.length ? '/admin/orders?status=Open' : '/admin/orders'}>{workQueue?.length ? `View all ${activeOrderCount} open ${activeOrderCount === 1 ? 'order' : 'orders'}` : 'View all orders'} <ArrowRight /></Link>
        </section>
        {operationsLinks.length || payrollStatus?.weekly.needsApproval || payrollStatus?.monthlySalary.needsApproval ? <aside className="sb-operations">
          {payrollStatus?.weekly.needsApproval ? <Link className="sb-payroll-alert" href={payrollStatus.weekly.payrollHref}>
            <Clock3 /><strong>{payrollStatus.weekly.isOverdue ? 'Payroll overdue' : 'Payroll due today'}</strong><span>Review payroll <ArrowRight /></span>
            <small>{formatDateInputLabel(payrollStatus.weekly.weekStartInput)} to {formatDateInputLabel(payrollStatus.weekly.weekEndInput)} · {payrollStatus.weekly.openEntryCount} open shifts · {payrollStatus.weekly.unapprovedEntryCount} unapproved</small>
          </Link> : null}
          {payrollStatus?.monthlySalary.needsApproval ? <Link className="sb-payroll-alert" href={payrollStatus.monthlySalary.payrollHref}>
            <Clock3 /><strong>{payrollStatus.monthlySalary.isOverdue ? 'Salary payroll overdue' : 'Salary payroll due today'}</strong><span>Review salary payroll <ArrowRight /></span>
            <small>{formatDateInputLabel(payrollStatus.monthlySalary.periodStartInput)} to {formatDateInputLabel(payrollStatus.monthlySalary.periodEndInput)} · {payrollStatus.monthlySalary.dueEmployeeCount} awaiting approval · {usd(payrollStatus.monthlySalary.unpaidSalaryPayCents)} estimated</small>
          </Link> : null}
          {operationsLinks.length ? <h2>Operations</h2> : null}
          {operationsLinks.map(item => {
            const Icon = item.href === '/admin/inventory' ? Box : item.href === '/admin/receiving' ? PackagePlus : Factory;
            return <TrackedLink key={item.href} className="sb-operation" event="admin_attention_opened" href={item.href} properties={{ target: item.label.toLowerCase().replaceAll(' ', '_') }}>
              <Icon />{item.label}<span className="sr-only">{item.copy}</span><ChevronRight />
            </TrackedLink>;
          })}
        </aside> : null}
      </div>

      <section className="sb-dashboard-stats">
        <StatCard
          title="Orders"
          value={(orderMetricRows?.length ?? 0).toLocaleString()}
          tone="#204c34"
          description="Total orders placed in the selected time range."
          buckets={orderBuckets}
          filterField="ordersRange"
          filterValue={ordersRange}
          otherFilters={{ revenueRange, usersRange, queueSort }}
        />
        <StatCard
          title="Revenue"
          value={usd(totalRevenueCents)}
          tone="#bd8412"
          description="Gross order revenue captured across the selected time range."
          buckets={revenueBuckets}
          filterField="revenueRange"
          filterValue={revenueRange}
          otherFilters={{ ordersRange, usersRange, queueSort }}
          bucketFormatter={formatCompactCurrency}
        />
        <StatCard
          title="New Users"
          value={(userMetricRows?.length ?? 0).toLocaleString()}
          tone="#4b8296"
          description="New customer accounts created in the selected time range."
          buckets={userBuckets}
          filterField="usersRange"
          filterValue={usersRange}
          otherFilters={{ ordersRange, revenueRange, queueSort }}
        />
      </section>

    </div>
  );
  timing.checkpoint('jsx_build');
  const sample = timing.finish({ orders: queueOrders.length, items: queueOrders.reduce((sum, order) => sum + (order.order_items?.length ?? 0), 0) });
  return <>{sample ? <PagePerformanceMarker sample={sample} /> : null}{content}</>;
}
