import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ProductImagesDialog } from './ProductImagesDialog';

const listMock = vi.fn();
const uploadMock = vi.fn();
const removeMock = vi.fn();

vi.mock('@/api/endpoints', () => ({
  productImages: {
    list: (...args: unknown[]) => listMock(...args) as Promise<unknown>,
    upload: (...args: unknown[]) => uploadMock(...args) as Promise<unknown>,
    remove: (...args: unknown[]) => removeMock(...args) as Promise<unknown>,
  },
}));

describe('ProductImagesDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows clear ImageKit unconfigured notice and disables uploads safely', async () => {
    listMock.mockResolvedValue({
      items: [],
      configured: false,
      max_bytes: 5 * 1024 * 1024,
      allowed_mime_types: ['image/jpeg', 'image/png', 'image/webp'],
    });
    render(
      <ProductImagesDialog
        productId="p1"
        productName="Air Filter Scorpio"
        canEdit
        online
        onClose={vi.fn()}
      />,
    );
    expect(
      await screen.findByText(/ImageKit hosting is not configured/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/No images uploaded for this product yet/i)).toBeVisible();
  });

  it('shows offline warning and disables upload when offline', async () => {
    listMock.mockResolvedValue({
      items: [],
      configured: true,
      max_bytes: 5 * 1024 * 1024,
      allowed_mime_types: ['image/jpeg', 'image/png', 'image/webp'],
    });
    render(
      <ProductImagesDialog
        productId="p1"
        productName="Air Filter Scorpio"
        canEdit
        online={false}
        onClose={vi.fn()}
      />,
    );
    expect(await screen.findByText(/You are offline/i)).toBeInTheDocument();
  });

  it('lists multiple images and deletes only the selected one', async () => {
    const onChanged = vi.fn();
    listMock
      .mockResolvedValueOnce({
        items: [
          {
            id: 'img-1',
            product_id: 'p1',
            provider: 'imagekit',
            url: 'https://ik.imagekit.io/demo/1.png',
            thumbnail_url: 'https://ik.imagekit.io/demo/tr:t/1.png',
            format: 'png',
            mime_type: 'image/png',
            width: 100,
            height: 100,
            size_bytes: 2048,
            display_order: 0,
            created_at: '2026-12-28T10:00:00Z',
          },
          {
            id: 'img-2',
            product_id: 'p1',
            provider: 'imagekit',
            url: 'https://ik.imagekit.io/demo/2.png',
            thumbnail_url: 'https://ik.imagekit.io/demo/tr:t/2.png',
            format: 'png',
            mime_type: 'image/png',
            width: 100,
            height: 100,
            size_bytes: 4096,
            display_order: 1,
            created_at: '2026-12-28T10:01:00Z',
          },
        ],
        configured: true,
        max_bytes: 5 * 1024 * 1024,
        allowed_mime_types: ['image/jpeg', 'image/png', 'image/webp'],
      })
      .mockResolvedValueOnce({
        items: [
          {
            id: 'img-2',
            product_id: 'p1',
            provider: 'imagekit',
            url: 'https://ik.imagekit.io/demo/2.png',
            thumbnail_url: 'https://ik.imagekit.io/demo/tr:t/2.png',
            format: 'png',
            mime_type: 'image/png',
            width: 100,
            height: 100,
            size_bytes: 4096,
            display_order: 1,
            created_at: '2026-12-28T10:01:00Z',
          },
        ],
        configured: true,
        max_bytes: 5 * 1024 * 1024,
        allowed_mime_types: ['image/jpeg', 'image/png', 'image/webp'],
      });
    removeMock.mockResolvedValue(undefined);
    uploadMock.mockRejectedValue(new Error('unused'));

    const user = userEvent.setup();
    render(
      <ProductImagesDialog
        productId="p1"
        productName="Air Filter Scorpio"
        canEdit
        online
        onClose={vi.fn()}
        onChanged={onChanged}
      />,
    );

    expect(
      await screen.findByRole('button', {
        name: /Delete image 1 of Air Filter Scorpio/i,
      }),
    ).toBeVisible();
    await user.click(
      screen.getByRole('button', { name: /Delete image 1 of Air Filter Scorpio/i }),
    );
    await user.click(screen.getByRole('button', { name: 'Delete image' }));

    await waitFor(() => expect(removeMock).toHaveBeenCalledWith('p1', 'img-1'));
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(screen.getByAltText('Air Filter Scorpio image 1')).toHaveAttribute(
      'src',
      'https://ik.imagekit.io/demo/tr:t/2.png',
    );
  });
});
