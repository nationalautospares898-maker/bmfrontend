/**
 * Turning the server's flat location list into the tree the screen drills through.
 *
 * The API sends one ordered array — every godam, rack and shelf, parents before
 * children — rather than nested objects. That keeps the response shape identical
 * whether a godam has one rack or nine, and makes "rename this place" one response
 * type instead of three. Assembling it is this file's whole job.
 *
 * Pure, and separate from the component, because the rules worth testing are here: the
 * ordering the server promises is **relied on** (a child whose parent has not been seen
 * yet is dropped, not silently re-parented), a row of an unknown `kind` is ignored
 * rather than crashing the screen — a client that falls over because the backend added
 * a fourth level is worse than one that shows three.
 */

import type { LocationKind, StorageLocation } from '@/api/types';

/** One shelf: a row of its rack. Shelves have no children. */
export interface ShelfNode {
  readonly location: StorageLocation;
}

/** One rack — a row of its godam — and the shelves on it. */
export interface RackNode {
  readonly location: StorageLocation;
  readonly shelves: readonly ShelfNode[];
}

export interface GodamNode {
  readonly location: StorageLocation;
  readonly racks: readonly RackNode[];
}

/** `godam` | `rack` | `shelf`, or `null` for anything this client does not know. */
export function asKind(value: string): LocationKind | null {
  return value === 'godam' || value === 'rack' || value === 'shelf' ? value : null;
}

/**
 * Build the godam → rack → shelf tree.
 *
 * Children are attached in the order they arrive, which is the server's sibling order
 * (`sequence_no`), so `R2` never renders above `R1` because of how the client grouped
 * them.
 *
 * A rack or shelf whose parent is absent — another tenant's row could never reach here,
 * but a truncated page could — is **left out** rather than promoted to the top level.
 * Showing a shelf as though it were a godam would be a lie about the building.
 */
export function buildTree(rows: readonly StorageLocation[]): GodamNode[] {
  const godams: GodamNode[] = [];
  const racksByParent = new Map<string, RackNode[]>();
  const shelvesByParent = new Map<string, ShelfNode[]>();

  for (const row of rows) {
    const kind = asKind(row.kind);
    if (kind === null) continue;

    if (kind === 'godam') {
      const racks: RackNode[] = [];
      racksByParent.set(row.id, racks);
      godams.push({ location: row, racks });
      continue;
    }

    if (row.parent_id === null || row.parent_id === undefined) continue;

    if (kind === 'rack') {
      const siblings = racksByParent.get(row.parent_id);
      // Parent not seen: the server orders parents first, so this can only be a row
      // whose godam is missing. Dropped rather than guessed at.
      if (!siblings) continue;
      const shelves: ShelfNode[] = [];
      shelvesByParent.set(row.id, shelves);
      siblings.push({ location: row, shelves });
      continue;
    }

    shelvesByParent.get(row.parent_id)?.push({ location: row });
  }

  return godams;
}

/**
 * Every shelf in the tree, flattened, each with the names above it.
 *
 * What the "put an item here" picker and the `Where is it?` panel both want: a shelf is
 * only addressable to a human as `Godam 1 › Rack 2 › R2S3`, never as `R2S3` alone,
 * because every godam is entitled to have one.
 */
export function flattenShelves(
  godams: readonly GodamNode[],
): { shelf: StorageLocation; rackName: string; godamName: string }[] {
  return godams.flatMap((godam) =>
    godam.racks.flatMap((rack) =>
      rack.shelves.map((shelf) => ({
        shelf: shelf.location,
        rackName: rack.location.name,
        godamName: godam.location.name,
      })),
    ),
  );
}
