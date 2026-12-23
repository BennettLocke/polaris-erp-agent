# Product Bag Import

The product page owns **Add Bags** and **Bag Tasks**. The workbench no longer
starts a bag conversation. The legacy `POST /api/product/bag-upload` remains
available for compatible callers and still imports immediately.

## Workflow

Choose the rock-tea, black-tea or wide template and batch price/listing defaults.
Upload multiple PNG files or one ZIP (never mixed). Each PNG becomes a separate
task. Generation is serial across all batches. Inspect original, prepared, main
and detail images; edit product fields or crop/rotate/replace the original.
Select reviewed tasks and explicitly confirm publication.

No products or OSS objects are created during preview. Publication uploads two
images, then writes product data and task completion in one database transaction.
Repeating a confirmed request returns the same task/product rather than creating
another product. Existing SJ targets require an additional confirmation and an
unchanged-product fingerprint. A failed product read never supplies defaults for
an update. Actual SKU conflicts are errors, never silent renumbering.

Drafts belong to the authenticated native account. Sources and generated files
are under `data/generated/bag_import`, served only through ownership-checked
routes, not through the public upload directory. Reads do not extend retention;
editing and explicit queue/publication actions renew it for 24 hours. Expiry
releases draft number reservations and removes temporary files; published product
images are protected. Failed OSS attempts use narrowly scoped deterministic keys
and are cleaned without deleting pre-existing product media.

## Deployment

Back up the database and preserve production-only working changes first. Run:

```sh
.venv/bin/python scripts/migrations/migrate_bag_import.py
npm --prefix scripts/render/bag_template ci --ignore-scripts
.venv/bin/python scripts/ops/check_admin_dist.py
```

The migration adds only `bag_import_batch` and `bag_import_item`; existing
products, prices, stock and orders are not rewritten. It can be run repeatedly.
The already included `deploy/nginx/bag-upload.conf` grants the new prefix a
501MiB request envelope for this prefix; validate Nginx before reloading it.

Install `deploy/systemd/sjagent-bag-import.service` into `/etc/systemd/system`,
then reload systemd, enable/start the worker and restart the API. The API process
does not execute rendering. The separate worker polls durable task rows and
recovers unfinished rendering/previously confirmed publication after restart.
A MySQL advisory lock prevents concurrent renderers; a separate shared SKU lock
is held through number reservation and product transaction completion.

The renderer needs Python/Pillow/OpenCV, Node/resvg and CJK fonts, matching the
existing bag templates. The feature flag and product/image maintenance permissions
still apply. Bag imports alone allow PNGs up to 100MiB, batches/ZIPs up to 500MiB,
and 100 million pixels per source. ZIPs retain the 100-PNG/512MiB unpacked budget.
Other image/model/chat limits are unchanged. Original bytes are preserved; private
editor proxies and processing images are bounded to 6000px and 16 million pixels.
The browser reads the dedicated limits endpoint; the server rechecks all budgets.

## API

All responses use the existing `{code,data,msg}` envelope and require a web
session, product maintenance and image-upload permissions, and the bag feature.

- `GET/POST /api/product/bag-import/batches`: list own retained batches / create
  using multipart `files` (repeated PNGs) or `archive`, `request_id`, `bag_type`,
  `price`, `is_listed`.
- `GET /api/product/bag-import/limits`: PNG, ZIP, batch, pixel and file-count limits.
- `GET /batches/:id`: batch and ordered task snapshots.
- `PATCH/DELETE /items/:id`: revision-checked draft edits / removal.
- `POST /items/:id/source`: replacement PNG and revision.
- `POST /items/:id/generate`: explicitly regenerate a revision.
- `POST /batches/:id/commit`: `{items:[{id,revision}],confirm_updates}`. Returns
  queued publication state, not a fabricated success result.
- `GET /items/:id/files/:kind`: own source/editor/standard/main/detail with private cache
  headers. Asset URLs identify the actual generation, independently of draft revision.

