import { Suspense } from 'react';
import { getCurrentAdminAccess } from '@/lib/admin-permissions';
import { canViewAdminSection } from '@/lib/admin-permission-definitions';
import { getCachedNewOrderCount } from '@/lib/admin-order-status';
import { getCachedPayrollStatus } from '@/lib/payroll-status';
import { createPagePerformance, pagePerformanceEnabled } from '@/lib/page-performance';
import { NavigationPerformanceObserver } from '@/components/page-performance';
import { AdminShell } from '@/components/admin-shell';
import '../staff.css';
import '../staff-orders.css';

async function loadNavigationBadge(kind: 'orders' | 'payroll') {
  const timing = createPagePerformance(`admin_${kind}_badge`);
  try {
    const count = kind === 'orders'
      ? await getCachedNewOrderCount()
      : (await getCachedPayrollStatus()).badgeCount;
    return count > 0 ? <span className="admin-nav-count">{count}</span> : null;
  } catch (error) {
    console.error(`[admin-layout] Unable to load ${kind} badge`, error);
    return null;
  } finally {
    timing.finish();
  }
}

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const timing = createPagePerformance('admin_layout');
  const current = await getCurrentAdminAccess();
  timing.checkpoint('authentication');
  const canSeeOrderAlerts = canViewAdminSection(current.access, 'orders')
    || canViewAdminSection(current.access, 'planning')
    || canViewAdminSection(current.access, 'production');
  // On a layout refresh, allow the workspace to commit while fresh counts stream in.
  const badgeKey = crypto.randomUUID();
  timing.finish();
  return (
    <AdminShell
      access={current.access}
      isOwner={current.isOwner}
      orderBadge={canSeeOrderAlerts ? <Suspense key={badgeKey} fallback={null}>{loadNavigationBadge('orders')}</Suspense> : null}
      payrollBadge={canViewAdminSection(current.access, 'payroll') ? <Suspense key={badgeKey} fallback={null}>{loadNavigationBadge('payroll')}</Suspense> : null}
    >
      {pagePerformanceEnabled() ? <NavigationPerformanceObserver /> : null}
      {children}
    </AdminShell>
  );
}
