/**
 * Where stock is kept — the godam → rack → shelf drill-down (owner request, 2026-12-18).
 *
 * The Stock screen's second view. The first one answers "what do I have and what is
 * running out"; this one answers "where do I find it", which is a different question
 * and deserves a different shape — the shop as it physically is, rather than one list.
 *
 * ## Why this is a drill-down and not a tree
 *
 * The owner asked for it in those words: godams as **folders**, and clicking one opens
 * its racks, and clicking a rack opens its shelves. So the screen shows **one level at a
 * time** with a breadcrumb back out, rather than an expanding outline. With three levels,
 * an outline showing everything at once is one long list in which the thing you are
 * looking at is the hardest part to find.
 *
 * The whole tree still arrives in **one** request (`locations.tree()`), so moving
 * between levels is local and instant. The navigation is client state; the data is not.
 *
 * ## What a shelf is, and is not
 *
 * A shelf records **where** a part is kept. It holds no quantity: the stock figure stays
 * one number per item, owned by the ledger, and a part may therefore be kept on several
 * shelves with nothing to divide between them. Every count on this screen is a count of
 * *places or items*, never of stock. `ShelfPanel.tsx` carries the same warning where the
 * figures are actually rendered.
 *
 * ## Naming
 *
 * The owner presses `+` and the **server** names it `Godam 3` / `Rack 2` / `R2S4`. The
 * client never guesses that number: two people pressing `+` at the same moment would both
 * guess the same one, and the next name has to come from whoever's insert actually
 * landed. Renaming is a separate step, and renaming `Godam 2` to `Main store` leaves the
 * next godam as `Godam 3` — the number is the place's position, not a function of its
 * current name.
 *
 * ## Removing
 *
 * `−` removes only an empty place. The server refuses the rest with `LOCATION_NOT_EMPTY`
 * and the counts of what is inside, which this screen turns into a sentence naming them.
 * A cascade would lose the arrangement of a whole building to one mis-click, and a part
 * whose shelf has vanished is a part nobody can find.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';

import { locations } from '@/api/endpoints';
import { ApiError, describeError } from '@/api/errors';
import type { PlacedProduct, StorageLocation } from '@/api/types';
import { Busy, Button, Dialog, Field, Panel } from '@/components/primitives';
import { formatQuantity, parseMoney } from '@/lib/money';
import { COMMON, ERRORS, LOCATIONS } from '@/lib/strings';
import { ShelfButton } from './ShelfButton';
import { ShelfPanel } from './ShelfPanel';
import { buildTree, type GodamNode, type RackNode, type ShelfNode } from './tree';
import { formatLocationCode, formatShelfLabel, isDefaultRackName } from './locationCode';
import { ProductImagesDialog } from '../ProductImagesDialog';

/** Which place a naming dialog is editing, and which field of it. */
interface Editing {
  location: StorageLocation;
  field: 'name' | 'note';
}

/**
 * How far in the owner has clicked.
 *
 * Ids rather than nodes, so a reload that renames or re-counts a place does not strand
 * the screen on a stale copy of it — the node is looked up from the freshly built tree
 * on every render, and a place that has been removed falls back to its parent level.
 */
interface Position {
  godamId: string | null;
  rackId: string | null;
  shelfId: string | null;
}

const ROOT: Position = { godamId: null, rackId: null, shelfId: null };

export interface LocationsViewProps {
  /** `catalog.write`. Without it the tree is readable and every control is absent. */
  canEdit: boolean;
  /** `inventory.adjust`. Required with `canEdit` to create a stocked item from a shelf. */
  canAdjustStock?: boolean;
  online: boolean;
}

