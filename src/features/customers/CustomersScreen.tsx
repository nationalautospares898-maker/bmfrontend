/**
 * Customer management (M25).
 *
 * The rule that shapes this screen: **what a customer owes is derived, never typed**
 * (ADR-022, FR-CREDIT-003). `amount_paid` and `payment_status` are recomputed from
 * allocations on the server, so there is no editable balance field here, no "mark as
 * paid" control, and no place a figure can be corrected by hand. The screen says so in
 * words, because a shopkeeper who cannot find the field needs to know it is absent on
 * purpose rather than missing.
 *
 * Recording a payment is not an exception to that rule: `RecordPayment` below writes
 * a payment event and the server recomputes the balance from its allocations. Nothing
 * on this screen ever sets a balance directly.
 *
 * Everything editable is identity — name, phone, address, credit limit, terms.
 * Everything financial is read from the server and rendered verbatim: the client sums
 * nothing (FR-RPT-030). What is owed comes from the directory row itself, which carries
 * an outstanding summary per customer (FR-CUST-012); the unpaid-bill count comes from
 * `/credit/customers`; the payment history comes from `/payments`. Where a figure
 * cannot be read it is shown as a dash and explained — never as `0.00`, which a
 * shopkeeper reads as "square with us" and stops chasing.
 *
 * Duplicate handling follows FR-CUST-004: the server **surfaces candidates and never
 * merges**, so a suspected duplicate is shown as a warning beside a save that still
 * works. Blocking the save would strand a real second customer who shares a phone with
 * a relative.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import { credit, customers as customersApi } from '@/api/endpoints';
import { ApiError, describeError } from '@/api/errors';
import type {
  CustomerDeleteStatus,
  DirectoryCustomer,
  PaymentHistoryEntry,
} from '@/api/types';
import { Busy, Button, Dialog, Field, Panel } from '@/components/primitives';
import { uuidv7 } from '@/lib/ids';
import { formatForScreen, tryParseMoney, ZERO } from '@/lib/money';
import { COMMON, CUSTOMERS, ERRORS } from '@/lib/strings';

export interface CustomersScreenProps {
  /** `customers.write`. Without it the screen is read-only. */
  canEdit: boolean;
  /**
   * `credit.payment.record`. Deliberately separate from `canEdit`: editing a customer's
   * details and taking money off what they owe are different authorities, and a shop
   * may well let someone do the first but not the second.
   */
  canRecordPayment?: boolean;
}

/**
 * One row: a customer from the directory, with what they owe taken from that same
 * directory row (FR-CUST-012) and their unpaid-bill count merged in from the credit
 * aggregates.
 *
 * Two sources on purpose. The screen used to read **only** `GET /credit/customers`,
 * which inner-joins credit invoices — it answers "who owes us money" and is, by the
 * specification's own words, the top of the Credit Bills view. So a customer with no
 * credit invoice was invisible here and could not be found by typing their name either,
 * and one created through `Add a customer` appeared to vanish. `GET /customers` is the
 * directory; the credit figures are merged on top so no column was lost in the fix.
 *
 * Every figure here is **nullable, and `null` means "not known" — never "nothing
 * owed"**. That distinction is the point of the type. The screen used to fall back to a
 * literal `0.00` for any customer the credit response did not mention, which is only
 * true if that response covered every credit customer in the shop; when it did not, the
 * fallback stated a debt of zero against someone who owed thousands (see `fetchPage`).
 */
interface CustomerRow {
  customer: DirectoryCustomer;
  outstanding: string | null;
  open_invoice_count: number | null;
  oldest_due_date: string | null;
}

/**
 * What absence from a **complete** credit list means: the customer holds no open credit
 * invoice, so there is genuinely nothing to owe and no bill to count. Only ever applied
 * when the response is known not to have been cut off.
 */
const NOTHING_OWED = { outstanding: '0.00', open_invoice_count: 0 } as const;

