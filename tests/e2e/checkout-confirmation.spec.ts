import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { buildCheckoutBrowserFixture } from '../support/checkout-browser-fixture';

let fixture: string;
// No application server: PLAYWRIGHT_BASE_URL=https://checkout.test disables it.
// All requests are intercepted; the form fixture prevents every native POST.
test.beforeAll(async () => { fixture = await buildCheckoutBrowserFixture(); });

async function openFixture(page: Page, path = '/portal/checkout') {
  await page.route('**/*', (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (['/sobrew-product-default.png', '/sobrew-logo.png', '/sobrew-hills.svg'].includes(pathname)) {
      return route.fulfill({ path: 'public' + pathname });
    }
    if (new URL(route.request().url()).origin === 'https://checkout.test' && route.request().method() === 'GET') {
      return route.fulfill({ status: 200, contentType: 'text/html', body: fixture });
    }
    return route.abort('blockedbyclient');
  });
  await page.goto('https://checkout.test' + path);
  if (path === '/portal') return;
  await expect(page.getByRole('heading', { name: 'Review order', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Place order', exact: true })).toBeEnabled();
}

async function completeOrder(page: Page) {
  await page.getByRole('button', { name: 'Place order', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.checkoutFixture.calls.length)).toBe(1);
  const submissionId = await page.evaluate(() => window.checkoutFixture.calls[0].submission_id);
  await page.evaluate(() => window.checkoutFixture.completeOrder?.());
  await expect(page.getByRole('heading', { name: 'Order placed', exact: true })).toBeVisible();
  return submissionId;
}

test('locks submission immediately and gives clear progress during a slow confirmation', async ({ page }) => {
  await openFixture(page);
  await page.getByRole('button', { name: 'Place order', exact: true }).dblclick();
  await expect(page.getByRole('button', { name: 'Placing order...', exact: true })).toBeDisabled();
  await expect(page.getByRole('status')).toContainText('Sending your order');
  await expect(page.getByRole('button', { name: 'Placing order...', exact: true })).toHaveAttribute('aria-busy', 'true');
  await page.locator('form').evaluate((form) => {
    (form as HTMLFormElement).requestSubmit();
    (form as HTMLFormElement).requestSubmit();
  });
  expect(await page.evaluate(() => window.checkoutFixture.calls.length)).toBe(1);
  expect(await page.evaluate(() => window.checkoutFixture.readSubmission()?.status)).toBe('submitted');
});

test('reuses the submission identity after reload instead of creating a second order intent', async ({ page }) => {
  await openFixture(page);
  await page.getByRole('button', { name: 'Place order', exact: true }).click();
  const firstSubmissionId = await page.evaluate(() => window.checkoutFixture.calls[0].submission_id);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Place order', exact: true })).toBeEnabled();
  await expect(page.locator('input[name="submission_id"]')).toHaveValue(firstSubmissionId);
  await page.getByRole('button', { name: 'Place order', exact: true }).click();
  expect(await page.evaluate(() => window.checkoutFixture.calls[0].submission_id)).toBe(firstSubmissionId);
});

test('clears only the confirmed customer draft and keeps its receipt across reloads', async ({ page }) => {
  await openFixture(page);
  const submissionId = await completeOrder(page);
  await expect.poll(() => page.evaluate(() => window.checkoutFixture.readCart())).toEqual([]);
  expect(await page.evaluate(() => window.checkoutFixture.readSubmission())).toMatchObject({ submissionId, status: 'completed', orderId: '4a13baf3-1111-4111-8111-111111111111' });
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem(window.checkoutFixture.otherCartStorageKey) || '[]'))).toEqual([expect.objectContaining({ qty: 2 })]);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Order placed', exact: true })).toBeVisible();
  await expect(page.getByRole('status')).toContainText('no need to submit it again');
  await expect(page.getByRole('button', { name: /reorder/i })).toHaveCount(0);
  expect(await page.evaluate(() => window.checkoutFixture.readCart())).toEqual([]);
});

test('an older receipt cannot erase a newer cart with the same products and quantities', async ({ page }) => {
  await openFixture(page);
  const confirmedSubmissionId = await completeOrder(page);
  await expect.poll(() => page.evaluate(() => window.checkoutFixture.readCart())).toEqual([]);
  await page.evaluate(() => window.checkoutFixture.setCartQuantity(4));
  const newerSubmission = await page.evaluate(() => window.checkoutFixture.readSubmission());
  expect(newerSubmission?.submissionId).not.toBe(confirmedSubmissionId);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Order placed', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.checkoutFixture.readCart())).toEqual([expect.objectContaining({ qty: 4 })]);
  expect(await page.evaluate(() => window.checkoutFixture.readSubmission())).toEqual(newerSubmission);
});

test('renders responsive checkout and confirmation without serious accessibility violations', async ({ page }, testInfo) => {
  await openFixture(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const checkoutAudit = await new AxeBuilder({ page }).include('main').withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(checkoutAudit.violations.filter((issue) => issue.impact === 'serious' || issue.impact === 'critical')).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('checkout.png'), fullPage: true });

  await completeOrder(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  await expect(page.getByRole('link', { name: 'View my orders', exact: true })).toBeVisible();
  const confirmationAudit = await new AxeBuilder({ page }).include('main').withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(confirmationAudit.violations.filter((issue) => issue.impact === 'serious' || issue.impact === 'critical')).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('confirmation.png'), fullPage: true });
});

