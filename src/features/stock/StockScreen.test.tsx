/**
 * The Stock screen, rendered.
 *
 * The assertions are the rules that are easy to break by editing a component, and each
 * one would be invisible until it caused harm:
 *
 * - **there is no way to set a quantity** (FR-INV-002). A "set to" field would let
 *   someone type over a discrepancy, and the discrepancy is the thing worth keeping;
 * - an adjustment **requires a reason** and the sign comes from the chosen reason, so
 *   the two cannot disagree;
 * - a missing reorder level is **not** rendered as zero;
 * - "running low" is words, not only a colour (NFR-FE-UX-007);
 * - the screen passes **axe**, because the owner may be using it on a cheap monitor
 *   with a keyboard.
 */

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { StockScreen } from './StockScreen';

const balances = vi.fn();
const movements = vi.fn();
const adjust = vi.fn();
const saveStockEntries = vi.fn();
const resolveStockEntry = vi.fn();
const movementReport = vi.fn();
const newItems = vi.fn();
const addNewItemToStock = vi.fn();

const updateProduct = vi.fn();
const deactivate = vi.fn();
const restore = vi.fn();
const deleted = vi.fn();

const locationsForProducts = vi.fn();

vi.mock('@/api/endpoints', () => ({
  locations: {
    tree: () => Promise.resolve({ items: [] }),
    unplaced: () => Promise.resolve({ items: [] }),
    awaitingPlacement: () => Promise.resolve({ items: [] }),
    forProducts: (...args: unknown[]) => locationsForProducts(...args) as unknown,
  },
  catalog: {
    update: (...args: unknown[]) => updateProduct(...args) as unknown,
    deactivate: (...args: unknown[]) => deactivate(...args) as unknown,
    restore: (...args: unknown[]) => restore(...args) as unknown,
    deleted: (...args: unknown[]) => deleted(...args) as unknown,
  },
  inventory: {
    balances: (...args: unknown[]) => balances(...args) as unknown,
    movements: (...args: unknown[]) => movements(...args) as unknown,
    adjust: (...args: unknown[]) => adjust(...args) as unknown,
    saveStockEntries: (...args: unknown[]) => saveStockEntries(...args) as unknown,
    resolveStockEntry: (...args: unknown[]) => resolveStockEntry(...args) as unknown,
    movementReport: (...args: unknown[]) => movementReport(...args) as unknown,
    newItems: (...args: unknown[]) => newItems(...args) as unknown,
    addNewItemToStock: (...args: unknown[]) => addNewItemToStock(...args) as unknown,
  },
}));

/**
 * Wait for the list to load, then query **inside the table**.
 *
 * An item below its minimum now appears twice on this screen on purpose: once in the
 * Low Stock section at the top, which the owner asked for, and once in the table with a
 * `Running low` badge. So a bare `getByText('Tie Rod End Bolero')` is genuinely
 * ambiguous, and a test asserting "the stock *list* shows this item" should be looking in
 * the list rather than anywhere on the page.
 */
async function stockList(): Promise<HTMLElement> {
  return screen.findByRole('table', { name: /Stock on hand/i });
}

/** Wait until the rows have arrived, without caring where the name appears. */
async function loaded(name = 'Tie Rod End Bolero'): Promise<void> {
  await screen.findAllByText(name);
}

const ROWS = [
  {
    product_id: 'p1',
    name: 'Tie Rod End Bolero',
    quantity: '4.000',
    reorder_level: '10.000',
  },
  {
    product_id: 'p2',
    name: 'Oil Filter Scorpio',
    quantity: '42.000',
    // No reorder level set. Not the same as a level of zero.
    reorder_level: null,
  },
];

