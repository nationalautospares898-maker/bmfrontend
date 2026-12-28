/**
 * The godam → rack → shelf drill-down, rendered.
 *
 * The assertions are the things that would be invisible until they caused harm:
 *
 * - **the client never names a place itself.** `+` sends no name and the server's
 *   answer is what appears. A client that guessed `Godam 3` would collide with whoever
 *   else pressed `+` at the same moment;
 * - **a rack is one stack of shelves**, with no row or column to choose;
 * - **a refused removal says what is inside it** — "still has 2 places inside it", built
 *   from the counts on the `409`, because "cannot delete" leaves the owner to go and
 *   look;
 * - **items that are on no shelf are always listed**, so the tree can never quietly
 *   account for less than the whole shop;
 * - **a part entered while billing is surfaced with the control that resolves it**, which
 *   is the whole point of the owner's request: it is in stock, it is findable nowhere,
 *   and the prompt has to be actionable from where it is read;
 * - the screen passes **axe**.
 */

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/api/errors';
import { LocationsView } from './LocationsView';

const tree = vi.fn();
const unplaced = vi.fn();
const awaitingPlacement = vi.fn();
const create = vi.fn();
const rename = vi.fn();
const setNote = vi.fn();
const remove = vi.fn();
const items = vi.fn();
const place = vi.fn();
const unplace = vi.fn();

