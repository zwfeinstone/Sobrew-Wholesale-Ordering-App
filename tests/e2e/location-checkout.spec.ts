import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { buildCheckoutBrowserFixture } from '../support/checkout-browser-fixture';

let fixture: string;
test.beforeAll(async () => { fixture = await buildCheckoutBrowserFixture(); });

async function open(page: Page, query = 'locations=17') {
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (['/sobrew-product-default.png', '/sobrew-logo.png', '/sobrew-hills.svg'].includes(url.pathname)) {
      return route.fulfill({ path: 'public' + url.pathname });
    }
    if (url.origin === 'https://checkout.test' && route.request().method() === 'GET') {
      return route.fulfill({ contentType: 'text/html', body: fixture });
    }
    return route.abort('blockedbyclient');
  });
  await page.goto('https://checkout.test/portal?' + query);
}

const submit = async (page: Page) => {
  await page.getByRole('button', { name: /^(Place (\d+ orders|order)|Retry submission)$/ }).click();
  await expect.poll(() => page.evaluate(() => window.checkoutFixture.calls.length)).toBe(1);
  return page.evaluate(() => window.checkoutFixture.calls[0]);
};

async function checkLayout(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test('switches locations without losing drafts, submits once and replays only the saved snapshot', async ({ page }, testInfo) => {
  await open(page);
  await page.getByRole('button', { name: 'Add House blend to Downtown' }).click();
  await expect(page.locator('.lr-review')).toContainText('1 of 17 locations');
  await checkLayout(page);
  const switcher = page.getByRole('button', { name: /Change location,/ });
  const compact = await switcher.isVisible();
  if (compact) await switcher.click();
  const list = page.getByRole('group', { name: 'Delivery locations' });
  await expect(list.getByRole('button')).toHaveCount(17);
  expect(await list.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  await list.getByRole('button', { name: /^Branch 17 / }).click();
  await page.getByRole('button', { name: 'Add Black tea to Branch 17' }).click();
  await page.screenshot({ path: testInfo.outputPath('locations.png') });
  if (!compact) expect(await list.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  const cartTab = page.getByRole('button', { name: /In cart · 1/ });
  if (await cartTab.isVisible()) await cartTab.click();
  await page.getByLabel('Delivery notes for Branch 17').fill('Receiving desk');
  await page.reload();
  await page.getByRole('link', { name: 'Review 2 orders' }).click();
  await expect(page.getByText('15 empty locations skipped')).toBeVisible();
  await expect(page.getByText('Notes · Receiving desk')).toBeVisible();
  await expect(page.getByText('Combined subtotal')).toContainText('$40.00');
  await expect(page.getByRole('checkbox', { name: 'Repeat this order' })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('review.png'), fullPage: true });
  await checkLayout(page);
  const first = await submit(page);
  const groups = JSON.parse(first.groups_json);
  expect(groups).toMatchObject([
    { address: { name: 'Downtown' }, items: [{ product_id: expect.stringMatching(/01$/), qty: 1, price_cents: 1000 }] },
    { address: { name: 'Branch 17' }, items: [{ product_id: expect.stringMatching(/03$/), qty: 1, price_cents: 3000 }], notes: 'Receiving desk' },
  ]);
  await page.reload();
  expect(await submit(page)).toEqual(first);
  await page.goto('https://checkout.test/portal/cart?confirmed=' + first.submission_id);
  await expect(page.locator('.portal-cart').first()).toContainText('Cart 0');
  await page.goto('https://checkout.test/portal');
  await page.getByRole('button', { name: 'Add Espresso to Downtown' }).click();
  await page.goto('https://checkout.test/portal/cart?confirmed=' + first.submission_id);
  await expect(page.locator('.portal-cart').first()).toContainText('Cart 1');
});

test('previews and undoes last orders, edits one destination, submits 119 lines, and recovers a rejected draft', async ({ page }) => {
  await open(page);
  const fill = async () => {
    await page.getByRole('button', { name: 'Use last orders' }).click();
    await page.getByRole('button', { name: /^Fill 17 carts/ }).click();
  };
  await fill();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.lr-review')).toContainText('0 of 17');
  await fill();
  await page.getByRole('link', { name: 'Review 17 orders' }).click();
  const firstOrder = page.locator('.location-review-order').first();
  await firstOrder.locator('summary').click();
  await firstOrder.getByRole('button', { name: 'Increase House blend quantity' }).click();
  await firstOrder.getByRole('button', { name: /Remove order/ }).click();
  await expect(page.getByRole('button', { name: 'Place 16 orders' })).toBeEnabled();
  await page.getByRole('button', { name: 'Undo' }).click();
  await checkLayout(page);
  const first = await submit(page);
  const orders = JSON.parse(first.groups_json);
  expect(orders).toHaveLength(17);
  expect(orders.flatMap((order: { items: unknown[] }) => order.items)).toHaveLength(119);
  expect(orders.find((o: { address: { name: string } }) => o.address.name === 'Downtown').items[0].qty).toBe(2);
  await page.goto('https://checkout.test/portal/cart?rejected=' + first.submission_id);
  await expect(page.getByText(/A delivery address changed/)).toBeVisible();
  const second = await submit(page);
  expect(second.submission_id).not.toEqual(first.submission_id);
  expect(second.groups_json).toEqual(first.groups_json);
});

test('assigns a legacy cart explicitly and permits one eligible recurring destination', async ({ page }) => {
  await open(page, 'locations=17&legacy=1');
  await page.getByRole('link', { name: 'Review saved carts' }).click();
  await expect(page.getByRole('button', { name: 'Place order' })).toBeDisabled();
  await page.getByRole('combobox', { name: 'Delivery location' }).selectOption({ index: 2 });
  await page.getByRole('checkbox', { name: 'Repeat this order' }).check();
  const posted = await submit(page);
  expect(posted.is_recurring).toBe('on');
  expect(posted.recurring_frequency).toBe('2_weeks');
  expect(JSON.parse(posted.groups_json)).toMatchObject([{ address: { name: 'West End' }, items: [{ qty: 3 }] }]);
});

test('single location retains the original checkout with no multi-location controls', async ({ page }, testInfo) => {
  await open(page, 'locations=1');
  await expect(page.getByRole('heading', { name: 'Restock' })).toBeVisible();
  await expect(page.getByText('Next empty')).toHaveCount(0);
  await page.getByRole('button', { name: /Add House blend/ }).click();
  await page.screenshot({ path: testInfo.outputPath('single.png') });
  await page.getByRole('link', { name: /Review order/ }).click();
  await expect(page.getByText('Downtown')).toBeVisible();
  const posted = await submit(page);
  expect(posted.groups_json).toBeUndefined();
  expect(posted.center_location_id).toMatch(/01$/);
});

test('multi-location shopping and review have no serious accessibility findings', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Add Espresso to Downtown' }).click();
  const audit = async () => {
    const result = await new AxeBuilder({ page }).include('main').withTags(['wcag2a','wcag2aa']).analyze();
    expect(result.violations.filter(v => ['critical', 'serious'].includes(v.impact || '')).map(v => [v.id, v.nodes[0].target])).toEqual([]);
  };
  await audit();
  await page.getByRole('link', { name: 'Review 1 order' }).click();
  await expect(page.getByRole('button', { name: 'Place order' })).toBeEnabled();
  await checkLayout(page);
  await audit();
});

test('copies only products, then confirms any change from recurring to one-time', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Add Espresso to Downtown' }).click();
  await page.getByRole('link', { name: 'Review 1 order' }).click();
  await page.getByLabel('Delivery notes for Downtown').fill('First floor');
  await page.getByRole('checkbox', { name: 'Repeat this order' }).check();
  await page.getByRole('link', { name: 'Continue shopping' }).click();
  await page.getByRole('button', { name: /Next empty/ }).click();
  const tab = page.getByRole('button', { name: /In cart · 0/ });
  if (await tab.isVisible()) await tab.click();
  await page.getByLabel('Delivery notes for West End').fill('Second floor');
  await page.getByRole('combobox', { name: 'Copy items from' }).selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Copy items' }).click();
  await page.locator('.lr-cart').getByRole('button', { name: /Increase Espresso quantity/ }).click();
  await checkLayout(page);
  await page.getByRole('link', { name: 'Review 2 orders' }).click();
  await expect(page.getByRole('button', { name: 'Place 2 orders' })).toBeDisabled();
  await page.getByRole('button', { name: 'Continue as one-time' }).click();
  const order = await submit(page);
  expect(order.is_recurring).toBe('');
  expect(JSON.parse(order.groups_json)).toMatchObject([
    { notes: 'First floor', items: [{ qty: 1 }] }, { notes: 'Second floor', items: [{ qty: 2 }] },
  ]);
});

