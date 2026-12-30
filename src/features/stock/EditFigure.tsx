/**
 * One figure on the stock list, with a pencil to change it where it stands (owner
 * request, 2026-12-24).
 *
 * Price and quantity each get their own, so changing one can never change the other.
 * `Enter` saves and `Escape` puts the old figure back, as in the owner's spreadsheet.
 *
 * It knows nothing about what it is editing. What a typed figure *means* — a new price,
 * or a count the ledger has to be corrected to — belongs to `StockScreen`.
 */

import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

import { uuidv7 } from '@/lib/ids';
import { COMMON, STOCK } from '@/lib/strings';

/** What a save came to: `null` when it worked, otherwise what to tell the user. */
export type SaveFigure = (typed: string, key: string) => Promise<string | null>;

export interface EditFigureProps {
  /** Names the pencil and the box: "Change the price of Oil Filter". */
  label: string;
  /** What the box starts with. */
  value: string;
  onSave: SaveFigure;
  disabled?: boolean;
  /** Input mode; defaults to `decimal` for price/MRP/quantity figures. */
  inputMode?: 'decimal' | 'text';
  /** Alignment of the display/edit control; defaults to `right`. */
  align?: 'right' | 'left';
  /** Width/style override for the text box (defaults to `w-20`). */
  inputClassName?: string;
  /** The figure as it reads when nobody is editing it. */
  children: ReactNode;
}

const ICON_BUTTON =
  'inline-flex h-10 w-10 shrink-0 items-center justify-center rounded text-slate-600 hover:bg-slate-100 hover:text-[#232852] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#232852] disabled:cursor-not-allowed disabled:text-slate-300';

export function EditFigure({
  label,
  value,
  onSave,
  disabled = false,
  inputMode = 'decimal',
  align = 'right',
  inputClassName = 'w-20',
  children,
}: EditFigureProps) {
  /** `null` while nobody is editing. */
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** One key per figure typed: a retry reuses it, a different figure is a new change. */
  const key = useRef('');
  const saving = useRef(false);
  const pencil = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const errorId = useId();
  const editing = typed !== null;

  // The box went away, so focus goes back to the pencil that opened it.
  useEffect(() => {
    if (editing || !returnFocus.current) return;
    returnFocus.current = false;
    pencil.current?.focus();
  }, [editing]);

  function close(): void {
    returnFocus.current = true;
    setProblem(null);
    setTyped(null);
  }

  async function save(): Promise<void> {
    if (typed === null || saving.current) return;
    saving.current = true;
    setBusy(true);
    setProblem(null);
    const refused = await onSave(typed.trim(), key.current);
    saving.current = false;
    setBusy(false);
    if (refused === null) close();
    else setProblem(refused);
  }

  if (typed === null) {
    return (
      <span
        className={`inline-flex items-center gap-1 ${align === 'left' ? 'justify-start' : 'justify-end'}`}
      >
        {children}
        <button
          ref={pencil}
          type="button"
          aria-label={label}
          title={label}
          disabled={disabled}
          onClick={() => {
            key.current = uuidv7();
            setTyped(value);
          }}
          className={ICON_BUTTON}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            className="h-4 w-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M17 3a2.83 2.83 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
            <path d="m15 5 4 4" />
          </svg>
        </button>
      </span>
    );
  }

  return (
    <span
      className={`inline-flex flex-col gap-1 ${align === 'left' ? 'items-start' : 'items-end'}`}
    >
      <span className="inline-flex items-center gap-1">
        <input
          autoFocus
          aria-label={label}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? errorId : undefined}
          inputMode={inputMode}
          autoComplete="off"
          readOnly={busy}
          value={typed}
          onFocus={(event) => event.target.select()}
          onChange={(event) => {
            key.current = uuidv7();
            setProblem(null);
            setTyped(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              void save();
            } else if (event.key === 'Escape' && !busy) {
              event.preventDefault();
              close();
            }
          }}
          className={`h-10 rounded border px-2 text-base focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#232852] ${inputClassName} ${
            align === 'left' ? 'text-left' : 'text-right tabular-nums'
          } ${problem ? 'border-red-600' : 'border-slate-400'}`}
        />
        <button
          type="button"
          disabled={busy}
          aria-busy={busy || undefined}
          onClick={() => void save()}
          className="h-10 rounded bg-[#232852] px-3 text-sm font-medium text-white hover:bg-[#1a1e3f] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#232852] disabled:bg-slate-300"
        >
          {STOCK.editSave}
        </button>
        <button
          type="button"
          disabled={busy}
          aria-label={COMMON.cancel}
          title={COMMON.cancel}
          onClick={close}
          className={ICON_BUTTON}
        >
          <span aria-hidden="true">✕</span>
        </button>
      </span>
      {problem ? (
        <span
          id={errorId}
          role="alert"
          className={`max-w-52 text-sm font-medium text-red-700 ${
            align === 'left' ? 'text-left' : 'text-right'
          }`}
        >
          {problem}
        </span>
      ) : null}
    </span>
  );
}