beforeEach(() => {
  balances.mockReset();
  movements.mockReset();
  adjust.mockReset();
  balances.mockResolvedValue({ items: ROWS, as_of: '2026-10-30T10:00:00Z' });
  movements.mockResolvedValue({ items: [], as_of: '2026-10-30T10:00:00Z' });
  locationsForProducts.mockReset().mockResolvedValue({ items: [] });
  adjust.mockResolvedValue({ movement_id: 'm1' });
  updateProduct.mockReset().mockResolvedValue({ default_selling_price: '375.0000' });
  deactivate.mockReset().mockResolvedValue(undefined);
  restore.mockReset().mockResolvedValue(undefined);
  deleted.mockReset().mockResolvedValue({ items: [], recovery_days: 10 });
  newItems.mockReset().mockResolvedValue({ items: [], as_of: '2026-10-30T10:00:00Z' });
  addNewItemToStock.mockReset().mockResolvedValue({
    product_id: 'n1',
    quantity_added: '20.000',
    quantity_after: '20.000',
  });
  movementReport.mockReset();
  movementReport.mockResolvedValue({
    on_date: TODAY,
    kind: 'added',
    items: [],
    products: 0,
    total_quantity: '0',
    movements: 0,
    invoices: 0,
    truncated: false,
    as_of: '2026-11-02T10:00:00Z',
  });
});

/** A fixed business date — the screen takes it from the server, never a clock. */
const TODAY = '2026-11-02';

describe('the stock list', () => {
  it('shows each item with its quantity', async () => {
    render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
      />,
    );
    const list = within(await stockList());
    expect(list.getByText('Tie Rod End Bolero')).toBeInTheDocument();
    expect(list.getByText('4')).toBeInTheDocument();
  });

  it('marks a low item in words, not only in colour', async () => {
    // 4 on hand against a reorder level of 10.
    render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
      />,
    );
    const list = within(await stockList());
    expect(list.getByText('Running low')).toBeInTheDocument();
  });

  it('does not call an item low when it has no reorder level', async () => {
    render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
      />,
    );
    await loaded('Oil Filter Scorpio');
    // Exactly one badge — the first row's. A missing level must not be read as zero and
    // then compared against.
    const list = within(await stockList());
    expect(list.getAllByText('Running low')).toHaveLength(1);
  });

  it('shows "Not set" rather than 0 for a missing reorder level', async () => {
    render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
      />,
    );
    const list = within(await stockList());
    expect(list.getByText('Not set')).toBeInTheDocument();
  });

  it('asks the server for only low stock when the filter is pressed', async () => {
    const user = userEvent.setup();
    render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
      />,
    );
    await loaded();
    await user.click(screen.getByRole('button', { name: /Only what is running low/ }));
    await waitFor(() =>
      expect(balances).toHaveBeenLastCalledWith({ low_stock_only: true }),
    );
  });

  it('filters with the same normalisation as the counter search', async () => {
    // `tierod` must find `Tie Rod End` — a cashier should not have to learn that this
    // box behaves differently from the one they use all day.
    const user = userEvent.setup();
    render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
      />,
    );
    await loaded();
    await user.type(screen.getByLabelText('Find an item'), 'tierod');
    const list = within(await stockList());
    expect(list.queryByText('Oil Filter Scorpio')).not.toBeInTheDocument();
    expect(list.getByText('Tie Rod End Bolero')).toBeInTheDocument();
  });

  it('says which kind of empty it is', async () => {
    balances.mockResolvedValue({ items: [], as_of: '2026-10-30T10:00:00Z' });
    render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
      />,
    );
    expect(await screen.findByText(/No stock has been recorded yet/)).toBeInTheDocument();
  });
});

