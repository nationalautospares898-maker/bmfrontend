/**
 * New items created while billing (owner request, 2026-12-23).
 *
 * A part typed onto a bill is sold straight away and waits here until somebody says how
 * many there are. One row per item, filled in where it stands and added on its own — no
 * dialog, and no "save all", because the person doing this is walking to a shelf and
 * back for each one.
 *
 * Which items are waiting is the server's answer, read from the stock ledger. Adding one
 * here, receiving it on a purchase or typing it into the stock sheet all take it off.
 */

import { useEffect, useRef, useState } from 'react';

import { inventory } from '@/api/endpoints';
import { ApiError, describeError } from '@/api/errors';
import type { WaitingItem } from '@/api/types';
import { Busy, Button, Panel } from '@/components/primitives';
import { uuidv7 } from '@/lib/ids';
import { formatQuantity, isIntegral, parseMoney, tryParseMoney } from '@/lib/money';
import { COMMON, DELETED_ITEMS, ERRORS, NEW_ITEMS } from '@/lib/strings';

export interface NewItemsViewProps {
  /** `null` while loading. */
  items: WaitingItem[] | null;
  error: string | null;
  /** `catalog.write` **and** `inventory.adjust`. Without both the list is read-only. */
  canAdd: boolean;
  onReload: () => Promise<void>;
  /** Absent when this person may not delete items. */
  onDelete?: ((item: WaitingItem) => void) | undefined;
}

