/**
 * Shared end-to-end scaffolding: a stubbed API and a booted application.
 *
 * Extracted so the accessibility suite can reach every screen without a third copy of
 * the bootstrap stubs. The existing specs keep their own local copies deliberately —
 * they were written against them and rewriting a passing suite to share a helper is a
 * change with risk and no benefit.
 *
 * **These stubs are for the screens-reachable suites only.** The full-stack suite
 * (`full-stack.spec.ts`) talks to a real backend and must never import from here; that
 * is the whole point of it.
 */

import { expect, type Page, type Route } from '@playwright/test';

export const API = '**/api/v1';

export const MONEY_POLICY = {
  version: 1,
  currency: 'INR',
  amount_scale: 2,
  unit_price_scale: 4,
  quantity_scale: 3,
  percent_scale: 3,
  rounding_mode: 'reject_fractional',
  round_grand_total_to_rupee: false,
  require_integral_amounts: true,
  display_decimal_places: 0,
};

export const COUNTER = {
  id: '0192f000-0000-7000-8000-00000000c001',
  code: 'C1',
  name: 'Counter 1',
  max_open_drafts: 4,
};

/** Every permission the back-office screens gate on. */
export const OWNER_PERMISSIONS = [
  // Kept after `Counters` left the navigation entirely: the permission still guards
  // `GET /admin/counters` and `PUT /admin/devices/{id}/counter` server-side, and an owner
  // stub that lacked it would no longer represent an owner.
  'admin.settings.manage',
  'billing.sale.finalize',
  'catalog.read',
  'catalog.write',
  'reports.sales.read',
  'reports.financial.read',
  'credit.read',
  'customer.manage',
  'inventory.adjust',
  'inventory.receive',
  'imports.manage',
];

export function json(route: Route, body: unknown, status = 200): Promise<void> {
  return route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
}

function session(permissions: string[], role: string) {
  return {
    access_token: 'e2e-token',
    token_type: 'bearer',
    expires_in: 900,
    user: { id: 'u1', full_name: 'Ravi', must_change_password: false },
    business: { id: 'b1', display_name: 'National Auto Spares' },
    branches: [{ id: 'br1', code: 'MAIN', name: 'Main' }],
    active_branch_id: 'br1',
    role,
    permissions,
    server_time: '2026-10-30T10:00:00+05:30',
  };
}

const PRODUCT = {
  id: 'p1',
  name: 'Tie Rod End Bolero',
  sku: 'TT-407-TR',
  barcode: null,
  brand: 'Allied',
  category: null,
  unit: { code: 'NOS', allows_fraction: false },
  default_selling_price: '1250.0000',
  stock: { branch_quantity: '4.000', as_of: '2026-10-30T10:00:00Z' },
  is_active: true,
  is_low_stock: true,
  hsn_code: null,
  match: { kind: 'sku_prefix', score: 80 },
};

/** One place in the godam > rack > shelf tree, in the shape of `LocationOut`. */
function place(
  id: string,
  kind: 'godam' | 'rack' | 'shelf',
  parentId: string | null,
  name: string,
  counts: { child_count: number; item_count: number },
) {
  return {
    id,
    kind,
    parent_id: parentId,
    name,
    sequence_no: 1,
    row_no: kind === 'shelf' ? 1 : null,
    column_no: kind === 'shelf' ? 1 : null,
    note: kind === 'godam' ? 'Behind the workshop' : null,
    ...counts,
  };
}

/** A part as the locations screen lists it, in the shape of `PlacedProductOut`. */
function placed(productId: string, name: string, placementCount: number) {
  return {
    product_id: productId,
    name,
    sku: null,
    stock_quantity: '4.000',
    reorder_level: '10.000',
    placement_count: placementCount,
  };
}

const ONE_PAGE = { next_cursor: null, has_more: false, limit: 200 };

const INVOICE_ROW = {
  id: 'inv-1',
  issued_at: '2026-10-30T10:15:00Z',
  customer_name: 'Ramesh Motors',
  counter: 'C1',
  is_credit: true,
  total: '5000',
  outstanding: '2000',
  amount_paid: '3000',
  status: 'issued',
  payment_status: 'partially_paid',
  due_date: '2026-11-15',
};