vi.mock('@/api/endpoints', () => ({
  locations: {
    tree: (...args: unknown[]) => tree(...args) as unknown,
    unplaced: (...args: unknown[]) => unplaced(...args) as unknown,
    awaitingPlacement: (...args: unknown[]) => awaitingPlacement(...args) as unknown,
    create: (...args: unknown[]) => create(...args) as unknown,
    rename: (...args: unknown[]) => rename(...args) as unknown,
    setNote: (...args: unknown[]) => setNote(...args) as unknown,
    remove: (...args: unknown[]) => remove(...args) as unknown,
    items: (...args: unknown[]) => items(...args) as unknown,
    place: (...args: unknown[]) => place(...args) as unknown,
    unplace: (...args: unknown[]) => unplace(...args) as unknown,
  },
  catalog: { search: vi.fn() },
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

/** The server's `409` refusal, with the counts the screen builds its sentence from. */
function notEmpty(details: { child_count: number; item_count: number }): ApiError {
  return new ApiError(409, {
    error: {
      code: 'LOCATION_NOT_EMPTY',
      message: 'This place still has something in it.',
      details,
      request_id: 'r1',
      retryable: false,
    },
  });
}

function at(
  id: string,
  kind: string,
  parentId: string | null,
  name: string,
  extra: {
    note?: string | null;
    child_count?: number;
    item_count?: number;
    sequence_no?: number;
    row_no?: number | null;
    column_no?: number | null;
  } = {},
) {
  return {
    id,
    kind,
    parent_id: parentId,
    name,
    sequence_no: extra.sequence_no ?? 1,
    row_no: extra.row_no ?? null,
    column_no: extra.column_no ?? null,
    note: extra.note ?? null,
    child_count: extra.child_count ?? 0,
    item_count: extra.item_count ?? 0,
  };
}

/** `Godam 1 > Rack 1 > R1S1`, which is the shape every drill-down test walks. */
const SHOP = [
  at('g1', 'godam', null, 'Godam 1', { child_count: 1, item_count: 3 }),
  at('r1', 'rack', 'g1', 'Rack 1', { child_count: 1, item_count: 3 }),
  at('s1', 'shelf', 'r1', 'R1S1', { item_count: 3, row_no: 1, column_no: 1 }),
];

beforeEach(() => {
  for (const spy of [
    tree,
    unplaced,
    awaitingPlacement,
    create,
    rename,
    setNote,
    remove,
    items,
    place,
    unplace,
  ]) {
    spy.mockReset();
  }
  tree.mockResolvedValue({ items: SHOP });
  unplaced.mockResolvedValue({ items: [] });
  awaitingPlacement.mockResolvedValue({ items: [] });
  items.mockResolvedValue({
    items: [],
    page: { next_cursor: null, has_more: false, limit: 200 },
  });
  create.mockResolvedValue(at('g2', 'godam', null, 'Godam 2'));
  remove.mockResolvedValue(undefined);
});

/** The first level: godams as folders. */
async function loaded(): Promise<void> {
  await screen.findByRole('button', { name: /^Open Godam 1 / });
}

/** Drill in to the shelves of `Rack 1`. */
async function openRack(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await loaded();
  await user.click(screen.getByRole('button', { name: /^Open Godam 1 / }));
  await user.click(await screen.findByRole('button', { name: /^Open R1 Rack 1 / }));
  // By role, not by text: the stack's label is the same sentence as its heading.
  await screen.findByRole('heading', { name: 'Shelves on Rack 1' });
}

describe('drilling in', () => {
  it('shows each godam as a folder with how much is inside it', async () => {
    render(<LocationsView canEdit online />);
    await loaded();
    expect(screen.getByText(/1 rack · 3 items/)).toBeInTheDocument();
  });

  it('shows a godam’s racks only once it is opened', async () => {
    const user = userEvent.setup();
    render(<LocationsView canEdit online />);
    await loaded();

    expect(
      screen.queryByRole('button', { name: /^Open R1 Rack 1 / }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Open Godam 1 / }));
    expect(
      await screen.findByRole('button', { name: /^Open R1 Rack 1 / }),
    ).toBeInTheDocument();
  });

  it('replaces the R# identifier with the custom rack name when renamed', async () => {
    const user = userEvent.setup();
    tree.mockResolvedValue({
      items: [
        SHOP[0],
        { ...SHOP[1], name: 'AS', sequence_no: 1 },
        SHOP[2],
        at('r2', 'rack', 'g1', 'Rack 2', {
          sequence_no: 2,
          child_count: 0,
          item_count: 0,
        }),
      ],
    });
    render(<LocationsView canEdit online />);
    await loaded();

    await user.click(screen.getByRole('button', { name: /^Open Godam 1 / }));
    const renamedBox = await screen.findByRole('button', { name: /^Open AS / });
    expect(within(renamedBox).getByTestId('rack-card-id')).toHaveTextContent('AS');
    expect(renamedBox).not.toHaveTextContent('R1');
    expect(renamedBox.textContent?.match(/\bAS\b/g)).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Rename AS' })).toBeInTheDocument();

    // A default, never-renamed rack keeps its R# badge and default label.
    const defaultBox = screen.getByRole('button', { name: /^Open R2 Rack 2 / });
    expect(within(defaultBox).getByTestId('rack-card-id')).toHaveTextContent('R2');
  });

  it('displays renamed rack shelves as A1/A2/A3 and AS1..AS4 while keeping default R#S# shelves', async () => {
    const user = userEvent.setup();
    tree.mockResolvedValue({
      items: [
        SHOP[0],
        { ...SHOP[1], name: 'A', sequence_no: 1 },
        at('s1', 'shelf', 'r1', 'R1S1', { sequence_no: 1, item_count: 1 }),
        at('s2', 'shelf', 'r1', 'R1S2', { sequence_no: 2, item_count: 0 }),
        at('s3', 'shelf', 'r1', 'R1S3', { sequence_no: 3, item_count: 2 }),
        at('r2', 'rack', 'g1', 'AS', { sequence_no: 2, child_count: 2, item_count: 0 }),
        at('s21', 'shelf', 'r2', 'R2S1', { sequence_no: 1, item_count: 0 }),
        at('s24', 'shelf', 'r2', 'R2S4', { sequence_no: 4, item_count: 0 }),
        at('r3', 'rack', 'g1', 'Rack 3', {
          sequence_no: 3,
          child_count: 1,
          item_count: 0,
        }),
        at('s31', 'shelf', 'r3', 'R3S1', { sequence_no: 1, item_count: 0 }),
      ],
    });
    render(<LocationsView canEdit online />);
    await loaded();

    await user.click(screen.getByRole('button', { name: /^Open Godam 1 / }));
    const rackAList = within(screen.getByRole('list', { name: 'Shelves on A' }));
    expect(rackAList.getByText('A1')).toBeInTheDocument();
    expect(rackAList.getByText('A2')).toBeInTheDocument();
    expect(rackAList.getByText('A3')).toBeInTheDocument();
    expect(rackAList.queryByText(/R1S/)).not.toBeInTheDocument();

    const rackASList = within(screen.getByRole('list', { name: 'Shelves on AS' }));
    expect(rackASList.getByText('AS1')).toBeInTheDocument();
    expect(rackASList.getByText('AS4')).toBeInTheDocument();
    expect(rackASList.queryByText(/R2S/)).not.toBeInTheDocument();

    const rack3List = within(screen.getByRole('list', { name: 'Shelves on Rack 3' }));
    expect(rack3List.getByText('R3S1')).toBeInTheDocument();

    // Opening rack A shows A1/A2/A3 in ShelfStack and keeps G1A3 location code.
    await user.click(await screen.findByRole('button', { name: /^Open A / }));
    const stack = within(screen.getByRole('list', { name: 'Shelves on A' }));
    expect(stack.getByText('A1')).toBeInTheDocument();
    expect(stack.getByText('A2')).toBeInTheDocument();
    expect(stack.getByText('A3')).toBeInTheDocument();
    expect(stack.queryByText(/R1S/)).not.toBeInTheDocument();
    expect(stack.getAllByTestId('shelf-stack-code').map((el) => el.textContent)).toEqual([
      'G1A1',
      'G1A2',
      'G1A3',
    ]);

    // Opening shelf A3 shows A3 in ShelfPanel header & breadcrumb and preserves G1A3.
    await user.click(stack.getByRole('button', { name: /^A3/ }));
    expect(await screen.findByText('What is on A3')).toBeInTheDocument();
    expect(screen.getByTestId('shelf-location-code')).toHaveTextContent('G1A3');
    expect(screen.getByText('Godam 1 › A › A3')).toBeInTheDocument();
  });

  it('opens a shelf straight from its rack’s box', async () => {
    const user = userEvent.setup();
    render(<LocationsView canEdit online />);
    await loaded();

    await user.click(screen.getByRole('button', { name: /^Open Godam 1 / }));
    await user.click(await screen.findByRole('button', { name: /^R1S1/ }));
    expect(await screen.findByText('Godam 1 › Rack 1 › R1S1')).toBeInTheDocument();
  });

  it('stacks a rack’s shelves in number order, with no rows or columns to choose', async () => {
    // One rack is one column (owner request, 2026-12-23). The second shelf is filed in a
    // second column, as shelves added before that request are, and must still stack.
    const user = userEvent.setup();
    tree.mockResolvedValue({
      items: [
        ...SHOP,
        at('s2', 'shelf', 'r1', 'R1S2', { sequence_no: 2, row_no: 1, column_no: 2 }),
      ],
    });
    render(<LocationsView canEdit online />);
    await openRack(user);

    const stack = within(screen.getByRole('list', { name: 'Shelves on Rack 1' }));
    expect(stack.getAllByRole('listitem')).toHaveLength(2);
    expect(
      stack.getAllByRole('button', { name: /^R1S/ }).map((button) => button.textContent),
    ).toEqual(['R1S13 items', 'R1S20 items']);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByText(/column/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^move/i })).not.toBeInTheDocument();
  });

  it('opens a shelf’s contents when the shelf is clicked', async () => {
    const user = userEvent.setup();
    render(<LocationsView canEdit online />);
    await openRack(user);

    await user.click(screen.getByRole('button', { name: /^R1S1/ }));
    await waitFor(() => expect(items).toHaveBeenCalledWith('s1'));
    expect(await screen.findByText('What is on R1S1')).toBeInTheDocument();
  });

  it('offers a way back out of every level', async () => {
    // A screen a counter user can only leave with the browser Back button is one they
    // get lost in.
    const user = userEvent.setup();
    render(<LocationsView canEdit online />);
    await openRack(user);

    await user.click(screen.getByRole('button', { name: 'All godams' }));
    expect(
      await screen.findByRole('button', { name: /^Open Godam 1 / }),
    ).toBeInTheDocument();
  });

  it('shows a godam’s note on its card, not behind a control', async () => {
    // The note is the whole reason a numbered godam is findable — "Godam 2" says
    // nothing about which building that was.
    tree.mockResolvedValue({
      items: [at('g1', 'godam', null, 'Godam 1', { note: 'Behind the workshop' })],
    });
    render(<LocationsView canEdit online />);
    expect(await screen.findByText('Behind the workshop')).toBeInTheDocument();
  });

  it('says so when there are no godams yet', async () => {
    tree.mockResolvedValue({ items: [] });
    render(<LocationsView canEdit online />);
    expect(await screen.findByText(/No godams yet/)).toBeInTheDocument();
  });
});