describe('FR-INV-002 — the ledger is the only writer', () => {
  it('offers no “set to” control beside the pencils', async () => {
    render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
      />,
    );
    await loaded();
    // The pencil records a difference (tested below); nothing sends a total.
    expect(screen.queryByLabelText(/^Set /i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Set\b/i })).not.toBeInTheDocument();
  });

  it('hides the adjust control without the permission', async () => {
    render(
      <StockScreen
        initialView="items"
        canAdjust={false}
        canAddStock={false}
        canEditLocations={false}
        canEditItems={false}
        online
        businessDate={TODAY}
      />,
    );
    await loaded();
    expect(screen.queryByRole('button', { name: 'Adjust' })).not.toBeInTheDocument();
  });

  it('asks for a difference, not a new total', async () => {
    const user = userEvent.setup();
    render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
      />,
    );
    await loaded();
    await user.click(screen.getAllByRole('button', { name: 'Adjust' })[0]!);
    expect(screen.getByText('The difference, not the new total.')).toBeInTheDocument();
  });

  it('refuses an adjustment with no reason', async () => {
    const user = userEvent.setup();
    render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
      />,
    );
    await loaded();
    await user.click(screen.getAllByRole('button', { name: 'Adjust' })[0]!);
    await user.type(screen.getByLabelText('How many?'), '2');

    expect(
      screen.getByText('Say why. This is kept as a permanent record.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record the correction' })).toBeDisabled();
    expect(adjust).not.toHaveBeenCalled();
  });

  it('refuses an adjustment that would take stock below zero', async () => {
    const user = userEvent.setup();
    render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
      />,
    );
    await loaded();
    await user.click(screen.getAllByRole('button', { name: 'Adjust' })[0]!);
    // 4 on hand, decreasing by 9.
    await user.type(screen.getByLabelText('How many?'), '9');
    await user.type(screen.getByLabelText('Why?'), 'Counted the shelf');

    expect(screen.getByText(/below zero/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record the correction' })).toBeDisabled();
  });

  it('shows the resulting balance before committing', async () => {
    const user = userEvent.setup();
    render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
      />,
    );
    await loaded();
    await user.click(screen.getAllByRole('button', { name: 'Adjust' })[0]!);
    await user.type(screen.getByLabelText('How many?'), '1');
    await user.type(screen.getByLabelText('Why?'), 'One was broken');

    // 4 − 1. Shown because "decrease by 3" and "set to 3" are easy to confuse.
    //
    // A regex, because the label and the figure are deliberately separate elements —
    // the number is in a `<strong>` so it reads as the answer, which means no single
    // element holds the whole sentence.
    expect(screen.getByText(/In stock after this/)).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
  });

  it('sends a negative delta for a decrease, taking the sign from the reason', async () => {
    const user = userEvent.setup();
    render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
      />,
    );
    await loaded();
    await user.click(screen.getAllByRole('button', { name: 'Adjust' })[0]!);
    await user.type(screen.getByLabelText('How many?'), '2');
    await user.type(screen.getByLabelText('Why?'), 'Two missing from the box');
    await user.click(screen.getByRole('button', { name: 'Record the correction' }));

    await waitFor(() => expect(adjust).toHaveBeenCalled());
    const [body] = adjust.mock.calls[0] as [Record<string, string>, string];
    expect(body.quantity_delta).toBe('-2');
    expect(body.reason_code).toBe('adjustment_decrease');
    expect(body.reason_text).toBe('Two missing from the box');
  });

  it('sends a positive delta when the reason is an increase', async () => {
    const user = userEvent.setup();
    render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
      />,
    );
    await loaded();
    await user.click(screen.getAllByRole('button', { name: 'Adjust' })[0]!);
    await user.click(screen.getByLabelText('There is more than the system says'));
    await user.type(screen.getByLabelText('How many?'), '5');
    await user.type(screen.getByLabelText('Why?'), 'Found a box behind the counter');
    await user.click(screen.getByRole('button', { name: 'Record the correction' }));

    await waitFor(() => expect(adjust).toHaveBeenCalled());
    const [body] = adjust.mock.calls[0] as [Record<string, string>, string];
    expect(body.quantity_delta).toBe('5');
    expect(body.reason_code).toBe('adjustment_increase');
  });

  it('sends an idempotency key, so a retried adjustment cannot apply twice', async () => {
    const user = userEvent.setup();
    render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
      />,
    );
    await loaded();
    await user.click(screen.getAllByRole('button', { name: 'Adjust' })[0]!);
    await user.type(screen.getByLabelText('How many?'), '1');
    await user.type(screen.getByLabelText('Why?'), 'Broken in transit');
    await user.click(screen.getByRole('button', { name: 'Record the correction' }));

    await waitFor(() => expect(adjust).toHaveBeenCalled());
    const [, key] = adjust.mock.calls[0] as [unknown, string];
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('movement history', () => {
  it('shows the sign of each change, because the sign is the information', async () => {
    movements.mockResolvedValue({
      items: [
        {
          id: 'm1',
          product_id: 'p1',
          quantity_delta: '-2.000',
          balance_after: '4.000',
          reason: 'sale',
          source_type: 'invoice',
          source_id: 'i1',
          oversell_override: false,
          override_reason: null,
          created_at: '2026-10-30T09:00:00Z',
        },
        {
          id: 'm2',
          product_id: 'p1',
          quantity_delta: '6.000',
          balance_after: '6.000',
          reason: 'purchase_receipt',
          source_type: 'purchase',
          source_id: 'pu1',
          oversell_override: false,
          override_reason: null,
          created_at: '2026-10-29T09:00:00Z',
        },
      ],
      as_of: '2026-10-30T10:00:00Z',
    });
    const user = userEvent.setup();
    render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
      />,
    );
    await loaded();
    await user.click(screen.getAllByRole('button', { name: 'History' })[0]!);

    expect(await screen.findByText('-2')).toBeInTheDocument();
    // `+` is explicit: a bare `6` reads as a quantity, not as a change.
    expect(screen.getByText('+6')).toBeInTheDocument();
  });

  it('translates the reason into words a shopkeeper uses', async () => {
    movements.mockResolvedValue({
      items: [
        {
          id: 'm1',
          product_id: 'p1',
          quantity_delta: '-2.000',
          balance_after: '4.000',
          reason: 'purchase_receipt',
          source_type: 'purchase',
          source_id: 'pu1',
          oversell_override: false,
          override_reason: null,
          created_at: '2026-10-30T09:00:00Z',
        },
      ],
      as_of: '2026-10-30T10:00:00Z',
    });
    const user = userEvent.setup();
    render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
      />,
    );
    await loaded();
    await user.click(screen.getAllByRole('button', { name: 'History' })[0]!);

    // Not `purchase_receipt`. The data model's vocabulary is not the counter's.
    expect(await screen.findByText('Received from supplier')).toBeInTheDocument();
  });

  it('says so when nothing has moved', async () => {
    const user = userEvent.setup();
    render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
      />,
    );
    await loaded();
    await user.click(screen.getAllByRole('button', { name: 'History' })[0]!);
    expect(await screen.findByText(/Nothing has moved/)).toBeInTheDocument();
  });
});

