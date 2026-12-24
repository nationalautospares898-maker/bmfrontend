/**
 * The bottom-right confirmation (owner request, 2026-11-16) that replaced the
 * full-width alert banner for a new order.
 *
 * Load-bearing assertions: nothing renders until something is raised, it clears
 * itself without anyone pressing anything, a second toast raised while the first is
 * still up gets its **own** full four seconds rather than inheriting what was left of
 * the first one's timer, and it is announced politely rather than as an alert.
 */

import { render, screen } from '@testing-library/react';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetToasts, showToast, TOAST_VISIBLE_MS } from '@/lib/toast';
import { ToastHost } from './Toast';

describe('ToastHost', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetToasts();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders nothing until a toast is raised', () => {
    const { container } = render(<ToastHost />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the message, then clears itself with no interaction', () => {
    render(<ToastHost />);

    act(() => showToast('New order created'));
    expect(screen.getByText('New order created')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(TOAST_VISIBLE_MS);
    });
    expect(screen.queryByText('New order created')).not.toBeInTheDocument();
  });

  it('gives a second toast its own full time rather than the remainder of the first', () => {
    render(<ToastHost />);

    act(() => showToast('New order created'));
    // Most of the first toast's life has run out.
    act(() => {
      vi.advanceTimersByTime(TOAST_VISIBLE_MS - 500);
    });

    // Saving a second order while the first confirmation is still up. Without the
    // token, the first timer would fire 500ms from now and close this one almost
    // immediately — the identical text means `message` alone never changed.
    act(() => showToast('New order created'));
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByText('New order created')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(TOAST_VISIBLE_MS);
    });
    expect(screen.queryByText('New order created')).not.toBeInTheDocument();
  });

  it('is announced politely, not as an alert that interrupts typing', () => {
    render(<ToastHost />);
    act(() => showToast('New order created'));

    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    // Nothing underneath it may become unclickable because a confirmation is showing.
    expect(status.className).toContain('pointer-events-none');
  });
});
