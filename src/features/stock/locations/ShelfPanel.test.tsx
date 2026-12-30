/**
 * One shelf's contents, rendered.
 *
 * The assertion that matters most is about **wording**, which is unusual for a test and
 * deliberate here: the quantity beside an item is the shop's whole stock of it, not a
 * count of what is on this shelf. If that label ever goes missing, two shelves holding the
 * same part read as twice the stock, and somebody orders against a number that does not
 * exist. The same goes for taking an item off a shelf — a `Remove` button beside a stock
 * figure has to say outright that no stock changes.
 *
 * The rest: the filter matches the billing search's normalisation, an empty shelf and an
 * empty filter say different things, and the panel passes axe.
 */

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { StorageLocation } from '@/api/types';
import { ShelfPanel } from './ShelfPanel';

const items = vi.fn();
const place = vi.fn();
const unplace = vi.fn();
const createItem = vi.fn();
const units = vi.fn();
const uploadImage = vi.fn();

vi.mock('@/api/endpoints', () => ({
  catalog: {
    units: (...args: unknown[]) => units(...args) as unknown,
  },
  productImages: {
    upload: (...args: unknown[]) => uploadImage(...args) as unknown,
  },
  locations: {
    items: (...args: unknown[]) => items(...args) as unknown,
    place: (...args: unknown[]) => place(...args) as unknown,
    unplace: (...args: unknown[]) => unplace(...args) as unknown,
    createItem: (...args: unknown[]) => createItem(...args) as unknown,
  },
}));

/** The picker is the billing search; its own behaviour is tested where it lives. */
vi.mock('@/features/billing/ProductSearch', () => ({
  ProductSearch: ({
    onPick,
    footer,
  }: {
    onPick: (hit: { productId: string; name: string }) => void;
    footer?: (state: {
      query: string;
      busy: boolean;
      hasHits: boolean;
    }) => React.ReactNode;
  }) => (
    <div>
      <button
        type="button"
        onClick={() => onPick({ productId: 'p9', name: 'Spark plug' })}
      >
        pick Spark plug
      </button>
      {footer ? footer({ query: 'New Gasket Kit', busy: false, hasHits: false }) : null}
    </div>
  ),
}));

const SHELF: StorageLocation = {
  id: 's1',
  kind: 'shelf',
  parent_id: 'r1',
  name: 'R1S1',
  sequence_no: 1,
  row_no: 1,
  column_no: 1,
  note: null,
  child_count: 0,
  item_count: 2,
};

const ROWS = [
  {
    product_id: 'p1',
    name: 'Tie Rod End Bolero',
    sku: 'TT-407-BS',
    stock_quantity: '4.000',
    reorder_level: '10.000',
    placement_count: 1,
  },
  {
    product_id: 'p2',
    name: 'Oil Filter Scorpio',
    sku: null,
    stock_quantity: '42.000',
    reorder_level: null,
    // Kept in two places. The figure above is still the whole shop's stock.
    placement_count: 2,
  },
];

function renderPanel(canEdit = true, canCreateItem = true) {
  return render(
    <ShelfPanel
      shelf={SHELF}
      rackName="Rack 1"
      godamName="Godam 1"
      canEdit={canEdit}
      canCreateItem={canCreateItem}
      online
      onChanged={() => {}}
    />,
  );
}

beforeEach(() => {
  items.mockReset();
  place.mockReset();
  unplace.mockReset();
  createItem.mockReset();
  units.mockReset();
  uploadImage.mockReset().mockResolvedValue({ id: 'img-1' });
  items.mockResolvedValue({
    items: ROWS,
    page: { next_cursor: null, has_more: false, limit: 200 },
  });
  place.mockResolvedValue(undefined);
  unplace.mockResolvedValue(undefined);
  units.mockResolvedValue([
    { id: 'u1', code: 'PCS', name: 'Pieces', allows_fraction: false, decimal_places: 0 },
  ]);
  createItem.mockResolvedValue({
    product_id: 'p-new',
    name: 'New Gasket Kit',
    sku: null,
    unit_code: 'PCS',
    default_selling_price: '250.00',
    mrp: null,
    stock_quantity: '0',
    reorder_level: '5',
    location_id: 's1',
    code: 'G1R1S1',
  });
});