export function NewItemsView({
  items,
  error,
  canAdd,
  onReload,
  onDelete,
}: NewItemsViewProps) {
  const [added, setAdded] = useState<string | null>(null);
  const body = useRef<HTMLTableSectionElement>(null);
  /** Set by a successful add; its row is gone, so focus needs somewhere to go. */
  const focusNext = useRef(false);

  useEffect(() => {
    if (!focusNext.current) return;
    focusNext.current = false;
    body.current?.querySelector<HTMLInputElement>('[data-new-item-quantity]')?.focus();
  }, [items]);

  return (
    <section className="flex flex-col gap-3">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <h3 className="text-base font-semibold text-[#232852]">{NEW_ITEMS.title}</h3>
          <p className="text-sm text-slate-600">{NEW_ITEMS.explainer}</p>
        </div>
        <Button onClick={() => void onReload()}>{COMMON.refresh}</Button>
      </header>

      {error ? <Panel tone="danger">{error}</Panel> : null}
      <div role="status">
        {added ? (
          <Panel tone="success" title={NEW_ITEMS.added(added)}>
            {NEW_ITEMS.addedNext}
          </Panel>
        ) : null}
      </div>

      {items === null ? (
        <Busy label={COMMON.loading} />
      ) : items.length === 0 ? (
        error ? null : (
          <Panel tone="info">{NEW_ITEMS.empty}</Panel>
        )
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-300 bg-white">
          <table className="w-full border-collapse text-base">
            <caption className="sr-only">{NEW_ITEMS.title}</caption>
            <thead className="bg-slate-100 text-sm text-slate-700">
              <tr className="border-b border-slate-300 text-left">
                <th scope="col" className="px-3 py-2">
                  {NEW_ITEMS.colItem}
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  {NEW_ITEMS.colSold}
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  {NEW_ITEMS.colPrice}
                </th>
                {canAdd ? (
                  <>
                    <th scope="col" className="px-3 py-2 text-right">
                      {NEW_ITEMS.colMinQty}
                    </th>
                    <th scope="col" className="px-3 py-2 text-right">
                      {NEW_ITEMS.colQuantity}
                    </th>
                    <th scope="col" className="px-3 py-2">
                      {NEW_ITEMS.colAction}
                    </th>
                  </>
                ) : null}
              </tr>
            </thead>
            <tbody ref={body}>
              {items.map((item) =>
                canAdd ? (
                  <NewItemRow
                    key={item.product_id}
                    item={item}
                    onDelete={onDelete}
                    onAdded={async () => {
                      focusNext.current = true;
                      setAdded(item.name);
                      await onReload();
                    }}
                  />
                ) : (
                  <tr key={item.product_id} className="border-b border-slate-200">
                    <NameAndSold item={item} />
                    <td className="px-3 py-2 text-right tabular-nums">
                      {knownPrice(item) || NEW_ITEMS.noPrice}
                    </td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** The price typed on the bill, or `''` when no bill has given it one. */
function knownPrice(item: WaitingItem): string {
  const price = parseMoney(item.selling_price);
  return price.gt(0) ? formatQuantity(price) : '';
}

function NameAndSold({ item }: { item: WaitingItem }) {
  return (
    <>
      <th scope="row" className="px-3 py-2 text-left font-medium">
        {item.name}
      </th>
      <td className="px-3 py-2 text-right tabular-nums">
        {formatQuantity(parseMoney(item.quantity_sold))}
      </td>
    </>
  );
}

function NewItemRow({
  item,
  onAdded,
  onDelete,
}: {
  item: WaitingItem;
  onAdded: () => Promise<void>;
  onDelete: ((item: WaitingItem) => void) | undefined;
}) {
  const [price, setPrice] = useState(() => knownPrice(item));
  const [minQty, setMinQty] = useState<string>(NEW_ITEMS.defaultMinQty);
  const [quantity, setQuantity] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** One key per count. A retry reuses it; changing a figure is a new intent. */
  const key = useRef(uuidv7());
  const submitting = useRef(false);

  function edit(set: (value: string) => void) {
    return (event: React.ChangeEvent<HTMLInputElement>) => {
      key.current = uuidv7();
      setProblem(null);
      set(event.target.value);
    };
  }

  async function add(): Promise<void> {
    if (submitting.current) return;
    const typedPrice = tryParseMoney(price.trim());
    const typedMin = tryParseMoney(minQty.trim());
    const typedQuantity = tryParseMoney(quantity.trim());
    if (!typedPrice?.gt(0)) return setProblem(NEW_ITEMS.needPrice);
    if (!typedMin || typedMin.lt(0) || !isIntegral(typedMin))
      return setProblem(NEW_ITEMS.needMinQty);
    if (!typedQuantity?.gt(0) || !isIntegral(typedQuantity))
      return setProblem(NEW_ITEMS.needQuantity);

    submitting.current = true;
    setBusy(true);
    setProblem(null);
    try {
      await inventory.addNewItemToStock(
        item.product_id,
        {
          price: price.trim(),
          min_qty: minQty.trim(),
          stock_qty: quantity.trim(),
        },
        key.current,
      );
      await onAdded();
    } catch (caught) {
      setProblem(
        caught instanceof ApiError
          ? describeError(caught.code).message
          : ERRORS.unexpected,
      );
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>): void {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    void add();
  }

  const errorId = `new-item-error-${item.product_id}`;
  const input = {
    inputMode: 'decimal' as const,
    autoComplete: 'off',
    readOnly: busy,
    onKeyDown,
    'aria-describedby': problem ? errorId : undefined,
    className:
      'min-h-10 w-24 rounded border border-slate-400 px-2 text-right text-base focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#232852]',
  };

  return (
    <>
      <tr className={problem ? undefined : 'border-b border-slate-200'}>
        <NameAndSold item={item} />
        <td className="px-3 py-2 text-right">
          <input
            {...input}
            aria-label={NEW_ITEMS.priceLabel(item.name)}
            value={price}
            onChange={edit(setPrice)}
          />
        </td>
        <td className="px-3 py-2 text-right">
          <input
            {...input}
            aria-label={NEW_ITEMS.minQtyLabel(item.name)}
            value={minQty}
            onChange={edit(setMinQty)}
          />
        </td>
        <td className="px-3 py-2 text-right">
          <input
            {...input}
            data-new-item-quantity
            aria-label={NEW_ITEMS.quantityLabel(item.name)}
            value={quantity}
            onChange={edit(setQuantity)}
          />
        </td>
        <td className="px-3 py-2">
          <div className="flex gap-2">
            <Button
              variant="primary"
              busy={busy}
              aria-label={NEW_ITEMS.addLabel(item.name)}
              onClick={() => void add()}
            >
              {NEW_ITEMS.add}
            </Button>
            {onDelete ? (
              <Button
                variant="danger"
                disabled={busy}
                aria-label={DELETED_ITEMS.deleteLabel(item.name)}
                onClick={() => onDelete(item)}
              >
                {DELETED_ITEMS.delete}
              </Button>
            ) : null}
          </div>
        </td>
      </tr>
      {problem ? (
        <tr className="border-b border-slate-200">
          <td colSpan={6} className="pb-2">
            <p id={errorId} role="alert" className="text-sm font-medium text-red-700">
              {problem}
            </p>
          </td>
        </tr>
      ) : null}
    </>
  );
}