describe('pointing at a shelf', () => {
  function part(id: string, name: string) {
    return {
      product_id: id,
      name,
      sku: null,
      stock_quantity: '7.000',
      reorder_level: null,
      placement_count: 1,
    };
  }

  async function shelfInBox(user: ReturnType<typeof userEvent.setup>) {
    await loaded();
    await user.click(screen.getByRole('button', { name: /^Open Godam 1 / }));
    return screen.findByRole('button', { name: /^R1S1/ });
  }

  it('shows what is on it, and goes away afterwards', async () => {
    const user = userEvent.setup();
    items.mockResolvedValue({ items: [part('p1', 'Air filter')] });
    render(<LocationsView canEdit online />);
    const shelf = await shelfInBox(user);

    await user.hover(shelf);
    const card = await screen.findByRole('tooltip');
    expect(await within(card).findByText('Air filter')).toBeInTheDocument();
    expect(items).toHaveBeenCalledWith('s1');
    expect(shelf).toHaveAccessibleDescription(/Air filter/);
    // The only figure there is, is the whole shop's stock — not what is on this shelf.
    expect(card).not.toHaveTextContent('7');

    await user.unhover(shelf);
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
  });

  it('works in the opened rack too', async () => {
    const user = userEvent.setup();
    items.mockResolvedValue({ items: [part('p1', 'Air filter')] });
    render(<LocationsView canEdit online />);
    await openRack(user);

    await user.hover(screen.getByRole('button', { name: /^R1S1/ }));
    expect(
      await within(await screen.findByRole('tooltip')).findByText('Air filter'),
    ).toBeInTheDocument();
  });

  it('shows the same for the keyboard, and Escape closes it', async () => {
    const user = userEvent.setup();
    items.mockResolvedValue({ items: [part('p1', 'Air filter')] });
    render(<LocationsView canEdit online />);
    const shelf = await shelfInBox(user);

    // Tab order: … the rack itself, then the shelves in its box.
    screen.getByRole('button', { name: /^Open R1 Rack 1 / }).focus();
    await user.tab();
    expect(shelf).toHaveFocus();
    expect(await screen.findByRole('tooltip')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('says how many more there are on a full shelf', async () => {
    const user = userEvent.setup();
    items.mockResolvedValue({
      items: Array.from({ length: 11 }, (_, index) =>
        part(`p${index}`, `Part ${'abcdefghijk'.charAt(index)}`),
      ),
    });
    render(<LocationsView canEdit online />);
    await user.hover(await shelfInBox(user));

    expect(await screen.findByText(/and 3 more/)).toBeInTheDocument();
    expect(screen.queryByText('Part i')).not.toBeInTheDocument();
  });

  it('does not ask the server about a shelf the tree says is empty', async () => {
    const user = userEvent.setup();
    tree.mockResolvedValue({ items: [SHOP[0], SHOP[1], { ...SHOP[2], item_count: 0 }] });
    render(<LocationsView canEdit online />);
    await user.hover(await shelfInBox(user));

    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Nothing is kept here yet.',
    );
    expect(items).not.toHaveBeenCalled();
  });

  it('says so when the items cannot be loaded', async () => {
    const user = userEvent.setup();
    items.mockRejectedValue(new Error('offline'));
    render(<LocationsView canEdit online />);
    await user.hover(await shelfInBox(user));
    expect(await screen.findByText(/Could not load this/)).toBeInTheDocument();
  });
});

describe('adding a place', () => {
  it('adds the next shelf without asking where', async () => {
    // No name and no position: the server answers with `R1S2`, at the end of the rack.
    const user = userEvent.setup();
    render(<LocationsView canEdit online />);
    await openRack(user);

    await user.click(screen.getByRole('button', { name: 'Add a shelf to Rack 1' }));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith({ kind: 'shelf', parent_id: 'r1' }),
    );
  });

  it('sends no name — the server chooses it', async () => {
    const user = userEvent.setup();
    render(<LocationsView canEdit online />);
    await loaded();

    await user.click(screen.getByRole('button', { name: 'Add a godam' }));
    await waitFor(() => expect(create).toHaveBeenCalled());
    // `Godam 3` guessed here would collide with whoever else pressed `+` first.
    expect(create).toHaveBeenCalledWith({ kind: 'godam' });
  });

  it('adds a rack to the godam that is open', async () => {
    const user = userEvent.setup();
    render(<LocationsView canEdit online />);
    await loaded();

    await user.click(screen.getByRole('button', { name: /^Open Godam 1 / }));
    await user.click(
      await screen.findByRole('button', { name: 'Add a rack to Godam 1' }),
    );
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith({ kind: 'rack', parent_id: 'g1' }),
    );
  });
});

