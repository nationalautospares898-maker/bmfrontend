/**
 * What is on one shelf, and how an item gets put there or taken off.
 *
 * ## The one thing this screen must not imply
 *
 * The quantity beside each item is the shop's **whole** stock of that item, read from
 * the same ledger the Stock list reads. It is not a count of what is on this shelf —
 * this system records where a part is kept and nothing about how many are in a
 * particular place (owner decision, 2026-12-17).
 *
 * That is easy to misread, so it is said twice: once as a column note, and once per row
 * when an item is kept on more than one shelf. "Taking an item off a shelf" is similarly
 * spelled out in its confirmation — `Remove` sitting beside a stock figure reads as
 * destructive, and this one changes no stock at all.
 *
 * ## Filtering
 *
 * Client-side, over the (capped) 200 rows the server sends, using the **same
 * normalisation as the billing search** — so `tt407` finds `TT-407-BS` here exactly as
 * it does at the counter. A cashier should not have to learn that this box behaves
 * differently from the other two.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';

import { catalog, locations, productImages } from '@/api/endpoints';
import { ApiError, describeError } from '@/api/errors';
import type { PlacedProduct, StorageLocation } from '@/api/types';
import { Busy, Button, Dialog, Field, Panel } from '@/components/primitives';
import * as catalogCache from '@/db/catalogCache';
import { ProductSearch, type SearchHit } from '@/features/billing/ProductSearch';
import { uuidv7 } from '@/lib/ids';
import { formatQuantity, parseMoney, tryParseMoney } from '@/lib/money';
import { normalizeName, normalizeSku } from '@/lib/normalize';
import { COMMON, ERRORS, LOCATIONS, STOCK } from '@/lib/strings';
import { showToast } from '@/lib/toast';
import { EditFigure } from '../EditFigure';
import { isLow } from '../lowStock';
import { ProductImagesDialog } from '../ProductImagesDialog';

export interface ShelfPanelProps {
  shelf: StorageLocation;
  /** Optional display label (e.g. `A3` when parent rack is renamed to `A`). */
  shelfLabel?: string;
  /** The names above this shelf, so it can be titled the way it is walked to. */
  rackName: string;
  godamName: string;
  /** Authoritative compact code using the renamed rack name (e.g. `G1A3`). */
  shelfCode?: string;
  /** `catalog.write` — without it the panel is read-only. */
  canEdit: boolean;
  /** `catalog.write` and `inventory.adjust` — lets the shelf dialog create a brand-new item. */
  canCreateItem?: boolean;
  online: boolean;
  /** Re-reads the tree, whose counts change when an item is placed or removed. */
  onChanged: () => void;
  /** Opens the shelf picker to move a placed item to another shelf. */
  onMove?: ((product: PlacedProduct) => void) | undefined;
}

