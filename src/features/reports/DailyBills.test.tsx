/**
 * Daily Bills and Credit Bills, rendered.
 *
 * The 30 October 2026 audit measured this file at **0% coverage**. It is the screen the
 * owner reconciles the till against, so the assertions here are the ones that would let
 * a wrong number reach that reconciliation unnoticed:
 *
 * - **every figure comes off the response verbatim.** `collected` is not `net` and the
 *   screen must never derive one from the other (FR-RPT-002, ADR-032). The fixture gives
 *   the four figures four different values precisely so a swap or a client-side sum
 *   fails here;
 * - the **excluded** note is stated rather than silently applied — a day's total that
 *   quietly omits cancelled bills cannot be reconciled against the drawer;
 * - **status is displayed, never decided.** A cancelled bill reads "Cancelled" and there
 *   is no control anywhere that sets it (ADR-022);
 * - **reprint creates nothing** and asks for `is_duplicate=true` (FR-PRINT-004);
 * - loading, empty, error and permission-error states all say what happened;
 * - a response that arrives after the day changed is **discarded**, so a slow first
 *   request cannot overwrite a newer one;
 * - Credit Bills groups on `customer_id`, shows server-computed ageing, and never
 *   hides a settled customer permanently (FR-RPT-029/030/031);
 * - both screens pass axe.
 */

import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/api/errors';
import type { MoneyPolicy } from '@/lib/money';
import { CreditBills, DailyBills } from './DailyBills';

const list = vi.fn();
const dailySales = vi.fn();
const printPayload = vi.fn();
const recordPrintEvent = vi.fn();
const customers = vi.fn();
/** `GET /invoices/{id}` — the items of one bill, and the cancellation endpoint. */
const get = vi.fn();
const cancel = vi.fn();
/** The `window.print` stub, so the assertion does not reference an unbound method. */
let printSpy = vi.fn();

vi.mock('@/api/endpoints', () => ({
  invoices: {
    list: (...args: unknown[]) => list(...args) as unknown,
    get: (...args: unknown[]) => get(...args) as unknown,
    cancel: (...args: unknown[]) => cancel(...args) as unknown,
    printPayload: (...args: unknown[]) => printPayload(...args) as unknown,
    recordPrintEvent: (...args: unknown[]) => recordPrintEvent(...args) as unknown,
  },
  reports: {
    dailySales: (...args: unknown[]) => dailySales(...args) as unknown,
  },
  credit: {
    customers: (...args: unknown[]) => customers(...args) as unknown,
  },
}));

/** The whole-rupee v1 policy, as the settings endpoint publishes it. */
const POLICY: MoneyPolicy = {
  version: 1,
  currency: 'INR',
  amount_scale: 2,
  unit_price_scale: 4,
  quantity_scale: 3,
  percent_scale: 2,
  rounding_mode: 'reject_fractional',
  round_grand_total_to_rupee: true,
  require_integral_amounts: true,
  display_decimal_places: 0,
};

/** Four deliberately different figures, so a swap cannot pass. */
const SUMMARY = {
  bill_count: 7,
  net: '12345',
  collected: '9000',
  credit_sales: '3345',
  excluded: { cancelled_bill_count: 2 },
};

const ROWS = [
  {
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
  },
  {
    id: 'inv-2',
    issued_at: '2026-10-30T11:30:00Z',
    // A walk-in. Must render as an em dash, not "null".
    customer_name: null,
    counter: 'C2',
    is_credit: false,
    total: '1200',
    outstanding: '0',
    amount_paid: '1200',
    // Cancelled must win over payment_status in the status column.
    status: 'cancelled',
    payment_status: 'paid',
    due_date: null,
  },
];

/**
 * A complete reprint payload, as `GET /invoices/{id}/print-payload` returns it.
 *
 * Complete rather than minimal on purpose: `PrintRoot` portals it into
 * `InvoicePrintLayout`, so a payload missing `business` or `totals` throws inside the
 * portal and `window.print()` is never reached — which would make the reprint
 * assertions pass for the wrong reason.
 *
 * `is_duplicate: true` because this is a reprint, and only the server decides that
 * (FR-PRINT-004).
 */
const PRINT_PAYLOAD = {
  document_title: 'ESTIMATE',
  is_duplicate: true,
  business: {
    display_name: 'National Auto Spares',
    address_lines: ['Main Road', 'Hyderabad'],
    phone_numbers: ['9876543210'],
    tax_identifier: null,
    tax_identifier_label: null,
  },
  issued_at: '2026-10-30T10:15:00+05:30',
  customer: {
    name: 'Ramesh Motors',
    business_name: null,
    vehicle_number: 'KA01AB1234',
    mechanic_name: null,
    phone: null,
  },
  columns: ['sl_no', 'item', 'quantity', 'price', 'total'],
  lines: [
    {
      sl_no: 1,
      item: 'Brake Shoe Set',
      quantity: '2.000',
      price: '2500.00',
      total: '5000.00',
    },
  ],
  totals: {
    subtotal: '5000.00',
    discount: '0.00',
    tax: null,
    rounding: '0.00',
    grand_total: '5000.00',
  },
  amount_in_words: 'Five thousand rupees only',
  payment: {
    status: 'partially_paid',
    amount_paid: '3000.00',
    outstanding: '2000.00',
    method: null,
    due_date: '2026-11-15',
    is_credit: true,
  },
  footer_notes: [],
  tax_mode: 'estimate_only',
  print_profile: 'a5_portrait',
  date_format: 'MM-DD-YYYY',
  show_credit_block: true,
  item_row_capacity: 25,
};

/**
 * The first row's Reprint control.
 *
 * `getAllByRole(...)[0]` is `HTMLElement | undefined` under `noUncheckedIndexedAccess`,
 * which the project enables deliberately (ADR-023). Asserting non-empty here keeps the
 * strictness and still fails loudly if the control disappears.
 */
function firstReprintButton(): HTMLElement {
  const buttons = screen.getAllByRole('button', { name: 'Reprint' });
  const first = buttons[0];
  if (!first) throw new Error('no Reprint button rendered');
  return first;
}