Relative paths above share `/api/product/bag-import`.
Crop rectangles use normalized coordinates in the original after clockwise
90-degree rotation. `quad_points` contains four normalized `{x,y}` points in
top-left, top-right, bottom-right, bottom-left order, mutually exclusive with a
rectangle. Manual quadrilaterals use perspective rectification and bypass automatic
contour detection. Invalid/crossed/degenerate points are rejected. Zoom/pan are
editor-only and do not alter saved coordinates. Rotation/replacement clears prior
geometry. Price,
category and listing edits preserve generated previews; name, template and image
changes require regeneration. Original files are never overwritten.

### Preview Order and Physical Dimensions

Each selected task starts on Main, followed by Detail, Standard, and Source.
Only an explicit task selection resets this choice; polling and generation
completion do not interrupt the current view. A missing main image shows its
real processing/failure state and an explicit Source shortcut.
Failed image requests also expose retry and Source recovery without changing the
selected tab or fetching a full-size raw image in place of a failed editor proxy.

Task snapshots include resolved `dimensions_mm: {width,height}` and
`dimensions_custom`. PATCH accepts `dimensions_mm` as a numeric object or `null`
to resume template defaults. Dimensions are physical millimeters, not output
canvas pixels. Defaults are 55x150 for rock tea, 52x110 for black tea, and
65x130 for the independent wide-bag template. Wide-bag price remains 18 yuan/bundle.
Widths are 10..300mm, heights 30..500mm, with at most two decimals and an inclusive
height/width ratio of 0.5..10. Validation is shared by preparation and the CLI;
the browser uses equivalent exact hundredth-mm comparisons.

Custom dimensions stay with the task when changing templates. Noncustom sizes
follow the selected template. A physical size change invalidates the generated
preview while retaining manual/automatic source coordinates. Equivalent effective
sizes do not invalidate previews. Dimensions use the existing task JSON, with
legacy tasks resolving defaults; no table/schema migration is required.

Preparation uses roughly 10px/mm within existing working-image budgets. The
renderer receives paired `--width-mm`/`--height-mm` overrides, updates all size
labels and fits bag geometry into the original scene footprints without changing
canvas resolution or typography. Legacy callers that omit the new options retain
the original output. Dimensions do not change product colors, units, prices,
category rules or SKU numbering. Committed/expired tasks remain read-only.

### Independent Wide Template

The `wide` renderer (aliases `wide-bag`, `宽版`, `宽版泡袋`) has its own layout,
category label and 65MMx130MM annotations. Its standard image is 650x1300px;
main/detail bag geometry uses the same 1:2 aspect without changing the square
main-image canvas. Rock/black-tea defaults and their rendered SVGs are unchanged.
Custom task dimensions and the reset-to-default control continue to work.

The lower detail section follows the rock-tea composition: a large diagonal
opening closeup followed by an oversized diagonal bag-surface crop. Complete
bags at the top remain fully visible. Detail crop viewports have independent
position, angle and anchors; the source is uniformly scaled to fill those windows,
never squeezed into their aspect ratio. Changing physical dimensions keeps those
viewports in place while updating the source aspect and complete-bag sizes.

The main image retains a complete dimensioned bag on the left. On the right,
the enlarged bag is rotated -22 degrees and intentionally extends beyond the
scene's right/bottom edges. The scene clip protects the dimension guide and text;
custom sizes keep their true aspect without being shrunk back into full view.
The left product, guides and dimension labels share a 1.06 scale transform. The
right text block is moved down by 20 design pixels without moving the diagonal
product. Its inline specification border follows measured text width with 10px
padding on each side, including custom physical dimensions.
Wide product masks and close-up clips use square corners, including custom
dimensions. Tear notches and shadows are retained; specification label borders
and the rock/black tea templates keep their existing corner styles.

Successful draft rendering stores `render_template_version=wide-65x130-v4-square` in
the existing task JSON. Old generated wide drafts keep their files but are stale
until explicitly regenerated; both request admission and the publication worker
reject the old layout before OSS/product writes. Metadata-only edits cannot
bypass that guard. Existing committed tasks are not rewritten; an old committed
wide task without an explicit size or template version still displays its actual
legacy 55x150 size. Committed v1 tasks retain their 65x130 default size; old
uncommitted v1 full-bag, v2 upright-main and v3 rounded-main layouts require
regeneration as well.
No schema migration or automatic rewrite of formal products is performed.

### Fine-tune Automatic Boundaries