describe('accessibility', () => {
  it('has no axe violations', async () => {
    const { container } = render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
      />,
    );
    await loaded();
    const results = await axe.run(container, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] },
    });
    expect(results.violations).toEqual([]);
  });
});

/**
 * The report is an **addition** to this screen, so these check both halves: that it can
 * be opened and asks the server for the right day, and that opening it disturbs nothing
 * the screen already offered.
 */
describe('the stock movement report, alongside what was already here', () => {
  it('opens from the Stock page and asks for the business date', async () => {
    const user = userEvent.setup();
    render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
      />,
    );
    await loaded();

    await user.click(screen.getByRole('button', { name: 'Stock Movement Report' }));

    await waitFor(() => expect(movementReport).toHaveBeenCalled());
    expect(movementReport.mock.calls[0]?.[0]).toMatchObject({
      on_date: TODAY,
      kind: 'added',
    });
    expect(
      await screen.findByRole('region', { name: /Stock movement on one day/i }),
    ).toBeInTheDocument();
  });

  it('leaves every existing control exactly where it was', async () => {
    const user = userEvent.setup();
    render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
      />,
    );
    await loaded();

    await user.click(screen.getByRole('button', { name: 'Stock Movement Report' }));
    await screen.findByRole('region', { name: /Stock movement on one day/i });

    // Add Items, the filter, the low-stock toggle, Refresh and the stock table are all
    // still there, and so is the per-product History the report does not replace.
    expect(screen.getByRole('button', { name: 'Add Items' })).toBeInTheDocument();
    expect(screen.getByLabelText(/Find an item/)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Only what is running low/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
    expect(await stockList()).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'History' }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: 'Adjust' }).length).toBeGreaterThan(0);
  });

  it('closes again, leaving the screen as it was', async () => {
    const user = userEvent.setup();
    render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
      />,
    );
    await loaded();

    await user.click(screen.getByRole('button', { name: 'Stock Movement Report' }));
    await screen.findByRole('region', { name: /Stock movement on one day/i });
    await user.click(screen.getByRole('button', { name: 'Close report' }));

    await waitFor(() =>
      expect(
        screen.queryByRole('region', { name: /Stock movement on one day/i }),
      ).not.toBeInTheDocument(),
    );
    expect(await stockList()).toBeInTheDocument();
  });

  it('does not open by itself — the stock list is what the screen shows first', async () => {
    render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
      />,
    );
    await loaded();
    expect(movementReport).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('region', { name: /Stock movement on one day/i }),
    ).not.toBeInTheDocument();
  });
});

