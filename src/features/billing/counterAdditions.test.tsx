/**
 * The three billing-counter additions the owner asked for on 2026-11-07.
 *
 * * Adding a **new item** straight from the Item cell, when the catalogue has nothing —
 *   with no popup since 2026-12-23.
 * * **Mechanic Name** suggestions, saved and reused.
 * * The **packing tick** per bill row.
 *
 * The assertions that matter most here are the *negative* ones, because each feature has
 * a way of being wrong that looks right on screen:
 *
 * * creating a product must **not** claim a price or stock, and must **not** be offered when the
 *   search merely has not answered yet (that is how duplicates get made);
 * * the packing tick must **not** reach the server, the printed bill or the total;
 * * a failure to save a mechanic must **not** lose what was typed on the bill.
 */

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { db } from '@/db/schema';
import type { LocalDraft, LocalDraftLine } from '@/db/schema';
import { toUpsertPayload } from './draftStore';
import { BillGrid } from './BillGrid';
import { ItemCell } from './ItemCell';
import { MechanicPicker } from './MechanicPicker';

const mocks = vi.hoisted(() => ({
  search: vi.fn(),
  createNewItem: vi.fn(),
  mechanicSearch: vi.fn(),
  mechanicEnsure: vi.fn(),
  locationsForProducts: vi.fn(),
}));

vi.mock('@/api/endpoints', () => ({
  catalog: { search: mocks.search },
  inventory: { createNewItem: mocks.createNewItem },
  locations: { forProducts: mocks.locationsForProducts },
  mechanics: { search: mocks.mechanicSearch, ensure: mocks.mechanicEnsure },
}));

const CREATED_PRODUCT = {
  id: 'p-new',
  name: 'BRAKE SHOE XL',
  sku: null,
  unit: { code: 'NOS', name: 'Numbers', allows_fraction: false, decimal_places: 0 },
  default_selling_price: '0.0000',
  is_active: true,
  stock: null,
};

/** The button that adds what was typed. One press; there is no second step. */
const ADD = { name: 'Add to this bill as a new item' };

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.search.mockResolvedValue({ items: [], page: {} });
  mocks.locationsForProducts.mockResolvedValue({ items: [] });
  mocks.createNewItem.mockResolvedValue({
    product: CREATED_PRODUCT,
    awaiting_stock: true,
  });
  mocks.mechanicSearch.mockResolvedValue({ items: [], page: {} });
  mocks.mechanicEnsure.mockResolvedValue({
    id: 'm1',
    name: 'Ramesh',
    phone: null,
    is_active: true,
    use_count: 1,
    last_used_at: null,
    created: true,
  });
  await db.open();
  await db.drafts.clear();
  await db.outbox.clear();
});

function renderCell(overrides: Partial<React.ComponentProps<typeof ItemCell>> = {}) {
  const onPick = vi.fn();
  render(
    <ItemCell
      row={0}
      billId="draft-1"
      line={undefined}
      online
      readOnly={false}
      canCreateProduct
      onPick={onPick}
      onFocusCell={vi.fn()}
      onMove={vi.fn()}
      {...overrides}
    />,
  );
  return { onPick };
}

// --- F1: adding a missing item from the bill ----------------------------------