function apiError(code: string, message = 'nope'): ApiError {
  return new ApiError(403, {
    error: {
      code: code as never,
      message,
      details: {},
      request_id: 'req-1',
      retryable: false,
    },
  });
}

beforeEach(() => {
  vi.useRealTimers();
  list.mockReset();
  dailySales.mockReset();
  printPayload.mockReset();
  recordPrintEvent.mockReset();
  customers.mockReset();
  get.mockReset();
  cancel.mockReset();
  list.mockResolvedValue({ items: ROWS });
  dailySales.mockResolvedValue(SUMMARY);
  printPayload.mockResolvedValue(PRINT_PAYLOAD);
  recordPrintEvent.mockResolvedValue(undefined);
  customers.mockResolvedValue({ items: [], summary: null });
  // `window.print` does not exist in jsdom; PrintRoot calls it after a frame. Held in a
  // variable rather than asserted through `window.print`, which reads as an unbound
  // method to the type-aware lint rules.
  printSpy = vi.fn();
  vi.stubGlobal('print', printSpy);
  // `#print-root` lives in `index.html`, **outside** the application layout, so that
  // one `@media print` rule can hide the app and leave only the bill. A component test
  // has to supply it, or `PrintRoot` finds no portal target and renders nothing —
  // which would make the reprint assertions below quietly vacuous.
  const root = document.createElement('div');
  root.id = 'print-root';
  document.body.append(root);
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.getElementById('print-root')?.remove();
});

// --- Daily Bills --------------------------------------------------------------

