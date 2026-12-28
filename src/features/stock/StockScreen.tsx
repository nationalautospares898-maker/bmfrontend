/**
 * Stock management (M25).
 *
 * The screen a shopkeeper opens to answer one of three questions: what do I have, what
 * is running out, and why is this number what it is. So it is a list, a low-stock
 * filter, and a movement history — nothing else.
 *
 * **Nothing here overwrites a quantity.** FR-INV-002 makes the ledger the only writer and
 * every change a reasoned movement. The pencil beside a quantity takes what was counted
 * (owner request, 2026-12-24) and records the *difference* as a correction naming both
 * figures, so the discrepancy is kept rather than typed over. "Adjust" is for a change
 * that needs explaining: it asks for a signed change and a reason.
 *
 * The adjustment dialog also shows the resulting balance before committing, because
 * "decrease by 3" and "set to 3" are easy to confuse and only one of them is on offer.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { catalog, inventory, locations } from '@/api/endpoints';
import { ApiError, describeError } from '@/api/errors';
import type {
  DeletedProducts,
  ProductLocationCode,
  StockBalance,
  StockMovement,
  WaitingItem,
} from '@/api/types';
import { Busy, Button, Dialog, Field, Panel } from '@/components/primitives';
import { uuidv7 } from '@/lib/ids';
import { formatQuantity, parseMoney, tryParseMoney } from '@/lib/money';
import { normalizeName, normalizeSku } from '@/lib/normalize';
import {
  BILLING,
  COMMON,
  DELETED_ITEMS,
  ERRORS,
  LOCATIONS,
  STOCK,
  STOCK_COUNT,
} from '@/lib/strings';
import { showToast } from '@/lib/toast';
import { DeletedItemsView } from './DeletedItemsView';
import { EditFigure } from './EditFigure';
import { isLow } from './lowStock';
import { MovementReport } from './MovementReport';
import { NewItemsView } from './NewItemsView';
import { ProductImagesDialog } from './ProductImagesDialog';
import { StockCountScreen } from './StockCountScreen';
import { StockSheet } from './StockSheet';

/** Adjustment reasons, matching the server's closed set (`MovementReason`). */
const REASONS = [
  { code: 'adjustment_decrease', label: STOCK.reasonDecrease },
  { code: 'adjustment_increase', label: STOCK.reasonIncrease },
  { code: 'scrap', label: STOCK.reasonScrap },
] as const;

/** How a movement's reason reads to a shopkeeper. */
const MOVEMENT_LABELS: Record<string, string> = {
  opening: 'Opening stock',
  purchase_receipt: 'Received from supplier',
  sale: 'Sold',
  sale_cancellation: 'Bill cancelled',
  customer_return: 'Customer returned',
  supplier_return: 'Returned to supplier',
  adjustment_increase: 'Correction (increase)',
  adjustment_decrease: 'Correction (decrease)',
  transfer_out: 'Sent to another branch',
  transfer_in: 'Received from another branch',
  import_apply: 'Applied from an import',
  scrap: 'Scrapped',
};

/**
 * How a movement reads once its source is taken into account.
 *
 * `adjustment_increase` is two different events to a shopkeeper. Written by the stock
 * sheet it means *goods arrived*; written by the Adjust dialog it means *somebody
 * corrected the figure*. The ledger reason is deliberately the same — the sheet has no
 * supplier document, so claiming `purchase_receipt` would put an orphan receipt in the
 * purchase ledger — and `source_type` is what tells them apart.
 */
function movementLabel(movement: StockMovement): string {
  if (movement.source_type === 'counter_sale') return STOCK.movementCounterSale;
  if (movement.source_type === 'stock_entry') {
    return movement.reason === 'opening' ? 'Opening stock' : 'Stock received';
  }
  return MOVEMENT_LABELS[movement.reason] ?? movement.reason;
}

export interface StockScreenProps {
  /** `inventory.adjust`; without it the Adjust button is absent. */
  canAdjust: boolean;
  /**
   * `catalog.write` **and** `inventory.adjust` — the sheet creates or updates a product
   * and moves stock. The server re-asserts both in `StockEntryService`; this only
   * decides whether `Add Items` is worth showing.
   */
  canAddStock: boolean;
  /**
   * Today, in the **business's** timezone, straight from `/sync/bootstrap`.
   *
   * Passed in rather than derived here: a counter PC set to UTC would make
   * `new Date()` yesterday for the first five and a half hours of every `Asia/Kolkata`
   * day, and the report would open on the wrong one (FE-E-3).
   */
  businessDate: string;
  /**
   * `catalog.write`. Without it there is no pencil beside a price, no Delete button and
   * no Deleted items tab.
   */
  canEditItems: boolean;
  /**
   * The tab to open on. `All items` unless told otherwise.
   */
  initialView?: StockView;
  /** Kept optional for backwards compatibility with existing callers/tests. */
  canEditLocations?: boolean;
  online?: boolean;
}

