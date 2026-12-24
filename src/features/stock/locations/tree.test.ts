/**
 * Assembling the godam → rack → shelf tree from the server's flat list.
 *
 * The rules worth a test of their own, because every one of them fails quietly:
 *
 * - **sibling order survives.** The server orders by `sequence_no`; if grouping lost
 *   that, `R2` would render above `Rack 1` and nobody would be able to say why.
 * - **an orphan is dropped, never promoted.** A shelf whose rack is missing must not
 *   appear as a godam. Showing it at the top would be a lie about the building, and a
 *   lie a user would act on by walking to the wrong place.
 */

import { describe, expect, it } from 'vitest';

import type { StorageLocation } from '@/api/types';
import { asKind, buildTree, flattenShelves } from './tree';

function at(
  id: string,
  kind: string,
  parentId: string | null,
  name: string,
  sequenceNo = 1,
): StorageLocation {
  return {
    id,
    kind,
    parent_id: parentId,
    name,
    sequence_no: sequenceNo,
    row_no: null,
    column_no: null,
    note: null,
    child_count: 0,
    item_count: 0,
  };
}

/** `Godam 1 > Rack 1 > (R1S1, R1S2)`, in the order the server sends it. */
const SHOP: StorageLocation[] = [
  at('g1', 'godam', null, 'Godam 1', 1),
  at('r1', 'rack', 'g1', 'Rack 1', 1),
  at('s1', 'shelf', 'r1', 'R1S1', 1),
  at('s2', 'shelf', 'r1', 'R1S2', 2),
];

describe('buildTree', () => {
  it('nests racks under their godam and shelves under their rack', () => {
    const [godam] = buildTree(SHOP);
    expect(godam?.location.name).toBe('Godam 1');
    expect(godam?.racks).toHaveLength(1);
    expect(godam?.racks[0]?.shelves.map((shelf) => shelf.location.name)).toEqual([
      'R1S1',
      'R1S2',
    ]);
  });

  it('keeps the order the server sent', () => {
    // Reversed arrival of the *shelves only* — the server would not do this, but the
    // assertion is that grouping preserves input order rather than re-sorting by name,
    // which would quietly disagree with `sequence_no` once a shelf is renamed.
    const reordered = [SHOP[0]!, SHOP[1]!, SHOP[3]!, SHOP[2]!];
    const [godam] = buildTree(reordered);
    expect(godam?.racks[0]?.shelves.map((shelf) => shelf.location.name)).toEqual([
      'R1S2',
      'R1S1',
    ]);
  });

  it('drops a shelf whose rack is missing rather than showing it as a godam', () => {
    const orphaned = buildTree([at('s9', 'shelf', 'r-missing', 'Shelf 9', 1)]);
    expect(orphaned).toEqual([]);
  });

  it('drops a rack whose godam is missing', () => {
    expect(buildTree([at('r9', 'rack', 'g-missing', 'R9')])).toEqual([]);
  });

  it('ignores a level this client does not know about', () => {
    // A fourth level added server-side must not crash the screen. Three are shown and
    // the unknown row is left out, which degrades rather than fails.
    const withUnknown = buildTree([...SHOP, at('b1', 'bin', 's1', 'Bin 1')]);
    expect(withUnknown[0]?.racks[0]?.shelves).toHaveLength(2);
  });

  it('returns nothing for an empty shop', () => {
    expect(buildTree([])).toEqual([]);
  });
});

describe('flattenShelves', () => {
  it('carries the names above each shelf', () => {
    // A shelf is only addressable to a human with its path: every godam is entitled
    // to have an `R1S1`.
    expect(flattenShelves(buildTree(SHOP))).toEqual([
      { shelf: SHOP[2], rackName: 'Rack 1', godamName: 'Godam 1' },
      { shelf: SHOP[3], rackName: 'Rack 1', godamName: 'Godam 1' },
    ]);
  });
});

describe('asKind', () => {
  it('accepts the three levels and rejects anything else', () => {
    expect(asKind('godam')).toBe('godam');
    expect(asKind('rack')).toBe('rack');
    expect(asKind('shelf')).toBe('shelf');
    expect(asKind('floor')).toBeNull();
    expect(asKind('bin')).toBeNull();
    expect(asKind('')).toBeNull();
  });
});
