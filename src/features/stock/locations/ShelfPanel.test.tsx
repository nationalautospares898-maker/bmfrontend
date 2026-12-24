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

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { StorageLocation } from '@/api/types';
import { ShelfPanel } from './ShelfPanel';

const items = vi.fn();
const place = vi.fn();
const unplace = vi.fn();

vi.mock('@/api/endpoints', () => ({
  locations: {
    items: (...args: unknown[]) => items(...args) as unknown,
    place: (...args: unknown[]) => place(...args) as unknown,
    unplace: (...args: unknown[]) => unplace(...args) as unknown,
  },
}));

/** The picker is the billing search; its own behaviour is tested where it lives. */
vi.mock('@/features/billing/ProductSearch', () => ({
  ProductSearch: ({
    onPick,
  }: {
    onPick: (hit: { productId: string; name: string }) => void;
  }) => (
    <button type="button" onClick={() => onPick({ productId: 'p9', name: 'Spark plug' })}>
      pick Spark plug
    </button>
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

function renderPanel(canEdit = true) {
  return render(
    <ShelfPanel
      shelf={SHELF}
      rackName="Rack 1"
      godamName="Godam 1"
      canEdit={canEdit}
      online
      onChanged={() => {}}
    />,
  );
}

beforeEach(() => {
  items.mockReset();
  place.mockReset();
  unplace.mockReset();
  items.mockResolvedValue({
    items: ROWS,
    page: { next_cursor: null, has_more: false, limit: 200 },
  });
  place.mockResolvedValue(undefined);
  unplace.mockResolvedValue(undefined);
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
