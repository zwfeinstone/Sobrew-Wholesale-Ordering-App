import { describe, expect, it } from 'vitest';
import {
  buildNormalizedMarginBridge,
  buildProfitabilityDashboard,
  buildRecentOrderGpmRows,
  type ProfitabilityOrderItemRow,
  type ProfitabilityOrderRow,
  type ProfitabilityTotals,
} from './profitability-reporting';

function totals(overrides: Partial<ProfitabilityTotals>): ProfitabilityTotals {
  const base: ProfitabilityTotals = {
    brandingLabelCents: 0,
    donationCogsCents: 0,
    estimatedLineCount: 0,
    fixedCents: 0,
    fixedOtherCents: 0,
    grossProfitCents: 0,
    laborCents: 0,
    marginPercent: 0,
    materialCents: 0,
    orderCount: 0,
    processingFeeCogsCents: 0,
    productCogsCents: 0,
    revenueCents: 0,
    shippingCogsCents: 0,
    shippingLabelCents: 0,
    snapshotLineCount: 0,
    tapeCents: 0,
    totalCogsCents: 0,
    unitsSold: 0,
  };
  return { ...base, ...overrides };
}

function shippedOrder(id: string, shippedAt: string): ProfitabilityOrderRow {
  return {
    center_id: 'center-1',
    created_at: shippedAt,
    donation_cogs_cents: 0,
    id,
    processing_fee_cents: 0,
    shipped_at: shippedAt,
    shipping_cost_cents: 0,
    status: 'Shipped',
    subtotal_cents: 0,
  };
}

function shippedLine({
  grossProfitCents,
  id,
  orderId,
  productId,
  productName,
  revenueCents,
}: {
  grossProfitCents: number;
  id: string;
  orderId: string;
  productId: string;
  productName: string;
  revenueCents: number;
}): ProfitabilityOrderItemRow {
  const cogsCents = revenueCents - grossProfitCents;
  return {
    cogs_donation_cents: 0,
    cogs_estimated: false,
    cogs_fixed_cents: 0,
    cogs_labor_cents: 0,
    cogs_material_cents: cogsCents,
    cogs_processing_fee_cents: 0,
    cogs_product_cents: cogsCents,
    cogs_shipping_cents: 0,
    cogs_snapshot_at: '2026-07-02T00:00:00.000Z',
    cogs_total_cents: cogsCents,
    cogs_unit_cents: cogsCents,
    id,
    line_total_cents: revenueCents,
    order_id: orderId,
    product_id: productId,
    product_name_snapshot: productName,
    qty: 1,
    shipping_boxes_used: 1,
    unit_price_cents: revenueCents,
  };
}

describe('large profitability groups', () => {
  it('keeps complete center, product, order, and production-input totals without mutating inputs', () => {
    const centers = [{ id: 'center-0', name: 'Center 0' }, { id: 'center-1', name: 'Center 1' }];
    const products = Array.from({ length: 3 }, (_, index) => ({ id: `product-${index}`, name: `Product ${index}`, sku: `SKU${index}` }));
    const orders = Array.from({ length: 6 }, (_, index) => ({
      ...shippedOrder(`order-${index}`, '2026-07-02T12:00:00Z'), center_id: `center-${index % 2}`,
    }));
    const orderItems = Array.from({ length: 1200 }, (_, index) => shippedLine({
      grossProfitCents: 60, id: `line-${index}`, orderId: `order-${index % 6}`,
      productId: `product-${index % 3}`, productName: `Product ${index % 3}`, revenueCents: 100,
    }));
    const productionRuns = Array.from({ length: 2 }, (_, index) => ({
      id: `run-${index}`, product_id: `product-${index}`, produced_at: '2026-07-02T12:00:00Z',
      quantity_produced: 10, quantity_voided: 0, status: 'completed', actual_unit_cost_cents: 20,
      estimated_unit_cost_cents: 20, actual_labor_cost_cents: 10, fixed_cost_cents: 10,
    }));
    const input = {
      centers, products, orders, orderItems, productionRuns,
      productionRunInputs: Array.from({ length: 1200 }, (_, index) => ({
        production_run_id: `run-${index % 2}`, quantity_expected: 1, quantity_used: 2, cost_cents: 10,
      })),
      inventoryItems: [], inventoryLots: [], nonInventoryExpenses: [], shortageMovements: [],
      rangeStart: new Date('2026-07-01T00:00:00Z'), rangeEndExclusive: new Date('2026-08-01T00:00:00Z'),
    };
    const unchangedInput = structuredClone(input);
    const dashboard = buildProfitabilityDashboard(input);
    expect(dashboard.centerRows.map((row) => [row.revenueCents, row.totalCogsCents, row.orderCount])).toEqual([
      [60000, 24000, 3], [60000, 24000, 3],
    ]);
    expect(dashboard.itemRows.map((row) => [row.revenueCents, row.productCogsCents, row.orderCount])).toEqual([
      [40000, 16000, 2], [40000, 16000, 2], [40000, 16000, 2],
    ]);
    expect(dashboard.productionRows.map((row) => [row.materialCostCents, row.materialUsageVarianceQty])).toEqual([[6000, 600], [6000, 600]]);
    expect(buildRecentOrderGpmRows({ ...input, limit: 10 }).map((row) => [row.lineCount, row.revenueCents, row.totalCogsCents]))
      .toEqual(Array.from({ length: 6 }, () => [200, 20000, 8000]));
    expect(input).toEqual(unchangedInput);
  });
});