export function LocationsView({
  canEdit,
  canAdjustStock = false,
  online,
}: LocationsViewProps) {
  const [rows, setRows] = useState<StorageLocation[] | null>(null);
  const [unplaced, setUnplaced] = useState<PlacedProduct[] | null>(null);
  const [awaiting, setAwaiting] = useState<PlacedProduct[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [at, setAt] = useState<Position>(ROOT);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [removing, setRemoving] = useState<StorageLocation | null>(null);
  const [addressing, setAddressing] = useState<PlacedProduct | null>(null);
  const [moving, setMoving] = useState<{
    product: PlacedProduct;
    fromShelfId: string;
  } | null>(null);
  const [imagesFor, setImagesFor] = useState<PlacedProduct | null>(null);
  const [shelfVersion, setShelfVersion] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      // All three in one go: the tree, the "not kept anywhere" bucket and the parts
      // entered while billing are three halves of the same answer, and showing one
      // before the others arrive would mean a moment where the screen appears to
      // account for every item when it does not.
      const [tree, loose, waiting] = await Promise.all([
        locations.tree(),
        locations.unplaced(),
        locations.awaitingPlacement(),
      ]);
      setRows(tree.items);
      setUnplaced(loose.items);
      setAwaiting(waiting.items);
    } catch (caught) {
      setRows([]);
      setUnplaced([]);
      setAwaiting([]);
      setError(
        caught instanceof ApiError
          ? describeError(caught.code).message
          : ERRORS.unexpected,
      );
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const godams = useMemo(() => (rows === null ? null : buildTree(rows)), [rows]);

  // Resolved from ids on every render rather than stored. A place removed by this
  // screen, or renamed by another counter, cannot leave the view pointing at something
  // that is no longer there — it simply falls back to the level above.
  const godam = godams?.find((node) => node.location.id === at.godamId) ?? null;
  const rack = godam?.racks.find((node) => node.location.id === at.rackId) ?? null;
  const shelf = rack?.shelves.find((node) => node.location.id === at.shelfId) ?? null;

  /** Every write funnels through here so one `busy` flag and one error line serve all. */
  async function run(action: () => Promise<unknown>): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      await action();
      await load();
      return true;
    } catch (caught) {
      setError(describeFailure(caught));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(kind: string, parentId: string | null): Promise<void> {
    await run(async () => {
      const body = {
        kind,
        ...(parentId === null ? {} : { parent_id: parentId }),
      };
      return locations.create(body);
    });
  }

  async function remove(location: StorageLocation): Promise<void> {
    setRemoving(null);
    // Step back out of whatever is being removed, so the view is never left pointing at
    // a place that has just stopped existing.
    if (at.shelfId === location.id) setAt({ ...at, shelfId: null });
    else if (at.rackId === location.id) setAt({ ...at, rackId: null, shelfId: null });
    else if (at.godamId === location.id) setAt(ROOT);
    await run(() => locations.remove(location.id));
  }

  const controls: PlaceControls = {
    canEdit,
    busy,
    onEdit: (location, field) => setEditing({ location, field }),
    onRemove: setRemoving,
  };

  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <h3 className="text-base font-semibold text-[#232852]">{LOCATIONS.heading}</h3>
          <p className="text-sm text-slate-600">{LOCATIONS.explainer}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canEdit && godam === null ? (
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => void add('godam', null)}
            >
              {LOCATIONS.addGodam}
            </Button>
          ) : null}
          <Button disabled={busy} onClick={() => void load()}>
            {COMMON.refresh}
          </Button>
        </div>
      </header>

      <Breadcrumb
        godam={godam}
        rack={rack}
        shelf={shelf}
        onGo={(next) => {
          setAt(next);
          setNotice(null);
        }}
      />

      {error ? <Panel tone="danger">{error}</Panel> : null}
      {notice ? <Panel tone="success">{notice}</Panel> : null}

      {godams === null ? (
        <Busy label={COMMON.loading} />
      ) : godam === null ? (
        <GodamFolders
          godams={godams}
          onOpen={(id) => setAt({ godamId: id, rackId: null, shelfId: null })}
          {...controls}
        />
      ) : rack === null ? (
        <RackBoxes
          godam={godam}
          onOpen={(id) => setAt({ ...at, rackId: id, shelfId: null })}
          onOpenShelf={(rackId, shelfId) => setAt({ ...at, rackId, shelfId })}
          onAddRack={() => void add('rack', godam.location.id)}
          {...controls}
        />
      ) : (
        <ShelfStack
          godamSeq={godam.location.sequence_no}
          rack={rack}
          openShelfId={shelf?.location.id ?? null}
          onOpen={(id) => setAt({ ...at, shelfId: id })}
          onAddShelf={() => void add('shelf', rack.location.id)}
          {...controls}
        />
      )}

      {shelf && rack && godam ? (
        <ShelfPanel
          key={`${shelf.location.id}-${shelfVersion}`}
          shelf={shelf.location}
          shelfLabel={formatShelfLabel(
            rack.location.name,
            rack.location.sequence_no,
            shelf.location.name,
            shelf.location.sequence_no,
          )}
          rackName={rack.location.name}
          godamName={godam.location.name}
          shelfCode={formatLocationCode(
            godam.location.sequence_no,
            rack.location.name,
            rack.location.sequence_no,
            shelf.location.sequence_no,
          )}
          canEdit={canEdit}
          canCreateItem={canEdit && canAdjustStock}
          online={online}
          onMove={
            canEdit
              ? (product) => setMoving({ product, fromShelfId: shelf.location.id })
              : undefined
          }
          onChanged={() => void load()}
        />
      ) : null}

      <AwaitingSection items={awaiting} canEdit={canEdit} onGiveAddress={setAddressing} />

      <UnplacedSection
        items={unplaced}
        canEdit={canEdit}
        onGiveAddress={setAddressing}
        onOpenImages={setImagesFor}
      />

      {imagesFor ? (
        <ProductImagesDialog
          productId={imagesFor.product_id}
          productName={imagesFor.name}
          canEdit={canEdit}
          online={online}
          onClose={() => setImagesFor(null)}
          onChanged={() => void load()}
        />
      ) : null}

      {editing ? (
        <EditDialog
          editing={editing}
          onClose={() => setEditing(null)}
          onSave={async (value) => {
            const saved = await run(() =>
              editing.field === 'name'
                ? locations.rename(editing.location.id, value)
                : locations.setNote(
                    editing.location.id,
                    value.trim() === '' ? null : value,
                  ),
            );
            if (saved) setEditing(null);
          }}
        />
      ) : null}

      {removing ? (
        <Dialog
          open
          title={LOCATIONS.removeTitle}
          onDismiss={() => setRemoving(null)}
          actions={
            <>
              <Button onClick={() => setRemoving(null)}>{COMMON.cancel}</Button>
              <Button variant="danger" onClick={() => void remove(removing)}>
                {LOCATIONS.removeConfirm}
              </Button>
            </>
          }
        >
          <p className="text-sm font-medium">{removing.name}</p>
        </Dialog>
      ) : null}

      {addressing && godams ? (
        <AddressDialog
          product={addressing}
          godams={godams}
          onClose={() => setAddressing(null)}
          onSave={async (shelfId) => {
            const saved = await run(() =>
              locations.place(shelfId, addressing.product_id),
            );
            if (saved) {
              setNotice(LOCATIONS.addressSaved(addressing.name));
              setAddressing(null);
            }
          }}
        />
      ) : null}

      {moving && godams ? (
        <AddressDialog
          product={moving.product}
          godams={godams}
          title={LOCATIONS.moveItemTitle}
          onClose={() => setMoving(null)}
          onSave={async (newShelfId) => {
            if (newShelfId === moving.fromShelfId) {
              setMoving(null);
              return;
            }
            // Place first, then unplace old: a half-finished move leaves the part
            // findable in both places rather than neither (locations.py contract).
            const saved = await run(async () => {
              await locations.place(newShelfId, moving.product.product_id);
              await locations.unplace(moving.fromShelfId, moving.product.product_id);
            });
            if (saved) {
              setShelfVersion((v) => v + 1);
              setNotice(LOCATIONS.moved(moving.product.name));
              setMoving(null);
            }
          }}
        />
      ) : null}
    </section>
  );
}