describe('removing a place', () => {
  it('asks first', async () => {
    const user = userEvent.setup();
    render(<LocationsView canEdit online />);
    await loaded();

    await user.click(screen.getByRole('button', { name: 'Remove Godam 1' }));
    expect(await screen.findByText('Remove this place?')).toBeInTheDocument();
    expect(remove).not.toHaveBeenCalled();
  });

  it('says what is still inside when the server refuses', async () => {
    const user = userEvent.setup();
    remove.mockRejectedValue(notEmpty({ child_count: 2, item_count: 0 }));
    render(<LocationsView canEdit online />);
    await loaded();

    await user.click(screen.getByRole('button', { name: 'Remove Godam 1' }));
    await user.click(screen.getByRole('button', { name: 'Yes, remove it' }));

    // The counts, not a bare "cannot delete".
    expect(await screen.findByText(/still has 2 places inside it/)).toBeInTheDocument();
  });

  it('says how many items when a shelf is the thing still holding something', async () => {
    const user = userEvent.setup();
    remove.mockRejectedValue(notEmpty({ child_count: 0, item_count: 5 }));
    render(<LocationsView canEdit online />);
    await openRack(user);

    await user.click(screen.getByRole('button', { name: /^R1S1/ }));
    await user.click(await screen.findByRole('button', { name: 'Remove R1S1' }));
    await user.click(screen.getByRole('button', { name: 'Yes, remove it' }));

    expect(await screen.findByText(/still holds 5 items/)).toBeInTheDocument();
  });
});

