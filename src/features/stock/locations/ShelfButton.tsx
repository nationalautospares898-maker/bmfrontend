/**
 * One shelf, as something you can point at to see what is on it and click to open
 * (owner request, 2026-12-23).
 *
 * Used in both places a shelf is drawn — inside its rack's box and in the opened rack —
 * so the two cannot come to behave differently.
 *
 * - **Keyboard focus shows the same card as the mouse.** A preview only a mouse can
 *   reach is one a keyboard user is never told about.
 * - **Clicking hides it.** The shelf's full contents open below, and a card left hanging
 *   over them would cover what was just asked for.
 * - **No quantities.** The only figure available is the shop's whole stock of an item,
 *   and in a card this small there is no room for the warning `ShelfPanel` puts beside it.
 * - It is drawn in `document.body`, so nothing it sits inside can cut it off.
 */

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

import { locations } from '@/api/endpoints';
import type { PlacedProduct, StorageLocation } from '@/api/types';
import { COMMON, LOCATIONS } from '@/lib/strings';

/** Long enough that sweeping the mouse across a rack does not ask for every shelf. */
const SHOW_AFTER_MS = 150;
/** Long enough to move the pointer from the shelf onto the card without losing it. */
const HIDE_AFTER_MS = 120;
/** More than this and the card says how many are left; clicking shows them all. */
const PREVIEW_LIMIT = 8;

const CARD_WIDTH = 288;
const CARD_ROOM = 280;
const GAP = 6;

export interface ShelfButtonProps {
  shelf: StorageLocation;
  /** Optional display label (e.g. `A1` when parent rack is renamed to `A`). */
  displayName?: string;
  onOpen: () => void;
  className: string;
  children: ReactNode;
  'aria-label'?: string;
  'aria-pressed'?: boolean;
}

export function ShelfButton({
  shelf,
  displayName,
  onOpen,
  className,
  children,
  ...aria
}: ShelfButtonProps) {
  const cardId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [position, setPosition] = useState<CSSProperties | null>(null);

  const show = useCallback(() => {
    clearTimeout(timer.current);
    // Placed from the whole row, not just the button: in the opened rack the row also
    // holds Rename, Note and remove, and a card over those would put them out of reach.
    const row = button.current?.closest('li') ?? button.current;
    if (row) setPosition(placeCard(row.getBoundingClientRect()));
  }, []);
  const hide = useCallback(() => {
    clearTimeout(timer.current);
    setPosition(null);
  }, []);
  const hideSoon = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(hide, HIDE_AFTER_MS);
  };

  useEffect(() => () => clearTimeout(timer.current), []);

  const shown = position !== null;
  useEffect(() => {
    if (!shown) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') hide();
    };
    // The card is placed once, from where the shelf was. Scrolling moves the shelf and
    // not the card, so it goes rather than pointing at the wrong one.
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [shown, hide]);

  return (
    <>
      <button
        {...aria}
        ref={button}
        type="button"
        className={className}
        aria-describedby={shown ? cardId : undefined}
        onMouseEnter={() => {
          clearTimeout(timer.current);
          timer.current = setTimeout(show, SHOW_AFTER_MS);
        }}
        onMouseLeave={hideSoon}
        onFocus={(event) => {
          // Only focus that arrived by keyboard: a click focuses too, and must hide.
          if (event.currentTarget.matches(':focus-visible')) show();
        }}
        onBlur={hide}
        onClick={() => {
          hide();
          onOpen();
        }}
      >
        {children}
      </button>
      {position
        ? createPortal(
            <div
              id={cardId}
              role="tooltip"
              style={position}
              onMouseEnter={() => clearTimeout(timer.current)}
              onMouseLeave={hideSoon}
              className="fixed z-40 rounded-lg border border-slate-300 bg-white p-3 text-sm shadow-lg"
            >
              <p className="truncate font-semibold text-[#232852]">
                {LOCATIONS.shelfItemsTitle(displayName ?? shelf.name)}
              </p>
              {shelf.note ? (
                <p className="truncate text-xs text-slate-600">{shelf.note}</p>
              ) : null}
              <ShelfContents shelf={shelf} />
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

/**
 * Beside the shelf: shelves are stacked, so a card below one would cover the next and
 * stop the pointer moving down the rack. On the left when there is no room on the right,
 * and below only when there is room for neither.
 */
function placeCard(shelf: DOMRect): CSSProperties {
  const top = Math.max(GAP, Math.min(shelf.top, window.innerHeight - CARD_ROOM));
  const needed = CARD_WIDTH + 2 * GAP;
  if (shelf.right + needed <= window.innerWidth) {
    return { width: CARD_WIDTH, top, left: shelf.right + GAP };
  }
  if (shelf.left >= needed) {
    return { width: CARD_WIDTH, top, left: shelf.left - CARD_WIDTH - GAP };
  }
  return { width: CARD_WIDTH, top: shelf.bottom + GAP, left: GAP };
}

/**
 * The names on the shelf. Read each time the card opens rather than kept, so it cannot
 * show an item another counter has since moved.
 */
function ShelfContents({ shelf }: { shelf: StorageLocation }) {
  const isEmpty = shelf.item_count === 0;
  const [rows, setRows] = useState<PlacedProduct[] | null>(isEmpty ? [] : null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    // The tree already says there is nothing here, so there is nothing to ask for.
    if (isEmpty) return;
    let current = true;
    locations.items(shelf.id).then(
      (response) => {
        if (current) setRows(response.items);
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [shelf.id, isEmpty]);

  if (failed) return <p className="mt-1 text-slate-700">{LOCATIONS.previewFailed}</p>;
  if (rows === null) return <p className="mt-1 text-slate-600">{COMMON.loading}</p>;
  if (rows.length === 0) {
    return <p className="mt-1 text-slate-600">{LOCATIONS.noItems}</p>;
  }
  const more = rows.length - PREVIEW_LIMIT;
  return (
    <>
      <ul className="mt-1 flex flex-col gap-0.5">
        {rows.slice(0, PREVIEW_LIMIT).map((row) => (
          <li key={row.product_id} className="truncate">
            {row.name}
            {row.sku ? (
              <span className="ml-2 text-xs text-slate-600">{row.sku}</span>
            ) : null}
          </li>
        ))}
      </ul>
      {more > 0 ? (
        <p className="mt-1 text-xs text-slate-600">{LOCATIONS.previewMore(more)}</p>
      ) : null}
    </>
  );
}
