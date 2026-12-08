# Project: Inkwell, a Procreate-style drawing app for artists

Raster painting app for Windows desktop with a pen tablet (Wacom/Huion/XP-Pen).
Tauri 2 + Svelte 5 + TypeScript + Vite. Package manager: YARN (never npm or pnpm).

## Commands
- Install: `yarn`
- Typecheck: `yarn check`
- Build: `yarn build`
- Dev: `yarn tauri dev`

## Working rules
- Work in small steps. Do only what the current prompt asks. Do not refactor
  unrelated files or add features that were not requested.
- After each step run `yarn check`. Fix all errors before continuing.
- If a command fails, read the full error, then fix the cause. Do not guess.
- Do not ask questions. Pick the simpler option and record it in README.md
  under "Decisions".
- Commit at the end of each prompt with a clear message.

## Code rules
- Svelte 5 runes ONLY: $state, $derived, $effect, $props. No `$:`, no stores,
  no `export let`.
- TypeScript strict. No `any` without a comment explaining why.
- Pointer Events only. Use getCoalescedEvents() for strokes. Call
  setPointerCapture on pointerdown.
- Drawing logic lives in src/lib/engine (plain TS, no Svelte imports).
  Svelte components only render UI and forward input.
- No allocation in hot paths (pointermove, stamping). Reuse buffers and objects.
- Pixels are the source of truth. Each layer is an OffscreenCanvas.
- Renderer sits behind an interface so WebGL2 can replace Canvas 2D later.
- Name coordinates explicitly: docX/docY (canvas pixels), screenX/screenY.

## Windows / pen rules
- CSS on the app root: touch-action: none; user-select: none;
  overscroll-behavior: none. Prevent the default context menu.
- Block WebView2 browser behaviors that interfere: Ctrl+wheel page zoom,
  F5/Ctrl+R reload (in production builds), and pinch zoom.
- Input is pen and mouse. Touch is ignored for drawing.
- Pen: use event.pressure, tiltX, tiltY. Pen eraser end (event.buttons & 32)
  switches to the eraser while in use.
- Pen hover (pointermove with buttons === 0 and pointerType "pen") must update
  the brush cursor.
- Pen barrel button (event.button === 2 / buttons & 2) must not open a context
  menu.

## Folder layout
src/lib/engine/   pure TS: viewport, brush, history, renderer
src/lib/state/    Svelte rune state classes (*.svelte.ts)
src/lib/ui/       Svelte components
src-tauri/        Rust side, keep minimal

## Out of scope unless asked
Vector tools, text, animation, cloud, accounts, mobile.

## Brush system rules
- Brushes are data: BrushPreset objects in src/lib/engine/brushes/presets.ts.
  Never hardcode behavior for a specific brush name in the engine.
- Tips are procedural (generated on OffscreenCanvas), cached, and rebuilt only
  when their inputs change. Tint cached tips per color, not per stamp.
- Per-stamp work must not allocate. Use a seeded PRNG (mulberry32) for jitter
  so strokes are deterministic and undo/redo-safe.
- Tablet performance matters: target 60fps with size 200px at 10% spacing.

## Layer rules
- Layer model lives in src/lib/engine/layer.ts and document.ts. UI never touches
  layer canvases directly; it calls Document methods.
- Layers have stable string ids (never use array index as identity).
- Every layer operation (add, delete, duplicate, reorder, rename, property
  change, merge, clear) must push a HistoryEntry { undo(), redo() }.
- Max 20 layers. Reject extra with a visible message.
- Layer thumbnails are cached and regenerated only when that layer is dirty.
- Never draw on a locked or hidden layer; show a brief toast instead.

## Saving rules
- File format code lives in src/lib/engine/project/ (pure TS, no Tauri imports).
  Tauri filesystem access lives only in src/lib/storage/.
- The manifest has a `version` field. Loaders must reject unknown newer versions
  with a clear error and never crash or partially load.
- Never write a project file directly. Write to `<name>.tmp`, then rename.
- Encode layers one at a time (never hold all raw ImageData at once). Cache each
  layer's PNG bytes keyed by layer.dirtyVersion.
- Loading validates everything (manifest shape, layer file exists, image size
  matches document size, layer count <= 20) before replacing the open document.