describe('normalized margin health bridge', () => {
  it('does not show COGS-rate impact when revenue doubles but rates stay the same', () => {
    const current = totals({
      grossProfitCents: 100000,
      laborCents: 20000,
      marginPercent: 50,
      materialCents: 60000,
      orderCount: 20,
      productCogsCents: 100000,
      revenueCents: 200000,
      totalCogsCents: 100000,
      unitsSold: 20,
    });
    const baseline = totals({
      grossProfitCents: 50000,
      laborCents: 10000,
      marginPercent: 50,
      materialCents: 30000,
      orderCount: 10,
      productCogsCents: 50000,
      revenueCents: 100000,
      totalCogsCents: 50000,
      unitsSold: 10,
    });

    const { unitEconomicsRows } = buildNormalizedMarginBridge(current, baseline, baseline, 7, 7, 7);
    const material = unitEconomicsRows.find((row) => row.id === 'material_rate');
    const labor = unitEconomicsRows.find((row) => row.id === 'labor_rate');

    expect(material?.estimatedImpactCents).toBeCloseTo(0);
    expect(labor?.estimatedImpactCents).toBeCloseTo(0);
  });

  it('shows a negative impact when labor COGS rate worsens', () => {
    const current = totals({
      grossProfitCents: 70000,
      laborCents: 30000,
      marginPercent: 70,
      orderCount: 10,
      productCogsCents: 30000,
      revenueCents: 100000,
      totalCogsCents: 30000,
      unitsSold: 10,
    });
    const baseline = totals({
      grossProfitCents: 80000,
      laborCents: 20000,
      marginPercent: 80,
      orderCount: 10,
      productCogsCents: 20000,
      revenueCents: 100000,
      totalCogsCents: 20000,
      unitsSold: 10,
    });

    const { unitEconomicsRows } = buildNormalizedMarginBridge(current, baseline, baseline);
    const labor = unitEconomicsRows.find((row) => row.id === 'labor_rate');

    expect(labor?.changeValue).toBeCloseTo(10);
    expect(labor?.estimatedImpactCents).toBeCloseTo(-10000);
  });

  it('shows a negative impact when shipping COGS rate rises', () => {
    const current = totals({
      grossProfitCents: 90000,
      marginPercent: 90,
      orderCount: 10,
      revenueCents: 100000,
      shippingCogsCents: 10000,
      totalCogsCents: 10000,
      unitsSold: 10,
    });
    const baseline = totals({
      grossProfitCents: 95000,
      marginPercent: 95,
      orderCount: 10,
      revenueCents: 100000,
      shippingCogsCents: 5000,
      totalCogsCents: 5000,
      unitsSold: 10,
    });

    const { unitEconomicsRows } = buildNormalizedMarginBridge(current, baseline, baseline);
    const shipping = unitEconomicsRows.find((row) => row.id === 'shipping_rate');

    expect(shipping?.changeValue).toBeCloseTo(5);
    expect(shipping?.estimatedImpactCents).toBeCloseTo(-5000);
  });
});