async function loaded(): Promise<void> {
  await screen.findByText('Tie Rod End Bolero');
}

describe('what the quantity means', () => {
  it('says the figure is the shop total, not a shelf count', async () => {
    // The single most misreadable thing on this screen.
    renderPanel();
    await loaded();
    expect(screen.getByText('Shop total, not a shelf count')).toBeInTheDocument();
  });

  it('says when an item is kept somewhere else too', async () => {
    // Without this, 42 on two shelves reads as 84 in the shop.
    renderPanel();
    await loaded();
    expect(screen.getByText('Also on 1 other shelf')).toBeInTheDocument();
  });

  it('marks a low item with words, not only a colour', async () => {
    renderPanel();
    await loaded();
    expect(screen.getByText('Running low')).toBeInTheDocument();
  });

  it('shows the path to the shelf', async () => {
    renderPanel();
    await loaded();
    expect(screen.getByText('Godam 1 › Rack 1 › R1S1')).toBeInTheDocument();
  });
});

describe('the filter', () => {
  it('finds a part code however it is typed', async () => {
    // The same normalisation as the counter's search: `tt407` finds `TT-407-BS`.
    const user = userEvent.setup();
    renderPanel();
    await loaded();

    await user.type(screen.getByLabelText('Find an item here'), 'tt407');
    expect(screen.getByText('Tie Rod End Bolero')).toBeInTheDocument();
    expect(screen.queryByText('Oil Filter Scorpio')).not.toBeInTheDocument();
  });

  it('distinguishes an empty shelf from an unmatched filter', async () => {
    const user = userEvent.setup();
    renderPanel();
    await loaded();

    await user.type(screen.getByLabelText('Find an item here'), 'zzzz');
    expect(await screen.findByText(/No item here matches/)).toBeInTheDocument();
  });

  it('says a shelf is empty when it is', async () => {
    items.mockResolvedValue({
      items: [],
      page: { next_cursor: null, has_more: false, limit: 200 },
    });
    renderPanel();
    expect(await screen.findByText(/Nothing is kept here yet/)).toBeInTheDocument();
  });
});