describe('naming', () => {
  it('refuses to save an empty name', async () => {
    const user = userEvent.setup();
    render(<LocationsView canEdit online />);
    await loaded();

    await user.click(screen.getByRole('button', { name: 'Rename Godam 1' }));
    await user.clear(await screen.findByLabelText('Name'));

    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByText('Give it a name.')).toBeInTheDocument();
  });

  it('sends the new name', async () => {
    const user = userEvent.setup();
    rename.mockResolvedValue(at('g1', 'godam', null, 'Main store'));
    render(<LocationsView canEdit online />);
    await loaded();

    await user.click(screen.getByRole('button', { name: 'Rename Godam 1' }));
    const field = await screen.findByLabelText('Name');
    await user.clear(field);
    await user.type(field, 'Main store');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(rename).toHaveBeenCalledWith('g1', 'Main store'));
  });

  it('clears a note by emptying it', async () => {
    // The only way to remove a note, so an empty value must stay allowed here even
    // though an empty *name* is refused.
    const user = userEvent.setup();
    tree.mockResolvedValue({
      items: [at('g1', 'godam', null, 'Godam 1', { note: 'Behind the workshop' })],
    });
    setNote.mockResolvedValue(at('g1', 'godam', null, 'Godam 1'));
    render(<LocationsView canEdit online />);
    await loaded();

    await user.click(screen.getByRole('button', { name: 'Edit the note' }));
    await user.clear(await screen.findByLabelText('Note'));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(setNote).toHaveBeenCalledWith('g1', null));
  });
});

describe('items with no shelf', () => {
  it('lists them, so the tree never accounts for less than the shop', async () => {
    unplaced.mockResolvedValue({
      items: [
        {
          product_id: 'p1',
          name: 'Radiator cap',
          sku: null,
          stock_quantity: '7.000',
          reorder_level: null,
          placement_count: 0,
        },
      ],
      page: { next_cursor: null, has_more: false, limit: 200 },
    });
    render(<LocationsView canEdit online />);
    expect(await screen.findByText('Radiator cap')).toBeInTheDocument();
    expect(screen.getByText(/Not kept anywhere yet \(1\)/)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Choose a shelf for Radiator cap' }),
    ).toBeInTheDocument();
  });

  it('is still shown when everything has a place', async () => {
    // Its absence would be indistinguishable from "nothing is missing".
    render(<LocationsView canEdit online />);
    await loaded();
    expect(screen.getByText(/Every item has a place/)).toBeInTheDocument();
  });
});