describe('margin leak ranking', () => {
  it('ranks product leaks by estimated dollar impact, not only margin-point decline', () => {
    const products = [
      { id: 'big', name: 'Big product', sku: 'BIG' },
      { id: 'small', name: 'Small product', sku: 'SMALL' },
    ];
    const orders = [
      shippedOrder('baseline-big', '2026-05-20T12:00:00.000Z'),
      shippedOrder('baseline-small', '2026-05-20T12:00:00.000Z'),
      shippedOrder('current-big', '2026-07-02T12:00:00.000Z'),
      shippedOrder('current-small', '2026-07-02T12:00:00.000Z'),
    ];
    const orderItems = [
      shippedLine({ grossProfitCents: 50000, id: 'baseline-big-line', orderId: 'baseline-big', productId: 'big', productName: 'Big product', revenueCents: 100000 }),
      shippedLine({ grossProfitCents: 9000, id: 'baseline-small-line', orderId: 'baseline-small', productId: 'small', productName: 'Small product', revenueCents: 10000 }),
      shippedLine({ grossProfitCents: 80000, id: 'current-big-line', orderId: 'current-big', productId: 'big', productName: 'Big product', revenueCents: 200000 }),
      shippedLine({ grossProfitCents: 6000, id: 'current-small-line', orderId: 'current-small', productId: 'small', productName: 'Small product', revenueCents: 10000 }),
    ];

    const dashboard = buildProfitabilityDashboard({
      centers: [{ id: 'center-1', name: 'Center 1' }],
      inventoryItems: [],
      inventoryLots: [],
      nonInventoryExpenses: [],
      orderItems,
      orders,
      productionRunInputs: [],
      productionRuns: [],
      products,
      rangeEndExclusive: new Date('2026-07-08T00:00:00.000Z'),
      rangeStart: new Date('2026-07-01T00:00:00.000Z'),
      shortageMovements: [],
    });

    expect(dashboard.marginHealth.productLeaks[0]?.id).toBe('big');
    expect(dashboard.marginHealth.productLeaks[0]?.estimatedImpactCents).toBeCloseTo(-20000);
    expect(dashboard.marginHealth.productLeaks[1]?.id).toBe('small');
    expect(dashboard.marginHealth.productLeaks[1]?.estimatedImpactCents).toBeCloseTo(-3000);
  });

  it('labels products without baseline history as new instead of a misleading variance', () => {
    const dashboard = buildProfitabilityDashboard({
      centers: [{ id: 'center-1', name: 'Center 1' }],
      inventoryItems: [],
      inventoryLots: [],
      nonInventoryExpenses: [],
      orderItems: [
        shippedLine({ grossProfitCents: 5000, id: 'new-line', orderId: 'current-new', productId: 'new', productName: 'New product', revenueCents: 10000 }),
      ],
      orders: [shippedOrder('current-new', '2026-07-02T12:00:00.000Z')],
      productionRunInputs: [],
      productionRuns: [],
      products: [{ id: 'new', name: 'New product', sku: 'NEW' }],
      rangeEndExclusive: new Date('2026-07-08T00:00:00.000Z'),
      rangeStart: new Date('2026-07-01T00:00:00.000Z'),
      shortageMovements: [],
    });

    expect(dashboard.marginHealth.productLeaks[0]?.status).toBe('new');
    expect(dashboard.marginHealth.productLeaks[0]?.marginPointChange).toBeNull();
    expect(dashboard.marginHealth.productLeaks[0]?.estimatedImpactCents).toBe(0);
  });
});