/**
 * `LOCATION_NOT_EMPTY` carries the counts; every other failure uses its own wording.
 *
 * Done here rather than in `describeError` because the generic line cannot know whether
 * the obstacle is two racks or forty parts, and "empty this first" without saying what
 * is inside leaves the owner to go and look.
 */
function describeFailure(caught: unknown): string {
  if (!(caught instanceof ApiError)) return ERRORS.unexpected;
  if (caught.code === 'LOCATION_NOT_EMPTY') {
    const details = caught.details as { child_count?: number; item_count?: number };
    return LOCATIONS.removeBlocked(details.child_count ?? 0, details.item_count ?? 0);
  }
  return describeError(caught.code).message;
}

/** What a place's own controls need. Bound to one place before it reaches a row. */
interface PlaceControls {
  canEdit: boolean;
  busy: boolean;
  onEdit: (location: StorageLocation, field: 'name' | 'note') => void;
  onRemove: (location: StorageLocation) => void;
}

// --- the trail back out --------------------------------------------------------

/**
 * Where you are, and every way back.
 *
 * A real `<nav>` with an ordered list: the levels are a sequence, and a screen that can
 * only be left by pressing Back is one a counter user gets lost in. The current level is
 * `aria-current` and not a link, so it never reads as somewhere else to go.
 */