test('reorder merge and replace affect only the specified destination', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Add Espresso to Downtown' }).click();
  await page.getByRole('button', { name: /Next empty/ }).click();
  await page.getByRole('button', { name: 'Add House blend to West End' }).click();
  await page.goto('https://checkout.test/portal/orders');
  await page.getByRole('button', { name: 'Reorder & review' }).click();
  await expect(page.getByRole('combobox')).toHaveValue(/01$/);
  await page.getByRole('button', { name: 'Merge & review' }).click();
  await expect(page.locator('.location-review-order').first()).toContainText('1 × Espresso, 2 × Black tea');
  await page.goto('https://checkout.test/portal/orders?inactive');
  await page.getByRole('button', { name: 'Reorder & review' }).click();
  await expect(page.getByRole('combobox')).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Add & review' })).toBeDisabled();
  await page.getByRole('combobox').selectOption({ index: 1 });
  await checkLayout(page);
  await page.getByRole('button', { name: 'Replace & review' }).click();
  const order = await submit(page);
  expect(JSON.parse(order.groups_json)).toMatchObject([
    { address: { name: 'Downtown' }, items: [{ qty: 2, price_cents: 3000 }] },
    { address: { name: 'West End' }, items: [{ qty: 1, price_cents: 1000 }] },
  ]);
});