describe('adding a new item from the bill', () => {
  it('is offered once a search has come back with nothing', async () => {
    const user = userEvent.setup();
    renderCell();

    await user.type(screen.getByLabelText(/Item, row 1/), 'BRAKE SHOE XL');

    expect(await screen.findByRole('button', ADD)).toBeInTheDocument();
  });

  it('is NOT offered before the search has answered', () => {
    // The whole point of tracking "a search completed empty" separately from
    // "there are no hits": offering it while results are in flight is how a cashier
    // creates a duplicate of a part that was about to appear.
    renderCell();
    expect(screen.queryByRole('button', ADD)).not.toBeInTheDocument();
  });

  it('is NOT offered to a user who may not create a product', async () => {
    const user = userEvent.setup();
    renderCell({ canCreateProduct: false });

    await user.type(screen.getByLabelText(/Item, row 1/), 'BRAKE SHOE XL');

    await waitFor(() => expect(mocks.search).toHaveBeenCalled());
    expect(screen.queryByRole('button', ADD)).not.toBeInTheDocument();
  });

  it('is NOT offered when the results came from the offline cache', async () => {
    const user = userEvent.setup();
    // "Not in the copy saved on this computer" is not evidence the catalogue lacks it.
    renderCell({ online: false });

    await user.type(screen.getByLabelText(/Item, row 1/), 'BRAKE SHOE XL');

    expect(screen.queryByRole('button', ADD)).not.toBeInTheDocument();
  });

  it('puts it on the bill at once: no popup, no questions', async () => {
    const user = userEvent.setup();
    const { onPick } = renderCell();

    await user.type(screen.getByLabelText(/Item, row 1/), 'BRAKE SHOE XL');
    await user.click(await screen.findByRole('button', ADD));

    await waitFor(() =>
      expect(onPick).toHaveBeenCalledWith(
        expect.objectContaining({
          productId: 'p-new',
          name: 'BRAKE SHOE XL',
          isNewItem: true,
        }),
      ),
    );
    // Only the name was sent, so nothing about a price or a stock figure was made up.
    expect(mocks.createNewItem).toHaveBeenCalledWith('BRAKE SHOE XL');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('a double press adds one item', async () => {
    const user = userEvent.setup();
    let finish: (value: unknown) => void = () => undefined;
    mocks.createNewItem.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { onPick } = renderCell();

    await user.type(screen.getByLabelText(/Item, row 1/), 'BRAKE SHOE XL');
    await screen.findByRole('button', ADD);
    await user.keyboard('{Enter}{Enter}');
    finish({ product: CREATED_PRODUCT, awaiting_stock: true });

    await waitFor(() => expect(onPick).toHaveBeenCalledTimes(1));
    expect(mocks.createNewItem).toHaveBeenCalledTimes(1);
  });

  it('keeps what was typed when adding fails, says so, and Enter tries again', async () => {
    const user = userEvent.setup();
    mocks.createNewItem.mockRejectedValueOnce(new Error('network'));
    const { onPick } = renderCell();

    const cell = screen.getByLabelText(/Item, row 1/);
    await user.type(cell, 'BRAKE SHOE XL');
    await screen.findByRole('button', ADD);
    await user.keyboard('{Enter}');

    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be added/);
    expect(cell).toHaveValue('BRAKE SHOE XL');
    expect(onPick).not.toHaveBeenCalled();

    await user.keyboard('{Enter}');
    await waitFor(() => expect(onPick).toHaveBeenCalledTimes(1));
  });

  it('an ordinary part the server already had is not treated as new', async () => {
    // Two counters typing the same name: the second is given the first one's product.
    const user = userEvent.setup();
    mocks.createNewItem.mockResolvedValue({
      product: { ...CREATED_PRODUCT, default_selling_price: '450.0000' },
      awaiting_stock: false,
    });
    const { onPick } = renderCell();

    await user.type(screen.getByLabelText(/Item, row 1/), 'BRAKE SHOE XL');
    await user.click(await screen.findByRole('button', ADD));
    await waitFor(() =>
      expect(onPick).toHaveBeenCalledWith(
        expect.objectContaining({ isNewItem: false, unitPrice: '450.0000' }),
      ),
    );
  });
});

// --- F2: the mechanic picker --------------------------------------------------

describe('Mechanic Name suggestions', () => {
  function renderPicker(value = '') {
    const onChange = vi.fn();
    const onDone = vi.fn();
    render(
      <MechanicPicker
        value={value}
        onChange={onChange}
        onDone={onDone}
        resetKey="draft-1"
      />,
    );
    return { onChange, onDone };
  }

  it('asks for the recently-used list as soon as the field is focused', async () => {
    const user = userEvent.setup();
    renderPicker();

    await user.click(screen.getByLabelText('Mechanic Name'));

    // An empty query is a real request — it is what returns the recent names.
    await waitFor(() => expect(mocks.mechanicSearch).toHaveBeenCalled());
    expect(mocks.mechanicSearch.mock.calls[0]?.[0]).toBeUndefined();
  });

  it('offers a matching saved mechanic and picks it with Enter', async () => {
    mocks.mechanicSearch.mockResolvedValue({
      items: [
        {
          id: 'm1',
          name: 'Ramesh',
          phone: null,
          is_active: true,
          use_count: 3,
          last_used_at: null,
        },
      ],
      page: {},
    });
    const user = userEvent.setup();
    const { onChange } = renderPicker();

    await user.type(screen.getByLabelText('Mechanic Name'), 'ram');
    await screen.findByRole('option', { name: /Ramesh/ });
    await user.keyboard('{Enter}');

    expect(onChange).toHaveBeenCalledWith('Ramesh');
  });

  it('saves a newly typed name so the next bill can suggest it', async () => {
    const user = userEvent.setup();
    renderPicker();

    const input = screen.getByLabelText('Mechanic Name');
    await user.type(input, 'Ramesh');
    await user.tab();

    await waitFor(() => expect(mocks.mechanicEnsure).toHaveBeenCalledWith('Ramesh'));
  });

  it('does not re-save the same name on every blur', async () => {
    const user = userEvent.setup();
    renderPicker();

    const input = screen.getByLabelText('Mechanic Name');
    await user.type(input, 'Ramesh');
    await user.tab();
    await waitFor(() => expect(mocks.mechanicEnsure).toHaveBeenCalledTimes(1));

    await user.click(input);
    await user.tab();

    expect(mocks.mechanicEnsure).toHaveBeenCalledTimes(1);
  });

  it('keeps the typed name on the bill when saving the suggestion fails', async () => {
    mocks.mechanicEnsure.mockRejectedValue(new Error('offline'));
    const user = userEvent.setup();
    const { onChange } = renderPicker();

    await user.type(screen.getByLabelText('Mechanic Name'), 'Ramesh');
    await user.tab();

    // The draft was updated first and unconditionally. Losing the convenience of a
    // suggestion must never cost the name on the bill in front of the customer.
    expect(onChange).toHaveBeenCalledWith('Ramesh');
    expect(
      await screen.findByText(/could not be saved for next time/i),
    ).toBeInTheDocument();
  });

  it('leaves Space as an ordinary character so two-word names are typeable', async () => {
    mocks.mechanicSearch.mockResolvedValue({
      items: [
        {
          id: 'm1',
          name: 'Ramesh',
          phone: null,
          is_active: true,
          use_count: 1,
          last_used_at: null,
        },
      ],
      page: {},
    });
    const user = userEvent.setup();
    renderPicker();

    const input = screen.getByLabelText('Mechanic Name');
    await user.type(input, 'Ramesh Kumar');

    // If Space selected from the list, this would read "Ramesh".
    expect(input).toHaveValue('Ramesh Kumar');
  });
});

// --- F4: the packing tick -----------------------------------------------------

const LINE: LocalDraftLine = {
  id: 'l1',
  line_no: 1,
  product_id: 'p1',
  product_name: 'AXEL PACKING',
  sku: 'AX-1',
  unit_code: 'NOS',
  quantity: '2',
  unit_price: '100',
  catalog_price_at_add: '100',
  price_source: 'catalog',
  discount_percent: '0',
  known_stock: '5',
  stock_as_of: new Date().toISOString(),
};

describe('the packing tick', () => {
  function renderGrid(line: LocalDraftLine = LINE) {
    const onChangeLine = vi.fn();
    render(
      <BillGrid
        billId="draft-1"
        lines={[line]}
        readOnly={false}
        online
        canOverridePrice
        canCreateProduct
        onAddProduct={vi.fn()}
        onChangeLine={onChangeLine}
        onRemoveLine={vi.fn()}
      />,
    );
    return { onChangeLine };
  }

  it('offers a tick per bill row', () => {
    renderGrid();
    expect(
      screen.getByRole('checkbox', { name: /AXEL PACKING has been brought/i }),
    ).toBeInTheDocument();
  });

  it('records the tick against the line', async () => {
    const user = userEvent.setup();
    const { onChangeLine } = renderGrid();

    await user.click(screen.getByRole('checkbox', { name: /AXEL PACKING/i }));

    expect(onChangeLine).toHaveBeenCalledWith('l1', { collected: true });
  });

  it('does not change the line total', async () => {
    const user = userEvent.setup();
    renderGrid();
    const row = screen.getByRole('checkbox', { name: /AXEL PACKING/i }).closest('tr');

    const before = within(row as HTMLElement).getByText('200');
    await user.click(screen.getByRole('checkbox', { name: /AXEL PACKING/i }));

    expect(before).toBeInTheDocument();
  });

  it('is NOT sent to the server with the draft', () => {
    // `toUpsertPayload` enumerates its fields, and this is the test that fails if
    // somebody "simplifies" it into a spread.
    const draft: LocalDraft = {
      id: 'd1',
      counter_id: 'c1',
      label: 'New bill',
      version: null,
      status: 'editing',
      header: {
        customer_id: null,
        customer_name: '',
        customer_business_name: '',
        vehicle_number: '',
        mechanic_name: 'Ramesh',
        phone: '',
        notes: '',
        is_credit_intent: false,
      },
      lines: [{ ...LINE, collected: true }],
      dirty: true,
      last_synced_at: null,
      conflict: null,
      invoice_id: null,
      updated_at: new Date().toISOString(),
    };

    const payload = toUpsertPayload(draft);

    const [item] = payload.items ?? [];
    expect(item).toBeDefined();
    expect(item).not.toHaveProperty('collected');
    expect(JSON.stringify(payload)).not.toContain('collected');
  });

  it('reads back as unticked for a draft written before the field existed', () => {
    // No Dexie version bump was needed precisely because `undefined` is falsy.
    const { collected, ...withoutField } = { ...LINE, collected: true };
    void collected;
    renderGrid(withoutField);

    expect(screen.getByRole('checkbox', { name: /AXEL PACKING/i })).not.toBeChecked();
  });
});

// --- the `Damage Filter` / `Diesel Filter` case (owner report, 2026-11-08) -----
//
// The owner typed `Damage Filter`, the catalogue answered with `Diesel Filter`, and two
// things went wrong at once:
//
//   * `Diesel Filter` was pre-highlighted, so one press of `Enter` put a part the
//     customer never asked for onto a real bill;
//   * "Add New Item to Stock" switched itself off, because it was gated on the result
//     list being *empty* — so there was no way to add the part that genuinely did not
//     exist.
//
// They share one cause: the client threw away the server's `match.kind` and treated a
// trigram neighbour exactly like a part code the cashier had typed the start of. These
// tests pin both halves, and the positive cases that must not slow down.

const DIESEL_FILTER = {
  id: 'p-diesel',
  name: 'DIESEL FILTER',
  sku: 'DF-100',
  unit: { code: 'NOS', name: 'Numbers', allows_fraction: false, decimal_places: 0 },
  default_selling_price: '240',
  is_active: true,
  stock: null,
  /** What `SEARCH_SQL`'s bottom tier returns: `similarity(search_text, …) * 40`. */
  match: { kind: 'fuzzy', score: 18 },
};

describe('a merely-similar part is suggested, never chosen', () => {
  it('does not highlight a fuzzy match, so Enter cannot put the wrong part on a bill', async () => {
    const user = userEvent.setup();
    mocks.search.mockResolvedValue({ items: [DIESEL_FILTER], page: {} });
    const { onPick } = renderCell();

    const cell = screen.getByLabelText(/Item, row 1/);
    await user.type(cell, 'Damage Filter');
    // The suggestion is on screen...
    expect(await screen.findByText('DIESEL FILTER')).toBeInTheDocument();
    // ...and nothing is armed under Enter.
    expect(cell).not.toHaveAttribute('aria-activedescendant');

    // `Enter` adds the part that was typed. The look-alike is never what lands.
    await user.keyboard('{Enter}');
    await waitFor(() => expect(onPick).toHaveBeenCalledTimes(1));
    expect(onPick).not.toHaveBeenCalledWith(
      expect.objectContaining({ productId: 'p-diesel' }),
    );
  });

  it('still offers to create the part the cashier actually typed', async () => {
    const user = userEvent.setup();
    mocks.search.mockResolvedValue({ items: [DIESEL_FILTER], page: {} });
    renderCell();

    await user.type(screen.getByLabelText(/Item, row 1/), 'Damage Filter');

    expect(await screen.findByRole('button', ADD)).toBeInTheDocument();
    // And it says so in terms that cannot be mistaken for the suggestion above it.
    expect(
      await screen.findByText(/None of these is “Damage Filter”/),
    ).toBeInTheDocument();
  });

  it('Enter adds what was typed when only suggestions came back', async () => {
    const user = userEvent.setup();
    mocks.search.mockResolvedValue({ items: [DIESEL_FILTER], page: {} });
    const { onPick } = renderCell();

    await user.type(screen.getByLabelText(/Item, row 1/), 'Damage Filter');
    await screen.findByText('DIESEL FILTER');
    await user.keyboard('{Enter}');

    // The owner's keyboard-only path: type the name, press Enter. The part typed goes on
    // the bill, never the suggestion beside it.
    await waitFor(() => expect(onPick).toHaveBeenCalledTimes(1));
    expect(mocks.createNewItem).toHaveBeenCalledWith('Damage Filter');
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ productId: 'p-new' }));
  });

  it('↓ then Enter does pick the suggestion — it is reachable, just not armed', async () => {
    const user = userEvent.setup();
    mocks.search.mockResolvedValue({ items: [DIESEL_FILTER], page: {} });
    const { onPick } = renderCell();

    await user.type(screen.getByLabelText(/Item, row 1/), 'Damage Filter');
    await screen.findByText('DIESEL FILTER');
    await user.keyboard('{ArrowDown}');
    await user.keyboard('{Enter}');

    expect(onPick).toHaveBeenCalledWith(
      expect.objectContaining({ productId: 'p-diesel', name: 'DIESEL FILTER' }),
    );
  });

  it('clicking a suggestion still selects it', async () => {
    const user = userEvent.setup();
    mocks.search.mockResolvedValue({ items: [DIESEL_FILTER], page: {} });
    const { onPick } = renderCell();

    await user.type(screen.getByLabelText(/Item, row 1/), 'Damage Filter');
    await user.click(await screen.findByText('DIESEL FILTER'));

    expect(onPick).toHaveBeenCalledWith(
      expect.objectContaining({ productId: 'p-diesel' }),
    );
  });
});

