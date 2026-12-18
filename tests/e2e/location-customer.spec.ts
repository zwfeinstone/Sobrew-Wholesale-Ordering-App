import { expect, test, type Locator, type Page } from '@playwright/test';
import { buildCheckoutBrowserFixture } from '../support/checkout-browser-fixture';

let html: string;
test.beforeAll(async () => { html = await buildCheckoutBrowserFixture(); });
test.beforeEach(async ({ page }) => {
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://checkout.test' || route.request().method() !== 'GET') return route.abort();
    if (['/sobrew-product-default.png', '/sobrew-logo.png', '/sobrew-hills.svg'].includes(url.pathname)) {
      return route.fulfill({ path: 'public' + url.pathname });
    }
    return route.fulfill({ contentType: 'text/html', body: html });
  });
});
const portal = 'https://checkout.test/portal';
const cart = portal + '/cart';
const catalog = (page: Page) => page.locator('.guide-catalog');
const qty = (root: Locator, product: string) => root.getByRole('spinbutton', { name: 'Quantity for ' + product });
async function edit(field: Locator, amount: string) {
  await field.fill(amount);
  await field.press('Enter');
  await expect(field).toHaveValue(amount);
}
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
}
async function exposed(target: Locator) {
  await expect.poll(() => target.evaluate(el => {
    const box = el.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return !!hit && el.contains(hit);
  })).toBe(true);
}
async function submit(page: Page, name: string) {
  await page.getByRole('button', { name, exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.checkoutFixture.calls.length)).toBe(1);
  return page.evaluate(() => window.checkoutFixture.calls[0]);
}

test('a buyer can tap or type large quantities at all 17 locations without entering a separate cart', async ({ page }, info) => {
  await page.goto(portal + '?locations=17');
  const useTouch = info.project.use.hasTouch;
  const activate = async (target: Locator) => useTouch ? target.tap() : target.click();
  for (let index = 0; index < 17; index++) {
    const name = ['Downtown','West End','Riverside'][index] ?? 'Branch ' + (index + 1);
    const product = index % 2 ? 'Breakfast blend' : 'Espresso';
    await activate(catalog(page).getByRole('button', { name: 'Add ' + product + ' to ' + name, exact: true }));
    await edit(qty(catalog(page), product), String(12 + index));
    if (index < 16) await activate(page.getByRole('button', { name: 'Next empty' }));
  }
  await expect(page.getByText('17 of 17 locations with items')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Next empty' })).toHaveCount(0);
  await page.reload();
  await expect(qty(catalog(page), 'Espresso')).toHaveValue('28');
  await fits(page);
  await page.screenshot({ path: info.outputPath('full-builder.png') });
  await activate(page.getByRole('link', { name: 'Review 17 orders' }));
  const last = page.locator('.location-review-order').last();
  await last.locator('summary').click();
  await last.getByRole('button', { name: /Remove Espresso from Branch 17/ }).click();
  const undo = page.getByRole('button', { name: 'Undo' });
  await exposed(undo);
  await undo.click();
  await expect(last.locator('summary')).toContainText('Branch 17');
  await expect(qty(last, 'Espresso')).toHaveValue('28');
  await last.locator('summary').click();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath('full-review.png') });
  const result = await submit(page, 'Place 17 orders');
  const groups = JSON.parse(result.groups_json);
  expect(groups).toHaveLength(17);
  for (let i = 0; i < 17; i++) {
    expect(groups[i].address.address1).toBe((i + 1) + ' Main Street');
    expect(groups[i].items).toEqual([expect.objectContaining({ qty: i + 12, price_cents: i % 2 ? 7000 : 2000 })]);
  }
  await page.evaluate(() => window.checkoutFixture.completeOrder?.());
  await expect(page.getByRole('heading', { name: '17 orders placed' })).toBeVisible();
  await expect(page.locator('.portal-receipt dd')).toHaveText('$14,800.00');
  await expect(page.locator('.portal-receipt article')).toHaveCount(17);
  await page.screenshot({ path: info.outputPath('full-confirmation.png') });
});

