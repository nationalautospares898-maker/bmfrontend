/**
 * The store behind the bottom-right confirmation (owner request, 2026-11-16).
 *
 * ## Why this exists when `primitives.tsx` argues against toasts
 *
 * `Panel`'s own doc is explicit that a **business conflict** belongs inline and never
 * in a toast, "because a toast can be missed while someone is looking at a customer"
 * (PRD §6.1). That rule is about things the owner has to act on — a refused sale, a
 * stock conflict, a payment that did not go through. This is the opposite case: a
 * plain acknowledgement that something the owner just did worked. Nothing is lost if
 * it is missed, because the thing it confirms is already on its own list and in the
 * bell. So the rule stands unchanged; this is not an instance of it, and nothing that
 * needs acting on may be routed through here.
 *
 * ## Why a store rather than a prop
 *
 * It is raised from `ordersStore.saveDraft` — the one place an order is actually
 * created — so it fires on the **action**, not on the thirty-second notification poll
 * the yellow banner was driven by. That is what makes it appear exactly once, at the
 * moment of creation, rather than persisting until something clears it. A store is
 * what lets a non-component module raise it without threading a callback down through
 * every caller of `saveDraft`.
 *
 * Separate from `components/Toast.tsx` so that file exports a component and nothing
 * else — `react-refresh/only-export-components` is clean across this codebase and
 * stays that way.
 */

import { create } from 'zustand';

/** Long enough to read five words without looking away from the grid. */
export const TOAST_VISIBLE_MS = 4000;

export interface ToastState {
  message: string | null;
  /**
   * Bumped on every `show`, including a repeat of the same text. The dismissal timer
   * keys on this rather than on `message`, so saving two orders in a row restarts the
   * four seconds instead of letting the first one's timer close the second's toast
   * early — which is what happens if the effect only watches a string that did not
   * change.
   */
  token: number;
  show: (message: string) => void;
  clear: (token: number) => void;
}

export const useToastStore = create<ToastState>((set, get) => ({
  message: null,
  token: 0,
  show(message) {
    set((state) => ({ message, token: state.token + 1 }));
  },
  clear(token) {
    // Only the toast this timer was started for. A newer `show` has already replaced
    // it, and an expired timer must not close its successor.
    if (get().token === token) set({ message: null });
  },
}));

/** Raise a confirmation. Callable from anywhere, component or not. */
export function showToast(message: string): void {
  useToastStore.getState().show(message);
}

/** Test seam: the store keeps module state, which would otherwise leak between tests. */
export function resetToasts(): void {
  useToastStore.setState({ message: null, token: 0 });
}