describe('recent order GPM rows', () => {
  it('keeps center names and prefers the buyer over the shipping recipient for retail orders', () => {
    const date = '2026-12-08T12:00:00.000Z';
    const orders = [
      { ...shippedOrder('wholesale', date), shipping_name: 'Receiving Desk' },
      { ...shippedOrder('retail', date), center_id: null, shopify_order_id: '1200', shipping_name: 'Gift Recipient' },
      { ...shippedOrder('legacy', date), center_id: null, shipping_name: ' Order Contact ' },
      { ...shippedOrder('missing', date), center_id: null, shipping_name: ' ' },
    ];
    const orderItems = orders.map(({ id }) =>
      shippedLine({ grossProfitCents: 500, id, orderId: id, productId: 'coffee', productName: 'Coffee', revenueCents: 1500 }));
    const rows = buildRecentOrderGpmRows({
      centers: [{ id: 'center-1', name: 'Test Center' }], orderItems, orders, products: [], productionRuns: [],
      purchaserNames: new Map([['wholesale', 'Buyer'], ['retail', 'Shopify Buyer']]),
    });
    expect(Object.fromEntries(rows.map(({ id, centerName }) => [id, centerName]))).toEqual({
      wholesale: 'Test Center', retail: 'Shopify Buyer', legacy: 'Order Contact', missing: 'Customer name unavailable',
    });
  });

  it('adds Shopify shipping revenue once, excludes tax, and keeps carrier COGS unchanged', () => {
    const date = '2026-12-08T12:00:00.000Z';
    const orders = [
      { ...shippedOrder('shopify', date), shopify_order_id: '1193', shopify_shipping_collected_cents: '600', shopify_tax_collected_cents: 250, shipping_cost_cents: 1051 },
      { ...shippedOrder('legacy', date), shopify_order_id: '1192', shopify_shipping_collected_cents: null, shipping_cost_cents: 0 },
      { ...shippedOrder('wholesale', date), shopify_shipping_collected_cents: 600, shipping_cost_cents: 0 },
    ];
    const orderItems = [
      { ...shippedLine({ grossProfitCents: -150, id: 'coffee', orderId: 'shopify', productId: 'coffee', productName: 'Coffee', revenueCents: 2000 }), cogs_material_cents: 1450, cogs_product_cents: 1450, cogs_shipping_cents: 700 },
      { ...shippedLine({ grossProfitCents: -263, id: 'tea', orderId: 'shopify', productId: 'tea', productName: 'Tea', revenueCents: 998 }), cogs_material_cents: 910, cogs_product_cents: 910, cogs_shipping_cents: 351 },
      shippedLine({ grossProfitCents: 200, id: 'legacy-coffee', orderId: 'legacy', productId: 'coffee', productName: 'Coffee', revenueCents: 1000 }),
      shippedLine({ grossProfitCents: 200, id: 'wholesale-coffee', orderId: 'wholesale', productId: 'coffee', productName: 'Coffee', revenueCents: 1000 }),
    ];
    const input = { centers: [], orderItems, orders, products: [], productionRuns: [] };
    const rows = buildRecentOrderGpmRows(input);
    const shopify = rows.find((row) => row.id === 'shopify');
    expect(shopify).toMatchObject({ revenueCents: 3598, totalCogsCents: 3411, grossProfitCents: 187, lineCount: 2 });
    expect(shopify?.marginPercent).toBeCloseTo(5.1973, 3);
    expect(rows.filter((row) => row.id !== 'shopify').map((row) => row.revenueCents)).toEqual([1000, 1000]);
    expect(buildRecentOrderGpmRows({ ...input, productId: 'coffee' }).find((row) => row.id === 'shopify'))
      .toMatchObject({ revenueCents: 2400, totalCogsCents: 2150, grossProfitCents: 250 });
  });

  it('returns the newest shipped orders with gross profit dollars and margin percent', () => {
    const orders = [
      shippedOrder('older', '2026-07-01T12:00:00.000Z'),
      shippedOrder('newer', '2026-07-03T12:00:00.000Z'),
      { ...shippedOrder('unshipped', '2026-07-04T12:00:00.000Z'), shipped_at: null, status: 'New' },
    ];
    const orderItems = [
      shippedLine({ grossProfitCents: 4000, id: 'older-line', orderId: 'older', productId: 'coffee', productName: 'Coffee', revenueCents: 10000 }),
      shippedLine({ grossProfitCents: 15000, id: 'newer-line', orderId: 'newer', productId: 'coffee', productName: 'Coffee', revenueCents: 30000 }),
      shippedLine({ grossProfitCents: 9000, id: 'unshipped-line', orderId: 'unshipped', productId: 'coffee', productName: 'Coffee', revenueCents: 10000 }),
    ];

    const rows = buildRecentOrderGpmRows({
      centers: [{ id: 'center-1', name: 'Center 1' }],
      limit: 10,
      orderItems,
      orders,
      products: [{ id: 'coffee', name: 'Coffee', sku: 'COFFEE' }],
      productionRuns: [],
    });

    expect(rows.map((row) => row.id)).toEqual(['newer', 'older']);
    expect(rows[0]).toMatchObject({
      centerName: 'Center 1',
      estimatedLineCount: 0,
      grossProfitCents: 15000,
      lineCount: 1,
      marginPercent: 50,
      revenueCents: 30000,
      totalCogsCents: 15000,
    });
  });
});