test('long names, 42 products, delivery instructions and a small screen still leave room to shop', async ({ page }, info) => {
  await page.goto(portal + '?locations=17&stress=1');
  await expect(page.getByRole('heading', { name: 'Restock' })).toBeVisible();
  await fits(page);
  await page.screenshot({ path: info.outputPath('long-address.png') });
  const search = page.getByRole('searchbox', { name: 'Search products' });
  await search.fill('filter packs');
  await expect(catalog(page).getByRole('article')).toHaveCount(36);
  await page.getByLabel('Product category').selectOption('tea');
  await page.getByRole('button', { name: 'Reset filters' }).click();
  await expect(catalog(page).getByRole('article')).toHaveCount(42);
  const lastProduct = catalog(page).getByRole('button', { name: /Add Green tea/ });
  await lastProduct.scrollIntoViewIfNeeded();
  await lastProduct.click();
  await edit(qty(catalog(page), 'Green tea'), '350');
  await fits(page);
  await page.getByRole('link', { name: 'Review 1 order' }).click();
  const notes = page.getByRole('textbox', { name: /Delivery notes for West Nashville/ });
  await notes.fill('Delivery instructions '.repeat(140));
  await expect(page.locator('.location-review-note')).not.toBeVisible();
  await notes.scrollIntoViewIfNeeded();
  await exposed(notes);
  await fits(page);
  await page.screenshot({ path: info.outputPath('long-review.png'), fullPage: true });
  await page.getByRole('link', { name: 'Continue shopping' }).click();
  await page.getByRole('button', { name: 'Next empty' }).click();
  await expect(page.getByRole('button', { name: 'Add Espresso to West End' })).toBeVisible();
  await expect(search).toHaveValue('');
});

test('bad quantities cannot submit, and deleting then undoing restores instructions and repeat settings', async ({ page }) => {
  await page.goto(portal + '?locations=17');
  await catalog(page).getByRole('button', { name: 'Add House blend to Downtown' }).click();
  await page.getByRole('link', { name: 'Review 1 order' }).click();
  const amount = qty(page.locator('main'), 'House blend');
  const place = page.getByRole('button', { name: 'Place order', exact: true });
  for (const invalid of ['0','2.5','10000','']) {
    await amount.fill(invalid);
    await amount.blur();
    await expect(page.locator('.quantity-notice')).toBeVisible();
    await place.click();
    expect(await page.evaluate(() => window.checkoutFixture.calls)).toHaveLength(0);
  }
  await edit(amount, '24');
  await page.getByLabel('Delivery notes for Downtown').fill('Receiving dock 3');
  await page.getByRole('checkbox', { name: 'Repeat this order' }).check();
  await page.getByRole('button', { name: /Remove order/ }).click();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('checkbox', { name: 'Repeat this order' })).toBeChecked();
  const posted = await submit(page, 'Place order');
  expect(posted.is_recurring).toBe('on');
  expect(JSON.parse(posted.groups_json)).toMatchObject([{ notes: 'Receiving dock 3', items: [{ qty: 24 }] }]);
});

test('shared stock shortage takes a buyer to the affected order and they decide where to reduce', async ({ page }) => {
  await page.goto(portal + '?locations=17');
  await catalog(page).getByRole('button', { name: 'Add House blend to Downtown' }).click();
  await edit(qty(catalog(page), 'House blend'), '7');
  await page.getByRole('button', { name: 'Next empty' }).click();
  await catalog(page).getByRole('button', { name: 'Add Espresso to West End' }).click();
  await edit(qty(catalog(page), 'Espresso'), '5');
  await page.goto(cart + '?limited=10');
  await expect(page.getByRole('button', { name: 'Place 2 orders' })).toBeDisabled();
  await expect(page.getByText(/12 requested, 10 available/)).toBeVisible();
  await page.getByRole('button', { name: 'Review Downtown' }).click();
  await edit(qty(page.locator('.location-review-order').first(), 'House blend'), '5');
  await expect(page.locator('.location-review-recovery')).toHaveCount(0);
  const posted = await submit(page, 'Place 2 orders');
  expect(JSON.parse(posted.groups_json)).toMatchObject([{ items: [{ qty: 5 }] }, { items: [{ qty: 5 }] }]);
});