export function StockScreen({
  canAdjust,
  canAddStock,
  businessDate,
  canEditItems,
  initialView = 'items',
  online = true,
}: StockScreenProps) {
  /**
   * Which question this screen is answering.
   *
   * `items` is the list that has always been here — what do I have, what is running
   * out. `new` is what was created while billing and has not been added to stock yet.
   * `deleted` is what can still be brought back. Storage locations live in their own
   * top-level sidebar section ("Where it is kept").
   *
   * Local UI state, never persisted: which tab was open is not something a counter PC
   * should remember across a shift.
   */
  const [view, setView] = useState<StockView>(initialView);
  const [allRows, setRows] = useState<StockBalance[] | null>(null);
  const [newItems, setNewItems] = useState<WaitingItem[] | null>(null);
  const [newItemsError, setNewItemsError] = useState<string | null>(null);
  const [lowOnly, setLowOnly] = useState(false);
  const [mrpOnly, setMrpOnly] = useState(false);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<StockBalance | null>(null);
  const [adjusting, setAdjusting] = useState<StockBalance | null>(null);
  const [imagesFor, setImagesFor] = useState<StockBalance | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [stockCountOpen, setStockCountOpen] = useState(false);
  /**
   * The product currently mid-flight on a `+`/`−` click (owner request, 2026-11-10).
   *
   * Keyed by `product_id` rather than a boolean so one row's click cannot disable every
   * other row, and checked before sending so a second click on the same row while the
   * first is still in flight cannot fire a duplicate adjustment (the server's
   * idempotency key would make a true retry safe, but a double-click here is two
   * *different* adjustments of +1 each, which the key does not and should not collapse).
   */
  const [quickAdjustingId, setQuickAdjustingId] = useState<string | null>(null);
  const [quickAdjustError, setQuickAdjustError] = useState<string | null>(null);
  /** `null` until loaded. */
  const [deleted, setDeleted] = useState<DeletedProducts | null>(null);
  const [deletedError, setDeletedError] = useState<string | null>(null);
  /** The last delete or restore, for the confirmation and its Undo. */
  const [change, setChange] = useState<{
    kind: 'deleted' | 'restored';
    item: { product_id: string; name: string };
  } | null>(null);
  const [changeError, setChangeError] = useState<string | null>(null);
  const changing = useRef(false);
  const changeNotice = useRef<HTMLDivElement>(null);

  /** `quiet` keeps the list on screen while it reloads, so nobody loses their place. */
  const load = useCallback(
    async (quiet = false) => {
      if (!quiet) setRows(null);
      setError(null);
      try {
        const response = await inventory.balances({
          low_stock_only: lowOnly,
          ...(mrpOnly ? { missing_mrp_only: true } : {}),
        });
        setRows(response.items);
      } catch (caught) {
        if (!quiet) setRows([]);
        setError(
          caught instanceof ApiError
            ? describeError(caught.code).message
            : ERRORS.unexpected,
        );
      }
    },
    [lowOnly, mrpOnly],
  );

  useEffect(() => {
    void load();
  }, [load]);

  /** Separate from `load`, so neither list can keep the other off the screen. */
  const loadNewItems = useCallback(async () => {
    setNewItemsError(null);
    try {
      setNewItems((await inventory.newItems()).items);
    } catch (caught) {
      setNewItems((current) => current ?? []);
      setNewItemsError(
        caught instanceof ApiError
          ? describeError(caught.code).message
          : ERRORS.unexpected,
      );
    }
  }, []);

  useEffect(() => {
    void loadNewItems();
  }, [loadNewItems]);

  const loadDeleted = useCallback(async () => {
    if (!canEditItems) return;
    setDeletedError(null);
    try {
      setDeleted(await catalog.deleted());
    } catch (caught) {
      setDeletedError(
        caught instanceof ApiError
          ? describeError(caught.code).message
          : ERRORS.unexpected,
      );
    }
  }, [canEditItems]);

  useEffect(() => {
    void loadDeleted();
  }, [loadDeleted]);

  /**
   * Delete or restore one item. **No "are you sure?"**: deleting loses nothing, and the
   * Undo beside the confirmation is quicker than answering a question every time.
   */
  async function changeItem(
    kind: 'deleted' | 'restored',
    item: { product_id: string; name: string },
  ): Promise<void> {
    if (changing.current) return;
    changing.current = true;
    setChange(null);
    setChangeError(null);
    try {
      if (kind === 'deleted') {
        await catalog.deactivate(item.product_id);
        // Taken off in place, so the list does not blink and lose its scroll position.
        const others = (row: { product_id: string }) =>
          row.product_id !== item.product_id;
        setRows((current) => current?.filter(others) ?? current);
        setNewItems((current) => current?.filter(others) ?? current);
        setSelected((current) => (current && others(current) ? current : null));
        await loadDeleted();
      } else {
        await catalog.restore(item.product_id);
        await Promise.all([load(), loadNewItems(), loadDeleted()]);
      }
      setChange({ kind, item });
    } catch (caught) {
      const why =
        caught instanceof ApiError
          ? caught.code === 'VALIDATION_ERROR'
            ? DELETED_ITEMS.tooLate
            : describeError(caught.code).message
          : ERRORS.unexpected;
      setChangeError(DELETED_ITEMS.failed(item.name, why));
      await loadDeleted();
    } finally {
      changing.current = false;
    }
  }

  // The button that was pressed went away with its row, so focus moves to what happened.
  useEffect(() => {
    if (change) changeNotice.current?.focus();
  }, [change]);

  /**
   * The stock list without the new items, which have a list of their own.
   *
   * One that has been sold already has a balance row (of nothing), and showing it here
   * as "0 in stock" would state a count nobody has made.
   */
  const rows = useMemo(() => {
    if (allRows === null || !newItems?.length) return allRows;
    const waiting = new Set(newItems.map((item) => item.product_id));
    return allRows.filter((row) => !waiting.has(row.product_id));
  }, [allRows, newItems]);

  // Batch-load authoritative storage locations for the Inventory list (informational only).
  const rowIdsKey = useMemo(
    () =>
      rows
        ? rows
            .map((r) => r.product_id)
            .sort()
            .join(',')
        : '',
    [rows],
  );
  const [productLocations, setProductLocations] = useState<
    Record<string, readonly ProductLocationCode[]>
  >({});
  const [checkedLocationIds, setCheckedLocationIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const loadLocations = useCallback(async (idsKey: string, signal?: AbortSignal) => {
    if (!idsKey) return;
    const ids = idsKey.split(',');
    try {
      const response = await locations.forProducts(ids, signal);
      if (signal?.aborted) return;
      const map: Record<string, readonly ProductLocationCode[]> = {};
      for (const entry of response.items) {
        map[entry.product_id] = entry.locations;
      }
      setProductLocations(map);
      setCheckedLocationIds(new Set(ids));
    } catch {
      // Location display is informational only: never block Inventory on failure.
    }
  }, []);

  useEffect(() => {
    if (!rowIdsKey) return;
    const controller = new AbortController();
    void loadLocations(rowIdsKey, controller.signal);
    return () => controller.abort();
  }, [rowIdsKey, loadLocations]);

  /**
   * The inline `[ − ] qty [ + ]` control (owner request, 2026-11-10): a one-unit
   * correction with no popup, no reason prompt and no confirmation, for the everyday
   * case of nudging a count up or down. It still goes through
   * `POST /inventory/adjustments` — the one writer of the ledger (FR-INV-002) — with a
   * fixed, honest reason text, so the movement is exactly as audited as one made
   * through the Adjust dialog. A bigger or unusual change still belongs in that dialog,
   * which remains for anyone who wants to state why.
   */
  async function quickAdjust(row: StockBalance, direction: 1 | -1): Promise<void> {
    if (quickAdjustingId !== null) return;
    setQuickAdjustingId(row.product_id);
    setQuickAdjustError(null);
    try {
      await inventory.adjust(
        {
          product_id: row.product_id,
          quantity_delta: direction === 1 ? '1' : '-1',
          reason_code: direction === 1 ? 'adjustment_increase' : 'adjustment_decrease',
          reason_text: STOCK.quickAdjustReason,
        },
        uuidv7(),
      );
      await load(true);
    } catch (caught) {
      setQuickAdjustError(
        caught instanceof ApiError
          ? describeError(caught.code).message
          : ERRORS.unexpected,
      );
    } finally {
      setQuickAdjustingId(null);
    }
  }

  const missingMrpCount = useMemo(
    () =>
      rows ? rows.filter((row) => row.mrp === null || row.mrp === undefined).length : 0,
    [rows],
  );

  /** The pencil beside an MRP figure. Independent from selling price. */
  async function saveMrp(row: StockBalance, typed: string): Promise<string | null> {
    const trimmed = typed.trim();
    if (trimmed === '') {
      try {
        const saved = await catalog.update(row.product_id, { mrp: null });
        setRows(
          (current) =>
            current?.map((other) =>
              other.product_id === row.product_id
                ? { ...other, mrp: saved.mrp ?? null }
                : other,
            ) ?? current,
        );
        if (mrpOnly) void load(true);
        showToast(STOCK.editMrpSaved(row.name, ''));
        return null;
      } catch (caught) {
        return caught instanceof ApiError
          ? describeError(caught.code).message
          : ERRORS.unexpected;
      }
    }
    const parsed = tryParseMoney(trimmed);
    if (!parsed || parsed.lt(0) || parsed.decimalPlaces() > 2) return STOCK.editNeedMrp;
    try {
      const saved = await catalog.update(row.product_id, {
        mrp: parsed.toString(),
      });
      setRows(
        (current) =>
          current?.map((other) =>
            other.product_id === row.product_id
              ? { ...other, mrp: saved.mrp ?? null }
              : other,
          ) ?? current,
      );
      if (mrpOnly) void load(true);
      showToast(STOCK.editMrpSaved(row.name, formatQuantity(parsed)));
      return null;
    } catch (caught) {
      return caught instanceof ApiError
        ? describeError(caught.code).message
        : ERRORS.unexpected;
    }
  }

  /** The pencil beside a price. The server records who changed it, from what, to what. */
  async function savePrice(row: StockBalance, typed: string): Promise<string | null> {
    const price = tryParseMoney(typed);
    if (!price?.gt(0) || price.decimalPlaces() > 2) return STOCK.editNeedPrice;
    try {
      const saved = await catalog.update(row.product_id, {
        default_selling_price: price.toString(),
      });
      setRows(
        (current) =>
          current?.map((other) =>
            other.product_id === row.product_id
              ? { ...other, default_selling_price: saved.default_selling_price }
              : other,
          ) ?? current,
      );
      showToast(STOCK.editPriceSaved(row.name, formatQuantity(price)));
      return null;
    } catch (caught) {
      return caught instanceof ApiError
        ? describeError(caught.code).message
        : ERRORS.unexpected;
    }
  }

  /**
   * The pencil beside a quantity: what was counted, recorded as a correction.
   *
   * The **difference** is sent, never the total, so a sale made at another counter
   * between reading the shelf and pressing Save is still taken off.
   */
  async function saveQuantity(
    row: StockBalance,
    typed: string,
    key: string,
  ): Promise<string | null> {
    const counted = tryParseMoney(typed);
    if (!counted || counted.lt(0) || counted.decimalPlaces() > 3)
      return STOCK.editNeedQuantity;
    const before = parseMoney(row.quantity);
    const difference = counted.minus(before);
    if (difference.isZero()) return null;
    try {
      await inventory.adjust(
        {
          product_id: row.product_id,
          quantity_delta: difference.toString(),
          reason_code: difference.gt(0) ? 'adjustment_increase' : 'adjustment_decrease',
          reason_text: STOCK.editQuantityReason(
            formatQuantity(before),
            formatQuantity(counted),
          ),
        },
        key,
      );
    } catch (caught) {
      return caught instanceof ApiError
        ? describeError(caught.code).message
        : ERRORS.unexpected;
    }
    await load(true);
    showToast(STOCK.editQuantitySaved(row.name));
    return null;
  }

  /**
   * Filtering happens on the rows already fetched, using the **same normalisation as
   * search** — so `tt407` finds `TT-407-BS` here exactly as it does at the counter. A
   * cashier should not have to learn that this box behaves differently.
   */
  const visible = useMemo(() => {
    if (!rows) return null;
    const sku = normalizeSku(filter);
    const name = normalizeName(filter);
    if (!sku && !name) return rows;
    return rows.filter(
      (row) =>
        normalizeName(row.name).includes(name) || normalizeSku(row.name).includes(sku),
    );
  }, [rows, filter]);

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <h2 className="text-xl font-semibold text-[#232852]">{STOCK.title}</h2>
        <StockTabs
          view={view}
          newCount={newItems?.length ?? 0}
          deletedCount={canEditItems ? (deleted?.items.length ?? 0) : null}
          onChange={(next) => {
            setView(next);
            setChange(null);
            setChangeError(null);
            if (next === 'deleted') void loadDeleted();
            // Another counter may have created one since this screen was opened.
            if (next === 'new') void loadNewItems();
          }}
        />
      </div>

      {change ? (
        <div ref={changeNotice} tabIndex={-1} className="outline-none">
          <Panel
            tone="success"
            title={
              change.kind === 'deleted'
                ? DELETED_ITEMS.deleted(change.item.name)
                : DELETED_ITEMS.restored(change.item.name)
            }
            actions={
              change.kind === 'deleted' ? (
                <Button
                  aria-label={DELETED_ITEMS.undoLabel(change.item.name)}
                  onClick={() => void changeItem('restored', change.item)}
                >
                  {DELETED_ITEMS.undo}
                </Button>
              ) : null
            }
          >
            {change.kind === 'deleted'
              ? DELETED_ITEMS.deletedNext
              : DELETED_ITEMS.restoredNext}
          </Panel>
        </div>
      ) : null}
      {changeError ? <Panel tone="danger">{changeError}</Panel> : null}

      {view === 'deleted' ? (
        <DeletedItemsView
          deleted={deleted}
          error={deletedError}
          onReload={() => void loadDeleted()}
          onRestore={(item) => void changeItem('restored', item)}
        />
      ) : view === 'new' ? (
        <NewItemsView
          items={newItems}
          error={newItemsError}
          canAdd={canAddStock}
          onReload={async () => {
            await Promise.all([loadNewItems(), load()]);
          }}
          onDelete={canEditItems ? (item) => void changeItem('deleted', item) : undefined}
        />
      ) : (
        <>
          <header className="flex flex-wrap items-end gap-2">
            <div className="min-w-52 flex-1">
              <Field
                label={STOCK.filterLabel}
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder={STOCK.filterHint}
              />
            </div>
            {/* The owner's entry point, and the one primary action: adding stock is what
                this screen is opened to do. */}
            {canAddStock ? (
              <Button
                variant="primary"
                onClick={() => {
                  // The previous delivery's confirmation is cleared on the way in. Left
                  // standing it becomes a lie the moment a second sheet is opened —
                  // "Saved 1 item" sitting above a sheet that has saved nothing yet — and
                  // a stale success message is worse than none, because it is the thing a
                  // user checks to know whether their work landed.
                  setSaved(null);
                  setSheetOpen(true);
                }}
              >
                {STOCK.addItems}
              </Button>
            ) : null}
            <Button
              variant={lowOnly ? 'primary' : 'secondary'}
              aria-pressed={lowOnly}
              onClick={() => setLowOnly((value) => !value)}
            >
              {STOCK.lowStockOnly}
            </Button>
            <Button
              variant={mrpOnly ? 'primary' : 'secondary'}
              aria-pressed={mrpOnly}
              onClick={() => setMrpOnly((value) => !value)}
            >
              {STOCK.mrpPendingFilter(missingMrpCount)}
            </Button>
            {/* The day's report, alongside the per-product History the table already
                offers — a second question about the same ledger, not a replacement for
                the first. */}
            <Button
              aria-expanded={reportOpen}
              onClick={() => setReportOpen((open) => !open)}
            >
              {STOCK.reportAction}
            </Button>
            {canAdjust ? (
              <Button variant="secondary" onClick={() => setStockCountOpen(true)}>
                {STOCK_COUNT.title}
              </Button>
            ) : null}
            <Button
              onClick={() =>
                void Promise.all([load(), loadNewItems(), loadLocations(rowIdsKey)])
              }
            >
              {COMMON.refresh}
            </Button>
          </header>

          {reportOpen ? (
            <MovementReport
              businessDate={businessDate}
              onClose={() => setReportOpen(false)}
            />
          ) : null}

          <StockCountScreen
            open={stockCountOpen}
            onClose={() => setStockCountOpen(false)}
            onFinalized={() => void load()}
          />

          {imagesFor ? (
            <ProductImagesDialog
              productId={imagesFor.product_id}
              productName={imagesFor.name}
              canEdit={canEditItems}
              online={online}
              onClose={() => setImagesFor(null)}
              onChanged={() => void load(true)}
            />
          ) : null}

          {sheetOpen ? (
            <StockSheet
              onClose={() => setSheetOpen(false)}
              onSaved={(message) => {
                setSheetOpen(false);
                setSaved(message);
                // Reloaded straight away so the new figures — and the low-stock list — are
                // the ones on screen, not the ones from before the delivery. A sheet row
                // can also be a new item's first count, which takes it off that list.
                void Promise.all([load(), loadNewItems()]);
              }}
            />
          ) : null}

          {saved ? (
            <Panel tone="success" title={saved}>
              {STOCK.lowStockRule}
            </Panel>
          ) : null}

          {error ? <Panel tone="danger">{error}</Panel> : null}
          {quickAdjustError ? <Panel tone="danger">{quickAdjustError}</Panel> : null}

          {/* The low-stock section, always visible rather than behind the filter: the owner
          asked for items below their own minimum to be easy to spot. Driven from the same
          rows the table renders, so the two can never disagree. */}
          {rows !== null && !lowOnly ? <LowStockSection rows={rows} /> : null}

          {visible === null ? (
            <Busy label={COMMON.loading} />
          ) : visible.length === 0 ? (
            // An empty list is never a blank screen: it says which of the two reasons it is.
            <Panel tone="info">
              {rows && rows.length === 0
                ? mrpOnly
                  ? STOCK.mrpPendingEmpty
                  : lowOnly
                    ? STOCK.emptyNoLowStock
                    : STOCK.emptyNoStock
                : STOCK.emptyNoMatch}
            </Panel>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-slate-300 bg-white">
              <table className="w-full border-collapse text-base">
                <caption className="sr-only">{STOCK.tableCaption}</caption>
                <thead className="bg-slate-100 text-sm text-slate-700">
                  <tr className="border-b border-slate-300 text-left">
                    <th scope="col" className="px-2 py-2">
                      {STOCK.colItem}
                    </th>
                    {/* Clears the pencil, so the heading sits over the figures. */}
                    <th
                      scope="col"
                      className={`py-2 pl-2 text-right ${canEditItems ? 'pr-10' : 'pr-2'}`}
                    >
                      {STOCK.colPrice}
                    </th>
                    <th
                      scope="col"
                      className={`py-2 pl-2 text-right ${canEditItems ? 'pr-10' : 'pr-2'}`}
                    >
                      {STOCK.colMrp}
                    </th>
                    <th scope="col" className="px-2 py-2 text-right">
                      {STOCK.colMinQty}
                    </th>
                    <th scope="col" className="px-2 py-2 text-center">
                      {STOCK.colQuantity}
                    </th>
                    <th scope="col" className="px-2 py-2 text-left">
                      {STOCK.colLocation}
                    </th>
                    <th scope="col" className="px-2 py-2 text-left">
                      {STOCK.colImages}
                    </th>
                    <th scope="col" className="px-2 py-2 text-right">
                      {COMMON.actions}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((row) => {
                    const quantity = parseMoney(row.quantity);
                    const reorder = row.reorder_level
                      ? parseMoney(row.reorder_level)
                      : null;
                    const price = row.default_selling_price
                      ? formatQuantity(parseMoney(row.default_selling_price))
                      : '';
                    const mrp =
                      row.mrp !== null && row.mrp !== undefined
                        ? formatQuantity(parseMoney(row.mrp))
                        : '';
                    const imageCount = row.image_count ?? 0;
                    return (
                      <tr
                        key={row.product_id}
                        className="border-b border-slate-200 last:border-b-0 hover:bg-slate-50"
                      >
                        <td className="px-2 py-1">
                          <span className="font-medium">{row.name}</span>
                          {isLow(row) ? (
                            // Words, not just a colour (NFR-FE-UX-007).
                            <span className="ml-2 whitespace-nowrap rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900">
                              {STOCK.lowBadge}
                            </span>
                          ) : null}
                          {row.sku ? (
                            <span className="block text-xs text-slate-600">
                              {row.sku}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-2 py-1 text-right tabular-nums">
                          {canEditItems ? (
                            <EditFigure
                              label={STOCK.editPrice(row.name)}
                              value={price}
                              onSave={(typed) => savePrice(row, typed)}
                            >
                              <span>{price || '—'}</span>
                            </EditFigure>
                          ) : (
                            price || '—'
                          )}
                        </td>
                        <td className="px-2 py-1 text-right tabular-nums">
                          {canEditItems ? (
                            <EditFigure
                              label={STOCK.editMrp(row.name)}
                              value={mrp}
                              onSave={(typed) => saveMrp(row, typed)}
                            >
                              {mrp ? (
                                <span data-testid="stock-mrp">{mrp}</span>
                              ) : (
                                <span
                                  data-testid="stock-mrp-pending"
                                  className="inline-block whitespace-nowrap rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-900"
                                >
                                  {STOCK.mrpPending}
                                </span>
                              )}
                            </EditFigure>
                          ) : mrp ? (
                            <span data-testid="stock-mrp">{mrp}</span>
                          ) : (
                            <span
                              data-testid="stock-mrp-pending"
                              className="inline-block whitespace-nowrap rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-900"
                            >
                              {STOCK.mrpPending}
                            </span>
                          )}
                        </td>
                        <td className="px-2 py-1 text-right text-slate-600 tabular-nums">
                          {reorder === null
                            ? STOCK.noReorderLevel
                            : formatQuantity(reorder)}
                        </td>
                        <td className="px-2 py-1 text-center font-medium tabular-nums">
                          {canAdjust ? (
                            <EditFigure
                              label={STOCK.editQuantity(row.name)}
                              value={formatQuantity(quantity)}
                              disabled={quickAdjustingId !== null}
                              onSave={(typed, key) => saveQuantity(row, typed, key)}
                            >
                              <span className="inline-flex items-center rounded border border-slate-300 bg-white">
                                <StepButton
                                  label={STOCK.quickDecrease(row.name)}
                                  disabled={quickAdjustingId !== null || quantity.lte(0)}
                                  onClick={() => void quickAdjust(row, -1)}
                                >
                                  −
                                </StepButton>
                                <span
                                  className="min-w-12 px-1 text-center"
                                  data-testid="stock-quantity"
                                >
                                  {formatQuantity(quantity)}
                                </span>
                                <StepButton
                                  label={STOCK.quickIncrease(row.name)}
                                  disabled={quickAdjustingId !== null}
                                  onClick={() => void quickAdjust(row, 1)}
                                >
                                  +
                                </StepButton>
                              </span>
                            </EditFigure>
                          ) : (
                            formatQuantity(quantity)
                          )}
                        </td>
                        <td className="px-2 py-1 text-left">
                          {(() => {
                            const placements = productLocations[row.product_id];
                            const primary = placements?.[0];
                            if (placements && primary) {
                              return (
                                <span
                                  data-testid="stock-location"
                                  title={placements
                                    .map((p) =>
                                      LOCATIONS.path(
                                        p.godam_name,
                                        p.rack_name,
                                        p.shelf_name,
                                      ),
                                    )
                                    .join(' · ')}
                                  className="inline-block whitespace-nowrap rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs font-medium text-slate-700"
                                >
                                  {placements.length > 1
                                    ? `${primary.code} +${placements.length - 1}`
                                    : primary.code}
                                </span>
                              );
                            }
                            if (checkedLocationIds.has(row.product_id)) {
                              return (
                                <span
                                  data-testid="stock-location-pending"
                                  title={BILLING.locationPendingTitle}
                                  className="inline-block whitespace-nowrap rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-900"
                                >
                                  {BILLING.locationPending}
                                </span>
                              );
                            }
                            return null;
                          })()}
                        </td>
                        <td className="px-2 py-1 text-left">
                          {imageCount === 0 && !canEditItems ? (
                            <span className="text-xs text-slate-500">—</span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setImagesFor(row)}
                              aria-label={
                                imageCount > 0
                                  ? `${canEditItems ? 'Manage' : 'View'} images for ${row.name} (${imageCount})`
                                  : `Add images for ${row.name}`
                              }
                              className="inline-flex min-h-9 items-center gap-1.5 whitespace-nowrap rounded border border-slate-300 bg-white px-2 py-0.5 text-xs font-medium text-[#232852] hover:bg-slate-50"
                            >
                              {imageCount > 0 && row.primary_image_url ? (
                                <img
                                  src={row.primary_image_url}
                                  alt=""
                                  className="h-5 w-5 rounded object-cover"
                                />
                              ) : null}
                              <span>
                                {imageCount > 0 ? `${imageCount} img` : 'Add images'}
                              </span>
                            </button>
                          )}
                        </td>
                        <td className="px-2 py-1">
                          <div className="flex justify-end gap-1">
                            <Button
                              variant="quiet"
                              className="min-h-10! px-2! text-sm!"
                              onClick={() => setSelected(row)}
                            >
                              {STOCK.viewHistory}
                            </Button>
                            {canAdjust ? (
                              <Button
                                variant="quiet"
                                className="min-h-10! px-2! text-sm!"
                                onClick={() => setAdjusting(row)}
                              >
                                {STOCK.adjust}
                              </Button>
                            ) : null}
                            {canEditItems ? (
                              <Button
                                variant="danger"
                                className="min-h-10! px-2! text-sm!"
                                aria-label={DELETED_ITEMS.deleteLabel(row.name)}
                                onClick={() => void changeItem('deleted', row)}
                              >
                                {DELETED_ITEMS.delete}
                              </Button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {selected ? (
            <MovementHistory product={selected} onClose={() => setSelected(null)} />
          ) : null}

          {adjusting ? (
            <AdjustDialog
              product={adjusting}
              onClose={() => setAdjusting(null)}
              onDone={() => {
                setAdjusting(null);
                void load();
              }}
            />
          ) : null}
        </>
      )}
    </section>
  );
}

/** One end of the `[ − ] qty [ + ]` control. */
function StepButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="h-10 w-10 text-lg leading-none text-[#232852] hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#232852] disabled:cursor-not-allowed disabled:text-slate-400"
    >
      {children}
    </button>
  );
}

// --- the views ----------------------------------------------------------------

/**
 * `All items` / `New items` / `Deleted items`.
 *
 * A real tab strip rather than buttons: `role="tablist"` with `aria-selected` is
 * what tells a screen reader these are views of one screen and which is showing.
 * The labels carry the state too, so it is never conveyed by the underline alone
 * (`CLAUDE.md §10`).
 */
export type StockView = 'items' | 'new' | 'deleted';

function StockTabs({
  view,
  newCount,
  deletedCount,
  onChange,
}: {
  view: StockView;
  /** Shown on the tab, so work waiting there is visible without opening it. */
  newCount: number;
  /** `null` hides the tab: this person can neither delete nor restore. */
  deletedCount: number | null;
  onChange: (next: StockView) => void;
}) {
  const tabs = [
    { key: 'items' as const, label: LOCATIONS.tabAllItems },
    {
      key: 'new' as const,
      label:
        newCount > 0 ? `${LOCATIONS.tabNewItems} (${newCount})` : LOCATIONS.tabNewItems,
    },
    ...(deletedCount === null
      ? []
      : [
          {
            key: 'deleted' as const,
            label:
              deletedCount > 0
                ? `${LOCATIONS.tabDeleted} (${deletedCount})`
                : LOCATIONS.tabDeleted,
          },
        ]),
  ];
  return (
    <div
      role="tablist"
      aria-label={STOCK.title}
      className="flex flex-wrap gap-1 border-b border-slate-300"
    >
      {tabs.map((tab) => {
        const selected = view === tab.key;
        return (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onChange(tab.key)}
            className={`-mb-px min-h-11 rounded-t border-b-2 px-4 py-2 text-base font-medium ${
              selected
                ? 'border-[#232852] text-[#232852]'
                : 'border-transparent text-slate-600 hover:text-[#232852]'
            }`}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

// --- low stock ----------------------------------------------------------------

/**
 * Items below their own minimum, listed where they cannot be missed.
 *
 * Derived from the rows already on screen rather than fetched separately, so the section,
 * the badges in the table and the "only what is running low" filter cannot disagree about
 * the same item — and so the list updates the instant a delivery is saved without a
 * second request.
 *
 * Each line carries both figures, because "running low" without the numbers tells a
 * shopkeeper to go and look them up.
 */
function LowStockSection({ rows }: { rows: readonly StockBalance[] }) {
  const low = rows.filter(isLow);
  if (low.length === 0) {
    return (
      <p className="text-sm text-slate-600">
        {STOCK.lowStockEmpty} {STOCK.lowStockRule}
      </p>
    );
  }
  return (
    <section className="rounded border border-amber-500 bg-amber-50 p-3">
      <h3 className="text-base font-semibold text-amber-900">
        {STOCK.lowStockHeading} ({low.length})
      </h3>
      {/* Named, so the list is addressable in its own right — by assistive technology,
          and by a test that needs to ask "is *this* item short?" without matching the
          same name in the table below. */}
      <ul
        aria-label={STOCK.lowStockListLabel}
        className="mt-1 flex flex-wrap gap-x-6 gap-y-1 text-sm text-amber-900"
      >
        {low.map((row) => (
          <li key={row.product_id}>
            <span className="font-medium">{row.name}</span>{' '}
            <span className="text-xs">
              {STOCK.lowStockLine(
                formatQuantity(parseMoney(row.quantity)),
                formatQuantity(parseMoney(row.reorder_level ?? '0')),
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// --- movement history ---------------------------------------------------------

function MovementHistory({
  product,
  onClose,
}: {
  product: StockBalance;
  onClose: () => void;
}) {
  const [movements, setMovements] = useState<StockMovement[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        // Oldest first, so the running balance reads downwards: each row's "In stock
        // after" follows from the one above it, which is how a shopkeeper checks a
        // figure. Every movement is here — the opening figure, each delivery, each
        // correction, each sale and each reversal of a cancelled bill — read from the
        // ledger's own `balance_after` and never reconstructed from today's total.
        const response = await inventory.movements({
          product_id: product.product_id,
          oldest_first: true,
        });
        if (!cancelled) setMovements(response.items);
      } catch (caught) {
        if (!cancelled) {
          setMovements([]);
          setError(
            caught instanceof ApiError
              ? describeError(caught.code).message
              : ERRORS.unexpected,
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [product.product_id]);

  return (
    <Dialog
      open
      title={`${STOCK.historyTitle} — ${product.name}`}
      onDismiss={onClose}
      actions={<Button onClick={onClose}>{COMMON.close}</Button>}
    >
      {error ? <Panel tone="danger">{error}</Panel> : null}
      {movements === null ? (
        <Busy label={COMMON.loading} />
      ) : movements.length === 0 ? (
        <p>{STOCK.emptyNoMovements}</p>
      ) : (
        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">{STOCK.historyCaption}</caption>
          <thead>
            <tr className="border-b border-slate-300 text-left">
              <th scope="col" className="py-1">
                {STOCK.colWhen}
              </th>
              <th scope="col" className="py-1">
                {STOCK.colWhy}
              </th>
              <th scope="col" className="py-1">
                {STOCK.colReference}
              </th>
              <th scope="col" className="py-1 text-right">
                {STOCK.colChange}
              </th>
              <th scope="col" className="py-1 text-right">
                {STOCK.colAfter}
              </th>
            </tr>
          </thead>
          <tbody>
            {movements.map((movement) => {
              const delta = parseMoney(movement.quantity_delta);
              return (
                <tr key={movement.id} className="border-b border-slate-100">
                  <td className="py-1">
                    {new Date(movement.created_at).toLocaleString()}
                  </td>
                  <td className="py-1">
                    {movementLabel(movement)}
                    {movement.oversell_override ? (
                      <span className="ml-1 text-xs text-amber-900">
                        {STOCK.wasOversold}
                      </span>
                    ) : null}
                    {movement.override_reason ? (
                      <div className="text-xs text-slate-500">
                        {movement.override_reason}
                      </div>
                    ) : null}
                  </td>
                  <td className="py-1 text-slate-600">
                    {/* The bill this came from, when there is one to look up. A delivery
                        sheet, a correction and the opening figure have no document, and
                        show a dash rather than an invented placeholder. */}
                    {movement.reference ?? STOCK.noReference}
                  </td>
                  <td className="py-1 text-right tabular-nums">
                    {/* The sign is the information. `+` is added explicitly because a
                        bare number reads as a quantity, not as a change. */}
                    {delta.isNegative() ? '' : '+'}
                    {formatQuantity(delta)}
                  </td>
                  <td className="py-1 text-right text-slate-600">
                    {formatQuantity(parseMoney(movement.balance_after))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Dialog>
  );
}

// --- adjustment ---------------------------------------------------------------

function AdjustDialog({
  product,
  onClose,
  onDone,
}: {
  product: StockBalance;
  onClose: () => void;
  onDone: () => void;
}) {
  const [reasonCode, setReasonCode] = useState<string>(REASONS[0].code);
  const [amount, setAmount] = useState('');
  const [reasonText, setReasonText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const current = parseMoney(product.quantity);
  const parsed = amount.trim() === '' ? null : tryParseMoney(amount);
  const increases = reasonCode === 'adjustment_increase';
  const resulting =
    parsed === null ? null : increases ? current.plus(parsed) : current.minus(parsed);

  // Refusals, each with its own message. A disabled button with no explanation is the
  // thing this avoids.
  const problem =
    parsed === null
      ? null
      : parsed.lte(0)
        ? STOCK.amountMustBePositive
        : reasonText.trim().length < 3
          ? STOCK.reasonRequired
          : resulting !== null && resulting.isNegative()
            ? STOCK.wouldGoNegative
            : null;

  async function submit(): Promise<void> {
    if (parsed === null || problem) return;
    setBusy(true);
    setError(null);
    try {
      await inventory.adjust(
        {
          product_id: product.product_id,
          // The server takes a **signed** delta; the sign comes from the chosen reason,
          // so the two can never disagree.
          quantity_delta: increases ? parsed.toString() : parsed.negated().toString(),
          reason_code: reasonCode,
          reason_text: reasonText.trim(),
        },
        // Persisted-key discipline is not needed here: an adjustment is not a sale and
        // the server's key requirement already makes a retry safe.
        uuidv7(),
      );
      onDone();
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? describeError(caught.code).message
          : ERRORS.unexpected,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      title={`${STOCK.adjustTitle} — ${product.name}`}
      {...(busy ? {} : { onDismiss: onClose })}
      actions={
        <>
          <Button onClick={onClose} disabled={busy}>
            {COMMON.cancel}
          </Button>
          <Button
            variant="primary"
            busy={busy}
            disabled={parsed === null || problem !== null}
            onClick={() => void submit()}
          >
            {STOCK.recordAdjustment}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-sm">
          {STOCK.currentQuantity}: <strong>{formatQuantity(current)}</strong>
        </p>

        <fieldset className="flex flex-col gap-1">
          <legend className="text-sm font-medium text-slate-700">
            {STOCK.whatHappened}
          </legend>
          {REASONS.map((reason) => (
            <label key={reason.code} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="reason-code"
                value={reason.code}
                checked={reasonCode === reason.code}
                onChange={() => setReasonCode(reason.code)}
                className="h-4 w-4"
              />
              {reason.label}
            </label>
          ))}
        </fieldset>

        <Field
          label={STOCK.howMany}
          value={amount}
          inputMode="decimal"
          onChange={(event) => setAmount(event.target.value)}
          hint={STOCK.howManyHint}
        />

        <Field
          label={STOCK.why}
          value={reasonText}
          onChange={(event) => setReasonText(event.target.value)}
          hint={STOCK.whyHint}
        />

        {resulting !== null && !problem ? (
          // Shown before committing, because "decrease by 3" and "set to 3" are easy to
          // confuse and only one of them is on offer.
          <p className="text-sm">
            {STOCK.afterThis}: <strong>{formatQuantity(resulting)}</strong>
          </p>
        ) : null}

        {problem ? <Panel tone="warning">{problem}</Panel> : null}
        {error ? <Panel tone="danger">{error}</Panel> : null}
      </div>
    </Dialog>
  );
}