/** Install the full set of stubs the shell and every screen need to render. */
export async function stubApi(
  page: Page,
  permissions: string[] = OWNER_PERMISSIONS,
  role = 'owner',
): Promise<void> {
  const body = session(permissions, role);
  await page.route(`${API}/auth/refresh`, (route) => json(route, body));
  await page.route(`${API}/auth/login`, (route) => json(route, body));
  await page.route(`${API}/sync/bootstrap`, (route) =>
    json(route, {
      business_id: 'b1',
      branch_id: 'br1',
      counter: COUNTER,
      permissions,
      money_policy: MONEY_POLICY,
      settings: {},
      sync: {
        allowed_operation_types: ['draft.upsert', 'draft.delete', 'customer.upsert'],
        offline_finalisation: 'refused',
        max_batch_size: 100,
      },
      server_time: '2026-10-30T10:00:00+05:30',
      catalog_cursor: null,
    }),
  );
  await page.route(`${API}/sync/catalog**`, (route) =>
    json(route, { products: [], cursor: null, has_more: false, truncated: false }),
  );
  await page.route(`${API}/sync/operations`, (route) =>
    json(route, { results: [], server_time: '2026-10-30T10:00:00+05:30' }),
  );
  await page.route(`${API}/drafts**`, (route) => json(route, { items: [] }));
  await page.route(`${API}/products/search**`, (route) =>
    json(route, {
      items: [PRODUCT],
      page: { has_more: false, limit: 20, next_cursor: null },
    }),
  );

  // --- reports -------------------------------------------------------------
  await page.route(`${API}/invoices**`, (route) => json(route, { items: [INVOICE_ROW] }));
  await page.route(`${API}/reports/daily-sales**`, (route) =>
    json(route, {
      as_of: '2026-10-30T10:00:00Z',
      filters: { from: '2026-10-30', to: '2026-10-30' },
      bill_count: 7,
      net: '12345',
      collected: '9000',
      credit_sales: '3345',
      cash_sales: '9000',
      excluded: { cancelled_bill_count: 2 },
    }),
  );
  await page.route(`${API}/credit/customers**`, (route) =>
    json(route, {
      items: [
        {
          customer: { id: 'c1', name: 'Ramesh Motors', primary_phone: '9876543210' },
          outstanding: '2000',
          invoice_count: 5,
          open_invoice_count: 2,
          days_overdue: 12,
          ageing: { '0_30': '1000', '31_60': '1000' },
        },
      ],
      summary: { customer_count: 1, outstanding: '2000' },
    }),
  );

  // --- back office ---------------------------------------------------------
  await page.route(`${API}/inventory/balances**`, (route) =>
    json(route, {
      items: [
        {
          product_id: 'p1',
          name: 'Tie Rod End Bolero',
          quantity: '4.000',
          reorder_level: '10.000',
        },
      ],
      as_of: '2026-10-30T10:00:00Z',
    }),
  );
  await page.route(`${API}/inventory/movements**`, (route) =>
    json(route, { items: [], as_of: '2026-10-30T10:00:00Z' }),
  );
  // Inventory opens on "Where it is kept", which needs all three of these before it stops
  // saying "Loading". Left unstubbed they were answered by whatever happened to be on
  // port 8000: the suite passed on a developer's machine and failed on CI.
  await page.route(`${API}/locations`, (route) =>
    json(route, {
      items: [
        place('g1', 'godam', null, 'Godam 1', { child_count: 1, item_count: 1 }),
        place('r1', 'rack', 'g1', 'Rack 1', { child_count: 1, item_count: 1 }),
        place('s1', 'shelf', 'r1', 'R1S1', { child_count: 0, item_count: 1 }),
      ],
    }),
  );
  await page.route(`${API}/locations/*/items`, (route) =>
    json(route, { items: [placed('p1', 'Tie Rod End Bolero', 1)], page: ONE_PAGE }),
  );
  await page.route(`${API}/locations/unplaced`, (route) =>
    json(route, { items: [placed('p2', 'Brake Pad Alto', 0)], page: ONE_PAGE }),
  );
  await page.route(`${API}/locations/awaiting-placement`, (route) =>
    json(route, { items: [placed('p3', 'Clutch Wire Ace', 0)], page: ONE_PAGE }),
  );
  await page.route(`${API}/locations/for-products**`, (route) =>
    json(route, { items: [] }),
  );
  await page.route(`${API}/products/*/images`, (route) =>
    json(route, {
      items: [],
      configured: false,
      max_bytes: 5 * 1024 * 1024,
      allowed_mime_types: ['image/jpeg', 'image/png', 'image/webp'],
    }),
  );
  await page.route(`${API}/inventory/new-items`, (route) =>
    json(route, {
      items: [
        {
          product_id: 'p3',
          name: 'Clutch Wire Ace',
          selling_price: '250.0000',
          quantity_sold: '2.000',
          quantity: '0.000',
        },
      ],
      as_of: '2026-10-30T10:00:00Z',
    }),
  );
  await page.route(`${API}/products/deleted`, (route) =>
    json(route, {
      items: [
        {
          product_id: 'p4',
          name: 'Old Horn 12V',
          sku: null,
          default_selling_price: '300.0000',
          quantity: '1.000',
          deleted_at: '2026-10-28T10:00:00Z',
          days_left: 8,
        },
      ],
      recovery_days: 10,
    }),
  );
  await page.route(`${API}/suppliers`, (route) =>
    json(route, { items: [{ id: 's1', name: 'Sri Balaji Auto Parts', phone: null }] }),
  );
  await page.route(`${API}/purchases**`, (route) =>
    json(route, {
      items: [
        {
          id: 'pu1',
          supplier_id: 's1',
          supplier_name: 'Sri Balaji Auto Parts',
          supplier_document_number: 'SB/2026/118',
          document_date: '2026-10-28',
          status: 'draft',
          subtotal: '12000.00',
          total: '12000.00',
          line_count: 3,
        },
      ],
    }),
  );
  // The customer **directory** (`GET /customers`). It carries a `page` block, because
  // it is keyset-paged — a stub without one is a stub that cannot catch a paging bug,
  // and the screen reads `page.next_cursor` to decide whether to offer "Show more".
  await page.route(`${API}/customers**`, (route) =>
    json(route, {
      items: [
        {
          id: 'c1',
          name: 'Rakesh Motors',
          business_name: 'Rakesh Transport',
          primary_phone: '9876543210',
          phones: ['9876543210'],
          vehicles: ['KA01AB1234'],
          address_lines: [],
          default_mechanic_name: null,
          credit_terms_days: 30,
          credit_limit: '50000.00',
          is_active: true,
        },
      ],
      page: { next_cursor: null, has_more: false, limit: 50 },
    }),
  );
  await page.route(`${API}/imports**`, (route) => json(route, { items: [] }));
  // `{ notifications: [] }`, matching the real `GET /notifications` shape
  // (`api/v1/notifications.py`) — this stub predates the notification bell that
  // actually reads it, and `{ items: [] }` silently went unexercised until that
  // screen started parsing the response for real.
  await page.route(`${API}/notifications**`, (route) =>
    json(route, { notifications: [] }),
  );
  // NAS-NEW-01: `AppShell` now calls `GET /orders` once per session, for the
  // persistent sidebar panel — not only when the owner actually opens the Orders
  // screen, which is the only time this fixture needed to answer it before. Left
  // unstubbed, the request never resolves (nothing here or on a real backend ever
  // answers it in this fully-mocked environment), which silently exhausts the
  // browser's per-origin connection limit: every *other* same-origin request,
  // including `injectAxe`'s dynamically-added `<script>` tag, queues behind a slot
  // that never frees and times out looking unrelated to orders entirely.
  await page.route(`${API}/orders**`, (route) => json(route, { items: [] }));
}

/** Boot the built application and wait until the counter is actually usable. */
export async function openApp(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('button', { name: /Print Bill/ })).toBeVisible({
    timeout: 20_000,
  });
}

/** The screens reachable from the shell, by the tab that opens them. */
export const SCREENS = [
  'Stock',
  'Purchases',
  'Customers',
  'Daily Bills',
  'Credit Bills',
  'Imports',
] as const;
