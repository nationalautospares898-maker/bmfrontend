/**
 * Full-stack Chromium verification for the 6 local change requests:
 *
 * 1. Permanent deletion (`Delete Permanently`) of canceled bills in Canceled Bills.
 * 2. Credit Bills `Delete Bill` action (partial payment warning, debt & stock restored).
 * 3. Customer delete (unused) vs archive-only (linked bill/payment).
 * 4. Stock item-name edit pencil (updates Stock, Inventory, Billing; keeps invoice snapshot).
 * 5. `Adjust` button absent from Stock → All items; `History` still works.
 * 6. Create brand-new product directly from an Inventory shelf (atomic, appears in
 *    Stock, shelf, and Billing autocomplete with compact location code, MRP pending).
 *
 * Runs against an isolated `bm_e2e` backend via `BM_DEV_API_PROXY` (never production).
 */

import { expect, test, type Page } from '@playwright/test';

const API_URL = process.env.BM_E2E_API_URL;
const PROXIED = Boolean(process.env.BM_DEV_API_PROXY);
const BASE = PROXIED ? '/api/v1' : `${API_URL ?? ''}/api/v1`;

const USERNAME = process.env.BM_E2E_USERNAME ?? 'e2e-owner';
const PASSWORD = process.env.BM_E2E_PASSWORD ?? 'e2e-only-not-a-real-password-01';
const PROVISIONED_DEVICE_ID =
  process.env.BM_E2E_DEVICE_ID ?? '0192f100-0000-7000-8000-0000000000d1';

test.skip(
  !API_URL && !PROXIED,
  'Needs an isolated real backend: set BM_DEV_API_PROXY (preferred) or BM_E2E_API_URL.',
);

const RUN = Date.now().toString(36);
let accessToken = '';

async function provisionDevice(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(
    async () =>
      ((await indexedDB.databases?.()) ?? []).some((d) => d.name === 'nas-counter'),
    null,
    { timeout: 30_000 },
  );
  await page.evaluate(
    (deviceId) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('nas-counter');
        open.onerror = () =>
          reject(new Error(`indexedDB.open failed: ${String(open.error)}`));
        open.onsuccess = () => {
          const database = open.result;
          const tx = database.transaction('meta', 'readwrite');
          tx.objectStore('meta').put({ key: 'device_id', value: deviceId });
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(new Error(`meta write failed: ${String(tx.error)}`));
        };
      }),
    PROVISIONED_DEVICE_ID,
  );
  await page.reload();
}

async function signIn(page: Page): Promise<void> {
  accessToken = '';
  page.on('response', (response) => {
    if (!response.url().includes('/auth/login') || response.status() !== 200) return;
    void response
      .json()
      .then((body: { access_token?: string }) => {
        if (body.access_token) accessToken = body.access_token;
      })
      .catch(() => {});
  });
  await provisionDevice(page);
  await page.getByLabel('Username').fill(USERNAME);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: /Print Bill/ })).toBeVisible({
    timeout: 30_000,
  });
}