describe('new items created while billing (owner request, 2026-12-23)', () => {
  const GEAR = {
    product_id: 'n1',
    name: 'Gear Lever',
    selling_price: '450.0000',
    quantity_sold: '2.000',
    quantity: '0.000',
  };
  const HORN = {
    product_id: 'n2',
    name: 'Horn Relay',
    selling_price: '0.0000',
    quantity_sold: '0',
    quantity: '0.000',
  };
  const AS_OF = '2026-10-30T10:00:00Z';

  function renderScreen(canAddStock = true) {
    return render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock={canAddStock}
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
      />,
    );
  }

  async function openNewItems(user: ReturnType<typeof userEvent.setup>, count: number) {
    await user.click(await screen.findByRole('tab', { name: `New items (${count})` }));
    return screen.findByRole('table', { name: 'New items created while billing' });
  }

  it('lists them on their own tab and keeps them out of the stock list', async () => {
    newItems.mockResolvedValue({ items: [GEAR, HORN], as_of: AS_OF });
    // Sold already, so the ledger holds a balance row of nothing for it.
    balances.mockResolvedValue({
      items: [
        ...ROWS,
        { product_id: 'n1', name: 'Gear Lever', quantity: '0.000', reorder_level: null },
      ],
      as_of: AS_OF,
    });
    const user = userEvent.setup();
    renderScreen();

    const list = within(await stockList());
    await waitFor(() => expect(list.queryByText('Gear Lever')).not.toBeInTheDocument());
    expect(list.getByText('Tie Rod End Bolero')).toBeInTheDocument();

    const table = within(await openNewItems(user, 2));
    expect(table.getByText('Gear Lever')).toBeInTheDocument();
    // What the bill said is filled in; what nobody has said is left blank.
    expect(table.getByLabelText('Price of Gear Lever')).toHaveValue('450');
    expect(table.getByLabelText('Price of Horn Relay')).toHaveValue('');
    expect(table.getByLabelText('Minimum quantity of Gear Lever')).toHaveValue('10');
    expect(table.getByLabelText('How many Gear Lever you have now')).toHaveValue('');
  });

  it('adds one item, leaves the others, and moves on to the next', async () => {
    newItems.mockResolvedValueOnce({ items: [GEAR, HORN], as_of: AS_OF });
    newItems.mockResolvedValueOnce({ items: [GEAR, HORN], as_of: AS_OF });
    newItems.mockResolvedValue({ items: [HORN], as_of: AS_OF });
    const user = userEvent.setup();
    renderScreen();
    const table = within(await openNewItems(user, 2));

    await user.type(table.getByLabelText('How many Gear Lever you have now'), '20');
    await user.click(table.getByRole('button', { name: 'Add to stock: Gear Lever' }));

    expect(await screen.findByText('Gear Lever is now in stock.')).toBeInTheDocument();
    expect(addNewItemToStock).toHaveBeenCalledTimes(1);
    expect(addNewItemToStock).toHaveBeenCalledWith(
      'n1',
      { price: '450', min_qty: '10', stock_qty: '20' },
      expect.any(String),
    );
    expect(screen.getByRole('tab', { name: 'New items (1)' })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByLabelText('How many Horn Relay you have now')).toHaveFocus(),
    );
  });

  it('asks for what is missing before sending anything', async () => {
    newItems.mockResolvedValue({ items: [HORN], as_of: AS_OF });
    const user = userEvent.setup();
    renderScreen();
    const table = within(await openNewItems(user, 1));
    const add = table.getByRole('button', { name: 'Add to stock: Horn Relay' });

    await user.click(add);
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a price above zero.');
    await user.type(table.getByLabelText('Price of Horn Relay'), '90');
    for (const wrong of ['0', '2.5', 'abc']) {
      const quantity = table.getByLabelText('How many Horn Relay you have now');
      await user.clear(quantity);
      await user.type(quantity, `${wrong}{Enter}`);
      expect(screen.getByRole('alert')).toHaveTextContent(/whole number above zero/);
    }
    expect(addNewItemToStock).not.toHaveBeenCalled();
  });

  it('retries with the same key, and a changed count is a new one', async () => {
    newItems.mockResolvedValue({ items: [GEAR], as_of: AS_OF });
    addNewItemToStock.mockRejectedValue(new Error('network'));
    const user = userEvent.setup();
    renderScreen();
    const table = within(await openNewItems(user, 1));
    const quantity = table.getByLabelText('How many Gear Lever you have now');

    await user.type(quantity, '20{Enter}');
    await screen.findByRole('alert');
    await user.type(quantity, '{Enter}');
    await waitFor(() => expect(addNewItemToStock).toHaveBeenCalledTimes(2));
    await screen.findByRole('alert');
    await user.type(quantity, '1{Enter}');
    await waitFor(() => expect(addNewItemToStock).toHaveBeenCalledTimes(3));

    const keys = addNewItemToStock.mock.calls.map((call) => call[2] as string);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('is a read-only list without the permission to add stock', async () => {
    newItems.mockResolvedValue({ items: [GEAR], as_of: AS_OF });
    const user = userEvent.setup();
    renderScreen(false);
    const table = within(await openNewItems(user, 1));
    expect(table.getByText('Gear Lever')).toBeInTheDocument();
    expect(table.queryByRole('textbox')).not.toBeInTheDocument();
    expect(table.queryByRole('button')).not.toBeInTheDocument();
  });

  it('says so when there are none, and a failure to load is not mistaken for that', async () => {
    const user = userEvent.setup();
    renderScreen();
    await user.click(await screen.findByRole('tab', { name: 'New items' }));
    expect(await screen.findByText(/^No new items\./)).toBeInTheDocument();

    newItems.mockRejectedValue(new Error('network'));
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() =>
      expect(screen.queryByText(/^No new items\./)).not.toBeInTheDocument(),
    );
  });

  it('has no serious accessibility violations', async () => {
    newItems.mockResolvedValue({ items: [GEAR, HORN], as_of: AS_OF });
    const user = userEvent.setup();
    const { container } = renderScreen();
    await openNewItems(user, 2);
    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(
      results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
    ).toEqual([]);
  });
});