/**
 * The most rows `GET /credit/customers` can return, and therefore a ceiling rather than
 * a preference: the route declares `limit: Query(ge=1, le=200)`, the service clamps to
 * 200 a second time, and asking for more is a 422 that would empty this whole screen.
 * The endpoint has no cursor either — its `next_cursor` is always null — so there is no
 * further page to ask for. `CreditBills` asks for the same 200, so the two views of
 * these aggregates agree about how much of the list they hold.
 */
const CREDIT_AGGREGATE_LIMIT = 200;

/**
 * A figure that is not known. Deliberately the same glyph as a missing phone number: a
 * blank would look like a rendering fault and a zero would state a fact we do not have.
 */
const UNKNOWN = '—';

/** Server figures, rendered verbatim (FR-RPT-030). A dash when there is no figure. */
function formatOwed(outstanding: string | null): string {
  return outstanding === null
    ? UNKNOWN
    : formatForScreen(tryParseMoney(outstanding) ?? ZERO);
}

/** True only when there **is** a figure and it is above zero. Unknown is not "owes". */
function owesMoney(outstanding: string | null): boolean {
  return outstanding !== null && (tryParseMoney(outstanding) ?? ZERO).greaterThan(0);
}

export function CustomersScreen({
  canEdit,
  canRecordPayment = false,
}: CustomersScreenProps) {
  const [rows, setRows] = useState<CustomerRow[] | null>(null);
  const [query, setQuery] = useState('');
  const [owingOnly, setOwingOnly] = useState(false);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<CustomerRow | 'new' | null>(null);
  const [viewing, setViewing] = useState<CustomerRow | null>(null);
  const [deleting, setDeleting] = useState<CustomerRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  // Discards a response a newer request has superseded. Typing in the search box fires
  // a load per keystroke, and without this the slowest reply wins — showing results for
  // a prefix the box no longer contains.
  const latestLoad = useRef(0);

  /**
   * Fetch a page of the directory and merge the credit aggregates onto it.
   *
   * `append` is the "Show more" path; it keeps what is already on screen.
   *
   * The search term is deliberately **not** forwarded to `/credit/customers`. That
   * endpoint's `query` matches a normalised *name prefix* only, while the directory
   * search also matches phone, business name and vehicle — so scoping the aggregates by
   * the term would return nothing at all for a phone or number-plate search and blank
   * the unpaid-bill count for every result. Narrowing a financial figure to nothing is
   * how the defect above happened; it is not worth repeating to save a few rows.
   */
  const fetchPage = useCallback(
    async (opts: { cursor?: string; append?: boolean } = {}) => {
      const sequence = latestLoad.current + 1;
      latestLoad.current = sequence;
      if (!opts.append) setRows(null);
      setError(null);
      try {
        const term = query.trim();
        const [directory, creditList] = await Promise.all([
          // Search when something is typed, otherwise the newest page. Search matches
          // name, phone, business name and vehicle (`API-SPECIFICATION.md §3.6`).
          term
            ? customersApi.search(term)
            : customersApi.list(opts.cursor ? { cursor: opts.cursor } : {}),
          /*
           * An **explicit** limit, because the server's default is 20.
           *
           * This was called with no limit at all, so the aggregates covered twenty
           * customers while a directory page holds fifty — and every row the map
           * missed fell back to `0.00` owed and was then hidden outright by "Only
           * customers who owe". A debt the shop cannot see is a debt nobody chases,
           * which is as expensive as a wrong total on a bill.
           *
           * `include_settled: true` is gone with it, and on purpose. It was asked for
           * so a customer who had paid everything off kept their figures — but those
           * now come from the directory row below, and a settled customer's only
           * remaining contribution here is an `open_invoice_count` of zero, which is
           * exactly what absence from a complete list already means. So it bought
           * nothing and spent the capped page: with `ORDER BY outstanding DESC`,
           * settled customers sort last, yet they still consumed slots that belong to
           * the customers who actually owe.
           */
          credit.customers({ limit: CREDIT_AGGREGATE_LIMIT }),
        ]);
        if (sequence !== latestLoad.current) return;

        const aggregates = new Map(
          creditList.items.map((item) => [item.customer.id, item]),
        );
        // The server's own `has_more` is `len(items) == limit`; recomputed here from
        // the rows actually received so the two cannot disagree. A full page means the
        // list was cut off at the cap, and absence from a cut-off list proves nothing
        // — which is why `NOTHING_OWED` is only applied when this holds.
        const completeCreditList = creditList.items.length < CREDIT_AGGREGATE_LIMIT;

        const page: CustomerRow[] = directory.items.map((customer) => {
          // Preferred over the aggregates because it is **per row and cannot be
          // truncated**: `GET /customers` carries an outstanding summary for every
          // customer it returns to a caller holding `credit.read` (FR-CUST-012),
          // computed from the same invoices by the same rule as the credit list. That
          // is what makes the money column right for a shop of any size, on any page
          // and on a search — something a list capped at 200 rows can never promise.
          const summary = customer.credit;
          const found = aggregates.get(customer.id);
          return {
            customer,
            outstanding:
              summary?.outstanding ??
              found?.outstanding ??
              (completeCreditList ? NOTHING_OWED.outstanding : null),
            // The one figure still bounded by the cap: only `/credit/customers` counts
            // bills. If the list was cut off we do not know this customer's count, and
            // a dash says so rather than inventing a zero.
            open_invoice_count:
              found?.open_invoice_count ??
              (completeCreditList ? NOTHING_OWED.open_invoice_count : null),
            oldest_due_date: summary?.oldest_due_date ?? found?.oldest_due_date ?? null,
          };
        });

        setRows((existing) => (opts.append && existing ? [...existing, ...page] : page));
        // Search is unpaged by contract, so there is never a next page for a term.
        // `page` is optional-chained because a search response is not paged by
        // contract, and a missing page block must mean "no more" rather than throwing
        // and turning a perfectly good list into an error panel.
        setCursor(term ? null : (directory.page?.next_cursor ?? null));
      } catch (caught) {
        if (sequence !== latestLoad.current) return;
        if (!opts.append) setRows([]);
        setError(
          caught instanceof ApiError
            ? describeError(caught.code).message
            : ERRORS.unexpected,
        );
      }
    },
    [query],
  );

  const load = useCallback(async () => {
    await fetchPage();
  }, [fetchPage]);

  useEffect(() => {
    void load();
  }, [load]);

  // Filtered here rather than at the server: the directory is the source of truth for
  // *who exists*, and "only those who owe" is a view of it.
  const visible =
    rows === null
      ? null
      : owingOnly
        ? // A customer whose figure is not known **stays visible**. Hiding someone
          // because the screen could not read what they owe is how this filter turned
          // a truncated credit page into a customer who had disappeared along with
          // their debt. Showing a possible non-debtor costs a glance; hiding a real
          // debtor costs the money.
          rows.filter((row) => row.outstanding === null || owesMoney(row.outstanding))
        : rows;

  // Whether anything on screen is a dash, so the dash can be explained rather than
  // read as a zero.
  const anyFigureUnknown =
    rows?.some((row) => row.outstanding === null || row.open_invoice_count === null) ??
    false;

  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="text-lg font-semibold text-[#232852]">{CUSTOMERS.title}</h2>
        <div className="flex flex-wrap items-end gap-3">
          <Field
            label={CUSTOMERS.searchLabel}
            value={query}
            hint={CUSTOMERS.searchHint}
            onChange={(event) => setQuery(event.target.value)}
            className="w-64"
          />
          <Button
            variant={owingOnly ? 'primary' : 'secondary'}
            aria-pressed={owingOnly}
            onClick={() => setOwingOnly((value) => !value)}
          >
            {CUSTOMERS.owingOnly}
          </Button>
          {canEdit ? (
            <Button variant="primary" onClick={() => setEditing('new')}>
              {CUSTOMERS.newCustomer}
            </Button>
          ) : null}
        </div>
      </header>

      {/* Stated where someone would otherwise look for an editable field. */}
      <Panel tone="info">{CUSTOMERS.balanceExplainer}</Panel>

      {error ? <Panel tone="danger">{error}</Panel> : null}
      {notice ? <Panel tone="success">{notice}</Panel> : null}

      {/* Only when there is a dash to explain. A figure the screen could not read has
          to say so out loud; the defect this replaces printed `0.00` instead, and
          printed it with complete confidence. */}
      {anyFigureUnknown ? <Panel tone="warning">{CUSTOMERS.figureUnknown}</Panel> : null}

      {visible === null ? (
        <Busy label={COMMON.loading} />
      ) : visible.length === 0 ? (
        <Panel tone="info">
          {query.trim()
            ? CUSTOMERS.emptyNoMatch
            : owingOnly
              ? CUSTOMERS.emptyNoneOwing
              : CUSTOMERS.empty}
        </Panel>
      ) : (
        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">{CUSTOMERS.tableCaption}</caption>
          <thead>
            <tr className="border-b border-slate-300 text-left">
              <th scope="col" className="py-2">
                {CUSTOMERS.colName}
              </th>
              <th scope="col" className="py-2">
                {CUSTOMERS.colPhone}
              </th>
              <th scope="col" className="py-2 text-right">
                {CUSTOMERS.colOutstanding}
              </th>
              <th scope="col" className="py-2 text-right">
                {CUSTOMERS.colBills}
              </th>
              <th scope="col" className="py-2">
                {CUSTOMERS.colOldest}
              </th>
              <th scope="col" className="py-2">
                {COMMON.actions}
              </th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => (
              <tr key={row.customer.id} className="border-b border-slate-100">
                <td className="py-2">{row.customer.name}</td>
                <td className="py-2">{row.customer.primary_phone ?? UNKNOWN}</td>
                <td className="py-2 text-right font-medium">
                  {/* Rendered from the response. The client never sums these — and
                      where there is no figure it prints a dash, never a zero. */}
                  {formatOwed(row.outstanding)}
                </td>
                <td className="py-2 text-right">{row.open_invoice_count ?? UNKNOWN}</td>
                <td className="py-2">{row.oldest_due_date ?? UNKNOWN}</td>
                <td className="py-2">
                  <div className="flex gap-2">
                    <Button variant="quiet" onClick={() => setViewing(row)}>
                      {CUSTOMERS.view}
                    </Button>
                    {/* "Edit", not "Save": this opens a form, it does not save
                        anything. A row button labelled Save also collided with the
                        form's own Save, which is how the ambiguity surfaced. */}
                    {canEdit ? (
                      <>
                        <Button variant="quiet" onClick={() => setEditing(row)}>
                          {CUSTOMERS.edit}
                        </Button>
                        <Button
                          variant="danger"
                          aria-label={CUSTOMERS.deleteLabel(row.customer.name)}
                          onClick={() => {
                            setNotice(null);
                            setDeleting(row);
                          }}
                        >
                          {CUSTOMERS.delete}
                        </Button>
                      </>
                    ) : null}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {/* Paged, not scrolled-to-death: the directory is keyset-paged on the server so
          a shop with thousands of customers does not ship them all to the counter. */}
      {cursor && !query.trim() ? (
        <div>
          <Button
            busy={loadingMore}
            onClick={() => {
              setLoadingMore(true);
              void fetchPage({ cursor, append: true }).finally(() =>
                setLoadingMore(false),
              );
            }}
          >
            {CUSTOMERS.showMore}
          </Button>
        </div>
      ) : null}

      {viewing ? (
        <CustomerDetail
          customer={viewing}
          canRecordPayment={canRecordPayment}
          onClose={() => setViewing(null)}
          onPaymentRecorded={() => {
            // The figures on this dialog are server aggregates, so the list has to be
            // refetched rather than adjusted locally — the client never computes a
            // balance (FR-RPT-030, ADR-022).
            setViewing(null);
            void load();
          }}
        />
      ) : null}

      {editing ? (
        <CustomerForm
          customer={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      ) : null}

      {deleting ? (
        <CustomerDeleteDialog
          row={deleting}
          onClose={() => setDeleting(null)}
          onDone={(message) => {
            setDeleting(null);
            setNotice(message);
            void load();
          }}
        />
      ) : null}
    </section>
  );
}

// --- delete or archive --------------------------------------------------------

function CustomerDeleteDialog({
  row,
  onClose,
  onDone,
}: {
  row: CustomerRow;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [status, setStatus] = useState<CustomerDeleteStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let dropped = false;
    void (async () => {
      try {
        const result = await customersApi.deleteStatus(row.customer.id);
        if (!dropped) setStatus(result);
      } catch (caught) {
        if (!dropped) {
          setError(
            caught instanceof ApiError
              ? describeError(caught.code).message
              : ERRORS.unexpected,
          );
        }
      } finally {
        if (!dropped) setLoading(false);
      }
    })();
    return () => {
      dropped = true;
    };
  }, [row.customer.id]);

  async function confirmDelete(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await customersApi.remove(row.customer.id);
      onDone(CUSTOMERS.deletedSuccess(row.customer.name));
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

  async function confirmArchive(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await customersApi.deactivate(row.customer.id);
      onDone(CUSTOMERS.archivedSuccess(row.customer.name));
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

  const outstanding = status ? (tryParseMoney(status.outstanding) ?? ZERO) : ZERO;

  return (
    <Dialog
      open
      title={CUSTOMERS.deleteTitle(row.customer.name)}
      {...(busy ? {} : { onDismiss: onClose })}
      actions={
        <>
          <Button disabled={busy} onClick={onClose}>
            {COMMON.cancel}
          </Button>
          {status?.can_delete ? (
            <Button variant="danger" busy={busy} onClick={() => void confirmDelete()}>
              {CUSTOMERS.deleteConfirmPermanent}
            </Button>
          ) : status ? (
            <Button variant="danger" busy={busy} onClick={() => void confirmArchive()}>
              {CUSTOMERS.archiveCustomer}
            </Button>
          ) : null}
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        {loading ? <Busy label={COMMON.loading} /> : null}
        {error ? <Panel tone="danger">{error}</Panel> : null}
        {status?.can_delete ? (
          <Panel tone="danger">{CUSTOMERS.deleteAllowedBody}</Panel>
        ) : status ? (
          <Panel tone="warning" title={CUSTOMERS.deleteBlockedTitle}>
            <div className="flex flex-col gap-2">
              <p>{CUSTOMERS.deleteBlockedBody}</p>
              <p className="text-xs">
                {CUSTOMERS.deleteCounts(
                  status.invoice_count,
                  status.payment_count,
                  status.credit_note_count,
                  status.draft_count,
                )}
              </p>
              {outstanding.greaterThan(0) ? (
                <p className="font-medium">
                  {CUSTOMERS.deleteOutstandingWarning(formatForScreen(outstanding))}
                </p>
              ) : null}
            </div>
          </Panel>
        ) : null}
      </div>
    </Dialog>
  );
}

// --- detail -------------------------------------------------------------------

function CustomerDetail({
  customer,
  canRecordPayment,
  onClose,
  onPaymentRecorded,
}: {
  customer: CustomerRow;
  canRecordPayment: boolean;
  onClose: () => void;
  onPaymentRecorded: () => void;
}) {
  const [payments, setPayments] = useState<PaymentHistoryEntry[] | null>(null);
  // No form when nothing is owed: a payment against a settled account is an advance,
  // which is a different decision and not one to slip in behind an identical button.
  // An unknown figure is not "nothing owed" either, and it is equally not something to
  // prefill a payment box with — a guessed amount is worse than no form at all. The
  // dash in the dialog, and the panel behind it, say which case this is.
  const outstanding = customer.outstanding;
  const owes = owesMoney(outstanding);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await credit.payments({ customer_id: customer.customer.id });
        if (!cancelled) setPayments(response.items);
      } catch {
        if (!cancelled) setPayments([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [customer.customer.id]);

  return (
    <Dialog
      open
      title={`${CUSTOMERS.detailTitle} — ${customer.customer.name}`}
      onDismiss={onClose}
      actions={<Button onClick={onClose}>{COMMON.close}</Button>}
    >
      <div className="flex flex-col gap-4">
        <dl className="grid grid-cols-2 gap-2 text-sm">
          <dt className="text-slate-600">{CUSTOMERS.phone}</dt>
          <dd>{customer.customer.primary_phone ?? '—'}</dd>
          <dt className="text-slate-600">{CUSTOMERS.outstandingNow}</dt>
          <dd className="font-medium">{formatOwed(outstanding)}</dd>
          <dt className="text-slate-600">{CUSTOMERS.unpaidBills}</dt>
          <dd>{customer.open_invoice_count ?? UNKNOWN}</dd>
          <dt className="text-slate-600">{CUSTOMERS.colOldest}</dt>
          <dd>{customer.oldest_due_date ?? UNKNOWN}</dd>
        </dl>

        {/* The `!== null` repeats what `owes` already guarantees, because a boolean
            cannot narrow a nullable string for the compiler. It is the same condition
            restated, not a second rule — keep them together if either changes. */}
        {canRecordPayment && owes && outstanding !== null ? (
          <RecordPayment
            customerId={customer.customer.id}
            outstanding={outstanding}
            onRecorded={onPaymentRecorded}
          />
        ) : null}

        <section>
          <h3 className="text-sm font-semibold text-slate-700">
            {CUSTOMERS.paymentHistory}
          </h3>
          {payments === null ? (
            <Busy label={COMMON.loading} />
          ) : payments.length === 0 ? (
            <p className="mt-1 text-sm">{CUSTOMERS.noPayments}</p>
          ) : (
            <table className="mt-2 w-full border-collapse text-sm">
              <caption className="sr-only">{CUSTOMERS.paymentHistory}</caption>
              <thead>
                <tr className="border-b border-slate-300 text-left">
                  <th scope="col" className="py-1">
                    {CUSTOMERS.colWhen}
                  </th>
                  <th scope="col" className="py-1">
                    {CUSTOMERS.colMethod}
                  </th>
                  <th scope="col" className="py-1 text-right">
                    {CUSTOMERS.colAmount}
                  </th>
                </tr>
              </thead>
              <tbody>
                {payments.map((payment) => (
                  <tr key={payment.id} className="border-b border-slate-100">
                    <td className="py-1">
                      {new Date(payment.received_at).toLocaleString()}
                    </td>
                    <td className="py-1">
                      {payment.method}
                      {/* A reversal is a separate row; the original is never edited
                          (FR-PAY-005), so both show and the kind distinguishes them. */}
                      {payment.kind === 'reversal' ? ` (${payment.kind})` : ''}
                    </td>
                    <td className="py-1 text-right">
                      {formatForScreen(tryParseMoney(payment.amount) ?? ZERO)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </Dialog>
  );
}

// --- create and edit ----------------------------------------------------------

function CustomerForm({
  customer,
  onClose,
  onSaved,
}: {
  customer: CustomerRow | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(customer?.customer.name ?? '');
  const [phone, setPhone] = useState(customer?.customer.primary_phone ?? '');
  // Prefilled from the record being edited. These three used to start empty whatever
  // was being edited, because the only data the screen had came from
  // `/credit/customers`, which does not carry them — and `save()` sends
  // `businessName.trim() || null`. So changing a customer's phone silently wiped their
  // business name, credit limit and payment terms. The credit limit is what the credit
  // check reads, so that was a financial control being cleared by an unrelated edit.
  const [businessName, setBusinessName] = useState(
    customer?.customer.business_name ?? '',
  );
  const [creditLimit, setCreditLimit] = useState(customer?.customer.credit_limit ?? '');
  const [creditTerms, setCreditTerms] = useState(
    customer?.customer.credit_terms_days != null
      ? String(customer.customer.credit_terms_days)
      : '',
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState(false);

  /**
   * Check for a duplicate as the phone is typed, and **warn without blocking**
   * (FR-CUST-004). The server surfaces candidates and never merges; two relatives
   * genuinely do share a phone, and refusing the save would make that unrecordable.
   */
  useEffect(() => {
    const digits = phone.replace(/\D+/g, '');
    if (digits.length < 10 || customer) {
      setDuplicate(false);
      return;
    }
    const controller = new AbortController();
    void (async () => {
      try {
        const found = await customersApi.search(digits, controller.signal);
        setDuplicate(found.items.length > 0);
      } catch {
        // A failed lookup must not stop someone adding a customer.
      }
    })();
    return () => controller.abort();
  }, [phone, customer]);

  async function save(): Promise<void> {
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      // **Client-generated id** on create, so a retry is an upsert rather than a second
      // customer (FR-CUST-003) — the same rule that lets a customer be created offline.
      const id = customer?.customer.id ?? uuidv7();
      await customersApi.upsert(id, {
        name: name.trim(),
        phone: phone.trim() || null,
        business_name: businessName.trim() || null,
        credit_limit: creditLimit.trim() || null,
        credit_terms_days: parseWholeDays(creditTerms),
      });
      onSaved();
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
      title={customer ? CUSTOMERS.detailTitle : CUSTOMERS.newCustomer}
      {...(busy ? {} : { onDismiss: onClose })}
      actions={
        <>
          <Button onClick={onClose} disabled={busy}>
            {COMMON.cancel}
          </Button>
          <Button
            variant="primary"
            busy={busy}
            disabled={!name.trim()}
            onClick={() => void save()}
          >
            {CUSTOMERS.saveCustomer}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field
          label={CUSTOMERS.name}
          value={name}
          onChange={(event) => setName(event.target.value)}
          {...(name.trim() ? {} : { error: CUSTOMERS.needName })}
        />
        <Field
          label={CUSTOMERS.phone}
          value={phone}
          inputMode="tel"
          onChange={(event) => setPhone(event.target.value)}
        />
        <Field
          label={CUSTOMERS.businessName}
          value={businessName}
          onChange={(event) => setBusinessName(event.target.value)}
        />
        <div className="grid grid-cols-2 gap-3">
          <Field
            label={CUSTOMERS.creditLimit}
            value={creditLimit}
            inputMode="decimal"
            onChange={(event) => setCreditLimit(event.target.value)}
          />
          <Field
            label={CUSTOMERS.creditTerms}
            value={creditTerms}
            inputMode="numeric"
            onChange={(event) => setCreditTerms(event.target.value)}
          />
        </div>

        {/* A warning, not a block. */}
        {duplicate ? <Panel tone="warning">{CUSTOMERS.duplicateWarning}</Panel> : null}
        {error ? <Panel tone="danger">{error}</Panel> : null}
      </div>
    </Dialog>
  );
}

/**
 * Record a payment against what a customer owes.
 *
 * This is **not** the "mark as paid" control the module docstring rules out, and the
 * distinction is the whole design: nothing here sets a balance. It records a payment
 * event — amount, method, time — and the server allocates it across the open invoices
 * and recomputes `amount_paid` and `payment_status` from the allocation rows
 * (ADR-022, FR-CREDIT-003). The figure shown afterwards is refetched, never adjusted
 * locally.
 *
 * Why it exists: `credit.recordPayment` was present and correct in the API client and
 * had **no caller anywhere in the application**. Credit bills could be issued and no
 * payment could ever be entered against them, so an outstanding balance could only
 * grow. The same shape of defect as the customer picker — a capability wired to the
 * server with no way in from a screen.
 *
 * Two deliberate choices, both the documented server defaults rather than inventions:
 *
 * - **Oldest first.** `allocation.strategy` defaults to `oldest_first` server-side and
 *   that is what a shop does when someone pays something off an account. Per-invoice
 *   allocation is supported by the API (`invoice_specific`) and is not offered here,
 *   because choosing it needs an invoice picker and a reason to override the obvious —
 *   that is a decision for the owner, not a default to guess at.
 * - **Prefilled with the full outstanding amount**, because settling up is the common
 *   case and retyping a figure that is already on screen is how transposition errors
 *   happen. It stays editable for a part payment.
 *
 * The amount is sent as typed and validated by the server: it enforces the whole-rupee
 * rule from the money policy, rejects zero and negatives, and is the only authority on
 * what a valid amount is. The client does not pre-judge it beyond requiring something
 * parseable, so the rule can never drift between the two.
 */
function RecordPayment({
  customerId,
  outstanding,
  onRecorded,
}: {
  customerId: string;
  outstanding: string;
  onRecorded: () => void;
}) {
  const [amount, setAmount] = useState(outstanding);
  const [method, setMethod] = useState('cash');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(): Promise<void> {
    const parsed = tryParseMoney(amount);
    if (!parsed || !parsed.greaterThan(0)) {
      setError(CUSTOMERS.paymentNeedsAmount);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await credit.recordPayment(
        {
          customer_id: customerId,
          amount: parsed.toFixed(2),
          method,
          // Oldest first, which is the server's own default and what a shop does.
          allocation: { strategy: 'oldest_first' },
          ...(reference.trim() ? { reference: reference.trim() } : {}),
        },
        // A client-generated key, so a double click or a retry on a dropped response
        // records one payment rather than two (FR-PAY-004).
        uuidv7(),
      );
      onRecorded();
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
    <section className="rounded border border-[#232852] bg-[#f3f4fb] p-3">
      <h3 className="text-sm font-semibold text-slate-700">{CUSTOMERS.recordPayment}</h3>
      <p className="mt-1 text-xs text-slate-600">{CUSTOMERS.recordPaymentHint}</p>

      <div className="mt-3 flex flex-wrap items-end gap-3">
        <Field
          label={CUSTOMERS.paymentAmount}
          inputMode="decimal"
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
          className="w-32"
        />
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-slate-700">{CUSTOMERS.paymentMethod}</span>
          <select
            value={method}
            onChange={(event) => setMethod(event.target.value)}
            className="min-h-11 rounded border border-slate-300 px-2"
          >
            {/* The server's own `payment_method` enum. No instrument data is ever
                collected or stored — only a method and a free-text reference such as a
                UPI transaction id (`SECURITY.md §10.1`). */}
            <option value="cash">{CUSTOMERS.methodCash}</option>
            <option value="upi">{CUSTOMERS.methodUpi}</option>
            <option value="card">{CUSTOMERS.methodCard}</option>
            <option value="bank_transfer">{CUSTOMERS.methodBankTransfer}</option>
            <option value="cheque">{CUSTOMERS.methodCheque}</option>
          </select>
        </label>
        <Field
          label={CUSTOMERS.paymentReference}
          hint={CUSTOMERS.paymentReferenceHint}
          value={reference}
          onChange={(event) => setReference(event.target.value)}
          className="w-44"
        />
        <Button variant="primary" busy={busy} onClick={() => void submit()}>
          {CUSTOMERS.savePayment}
        </Button>
      </div>

      {error ? (
        <div className="mt-2">
          <Panel tone="danger">{error}</Panel>
        </div>
      ) : null}
    </section>
  );
}

/**
 * A whole number of days, or `null`.
 *
 * Not `Number(value)`: that returns `0` for an empty string, which would silently set
 * terms of zero days — "payment due immediately" — on every customer saved without
 * filling the field in. It also accepts `1e3` and `" 7 "`. An explicit digits-only
 * match is the only reading that cannot be wrong, and `src/lib/money.ts` is the single
 * place allowed to parse a number loosely (ADR-013), which the structural suite
 * enforces.
 */
function parseWholeDays(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d{1,4}$/.test(trimmed)) return null;
  let total = 0;
  for (const character of trimmed) {
    total = total * 10 + (character.codePointAt(0)! - 48);
  }
  return total;
}
