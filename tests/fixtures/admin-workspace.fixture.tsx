import { createRoot } from 'react-dom/client';
import UsersPage from '@/app/admin/users/page';
import NewCustomerPage from '@/app/admin/users/new/page';
import AdminDashboard from '@/app/admin/page';
import AdminOrdersPage from '@/app/admin/orders/page';
import AdminOrderDetail from '@/app/admin/orders/[id]/page';
import { AdminShell } from '@/components/admin-shell';
import { requireAdminSectionView } from './admin-workspace-data';
import '@/app/globals.css';
import '@/app/workspace.css';
import '@/app/brand.css';
import '@/app/staff.css';
import '@/app/staff-orders.css';

declare global {
  interface Window { staffFixtureSubmissions: [string, string][][] }
}
// Permit native GET filters. Capture other forms after browser validation,
// before React can run any server action.
window.staffFixtureSubmissions = [];
document.addEventListener('submit', event => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || form.matches('.sb-dashboard-filter')) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  window.staffFixtureSubmissions.push(Array.from(new FormData(form), ([key, value]) => [key, String(value)]));
}, true);

async function renderFixture() {
  const { access, isOwner } = await requireAdminSectionView();
  const searchParams = Promise.resolve(Object.fromEntries(new URLSearchParams(location.search)));
  const content = location.pathname === '/admin'
    ? await AdminDashboard({ searchParams })
    : location.pathname === '/admin/orders'
      ? await AdminOrdersPage({ searchParams })
      : location.pathname.startsWith('/admin/orders/')
        ? await AdminOrderDetail({ params: Promise.resolve({ id: location.pathname.split('/').at(-1)! }), searchParams })
        : location.pathname === '/admin/users/new'
          ? await NewCustomerPage({ searchParams })
          : await UsersPage();
  createRoot(document.getElementById('fixture-root')!).render(
    <AdminShell access={access} isOwner={isOwner} orderBadge={<span className="admin-nav-count">4</span>}>
      {content}
    </AdminShell>
  );
}

void renderFixture();