The detector can export the exact ordered corners used by its perspective warp.
The draft importer stores that record with the immutable source path and rotation;
it does not run detection again when the editor opens. Snapshots expose
`auto_quad_points` and `auto_quad_error`, separate from manually saved `quad_points`.
The original two-value Python preparation result and legacy CLI callers remain
compatible; only draft generation requests the optional geometry sidecar.

The editor prefers saved manual geometry, otherwise shows the detected corners.
Dragging, restoring automatic points or selecting four new corners only changes
the editor draft. The source preview is directly editable; no location dialog or
Apply step is required. The optional enlarged preview shares the same geometry
draft. Save persists edits without generation; Save and Regenerate holds the
mutation lock across both calls and uses the revision returned by Save. A failed
save never generates or navigates. A failed generation retains the saved draft
for explicit retry. Closing/switching tasks offers save, discard, or continue
editing; no editing operation publishes a product. Rotation/replacement clears the automatic record
and manual geometry. Price/category/listing changes do not turn automatic points
into manual points. Manual regeneration preserves the original detection record
and never silently reruns automatic cropping.

Some detections intentionally extend a little beyond the source and use edge
replication. Those exact points remain visible with a warning, not silently
clamped to a different boundary. Applying manual geometry requires all four points
to be inside the image and form a nondegenerate, noncrossing quadrilateral.
Malformed metadata is rejected rather than guessed. Legacy auto-cropped tasks
without a record can regenerate once to capture it; existing manual tasks can
continue editing their saved geometry. Old render attempts cannot replace newer
geometry because publication checks both task revision and worker token.

The source viewport can fit the whole image or focus the actual bag boundary,
including handles and context margin. Initial focus occurs once after loading,
never while dragging. Zoom/pan do not alter geometry. Automatic corners remain
display-only until an explicit geometry edit; price/category/listing edits do not
persist them as manual corners. Manual incomplete, crossed or outside points block
saving. Already published/expired tasks remain read-only. Concurrent revision
changes preserve but lock unsaved drafts until the user discards them and loads
the latest version. Status/validation slots have stable heights to avoid moving
the image under the pointer on the first edit.

Filename classification and SJ matching use the unmodified filename. Automatic
new titles remove variety markers and trailing duplicate counters, preserving
dimensions/internal numbers; manually edited titles keep their digits. Existing
SJ updates preserve their stored product name unless explicitly edited.

## Verification

### Dimension Annotation Updates

The importer treats `dimensions_mm` as physical specification labels, not an
instruction to re-detect, stretch or shrink the product. Saving a changed size
automatically queues the existing worker; no extra Generate click is required.
An unchanged numeric size remains a metadata-only save.

Full processing stores a `prepared_fingerprint` of source path, template,
rotation and crop/quad settings. Dimension-only refreshes reuse that exact
standard PNG and its automatic/manual boundary record. Current legacy previews
can seed the fingerprint only when their generated revision matches the saved
revision; stale geometry cannot be reused. Legacy custom-sized standards retain
their independent layout dimensions. Resetting labels to template defaults does
not change that saved layout.

The worker uses separate label-only renderer arguments. Original physical-size
CLI arguments remain supported for explicit layout work, but no longer force
the right-hand close-up completely into its scene. Template scene clips, image
positions, close-up crops and wide square corners remain authoritative.

While refreshing, snapshots expose `dimensions_updating` with existing queued /
preparing / generating statuses. Old assets remain available, but no commit is
allowed until the latest revision finishes. Failures preserve old files and
allow explicit retry. Edits during processing invalidate the previous worker
token and keep the latest request queued; stale outputs are discarded. Source,
template or boundary changes use full processing instead of the cached standard.
All state lives in existing task JSON; no schema migration is needed.

Run `tests/test_bag_import_*.py`, legacy bag/category/limit regressions and frontend
bag helper/browser checks, then the admin production build and resource checker.
`bag-import-inline-browser.cjs` replaces the previous dialog-based geometry and
automatic-geometry suites, covering inline, enlarged, revision and error flows.
Opt-in SQL tests use only `127.0.0.1:13319/sjagent_model_test`; renderer tests use
the bundled sample and temporary output. Never direct those integration tests at
production. Verify real OSS upload/cleanup against a disposable database, and
verify deployed drafts without publishing test products into the live catalog.
