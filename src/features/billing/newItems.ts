/**
 * Selling an item that was created on the bill (owner request, 2026-12-23).
 *
 * A new item goes straight onto the bill with no price and no stock. The price is typed
 * in the bill's own Price cell; the stock is dealt with here, and only once the server
 * has actually refused the sale for want of it. The server then records the pieces being
 * sold — for items still waiting to be added to stock and nothing else — and the same
 * sale is sent once more.
 *
 * Reacting to the refusal, rather than preparing every bill up front, keeps ordinary
 * bills at exactly one request and leaves the decision about what is short where it
 * belongs. An ordinary part that is short comes back as "nothing prepared", and its
 * refusal is shown exactly as before.
 */

import { inventory } from '@/api/endpoints';
import type { ErrorCode } from '@/api/errors';
import type { LocalDraftLine } from '@/db/schema';
import { tryParseMoney } from '@/lib/money';

/** Refusals a new item can cause, on a sale and on an edited bill. */
const PREPARABLE: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'INSUFFICIENT_STOCK',
  // An edit answers a shortage this way to somebody who may approve an oversell.
  'OVERSELL_REASON_REQUIRED',
  // A cashier may not override a price, but a new item has none yet to override.
  'PRICE_OVERRIDE_NOT_PERMITTED',
]);

export function mayBeNewItemRefusal(code: string | undefined): boolean {
  return code !== undefined && PREPARABLE.has(code as ErrorCode);
}

/**
 * Ask the server to make the new items on this bill sellable.
 *
 * `true` means something changed and the sale is worth sending once more. A failure is
 * `false`, not an exception: the cashier then sees the original refusal, which is still
 * the truth about their bill.
 */
export async function prepareNewItems(
  lines: ReadonlyArray<Pick<LocalDraftLine, 'product_id' | 'quantity' | 'unit_price'>>,
): Promise<boolean> {
  if (lines.length === 0) return false;
  try {
    const result = await inventory.prepareNewItems(
      lines.map(({ product_id, quantity, unit_price }) => ({
        product_id,
        quantity,
        unit_price,
      })),
    );
    return result.prepared.length > 0;
  } catch {
    return false;
  }
}

/**
 * The first new item still without a price, if any.
 *
 * It starts at zero because nobody has said what it costs, and a bill that printed it as
 * free would be wrong without looking wrong.
 */
export function unpricedNewItem(
  lines: readonly LocalDraftLine[],
): LocalDraftLine | undefined {
  return lines.find(
    (line) => line.new_item === true && (tryParseMoney(line.unit_price)?.lte(0) ?? true),
  );
}