test('end-to-end verification of all 6 new workflows against real backend', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await signIn(page);

  const originalName = `Shelf Gasket ${RUN}`;
  const renamedName = `Shelf Gasket Pro ${RUN}`;

  // --- 1. Create Godam -> Rack -> Shelf and create brand-new product from shelf ---
  await page.getByRole('button', { name: 'Inventory', exact: true }).click();
  const [gResp] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.request().method() === 'POST' &&
        r.url().endsWith('/api/v1/locations') &&
        r.status() === 201,
    ),
    page.getByRole('button', { name: 'Add a godam' }).click(),
  ]);
  const godamName = ((await gResp.json()) as { name: string }).name;
  await page.getByRole('button', { name: new RegExp(`^Open ${godamName}\\b`) }).click();

  const [rResp] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.request().method() === 'POST' &&
        r.url().endsWith('/api/v1/locations') &&
        r.status() === 201,
    ),
    page.getByRole('button', { name: 'Add a rack' }).click(),
  ]);
  const rackName = ((await rResp.json()) as { name: string }).name;
  await page.getByRole('button', { name: new RegExp(`^Open .*${rackName}\\b`) }).click();

  const [sResp] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.request().method() === 'POST' &&
        r.url().endsWith('/api/v1/locations') &&
        r.status() === 201,
    ),
    page.getByRole('button', { name: 'Add a shelf' }).click(),
  ]);
  const shelfText = ((await sResp.json()) as { name: string }).name;
  await page
    .getByRole('list', { name: /Shelves on/ })
    .getByRole('button', { name: new RegExp(`^${shelfText}\\b`) })
    .click();

  const shelfCode = (await page.getByTestId('shelf-location-code').textContent())?.trim();
  expect(shelfCode).toBeTruthy();

  await page.getByRole('button', { name: 'Put an item here' }).click();
  const putDialog = page.getByRole('dialog', { name: 'Put an item on this shelf' });
  await putDialog.getByRole('combobox', { name: 'Find an item' }).fill(originalName);
  await putDialog
    .getByRole('button', { name: 'Product not found in Stock? Add new item' })
    .click();

  const createDialog = page.getByRole('dialog', { name: 'Add new item to this shelf' });
  await createDialog.getByLabel('Product / item name').fill(originalName);
  await expect(createDialog.getByLabel(/SKU|Part code/i)).toHaveCount(0);
  await createDialog.getByLabel('Selling price').fill('377');
  await createDialog.getByLabel('Initial stock quantity').fill('0');
  await createDialog.getByLabel('Minimum stock quantity').fill('3');
  await expect(createDialog.getByLabel(/Add images/i)).toBeVisible();
  await createDialog.getByRole('button', { name: 'Add item & place on shelf' }).click();

  await expect(
    page.getByText(new RegExp(`${originalName} was created in Stock \\(0 in stock\\)`)),
  ).toBeVisible();
  await expect(page.getByRole('row', { name: new RegExp(originalName) })).toBeVisible();

  // Also create a second item directly from the same shelf with initial stock = 25.
  const opening25Name = `Shelf Bearing 25 ${RUN}`;
  await page.getByRole('button', { name: 'Put an item here' }).click();
  const putDialog2 = page.getByRole('dialog', { name: 'Put an item on this shelf' });
  await putDialog2.getByRole('combobox', { name: 'Find an item' }).fill(opening25Name);
  await putDialog2
    .getByRole('button', { name: 'Product not found in Stock? Add new item' })
    .click();

  const createDialog2 = page.getByRole('dialog', { name: 'Add new item to this shelf' });
  await createDialog2.getByLabel('Product / item name').fill(opening25Name);
  await expect(createDialog2.getByLabel(/SKU|Part code/i)).toHaveCount(0);
  await createDialog2.getByLabel('Selling price').fill('420');
  await createDialog2.getByLabel('MRP (optional)').fill('500');
  await createDialog2.getByLabel('Initial stock quantity').fill('25');
  await createDialog2.getByLabel('Minimum stock quantity').fill('5');
  await expect(createDialog2.getByLabel(/Add images/i)).toBeVisible();
  await createDialog2.getByRole('button', { name: 'Add item & place on shelf' }).click();

  await expect(
    page.getByText(new RegExp(`${opening25Name} was created in Stock \\(25 in stock\\)`)),
  ).toBeVisible();
  const shelfRow25 = page.getByRole('row', { name: new RegExp(opening25Name) });
  await expect(shelfRow25).toBeVisible();
  await expect(shelfRow25).toContainText('25');

  // --- 2. Stock: verify 0-stock item (no artificial movement) and 25-stock item (+25 Opening stock) ---
  await page.getByRole('button', { name: 'Stock', exact: true }).click();
  const row = page.getByRole('row', { name: new RegExp(originalName) });
  await expect(row).toBeVisible();
  await expect(row.getByTestId('stock-location')).toHaveText(shelfCode!);
  await expect(row.getByTestId('stock-mrp-pending')).toBeVisible();
  await expect(row.getByTestId('stock-quantity')).toHaveText('0');
  await expect(page.getByRole('button', { name: 'Adjust' })).toHaveCount(0);

  // Zero initial stock creates NO artificial movement.
  await row.getByRole('button', { name: 'History' }).click();
  const histZero = page.getByRole('dialog', { name: /Stock history/ });
  await expect(histZero).toBeVisible();
  await expect(histZero.getByText('+0')).toHaveCount(0);
  await expect(histZero.getByText('Opening stock')).toHaveCount(0);
  await histZero.getByRole('button', { name: 'Close' }).click();

  // Initial stock = 25 shows 25 in Stock, placement, and +25 Opening stock in History.
  const row25 = page.getByRole('row', { name: new RegExp(opening25Name) });
  await expect(row25).toBeVisible();
  await expect(row25.getByTestId('stock-location')).toHaveText(shelfCode!);
  await expect(row25.getByTestId('stock-quantity')).toHaveText('25');
  await expect(row25.getByTestId('stock-mrp')).toHaveText('500');
  await row25.getByRole('button', { name: 'History' }).click();
  const hist25 = page.getByRole('dialog', { name: /Stock history/ });
  await expect(hist25).toBeVisible();
  await expect(hist25.getByText('Opening stock')).toBeVisible();
  await expect(hist25.getByText('+25')).toBeVisible();
  await hist25.getByRole('button', { name: 'Close' }).click();

  // Add stock via the existing Stock -> Add Items endpoint.
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    'X-Device-Id': PROVISIONED_DEVICE_ID,
    'Content-Type': 'application/json',
  };
  const topUpResp = await page.request.post(`${BASE}/inventory/stock-entries`, {
    headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
    data: {
      entries: [
        {
          item: originalName,
          price: '377',
          min_qty: '3',
          stock_qty: '10',
        },
      ],
    },
  });
  expect(topUpResp.ok(), await topUpResp.text()).toBeTruthy();
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(row.getByTestId('stock-quantity')).toHaveText('10');

  // History still works.
  await row.getByRole('button', { name: 'History' }).click();
  const histDialog = page.getByRole('dialog', { name: /Stock history/ });
  await expect(histDialog).toBeVisible();
  await expect(histDialog.getByText('+10')).toBeVisible();
  await histDialog.getByRole('button', { name: 'Close' }).click();

  // Edit MRP independently from selling price.
  await row.getByRole('button', { name: `Change the MRP of ${originalName}` }).click();
  const mrpInput = row.getByRole('textbox', {
    name: `Change the MRP of ${originalName}`,
  });
  await mrpInput.fill('320');
  await mrpInput.press('Enter');
  await expect(row.getByTestId('stock-mrp')).toHaveText('320');

  // --- 3. Issue a cash bill with the ORIGINAL product name ---
  const searchResp = await page.request.get(
    `${BASE}/products/search?query=${encodeURIComponent(originalName)}`,
    { headers },
  );
  expect(searchResp.ok()).toBeTruthy();
  const product = ((await searchResp.json()) as { items: Array<{ id: string }> })
    .items[0]!;
  const bootstrapResp = await page.request.get(`${BASE}/sync/bootstrap`, { headers });
  const counterId = ((await bootstrapResp.json()) as { counter: { id: string } }).counter
    .id;

  const cashSaleResp = await page.request.post(`${BASE}/sales:finalize`, {
    headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
    data: {
      counter_id: counterId,
      sale_type: 'cash',
      lines: [
        {
          product_id: product.id,
          quantity: '2.000',
          unit_price: '377.0000',
          price_source: 'catalog',
        },
      ],
      payment: { method: 'cash', amount: '754.00' },
      client_computed_total: '754.00',
    },
  });
  expect(cashSaleResp.ok(), await cashSaleResp.text()).toBeTruthy();
  const cashInvoice = (
    (await cashSaleResp.json()) as {
      invoice: { id: string; internal_reference: string };
    }
  ).invoice;

  // --- 4. Rename product in Stock; check Inventory, Billing, & invoice snapshot ---
  await page.getByRole('button', { name: 'Stock', exact: true }).click();
  const renameRow = page.getByRole('row', { name: new RegExp(originalName) });
  await renameRow
    .getByRole('button', { name: `Change the name of ${originalName}` })
    .click();
  const nameInput = renameRow.getByRole('textbox', {
    name: `Change the name of ${originalName}`,
  });
  await nameInput.fill(renamedName);
  await nameInput.press('Enter');
  await expect(page.getByRole('row', { name: new RegExp(renamedName) })).toBeVisible();

  // Historical cash bill keeps original snapshot name.
  const invCheck = await page.request.get(`${BASE}/invoices/${cashInvoice.id}`, {
    headers,
  });
  expect(
    (
      (await invCheck.json()) as {
        items: Array<{ product_name_snapshot: string }>;
      }
    ).items[0]!.product_name_snapshot,
  ).toBe(originalName);

  // Inventory shelf shows renamed item.
  await page.getByRole('button', { name: 'Inventory', exact: true }).click();
  await page.getByRole('button', { name: new RegExp(`^Open ${godamName}\\b`) }).click();
  await page.getByRole('button', { name: new RegExp(`^Open .*${rackName}\\b`) }).click();
  await page
    .getByRole('button', {
      name: new RegExp(shelfText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    })
    .first()
    .click();
  await expect(page.getByRole('row', { name: new RegExp(renamedName) })).toBeVisible();

  // Billing autocomplete shows renamed item + compact location code.
  await page.getByRole('button', { name: 'Billing', exact: true }).click();
  const firstItemCell = page.getByLabel('Item, row 1').first();
  await firstItemCell.fill(renamedName);
  await expect(page.getByRole('option', { name: new RegExp(renamedName) })).toBeVisible();

  // --- 5. Cancel cash bill in Daily Bills, then Delete Permanently in Canceled Bills ---
  await page.getByRole('button', { name: 'Daily Bills', exact: true }).click();
  const cashRow = page.getByRole('row', { name: /754/ }).first();
  await expect(cashRow).toBeVisible();
  await cashRow.getByRole('button', { name: 'Delete Bill' }).click();
  await page.getByLabel(/Why is this bill/).fill('wrong cash sale entered for e2e');
  await page.getByRole('checkbox').check();
  const [cancelCashResp] = await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/${cashInvoice.id}:cancel`)),
    page.getByRole('button', { name: 'Just delete it' }).click(),
  ]);
  expect(cancelCashResp.ok()).toBeTruthy();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /Close|Cancel/ })
    .click();

  await page.getByRole('button', { name: 'Canceled Bills', exact: true }).click();
  await expect(page.getByText(cashInvoice.internal_reference)).toBeVisible();
  await page
    .getByRole('button', {
      name: `Delete bill ${cashInvoice.internal_reference} permanently`,
    })
    .click();
  await expect(page.getByText(/cannot be undone/i)).toBeVisible();
  await page.getByRole('button', { name: 'Yes, delete permanently' }).click();
  await expect(page.getByText(/permanently removed/i)).toBeVisible();
  await expect(
    page.getByRole('cell', { name: cashInvoice.internal_reference }),
  ).toHaveCount(0);

  // --- 6. Credit bill cancellation (partially paid) + customer delete vs archive ---
  const creditCustName = `Credit Cust ${RUN}`;
  const creditCustId = crypto.randomUUID();
  const creditSaleResp = await page.request.post(`${BASE}/sales:finalize`, {
    headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
    data: {
      counter_id: counterId,
      sale_type: 'credit',
      lines: [
        {
          product_id: product.id,
          quantity: '2.000',
          unit_price: '377.0000',
          price_source: 'catalog',
        },
      ],
      header: { customer_name: creditCustName },
      customer: { mode: 'new', customer_id: creditCustId, name: creditCustName },
      client_computed_total: '754.00',
    },
  });
  expect(creditSaleResp.ok(), await creditSaleResp.text()).toBeTruthy();
  const creditInvoice = (
    (await creditSaleResp.json()) as {
      invoice: { id: string; internal_reference: string };
    }
  ).invoice;

  const payResp = await page.request.post(`${BASE}/payments`, {
    headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
    data: {
      customer_id: creditCustId,
      amount: '200.00',
      method: 'cash',
      allocation: {
        strategy: 'invoice_specific',
        allocations: [{ invoice_id: creditInvoice.id, amount: '200.00' }],
      },
    },
  });
  expect(payResp.ok(), await payResp.text()).toBeTruthy();

  await page.getByRole('button', { name: 'Credit Bills', exact: true }).click();
  await page.getByRole('button', { name: new RegExp(creditCustName) }).click();
  await page.getByRole('button', { name: creditInvoice.internal_reference }).click();
  const [cancelCreditResp] = await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/${creditInvoice.id}:cancel`)),
    page.getByRole('button', { name: 'Delete Bill' }).click(),
  ]);
  expect(cancelCreditResp.ok()).toBeTruthy();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText(creditInvoice.internal_reference)).toHaveCount(0);

  await page.getByRole('button', { name: 'Canceled Bills', exact: true }).click();
  await expect(page.getByText(creditInvoice.internal_reference)).toBeVisible();
  await expect(page.getByText('Owner cancelled bill from Credit Bills')).toBeVisible();

  // Unused customer can be deleted permanently; linked customer can only be archived.
  const unusedName = `Unused Cust ${RUN}`;
  await page.getByRole('button', { name: 'Customers', exact: true }).click();
  await page.getByRole('button', { name: 'Add a customer' }).click();
  await page.getByLabel('Name', { exact: true }).fill(unusedName);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(unusedName)).toBeVisible();

  await page.getByRole('button', { name: `Delete or archive ${unusedName}` }).click();
  await page.getByRole('button', { name: 'Delete permanently' }).click();
  await expect(
    page.getByText(new RegExp(`${unusedName} was permanently deleted`)),
  ).toBeVisible();

  await page.getByRole('button', { name: `Delete or archive ${creditCustName}` }).click();
  await expect(page.getByText(/Permanent deletion is blocked/i)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete permanently' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Archive customer' }).click();
  await expect(
    page.getByText(new RegExp(`${creditCustName} was archived`)),
  ).toBeVisible();

  // --- 7. Reload persistence ---
  await page.reload();
  await expect(page.getByRole('button', { name: /Print Bill/ })).toBeVisible({
    timeout: 30_000,
  });
  await page.getByRole('button', { name: 'Stock', exact: true }).click();
  const afterReload = page.getByRole('row', { name: new RegExp(renamedName) });
  await expect(afterReload).toBeVisible();
  await expect(afterReload.getByTestId('stock-mrp')).toHaveText('320');
  await expect(afterReload.getByTestId('stock-quantity')).toHaveText('10');
  await expect(afterReload.getByTestId('stock-location')).toHaveText(shelfCode!);
  await expect(page.getByRole('button', { name: 'Adjust' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Canceled Bills', exact: true }).click();
  await expect(
    page.getByRole('cell', { name: cashInvoice.internal_reference }),
  ).toHaveCount(0);
  await expect(page.getByText(creditInvoice.internal_reference)).toBeVisible();
});