describe('putting an item here', () => {
  it('records the placement against this shelf', async () => {
    const user = userEvent.setup();
    renderPanel();
    await loaded();

    await user.click(screen.getByRole('button', { name: 'Put an item here' }));
    await user.click(await screen.findByRole('button', { name: 'pick Spark plug' }));

    await waitFor(() => expect(place).toHaveBeenCalledWith('s1', 'p9'));
    expect(await screen.findByText('Spark plug is now kept here.')).toBeInTheDocument();
  });

  it('creates a brand-new item with whole-number initial stock (0 or 25), no SKU, optional MRP null, and optional images', async () => {
    const user = userEvent.setup();
    createItem.mockResolvedValueOnce({
      product_id: 'p-new',
      name: 'New Gasket Kit',
      sku: null,
      unit_code: 'PCS',
      default_selling_price: '250.0000',
      mrp: null,
      stock_quantity: '25.000',
      reorder_level: '5.000',
      location_id: 's1',
      code: 'G1R1S1',
    });
    renderPanel(true, true);
    await loaded();

    await user.click(screen.getByRole('button', { name: 'Put an item here' }));
    await user.click(
      await screen.findByRole('button', {
        name: 'Product not found in Stock? Add new item',
      }),
    );

    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByLabelText('Product / item name')).toHaveValue('New Gasket Kit');
    expect(dialog.queryByLabelText(/SKU|Part code/i)).not.toBeInTheDocument();

    await user.type(dialog.getByLabelText('Selling price'), '250');
    await user.type(dialog.getByLabelText('Initial stock quantity'), '2.5');
    await user.type(dialog.getByLabelText('Minimum stock quantity'), '5');
    await user.click(dialog.getByRole('button', { name: 'Add item & place on shelf' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(
      /initial stock quantity.*whole number, 0 or above/i,
    );
    expect(createItem).not.toHaveBeenCalled();

    const qtyInput = dialog.getByLabelText('Initial stock quantity');
    await user.clear(qtyInput);
    await user.type(qtyInput, '25');

    const file = new File([new Uint8Array([1, 2, 3])], 'gasket.png', {
      type: 'image/png',
    });
    await user.upload(dialog.getByLabelText(/Add images/i), file);
    expect(dialog.getByText('gasket.png')).toBeInTheDocument();

    await user.click(dialog.getByRole('button', { name: 'Add item & place on shelf' }));

    await waitFor(() =>
      expect(createItem).toHaveBeenCalledWith(
        's1',
        {
          name: 'New Gasket Kit',
          default_selling_price: '250',
          mrp: null,
          initial_quantity: '25',
          reorder_level: '5',
          unit_code: 'PCS',
        },
        expect.stringMatching(/^[0-9a-f-]{36}$/),
      ),
    );
    await waitFor(() => expect(uploadImage).toHaveBeenCalledWith('p-new', file));
    expect(
      await screen.findByText(/New Gasket Kit was created in Stock \(25 in stock\)/),
    ).toBeInTheDocument();
  });

  it('creates a brand-new item with initial stock = 0 without treating min qty as stock', async () => {
    const user = userEvent.setup();
    renderPanel(true, true);
    await loaded();

    await user.click(screen.getByRole('button', { name: 'Put an item here' }));
    await user.click(
      await screen.findByRole('button', {
        name: 'Product not found in Stock? Add new item',
      }),
    );

    const dialog = within(screen.getByRole('dialog'));
    await user.type(dialog.getByLabelText('Selling price'), '120');
    await user.type(dialog.getByLabelText('Initial stock quantity'), '0');
    await user.type(dialog.getByLabelText('Minimum stock quantity'), '7');
    await user.click(dialog.getByRole('button', { name: 'Add item & place on shelf' }));

    await waitFor(() =>
      expect(createItem).toHaveBeenCalledWith(
        's1',
        {
          name: 'New Gasket Kit',
          default_selling_price: '120',
          mrp: null,
          initial_quantity: '0',
          reorder_level: '7',
          unit_code: 'PCS',
        },
        expect.stringMatching(/^[0-9a-f-]{36}$/),
      ),
    );
    expect(
      await screen.findByText(/New Gasket Kit was created in Stock \(0 in stock\)/),
    ).toBeInTheDocument();
  });

  it('hides the add-new-item action when canCreateItem is false', async () => {
    const user = userEvent.setup();
    renderPanel(true, false);
    await loaded();

    await user.click(screen.getByRole('button', { name: 'Put an item here' }));
    expect(
      screen.queryByRole('button', { name: 'Product not found in Stock? Add new item' }),
    ).not.toBeInTheDocument();
  });
});

describe('taking an item off', () => {
  it('says outright that no stock changes', async () => {
    // "Remove" beside a stock figure reads as destructive. It is not.
    const user = userEvent.setup();
    renderPanel();
    await loaded();

    await user.click(
      screen.getByRole('button', { name: 'Take Tie Rod End Bolero off this shelf' }),
    );
    expect(await screen.findByText(/Its stock does not change/)).toBeInTheDocument();
    expect(unplace).not.toHaveBeenCalled();
  });

  it('removes only after it is confirmed', async () => {
    const user = userEvent.setup();
    renderPanel();
    await loaded();

    await user.click(
      screen.getByRole('button', { name: 'Take Tie Rod End Bolero off this shelf' }),
    );
    await user.click(screen.getByRole('button', { name: 'Yes, take it off' }));

    await waitFor(() => expect(unplace).toHaveBeenCalledWith('s1', 'p1'));
  });
});

describe('without permission', () => {
  it('shows the contents and none of the controls', async () => {
    renderPanel(false);
    await loaded();

    expect(
      screen.queryByRole('button', { name: 'Put an item here' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Take Tie Rod End Bolero off/ }),
    ).not.toBeInTheDocument();
  });
});

describe('accessibility', () => {
  it('has no axe violations', async () => {
    const { container } = renderPanel();
    await loaded();
    const results = await axe.run(container, { rules: { region: { enabled: false } } });
    expect(
      results.violations.filter((violation) =>
        ['serious', 'critical'].includes(violation.impact ?? ''),
      ),
    ).toEqual([]);
  });
});
