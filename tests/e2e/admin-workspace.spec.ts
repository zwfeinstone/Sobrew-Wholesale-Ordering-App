import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { buildAdminWorkspaceBrowserFixture } from '../support/admin-workspace-browser-fixture';

const origin = 'https://staff-workspace.test';
let fixture: string;
test.beforeAll(async () => { fixture = await buildAdminWorkspaceBrowserFixture(); });

async function openFixture(page: Page, path: string) {
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin || request.method() !== 'GET') return route.abort('blockedbyclient');
    if (request.resourceType() === 'document' && (url.pathname === '/admin' || url.pathname.startsWith('/admin/'))) {
      return route.fulfill({ status: 200, contentType: 'text/html', body: fixture });
    }
    if (['/sobrew-road.svg', '/sobrew-logo.png', '/sobrew-product-default.png'].includes(url.pathname)) {
      return route.fulfill({ path: resolve(process.cwd(), 'public', url.pathname.slice(1)) });
    }
    if (url.pathname === '/api/admin/report-preload') return route.fulfill({ status: 204 });
    return route.abort('blockedbyclient');
  });
  await page.goto(origin + path);
}

async function openWorkspace(page: Page, query = '') {
  await openFixture(page, '/admin/orders' + query);
  await expect(page.getByRole('heading', { level: 1, name: 'Orders' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Orders' })).toHaveAttribute('aria-busy', 'false');
}

async function expectNoOverflow(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

async function auditView(page: Page, view: string) {
  const audit = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const findings = audit.violations.filter(issue => issue.impact === 'critical' || issue.impact === 'serious')
    .map(issue => ({ id: issue.id, nodes: issue.nodes.map(node => [node.target, node.failureSummary]) }));
  expect.soft(findings, view + ' accessibility').toEqual([]);
}

test('opens an order preview, goes to fulfillment and restores the filtered list', async ({ page }, testInfo) => {
  await openWorkspace(page);
  const singlePane = page.viewportSize()!.width < 1150;
  const preview = page.getByRole('complementary', { name: 'Order preview' });
  const harbor = page.getByRole('button', { name: /^Preview Harbor House order/ });
  await expect(harbor).toBeVisible();
  if (singlePane) await expect(preview).toBeHidden();
  else await expect(preview.getByRole('heading', { name: 'Lakeview Recovery' })).toBeVisible();
  await expectNoOverflow(page);
  await page.screenshot({ path: testInfo.outputPath('staff-orders.png'), fullPage: true });
  await auditView(page, 'Order queue');
  await harbor.click();
  await expect(preview.getByRole('heading', { name: 'Harbor House' })).toBeVisible();
  await expect(preview).toContainText('Call the front desk on arrival.');
  await expect(preview).toContainText('1200 Lakeview Drive');
  await expect(preview).toContainText('$287.00');
  await expectNoOverflow(page);
  await page.screenshot({ path: testInfo.outputPath('staff-order-preview.png') });
  await auditView(page, 'Order preview');
  await preview.locator(singlePane ? '.sb-preview-back' : '.sb-preview-close').click();
  await expect(preview).toBeHidden();
  await expect(harbor).toBeFocused();

  const search = page.getByRole('searchbox', { name: 'Search orders' });
  await search.fill('Harbor');
  await expect(page.getByRole('button', { name: /^Preview / })).toHaveCount(1);
  await harbor.click();
  await preview.getByRole('link', { name: 'Open fulfillment' }).click();
  await expect(page).toHaveURL(origin + '/admin/orders/aa8092f5');
  await page.getByRole('link', { name: 'Back to orders' }).click();
  await expect(search).toHaveValue('Harbor');
  await expect(harbor).toBeVisible();
});

test('filters the full queue, pages through orders and clears filters', async ({ page }, testInfo) => {
  await openWorkspace(page);
  const queue = page.locator('#order-queue');
  const buttons = queue.getByRole('button', { name: /^Preview / });
  await expect(buttons).toHaveCount(6);
  await queue.getByRole('button', { name: 'Next orders' }).click();
  await expect(buttons).toHaveCount(2);
  await expect(queue.getByRole('button', { name: /^Preview Elmwood Community/ })).toBeVisible();
  await queue.getByRole('tab', { name: /^Processing/ }).click();
  await expect(queue.getByRole('button', { name: /^Preview Meadow Center/ })).toBeVisible();
  const toggle = queue.getByRole('button', { name: 'Order filters' });
  if (await toggle.isVisible()) await toggle.click();
  await queue.getByRole('checkbox', { name: 'Notes only' }).check();
  await expect(buttons).toHaveCount(1);
  await expect(buttons).toHaveAccessibleName(/^Preview Harbor House/);
  await queue.getByRole('combobox', { name: 'Order type' }).selectOption('sample');
  await expect(queue.getByRole('heading', { name: 'No orders match this view' })).toBeVisible();
  await queue.getByRole('checkbox', { name: 'Notes only' }).uncheck();
  await expect(buttons).toHaveAccessibleName(/^Preview Meadow Center/);
  await expectNoOverflow(page);
  await page.screenshot({ path: testInfo.outputPath('staff-filters.png') });
  await queue.getByRole('button', { name: 'Clear filters' }).click();
  await expect(buttons).toHaveCount(6);
  await queue.getByRole('searchbox', { name: 'Search orders' }).fill('#2107');
  await expect(buttons).toHaveCount(1);
  await expect(buttons).toHaveAccessibleName(/^Preview Oak Street Coffee/);
});

test('requires explicit opt-in to select orders on other pages', async ({ page }) => {
  await openWorkspace(page);
  const selected = page.locator('.order-bulk-bar');
  await page.getByRole('checkbox', { name: 'Select archivable orders on this page' }).check();
  await expect(selected.getByRole('status')).toHaveText('3 selected');
  await expect(selected.locator('input[name="order_id"]')).toHaveCount(3);
  await selected.getByRole('button', { name: 'Select all 4 eligible orders across pages' }).click();
  await expect(selected.getByRole('status')).toHaveText('4 selected · 1 on other pages');
  await expect(selected.locator('input[name="order_id"]')).toHaveCount(4);
  await expectNoOverflow(page);
  await selected.getByRole('button', { name: 'Clear selection' }).click();
  await expect(selected).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: /Select Harbor House/ })).not.toBeChecked();
});

test('searches all customer pages, filters inactive accounts and respects read-only access', async ({ page }, testInfo) => {
  await openFixture(page, '/admin/users');
  const directory = page.getByRole('region', { name: 'Customer directory' });
  const search = directory.getByRole('searchbox');
  await expect(directory.getByRole('status')).toHaveText('8 customers');
  await expect(page.getByRole('link', { name: 'Add customer' })).toHaveAttribute('href', '/admin/users/new');
  await expectNoOverflow(page);
  await page.screenshot({ path: testInfo.outputPath('staff-customers.png'), fullPage: true });
  await auditView(page, 'Customer directory');
  await search.fill('prairie');
  await expect(directory.getByRole('status')).toHaveText('1 customer');
  await expect(directory.getByRole('link')).toContainText('1 of 1 logins active');
  await directory.getByRole('combobox').selectOption('inactive');
  await expect(directory.getByText('No customers match these filters.')).toBeVisible();
  await search.fill('');
  await expect(directory.getByRole('link')).toHaveAttribute('href', '/admin/users/center-fb52312d');
  await directory.getByRole('button', { name: 'Clear filters' }).click();
  await expect(directory.getByRole('link')).toHaveCount(8);
  await page.goto(origin + '/admin/users?readOnly=1');
  await expect(directory.getByRole('status')).toHaveText('8 customers');
  await expect(page.getByRole('link', { name: 'Add customer' })).toHaveCount(0);
});

test('a sales rep opens Add customer and can recover if the catalog stalls', async ({ page }) => {
  await page.addInitScript(() => {
    if (location.pathname === '/admin/users') {
      sessionStorage.setItem('staffFixtureRole', 'sales');
      sessionStorage.setItem('staffFixtureCatalogStall', 'true');
    }
  });
  await openFixture(page, '/admin/users');
  await expect(page.locator('.admin-shell')).toHaveAttribute('data-admin-can-write', 'false');
  const request = page.waitForRequest((request) => request.isNavigationRequest() && request.url() === origin + '/admin/users/new');
  await page.getByRole('link', { name: 'Add customer' }).click();
  await request;
  await expect(page.getByRole('heading', { name: 'Create center wizard' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Loading the product catalog' })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('Could not load the product catalog', { timeout: 9_000 });
  await expect(page.getByRole('link', { name: 'Back to Customers' })).toHaveAttribute('href', '/admin/users');
  await page.getByRole('link', { name: 'Reload setup form' }).click();
  await expect(page.getByRole('heading', { name: 'Step 1: Create center + first login' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'First login email' })).toBeEditable();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('a stale read-only workspace cannot disable the sales Add customer link', async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem('staffFixtureRole', 'sales'));
  await openFixture(page, '/admin/users?staleFromOrders=1');
  const addCustomer = page.getByRole('link', { name: 'Add customer' });
  await expect(addCustomer).toBeEnabled({ timeout: 2_000 });
  await addCustomer.click();
  await expect(page.getByRole('heading', { name: 'Step 1: Create center + first login' })).toBeVisible();
});

test('a read-only customer user cannot load the setup form from a direct link', async ({ page }) => {
  await openFixture(page, '/admin/users/new?readOnly=1');
  await expect(page.getByRole('alert')).toContainText('You do not have permission to create customers.');
  await expect(page.getByRole('textbox', { name: 'First login email' })).toHaveCount(0);
});

test('navigates the staff menu and opens the page finder with Control+K', async ({ page }, testInfo) => {
  await openWorkspace(page);
  const mobile = page.viewportSize()!.width < 768;
  const nav = page.getByRole('navigation', { name: 'Admin navigation' });
  const menu = page.getByRole('button', { name: 'Open navigation' });
  if (mobile) await menu.click();
  await expect(nav).toBeVisible();
  await expect(nav.getByRole('link', { name: /^Orders/ })).toHaveAttribute('aria-current', 'page');
  await expect(nav.locator('details:not([open])')).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'Canceled Recurring Orders' })).toBeVisible();
  const history = nav.getByText('Order history & tools', { exact: true });
  const trash = nav.getByRole('link', { name: 'Recently deleted' });
  await expect(trash).toHaveAttribute('href', '/admin/orders/trash');
  await history.click();
  await expect(trash).toBeHidden();
  await history.click();
  await expect(trash).toBeVisible();
  const finance = nav.getByText('Finance', { exact: true });
  const accounting = nav.getByRole('link', { name: 'Accounting' });
  await expect(accounting).toBeVisible();
  await finance.click();
  await expect(accounting).toBeHidden();
  await finance.click();
  await expect(accounting).toBeVisible();
  if (mobile) {
    await page.screenshot({ path: testInfo.outputPath('staff-navigation.png') });
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();
  }
  await page.keyboard.press('Control+k');
  const finder = page.getByRole('dialog', { name: 'Find a page' });
  const search = finder.getByRole('searchbox', { name: 'Search pages' });
  await expect(search).toBeFocused();
  await search.fill('orders');
  await expect(finder.getByRole('link', { name: /^Recurring Orders/ })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('staff-page-finder.png') });
  await auditView(page, 'Page finder');
  await search.fill('centers');
  const customers = finder.getByRole('link', { name: /Customers/ });
  await expect(customers).toHaveAttribute('href', '/admin/users');
  await search.press('ArrowDown');
  await expect(customers).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(origin + '/admin/users');
  await expect(page.getByRole('heading', { name: 'Customers' })).toBeVisible();
});