describe('item profitability', () => {
  it('preserves bag-based Shopify and percentage-based wholesale donation snapshots', () => {
    const dashboard = buildProfitabilityDashboard({
      centers: [{ id: 'center-1', name: 'Center 1' }],
      inventoryItems: [],
      inventoryLots: [],
      nonInventoryExpenses: [],
      orderItems: [
        {
          ...shippedLine({ grossProfitCents: 2600, id: 'shopify-line', orderId: 'shopify-order', productId: 'coffee', productName: 'Coffee', revenueCents: 3600 }),
          qty: 2,
          unit_price_cents: 1800,
          cogs_donation_cents: 200,
          cogs_total_cents: 1200,
        },
        {
          ...shippedLine({ grossProfitCents: 6000, id: 'wholesale-line', orderId: 'wholesale-order', productId: 'coffee', productName: 'Coffee', revenueCents: 10000 }),
          cogs_donation_cents: 100,
          cogs_total_cents: 4100,
        },
      ],
      orders: [
        { ...shippedOrder('shopify-order', '2026-07-02T12:00:00.000Z'), center_id: null },
        shippedOrder('wholesale-order', '2026-07-02T12:00:00.000Z'),
      ],
      productionRunInputs: [],
      productionRuns: [],
      products: [{ id: 'coffee', name: 'Coffee', sku: 'COFFEE' }],
      rangeEndExclusive: new Date('2026-07-08T00:00:00.000Z'),
      rangeStart: new Date('2026-07-01T00:00:00.000Z'),
      shortageMovements: [],
    });

    expect(dashboard.current).toMatchObject({ donationCogsCents: 300, totalCogsCents: 5300, grossProfitCents: 8300 });
    expect(dashboard.itemRows[0]).toMatchObject({ donationCogsCents: 300, grossProfitAfterShippingCents: 8300 });
  });

  it('calculates average item price per raw coffee pound sold', () => {
    const dashboard = buildProfitabilityDashboard({
      centers: [{ id: 'center-1', name: 'Center 1' }],
      inventoryItems: [],
      inventoryLots: [],
      nonInventoryExpenses: [],
      orderItems: [
        {
          cogs_donation_cents: 0,
          cogs_estimated: false,
          cogs_fixed_cents: 0,
          cogs_labor_cents: 0,
          cogs_material_cents: 0,
          cogs_processing_fee_cents: 0,
          cogs_product_cents: 0,
          cogs_shipping_cents: 0,
          cogs_snapshot_at: '2026-07-02T00:00:00.000Z',
          cogs_total_cents: 0,
          cogs_unit_cents: 0,
          id: 'coffee-line',
          line_total_cents: 2000,
          order_id: 'coffee-order',
          product_id: 'coffee-product',
          product_name_snapshot: 'Coffee product',
          qty: 2,
          shipping_boxes_used: 1,
          unit_price_cents: 1000,
        },
      ],
      orders: [shippedOrder('coffee-order', '2026-07-02T12:00:00.000Z')],
      productionRunInputs: [],
      productionRuns: [],
      products: [{ id: 'coffee-product', name: 'Coffee product', sku: 'COF' }],
      rangeEndExclusive: new Date('2026-07-08T00:00:00.000Z'),
      rangeStart: new Date('2026-07-01T00:00:00.000Z'),
      recipes: [
        {
          output_qty: 4,
          product_id: 'coffee-product',
          product_recipe_components: [
            {
              component_role: 'raw_coffee',
              inventory_items: { item_type: 'raw_coffee' },
              quantity: 2,
              unit: 'lb',
            },
          ],
        },
      ],
      shortageMovements: [],
    });

    expect(dashboard.itemRows[0]?.coffeePoundsSold).toBeCloseTo(1);
    expect(dashboard.itemRows[0]?.averagePricePerPoundCents).toBeCloseTo(2000);
  });
});