describe('deleting an item, and bringing it back', () => {
  const TIE_ROD = {
    product_id: 'p1',
    name: 'Tie Rod End Bolero',
    sku: null,
    default_selling_price: '450.0000',
    quantity: '4.000',
    deleted_at: '2026-12-24T10:00:00Z',
    days_left: 10,
  };

  function renderScreen(canEditItems = true) {
    return render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations={canEditItems}
        canEditItems={canEditItems}
        online
        businessDate={TODAY}
      />,
    );
  }

  it('takes it off the list at once, with no question asked, and offers Undo', async () => {
    const user = userEvent.setup();
    renderScreen();
    const list = within(await stockList());
    deleted.mockResolvedValue({ items: [TIE_ROD], recovery_days: 10 });

    await user.click(
      list.getByRole('button', { name: 'Delete Tie Rod End Bolero from stock' }),
    );

    expect(
      await screen.findByText('Tie Rod End Bolero was deleted.'),
    ).toBeInTheDocument();
    expect(deactivate).toHaveBeenCalledExactlyOnceWith('p1');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(list.queryByText('Tie Rod End Bolero')).not.toBeInTheDocument();
    expect(list.getByText('Oil Filter Scorpio')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Deleted items (1)' })).toBeInTheDocument();

    deleted.mockResolvedValue({ items: [], recovery_days: 10 });
    await user.click(
      screen.getByRole('button', { name: 'Undo deleting Tie Rod End Bolero' }),
    );
    expect(
      await screen.findByText('Tie Rod End Bolero is back in stock.'),
    ).toBeInTheDocument();
    expect(restore).toHaveBeenCalledExactlyOnceWith('p1');
    expect(within(await stockList()).getByText('Tie Rod End Bolero')).toBeInTheDocument();
  });

  it('keeps the item listed when the server refuses', async () => {
    deactivate.mockRejectedValue(new Error('network'));
    const user = userEvent.setup();
    renderScreen();
    const list = within(await stockList());
    await user.click(
      list.getByRole('button', { name: 'Delete Tie Rod End Bolero from stock' }),
    );
    expect(await screen.findByText(/^Tie Rod End Bolero: /)).toBeInTheDocument();
    expect(list.getByText('Tie Rod End Bolero')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Undo/ })).not.toBeInTheDocument();
  });

  it('restores from its own tab, which says how long is left', async () => {
    deleted.mockResolvedValue({
      items: [TIE_ROD, { ...TIE_ROD, product_id: 'p9', name: 'Horn', days_left: 1 }],
      recovery_days: 10,
    });
    const user = userEvent.setup();
    const { container } = renderScreen();
    await user.click(await screen.findByRole('tab', { name: 'Deleted items (2)' }));

    const table = within(screen.getByRole('table', { name: 'Deleted items' }));
    expect(table.getByText('10 days left')).toBeInTheDocument();
    expect(table.getByText('1 day left')).toBeInTheDocument();
    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(
      results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
    ).toEqual([]);

    deleted.mockResolvedValue({ items: [TIE_ROD], recovery_days: 10 });
    await user.click(table.getByRole('button', { name: 'Restore Horn to stock' }));
    expect(await screen.findByText('Horn is back in stock.')).toBeInTheDocument();
    expect(restore).toHaveBeenCalledExactlyOnceWith('p9');
    expect(screen.getByRole('tab', { name: 'Deleted items (1)' })).toBeInTheDocument();
  });

  it('can delete a new item from billing that was a mistake', async () => {
    newItems.mockResolvedValue({
      items: [
        {
          product_id: 'n1',
          name: 'Gaer Lever',
          selling_price: '0.0000',
          quantity_sold: '0.000',
          quantity: '0.000',
        },
      ],
      as_of: '2026-12-24T10:00:00Z',
    });
    const user = userEvent.setup();
    renderScreen();
    await user.click(await screen.findByRole('tab', { name: 'New items (1)' }));
    await user.click(
      screen.getByRole('button', { name: 'Delete Gaer Lever from stock' }),
    );
    expect(await screen.findByText('Gaer Lever was deleted.')).toBeInTheDocument();
    expect(deactivate).toHaveBeenCalledExactlyOnceWith('n1');
    expect(screen.getByRole('tab', { name: 'New items' })).toBeInTheDocument();
  });

  it('offers nothing to someone who may not delete', async () => {
    renderScreen(false);
    await stockList();
    expect(screen.queryByRole('button', { name: /^Delete/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Deleted/ })).not.toBeInTheDocument();
    expect(deleted).not.toHaveBeenCalled();
  });
});

