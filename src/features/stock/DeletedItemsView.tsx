/**
 * Deleted stock, and the way back (owner request, 2026-12-24).
 *
 * Which items are listed and how long each has left are the server's answers: a counter
 * PC with the wrong date must not decide that something is gone.
 */

import type { DeletedProduct, DeletedProducts } from '@/api/types';
import { Busy, Button, Panel } from '@/components/primitives';
import { formatQuantity, parseMoney } from '@/lib/money';
import { COMMON, DELETED_ITEMS } from '@/lib/strings';

export interface DeletedItemsViewProps {
  /** `null` while loading. */
  deleted: DeletedProducts | null;
  error: string | null;
  onReload: () => void;
  onRestore: (item: DeletedProduct) => void;
}

export function DeletedItemsView({
  deleted,
  error,
  onReload,
  onRestore,
}: DeletedItemsViewProps) {
  return (
    <section className="flex flex-col gap-3">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <h3 className="text-base font-semibold text-[#232852]">
            {DELETED_ITEMS.title}
          </h3>
          {deleted ? (
            <p className="text-sm text-slate-600">
              {DELETED_ITEMS.explainer(deleted.recovery_days)}
            </p>
          ) : null}
        </div>
        <Button onClick={onReload}>{COMMON.refresh}</Button>
      </header>

      {error ? <Panel tone="danger">{error}</Panel> : null}

      {deleted === null ? (
        error ? null : (
          <Busy label={COMMON.loading} />
        )
      ) : deleted.items.length === 0 ? (
        <p className="text-sm text-slate-600">{DELETED_ITEMS.empty}</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-300 bg-white">
          <table className="w-full border-collapse text-base">
            <caption className="sr-only">{DELETED_ITEMS.title}</caption>
            <thead className="bg-slate-100 text-sm text-slate-700">
              <tr className="border-b border-slate-300 text-left">
                <th scope="col" className="px-3 py-2">
                  {DELETED_ITEMS.colItem}
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  {DELETED_ITEMS.colPrice}
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  {DELETED_ITEMS.colQuantity}
                </th>
                <th scope="col" className="px-3 py-2">
                  {DELETED_ITEMS.colDeletedAt}
                </th>
                <th scope="col" className="px-3 py-2">
                  {DELETED_ITEMS.colDaysLeft}
                </th>
                <th scope="col" className="px-3 py-2">
                  {DELETED_ITEMS.colAction}
                </th>
              </tr>
            </thead>
            <tbody>
              {deleted.items.map((item) => (
                <tr key={item.product_id} className="border-b border-slate-200">
                  <th scope="row" className="px-3 py-2 text-left font-medium">
                    {item.name}
                  </th>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {formatQuantity(parseMoney(item.default_selling_price))}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {formatQuantity(parseMoney(item.quantity))}
                  </td>
                  <td className="px-3 py-2">
                    {new Date(item.deleted_at).toLocaleString()}
                  </td>
                  <td className="px-3 py-2">{DELETED_ITEMS.daysLeft(item.days_left)}</td>
                  <td className="px-3 py-2">
                    <Button
                      aria-label={DELETED_ITEMS.restoreLabel(item.name)}
                      onClick={() => onRestore(item)}
                    >
                      {DELETED_ITEMS.restore}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