function Breadcrumb({
  godam,
  rack,
  shelf,
  onGo,
}: {
  godam: GodamNode | null;
  rack: RackNode | null;
  shelf: ShelfNode | null;
  onGo: (next: Position) => void;
}) {
  const crumbs: { key: string; label: string; to: Position | null }[] = [
    {
      key: 'root',
      label: LOCATIONS.breadcrumbRoot,
      to: godam === null ? null : ROOT,
    },
  ];
  if (godam) {
    crumbs.push({
      key: godam.location.id,
      label: godam.location.name,
      to:
        rack === null
          ? null
          : { godamId: godam.location.id, rackId: null, shelfId: null },
    });
  }
  if (godam && rack) {
    crumbs.push({
      key: rack.location.id,
      label: rack.location.name,
      to:
        shelf === null
          ? null
          : { godamId: godam.location.id, rackId: rack.location.id, shelfId: null },
    });
  }
  if (godam && rack && shelf) {
    crumbs.push({
      key: shelf.location.id,
      label: formatShelfLabel(
        rack.location.name,
        rack.location.sequence_no,
        shelf.location.name,
        shelf.location.sequence_no,
      ),
      to: null,
    });
  }

  return (
    <nav aria-label={LOCATIONS.heading}>
      <ol className="flex flex-wrap items-center gap-1 text-sm">
        {crumbs.map((crumb, index) => (
          <li key={crumb.key} className="flex items-center gap-1">
            {index > 0 ? (
              <span aria-hidden="true" className="text-slate-400">
                ›
              </span>
            ) : null}
            {crumb.to === null ? (
              <span aria-current="page" className="font-semibold text-[#232852]">
                {crumb.label}
              </span>
            ) : (
              <button
                type="button"
                onClick={() => onGo(crumb.to as Position)}
                className="text-[#232852] underline underline-offset-2"
              >
                {crumb.label}
              </button>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

// --- level one: the godams -----------------------------------------------------

/**
 * Godams as folders, which is the owner's own word for them.
 *
 * A grid of cards rather than a list: a godam is a building, there are few of them, and
 * the point of the first screen is to pick one — not to read a table.
 *
 * ## The whole card opens it, not just the name
 *
 * The owner reported having to hit the word itself. That is what happens when the only
 * `<button>` wraps the text: the card's padding, its counts line and the space beside
 * the name are all dead, and a card that looks clickable but mostly is not reads as a
 * broken screen.
 *
 * Fixed with the stretched-target pattern rather than by putting an `onClick` on the
 * `<li>`: the button stays a real button — keyboard-reachable, with its own focus ring
 * and accessible name — and `after:absolute after:inset-0` grows *its* hit area to the
 * whole card. The edit controls sit in a `relative z-10` row so they stay above that
 * overlay and keep working. Nesting them inside the button instead would be invalid
 * HTML and would make every one of them also trigger "open".
 */
function GodamFolders({
  godams,
  onOpen,
  canEdit,
  busy,
  onEdit,
  onRemove,
}: { godams: readonly GodamNode[]; onOpen: (id: string) => void } & PlaceControls) {
  if (godams.length === 0) {
    return (
      <Panel tone="info" title={LOCATIONS.emptyTitle}>
        {LOCATIONS.emptyExplainer}
      </Panel>
    );
  }
  return (
    <ul
      aria-label={LOCATIONS.breadcrumbRoot}
      className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3"
    >
      {godams.map((node) => (
        <li
          key={node.location.id}
          className="relative flex flex-col rounded-lg border border-slate-300 bg-white transition-colors hover:border-[#232852] focus-within:border-[#232852]"
        >
          <button
            type="button"
            onClick={() => onOpen(node.location.id)}
            className="flex items-center justify-between gap-3 px-4 pt-4 pb-3 text-left after:absolute after:inset-0 after:content-['']"
          >
            {/* Spoken first, then everything the card shows. An `aria-label` here would
                replace the counts, so a screen reader would never hear them. */}
            <span className="sr-only">{LOCATIONS.openPrefix}</span>{' '}
            <span className="min-w-0">
              <span className="block truncate text-base font-semibold text-[#232852]">
                {node.location.name}
              </span>{' '}
              <span className="mt-1 block text-xs text-slate-600">
                {LOCATIONS.rackCount(node.racks.length)} ·{' '}
                {LOCATIONS.itemCount(node.location.item_count)}
              </span>
            </span>
            {/* Decorative: the button already says "Open …", so a screen
                reader announcing a stray chevron would only add noise. */}
            <span aria-hidden="true" className="text-xl leading-none text-slate-400">
              ›
            </span>
          </button>
          {node.location.note ? (
            // The note is the point of naming a place at all — shown on the card, not
            // hidden behind the edit control.
            <p className="px-4 pb-1 text-sm text-slate-700">{node.location.note}</p>
          ) : null}
          {canEdit ? (
            // `mt-auto` keeps the controls level across a row of cards, note or no note.
            <div className="relative z-10 mt-auto flex justify-end border-t border-slate-200 px-2 py-1">
              <PlaceActions
                location={node.location}
                busy={busy}
                onEdit={onEdit}
                onRemove={onRemove}
              />
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

// --- level two: the racks of one godam ------------------------------------------

/** Past this many, a rack's box says how many shelves are left and opening it shows them. */
const RACK_BOX_SHELVES = 8;

/**
 * The racks of one godam, each a box with its shelves inside it (owner request,
 * 2026-12-23).
 *
 * The box is the rack and the rows stacked in it are its shelves, `R1S1` first, so what is kept on `R1S1` can
 * be read by pointing at it, without opening anything. Clicking a row opens that shelf;
 * clicking anywhere else on the box opens the rack.
 *
 * Default racks keep their `R1` badge beside `Rack 1`. Once renamed, the custom rack
 * name replaces the `R1` badge in place so the old internal sequence label is never
 * shown separately alongside the custom name.
 */
function RackBoxes({
  godam,
  onOpen,
  onOpenShelf,
  onAddRack,
  canEdit,
  busy,
  onEdit,
  onRemove,
}: {
  godam: GodamNode;
  onOpen: (id: string) => void;
  onOpenShelf: (rackId: string, shelfId: string) => void;
  onAddRack: () => void;
} & PlaceControls) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-[#232852]">{godam.location.name}</h4>
        {canEdit ? (
          <Button
            variant="secondary"
            disabled={busy}
            aria-label={LOCATIONS.addRackTo(godam.location.name)}
            onClick={onAddRack}
          >
            + {LOCATIONS.addRack}
          </Button>
        ) : null}
      </div>

      {godam.racks.length === 0 ? (
        <p className="text-sm text-slate-600">{LOCATIONS.noRacks}</p>
      ) : (
        <ul
          aria-label={LOCATIONS.racksIn(godam.location.name)}
          className="grid items-start gap-3 sm:grid-cols-2 xl:grid-cols-3"
        >
          {godam.racks.map((node) => {
            const hidden = node.shelves.length - RACK_BOX_SHELVES;
            const isDefaultName = isDefaultRackName(
              node.location.name,
              node.location.sequence_no,
            );
            return (
              // Same stretched-target pattern as the godam cards — see `GodamFolders`.
              // The shelves and the edit controls sit above the overlay.
              <li
                key={node.location.id}
                className="relative flex flex-col rounded-lg border-2 border-slate-300 bg-white transition-colors hover:border-[#232852] focus-within:border-[#232852]"
              >
                <button
                  type="button"
                  onClick={() => onOpen(node.location.id)}
                  className="flex items-center gap-3 px-4 pt-4 pb-3 text-left after:absolute after:inset-0 after:content-['']"
                >
                  <span className="sr-only">{LOCATIONS.openPrefix}</span>{' '}
                  <span
                    data-testid="rack-card-id"
                    className="max-w-[65%] shrink-0 truncate rounded bg-slate-100 px-2 py-1 text-sm font-semibold text-[#232852]"
                  >
                    {isDefaultName
                      ? LOCATIONS.rackCode(node.location.sequence_no)
                      : node.location.name}
                  </span>{' '}
                  <span className="min-w-0 flex-1">
                    {isDefaultName ? (
                      <>
                        <span className="block truncate text-base font-semibold text-[#232852]">
                          {node.location.name}
                        </span>{' '}
                      </>
                    ) : null}
                    <span className="block text-xs text-slate-600">
                      {LOCATIONS.shelfCount(node.shelves.length)} ·{' '}
                      {LOCATIONS.itemCount(node.location.item_count)}
                    </span>
                  </span>
                  <span
                    aria-hidden="true"
                    className="text-xl leading-none text-slate-400"
                  >
                    ›
                  </span>
                </button>
                {node.location.note ? (
                  <p className="px-4 pb-2 text-sm text-slate-700">{node.location.note}</p>
                ) : null}

                {node.shelves.length === 0 ? (
                  <p className="px-4 pb-3 text-sm text-slate-600">
                    {LOCATIONS.noShelves}
                  </p>
                ) : (
                  <ul
                    aria-label={LOCATIONS.shelvesOn(node.location.name)}
                    className="relative z-10 mx-4 mb-3 flex flex-col gap-1"
                  >
                    {node.shelves.slice(0, RACK_BOX_SHELVES).map((shelf) => {
                      const shelfLabel = formatShelfLabel(
                        node.location.name,
                        node.location.sequence_no,
                        shelf.location.name,
                        shelf.location.sequence_no,
                      );
                      return (
                        <li key={shelf.location.id}>
                          <ShelfButton
                            shelf={shelf.location}
                            displayName={shelfLabel}
                            onOpen={() =>
                              onOpenShelf(node.location.id, shelf.location.id)
                            }
                            className="flex min-h-10 w-full items-center justify-between gap-3 rounded border border-slate-300 bg-slate-50 px-3 text-left transition-colors hover:border-[#232852] hover:bg-white"
                          >
                            <span className="truncate text-sm font-medium text-[#232852]">
                              {shelfLabel}
                            </span>
                            <span className="shrink-0 text-xs text-slate-600">
                              {LOCATIONS.itemCount(shelf.location.item_count)}
                            </span>
                          </ShelfButton>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {hidden > 0 ? (
                  <p className="px-4 pb-3 text-xs text-slate-600">
                    {LOCATIONS.moreShelves(hidden)}
                  </p>
                ) : null}

                {canEdit ? (
                  <div className="relative z-10 flex justify-end border-t border-slate-100 px-2 py-1">
                    <PlaceActions
                      location={node.location}
                      busy={busy}
                      onEdit={onEdit}
                      onRemove={onRemove}
                    />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// --- level three: the shelves of one rack ------------------------------------------

/**
 * The shelves of one rack, stacked (owner request, 2026-12-23).
 *
 * A rack is one column and each shelf is a row of it, `R1S1` first. So there is no
 * position to choose or change: `Add a shelf` puts the next one at the end, and the
 * shelf's number says where it is. Each row carries its own controls, so nothing has to
 * be opened before it can be renamed.
 */
function ShelfStack({
  godamSeq,
  rack,
  openShelfId,
  onOpen,
  onAddShelf,
  canEdit,
  busy,
  onEdit,
  onRemove,
}: {
  godamSeq: number;
  rack: RackNode;
  openShelfId: string | null;
  onOpen: (id: string) => void;
  onAddShelf: () => void;
} & PlaceControls) {
  return (
    <section className="flex max-w-2xl flex-col gap-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 className="text-sm font-semibold text-[#232852]">
            {LOCATIONS.shelvesOn(rack.location.name)}
          </h4>
          <p className="text-xs text-slate-600">{LOCATIONS.stackExplainer}</p>
          {rack.location.note ? (
            <p className="text-sm text-slate-700">{rack.location.note}</p>
          ) : null}
        </div>
        {canEdit ? (
          <Button
            variant="secondary"
            disabled={busy}
            aria-label={LOCATIONS.addShelfTo(rack.location.name)}
            onClick={onAddShelf}
          >
            + {LOCATIONS.addShelf}
          </Button>
        ) : null}
      </div>

      {rack.shelves.length === 0 ? (
        <p className="text-sm text-slate-600">{LOCATIONS.noShelves}</p>
      ) : (
        <ol
          aria-label={LOCATIONS.shelvesOn(rack.location.name)}
          className="flex flex-col gap-2"
        >
          {rack.shelves.map(({ location }) => {
            const isOpen = location.id === openShelfId;
            const shelfLabel = formatShelfLabel(
              rack.location.name,
              rack.location.sequence_no,
              location.name,
              location.sequence_no,
            );
            return (
              <li
                key={location.id}
                className={`flex flex-wrap items-center gap-2 rounded-lg border-2 pr-2 transition-colors hover:border-[#232852] focus-within:border-[#232852] ${
                  isOpen ? 'border-[#232852] bg-slate-100' : 'border-slate-300 bg-white'
                }`}
              >
                <ShelfButton
                  shelf={location}
                  displayName={shelfLabel}
                  // Pressed state in markup, not only in the border colour: status is
                  // never carried by colour alone (`CLAUDE.md §10`).
                  aria-pressed={isOpen}
                  onOpen={() => onOpen(location.id)}
                  className="flex min-h-14 min-w-0 flex-1 flex-col justify-center px-4 py-2 text-left"
                >
                  <span className="flex w-full items-baseline gap-3">
                    <span className="truncate text-base font-semibold text-[#232852]">
                      {shelfLabel}
                    </span>
                    <span className="shrink-0 text-xs text-slate-600">
                      {LOCATIONS.itemCount(location.item_count)}
                    </span>
                  </span>
                  {location.note ? (
                    <span className="w-full truncate text-sm text-slate-700">
                      {location.note}
                    </span>
                  ) : null}
                </ShelfButton>
                <span
                  data-testid="shelf-stack-code"
                  className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs font-medium text-slate-700"
                >
                  {formatLocationCode(
                    godamSeq,
                    rack.location.name,
                    rack.location.sequence_no,
                    location.sequence_no,
                  )}
                </span>
                {canEdit ? (
                  <PlaceActions
                    location={location}
                    busy={busy}
                    onEdit={onEdit}
                    onRemove={onRemove}
                  />
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/** Rename · note · remove, for whichever place is being looked at. */
function PlaceActions({
  location,
  busy,
  onEdit,
  onRemove,
}: {
  location: StorageLocation;
  busy: boolean;
  onEdit: (location: StorageLocation, field: 'name' | 'note') => void;
  onRemove: (location: StorageLocation) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Button
        variant="quiet"
        disabled={busy}
        aria-label={LOCATIONS.rename(location.name)}
        onClick={() => onEdit(location, 'name')}
      >
        {LOCATIONS.renameTitle}
      </Button>
      <Button variant="quiet" disabled={busy} onClick={() => onEdit(location, 'note')}>
        {location.note ? LOCATIONS.noteEdit : LOCATIONS.noteAdd}
      </Button>
      <Button
        variant="danger"
        disabled={busy}
        aria-label={LOCATIONS.remove(location.name)}
        onClick={() => onRemove(location)}
      >
        −
      </Button>
    </div>
  );
}

// --- naming and notes ---------------------------------------------------------

function EditDialog({
  editing,
  onClose,
  onSave,
}: {
  editing: Editing;
  onClose: () => void;
  onSave: (value: string) => Promise<void>;
}) {
  const isName = editing.field === 'name';
  const [value, setValue] = useState(
    isName ? editing.location.name : (editing.location.note ?? ''),
  );
  const [saving, setSaving] = useState(false);

  // A name is required; a note is cleared by emptying it, which is the only way to
  // remove one and so must stay allowed.
  const problem = isName && value.trim() === '' ? LOCATIONS.nameRequired : null;

  return (
    <Dialog
      open
      title={isName ? LOCATIONS.renameTitle : LOCATIONS.noteTitle}
      {...(saving ? {} : { onDismiss: onClose })}
      actions={
        <>
          <Button onClick={onClose} disabled={saving}>
            {COMMON.cancel}
          </Button>
          <Button
            variant="primary"
            busy={saving}
            disabled={problem !== null}
            onClick={() => {
              setSaving(true);
              void onSave(value).finally(() => setSaving(false));
            }}
          >
            {LOCATIONS.save}
          </Button>
        </>
      }
    >
      <Field
        label={isName ? LOCATIONS.nameLabel : LOCATIONS.noteLabel}
        value={value}
        autoFocus
        onChange={(event) => setValue(event.target.value)}
        hint={isName ? LOCATIONS.nameHint : LOCATIONS.noteHint}
        {...(problem ? { error: problem } : {})}
      />
    </Dialog>
  );
}

// --- giving a bill-entered item its address --------------------------------------

/**
 * Pick a godam, then a rack, then a shelf, for one item that has none.
 *
 * Three dependent selects rather than a second copy of the drill-down: the owner is
 * answering one question about one item, and making them navigate away from the list
 * they are working through loses their place in it. Changing the godam clears the rack
 * and the shelf, because a rack from another godam is not an answer.
 */
function AddressDialog({
  product,
  godams,
  title = LOCATIONS.giveAddressTitle,
  onClose,
  onSave,
}: {
  product: PlacedProduct;
  godams: readonly GodamNode[];
  title?: string;
  onClose: () => void;
  onSave: (shelfId: string) => Promise<void>;
}) {
  const [godamId, setGodamId] = useState('');
  const [rackId, setRackId] = useState('');
  const [shelfId, setShelfId] = useState('');
  const [saving, setSaving] = useState(false);

  const godam = godams.find((node) => node.location.id === godamId) ?? null;
  const rack = godam?.racks.find((node) => node.location.id === rackId) ?? null;
  // Nothing to pick from at all is its own message: telling somebody to "choose a
  // shelf" when the shop has none is a dead end, so it says what to do first.
  const hasAnyShelf = godams.some((node) =>
    node.racks.some((candidate) => candidate.shelves.length > 0),
  );

  return (
    <Dialog
      open
      title={title}
      {...(saving ? {} : { onDismiss: onClose })}
      actions={
        <>
          <Button onClick={onClose} disabled={saving}>
            {COMMON.cancel}
          </Button>
          <Button
            variant="primary"
            busy={saving}
            disabled={shelfId === ''}
            onClick={() => {
              setSaving(true);
              void onSave(shelfId).finally(() => setSaving(false));
            }}
          >
            {LOCATIONS.save}
          </Button>
        </>
      }
    >
      <p className="text-sm font-medium">{product.name}</p>
      {hasAnyShelf ? (
        <>
          <p className="mt-1 text-sm text-slate-700">{LOCATIONS.giveAddressHint}</p>
          <div className="mt-3 flex flex-col gap-3">
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium text-slate-700">{LOCATIONS.pickGodam}</span>
              <select
                value={godamId}
                onChange={(event) => {
                  setGodamId(event.target.value);
                  setRackId('');
                  setShelfId('');
                }}
                className="min-h-11 rounded border border-slate-300 px-2"
              >
                <option value="">—</option>
                {godams.map((node) => (
                  <option key={node.location.id} value={node.location.id}>
                    {node.location.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium text-slate-700">{LOCATIONS.pickRack}</span>
              <select
                value={rackId}
                disabled={godam === null}
                onChange={(event) => {
                  setRackId(event.target.value);
                  setShelfId('');
                }}
                className="min-h-11 rounded border border-slate-300 px-2"
              >
                <option value="">—</option>
                {(godam?.racks ?? []).map((node) => (
                  <option key={node.location.id} value={node.location.id}>
                    {node.location.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium text-slate-700">{LOCATIONS.pickShelf}</span>
              <select
                value={shelfId}
                disabled={rack === null}
                onChange={(event) => setShelfId(event.target.value)}
                className="min-h-11 rounded border border-slate-300 px-2"
              >
                <option value="">—</option>
                {(rack?.shelves ?? []).map((node) => (
                  <option key={node.location.id} value={node.location.id}>
                    {formatShelfLabel(
                      rack!.location.name,
                      rack!.location.sequence_no,
                      node.location.name,
                      node.location.sequence_no,
                    )}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </>
      ) : (
        <p className="mt-1 text-sm text-slate-700">{LOCATIONS.pickNothingYet}</p>
      )}
    </Dialog>
  );
}

/**
 * Items the cashier typed onto a bill that still have nowhere to live.
 *
 * The owner's own request, and deliberately a **separate** section from
 * `UnplacedSection`: that one can legitimately be the whole catalogue, while this is the
 * handful somebody created mid-bill and genuinely has to file. Each row carries the
 * control that resolves it, because a prompt you cannot act on from where you read it is
 * a prompt that gets ignored.
 *
 * Rendered only when there is something in it. Unlike the unplaced bucket, an empty one
 * here is not information the owner needs on screen — nothing was entered at the
 * counter, which is the ordinary state of the shop.
 */
function AwaitingSection({
  items,
  canEdit,
  onGiveAddress,
}: {
  items: PlacedProduct[] | null;
  canEdit: boolean;
  onGiveAddress: (product: PlacedProduct) => void;
}) {
  if (items === null || items.length === 0) return null;
  return (
    <section className="rounded-lg border border-amber-300 bg-amber-50 p-4">
      <h3 className="text-base font-semibold text-[#232852]">
        {LOCATIONS.awaitingTitle} ({items.length})
      </h3>
      <p className="mt-1 text-sm text-slate-700">{LOCATIONS.awaitingExplainer}</p>
      <ul aria-label={LOCATIONS.awaitingTitle} className="mt-2 flex flex-col gap-1">
        {items.map((item) => (
          <li
            key={item.product_id}
            className="flex flex-wrap items-center justify-between gap-2 text-sm"
          >
            <span>
              <span className="font-medium">{item.name}</span>{' '}
              <span className="text-xs text-slate-600">
                {formatQuantity(parseMoney(item.stock_quantity))}
              </span>
            </span>
            {canEdit ? (
              <Button
                variant="secondary"
                aria-label={LOCATIONS.giveAddress(item.name)}
                onClick={() => onGiveAddress(item)}
              >
                {LOCATIONS.pickShelf}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

// --- items with no shelf --------------------------------------------------------

/**
 * Items the tree does not account for.
 *
 * Always rendered, including when empty, because its absence would be indistinguishable
 * from "nothing is missing" — and on the day the first godam is created every item in
 * the shop is in here.
 */
function UnplacedSection({
  items,
  canEdit,
  onGiveAddress,
  onOpenImages,
}: {
  items: PlacedProduct[] | null;
  canEdit: boolean;
  onGiveAddress: (product: PlacedProduct) => void;
  onOpenImages: (product: PlacedProduct) => void;
}) {
  if (items === null) return null;
  return (
    <section className="rounded-lg border border-slate-300 bg-slate-50 p-4">
      <h3 className="text-base font-semibold text-[#232852]">
        {LOCATIONS.unplacedTitle} ({items.length})
      </h3>
      {items.length === 0 ? (
        <p className="mt-1 text-sm text-slate-700">{LOCATIONS.unplacedEmpty}</p>
      ) : (
        <>
          <p className="mt-1 text-sm text-slate-700">{LOCATIONS.unplacedExplainer}</p>
          <ul
            aria-label={LOCATIONS.unplacedTitle}
            className="mt-2 flex flex-wrap gap-2 text-sm"
          >
            {items.map((item) => (
              <li
                key={item.product_id}
                className="flex items-center gap-2 rounded border border-slate-200 bg-white px-2 py-1"
              >
                <span>
                  <span className="font-medium">{item.name}</span>{' '}
                  <span className="text-xs text-slate-600">
                    {formatQuantity(parseMoney(item.stock_quantity))}
                  </span>
                  {item.mrp !== null && item.mrp !== undefined ? (
                    <span className="ml-1.5 text-xs text-slate-600">
                      MRP {formatQuantity(parseMoney(item.mrp))}
                    </span>
                  ) : (
                    <span className="ml-1.5 rounded bg-amber-100 px-1 py-0.5 text-[11px] font-medium text-amber-900">
                      MRP pending
                    </span>
                  )}
                </span>
                {(item.image_count ?? 0) === 0 && !canEdit ? null : (
                  <button
                    type="button"
                    onClick={() => onOpenImages(item)}
                    aria-label={
                      (item.image_count ?? 0) > 0
                        ? `${canEdit ? 'Manage' : 'View'} images for ${item.name} (${item.image_count})`
                        : `Add images for ${item.name}`
                    }
                    className="inline-flex min-h-8 items-center gap-1 rounded border border-slate-200 bg-white px-2 py-0.5 text-xs text-[#232852] hover:bg-slate-50"
                  >
                    {(item.image_count ?? 0) > 0 && item.primary_image_url ? (
                      <img
                        src={item.primary_image_url}
                        alt=""
                        className="h-4 w-4 rounded object-cover"
                      />
                    ) : null}
                    <span>
                      {(item.image_count ?? 0) > 0
                        ? `${item.image_count} img`
                        : 'Add images'}
                    </span>
                  </button>
                )}
                {canEdit ? (
                  <Button
                    variant="secondary"
                    className="min-h-8! px-2! py-0.5! text-xs!"
                    aria-label={LOCATIONS.giveAddress(item.name)}
                    onClick={() => onGiveAddress(item)}
                  >
                    {LOCATIONS.giveAddressButton}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