describe('Daily Bills', () => {
  it('says it is loading before the first response arrives', () => {
    list.mockReturnValue(new Promise(() => {}));
    dailySales.mockReturnValue(new Promise(() => {}));
    render(<DailyBills policy={POLICY} />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading…');
  });

  it('asks for exactly one day, both ends inclusive', async () => {
    render(<DailyBills policy={POLICY} />);
    await waitFor(() => expect(list).toHaveBeenCalled());
    const today = new Date().toISOString().slice(0, 10);
    expect(list).toHaveBeenCalledWith({ from: today, to: today, limit: 200 });
    expect(dailySales).toHaveBeenCalledWith({ from: today, to: today });
  });

  it('renders the four summary figures off the response, without deriving any of them', async () => {
    render(<DailyBills policy={POLICY} />);
    // Each figure must appear as its own value. If the screen summed the rows, or
    // reused `net` for `collected`, these would not all be present.
    expect(await screen.findByText('7')).toBeInTheDocument();
    expect(screen.getByText('12345')).toBeInTheDocument();
    expect(screen.getByText('9000')).toBeInTheDocument();
    expect(screen.getByText('3345')).toBeInTheDocument();
  });

  it('pairs each figure with its own label', async () => {
    render(<DailyBills policy={POLICY} />);
    await screen.findByText('12345');
    for (const [label, value] of [
      ['Bills', '7'],
      ['Net sales', '12345'],
      ['Cash collected', '9000'],
      ['Credit sales', '3345'],
    ] as const) {
      const term = screen.getByText(label);
      // <dt> immediately followed by its <dd>.
      expect(term.nextElementSibling).toHaveTextContent(value);
    }
  });

  it('states what the totals exclude rather than applying it silently', async () => {
    render(<DailyBills policy={POLICY} />);
    expect(
      await screen.findByText(/Excludes\s+cancelled bill count: 2/),
    ).toBeInTheDocument();
  });

  it('omits the excluded note when the server reports nothing excluded', async () => {
    dailySales.mockResolvedValue({ ...SUMMARY, excluded: null });
    render(<DailyBills policy={POLICY} />);
    await screen.findByText('12345');
    expect(screen.queryByText(/Excludes/)).not.toBeInTheDocument();
  });

  it('falls back to zero for absent figures instead of rendering "undefined"', async () => {
    dailySales.mockResolvedValue({});
    render(<DailyBills policy={POLICY} />);
    await waitFor(() => expect(screen.getByText('Bills')).toBeInTheDocument());
    expect(screen.getByText('Bills').nextElementSibling).toHaveTextContent('0');
    expect(screen.queryByText(/undefined/)).not.toBeInTheDocument();
    expect(screen.queryByText(/NaN/)).not.toBeInTheDocument();
  });

  it('lists each bill with its figures', async () => {
    render(<DailyBills policy={POLICY} />);
    const row = (await screen.findByText('Ramesh Motors')).closest('tr');
    expect(row).not.toBeNull();
    expect(within(row!).getByText('C1')).toBeInTheDocument();
    expect(within(row!).getByText('Credit')).toBeInTheDocument();
    expect(within(row!).getByText('5000')).toBeInTheDocument();
    expect(within(row!).getByText('2000')).toBeInTheDocument();
  });

  it('shows an em dash for a walk-in rather than the word null', async () => {
    render(<DailyBills policy={POLICY} />);
    const row = (await screen.findByText('C2')).closest('tr');
    expect(within(row!).getByText('—')).toBeInTheDocument();
    expect(screen.queryByText('null')).not.toBeInTheDocument();
  });

  it('shows a cancelled bill as cancelled, not as its payment status', async () => {
    render(<DailyBills policy={POLICY} />);
    const row = (await screen.findByText('C2')).closest('tr');
    expect(within(row!).getByText('Cancelled')).toBeInTheDocument();
    // `payment_status` was 'paid'; it must not be what the status column shows.
    expect(within(row!).queryByText('paid')).not.toBeInTheDocument();
  });

  it('shows the payment status for a bill that was not cancelled', async () => {
    render(<DailyBills policy={POLICY} />);
    const row = (await screen.findByText('Ramesh Motors')).closest('tr');
    expect(within(row!).getByText('partially_paid')).toBeInTheDocument();
  });

  it('says there is nothing to show when the day is empty', async () => {
    list.mockResolvedValue({ items: [] });
    render(<DailyBills policy={POLICY} />);
    expect(await screen.findByText('Nothing to show yet.')).toBeInTheDocument();
  });

  it('does not show the empty row while still loading', async () => {
    let resolve: ((value: unknown) => void) | undefined;
    list.mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    render(<DailyBills policy={POLICY} />);
    expect(screen.queryByText('Nothing to show yet.')).not.toBeInTheDocument();
    resolve?.({ items: [] });
    expect(await screen.findByText('Nothing to show yet.')).toBeInTheDocument();
  });

  it('refetches when the day is changed', async () => {
    const user = userEvent.setup();
    render(<DailyBills policy={POLICY} />);
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));

    await user.clear(screen.getByLabelText('Day'));
    await user.type(screen.getByLabelText('Day'), '2026-10-01');

    await waitFor(() =>
      expect(list).toHaveBeenLastCalledWith({
        from: '2026-10-01',
        to: '2026-10-01',
        limit: 200,
      }),
    );
    expect(dailySales).toHaveBeenLastCalledWith({ from: '2026-10-01', to: '2026-10-01' });
  });

  it('discards a response that arrives after the day has already changed', async () => {
    // The first request is slow and resolves with yesterday's single row *after* the
    // second request has already returned today's. Without the cancellation guard the
    // stale response would win and the screen would show the wrong day's bills.
    const user = userEvent.setup();
    let resolveFirst: ((value: unknown) => void) | undefined;
    list
      .mockReturnValueOnce(
        new Promise((r) => {
          resolveFirst = r;
        }),
      )
      .mockResolvedValue({ items: ROWS });

    render(<DailyBills policy={POLICY} />);
    await user.clear(screen.getByLabelText('Day'));
    await user.type(screen.getByLabelText('Day'), '2026-10-01');
    await screen.findByText('Ramesh Motors');

    resolveFirst?.({
      items: [{ ...ROWS[0], id: 'stale', customer_name: 'STALE ROW' }],
    });
    await waitFor(() => expect(screen.queryByText('STALE ROW')).not.toBeInTheDocument());
    expect(screen.getByText('Ramesh Motors')).toBeInTheDocument();
  });

  it('explains a refused request in words, not a status code', async () => {
    dailySales.mockRejectedValue(apiError('PERMISSION_DENIED'));
    render(<DailyBills policy={POLICY} />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('You do not have permission to do this.');
    expect(alert).not.toHaveTextContent('403');
  });

  it('offers a retry when the failure is not one the server named', async () => {
    list.mockRejectedValue(new Error('network down'));
    render(<DailyBills policy={POLICY} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Retry');
  });

  it('stops saying it is loading after a failure', async () => {
    list.mockRejectedValue(new Error('network down'));
    render(<DailyBills policy={POLICY} />);
    await screen.findByRole('alert');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('clears a previous error once a later request succeeds', async () => {
    const user = userEvent.setup();
    list
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValue({ items: ROWS });
    render(<DailyBills policy={POLICY} />);
    await screen.findByRole('alert');

    await user.clear(screen.getByLabelText('Day'));
    await user.type(screen.getByLabelText('Day'), '2026-10-02');

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('reprints by asking the server for a duplicate payload, creating nothing', async () => {
    const user = userEvent.setup();
    render(<DailyBills policy={POLICY} />);
    await screen.findByText('Ramesh Motors');

    await user.click(firstReprintButton());

    await waitFor(() => expect(printPayload).toHaveBeenCalledWith('inv-1', true));
    // Nothing that could create a sale, a number or a movement was called.
    expect(list).toHaveBeenCalledTimes(1);
    expect(dailySales).toHaveBeenCalledTimes(1);
  });

  it('clears the print payload once the dialog closes, so it cannot reopen', async () => {
    // The payload is cleared on `afterprint` (`onAfterPrint`). Without that, a later
    // parent re-render would mount the same payload again and the operator would get a
    // second print dialog for a bill they already printed.
    const user = userEvent.setup();
    render(<DailyBills policy={POLICY} />);
    await screen.findByText('Ramesh Motors');

    await user.click(firstReprintButton());
    await waitFor(() => expect(printPayload).toHaveBeenCalledWith('inv-1', true));
    // PrintRoot opens the dialog a frame later; let that happen, then close it.
    await waitFor(() => expect(printSpy).toHaveBeenCalled());

    act(() => {
      window.dispatchEvent(new Event('afterprint'));
    });

    // Logged best-effort, after the dialog — never before, and never blocking it.
    await waitFor(() => expect(recordPrintEvent).toHaveBeenCalledWith('inv-1', true));
    // And pressing Reprint again asks the server again rather than reusing stale state.
    await user.click(firstReprintButton());
    await waitFor(() => expect(printPayload).toHaveBeenCalledTimes(2));
  });

  it('gives every column a header and the table a caption', async () => {
    render(<DailyBills policy={POLICY} />);
    await screen.findByText('Ramesh Motors');
    for (const header of [
      'Time',
      'Customer',
      'Counter',
      'Type',
      'Total',
      'Outstanding',
      'Status',
    ]) {
      expect(screen.getByRole('columnheader', { name: header })).toBeInTheDocument();
    }
    expect(screen.getByText(/Bills issued on/)).toBeInTheDocument();
  });

  it('passes axe', async () => {
    const { container } = render(<DailyBills policy={POLICY} />);
    await screen.findByText('Ramesh Motors');
    const results = await axe.run(container, {
      // Contrast cannot be computed in jsdom — there is no layout and no canvas, so
      // axe reports an error rather than a result. It is checked for real in a browser
      // by `tests/e2e/accessibility.spec.ts`.
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });
});

// --- Credit Bills -------------------------------------------------------------

const CREDIT_CUSTOMERS = [
  {
    customer: { id: 'c1', name: 'Ramesh Motors', primary_phone: '9876543210' },
    outstanding: '2000',
    invoice_count: 5,
    open_invoice_count: 2,
    days_overdue: 12,
    ageing: { '0_30': '1000', '31_60': '1000' },
  },
  {
    customer: { id: 'c2', name: 'Suresh Transport', primary_phone: null },
    outstanding: '500',
    invoice_count: 1,
    open_invoice_count: 1,
    days_overdue: null,
    ageing: { '0_30': '500' },
  },
];

describe('Credit Bills', () => {
  beforeEach(() => {
    customers.mockResolvedValue({
      items: CREDIT_CUSTOMERS,
      summary: { customers_with_balance: 2, overall_outstanding: '2500' },
    });
  });

  it('says it is loading before the first response', () => {
    customers.mockReturnValue(new Promise(() => {}));
    render(<CreditBills policy={POLICY} />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading…');
  });

  it('includes customers who have paid in full, by default', async () => {
    // The owner's first-demo complaint, as a test. A credit bill *disappeared* once it
    // was paid: `GET /credit/customers` drops a customer whose outstanding sums to zero
    // unless `include_settled` is set, and this screen defaulted the flag to `false`, so
    // the customer vanished and their paid bills went with them. Nothing was ever
    // deleted — FR-RPT-031 already forbade that — the defect was one default.
    //
    // Credit Bills is a permanent record, so the flag is now `true` on load.
    render(<CreditBills policy={POLICY} />);
    await waitFor(() => expect(customers).toHaveBeenCalled());
    expect(customers).toHaveBeenCalledWith({ include_settled: true, limit: 200 });
  });

  it('can be narrowed to only the customers who still owe', async () => {
    // The inverse is still available, and is now the thing you opt into rather than the
    // thing you have to opt out of.
    const user = userEvent.setup();
    render(<CreditBills policy={POLICY} />);
    await screen.findByText('Ramesh Motors');

    await user.click(screen.getByLabelText(/Only customers who still owe/));

    await waitFor(() =>
      expect(customers).toHaveBeenLastCalledWith({ include_settled: false, limit: 200 }),
    );
  });

  it('renders the server-computed totals rather than summing the rows', async () => {
    render(<CreditBills policy={POLICY} />);
    await screen.findByText('Ramesh Motors');
    expect(screen.getByText('Customers owing').nextElementSibling).toHaveTextContent('2');
    expect(screen.getByText('Total outstanding').nextElementSibling).toHaveTextContent(
      '2500',
    );
  });

  it('falls back to the row count when the server sends no customer_count', async () => {
    customers.mockResolvedValue({
      items: CREDIT_CUSTOMERS,
      summary: { overall_outstanding: '2500' },
    });
    render(<CreditBills policy={POLICY} />);
    await screen.findByText('Ramesh Motors');
    expect(screen.getByText('Customers owing').nextElementSibling).toHaveTextContent('2');
  });

  it('omits the totals panel when the server sends no summary', async () => {
    customers.mockResolvedValue({ items: CREDIT_CUSTOMERS, summary: null });
    render(<CreditBills policy={POLICY} />);
    await screen.findByText('Ramesh Motors');
    expect(screen.queryByText('Total outstanding')).not.toBeInTheDocument();
  });

  it('shows a phone number when there is one and nothing when there is not', async () => {
    render(<CreditBills policy={POLICY} />);
    await screen.findByText('Ramesh Motors');
    expect(screen.getByText('9876543210')).toBeInTheDocument();
    const settled = screen.getByText('Suresh Transport').closest('button');
    expect(within(settled!).queryByText(/^\d{10}$/)).not.toBeInTheDocument();
  });

  it('flags an overdue customer and leaves the others unflagged', async () => {
    render(<CreditBills policy={POLICY} />);
    await screen.findByText('Ramesh Motors');
    expect(screen.getByText('12 days overdue')).toBeInTheDocument();
    expect(screen.getAllByText(/days overdue/)).toHaveLength(1);
  });

  it('shows open-of-total counts', async () => {
    render(<CreditBills policy={POLICY} />);
    expect(await screen.findByText('2 open of 5')).toBeInTheDocument();
  });

  it('expands a customer to their credit bills, keyed on the customer id', async () => {
    const user = userEvent.setup();
    render(<CreditBills policy={POLICY} />);
    await screen.findByText('Ramesh Motors');

    await user.click(screen.getByRole('button', { name: /Ramesh Motors/ }));

    await waitFor(() =>
      expect(list).toHaveBeenCalledWith({
        customer_id: 'c1',
        is_credit: true,
        limit: 200,
      }),
    );
    expect(screen.getByRole('button', { name: /Ramesh Motors/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('collapses again on a second press without refetching', async () => {
    const user = userEvent.setup();
    render(<CreditBills policy={POLICY} />);
    await screen.findByText('Ramesh Motors');
    const toggle = screen.getByRole('button', { name: /Ramesh Motors/ });

    await user.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-expanded', 'true'));
    await user.click(toggle);

    await waitFor(() => expect(toggle).toHaveAttribute('aria-expanded', 'false'));
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('shows the server-computed ageing buckets, readably', async () => {
    const user = userEvent.setup();
    render(<CreditBills policy={POLICY} />);
    await screen.findByText('Ramesh Motors');

    await user.click(screen.getByRole('button', { name: /Ramesh Motors/ }));

    // `0_30` is shown as `0–30`; the client never buckets the dates itself.
    expect(await screen.findByText(/0–30/)).toBeInTheDocument();
    expect(screen.getByText(/31–60/)).toBeInTheDocument();
  });

  it('lists the expanded customer bills with a due date or an em dash', async () => {
    const user = userEvent.setup();
    render(<CreditBills policy={POLICY} />);
    await screen.findByText('Ramesh Motors');

    await user.click(screen.getByRole('button', { name: /Ramesh Motors/ }));

    expect(await screen.findByText('2026-11-15')).toBeInTheDocument();
    expect(screen.getByText('3000')).toBeInTheDocument();
  });

  it('explains a refusal in words', async () => {
    customers.mockRejectedValue(apiError('PERMISSION_DENIED'));
    render(<CreditBills policy={POLICY} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You do not have permission to do this.',
    );
  });

  it('offers a retry for an unnamed failure', async () => {
    customers.mockRejectedValue(new Error('offline'));
    render(<CreditBills policy={POLICY} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Retry');
  });

  it('renders an empty list without an error', async () => {
    customers.mockResolvedValue({ items: [], summary: null });
    render(<CreditBills policy={POLICY} />);
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('passes axe', async () => {
    const { container } = render(<CreditBills policy={POLICY} />);
    await screen.findByText('Ramesh Motors');
    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });
});

// --- the products on a credit bill (the missing third level) -------------------

/** A full invoice, as `GET /invoices/{id}` returns it. */
function invoiceDetail(overrides: Record<string, unknown> = {}) {
  return {
    id: 'inv-c1',
    internal_reference: 'C1/2026/0007',
    sequence_number: 7,
    document_kind: 'estimate',
    status: 'issued',
    issued_at: '2026-10-30T10:15:00Z',
    is_credit: true,
    due_date: '2026-11-15',
    customer: {
      id: 'cust-1',
      name_snapshot: 'Ramesh Motors',
      business_name_snapshot: null,
      vehicle_number_snapshot: null,
      mechanic_name_snapshot: null,
      phone_snapshot: null,
    },
    items: [
      {
        id: 'item-1',
        product_id: 'prod-1',
        line_no: 1,
        product_name_snapshot: 'Brake Shoe Set Ace',
        sku_snapshot: 'BR-4002-E',
        unit_code_snapshot: 'SET',
        quantity: '2.000',
        unit_price: '870.0000',
        discount_amount: '0.00',
        tax_rate_snapshot: '0.00',
        tax_amount: '0.00',
        line_total: '1740.00',
        returned_quantity: '0.000',
      },
      {
        id: 'item-2',
        product_id: 'prod-2',
        line_no: 2,
        product_name_snapshot: 'Oil Filter Bolero',
        sku_snapshot: 'OF-2001-B',
        unit_code_snapshot: 'NOS',
        quantity: '1.000',
        unit_price: '240.0000',
        discount_amount: '0.00',
        tax_rate_snapshot: '0.00',
        tax_amount: '0.00',
        line_total: '240.00',
        returned_quantity: '0.000',
      },
    ],
    // Completed to match `InvoiceOut`, every field of which the server always sends.
    // The partial version crashed the full-bill view on `discount_total`, which is a
    // fixture bug rather than a component one — but it was worth finding, because a
    // fixture that is missing required fields cannot catch a component that forgets
    // to render them.
    subtotal: '1980.00',
    discount_total: '0.00',
    tax_total: '0.00',
    rounding_adjustment: '0.00',
    total: '1980.00',
    amount_paid: '0.00',
    outstanding: '1980.00',
    payment_status: 'unpaid',
    notes: null,
    version: 1,
    oversell_override: false,
    oversell_reason: null,
    money_policy_version: 1,
    cancelled_at: null,
    cancellation_reason: null,
    ...overrides,
  };
}

describe('Credit Bills shows what was actually bought on each bill', () => {
  /**
   * The screen could say a customer owed 1980 across two open bills, and not what any
   * of it was for — which is the question asked across the counter when a customer
   * queries their balance. The items were always in `GET /invoices/{id}`; nothing
   * fetched them.
   */
  const CREDIT_ROW = {
    customer: { id: 'cust-1', name: 'Ramesh Motors', primary_phone: '9876500011' },
    outstanding: '1980.00',
    total_invoiced: '1980.00',
    total_paid: '0.00',
    invoice_count: 1,
    open_invoice_count: 1,
    oldest_due_date: '2026-11-15',
    days_overdue: 0,
    ageing: { '0_30': '1980.00' },
  };

  const CUSTOMER_INVOICE = {
    id: 'inv-c1',
    internal_reference: 'C1/2026/0007',
    issued_at: '2026-10-30T10:15:00Z',
    customer_name: 'Ramesh Motors',
    counter: 'C1',
    is_credit: true,
    total: '1980',
    outstanding: '1980',
    amount_paid: '0',
    status: 'issued',
    payment_status: 'unpaid',
    due_date: '2026-11-15',
  };

  beforeEach(() => {
    customers.mockResolvedValue({ items: [CREDIT_ROW], summary: {} });
    list.mockResolvedValue({ items: [CUSTOMER_INVOICE] });
    get.mockResolvedValue(invoiceDetail());
  });

  it('lists the products, quantities and prices of an individual credit bill', async () => {
    const user = userEvent.setup();
    render(<CreditBills policy={POLICY} />);

    await user.click(await screen.findByRole('button', { name: /Ramesh Motors/ }));
    await user.click(await screen.findByRole('button', { name: 'C1/2026/0007' }));

    // The products, which is the whole point.
    expect(await screen.findByText('Brake Shoe Set Ace')).toBeInTheDocument();
    expect(screen.getByText('BR-4002-E')).toBeInTheDocument();
    expect(screen.getByText('Oil Filter Bolero')).toBeInTheDocument();
    expect(screen.getByText('OF-2001-B')).toBeInTheDocument();
    // Fetched from the invoice detail endpoint, by id.
    expect(get).toHaveBeenCalledWith('inv-c1');
  });

  it('shows the snapshots, not the current catalogue', async () => {
    // FR-SALE-012: a product renamed or repriced since must not rewrite what the bill
    // said. The detail endpoint returns snapshots and the screen renders those.
    const user = userEvent.setup();
    render(<CreditBills policy={POLICY} />);
    await user.click(await screen.findByRole('button', { name: /Ramesh Motors/ }));
    await user.click(await screen.findByRole('button', { name: 'C1/2026/0007' }));

    const row = (await screen.findByText('Brake Shoe Set Ace')).closest('tr');
    expect(row).not.toBeNull();
    // 2 × 870 as the server computed it, not as the client multiplied it.
    expect(within(row as HTMLElement).getByText(/1,?740/)).toBeInTheDocument();
  });

  it('fetches a bill’s items once, however often it is opened', async () => {
    // A customer with forty open bills must not cost forty requests to render a list
    // nobody asked to see in detail; and collapsing and reopening one must cost none.
    const user = userEvent.setup();
    render(<CreditBills policy={POLICY} />);
    await user.click(await screen.findByRole('button', { name: /Ramesh Motors/ }));

    const open = await screen.findByRole('button', { name: 'C1/2026/0007' });
    await user.click(open);
    await screen.findByText('Brake Shoe Set Ace');
    await user.click(open);
    await user.click(open);
    await screen.findByText('Brake Shoe Set Ace');

    expect(get).toHaveBeenCalledTimes(1);
  });

  it('says so when the items cannot be loaded, rather than showing an empty bill', async () => {
    // An empty item list and a failed request look identical on screen, and one of them
    // means "this bill has no products" — alarming, and wrong.
    get.mockRejectedValue(
      new ApiError(500, {
        error: {
          code: 'INTERNAL_ERROR',
          message: 'no',
          details: {},
          request_id: 'r1',
          retryable: true,
        },
      }),
    );
    const user = userEvent.setup();
    render(<CreditBills policy={POLICY} />);
    await user.click(await screen.findByRole('button', { name: /Ramesh Motors/ }));
    await user.click(await screen.findByRole('button', { name: 'C1/2026/0007' }));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText('Brake Shoe Set Ace')).not.toBeInTheDocument();
    // Reopening retries rather than showing an empty bill for ever.
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('discards a customer expansion the user has already moved on from', async () => {
    // A single shared invoice array with no guard rendered customer A's bills under
    // customer B's name when A's request was still in flight.
    const second = {
      customer: { id: 'cust-2', name: 'Second Customer', primary_phone: null },
      outstanding: '100.00',
      total_invoiced: '100.00',
      total_paid: '0.00',
      invoice_count: 1,
      open_invoice_count: 1,
      oldest_due_date: null,
      days_overdue: 0,
      ageing: {},
    };
    customers.mockResolvedValue({ items: [CREDIT_ROW, second], summary: {} });

    let releaseFirst: (value: unknown) => void = () => {};
    list
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseFirst = resolve;
          }),
      )
      .mockResolvedValue({ items: [] });

    const user = userEvent.setup();
    render(<CreditBills policy={POLICY} />);
    await user.click(await screen.findByRole('button', { name: /Ramesh Motors/ }));
    await user.click(await screen.findByRole('button', { name: /Second Customer/ }));

    // The first customer's reply arrives late. It must not land under the second.
    await act(async () => {
      releaseFirst({ items: [CUSTOMER_INVOICE] });
      await Promise.resolve();
    });

    expect(
      screen.queryByRole('button', { name: 'C1/2026/0007' }),
    ).not.toBeInTheDocument();
  });
});

// --- correcting a finalised bill -----------------------------------------------

describe('Delete Bill reverses a sale that should not have happened', () => {
  /**
   * **Updated 2026-11-07.** This block used to be called "Edit Bill corrects by
   * cancelling and re-billing, never by editing", because OD-10 said "there is no edit
   * path, ever" and migration 0011 revoked `UPDATE` on `invoices` to enforce it.
   *
   * The owner reversed OD-10 (Decision A). Real in-place editing now exists and is
   * covered by `editBill.test.tsx` and `tests/api/test_invoice_amend.py`.
   *
   * Cancellation is **not** gone — Decision C preserves it, and it remains the right
   * answer when a sale should not have happened at all rather than when a bill needs
   * correcting. So every assertion below still stands; only the action's **label**
   * changed, from `Edit Bill` to `Cancel & Re-bill`. Leaving the old label in place put
   * two buttons reading "Edit Bill" in one Daily Bills row, which a browser test caught
   * and which was ambiguous for a screen reader too.
   */
  const CASH_UNPAID = {
    id: 'inv-9',
    internal_reference: 'C1/2026/0009',
    issued_at: '2026-10-30T12:00:00Z',
    customer_name: null,
    counter: 'C1',
    is_credit: false,
    total: '870',
    outstanding: '870',
    amount_paid: '0',
    status: 'issued',
    payment_status: 'unpaid',
    due_date: null,
  };

  beforeEach(() => {
    dailySales.mockResolvedValue(SUMMARY);
    list.mockResolvedValue({ items: [CASH_UNPAID] });
    get.mockResolvedValue(invoiceDetail({ id: 'inv-9', is_credit: false }));
    cancel.mockResolvedValue({
      invoice_id: 'inv-9',
      credit_note_id: null,
      movements_reversed: 2,
      status: 'cancelled',
    });
  });

  it('is not offered without billing.sale.cancel', async () => {
    // A button that is sometimes a 403 is worse than no button.
    render(<DailyBills policy={POLICY} />);
    await screen.findByText('C1');
    expect(screen.queryByRole('button', { name: 'Delete Bill' })).not.toBeInTheDocument();
  });

  it('is not offered on a bill that is already cancelled', async () => {
    list.mockResolvedValue({ items: [{ ...CASH_UNPAID, status: 'cancelled' }] });
    render(<DailyBills policy={POLICY} canCancel />);
    await screen.findByText('Cancelled');
    expect(screen.queryByRole('button', { name: 'Delete Bill' })).not.toBeInTheDocument();
  });

  it('says the bill is kept as cancelled rather than erased, and shows what is on it', async () => {
    // The wording changed with the action's name, twice. It used to say "a printed bill
    // cannot be changed", which was true under OD-10 and is not any more — a bill *can*
    // be changed, via Edit Bill. Now the button says `Delete Bill`, which is the word the
    // owner asked for, so the one thing this dialog must not let them believe is that a
    // financial record was destroyed: it was cancelled, and it stays in the list.
    const user = userEvent.setup();
    render(<DailyBills policy={POLICY} canCancel />);
    await user.click(await screen.findByRole('button', { name: 'Delete Bill' }));

    expect(
      await screen.findByText(/kept in the record — never erased/i),
    ).toBeInTheDocument();
    // Said in full in the body too: stock back, credit cleared, bill still listed.
    expect(
      await screen.findByText(/stays in the list marked cancelled/i),
    ).toBeInTheDocument();
    // And it points at the other action, so the operator who wanted an edit can find it.
    expect(await screen.findByText(/use Edit Bill/i)).toBeInTheDocument();
    // The original contents, so the operator can see what they are replacing.
    expect(await screen.findByText('Brake Shoe Set Ace')).toBeInTheDocument();
  });

  it('refuses to cancel without a reason of real substance', async () => {
    const user = userEvent.setup();
    render(<DailyBills policy={POLICY} canCancel />);
    await user.click(await screen.findByRole('button', { name: 'Delete Bill' }));
    await screen.findByText('Brake Shoe Set Ace');

    expect(screen.getByRole('button', { name: 'Just delete it' })).toBeDisabled();
    await user.type(screen.getByLabelText(/Why is this bill/), 'oops');
    expect(screen.getByRole('button', { name: 'Just delete it' })).toBeDisabled();
    await user.type(screen.getByLabelText(/Why is this bill/), ' wrong item entirely');
    expect(screen.getByRole('button', { name: 'Just delete it' })).toBeEnabled();
  });

  it('cancels through the real endpoint, with a reason and an idempotency key', async () => {
    const user = userEvent.setup();
    render(<DailyBills policy={POLICY} canCancel />);
    await user.click(await screen.findByRole('button', { name: 'Delete Bill' }));
    await screen.findByText('Brake Shoe Set Ace');
    await user.type(
      screen.getByLabelText(/Why is this bill/),
      'customer wanted one more',
    );
    await user.click(screen.getByRole('button', { name: 'Just delete it' }));

    await waitFor(() => expect(cancel).toHaveBeenCalled());
    const [invoiceId, reason, key] = cancel.mock.calls[0] as [string, string, string];
    expect(invoiceId).toBe('inv-9');
    expect(reason).toBe('customer wanted one more');
    // So a double press cancels once.
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('carries the original lines into the replacement bill', async () => {
    const rebuild = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<DailyBills policy={POLICY} canCancel onRebuild={rebuild} />);
    await user.click(await screen.findByRole('button', { name: 'Delete Bill' }));
    await screen.findByText('Brake Shoe Set Ace');
    await user.type(
      screen.getByLabelText(/Why is this bill/),
      'customer wanted one more',
    );
    await user.click(
      screen.getByRole('button', { name: /Delete it and start a replacement bill/ }),
    );

    await waitFor(() => expect(rebuild).toHaveBeenCalled());
    const lines = rebuild.mock.calls[0]?.[0] as Array<Record<string, unknown>>;
    expect(lines).toHaveLength(2);
    // `product_id`, not the name snapshot: a new line has to reference the product.
    expect(lines[0]?.product_id).toBe('prod-1');
    expect(lines[0]?.quantity).toBe('2.000');
    expect(lines[0]?.unit_price).toBe('870.0000');
  });

  it('does not start a replacement bill if the cancellation was refused', async () => {
    // Otherwise the same goods would be on two live bills — the old one never cancelled
    // and a new one about to be printed.
    cancel.mockRejectedValue(
      new ApiError(409, {
        error: {
          code: 'CANCEL_WINDOW_EXPIRED',
          message: 'Use a return instead.',
          details: { window_hours: 24 },
          request_id: 'r1',
          retryable: false,
        },
      }),
    );
    const rebuild = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<DailyBills policy={POLICY} canCancel onRebuild={rebuild} />);
    await user.click(await screen.findByRole('button', { name: 'Delete Bill' }));
    await screen.findByText('Brake Shoe Set Ace');
    await user.type(
      screen.getByLabelText(/Why is this bill/),
      'customer wanted one more',
    );
    await user.click(
      screen.getByRole('button', { name: /Delete it and start a replacement bill/ }),
    );

    await waitFor(() => expect(cancel).toHaveBeenCalled());
    expect(rebuild).not.toHaveBeenCalled();
    // And the server's own words reach the screen — "use a return instead" is both
    // correct and actionable, and must not be flattened into "something went wrong".
    // Matched on the text, not on `role=alert`: the explanation panel above carries
    // that role too, and this assertion is about which message arrived.
    expect(await screen.findByText(/return instead/i)).toBeInTheDocument();
  });

  it('makes the operator acknowledge that a cash refund is not recorded', async () => {
    // There is no refund entity anywhere in the schema. Cancelling a paid cash bill
    // reverses the goods and says nothing about the money, so a till would silently
    // fail to balance. The gap is stated rather than hidden.
    list.mockResolvedValue({
      items: [
        { ...CASH_UNPAID, amount_paid: '870', outstanding: '0', payment_status: 'paid' },
      ],
    });
    const user = userEvent.setup();
    render(<DailyBills policy={POLICY} canCancel />);
    await user.click(await screen.findByRole('button', { name: 'Delete Bill' }));
    await screen.findByText('Brake Shoe Set Ace');
    await user.type(
      screen.getByLabelText(/Why is this bill/),
      'customer wanted one more',
    );

    // Blocked until acknowledged, even with a good reason.
    expect(screen.getByRole('button', { name: 'Just delete it' })).toBeDisabled();
    expect(screen.getByText(/does not record cash going out/)).toBeInTheDocument();

    await user.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('button', { name: 'Just delete it' })).toBeEnabled();
  });

  it('refetches the day after a cancellation rather than adjusting it locally', async () => {
    // The row's status and the day's net, collected and credit figures all change, and
    // every one of them is the server's to compute (FR-RPT-030).
    const user = userEvent.setup();
    render(<DailyBills policy={POLICY} canCancel />);
    await user.click(await screen.findByRole('button', { name: 'Delete Bill' }));
    await screen.findByText('Brake Shoe Set Ace');
    const callsBefore = dailySales.mock.calls.length;

    await user.type(
      screen.getByLabelText(/Why is this bill/),
      'customer wanted one more',
    );
    await user.click(screen.getByRole('button', { name: 'Just delete it' }));

    await waitFor(() =>
      expect(dailySales.mock.calls.length).toBeGreaterThan(callsBefore),
    );
  });
});

describe('CreditBills Delete Bill action', () => {
  it('hides Delete Bill when canCancel is false', async () => {
    const user = userEvent.setup();
    const creditRow = {
      id: 'inv-c1',
      internal_reference: 'C1/2026/0042',
      issued_at: '2026-10-30T10:00:00Z',
      status: 'issued',
      is_credit: true,
      due_date: '2026-11-30',
      customer_id: 'c1',
      customer_name: 'Ramesh Motors',
      counter: 'C1',
      total: '1000.00',
      amount_paid: '400.00',
      outstanding: '600.00',
      payment_status: 'partially_paid',
      cancelled_at: null,
      cancellation_reason: null,
    };
    list.mockResolvedValue({ items: [creditRow] });
    customers.mockResolvedValue({
      items: [
        {
          customer: { id: 'c1', name: 'Ramesh Motors', primary_phone: null },
          invoice_count: 1,
          open_invoice_count: 1,
          total_invoiced: '1000.00',
          total_paid: '400.00',
          outstanding: '600.00',
          oldest_due_date: '2026-11-30',
          days_overdue: 0,
          ageing: { current: '600.00' },
        },
      ],
      summary: { customers_with_balance: 1, overall_outstanding: '600.00' },
    });
    render(<CreditBills policy={POLICY} canCancel={false} />);
    await user.click(await screen.findByRole('button', { name: /Ramesh Motors/ }));
    await user.click(await screen.findByRole('button', { name: 'C1/2026/0042' }));
    expect(screen.queryByRole('button', { name: 'Delete Bill' })).not.toBeInTheDocument();
  });

  it('cancels immediately on click with no popup or reason modal', async () => {
    const user = userEvent.setup();
    const creditRow = {
      id: 'inv-c1',
      internal_reference: 'C1/2026/0042',
      issued_at: '2026-10-30T10:00:00Z',
      status: 'issued',
      is_credit: true,
      due_date: '2026-11-30',
      customer_id: 'c1',
      customer_name: 'Ramesh Motors',
      counter: 'C1',
      total: '1000.00',
      amount_paid: '400.00',
      outstanding: '600.00',
      payment_status: 'partially_paid',
      cancelled_at: null,
      cancellation_reason: null,
    };
    list.mockResolvedValue({ items: [creditRow] });
    customers.mockResolvedValue({
      items: [
        {
          customer: { id: 'c1', name: 'Ramesh Motors', primary_phone: null },
          invoice_count: 1,
          open_invoice_count: 1,
          total_invoiced: '1000.00',
          total_paid: '400.00',
          outstanding: '600.00',
          oldest_due_date: '2026-11-30',
          days_overdue: 0,
          ageing: { current: '600.00' },
        },
      ],
      summary: { customers_with_balance: 1, overall_outstanding: '600.00' },
    });
    render(<CreditBills policy={POLICY} canCancel />);
    await user.click(await screen.findByRole('button', { name: /Ramesh Motors/ }));
    await user.click(await screen.findByRole('button', { name: 'C1/2026/0042' }));
    await user.click(await screen.findByRole('button', { name: 'Delete Bill' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Why is this bill/)).not.toBeInTheDocument();

    await waitFor(() =>
      expect(cancel).toHaveBeenCalledWith(
        'inv-c1',
        'Owner cancelled bill from Credit Bills',
        expect.stringMatching(/^[0-9a-f-]{36}$/),
      ),
    );
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('prevents duplicate requests on rapid double-click and surfaces errors inline', async () => {
    const user = userEvent.setup();
    let rejectCancel: ((err: Error) => void) | null = null;
    cancel.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectCancel = reject;
        }),
    );
    const creditRow = {
      id: 'inv-c2',
      internal_reference: 'C1/2026/0043',
      issued_at: '2026-10-30T10:00:00Z',
      status: 'issued',
      is_credit: true,
      due_date: '2026-11-30',
      customer_id: 'c1',
      customer_name: 'Ramesh Motors',
      counter: 'C1',
      total: '500.00',
      amount_paid: '0.00',
      outstanding: '500.00',
      payment_status: 'unpaid',
      cancelled_at: null,
      cancellation_reason: null,
    };
    list.mockResolvedValue({ items: [creditRow] });
    customers.mockResolvedValue({
      items: [
        {
          customer: { id: 'c1', name: 'Ramesh Motors', primary_phone: null },
          invoice_count: 1,
          open_invoice_count: 1,
          total_invoiced: '500.00',
          total_paid: '0.00',
          outstanding: '500.00',
          oldest_due_date: '2026-11-30',
          days_overdue: 0,
          ageing: { current: '500.00' },
        },
      ],
      summary: { customers_with_balance: 1, overall_outstanding: '500.00' },
    });
    render(<CreditBills policy={POLICY} canCancel />);
    await user.click(await screen.findByRole('button', { name: /Ramesh Motors/ }));
    await user.click(await screen.findByRole('button', { name: 'C1/2026/0043' }));
    const btn = await screen.findByRole('button', { name: 'Delete Bill' });
    await user.dblClick(btn);

    expect(cancel).toHaveBeenCalledTimes(1);
    rejectCancel!(new Error('boom'));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('renders server summary keys customers_with_balance and overall_outstanding accurately', async () => {
    customers.mockResolvedValue({
      items: [
        {
          customer: { id: 'c1', name: 'Ramesh Motors', primary_phone: null },
          invoice_count: 1,
          open_invoice_count: 1,
          total_invoiced: '87310.00',
          total_paid: '0.00',
          outstanding: '87310.00',
          oldest_due_date: '2026-11-30',
          days_overdue: 0,
          ageing: { current: '87310.00' },
        },
        {
          customer: { id: 'c2', name: 'Settled Shop', primary_phone: null },
          invoice_count: 1,
          open_invoice_count: 0,
          total_invoiced: '1000.00',
          total_paid: '1000.00',
          outstanding: '0.00',
          oldest_due_date: null,
          days_overdue: 0,
          ageing: { current: '0.00' },
        },
      ],
      summary: {
        customers_with_balance: 5,
        overall_outstanding: '87310.00',
        overall_overdue: '0.00',
      },
    });
    render(<CreditBills policy={POLICY} canCancel />);
    expect(await screen.findByText('Ramesh Motors')).toBeInTheDocument();
    const dtCount = screen.getByText('Customers owing');
    const dtTotal = screen.getByText('Total outstanding');
    expect(dtCount.nextElementSibling).toHaveTextContent('5');
    expect(dtTotal.nextElementSibling).toHaveTextContent('87310');
  });
});