test('keeps restricted destinations and order mutations out of a read-only workspace', async ({ page }) => {
  await openWorkspace(page, '?readOnly=1');
  await expect(page.locator('a[href="/admin/orders/trash"], a[href="/admin/payroll"]')).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: /^Select / })).toHaveCount(0);
  await page.getByRole('button', { name: /^Preview Lakeview Recovery/ }).click();
  const preview = page.getByRole('complementary', { name: 'Order preview' });
  await expect(preview.getByRole('link', { name: 'View order' })).toBeVisible();
  await expect(preview.locator('.workspace-menu')).toHaveCount(0);
  await page.keyboard.press('Control+k');
  const finder = page.getByRole('dialog', { name: 'Find a page' });
  await finder.getByRole('searchbox', { name: 'Search pages' }).fill('payroll');
  await expect(finder.getByRole('status')).toContainText('No matching pages');
});

test('sorts the dashboard queue, changes the reporting period and follows the open orders link', async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date('2026-12-14T16:00:00Z'));
  await openFixture(page, '/admin');
  await expect(page.getByRole('heading', { name: 'Today at Sobrew' })).toBeVisible();
  const firstOrder = page.locator('.sb-priority-row').first();
  await expect(firstOrder).toContainText('Elmwood Community');
  await expect(page.getByRole('link', { name: /Inventory health/ })).toHaveAttribute('href', '/admin/inventory');
  await expectNoOverflow(page);
  await page.screenshot({ path: testInfo.outputPath('staff-dashboard.png'), fullPage: true });
  await auditView(page, 'Staff dashboard');

  const sort = page.getByRole('combobox', { name: 'Priority queue order' });
  await sort.selectOption('value');
  await expect(page).toHaveURL(/queueSort=value/);
  await expect(firstOrder).toContainText('Harbor House');
  const range = page.getByRole('combobox', { name: 'Orders range' });
  await range.selectOption('week');
  await expect(page).toHaveURL(/ordersRange=week/);
  await expect(sort).toHaveValue('value');
  const card = page.locator('.sb-dashboard-stats section').filter({ has: range });
  await expect(card.locator('.sb-stat-value')).toHaveText('2');
  await card.getByText('View breakdown').click();
  await expect(card.getByText('Mon', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Open orders', exact: true }).click();
  await expect(page).toHaveURL(origin + '/admin/orders?status=Open');
  await expect(page.getByText(/Showing open orders/)).toBeVisible();
});