describe('items entered while billing', () => {
  const WAITING = {
    items: [
      {
        product_id: 'p7',
        name: 'Axel packing',
        sku: null,
        stock_quantity: '2.000',
        reorder_level: null,
        placement_count: 0,
      },
    ],
    page: { next_cursor: null, has_more: false, limit: 200 },
  };

  it('surfaces them separately from the unplaced bucket', async () => {
    // The unplaced list can legitimately be the whole catalogue; this is the handful
    // somebody created mid-bill and genuinely has to file.
    awaitingPlacement.mockResolvedValue(WAITING);
    render(<LocationsView canEdit online />);
    expect(
      await screen.findByText(/Created while billing — needs a place \(1\)/),
    ).toBeInTheDocument();
    expect(screen.getByText('Axel packing')).toBeInTheDocument();
  });

  it('is absent when nothing is waiting', async () => {
    // Unlike the unplaced bucket, an empty one here is not information worth space:
    // nothing was entered at the counter is the shop's ordinary state.
    render(<LocationsView canEdit online />);
    await loaded();
    expect(screen.queryByText(/Created while billing/)).not.toBeInTheDocument();
  });

  it('records the shelf the owner picks for one', async () => {
    const user = userEvent.setup();
    awaitingPlacement.mockResolvedValue(WAITING);
    place.mockResolvedValue(undefined);
    render(<LocationsView canEdit online />);

    await user.click(
      await screen.findByRole('button', { name: 'Choose a shelf for Axel packing' }),
    );
    await user.selectOptions(await screen.findByLabelText('Godam'), 'g1');
    await user.selectOptions(screen.getByLabelText('Rack'), 'r1');
    await user.selectOptions(screen.getByLabelText('Shelf'), 's1');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(place).toHaveBeenCalledWith('s1', 'p7'));
  });

  it('says what to do first when the shop has no shelves at all', async () => {
    // "Choose a shelf" is a dead end in a shop that has none.
    const user = userEvent.setup();
    tree.mockResolvedValue({ items: [at('g1', 'godam', null, 'Godam 1')] });
    awaitingPlacement.mockResolvedValue(WAITING);
    render(<LocationsView canEdit online />);

    await user.click(
      await screen.findByRole('button', { name: 'Choose a shelf for Axel packing' }),
    );
    expect(
      await screen.findByText(/Add a godam, a rack and a shelf first/),
    ).toBeInTheDocument();
  });
});

describe('without permission', () => {
  it('shows the tree and none of the controls', async () => {
    render(<LocationsView canEdit={false} online />);
    await loaded();

    expect(screen.queryByRole('button', { name: 'Add a godam' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Remove Godam 1' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Rename Godam 1' }),
    ).not.toBeInTheDocument();
  });

  it('shows a rack’s shelves and none of the controls', async () => {
    const user = userEvent.setup();
    render(<LocationsView canEdit={false} online />);
    await openRack(user);

    expect(screen.getByRole('button', { name: /^R1S1/ })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Add a shelf to Rack 1' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove R1S1' })).not.toBeInTheDocument();
  });
});

describe('accessibility', () => {
  it('has no axe violations', async () => {
    const { container } = render(<LocationsView canEdit online />);
    await loaded();
    const results = await axe.run(container, {
      rules: { region: { enabled: false } },
    });
    expect(
      results.violations.filter((violation) =>
        ['serious', 'critical'].includes(violation.impact ?? ''),
      ),
    ).toEqual([]);
  });

  it('has no axe violations on the opened rack', async () => {
    const user = userEvent.setup();
    const { container } = render(<LocationsView canEdit online />);
    await openRack(user);
    const results = await axe.run(container, {
      rules: { region: { enabled: false } },
    });
    expect(
      results.violations.filter((violation) =>
        ['serious', 'critical'].includes(violation.impact ?? ''),
      ),
    ).toEqual([]);
  });
});
