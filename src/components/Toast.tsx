/**
 * A small, self-dismissing confirmation in the bottom-right corner (owner request,
 * 2026-11-16), shown in place of the full-width alert banner a new order used to
 * raise.
 *
 * The store, and the reasoning for why this application has a toast at all when
 * `primitives.tsx` argues against them, live in `lib/toast.ts`.
 */

import { useEffect } from 'react';

import { TOAST_VISIBLE_MS, useToastStore } from '@/lib/toast';

/**
 * Mounted once, in `AppShell`. Renders nothing until something is raised.
 *
 * No print rule is needed: `print.css` hides `#root` outright, and this lives inside
 * it.
 */
export function ToastHost() {
  const message = useToastStore((state) => state.message);
  const token = useToastStore((state) => state.token);
  const clear = useToastStore((state) => state.clear);

  useEffect(() => {
    if (message === null) return;
    const timer = setTimeout(() => clear(token), TOAST_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [message, token, clear]);

  if (message === null) return null;

  return (
    // `pointer-events-none`: it sits over the bottom-right of the billing workspace,
    // and a confirmation that swallows a click on whatever is underneath would cost
    // more than it tells. There is nothing here to click.
    //
    // `role="status"` with `aria-live="polite"` announces it without interrupting
    // whatever is being typed — the same politeness the bell already uses.
    <div
      className="pointer-events-none fixed right-4 bottom-4 z-50"
      role="status"
      aria-live="polite"
    >
      {/* The same amber `Panel` uses for its `warning` tone, so the one yellow in this
          application keeps meaning one thing. Picked for visibility, not alarm: the
          confirmation has to catch the eye of someone looking at the grid, and this is
          the colour that already does that here. */}
      <div className="rounded-md border border-amber-500 bg-amber-50 px-6 py-4 text-base font-medium text-amber-900 shadow-lg">
        {message}
      </div>
    </div>
  );
}
