/**
 * Shared product-image manager backed by ImageKit Free plan and PostgreSQL metadata.
 *
 * Reused by both Stock and Inventory so every canonical product has one single image
 * collection. Uploads fail safely offline and when ImageKit credentials are not set.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import { productImages } from '@/api/endpoints';
import { ApiError, describeError } from '@/api/errors';
import type { ProductImage } from '@/api/types';
import { Busy, Button, Dialog, Panel } from '@/components/primitives';
import { COMMON, ERRORS } from '@/lib/strings';

export interface ProductImagesDialogProps {
  productId: string;
  productName: string;
  canEdit: boolean;
  online: boolean;
  onClose: () => void;
  /** Called whenever images are added or deleted so list thumbnails/counts refresh. */
  onChanged?: (() => void) | undefined;
}

const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ProductImagesDialog({
  productId,
  productName,
  canEdit,
  online,
  onClose,
  onChanged,
}: ProductImagesDialogProps) {
  const [images, setImages] = useState<ProductImage[] | null>(null);
  const [configured, setConfigured] = useState(true);
  const [maxBytes, setMaxBytes] = useState(5 * 1024 * 1024);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [uploadPercent, setUploadPercent] = useState<number>(0);
  const [preview, setPreview] = useState<ProductImage | null>(null);
  const [deleting, setDeleting] = useState<ProductImage | null>(null);
  const [busyDelete, setBusyDelete] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const resp = await productImages.list(productId);
      setImages(resp.items);
      setConfigured(resp.configured);
      setMaxBytes(resp.max_bytes);
    } catch (caught) {
      setImages([]);
      setError(
        caught instanceof ApiError
          ? describeError(caught.code).message
          : ERRORS.unexpected,
      );
    }
  }, [productId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleFiles(fileList: FileList | null): Promise<void> {
    if (!fileList || fileList.length === 0) return;
    setError(null);
    setNotice(null);

    if (!online) {
      setError(
        'Image upload requires an internet connection. Existing data and drafts are safe.',
      );
      return;
    }
    if (!configured) {
      setError('ImageKit is not configured on this server yet.');
      return;
    }

    const files = Array.from(fileList);
    const invalid = files.find(
      (f) => !ALLOWED_TYPES.includes(f.type) || f.size === 0 || f.size > maxBytes,
    );
    if (invalid) {
      if (!ALLOWED_TYPES.includes(invalid.type)) {
        setError('Only JPEG, PNG and WebP images are supported.');
      } else if (invalid.size > maxBytes) {
        setError(
          `“${invalid.name}” exceeds the maximum size of ${formatSize(maxBytes)}.`,
        );
      } else {
        setError(`“${invalid.name}” is empty.`);
      }
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    setUploading(true);
    let uploaded = 0;
    const failed: string[] = [];
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i]!;
      setUploadStatus(`Uploading ${i + 1} of ${files.length}: ${file.name}`);
      setUploadPercent(0);
      try {
        await productImages.upload(productId, file, (pct) => setUploadPercent(pct));
        uploaded += 1;
      } catch (caught) {
        const msg =
          caught instanceof ApiError
            ? caught.message || describeError(caught.code).message
            : ERRORS.unexpected;
        failed.push(`${file.name}: ${msg}`);
      }
    }
    setUploading(false);
    setUploadStatus(null);
    setUploadPercent(0);
    if (fileInputRef.current) fileInputRef.current.value = '';

    await load();
    if (uploaded > 0) {
      onChanged?.();
      setNotice(uploaded === 1 ? 'Uploaded 1 image.' : `Uploaded ${uploaded} images.`);
    }
    if (failed.length > 0) {
      setError(`Some images failed to upload — ${failed.join('; ')}`);
    }
  }

  async function confirmDelete(image: ProductImage): Promise<void> {
    if (!online) {
      setError('Deleting images requires an internet connection.');
      setDeleting(null);
      return;
    }
    setBusyDelete(true);
    setError(null);
    setNotice(null);
    try {
      await productImages.remove(productId, image.id);
      setDeleting(null);
      if (preview?.id === image.id) setPreview(null);
      await load();
      onChanged?.();
      setNotice('Image removed.');
    } catch (caught) {
      setDeleting(null);
      setError(
        caught instanceof ApiError
          ? caught.message || describeError(caught.code).message
          : ERRORS.unexpected,
      );
    } finally {
      setBusyDelete(false);
    }
  }

  const uploadDisabled = !canEdit || !online || !configured || uploading;

  return (
    <Dialog
      open
      title={`Images — ${productName}`}
      onDismiss={onClose}
      actions={<Button onClick={onClose}>{COMMON.close}</Button>}
    >
      <div className="flex flex-col gap-3">
        {!online ? (
          <Panel tone="warning">
            You are offline. Image upload and deletion need an internet connection. Your
            product data and bills are safe.
          </Panel>
        ) : null}

        {online && !configured ? (
          <Panel tone="info">
            ImageKit hosting is not configured on this server yet. Ask the administrator
            to configure ImageKit image hosting on the backend server.
          </Panel>
        ) : null}

        {error ? <Panel tone="danger">{error}</Panel> : null}
        {notice ? <Panel tone="success">{notice}</Panel> : null}

        {canEdit ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 bg-slate-50 p-3">
            <div className="text-xs text-slate-600">
              JPEG, PNG or WebP · up to {formatSize(maxBytes)} each · select multiple
              files together.
            </div>
            <label
              className={`inline-flex min-h-10 cursor-pointer items-center rounded px-3 text-sm font-medium ${
                uploadDisabled
                  ? 'cursor-not-allowed bg-slate-200 text-slate-500'
                  : 'bg-[#232852] text-white hover:bg-[#1a1e3f]'
              }`}
            >
              <span>{uploading ? 'Uploading…' : 'Upload images'}</span>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                disabled={uploadDisabled}
                className="sr-only"
                onChange={(event) => void handleFiles(event.target.files)}
              />
            </label>
          </div>
        ) : null}

        {uploadStatus ? (
          <div className="flex flex-col gap-1 text-xs text-slate-700" role="status">
            <span>
              {uploadStatus} ({uploadPercent}%)
            </span>
            <div className="h-2 w-full overflow-hidden rounded bg-slate-200">
              <div
                className="h-full bg-[#232852] transition-all"
                style={{ width: `${uploadPercent}%` }}
              />
            </div>
          </div>
        ) : null}

        {images === null ? (
          <Busy label={COMMON.loading} />
        ) : images.length === 0 ? (
          <p className="py-4 text-center text-sm text-slate-600">
            No images uploaded for this product yet.
          </p>
        ) : (
          <ul
            aria-label={`Images for ${productName}`}
            className="grid grid-cols-2 gap-3 sm:grid-cols-3"
          >
            {images.map((image, idx) => (
              <li
                key={image.id}
                className="flex flex-col overflow-hidden rounded border border-slate-200 bg-white"
              >
                <button
                  type="button"
                  onClick={() => setPreview(image)}
                  className="aspect-square w-full overflow-hidden bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#232852]"
                  aria-label={`Open image ${idx + 1} of ${productName}`}
                >
                  <img
                    src={image.thumbnail_url ?? image.url}
                    alt={`${productName} image ${idx + 1}`}
                    className="h-full w-full object-cover"
                    loading="lazy"
                  />
                </button>
                <div className="flex items-center justify-between gap-1 px-2 py-1.5 text-xs text-slate-600">
                  <span>{formatSize(image.size_bytes)}</span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setPreview(image)}
                      className="rounded px-1.5 py-0.5 text-[#232852] hover:bg-slate-100"
                    >
                      View
                    </button>
                    {canEdit ? (
                      <button
                        type="button"
                        disabled={!online || busyDelete}
                        onClick={() => setDeleting(image)}
                        className="rounded px-1.5 py-0.5 text-red-700 hover:bg-red-50 disabled:text-slate-400"
                        aria-label={`Delete image ${idx + 1} of ${productName}`}
                      >
                        Delete
                      </button>
                    ) : null}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {preview ? (
        <Dialog
          open
          title={productName}
          onDismiss={() => setPreview(null)}
          actions={
            <>
              <a
                href={preview.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-10 items-center rounded border border-slate-300 px-3 text-sm text-[#232852] hover:bg-slate-50"
              >
                Open full size
              </a>
              <Button onClick={() => setPreview(null)}>{COMMON.close}</Button>
            </>
          }
        >
          <img
            src={preview.url}
            alt={productName}
            className="max-h-[65vh] w-full rounded object-contain"
          />
        </Dialog>
      ) : null}

      {deleting ? (
        <Dialog
          open
          title="Delete this image?"
          onDismiss={() => setDeleting(null)}
          actions={
            <>
              <Button onClick={() => setDeleting(null)}>{COMMON.cancel}</Button>
              <Button
                variant="danger"
                disabled={busyDelete}
                onClick={() => void confirmDelete(deleting)}
              >
                Delete image
              </Button>
            </>
          }
        >
          <p className="text-sm text-slate-700">
            This removes only this image from ImageKit and from {productName}. Other
            images and stock records are unchanged.
          </p>
        </Dialog>
      ) : null}
    </Dialog>
  );
}