describe('the pencils', () => {
  function show(props: Partial<React.ComponentProps<typeof StockScreen>> = {}) {
    render(
      <StockScreen
        initialView="items"
        canAdjust
        canAddStock
        canEditLocations
        canEditItems
        online
        businessDate={TODAY}
        {...props}
      />,
    );
  }
  const priceOf = (name: string) => ({ name: `Change the price of ${name}` });
  const quantityOf = (name: string) => ({ name: `Change the quantity of ${name}` });

  beforeEach(() => {
    balances.mockResolvedValue({
      items: ROWS.map((row) => ({ ...row, default_selling_price: '350.0000' })),
      as_of: '2026-10-30T10:00:00Z',
    });
  });

  it('changes a price and leaves the quantity alone', async () => {
    const user = userEvent.setup();
    show();
    await loaded();
    await user.click(screen.getByRole('button', priceOf('Oil Filter Scorpio')));
    const box = screen.getByRole('textbox', priceOf('Oil Filter Scorpio'));
    expect(box).toHaveValue('350');
    await user.clear(box);
    await user.type(box, '375');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    const list = within(await stockList());
    expect(await list.findByText('375')).toBeInTheDocument();
    expect(updateProduct).toHaveBeenCalledExactlyOnceWith('p2', {
      default_selling_price: '375',
    });
    expect(adjust).not.toHaveBeenCalled();
    // Only the row that was changed.
    expect(list.getByText('350')).toBeInTheDocument();
    expect(screen.getByRole('button', priceOf('Oil Filter Scorpio'))).toHaveFocus();
  });

  it('sends the difference from a counted quantity, naming both figures', async () => {
    const user = userEvent.setup();
    show();
    await loaded();
    await user.click(screen.getByRole('button', quantityOf('Oil Filter Scorpio')));
    const box = screen.getByRole('textbox', quantityOf('Oil Filter Scorpio'));
    await user.clear(box);
    await user.type(box, '40{Enter}');

    await waitFor(() => expect(adjust).toHaveBeenCalledTimes(1));
    expect(adjust.mock.calls[0]![0]).toEqual({
      product_id: 'p2',
      quantity_delta: '-2',
      reason_code: 'adjustment_decrease',
      reason_text: 'Changed on the Inventory page from 42 to 40',
    });
    expect(updateProduct).not.toHaveBeenCalled();
    await waitFor(() => expect(balances).toHaveBeenCalledTimes(2));
  });

  it('records an increase as one', async () => {
    const user = userEvent.setup();
    show();
    await loaded();
    await user.click(screen.getByRole('button', quantityOf('Tie Rod End Bolero')));
    await user.keyboard('9{Enter}');
    await waitFor(() => expect(adjust).toHaveBeenCalledTimes(1));
    expect(adjust.mock.calls[0]![0]).toMatchObject({
      quantity_delta: '5',
      reason_code: 'adjustment_increase',
    });
  });

  it('writes nothing when the quantity is unchanged or the edit is cancelled', async () => {
    const user = userEvent.setup();
    show();
    await loaded();
    await user.click(screen.getByRole('button', quantityOf('Oil Filter Scorpio')));
    await user.keyboard('{Enter}');
    await user.click(await screen.findByRole('button', quantityOf('Oil Filter Scorpio')));
    await user.keyboard('7{Escape}');
    expect(screen.queryByRole('textbox', quantityOf('Oil Filter Scorpio'))).toBeNull();
    expect(adjust).not.toHaveBeenCalled();
  });

  it('says what is wrong with a figure it will not send', async () => {
    const user = userEvent.setup();
    show();
    await loaded();
    await user.click(screen.getByRole('button', priceOf('Oil Filter Scorpio')));
    await user.keyboard('0{Enter}');
    expect(await screen.findByText('Enter a price above zero.')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', quantityOf('Oil Filter Scorpio')));
    await user.keyboard('-1{Enter}');
    expect(await screen.findByText('Enter how many there are now.')).toBeInTheDocument();
    expect(updateProduct).not.toHaveBeenCalled();
    expect(adjust).not.toHaveBeenCalled();
  });

  it('keeps the box open when the server refuses, and retries under the same key', async () => {
    const user = userEvent.setup();
    adjust.mockRejectedValueOnce(new Error('network'));
    show();
    await loaded();
    await user.click(screen.getByRole('button', quantityOf('Oil Filter Scorpio')));
    await user.keyboard('40{Enter}');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(adjust).toHaveBeenCalledTimes(2));
    expect(adjust.mock.calls[1]![1]).toBe(adjust.mock.calls[0]![1]);
  });

  it('shows each pencil only to somebody who may use it', async () => {
    show({ canEditItems: false, canAdjust: false });
    await loaded();
    expect(screen.queryByRole('button', { name: /^Change the/ })).toBeNull();
  });
});