test('finds an address by street, synchronizes tabs, and keeps an interrupted checkout locked', async ({ page, context }) => {
  await open(page);
  await expect(page.getByRole('heading', { name: 'Restock' })).toBeVisible();
  const switcher = page.getByRole('button', { name: /Change location,/ });
  if (await switcher.isVisible()) await switcher.click();
  await page.getByRole('searchbox', { name: 'Find a location' }).fill('17 Main');
  await page.getByRole('button', { name: /^Branch 17 / }).click();
  await page.getByRole('button', { name: 'Add Black tea to Branch 17' }).click();
  const other = await context.newPage();
  await open(other);
  await other.locator('.guide-catalog').getByRole('button', { name: /Increase Black tea quantity/ }).click();
  await expect(page.locator('.lr-review')).toContainText('$60.00');
  await page.getByRole('link', { name: 'Review 1 order' }).click();
  const order = await submit(page);
  await other.getByRole('link', { name: 'Review saved carts' }).click();
  expect(await submit(other)).toEqual(order);
  await other.close();
});

test('fills only selected empty carts and requires reassignment if just one address remains', async ({ page }, testInfo) => {
  await open(page);
  await page.getByRole('button', { name: 'Add Espresso to Downtown' }).click();
  await page.getByRole('button', { name: /Next empty/ }).click();
  await page.getByRole('button', { name: 'Add Breakfast blend to West End' }).click();
  await page.locator('.guide-catalog').getByRole('button', { name: /Increase Breakfast blend quantity/ }).click();
  await page.getByRole('button', { name: 'Add Decaf filter packs to West End' }).click();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: testInfo.outputPath('order-builder.png') });
  const switcher = page.getByRole('button', { name: /Change location,/ });
  if (await switcher.isVisible()) await switcher.click();
  const filter = page.getByRole('group', { name: 'Filter locations' });
  await filter.getByRole('button', { name: /With items/ }).click();
  const list = page.getByRole('group', { name: 'Delivery locations' });
  await expect(list.getByRole('button')).toHaveCount(2);
  await filter.getByRole('button', { name: /Empty/ }).click();
  await expect(list.getByRole('button')).toHaveCount(15);
  await filter.getByRole('button', { name: /All/ }).click();
  if (await page.getByRole('dialog').isVisible()) {
    await page.screenshot({ path: testInfo.outputPath('location-picker.png') });
    await page.keyboard.press('Escape');
  }
  await page.getByRole('button', { name: 'Use last orders' }).click();
  await expect(page.getByRole('button', { name: /^Fill 15 carts/ })).toBeEnabled();
  await page.getByRole('checkbox', { name: 'Fill Branch 17' }).uncheck();
  await page.getByRole('button', { name: /^Fill 14 carts/ }).click();
  await expect(page.locator('.lr-review')).toContainText('16 of 17');
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.goto('https://checkout.test/portal?locations=1');
  await page.getByRole('link', { name: 'Review saved carts' }).click();
  await expect(page.getByRole('button', { name: 'Place 2 orders' })).toBeDisabled();
  await page.getByRole('combobox', { name: 'Delivery location' }).selectOption({ index: 1 });
  const posted = await submit(page);
  expect(JSON.parse(posted.groups_json)).toMatchObject([{
    address: { name: 'Downtown' }, items: [{ qty: 1, price_cents: 2000 }, { qty: 2, price_cents: 7000 }, { qty: 1, price_cents: 4000 }],
  }]);
});