test('after retirement of a branch, a buyer can reassign, resume shopping and add a new product', async ({ page }) => {
  await page.goto(portal + '?locations=17');
  await page.getByRole('button', { name: 'Next empty' }).click();
  await page.getByRole('button', { name: 'Add House blend to West End' }).click();
  await page.goto(portal + '?locations=1');
  await page.getByRole('link', { name: 'Review saved carts' }).click();
  await page.getByRole('combobox', { name: 'Delivery location' }).selectOption({ index: 1 });
  await page.getByRole('link', { name: 'Continue shopping' }).click();
  await expect(page.getByRole('button', { name: /Change location|Next empty/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Add Espresso to Downtown' }).click();
  await page.getByRole('link', { name: /Review order/ }).click();
  const posted = await submit(page, 'Place order');
  expect(JSON.parse(posted.groups_json)).toMatchObject([{ address: { name: 'Downtown' }, items: [{ price_cents: 1000 },{ price_cents: 2000 }] }]);
});

test('reordering for a retired branch merges into the existing single-site order without hiding its items', async ({ page }) => {
  await page.goto(portal + '?locations=1');
  await page.getByRole('button', { name: /Add House blend/ }).click();
  await page.goto(portal + '/orders?inactive');
  await page.getByRole('button', { name: 'Reorder & review' }).click();
  await page.getByRole('combobox', { name: 'Delivery location' }).selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Merge & review' }).click();
  const posted = await submit(page, 'Place order');
  expect(posted.groups_json).toBeUndefined();
  expect(JSON.parse(posted.cart_json)).toMatchObject([{ qty: 1 }, { qty: 2 }]);
});

test('a buyer can return to the exact branch after leaving a long review to shop', async ({ page }, info) => {
  await page.goto(portal + '?locations=17');
  await page.getByRole('button', { name: 'Use last orders' }).click();
  await page.getByRole('button', { name: /^Fill 17 carts/ }).click();
  await page.getByRole('link', { name: 'Review 17 orders' }).click();
  const row = page.locator('.location-review-order').filter({ hasText: 'Branch 16' });
  await row.locator('summary').click();
  await row.getByRole('link', { name: 'Shop for Branch 16' }).click();
  await edit(qty(catalog(page), 'House blend'), '45');
  await page.getByRole('link', { name: 'Review 17 orders' }).click();
  await expect(qty(row, 'House blend')).toHaveValue('45');
  await exposed(row.locator('summary'));
  await page.screenshot({ path: info.outputPath('review-edited.png') });
  await row.locator('summary').click();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath('review-all.png') });
  const jump = page.getByRole('link', { name: /Skip to order summary/ });
  if (await jump.isVisible()) {
    await jump.click();
    await exposed(page.getByRole('button', { name: 'Place 17 orders' }));
  }
});

test('keyboard buyers can skip a long location list, type a quantity and switch branches without losing it', async ({ page }) => {
  await page.goto(portal + '?locations=17');
  const skip = page.getByRole('button', { name: 'Skip to products' });
  await skip.focus();
  await skip.press('Enter');
  const search = page.getByRole('searchbox', { name: 'Search products' });
  await expect(search).toBeFocused();
  await search.fill('espresso');
  const add = catalog(page).getByRole('button', { name: /Add Espresso to Downtown/ });
  await add.press('Enter');
  const input = qty(catalog(page), 'Espresso');
  await expect(input).toBeFocused();
  await input.fill('18');
  await input.press('Escape');
  await expect(input).toHaveValue('1');
  await input.fill('12');
  await page.getByRole('button', { name: 'Next empty' }).click();
  await expect(search).toHaveValue('');
  await page.getByRole('link', { name: 'Skip to review' }).press('Enter');
  await expect(qty(page.locator('main'), 'Espresso')).toHaveValue('12');
  expect(await page.evaluate(() => window.checkoutFixture.calls)).toHaveLength(0);
});

test('switching addresses in a second tab never redirects another tab’s edits', async ({ page, context }) => {
  await page.goto(portal + '?locations=17');
  await page.getByRole('button', { name: 'Add House blend to Downtown' }).click();
  const other = await context.newPage();
  await other.route('**/*', route => route.request().resourceType() === 'document'
    ? route.fulfill({ contentType: 'text/html', body: html }) : route.abort());
  await other.goto(portal);
  await other.getByRole('button', { name: 'Next empty' }).click();
  await other.getByRole('button', { name: 'Add Black tea to West End' }).click();
  await expect(page.locator('.lr-review')).toContainText('$40.00');
  await page.bringToFront();
  await page.reload();
  await page.getByRole('button', { name: 'Add Espresso to Downtown' }).click();
  await other.bringToFront();
  await expect(other.getByRole('button', { name: 'Add House blend to West End' })).toBeVisible();
  await other.close();
  await page.getByRole('link', { name: 'Review 2 orders' }).click();
  const posted = await submit(page, 'Place 2 orders');
  expect(JSON.parse(posted.groups_json)).toMatchObject([
    { address: { name: 'Downtown' }, items: [{ price_cents: 1000 },{ price_cents: 2000 }] },
    { address: { name: 'West End' }, items: [{ price_cents: 3000 }] },
  ]);
});

test('adding a second address keeps the draft and notes but asks where to deliver it', async ({ page }) => {
  await page.goto(portal + '?locations=1');
  await page.getByRole('button', { name: /Add House blend/ }).click();
  await page.getByRole('link', { name: /Review order/ }).click();
  await page.getByLabel(/Order notes/).fill('Please ring the doorbell');
  await expect(page.getByRole('button', { name: 'Place order' })).toBeEnabled();
  await page.getByRole('link', { name: 'Continue shopping' }).click();
  await page.goto(portal + '?locations=2');
  await page.getByRole('link', { name: 'Review saved carts' }).click();
  await expect(page.getByRole('button', { name: 'Place order' })).toBeDisabled();
  await page.getByRole('combobox', { name: 'Delivery location' }).selectOption({ index: 2 });
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByRole('combobox', { name: 'Delivery location' }).selectOption({ index: 1 });
  const posted = await submit(page, 'Place order');
  expect(JSON.parse(posted.groups_json)).toMatchObject([{ address: { name: 'Downtown' }, notes: 'Please ring the doorbell' }]);
});
