/**
 * Canceled Bills (owner request, 2026-11-10).
 *
 * Daily Bills and Credit Bills exclude cancelled bills server-side (`GET /invoices`
 * defaults to `status != 'cancelled'`) so a cancelled sale never looks like an active
 * cash sale or an active outstanding debt. This screen is the one place those rows are
 * visible, fetched with `status=cancelled`.
 *
 * Reuses `FullBillView` for "view full bill", the same component Credit Bills uses, so
 * a cancelled bill's item lines, snapshots and totals render identically to an active
 * one — with its cancellation banner.
 *
 * `Delete Permanently` (2026-12-30) calls `POST /invoices/{id}:purge`, which sets
 * `purged_at` so the bill disappears from every application bill screen while preserving
 * immutable accounting/stock/audit records and preventing invoice-number reuse.
 */

import { Fragment, useEffect, useRef, useState } from 'react';

import { invoices } from '@/api/endpoints';
import { ApiError, describeError } from '@/api/errors';
import type { Invoice, InvoiceSummary } from '@/api/types';
import { Busy, Button, Dialog, Panel } from '@/components/primitives';
import { uuidv7 } from '@/lib/ids';
import { formatForScreen, parseMoney } from '@/lib/money';
import { CANCELED_BILLS, COMMON, ERRORS } from '@/lib/strings';
import { FullBillView } from './CreditInvoiceDetail';

function money(value: string | number): string {
  return formatForScreen(parseMoney(String(value)));
}

export interface CanceledBillsProps {
  /** `billing.sale.cancel`. Gates the permanent-removal action. */
  canPurge?: boolean | undefined;
}

export function CanceledBills({ canPurge = false }: CanceledBillsProps) {
  const [rows, setRows] = useState<InvoiceSummary[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, Invoice | 'loading' | undefined>>({});
  const [purging, setPurging] = useState<InvoiceSummary | null>(null);
  const [purgeBusy, setPurgeBusy] = useState(false);
  const [purgeError, setPurgeError] = useState<string | null>(null);
  const purgeKey = useRef('');

  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    setError(null);
    void (async () => {
      try {
        const list = await invoices.list({ status: 'cancelled', limit: 200 });
        if (cancelled) return;
        setRows(list.items);
      } catch (caught) {
        if (cancelled) return;
        setError(
          caught instanceof ApiError ? describeError(caught.code).message : COMMON.retry,
        );
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function toggle(id: string): Promise<void> {
    if (open[id]) {
      setOpen((prev) => ({ ...prev, [id]: undefined }));
      return;
    }
    setOpen((prev) => ({ ...prev, [id]: 'loading' }));
    try {
      const full = await invoices.get(id);
      setOpen((prev) => ({ ...prev, [id]: full }));
    } catch {
      setOpen((prev) => ({ ...prev, [id]: undefined }));
    }
  }

  function startPurge(row: InvoiceSummary): void {
    purgeKey.current = uuidv7();
    setPurgeError(null);
    setNotice(null);
    setPurging(row);
  }

  async function confirmPurge(): Promise<void> {
    if (!purging || purgeBusy) return;
    setPurgeBusy(true);
    setPurgeError(null);
    const target = purging;
    try {
      await invoices.purge(target.id, purgeKey.current);
      setRows((prev) => prev.filter((item) => item.id !== target.id));
      setOpen((prev) => {
        const next = { ...prev };
        delete next[target.id];
        return next;
      });
      setPurging(null);
      setNotice(CANCELED_BILLS.purgedSuccess(target.internal_reference));
    } catch (caught) {
      setPurgeError(
        caught instanceof ApiError
          ? describeError(caught.code).message
          : ERRORS.unexpected,
      );
    } finally {
      setPurgeBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-wrap items-end gap-3">
        <h1 className="text-xl font-semibold text-[#232852]">{CANCELED_BILLS.title}</h1>
      </header>

      <p className="text-sm text-slate-600">{CANCELED_BILLS.explanation}</p>

      {error ? <Panel tone="danger">{error}</Panel> : null}
      {notice ? <Panel tone="success">{notice}</Panel> : null}

      {busy ? (
        <Busy label={COMMON.loading} />
      ) : rows.length === 0 ? (
        <Panel tone="info">{CANCELED_BILLS.noRows}</Panel>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-300 text-left text-slate-500">
                <th className="px-2 py-2">{CANCELED_BILLS.colType}</th>
                <th className="px-2 py-2">{CANCELED_BILLS.colInvoice}</th>
                <th className="px-2 py-2">{CANCELED_BILLS.colCustomer}</th>
                <th className="px-2 py-2">{CANCELED_BILLS.colAmount}</th>
                <th className="px-2 py-2">{CANCELED_BILLS.colCancelledAt}</th>
                <th className="px-2 py-2">{CANCELED_BILLS.colReason}</th>
                <th className="px-2 py-2">{COMMON.actions}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <Fragment key={row.id}>
                  <tr className="border-b border-slate-100">
                    <td className="px-2 py-2">
                      {row.is_credit
                        ? CANCELED_BILLS.typeCredit
                        : CANCELED_BILLS.typeCash}
                    </td>
                    <td className="px-2 py-2">{row.internal_reference}</td>
                    <td className="px-2 py-2">{row.customer_name ?? ''}</td>
                    <td className="px-2 py-2">{money(row.total)}</td>
                    <td className="px-2 py-2">
                      {row.cancelled_at
                        ? new Date(row.cancelled_at).toLocaleString()
                        : ''}
                    </td>
                    <td className="px-2 py-2">{row.cancellation_reason ?? ''}</td>
                    <td className="px-2 py-2">
                      <div className="flex flex-wrap gap-1">
                        <Button variant="quiet" onClick={() => void toggle(row.id)}>
                          {open[row.id] ? CANCELED_BILLS.hide : CANCELED_BILLS.view}
                        </Button>
                        {canPurge ? (
                          <Button
                            variant="danger"
                            aria-label={CANCELED_BILLS.deletePermanentlyLabel(
                              row.internal_reference,
                            )}
                            onClick={() => startPurge(row)}
                          >
                            {CANCELED_BILLS.deletePermanently}
                          </Button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                  {open[row.id] ? (
                    <tr>
                      <td colSpan={7} className="bg-slate-50 px-2 py-3">
                        {open[row.id] === 'loading' ? (
                          <Busy label={COMMON.loading} />
                        ) : (
                          <FullBillView invoice={open[row.id] as Invoice} />
                        )}
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {purging ? (
        <Dialog
          open
          title={CANCELED_BILLS.purgeTitle}
          {...(purgeBusy ? {} : { onDismiss: () => setPurging(null) })}
          actions={
            <>
              <Button disabled={purgeBusy} onClick={() => setPurging(null)}>
                {COMMON.cancel}
              </Button>
              <Button
                variant="danger"
                busy={purgeBusy}
                onClick={() => void confirmPurge()}
              >
                {CANCELED_BILLS.purgeConfirm}
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-3 text-sm">
            <p className="font-medium text-slate-900">
              {purging.internal_reference}
              {purging.customer_name ? ` — ${purging.customer_name}` : ''} ·{' '}
              {money(purging.total)}
            </p>
            <Panel tone="danger">{CANCELED_BILLS.purgeWarning}</Panel>
            <p className="text-xs text-slate-600">{CANCELED_BILLS.purgeAuditNote}</p>
            {purgeError ? <Panel tone="danger">{purgeError}</Panel> : null}
          </div>
        </Dialog>
      ) : null}
    </section>
  );
}