describe('opening Inventory', () => {
  it('opens on All items and excludes Where it is kept', () => {
    render(<StockScreen canAdjust canAddStock canEditItems businessDate={TODAY} />);
    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(3);
    expect(tabs[0]).toHaveTextContent('All items');
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    expect(tabs[1]).toHaveTextContent('New items');
    expect(tabs[2]).toHaveTextContent('Deleted items');
    expect(screen.queryByRole('tab', { name: 'Where it is kept' })).toBeNull();
  });

  it('shows compact location codes and Location pending in All items', async () => {
    locationsForProducts.mockResolvedValue({
      items: [
        {
          product_id: 'p1',
          locations: [
            {
              code: 'G1R3S2',
              shelf_id: 's1',
              shelf_name: 'R3S2',
              rack_id: 'r3',
              rack_name: 'Rack 3',
              godam_id: 'g1',
              godam_name: 'Godam 1',
              godam_sequence_no: 1,
              rack_sequence_no: 3,
              shelf_sequence_no: 2,
            },
          ],
        },
      ],
    });
    render(<StockScreen canAdjust canAddStock canEditItems businessDate={TODAY} />);
    expect(await screen.findByTestId('stock-location')).toHaveTextContent('G1R3S2');
    expect(screen.getByTestId('stock-location')).toHaveAttribute(
      'title',
      'Godam 1 › Rack 3 › R3S2',
    );
    expect(screen.getByTestId('stock-location-pending')).toHaveTextContent(
      'Location pending',
    );
  });
});
