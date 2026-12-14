import { createElement, type ReactNode } from 'react';
import { renderToReadableStream } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { normalizeAccessMap, ownerAccessMap } from '@/lib/admin-permission-definitions';
import AdminLayout from '@/app/admin/layout';

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  orders: vi.fn(),
  payroll: vi.fn(),
}));
vi.mock('@/lib/admin-permissions', () => ({ getCurrentAdminAccess: mocks.access }));
vi.mock('@/lib/admin-order-status', () => ({ getCachedNewOrderCount: mocks.orders }));
vi.mock('@/lib/payroll-status', () => ({ getCachedPayrollStatus: mocks.payroll }));
vi.mock('@/components/admin-shell', () => ({
  AdminShell: ({ orderBadge, payrollBadge, children }: { orderBadge?: ReactNode; payrollBadge?: ReactNode; children: ReactNode }) => (
    createElement('div', null, createElement('aside', null, orderBadge, payrollBadge), createElement('main', null, children))
  ),
}));

beforeEach(() => { vi.clearAllMocks(); });

it('streams the workspace before either authorized sidebar count finishes', async () => {
  let finishOrders!: (count: number) => void;
  let finishPayroll!: (status: { badgeCount: number }) => void;
  const orders = new Promise<number>((resolve) => { finishOrders = resolve; });
  const payroll = new Promise<{ badgeCount: number }>((resolve) => { finishPayroll = resolve; });
  mocks.access.mockResolvedValue({ isOwner: true, access: ownerAccessMap() });
  mocks.orders.mockReturnValue(orders);
  mocks.payroll.mockReturnValue(payroll);
  try {
    const layout = await AdminLayout({ children: 'Workspace ready' });
    const stream = await renderToReadableStream(createElement('html', null, createElement('body', null, layout)));
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    const shell = decoder.decode((await reader.read()).value);
    expect(shell).toContain('Workspace ready');
    expect(shell).not.toContain('class="admin-nav-count"');

    finishOrders(2);
    expect(decoder.decode((await reader.read()).value)).toContain('<span class="admin-nav-count">2</span>');
    finishPayroll({ badgeCount: 3 });
    expect(decoder.decode((await reader.read()).value)).toContain('<span class="admin-nav-count">3</span>');
  } finally {
    finishOrders(2);
    finishPayroll({ badgeCount: 3 });
  }
});

it.each([
  ['planning', 1, 0],
  ['production', 1, 0],
  ['orders', 1, 0],
  ['payroll', 0, 1],
  ['products', 0, 0],
] as const)('only loads counts visible to a %s viewer and hides zero counts', async (section, orderCalls, payrollCalls) => {
  mocks.access.mockResolvedValue({ isOwner: false, access: normalizeAccessMap({ [section]: { canView: true } }) });
  mocks.orders.mockResolvedValue(0);
  mocks.payroll.mockResolvedValue({ badgeCount: 0 });
  const stream = await renderToReadableStream(await AdminLayout({ children: 'Workspace ready' }));
  await stream.allReady;
  const html = await new Response(stream).text();
  expect(html).toContain('Workspace ready');
  expect(html).not.toContain('class="admin-nav-count"');
  expect(mocks.orders).toHaveBeenCalledTimes(orderCalls);
  expect(mocks.payroll).toHaveBeenCalledTimes(payrollCalls);
});