describe('a part the cashier typed the start of is still chosen instantly', () => {
  it('highlights a name-prefix match and Enter picks it', async () => {
    // The speed requirement (FR-BILL-001). Nothing about the fix may add a keystroke to
    // the 99% of searches that are a prefix of a real part.
    const user = userEvent.setup();
    mocks.search.mockResolvedValue({
      items: [{ ...DIESEL_FILTER, match: { kind: 'name_prefix', score: 60 } }],
      page: {},
    });
    const { onPick } = renderCell();

    const cell = screen.getByLabelText(/Item, row 1/);
    await user.type(cell, 'DIES');
    await screen.findByText('DIESEL FILTER');
    expect(cell).toHaveAttribute('aria-activedescendant');

    await user.keyboard('{Enter}');
    expect(onPick).toHaveBeenCalledWith(
      expect.objectContaining({ productId: 'p-diesel' }),
    );
  });

  it('does NOT offer to create a part whose name is already in the catalogue', async () => {
    // The duplicate-protection half: an exact name means choose it, never add a second.
    const user = userEvent.setup();
    mocks.search.mockResolvedValue({
      items: [{ ...DIESEL_FILTER, match: { kind: 'name_prefix', score: 60 } }],
      page: {},
    });
    renderCell();

    await user.type(screen.getByLabelText(/Item, row 1/), 'Diesel Filter');

    await waitFor(() => expect(mocks.search).toHaveBeenCalled());
    await screen.findByText('DIESEL FILTER');
    expect(screen.queryByRole('button', ADD)).not.toBeInTheDocument();
  });

  it('does NOT offer to create when the typed text is an existing part code', async () => {
    const user = userEvent.setup();
    mocks.search.mockResolvedValue({
      items: [{ ...DIESEL_FILTER, match: { kind: 'exact_sku', score: 100 } }],
      page: {},
    });
    renderCell();

    await user.type(screen.getByLabelText(/Item, row 1/), 'DF-100');

    await screen.findByText('DIESEL FILTER');
    expect(screen.queryByRole('button', ADD)).not.toBeInTheDocument();
  });
});