- Android: use app data directories only unless a prompt says otherwise. Check
  current Tauri 2 plugin docs for Android behavior before using a plugin API.

## Flip rules
- Flipping changes pixels and is a history entry. The view/viewport is never
  mirrored.
- Flip methods live on Document. UI calls them, never touches layer canvases.
- A flip is its own inverse: undo() and redo() both rerun the same flip.
  bytes = 0.
- Reuse one document-sized temp canvas for flipping. Never allocate per call.
- Bump layer.dirtyVersion on every layer touched.
- Ignore flip requests while a stroke is in progress.

## Stabilization rules
- Stabilizer lives in src/lib/engine/stabilizer.ts (pure TS, no Svelte).
- It runs in SCREEN space on raw pointer samples, before screenToDoc.
- Time-dependent filters must use event.timeStamp deltas, never per-event
  constants (event rates differ between devices).
- No allocation per sample: use preallocated ring buffers and a reusable output
  array.
- Points emitted after pointerup (catch-up) must be included in the stroke's
  dirty rect before the history snapshot is finalized.
- Stabilization applies to every drawing tool (brush, eraser, smudge, blur).

## Selection rules
- Selection code lives in src/lib/engine/selection/ (pure TS, no Svelte).
  UI calls Document/Selection methods only.
- The selection is a document-sized 8-bit alpha mask (OffscreenCanvas) plus a
  cached bounding box and a cached outline (line segments). Rebuild the outline
  only when the mask changes.
- Every drawing tool clips its stroke by the mask before committing to a layer,
  and the live preview must match the committed result.
- Transforms work on a floating canvas lifted from the layer. Keep the original
  floating canvas until commit and resample from it only once, never repeatedly.
- Handle hit areas are defined in SCREEN pixels (at least 44px), not document
  pixels.
- Selection changes, transform commits, cut, delete and fill are history entries.
  Snapshot only the changed bounding region, never the whole document.
- Locked layers refuse pixel changes with a toast. Alpha lock is respected on
  commit.
- pixel flips (flipDocument) must also flip the mask.
- No allocation in pointermove paths (lasso points use a growable preallocated
  buffer).

## Import rules
- Image import code lives in src/lib/engine/importImage.ts (pure TS, no Svelte,
  no Tauri). The file picker lives in the UI layer.
- Imported images always become NEW layers. Never draw onto an existing layer.
- Decode with createImageBitmap, close the bitmap after drawing, and never keep
  full-size copies around.
- Reject or downscale oversized images before allocating canvases. Never let a
  bad file crash the app; show a toast.
- One import = one history entry (layer add with its pixels).
- Respect the 20-layer cap.

## Color rules
- Color math lives in src/lib/engine/color.ts (pure TS). Color state lives in
  src/lib/state/color.svelte.ts. UI never converts colors itself.
- HSV (h 0..360, s 0..1, v 0..1) is the source of truth. RGB and hex are
  derived. When s = 0 or v = 0, setting RGB/hex must preserve the current hue.
- All colors are sRGB. The engine receives colors as {r,g,b} 0..255 integers.
- Color picker interactions use Pointer Events with capture, work with pen and
  mouse, and never allocate per move.
- Eyedropper reads only a tiny region (max 9x9) through a reusable small canvas
  created with willReadFrequently: true. Never getImageData the full document.
- Throttle eyedropper sampling to one per animation frame.
- Eyedropper never changes pixels or history. Picking does not add to undo.
- Recent colors are recorded on stroke commit, not on every color change.

## Reference view rules
- Reference windows are DOM overlays (src/lib/ui/ReferenceWindow.svelte), never
  drawn into the document, history, layers or exports.
- Reference state lives in src/lib/state/references.svelte.ts. Max 4 windows.
- Decode with createImageBitmap, cap at 4096 px per side, close bitmaps on
  window close. Keep the original Blob only for persistence.
- Windows must not intercept pointer events outside their own box. Header and
  resize handle hit areas are at least 44px.
- All drag, resize, pan and zoom interactions use Pointer Events with capture
  and work with pen, mouse and touch.
- Reference files are stored in the project folder (references/<id>.<ext> plus
  references.json). Never modify the .inkwell zip format for them.
- Reference windows are clamped inside the app window and re-clamped on resize
  or rotation.