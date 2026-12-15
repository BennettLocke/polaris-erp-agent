# Bubble-Bag Image Export

This feature packages saved product images only. It does not call giftbox
renderers, OCR, title generation, or OSS upload APIs. Giftbox routes and services
are unchanged. The product menu selects this flow only for `bag` / `bubble_bag`.

## API

- `GET /api/product/{sku_id}/bag-image-export/preview` returns saved main,
  optional color, and ordered detail images plus a manifest token.
- `POST /api/product/{sku_id}/bag-image-export/jobs` accepts only
  `manifest_token` and an idempotent `request_id`.
- `GET /api/product/bag-image-export/jobs?ids=...` reads up to 50 owned jobs.
- `GET /api/product/bag-image-export/jobs/{job_id}/download` streams the ZIP.

Every endpoint requires a logged-in web user and product-maintenance permission.
Job IDs use the separate `bix-` namespace. Account identity comes from the server,
not the request. Client-provided URLs and giftbox options are rejected.

## Image And Storage Rules

Main and detail images are required. Active media and saved SKU detail order are
combined without duplicate URLs. Deleted-media tombstones override stale legacy
URL arrays. Missing, corrupt, or unavailable images fail the entire job, rather
than producing an incomplete successful archive.

Only configured OSS/CDN storage hosts can be read. Private addresses, credentials,
nonstandard ports, redirects and non-image responses are rejected. PNG, JPEG,
WebP and GIF sources are validated before packaging.
All exports use JPEG. Existing main/color JPEGs remain unchanged; other formats
are converted with quality 95, no chroma subsampling, and white behind alpha.
Each detail image is cut horizontally into two JPEGs, in top-to-bottom order;
no resizing or stored-product edits.
Archives contain image files only, grouped as main / color / detail. No HTML,
text, source code, regenerations or product writes are performed.

Limits: 100 images, 50MB per image, 200MB per archive; two packaging workers,
eight active jobs. Terminal jobs expire after 30 minutes, with periodic cleanup,
at most 20 retained terminal jobs and a 1GB archive budget. Downloads open their
file under the ownership lock, so expiry cannot invalidate an active stream.
Server restarts invalidate jobs; browser history then marks them expired.

Batch preview/start use `POST /api/product/bag-image-export/batch/preview` and
`POST /api/product/bag-image-export/batch/jobs` with `product_ids` (1-20 products).
Start also requires the preview manifest and request ID. Each SPU is selected
once; the final archive contains one title-and-SPU folder per product, no nested
ZIPs. Any failure discards the incomplete batch. Batch output is capped at 500MB.

The browser uses account-scoped localStorage and independent batch polling. The
existing task window is shared only as a view. Completed jobs require an explicit
download click; restoring history never downloads files automatically.

## Verification

Run `python -m unittest tests.test_bag_image_export
tests.test_bag_image_export_jobs tests.test_bag_image_export_api -q`, the frontend
`bag-image-export*.test.cjs` checks, and the admin production build. The local
fixture browser suite `bag-image-export-live-browser.cjs` checks 1280, 1920, 2560
and 390px widths, manual download, restored expiration and the unchanged giftbox
entry. Production acceptance reads existing bag images and uses temporary
archives only; it must never create test products or write OSS objects.