test('reviews fulfillment, checks carrier validation and captures a valid draft without writing', async ({ page }, testInfo) => {
  await openFixture(page, '/admin/orders/aa8092f5');
  await expect(page.getByRole('heading', { name: 'Harbor House' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Order status' })).toHaveValue('Processing');
  await expect(page.locator('.sb-detail-products')).toContainText('$287.00');
  await expect(page.locator('#delivery-address')).toContainText('Call the front desk on arrival.');
  await expectNoOverflow(page);
  await page.screenshot({ path: testInfo.outputPath('staff-fulfillment.png'), fullPage: true });
  await auditView(page, 'Order fulfillment');

  await page.getByText('Edit address', { exact: true }).click();
  await page.getByRole('combobox', { name: /Saved location/ }).selectOption('main');
  await expect(page.getByRole('textbox', { name: 'Street address' })).toHaveValue('1200 Lakeview Drive');
  await page.getByText('Edit address', { exact: true }).click();
  await page.locator('#activity > summary').click();
  await expect(page.getByText('Order received', { exact: true })).toBeVisible();
  const ship = page.getByRole('button', { name: 'Mark shipped' });
  const cost = page.getByRole('spinbutton', { name: /Shipping cost/ });
  await cost.fill('18.50');
  let alert = '';
  page.once('dialog', async dialog => { alert = dialog.message(); await dialog.dismiss(); });
  await ship.click();
  expect(alert).toContain('tracking number');
  expect(await page.evaluate(() => window.staffFixtureSubmissions)).toEqual([]);
  await page.getByRole('textbox', { name: 'Tracking number 1' }).fill('TEST-TRACKING-1');
  await page.getByRole('button', { name: 'Add tracking number' }).click();
  await page.getByRole('textbox', { name: 'Tracking number 2' }).fill('TEST-TRACKING-2');
  await page.getByRole('button', { name: 'Remove tracking number 2' }).click();
  await page.getByRole('combobox', { name: 'Box size, row 1' }).selectOption('large');
  await page.getByRole('button', { name: 'Increase box quantity, row 1' }).click();
  await expect(page.getByRole('spinbutton', { name: 'Total quantity, row 1' })).toHaveValue('1');
  await page.getByRole('button', { name: 'Add box size' }).click();
  await page.getByRole('button', { name: 'Remove box, row 2' }).click();
  await page.locator('.sb-fees > summary').click();
  await expect(page.getByText(/Processing fee/)).toBeVisible();
  await expectNoOverflow(page);
  await page.screenshot({ path: testInfo.outputPath('staff-fulfillment-review.png'), fullPage: true });
  await ship.click();
  const drafts = await page.evaluate(() => window.staffFixtureSubmissions);
  expect(drafts).toHaveLength(1);
  expect(Object.fromEntries(drafts[0])).toMatchObject({
    id: 'aa8092f5', fulfillment_method: 'carrier', shipping_cost: '18.50', tracking_numbers: 'TEST-TRACKING-1',
    box_inventory_item_id: 'large', box_quantity: '1',
  });
  await page.getByRole('radio', { name: /Local delivery/ }).check();
  await expect(page.getByRole('textbox', { name: 'Tracking number 1' })).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: /Confirm \$0 shipping/ })).toBeVisible();
  await expect(cost).toHaveAttribute('min', '0');
});