test('keeps the order confirmed when only recurring setup needs attention', async ({ page }) => {
  await openFixture(page);
  await completeOrder(page);
  await page.goto(`${page.url()}&recurring=error`);
  await expect(page.getByRole('heading', { name: 'Order placed', exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('Only the recurring schedule could not be saved. Please do not place this order again.');
  await expect(page.getByRole('link', { name: 'Review recurring orders', exact: true })).toHaveAttribute('href', '/portal/recurring-orders');
});

test('supports typed quantities and clear/undo on the same screen without posting on Enter', async ({ page }) => {
  await openFixture(page);
  await page.goto('https://checkout.test/portal/cart');
  const quantity = page.getByRole('spinbutton', { name: /^Quantity for / });
  await quantity.fill('12');
  await quantity.press('Enter');
  await expect(page.locator('.review-line-total')).toHaveText('$480.00');
  expect(await page.evaluate(() => window.checkoutFixture.calls.length)).toBe(0);
  await quantity.fill('9');
  await quantity.press('Escape');
  await expect(quantity).toHaveValue('12');
  await page.getByRole('button', { name: 'Clear cart' }).click();
  await expect(page.getByRole('button', { name: 'Place order' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(quantity).toHaveValue('12');
  await page.getByRole('button', { name: 'Place order' }).click();
  const posted = await page.evaluate(() => window.checkoutFixture.calls);
  expect(posted).toHaveLength(1);
  expect(JSON.parse(posted[0].cart_json)).toMatchObject([{ qty: 12 }]);
});

test('restores order notes and the chosen interval on checkout retry', async ({ page }) => {
  await openFixture(page);
  const notes = page.getByRole('textbox', { name: /Order notes/i });
  await notes.fill('Side entrance');
  await page.getByRole('checkbox', { name: 'Make this order recurring' }).check();
  const interval = page.getByRole('combobox', { name: 'Repeat this order' });
  await interval.selectOption('3_weeks');
  await page.getByRole('button', { name: 'Place order' }).click();
  const first = await page.evaluate(() => window.checkoutFixture.calls[0]);
  expect(first).toMatchObject({ is_recurring: 'on', recurring_frequency: '3_weeks', notes: 'Side entrance' });
  await page.goto('https://checkout.test/portal/checkout?toast=checkout_error');
  await expect(interval).toHaveValue('3_weeks');
  await expect(notes).toHaveValue('Side entrance');
  await expect(page.locator('input[name="submission_id"]')).toHaveValue(first.submission_id);
  await completeOrder(page);
  await expect(page.getByText('Your recurring schedule is set.')).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem(window.checkoutFixture.cartStorageKey + ':review'))).toBeNull();
});

test('mobile menu exposes all destinations and returns focus on Escape', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await openFixture(page);
  const menuButton = page.getByRole('button', { name: /Menu for/ });
  await menuButton.click();
  const menu = page.getByRole('navigation', { name: 'Portal menu' });
  for (const href of ['/portal', '/portal/cart', '/portal/orders', '/portal/recurring-orders', '/portal/settings']) {
    await expect(menu.locator(`a[href="${href}"]`)).toBeVisible();
  }
  await expect(menu.getByRole('button', { name: 'Log out' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(menuButton).toBeFocused();
});

test('restock, search and review without an intermediate checkout page', async ({ page }, testInfo) => {
  await openFixture(page, '/portal');
  await expect(page.getByRole('heading', { name: 'Restock', exact: true })).toBeVisible();
  const search = page.getByLabel('Search products');
  await search.fill('Phenomenon');
  await expect(page.locator('article')).toHaveCount(1);
  await page.getByRole('button', { name: 'Clear product search' }).click();
  await page.getByLabel('Product category').selectOption('whole_bean');
  await expect(page.locator('article')).toHaveCount(4);
  await expect(page.getByRole('spinbutton', { name: 'Quantity for Broad Highway' })).toHaveValue('2');
  await page.screenshot({ path: testInfo.outputPath('restock.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Reorder', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Replace & review' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Merge & review' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: /Review order/ }).click();
  await expect(page).toHaveURL(/\/portal\/cart$/);
  await expect(page.getByRole('button', { name: 'Place order' })).toBeEnabled();
  await expect(page.locator('.review-line-total')).toHaveText(['$84.00', '$48.00']);
  await page.getByRole('textbox', { name: /Order notes/ }).fill('Use the side entrance.');
  await page.evaluate(() => {
    (document.activeElement as HTMLElement)?.blur();
    window.scrollTo(0, 0);
  });
  await page.screenshot({ path: testInfo.outputPath('review.png'), fullPage: true });
  expect(await page.evaluate(() => window.checkoutFixture.calls.length)).toBe(0);
  await completeOrder(page);
  await expect(page.locator('.portal-receipt')).toContainText('$132.00');
  await page.screenshot({ path: testInfo.outputPath('receipt.png'), fullPage: true });
});
