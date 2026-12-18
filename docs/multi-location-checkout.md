# Multi-location checkout

**Agreed workflow** · Each location gets its own product mix, order number and invoice when billable. The customer reviews everything together, submits once and gets one confirmation listing every order number.

**Local implementation** · Multi-location checkout supports one-time orders across saved delivery locations in the same company. Existing single-location checkout and recurring schedules remain available. A buyer with several addresses can schedule an eligible order for one location at a time.

## Local verification

Apply the [database migration and deployment steps](../db/README.md#multi-location-checkout) before using the new checkout in a shared environment. The database tests in that guide run in isolation and cover a checkout with 17 orders and 119 lines.

The standard browser suite renders the portal components in Chromium at four viewport widths. The extended suite uses Playwright WebKit and Chromium to cover touch input, portrait and landscape phones, tablets and laptops. Both use simulated accounts, intercept all requests and need no running web server.

```bash
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
nvm use
RUN_LIVE_SUPABASE_TEST=0 npm run check
PLAYWRIGHT_BASE_URL=https://checkout.test npm run test:e2e -- tests/e2e/location-checkout.spec.ts tests/e2e/location-customer.spec.ts tests/e2e/location-receipt.spec.ts tests/e2e/checkout-confirmation.spec.ts tests/e2e/customer-stock.spec.ts tests/e2e/portal-locations.spec.ts --workers=3
npm run test:e2e -- --config playwright.checkout.config.ts
```

### Buyer walkthroughs

| Scenario | Expected outcome |
| --- | --- |
| Order for all 17 locations | Add different products, type quantities 12 through 28, reload, remove the final order and undo. One submission contains 340 units across 17 destinations with a combined subtotal of $14,800 in the sample catalog. |
| Restock using previous orders | Preview 119 lines across 17 destinations. Exclude a location or fill empty carts without changing an existing cart. |
| Leave review to add products | Shop for Branch 16 and return to its expanded row. Each browser tab keeps its own active destination while sharing quantities. |
| Correct a problem | Jump from the disabled checkout button to the affected order. Adjust shared inventory, correct a typed quantity or reassign a retired address. Undo restores the prior items, notes and repeat selection. |
| Add or remove an address | Preserve an existing order when going from one address to many or back. Ask the buyer where unassigned items belong before submitting. |
| Confirm the order | Verify the combined total, one link per order and the destination, notes and products. Reload a past receipt without clearing a newer cart. |

Before rollout, test simultaneous submissions from two database sessions and verify delivery of one buyer confirmation, individual shipments and invoice matching in a test environment. The local browser fixtures intercept form submissions and the isolated database uses one PostgreSQL session.

## Working through 17 locations

**Design target** · A buyer can order for any subset of 17 locations or all of them. Two carts can have zero products in common. All locations can choose from the company's existing approved product list at its negotiated prices. Separate product restrictions or prices by location would require additional catalog rules.

1. **Find a location.** List all active addresses already saved in Account. Support searching by name or street and filtering by **All**, **With items** or **Empty**. Show counts, each populated cart's subtotal and a clear marker on the active location. Keep a stable order. Preserve drafts during address edits.
2. **Shop for that destination.** Keep the location name and street visible. New carts start empty. Search the entire catalog or filter by category. Give each available product an explicit **Add** action. Buyers can type quantities, use +/−, remove lines and enter delivery notes. All changes affect only the selected location.
3. **Move on without saving manually.** Autosave changes in this browser. **Next empty** goes directly to the next empty location. Switching back restores products, quantities and notes. Clear product filters on switch to expose the full selection. Show “3 of 17 locations with items” and the combined subtotal throughout. A buyer can skip any number of locations.
4. **Review together.** Show one compact row per populated location with name, address, item summary and subtotal. Expand to inspect the order. Edit a location and return to review in the same place. Allow removal with undo. Identify empty locations that will be skipped. Show the combined subtotal, separate billing terms and one button such as **Place 3 orders**. Highlight any address or stock issue at the affected location.
5. **Confirm once.** Present one confirmation page and one customer email with the combined subtotal, each location, its items, subtotal and linked order number. Show and allow searching by location in history and the staff queue. Include the destination in shipping notices. Each order can ship independently.

### Desktop and phone

- **Desktop** · Put all 17 locations in one independently scrolling left column. Keep search and filters fixed above the list. Preserve the list position while editing a cart. When the buyer chooses a location or uses **Next empty**, scroll just enough to show the active row. Keep the catalog, current cart and combined review action in place. Support keyboard navigation and restore focus after edits.
- **Phone** · Pin the active name and address above the catalog. Tap to open a searchable location picker. Switch between **Products** and **In cart** with a count. Keep the combined review action within reach at the bottom. Use full-width review rows with expandable details.
- **Single destination** · Keep the existing short path for customers with one or no saved locations. A previously selected location that becomes inactive needs explicit correction.

### Example using three of the 17 locations

| Delivery | Products | Subtotal | Delivery notes |
| --- | --- | ---: | --- |
| Downtown | 3 × House blend at $50, 1 × Espresso at $55 | $205 | Side entrance |
| West End | 2 × Medium roast K-Cups at $42, 1 × Black tea at $24 | $108 | Leave at reception |
| Riverside | 1 × Decaf filter packs at $86 | $86 | |
| **Combined** | **3 orders · 14 empty locations skipped** | **$399** | |

These sample carts share no products. Adding tea at Downtown or removing it at West End changes only the selected order.

### Time saver for repeat purchases

Offer **Use last orders** as an optional shortcut once locations have ordered. Preview how many empty carts can be filled with their own previous items at today's prices. Require a deliberate confirmation to fill the drafts. Allow undo before further edits. Buyers can still edit every cart before submitting.

- Read each location's last eligible order by saved location ID. The current company-wide last order would give the wrong mix to other sites.
- Skip populated carts, locations without history and inactive destinations. Leave delivery notes, billing details and recurring settings out of copied items. Flag unavailable products and stock conflicts for review.
- If the buyer wants identical items, copying from another named draft can be a secondary action. Both carts stay independently editable.

## Billing and repeat orders

- **Keep existing billing per order.** No payment is collected at checkout. When a location ships, QuickBooks may invoice it or charge the saved payment method. Make the possibility of separate charges explicit before submission. A delivery consisting entirely of eligible prepaid stock keeps its billing exemption. The checkout summary never enters sales, fulfillment or billing as another order.
- **Start with one-time multi-location orders.** Keep recurring checkout for eligible single orders and preserve existing schedules. If someone adds a second location after selecting recurrence, explain the change and let them choose whether to continue as one-time or keep their single recurring order.
- **Reorder by destination.** Use the original active location as a suggestion, show the target by name and apply merge or replace only there. Ask for a destination if the original is unavailable.

## Implementation sequence

| Step | Work | Main changes |
| --- | --- | --- |
| 1. Drafts | Load company locations on Restock. Store a versioned draft per login and company in this browser, with a location ID, items and notes per section. Track quantities by location and product. Import an existing cart once and ask where it goes if ambiguous. | `lib/portal-restock-loader.ts`, `lib/cart.ts`, `lib/cart-store.ts`, `components/cart-client.tsx` |
| 2. Order placement | Add a checkout record and a link from the regular orders. Extend the existing authenticated submit route to accept grouped orders and call one database function in one transaction. Preserve the single-order path and existing submission IDs. | `db/migrations/`, `lib/supabase/schema.ts`, `app/portal/checkout/submit-order.ts`, `app/portal/checkout/submit/route.ts` |
| 3. Restock and review | Load one catalog and fetch per-location last orders in bulk. Render one active product list. Add location search, next empty, grouped review, location-specific errors and one submit button. Keep both review URLs working. | `components/portal-restock-workspace.tsx`, `components/checkout-form.tsx`, `lib/checkout-submission.ts` |
| 4. Confirmation and operations | Load confirmation by checkout ID with company access checks, independently of paginated history. Send one customer summary and retain per-order staff alerts and shipment updates. Label history and reorder actions with the location. | `app/portal/orders/`, `components/order-confirmation.tsx`, `lib/email.ts`, `components/admin-order-workspace.tsx`, `lib/order-queue.ts` |

## What must hold before launch

- **A 17-location rehearsal passes.** On desktop and phone, find the 17th site by street, give it a different product, reload, switch back and verify its draft. Test the three-site example and all 17 locations with seven products each. The current 100-line limit applies per order, so 119 lines across 17 orders must work. Try filling remaining locations from their own histories without overwriting an existing draft. Verify one submission produces 17 orders, one confirmation, separate billing for each eligible order and no additional parent sale.
- **All destinations succeed together.** Verify company membership and every distinct active location on the server. Recheck the reviewed address, product access and prices. Store each order's address and price snapshots. If a location disappears, never substitute the last address or the sole remaining address. Save no orders on a validation failure, keep the drafts and point to the affected section.
- **Shared stock stays within its limit.** Count every location and every variant drawing from the same prepaid batch. If 10 bags remain and the buyer requests 7 downtown and 5 at West End, show “12 requested, 10 available. Reduce by 2.” Let the buyer decide which order to change. Recheck under a database lock before committing.
- **Retries are safe.** Use one checkout ID per submission and unique submission IDs per order. Include destination, product, quantity and notes in the saved request identity. Retry an interrupted submission with the same ID and payload to retrieve the original result. Reject reuse with changed contents. Preserve the receipt if a staff member removes an order. Clear only a matching confirmed draft. Queue notifications once on successful commit and retry email failures independently.
- **Verify in isolation.** Extend cart and checkout unit tests, database rollback and concurrency tests, and mobile and desktop checkout fixtures. Include old carts, two tabs, address edits, a foreign location, overlapping stock, double-click, interrupted confirmation, and single-location recurrence. Ship one of two equal-value orders and verify only its inventory, tracking and billing change. Confirm the orders reconcile by ID and one first-order bonus is awarded where eligible.
- **Pilot with one multi-location account.** Verify the example from Restock through packing slips and billing in a test environment. Enable for a pilot company, then expand after confirming quantities, order counts and customer emails. Keep confirmation and retry lookup available if new grouped checkouts are paused.