export function ShelfPanel({
  shelf,
  shelfLabel,
  rackName,
  godamName,
  shelfCode,
  canEdit,
  canCreateItem = false,
  online,
  onChanged,
  onMove,
}: ShelfPanelProps) {
  const [rows, setRows] = useState<PlacedProduct[] | null>(null);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [creatingFromSearch, setCreatingFromSearch] = useState<string | null>(null);
  const [removing, setRemoving] = useState<PlacedProduct | null>(null);
  const [imagesFor, setImagesFor] = useState<PlacedProduct | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setRows(null);
    setError(null);
    try {
      const response = await locations.items(shelf.id);
      setRows(response.items);
    } catch (caught) {
      setRows([]);
      setError(
        caught instanceof ApiError
          ? describeError(caught.code).message
          : ERRORS.unexpected,
      );
    }
  }, [shelf.id]);

  useEffect(() => {
    // The filter belongs to the shelf that was open, not to the next one: carrying
    // `tt407` across to another shelf would show an empty shelf that is not empty.
    setFilter('');
    setNotice(null);
    void load();
  }, [load]);

  const visible = useMemo(() => {
    if (!rows) return null;
    const sku = normalizeSku(filter);
    const name = normalizeName(filter);
    if (!sku && !name) return rows;
    return rows.filter(
      (row) =>
        normalizeName(row.name).includes(name) ||
        // The **part code field**, not the name normalised as though it were one. The
        // Stock list's own filter matches `normalizeSku(row.name)`, which can only ever
        // match a code that happens to be written inside the item's name — so `tt407`
        // finds nothing there for a part called `Tie Rod End Bolero` carrying
        // `TT-407-BS`. The label on this box promises "part code or name"; this is what
        // makes that true. The older filter is left as it is: changing the counter's
        // search behaviour is not part of this screen.
        // `?? ''` covers both `null` (no part code) and an absent field; neither
        // can match a non-empty query, and both must stop short of a crash.
        normalizeSku(row.sku ?? '').includes(sku),
    );
  }, [rows, filter]);

  async function place(hit: SearchHit): Promise<void> {
    setError(null);
    try {
      await locations.place(shelf.id, hit.productId);
      setAdding(false);
      setNotice(LOCATIONS.placed(hit.name));
      await load();
      onChanged();
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? describeError(caught.code).message
          : ERRORS.unexpected,
      );
    }
  }

  async function unplace(row: PlacedProduct): Promise<void> {
    setError(null);
    try {
      await locations.unplace(shelf.id, row.product_id);
      setRemoving(null);
      setNotice(LOCATIONS.itemRemoved);
      await load();
      onChanged();
    } catch (caught) {
      setRemoving(null);
      setError(
        caught instanceof ApiError
          ? describeError(caught.code).message
          : ERRORS.unexpected,
      );
    }
  }

  async function saveMrp(row: PlacedProduct, typed: string): Promise<string | null> {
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
      showToast(STOCK.editMrpSaved(row.name, formatQuantity(parsed)));
      return null;
    } catch (caught) {
      return caught instanceof ApiError
        ? describeError(caught.code).message
        : ERRORS.unexpected;
    }
  }

  return (
    <section className="flex flex-col gap-3 rounded border border-slate-300 bg-white p-3">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-base font-semibold text-[#232852]">
            <span>{LOCATIONS.shelfItemsTitle(shelfLabel ?? shelf.name)}</span>
            {shelfCode ? (
              <span
                data-testid="shelf-location-code"
                className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs font-medium text-slate-700"
              >
                {shelfCode}
              </span>
            ) : null}
          </h3>
          <p className="text-xs text-slate-600">
            {LOCATIONS.path(godamName, rackName, shelfLabel ?? shelf.name)}
          </p>
          {shelf.note ? (
            <p className="mt-1 text-sm text-slate-700">{shelf.note}</p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <Field
            label={LOCATIONS.filterLabel}
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            hint={LOCATIONS.filterHint}
            className="w-56"
          />
          {canEdit ? (
            <Button variant="primary" onClick={() => setAdding(true)}>
              {LOCATIONS.addItem}
            </Button>
          ) : null}
          <Button onClick={() => void load()}>{COMMON.refresh}</Button>
        </div>
      </header>

      {error ? <Panel tone="danger">{error}</Panel> : null}
      {notice ? <Panel tone="success">{notice}</Panel> : null}

      {visible === null ? (
        <Busy label={COMMON.loading} />
      ) : visible.length === 0 ? (
        // Two different empties, said differently: a shelf with nothing on it, and a
        // shelf whose contents do not match what was typed.
        <Panel tone="info">
          {rows && rows.length === 0 ? LOCATIONS.noItems : LOCATIONS.filterNoMatch}
        </Panel>
      ) : (
        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">
            {LOCATIONS.shelfItemsTitle(shelfLabel ?? shelf.name)}
          </caption>
          <thead>
            <tr className="border-b border-slate-300 text-left">
              <th scope="col" className="py-2 pr-3">
                {LOCATIONS.colItem}
              </th>
              <th scope="col" className="px-3 py-2 text-right">
                {STOCK.colMrp}
              </th>
              <th scope="col" className="px-3 py-2 text-left">
                {STOCK.colImages}
              </th>
              <th scope="col" className="px-3 py-2 text-right">
                {LOCATIONS.colInStock}
                {/* The disclaimer rides in the header, where it is read once rather
                    than repeated down every row. */}
                <span className="block text-xs font-normal text-slate-500">
                  {LOCATIONS.stockIsShopWide}
                </span>
              </th>
              {canEdit ? (
                <th scope="col" className="py-2 pl-3">
                  {COMMON.actions}
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => {
              const quantity = parseMoney(row.stock_quantity);
              const mrp =
                row.mrp !== null && row.mrp !== undefined
                  ? formatQuantity(parseMoney(row.mrp))
                  : '';
              const imageCount = row.image_count ?? 0;
              return (
                <tr key={row.product_id} className="border-b border-slate-100">
                  <td className="py-2 pr-3">
                    {row.name}
                    {row.sku ? (
                      <span className="ml-2 text-xs text-slate-500">{row.sku}</span>
                    ) : null}
                    {row.placement_count > 1 ? (
                      // Said per row, because "in stock 12" on two shelves otherwise
                      // reads as 24 in the shop.
                      <span className="ml-2 text-xs text-slate-600">
                        {LOCATIONS.alsoKeptElsewhere(row.placement_count)}
                      </span>
                    ) : null}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {canEdit ? (
                      <EditFigure
                        label={STOCK.editMrp(row.name)}
                        value={mrp}
                        onSave={(typed) => saveMrp(row, typed)}
                      >
                        {mrp ? (
                          <span data-testid="shelf-item-mrp">{mrp}</span>
                        ) : (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-900">
                            {STOCK.mrpPending}
                          </span>
                        )}
                      </EditFigure>
                    ) : mrp ? (
                      <span data-testid="shelf-item-mrp">{mrp}</span>
                    ) : (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-900">
                        {STOCK.mrpPending}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-left">
                    {imageCount === 0 && !canEdit ? (
                      <span className="text-xs text-slate-500">—</span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setImagesFor(row)}
                        aria-label={
                          imageCount > 0
                            ? `${canEdit ? 'Manage' : 'View'} images for ${row.name} (${imageCount})`
                            : `Add images for ${row.name}`
                        }
                        className="inline-flex min-h-8 items-center gap-1 whitespace-nowrap rounded border border-slate-300 bg-white px-2 py-0.5 text-xs font-medium text-[#232852] hover:bg-slate-50"
                      >
                        {imageCount > 0 && row.primary_image_url ? (
                          <img
                            src={row.primary_image_url}
                            alt=""
                            className="h-4 w-4 rounded object-cover"
                          />
                        ) : null}
                        <span>{imageCount > 0 ? `${imageCount} img` : 'Add images'}</span>
                      </button>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right font-medium tabular-nums">
                    {formatQuantity(quantity)}
                    {isLow({
                      quantity: row.stock_quantity,
                      reorder_level: row.reorder_level,
                    }) ? (
                      // Words, not just a colour (NFR-FE-UX-007), and the Stock list's
                      // own badge from the one shared rule — the two screens must not
                      // be able to disagree about the same part.
                      <span className="ml-2 rounded bg-amber-100 px-1 text-xs text-amber-900">
                        {STOCK.lowBadge}
                      </span>
                    ) : null}
                  </td>
                  {canEdit ? (
                    <td className="py-2 pl-3">
                      <div className="flex flex-wrap gap-1">
                        {onMove ? (
                          <Button
                            variant="quiet"
                            aria-label={LOCATIONS.moveItemLabel(row.name)}
                            onClick={() => onMove(row)}
                          >
                            {LOCATIONS.moveItem}
                          </Button>
                        ) : null}
                        <Button variant="quiet" onClick={() => setRemoving(row)}>
                          {LOCATIONS.removeItem(row.name)}
                        </Button>
                      </div>
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      {adding ? (
        <Dialog
          open
          title={
            creatingFromSearch !== null
              ? LOCATIONS.createItemTitle
              : LOCATIONS.addItemTitle
          }
          onDismiss={() => {
            setAdding(false);
            setCreatingFromSearch(null);
          }}
          actions={
            creatingFromSearch !== null ? null : (
              <Button
                onClick={() => {
                  setAdding(false);
                  setCreatingFromSearch(null);
                }}
              >
                {COMMON.cancel}
              </Button>
            )
          }
        >
          {creatingFromSearch !== null ? (
            <CreateShelfItemForm
              shelfId={shelf.id}
              shelfLabel={shelfLabel ?? shelf.name}
              initialName={creatingFromSearch}
              online={online}
              onBack={() => setCreatingFromSearch(null)}
              onCancel={() => {
                setAdding(false);
                setCreatingFromSearch(null);
              }}
              onCreated={async (createdName, quantity, failedImages) => {
                setAdding(false);
                setCreatingFromSearch(null);
                setNotice(
                  failedImages > 0
                    ? LOCATIONS.createItemImageUploadWarning(createdName, failedImages)
                    : LOCATIONS.createItemSuccess(
                        createdName,
                        formatQuantity(parseMoney(quantity)),
                        shelfLabel ?? shelf.name,
                      ),
                );
                if (online) {
                  void catalogCache.refresh().catch(() => {
                    // Best-effort offline cache update.
                  });
                }
                await load();
                onChanged();
              }}
            />
          ) : (
            <div className="flex flex-col gap-2">
              <p className="text-sm text-slate-700">{LOCATIONS.addItemHint}</p>
              <ProductSearch
                online={online}
                onPick={(hit) => void place(hit)}
                footer={({ query }) =>
                  canCreateItem && query.length > 0 ? (
                    <div className="mt-1 border-t border-slate-200 pt-2">
                      <Button
                        variant="secondary"
                        disabled={!online}
                        onClick={() => setCreatingFromSearch(query)}
                      >
                        {LOCATIONS.notFoundAddNew}
                      </Button>
                    </div>
                  ) : null
                }
              />
            </div>
          )}
        </Dialog>
      ) : null}

      {removing ? (
        <Dialog
          open
          title={LOCATIONS.removeItemTitle}
          onDismiss={() => setRemoving(null)}
          actions={
            <>
              <Button onClick={() => setRemoving(null)}>{COMMON.cancel}</Button>
              <Button variant="danger" onClick={() => void unplace(removing)}>
                {LOCATIONS.removeItemConfirm}
              </Button>
            </>
          }
        >
          {/* Said outright. The button sits beside a stock figure and the action does
              not touch it. */}
          <p className="text-sm">{LOCATIONS.removeItemExplainer}</p>
          <p className="mt-2 text-sm font-medium">{removing.name}</p>
        </Dialog>
      ) : null}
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
    </section>
  );
}

// --- create brand-new product directly from a shelf ---------------------------

const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

function parseWholeNonNegative(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === '' || !/^\d+$/.test(trimmed)) return null;
  const parsed = tryParseMoney(trimmed);
  if (!parsed || parsed.lt(0) || !parsed.isInteger()) return null;
  return parsed.toFixed(0);
}

function CreateShelfItemForm({
  shelfId,
  shelfLabel,
  initialName,
  online,
  onBack,
  onCancel,
  onCreated,
}: {
  shelfId: string;
  shelfLabel: string;
  initialName: string;
  online: boolean;
  onBack: () => void;
  onCancel: () => void;
  onCreated: (name: string, quantity: string, failedImages: number) => Promise<void>;
}) {
  const [name, setName] = useState(initialName);
  const [price, setPrice] = useState('');
  const [mrp, setMrp] = useState('');
  const [initialQty, setInitialQty] = useState('');
  const [minQty, setMinQty] = useState('');
  const [unitCode, setUnitCode] = useState('PCS');
  const [units, setUnits] = useState<
    Array<{ code: string; name: string; allows_fraction: boolean }>
  >([{ code: 'PCS', name: 'Pieces', allows_fraction: false }]);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attemptKey, setAttemptKey] = useState(() => uuidv7());

  useEffect(() => {
    if (!online) return;
    let dropped = false;
    void (async () => {
      try {
        const list = await catalog.units();
        if (dropped || list.length === 0) return;
        setUnits(list);
        const pcs = list.find((u) => u.code.toUpperCase() === 'PCS');
        setUnitCode(pcs ? pcs.code : list[0]!.code);
      } catch {
        // Keep the safe PCS fallback; the server validates/ensures defaults on submit.
      }
    })();
    return () => {
      dropped = true;
    };
  }, [online]);

  function rotateKey(): void {
    setAttemptKey(uuidv7());
    setError(null);
  }

  function handleSelectImages(fileList: FileList | null): void {
    if (!fileList || fileList.length === 0) return;
    setError(null);
    const incoming = Array.from(fileList);
    for (const file of incoming) {
      if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
        setError('Only JPEG, PNG and WebP images are supported.');
        return;
      }
      if (file.size === 0 || file.size > MAX_IMAGE_BYTES) {
        setError('Each image must be non-empty and 5 MB or smaller.');
        return;
      }
    }
    setSelectedFiles((prev) => [...prev, ...incoming]);
  }

  async function submit(): Promise<void> {
    if (busy) return;
    const cleanName = name.trim();
    if (!cleanName) {
      setError(LOCATIONS.createItemNeedName);
      return;
    }
    const parsedPrice = tryParseMoney(price);
    if (!parsedPrice || !parsedPrice.gt(0) || parsedPrice.decimalPlaces() > 2) {
      setError(LOCATIONS.createItemNeedPrice);
      return;
    }
    const cleanMrp = mrp.trim();
    let parsedMrp: string | null = null;
    if (cleanMrp !== '') {
      const m = tryParseMoney(cleanMrp);
      if (!m || m.lt(0) || m.decimalPlaces() > 2) {
        setError(LOCATIONS.createItemNeedMrp);
        return;
      }
      parsedMrp = m.toString();
    }
    const parsedQty = parseWholeNonNegative(initialQty);
    if (parsedQty === null) {
      setError(LOCATIONS.createItemNeedQty);
      return;
    }
    const parsedMin = parseWholeNonNegative(minQty);
    if (parsedMin === null) {
      setError(LOCATIONS.createItemNeedMinQty);
      return;
    }

    setBusy(true);
    setError(null);
    setUploadStatus(null);
    try {
      const created = await locations.createItem(
        shelfId,
        {
          name: cleanName,
          default_selling_price: parsedPrice.toString(),
          mrp: parsedMrp,
          initial_quantity: parsedQty,
          reorder_level: parsedMin,
          unit_code: unitCode,
        },
        attemptKey,
      );

      let failedImages = 0;
      if (selectedFiles.length > 0 && online) {
        for (let i = 0; i < selectedFiles.length; i += 1) {
          const file = selectedFiles[i]!;
          setUploadStatus(
            `Uploading image ${i + 1} of ${selectedFiles.length} (${file.name})…`,
          );
          try {
            await productImages.upload(created.product_id, file);
          } catch {
            failedImages += 1;
          }
        }
      }
      await onCreated(created.name, created.stock_quantity, failedImages);
    } catch (caught) {
      if (caught instanceof ApiError) {
        const fields = (caught.details as { fields?: Record<string, string> })?.fields;
        const firstField = fields ? Object.values(fields)[0] : undefined;
        setError(firstField ?? describeError(caught.code).message);
      } else {
        setError(ERRORS.unexpected);
      }
    } finally {
      setBusy(false);
      setUploadStatus(null);
    }
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <p className="text-sm text-slate-700">
        {LOCATIONS.createItemExplainer} ({shelfLabel})
      </p>

      <Field
        label={LOCATIONS.createItemName}
        value={name}
        required
        onChange={(event) => {
          rotateKey();
          setName(event.target.value);
        }}
      />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field
          label={LOCATIONS.createItemPrice}
          inputMode="decimal"
          value={price}
          required
          onChange={(event) => {
            rotateKey();
            setPrice(event.target.value);
          }}
        />
        <Field
          label={LOCATIONS.createItemMrp}
          hint={LOCATIONS.createItemMrpHint}
          inputMode="decimal"
          value={mrp}
          onChange={(event) => {
            rotateKey();
            setMrp(event.target.value);
          }}
        />
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field
          label={LOCATIONS.createItemQty}
          hint={LOCATIONS.createItemQtyHint}
          inputMode="numeric"
          value={initialQty}
          required
          onChange={(event) => {
            rotateKey();
            setInitialQty(event.target.value);
          }}
        />
        <Field
          label={LOCATIONS.createItemMinQty}
          hint={LOCATIONS.createItemMinQtyHint}
          inputMode="numeric"
          value={minQty}
          required
          onChange={(event) => {
            rotateKey();
            setMinQty(event.target.value);
          }}
        />
      </div>

      <label className="flex flex-col gap-1 text-sm sm:max-w-[calc(50%-0.375rem)]">
        <span className="font-medium text-slate-700">{LOCATIONS.createItemUnit}</span>
        <select
          value={unitCode}
          onChange={(event) => {
            rotateKey();
            setUnitCode(event.target.value);
          }}
          className="min-h-11 rounded border border-slate-300 bg-white px-2"
        >
          {units.map((u) => (
            <option key={u.code} value={u.code}>
              {u.code} — {u.name}
            </option>
          ))}
        </select>
      </label>

      <div className="flex flex-col gap-1 text-sm">
        <label className="font-medium text-slate-700">
          {LOCATIONS.createItemImages}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            disabled={busy || !online}
            onChange={(event) => {
              handleSelectImages(event.target.files);
              event.target.value = '';
            }}
            className="mt-1 block w-full rounded border border-slate-300 bg-white px-2 py-2 text-sm file:mr-3 file:rounded file:border-0 file:bg-slate-100 file:px-3 file:py-1 file:text-sm file:font-medium file:text-[#232852]"
          />
        </label>
        <p className="text-xs text-slate-500">{LOCATIONS.createItemImagesHint}</p>
        {selectedFiles.length > 0 ? (
          <ul className="mt-1 flex flex-col gap-1">
            {selectedFiles.map((file, idx) => (
              <li
                key={`${file.name}-${idx}`}
                className="flex items-center justify-between rounded border border-slate-200 bg-slate-50 px-2 py-1 text-xs"
              >
                <span className="truncate">{file.name}</span>
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`Remove ${file.name}`}
                  onClick={() =>
                    setSelectedFiles((prev) => prev.filter((_, i) => i !== idx))
                  }
                  className="ml-2 font-medium text-red-700 hover:underline"
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      {uploadStatus ? <Panel tone="info">{uploadStatus}</Panel> : null}
      {error ? <Panel tone="danger">{error}</Panel> : null}

      <div className="flex flex-wrap justify-end gap-2 pt-2">
        <Button type="button" variant="quiet" disabled={busy} onClick={onBack}>
          Back to search
        </Button>
        <Button type="button" disabled={busy} onClick={onCancel}>
          {COMMON.cancel}
        </Button>
        <Button type="submit" variant="primary" busy={busy} disabled={!online}>
          {LOCATIONS.createItemSubmit}
        </Button>
      </div>
    </form>
  );
}
