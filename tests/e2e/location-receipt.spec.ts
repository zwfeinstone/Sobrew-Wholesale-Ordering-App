import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { buildCheckoutBrowserFixture } from '../support/checkout-browser-fixture';

let fixture: string;
test.beforeAll(async () => { fixture = await buildCheckoutBrowserFixture(); });

test.beforeEach(async ({ page }) => {
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://checkout.test' || route.request().method() !== 'GET') return route.abort('blockedbyclient');
    if (['/sobrew-product-default.png', '/sobrew-logo.png', '/sobrew-hills.svg'].includes(url.pathname)) {
      return route.fulfill({ path: 'public' + url.pathname });
    }
    return route.fulfill({ contentType: 'text/html', body: fixture });
  });
  await page.goto('https://checkout.test/portal?locations=17');
});

async function complete(page: Page, button: string) {
  await page.getByRole('button', { name: button, exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.checkoutFixture.calls.length)).toBe(1);
  const checkoutId = await page.evaluate(() => window.checkoutFixture.calls[0].submission_id);
  await page.evaluate(() => window.checkoutFixture.completeOrder?.());
  await expect(page).toHaveURL('https://checkout.test/portal/checkout/confirmation/' + checkoutId);
  await expect(page.locator('.portal-cart').first()).toContainText('Cart 0');
  await expect(page.getByRole('main').getByRole('status')).toContainText('no need to submit');
  await expect(page.getByRole('main').getByRole('link', { name: 'View my orders' })).toHaveAttribute('href', '/portal/orders');
  await expect(page.locator('button[type=submit]')).toHaveCount(0);
}

async function checkReceipt(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // The amount must stay together even when the subtotal label takes two lines.
  expect(await page.locator('.portal-receipt dd > strong').evaluate(el => el.getClientRects().length)).toBe(1);
  const audit = await new AxeBuilder({ page }).include('main').withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(audit.violations.filter(issue => ['serious', 'critical'].includes(issue.impact || ''))
    .map(issue => [issue.id, issue.nodes[0].target])).toEqual([]);
}

test('one saved confirmation shows 17 separate order links, exact totals and items, and a clear route to start over', async ({ page }, testInfo) => {
  await page.getByRole('button', { name: 'Use last orders' }).click();
  await page.getByRole('button', { name: /^Fill 17 carts/ }).click();
  await page.getByRole('link', { name: 'Review 17 orders' }).click();
  await complete(page, 'Place 17 orders');

  const receipt = page.getByRole('region', { name: '17 orders placed' });
  await expect(receipt.getByRole('heading', { level: 1 })).toHaveCount(1);
  await expect(receipt.locator('dl')).toContainText('Combined subtotal · 17 locations');
  await expect(receipt.locator('dl')).toContainText('$61,880.00');
  await expect(receipt).toContainText('for each billable order');
  await expect(receipt.getByRole('article')).toHaveCount(17);
  const links = receipt.getByRole('link', { name: /^Order #/ });
  await expect(links).toHaveCount(17);
  const ids = await links.evaluateAll(anchors => anchors.map(anchor => anchor.getAttribute('href')));
  expect(new Set(ids).size).toBe(17);
  expect(ids.every(url => url?.startsWith('/portal/orders/'))).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('grouped-receipt.png') });

  const last = receipt.getByRole('article', { name: 'Branch 17' });
  await expect(last.locator('address')).toContainText('17 Main Street');
  await expect(last.locator('summary')).toContainText('$5,880.00');
  await expect(last.getByRole('list')).toHaveCount(0);
  await last.locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(last.getByRole('listitem')).toHaveCount(7);
  await expect(last.getByText('17 × House blend')).toBeVisible();
  await expect(last.getByText('23 × Breakfast blend')).toBeVisible();
  await checkReceipt(page);
  await page.screenshot({ path: testInfo.outputPath('grouped-receipt-detail.png') });

  await page.reload();
  await expect(receipt.getByRole('article')).toHaveCount(17);
  expect(await page.evaluate(() => sessionStorage.getItem('checkout-fixture-accepted-posts'))).toBe('1');
  await receipt.getByRole('link', { name: 'Back to Restock' }).click();
  await expect(page.locator('.lr-review')).toContainText('0 of 17 locations');
  await page.getByRole('button', { name: 'Add Espresso to Downtown' }).click();
  await expect(page.locator('.lr-review')).toContainText('1 of 17 locations');
  await page.goBack();
  await expect(receipt.getByRole('article')).toHaveCount(17);
  await expect(page.locator('.portal-cart').first()).toContainText('Cart 1');
});

test('a single recurring delivery confirms its schedule, products and exact delivery instructions', async ({ page }, testInfo) => {
  await page.getByRole('button', { name: 'Add Espresso to Downtown' }).click();
  await page.getByRole('link', { name: 'Review 1 order' }).click();
  const instructions = 'Call on arrival. Leave at <front desk>.\n' + 'A'.repeat(120);
  await page.getByLabel('Delivery notes for Downtown').fill(instructions);
  await page.getByRole('checkbox', { name: 'Repeat this order' }).check();
  await complete(page, 'Place order');
  const receipt = page.getByRole('region', { name: 'Order placed' });
  await expect(receipt.getByRole('link', { name: 'Every 2 weeks' })).toHaveAttribute('href', '/portal/recurring-orders');
  await expect(receipt.getByRole('article', { name: 'Downtown' })).toHaveCount(1);
  await expect(receipt.getByText('1 × Espresso')).toBeVisible();
  await expect(receipt.getByRole('article')).toContainText(instructions);
  await checkReceipt(page);
  await page.screenshot({ path: testInfo.outputPath('recurring-receipt.png'), fullPage: true });
});
