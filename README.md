# Inkwell

A Procreate-style raster drawing app for artists, built with Tauri 2, Svelte 5,
TypeScript, and Vite. Target platforms are Windows, Mac, Linux desktop with a pen tablet and
Android tablets.

## What's implemented

- A 2048x2048 scratch document at startup, user-created canvases from 64x64 to
  4096x4096, and loaded projects at any size the format accepts. Every document
  starts with a white Background layer and a transparent drawing layer.
- Viewport pan, 0.1x–32x zoom, rotation, fit-to-window, and pixelated
  magnification above 2x.
- Stamp-based pressure brush driven by data-driven brush presets, with stabilized
  input, procedural round/flat/bristle/chalk/splatter tips, paper grain masking,
  eraser mode, and an in-progress stroke buffer.
- Brush library picker grouped into Pens, Pencils, Paint, Tools, and Eraser, with
  cached live stroke previews and per-category selection memory.
- WebGL2 GPU live-stroke preview for plain/solid brush and eraser strokes:
  `StrokePreviewSink` feeds tip masks and packed stamp parameters to instanced
  GPU quads into the GPU stroke texture without per-stamp Canvas2D drawing or
  per-frame stroke uploads. Grain, selection-clipped, smudge/blur, and Canvas2D
  fallback strokes keep the CPU path.
- Smudge and Blur tools that modify the active layer directly, with exact
  dirty-rect undo snapshots.
- A layer model with stable string ids, visibility, lock, alpha lock, opacity,
  11 blend modes, clipping, and per-layer dirty versions.
- Locked and hidden layers refuse strokes and show a toast; alpha lock confines
  paint to existing pixels, blocks erasing, and limits smudge/blur to existing
  pixels.
- Undoable layer operations: add, delete, duplicate, reorder, property change,
  clear, and merge down, capped at 20 layers.
- Undoable pixel flips for the whole canvas or a single layer, from the top bar,
  the layer menu, and Ctrl/Cmd+Shift+H / Ctrl/Cmd+Shift+V.
- Layer compositing with opacity, blend modes, visibility, and clipping, cached
  so pan, zoom, and rotation redraw the cache.
- WebGL2 renderer (preferred when the device supports document-sized WebGL2
  textures, with the Canvas2D renderer as fallback): layers, the stroke preview
  buffer, floating transforms, and the document composite live in GPU textures;
  layer blend modes and clipping are evaluated in a single-pass shader, dirty
  document regions upload as 256 px tiles, shadow and selection/transform
  overlays render on the GPU, and eyedropper/thumbnail reads use small GPU
  readbacks. Add `?renderer=2d` to the URL to force Canvas2D. WebGL context loss
  is recovered by reinitializing resources and re-uploading layers.
- In-progress strokes preview through the active layer's opacity, blend mode,
  and clipping, including an erased preview for the eraser.
- Generalized undo/redo: every history entry exposes a label, byte cost, and
  undo/redo actions, capped at 50 entries or 200 MB.
- A document change event that the renderer subscribes to for redraws.
- A Procreate-style layers panel opened from the top bar: cached thumbnails,
  active-layer highlight, rename, duplicate, clear, merge down, delete, lock,
  alpha lock, clipping, opacity and blend controls, and drag-to-reorder.
- Keyboard layer shortcuts (Ctrl/Cmd+Shift+N, Ctrl/Cmd+J, Ctrl/Cmd+E, Delete)
  and a layer-count guard in the panel header.
- Image import from the layers panel (PNG, JPEG, WebP, multiple files) and
  drag-and-drop onto the canvas on desktop and web. Every image becomes a new
  layer above the active one, centered and scaled to fit, with one undo step
  for the layer and its pixels.
- Oversized imports are downscaled during decoding (50 MB file cap, 8192 px
  sides, 33 megapixels), invalid files fail with a toast, and large files show
  an "Importing image..." message while they decode.
- A persisted "Adjust after import" toggle in the layers panel header menu
  (default on) starts a floating transform on single-file imports. Multi-file
  selections skip the transform.
- One import flow for the top-bar "Import image" button, image drag-and-drop,
  and the layers panel: a chooser sheet offers "As layer(s)", "As reference",
  and "Cancel" plus a persisted "Remember my choice" toggle. "As reference"
  opens a floating reference window per file.
- Floating reference windows (up to 4) as non-modal DOM overlays: a canvas
  view with pan, anchored wheel zoom, two-finger pinch, flip, grayscale,
  0.1-1 opacity, header drag, corner resize, minimize-to-tab, position lock,
  fit, import-to-layer, and top-bar Reference / Hide all buttons (Shift+Tab).
- Reference-window eyedropper: while the eyedropper tool is active, hovering or
  picking inside a reference samples its original bitmap colors (1/3/5/9 px
  average, un-premultiplied) with the same loupe, even when grayscale is on, and
  never pans the image.
- Reference persistence per project: original image blobs plus a validated
  `references.json` are debounced one second and written atomically into the
  project folder, restored when the project opens, copied by Duplicate, and
  removed with Delete. Corrupt references are skipped with a console warning.
- A dev-only reference self-test that saves two windows, reloads them and their
  settings, then corrupts one image and checks the project still opens with the
  other.
- A dev-only import self-test that round-trips a transparent PNG, a 3000 px
  photo, and an invalid file through import, undo, and redo.
- An in-memory `.inkwell` project format: validated manifest, cached PNG layer
  encoding, a flattened thumbnail, zip packing, and a loader that builds a new
  document without touching the open one.
- A dev-only project round-trip self-test that saves a three-layer document,
  loads it back, and compares layer properties and pixel hashes.
- Project storage in the app local data folder (`projects/<id>/`) with
  `project.inkwell`, a separate gallery `thumbnail.png`, and `meta.json`, all
  written through temp files and renamed into place.
- A browser storage adapter backed by IndexedDB with the same project,
  reference, and gallery operations, plus browser downloads for PNG, JPG, and
  `.inkwell` exports and a hidden file input for project import.
- Installable PWA for the web build: a web app manifest with regular and
  maskable icons, a Workbox service worker that precaches the app shell for
  offline launches, an in-app Install banner, an offline-ready notice, and a
  Reload banner when a new deployment is waiting. Tauri builds never register
  the service worker.
- Discord-only account sign-in against a PocketBase server: a top-bar Account
  menu, manual OAuth2 redirect/code exchange shared by desktop and web (redirect
  to Discord, return to the app origin with `?code&state`, PKCE exchange through
  PocketBase), cached sessions refreshed on launch, and a PocketBase migration
  that configures the `users` collection for Discord OAuth2 only. Cloud project
  storage and collaboration use this account.
- Both desktop and web builds support the same cloud/realtime features: stored
  sessions refresh on load, cloud projects use PocketBase over HTTPS, presence/
  locks/tiles/previews use the WebSocket room URL (use `wss://` on HTTPS pages),
  and local projects stay on disk (desktop) or IndexedDB (web). Production
  builds bake in `VITE_POCKETBASE_URL` and `VITE_ROOMS_URL` from
  `.env.production` and the GitHub workflow env.
- Cloud projects (Phase 2): the gallery has Local and Cloud tabs. Signed-in
  users can create cloud projects, open them, rename/delete their own, share
  with editor or viewer invite codes, and join a project with a code. Cloud
  projects autosave their `.inkwell` snapshot and thumbnail to PocketBase,
  fetch protected thumbnails through short-lived file tokens, and viewers open
  read-only (drawing tools refuse with a toast; pan/zoom still work). Local
  projects and their autosave are unchanged.
- Realtime collaboration rooms (Phase 3): opening a cloud project while signed
  in joins a WebSocket room via PocketBase auth and membership checks. The top
  bar shows live presence, remote cursors render on the overlay, the active
  layer is shared, layer metadata changes sync to peers, per-layer edit locks
  auto-acquire for the active layer (shown as badges in the layers panel), and
  locked layers refuse drawing with a toast. Cloud saves notify peers with a
  "saved changes" toast. Viewers join read-only without locks.
- Realtime pixel sync and live previews (Phase 4): local pixel edits publish
  affected 128 px PNG tiles to the room; peers apply them to the matching layer
  without local undo entries, including undo/redo, flips, selection edits,
  clears, merges, and transforms. Late joiners load the PocketBase snapshot
  plus the room's current tiles, acknowledged tile versions prevent duplicate
  or stale reapplication, and in-progress strokes show a translucent remote
  preview trail on the overlay until committed tiles arrive.
- Autosave four seconds after the last change, plus saves when the window is
  hidden or unloaded, Ctrl+S, and a manual Save button.
- A top-bar save status ("Saved", "Saving...", "Unsaved") and a Gallery button.
- A full-screen project gallery shown at app start: responsive cards with
  checkerboard thumbnails, names, modified dates, the most recent project
  highlighted, and per-card rename, duplicate, and delete actions.
- A New-project dialog with 1024, 2048, 3072x2048, and 4096 presets plus custom
  sizes from 64 to 4096, a per-layer memory estimate, and a large-canvas warning.
- Opening a project saves the current one first, decodes with a loading
  indicator, fits the new document to the screen, and disposes the old document.
- Full-size PNG export (transparent or white background), JPG export with a
  0.5-1.0 quality slider, and `.inkwell` project export from a top-bar menu.
- Project import from the gallery: validates the file, saves it under a new
  project id, and opens it without overwriting anything.
- A dev-only layer undo self-test that checks every layer operation, undo, and
  redo against layer state and pixel hashes.
- A dev-only flip self-test that checks exact mirrored pixel positions, double
  flips, undo/redo, and stroke/flip ordering.
- Minimal UI: translucent top bar (brush/eraser, undo, redo, canvas flips,
  color), vertical size and opacity sliders, a hue-ring color panel, and a
  brush-size cursor.
- A hue-ring color panel with an inner saturation/brightness square, H/S/B
  sliders, a hex field, current/previous swatches, 20 recent colors, and 30
  saved swatches. Recent colors are recorded on stroke commit and persisted with
  the saved swatches in localStorage.
- A single HSV color state (`src/lib/state/color.svelte.ts`) with derived RGB and
  hex, used by the brush engine, selection fill, and the color panel. Pure
  conversion and hex-parsing helpers live in `src/lib/engine/color.ts`.
- A dev-only color self-test that round-trips 1000 random RGB colors through
  HSV, checks hue retention across black and white, and covers hex parsing edge
  cases.
- An eyedropper tool with 1, 3, 5, and 9 px sampling, all-layers or
  current-layer sources, a live magnifier loupe, keyboard `I` and hold-`Alt`
  activation, and an options popover on the top-bar button.
- Press-and-hold picking: holding a brush, smudge, or blur stroke still for
  450 ms (within 6 screen px) cancels the stroke and picks the color under the
  pen. The canceled stamp leaves no pixels, no history entry, and no autosave.
  Quick dots and moving strokes stay normal strokes.
- Persisted "Hold to pick color" (default on) and "Barrel button picks color"
  (default off) options in the eyedropper popover. The barrel-button pick works
  while the pen button is held and never opens a context menu.
- A dev-only eyedropper self-test that checks blended/opacity compositing,
  active-layer sampling, 50% alpha unpremultiplied RGB, clamped corners,
  composite refresh after a document change, and simulated 500 ms hold versus
  fast-stroke pointer gestures.
- Pen and mouse drawing; touch gestures for pan, pinch zoom, rotate,
  two-finger tap undo, and three-finger tap redo.
- Pen and mouse input routed through a screen-space stroke stabilizer with off,
  smooth, average, and rope modes, per-preset settings, light pressure/tilt
  smoothing, midpoint curve rounding, and pointer-up catch-up.
- A stabilization popover in the top bar, opened from a wave icon that shows the
  current amount: mode segments (Off, Smooth, Average, Rope), a 0-100% amount
  slider with a 44 px hit target, a catch-up toggle, a show-rope toggle, and
  "Reset to brush default".
- A rope guide overlay while drawing in rope mode: a 1 px, 60% opacity line from
  the stabilized brush position to the pen, plus a dot at the pen. It lives on a
  separate overlay canvas and never touches the document or history.
- Every brush preset defaults to stabilization Smooth 20% (catch-up on), with
  a per-brush override that survives brush and tool switches, and persistence
  of every brush's override plus the show-rope setting in localStorage. Alt+[
  and Alt+] change the amount by 5%.
- A dev-only stabilizer self-test that feeds a noisy 240 Hz circle through every
  mode at four amounts and checks jitter reduction, catch-up accuracy, buffer
  reuse, and duplicate/NaN handling, plus an integration check that a stabilized
  stroke undoes to the exact pixels.
- A document-sized selection mask with replace/add/subtract/intersect combine
  modes, select all, deselect, invert, feather, a tolerance/contiguous magic
  wand (active layer or flattened composite), a cached marching-squares
  outline, and undoable snapshots of only the changed bounds. Canvas flips
  mirror the selection along with the pixels.
- Rectangle, ellipse, lasso, and magic-wand selection tools with a live drag
  overlay and marching-ants outline. Brush, eraser, smudge, and blur are clipped
  to the mask in both the live preview and the committed pixels, and stroke
  history rectangles are intersected with the selection bounds.
- Floating-selection transforms: lift masked pixels, move/scale/rotate from
  eight handles plus a rotate handle, flip H/V, nudge with arrow keys, and
  commit or cancel. Commit updates the layer and selection mask in one undoable
  step; cancel restores the layer exactly.
- A selection hardening self-test covering clear, fill, cut, paste, duplicate,
  transform, invert, feather, flips, and layer deletion through undo/redo, plus
  locked/hidden refusals, missing-layer cancel, clamp-to-document, document
  disposal, repeated-cycle memory, and a 4096x4096 performance report.
- A bottom-center selection bar with rect/ellipse/lasso/wand shapes, four
  combine modes, wand tolerance/contiguity/sample controls, select all,
  deselect, invert, feather, transform, and an Edit menu for clear, fill, cut,
  copy, paste, and duplicate-to-layer. While transforming it switches to
  uniform/snap/flip/cancel/done controls.
- Clipboard edit operations for selections: clear pixels, fill with the current
  color, copy (in-app plus best-effort PNG system clipboard), cut as one history
  entry, paste into a new layer centered on the view, and duplicate selected
  pixels to a new layer. Selection and edit shortcuts are wired for select all,
  deselect, invert, copy, cut, paste, clear, transform, wand, marquee, brush,
  and eraser.

## Requirements

- Node.js and Yarn
- Rust (stable) with the Tauri prerequisites for your platform
- For Android: Android Studio or the Android SDK command-line tools, Android
  SDK Platform 37.0 (`platforms;android-37.0`), build-tools 37.0.0, NDK r27, and
  a JDK 17+ with `JAVA_HOME`, `ANDROID_HOME`, and `NDK_HOME` set

## Run on desktop

```sh
yarn
yarn tauri dev
```

### Install as a web app (PWA)

`yarn build` writes the static site to `build/` with `manifest.webmanifest`,
`sw.js`, and the icons in `static/icons/`. Serve that folder over HTTPS (or
localhost, for example with `yarn preview`) and use the browser's Install
action or the in-app Install banner to install Inkwell as a standalone app.
The app shell and local projects (IndexedDB) work offline; Discord sign-in,
cloud projects, and realtime rooms still need a network connection. When a
new build is deployed, the running app shows a Reload banner instead of
reloading in the middle of a stroke.

### Discord sign-in (Phase 1) and cloud projects (Phase 2)

Desktop and web builds sign in with Discord through a PocketBase server using
the same full-page redirect flow. See
[`server/pocketbase/README.md`](server/pocketbase/README.md) for the Discord
application setup (register exact redirect URIs: `http://localhost:1420/` for
dev, the production web origin such as `https://your-web-app.example.com/`,
and `http://tauri.localhost/` for Windows desktop production), required
environment variables, and how to run PocketBase. The app talks to
`http://127.0.0.1:8090` by default in dev; production builds read
`VITE_POCKETBASE_URL` and `VITE_ROOMS_URL` from `.env.production` (also set in
`.github/workflows/build.yml`). Local overrides go in `.env` or shell env.

The desktop app's redirect returns to its own webview origin (`http://localhost:1420/`
in dev, `http://tauri.localhost/` in a Windows production build). No Rust OAuth
listener is started. A hosted web build needs HTTPS PocketBase and a `wss://`
room URL; the production build uses `build/` (SPA fallback `index.html`).

### Realtime rooms (Phase 3–4)

Start the room service alongside PocketBase (see
[`server/rooms/README.md`](server/rooms/README.md)):

```sh
cd server/rooms
yarn install
node index.mjs
```

It listens on `ws://127.0.0.1:8091/ws` by default and checks tokens/membership
against `POCKETBASE_URL` (default `http://127.0.0.1:8090`). Set
`VITE_ROOMS_URL` before building/running the app to use another room endpoint.

## Run on Android

Initialize the Android project once (writes `src-tauri/gen/android`):

```sh
yarn tauri android init
```

On Windows, enable **Developer Mode** (Settings → System → For developers)
before building. Tauri links the compiled Rust library into the Android
project with a symbolic link, which Windows only allows in Developer Mode.

Connect a physical tablet with USB debugging enabled (or start an emulator),
then run:

```sh
yarn tauri android dev
```

Build an installable APK:

```sh
yarn tauri android build
```

## Checks

```sh
yarn run check
yarn build
```

`yarn run check` is used because Yarn 1 reserves `yarn check` for its own
lockfile integrity command.

## AI Disclaimer

I had leftover opencode go credits so this was a project I created as an experiment. The architecture of the app was planned, overviewed and checked by me.

## Decisions

- The initial view fits the whole opened document with 48 px padding.
  Later window resizes keep the current view instead of refitting.
- Wheel zooms around the cursor; Alt+wheel rotates around the cursor;
  Space+left-drag pans.
- Two touch pointers drive pan, pinch zoom, and rotation together. A single
  touch pointer does nothing.
- Zoom is clamped to 0.1x–32x. Layers switch to nearest-neighbor sampling
  above 2x zoom.
- The initial brush is Dip Pen. Each preset supplies its own size, opacity,
  flow, spacing, hardness, dynamics, grain, stabilization, and blend defaults.
- Mouse pressure is fixed at 0.5; pen pressure comes from the pointer event.
  Touch never draws, and touch is ignored while a pen is down.
- Flow is applied per stamp. Opacity is applied once when the completed stroke
  buffer is composited onto the active layer.
- Input is stabilized in screen space before `screenToDoc`, so brush presets
  no longer smooth positions themselves.
- Eraser strokes use destination-out on the active layer. During an eraser
  stroke, a scratch copy of the active layer is composited with the stroke
  buffer so the preview shows the erased result.
- History snapshots the before/after pixels of the stroke dirty rectangle at
  pointerup. The active layer is untouched until then, so no earlier copy is
  needed. Undo/redo is ignored while a stroke is in progress.
- History keeps a single undo/redo stack capped at 50 entries or 200 MB of
  snapshot data, dropping the oldest entry first. New strokes discard redo.
- `HistoryEntry` is `{ label, bytes, undo(), redo() }`. `StrokeEntry` keeps the
  old dirty-rectangle pixel snapshot; layer operations use a small entry that
  captures exact closures, so undo restores the same `Layer` objects and pixel
  copies. `Document` pushes those entries itself whenever a history is attached.
- Layer ids are `layer-N` strings from a monotonic counter, so they are never
  reused. Layer names use their own `Layer N` counter; duplicates are named
  `<name> copy`.
- `addLayer(afterId)` inserts above that layer, or above the active layer when
  omitted, and returns the new layer. Hitting the 20-layer cap returns `null`
  without a message yet; the layer UI will toast it when it lands.
- `removeLayer` refuses to drop the last layer, `clearLayer` and `mergeDown`
  refuse locked layers, and `mergeDown` requires a layer below. These return
  `false`; the UI will report them later.
- `updateLayer` stores the full editing-property snapshot before and after the
  change, which is equivalent to storing only the changed fields and keeps
  undo/redo a plain assignment.
- `mergeDown` flattens the upper layer onto the lower using the upper layer's
  opacity and blend mode; clip masks are not applied yet.
- The renderer composites the stack bottom-to-top into a document-sized canvas,
  then draws that canvas through the viewport matrix. A group is one non-clipped
  layer plus the clipped layers directly above it; the base is drawn into a group
  temp, each clipped layer is drawn into a clip temp and masked with
  `destination-in` against the base layer's alpha, then the masked result is drawn
  into the group with the clipped layer's blend and opacity. The group is
  composited with the base layer's blend and opacity.
- A clipped layer with no non-clipped layer below renders normally, and hiding a
  base hides its clipped group. Solo layers draw straight into the document
  composite; group and stroke temps are allocated once per document size.
- The composite is rebuilt only when the layer signature changes: layer ids,
  order, visibility, clipping, `dirtyVersion`, rounded opacity, blend mode, or
  the active layer. Any frame with an active stroke recomposites. Pan, zoom, and
  rotation only redraw the cached composite.
- In-progress strokes are combined with their layer on a temp so the layer's
  opacity and blend mode apply to the stroke once. The eraser preview subtracts
  the stroke with `destination-out`; erasing a base also subtracts from its
  clipped layers in the preview.
- `BrushEngine.begin` returns `false` for a locked or hidden active layer, or for
  an eraser on an alpha-locked layer, and reports the reason through a notice
  callback. `ViewportInput` then skips pointer capture and the stroke, so a
  blocked press draws nothing. The page shows notices with a `$state` message and
  a 1.5 s timeout in `Toast.svelte`.
- Alpha lock commits strokes with `source-atop`, so paint only lands on existing
  pixels, and takes precedence over a preset's multiply blending. The renderer
  preview uses the same operation on its temp, so preview and commit match.
  Erasing is refused with "Alpha lock blocks erasing".
- Smudge and blur stamps also use `source-atop` under alpha lock, so they move or
  soften existing pixels without adding alpha. Lock and hidden checks apply to
  them like any other stroke.
- `dirtyVersion` bumps when a stroke commits, on direct-tool commit, and in
  `StrokeEntry` undo and redo, so cached thumbnails always invalidate.
- `src/lib/state/layers.svelte.ts` mirrors the document stack with `$state.raw`
  and re-syncs from `Document.onChange`, bailing out when nothing visible changed
  so stroke ticks do not churn the UI. The page attaches and detaches it inside
  `untrack`, because syncing writes state from the effect that also reads it.
- The layers panel is rendered inside the top bar, anchored to the right edge
  (300 px, max 70 vh). Keeping it in the top bar lets the existing outside-tap
  and Escape handling close it; the panel opts into pointer events only on its
  own box.
- Thumbnails are cached per layer id and `dirtyVersion` in the state module,
  drawn immediately on first sight and otherwise 150 ms after a change, at most
  96x96. The row renders a CSS checkerboard behind the cached canvas, so UI
  components never read layer pixels.
- The opacity slider previews with `Document.previewLayer` (no history), then on
  release the wrapper restores the drag-start value and calls `updateLayer` once,
  so one undo restores the whole drag. Blend changes push one entry immediately.
- Rename is inline in the row: Enter or blur commits, Escape cancels without
  closing the panel. The row menu disables Merge Down and Clip on the bottom
  layer and Delete on the only layer; other failures report through the toast.
- Adding a layer inserts above the active layer. At 20 layers the add button
  keeps working but shows "Layer limit reached (20)" through the shared toast.
- Reordering drags from the right-side handle with pointer capture, shows an
  insertion line in display order, and only calls `moveLayer` on release. The
  target document index is `count - 1 - gap` because the list is reversed.
- Layer shortcuts live on the window: Ctrl/Cmd+Shift+N adds above the active
  layer, Ctrl/Cmd+J duplicates it, Ctrl/Cmd+E merges it down, and Delete clears
  it. Delete only fires when focus is on the page body, so typing in a field or
  using a focused control cannot clear a layer. Blocked actions use the same
  toasts as the panel.
- The panel header shows `count/20`. "+" and Duplicate are disabled at the cap;
  the keyboard shortcuts still report "Layer limit reached (20)".
- The dev self-test builds an isolated 64x64 document with alpha-holed pixels,
  runs rename, opacity, blend, add, duplicate, clear, reorder, merge down, and
  delete, snapshots layer state plus an FNV pixel hash after each step, then
  undoes all and redoes all, logging PASS/FAIL per operation. It runs from
  `?selftest` or F3 and only in dev builds.
- Merge-down undo stores the lower layer's `ImageData` instead of a canvas copy,
  so restoring alpha-edited pixels is bit-exact.
- `Document.onChange(cb)` returns an unsubscribe function. The page subscribes
  the renderer and routes brush progress through `emitChange`; history undo and
  redo also emit one change after the entry runs.
- Two-finger tap undoes and three-finger tap redoes. Two-finger navigation waits
  for 10 px of movement before it starts, so a tap does not move the view.
  Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z also undo/redo.
- Tool state lives in `src/lib/state/tools.svelte.ts`. UI components bind to it,
  and the page syncs it into the plain-TS brush engine.
- The UI layer ignores pointer events outside its actual controls. The top bar,
  slider hit areas, and color popover opt back in individually.
- The brush cursor appears for pen hover and mouse movement and is hidden for
  touch. The native pointer is hidden over the canvas so the ring replaces it.
- Brush behavior is data: `BrushPreset` objects live in
  `src/lib/engine/brushes/presets.ts`, and the engine reads only the active
  preset plus the user's size, opacity, and color. The library has 19 presets
  across Pens, Pencils, Paint, Tools, and Eraser; Dip Pen is the initial brush.
- Jitter reduces values: `sizeJitter` and `opacityJitter` multiply by
  `1 - jitter * rand()`, and `angleJitter` deviates by up to
  `jitter * 180` degrees. `scatter` offsets each stamp by up to
  `scatter * size` in a random direction.
- `rotateMode` `fixed` uses the tip angle, `follow` uses the stroke direction
  smoothed at 0.2 per stamp, and `random` picks a new angle per stamp.
- `tiltToSize` multiplies stamp size by `1 + tiltToSize * tiltMagnitude`, where
  tilt magnitude is normalized from 0 to 90 degrees. 0 disables it.
- Every stroke reseeds a mulberry32 PRNG once at pointerdown, so jitter and
  scatter are deterministic for that stroke.
- Tip masks are generated procedurally in `src/lib/engine/brushes/tips.ts` at a
  bucketed resolution (8–512 px) and cached by kind, size bucket, hardness,
  roundness, and seed, with an LRU cap of 32 masks. `BrushTip.seed` gives each
  preset a stable texture.
- Tip kinds: round uses a radial hardness gradient; flat reuses the hard round
  footprint and becomes an ellipse through roundness scaling; bristle draws
  30–80 seeded hairs in a disc; chalk multiplies the round alpha mask by
  4-octave value-noise for ragged edges and speckle; splatter draws 10–32
  seeded dots of varied size.
- Roundness is applied as a width scale while stamping. This keeps masks
  circular and lets the same mask rotate cleanly for flat, fan, and other
  tips. Rotation uses the tip angle plus the dynamics angle.
- Tinted tips are cached by mask key and color with an LRU cap of 32 entries.
  The engine also keeps the last tint to avoid building cache keys per stamp.
- Grain textures live in `src/lib/engine/brushes/grain.ts`: 512x512 tileable
  value-noise masks at two or three octaves, seeded and cached. `fine`, `paper`,
  and `rough` differ in noise cell size and contrast.
- A grain stroke keeps a second `grainedStrokeCanvas` next to the raw stroke
  buffer. After each batch of stamps, only that batch's dirty rect is copied
  from the raw buffer and masked with the grain pattern. The preview renderer
  and the final composite both read the grained buffer while the stroke is
  active.
- The grain tile stores the noise as grayscale RGB and the paper holes in the
  alpha channel. Applying it with `destination-out` at `grain.intensity`
  produces `alpha * (1 - intensity + intensity * noise)`, which blends smoothly
  from no grain at 0 to the full texture at 1.
- `grain.scale` is document pixels per texture pixel (larger values make a
  coarser texture). `fixed` anchors the pattern to the document origin, so
  overlapping strokes hit the same paper holes. `moving` shifts the pattern by
  a random offset per stroke using the seeded stroke PRNG.
- The brush library picker opens from the top-bar Brush button. It is grouped
  by category, scrolls when needed, and each row is at least 64 px tall. The
  Brush button also switches back to the brush tool if the eraser was active.
- Row previews are rendered by `src/lib/engine/brushes/preview.ts` using the
  real brush engine on a small wavy stroke. Previews use a fixed dark ink and
  are cached per preset after the first panel open. Eraser previews draw a dark
  band with the erased wave showing through.
- Selecting a preset loads that brush's remembered size (its preset default the
  first time), resets opacity to the preset default, keeps the current color,
  switches to the brush or eraser tool based on its category, and closes the
  panel.
- Tool state remembers the last preset per category. The eraser tool restores
  the last eraser preset; switching back to the brush restores the last
  non-eraser preset. Tool switches load the recalled preset's remembered size
  and its opacity default.
- Clicking outside the top bar or pressing Escape closes the brush panel and
  the color popover.
- `activeBrushId` in tool state always points at the preset currently used by
  the engine, so the UI sliders and cursor follow the selected brush or eraser.
- Smudge and Blur are `BrushBlend` values and use the preset's `strength`
  (0..1). Other presets carry `strength: 0`, which is ignored.
- Smudge copies the layer under the tip into a tip-sized carried-paint canvas
  at stroke start. Every stamp draws that carried paint through the tip mask,
  then blends the layer at the new position into the carried canvas at
  `1 - strength`. The user opacity scales the deposit. This drags paint along
  the stroke instead of adding color.
- Blur samples the layer under the tip into a stamp-sized temp, blurs it at
  radius `strength * size * 0.15`, masks it with the tip, and draws it back.
  The blur uses the canvas blur filter (a separable two-pass blur in Chromium),
  which avoids per-stamp pixel readback. The filter string is cached by radius.
- Direct tools keep a full-layer before-image captured at pointerdown, then
  push a normal dirty-rect history snapshot at pointerup using that backup.
  Undo therefore restores the painted area exactly.
- Direct-tool temp and carried canvases are allocated once per stroke size and
  reused; per-stamp work is limited to the stamp bounding box. Scatter and
  other dynamics still apply. The picker previews for tools prefill a striped
  layer so the smudge/blur effect is visible.
- `.inkwell` is a zip with `manifest.json` (deflate level 6) plus
  `layers/<id>.png` and `thumbnail.png` (stored at level 0 because PNG is
  already compressed). Layer entries follow the document's bottom-to-top order.
- Manifest format version 1 uses `app: "inkwell"`. Validation rejects newer
  versions with a dedicated message, a foreign app, wrong field types,
  duplicate or empty layer ids, more than 20 layers, sizes outside 64..8192,
  unknown blend modes, opacity outside 0..1, non-date ISO fields, an active
  layer id that is not in the stack, and a layer `file` that is not exactly
  `layers/<id>.png` (so a malicious zip cannot point outside its own paths).
- Layer PNG bytes are cached in a `WeakMap<Layer, {version, bytes}>` keyed by
  `dirtyVersion`; saving an unchanged layer reuses the previous encoding.
- `Document`'s constructor accepts optional loaded layer data, preserving layer
  ids, order, and properties. The next-id and next-name counters advance past
  everything restored, so later added layers never collide with loaded ones.
  Loading attaches no history; the current document is never mutated.
- The loader validates the manifest, checks every layer file exists, decodes
  PNGs with `createImageBitmap`, and rejects mismatched dimensions before
  constructing the new document. Errors carry user-readable messages.
- Thumbnails use `compositeDocument`, the same clipping/blend pass as
  `Canvas2DRenderer`, without the viewport or drop shadow, then scale the
  flattened result to at most 320 px on the long edge.
- `loadFromBytes` returns the validated manifest as `meta`, so callers get
  `createdAt` and `modifiedAt` along with the document. `saveToBytes` stamps
  `modifiedAt` with the current time.
- The project self-test runs on `?selftest` or F3 after the layer self-test. It
  builds a 64x64 document with three layers that differ in blend, opacity,
  lock, alpha lock, clipping, and visibility, round-trips it through
  `saveToBytes`/`loadFromBytes`, and checks properties and FNV pixel hashes. It
  also checks that the layer PNG cache is reused and that `validateManifest`
  rejects malformed manifests.
- Project folders live at `$APPLOCALDATA/projects/<id>/` and contain
  `project.inkwell`, `thumbnail.png`, and `meta.json`. The `.tmp` + rename
  pattern is used for all three. `rename` replaces an existing file on most
  platforms; if it fails and the destination exists, the destination is removed
  and the rename retried, as requested. A crash can therefore leave a `.tmp`
  file behind, which the next save overwrites.
- The fs capability does not use `fs:default`, because its app-directory read
  scope is broader than this feature. Read, write, read/write-text, rename,
  remove, mkdir, readDir, and exists are each granted only
  `$APPLOCALDATA/projects` and `$APPLOCALDATA/projects/**`. The bare folder is
  included so it can be created, listed, and removed; everything below it is
  covered by the recursive glob.
- Android: `$APPLOCALDATA` is internal app storage, so the fs plugin works
  without `READ/WRITE_EXTERNAL_STORAGE` permissions. Swiping the app away may
  not deliver `pagehide` or `visibilitychange`, so the four-second autosave is
  the durable save path; the hide/unload hooks are best-effort extras.
- `saveProject` builds the zip and standalone thumbnail in memory before
  writing anything, so a failed encode leaves the previous project untouched.
  The thumbnail is composited twice per save (once for the zip, once for the
  gallery file), which keeps `saveToBytes` self-contained at a small cost.
- `SaveMeta` now accepts an optional `modifiedAt`, so the zip manifest and
  `meta.json` record the same save timestamp. `saveProject` supplies it.
- `listProjects` sorts by `meta.json` `modifiedAt`, newest first. A folder with a
  missing or malformed `meta.json`, or without `project.inkwell`, is logged and
  skipped. An unreadable thumbnail is logged but does not hide an otherwise
  valid project. Metadata ids must match their folder name.
- Renaming updates only `meta.json`; the name inside the zip is rewritten on the
  next save. Loading prefers the stored display name while keeping the
  manifest's pixels, size, and `createdAt`. Duplicating copies the project zip
  and thumbnail into a new UUID folder with the name `<name> copy` and fresh
  timestamps.
- Autosave uses a 4 s debounce from the last document change event. A version
  counter captured at save start decides whether the save is still current, so
  a change during encoding keeps the project dirty. Saves never overlap; if a
  save is running and the debounce fires, one follow-up save runs as soon as the
  first finishes. A failed save sets `error`, stays dirty, and is retried by the
  next change or a manual save rather than in a tight loop.
- A brand-new document starts clean and shows "Saved" until the first change,
  which matches "save it on first change".
- The top bar shows the save status before the undo controls, with "Saving..."
  taking priority over "Unsaved". `error` is shown as a red status and its text
  is available as the status tooltip.
- The gallery is a fixed overlay above the workspace. A blank 2048x2048 document
  is still created behind it at startup, so closing the gallery gives a scratch
  canvas. It opens automatically on launch and from the top-bar Gallery button.
- Gallery thumbnails are served as object URLs created from the stored PNG
  bytes. They are revoked on every refresh and when the gallery unmounts.
- `listProjects` already sorts by modified time, so the first card is the most
  recent project. It gets a warm border and a "Recent" pill. Long-press is not
  implemented; each card uses a visible ⋯ menu with Rename, Duplicate, and
  Delete (confirmed by a dialog).
- The New-project dialog estimates four bytes per pixel (width x height x 4)
  per layer and warns when the pixel count exceeds 3072x3072. Custom sizes use
  text inputs validated as whole numbers from 64 to 4096. Creating a project
  touches and saves it immediately so it appears in the gallery right away,
  unlike the initial blank document which waits for its first change.
- Opening a card calls `project.flush()`, which saves pending changes and waits
  for any in-flight save before `loadProject` starts. A save failure aborts the
  open and keeps the current document and gallery in place. The gallery shows a
  full-screen spinner while the project is being decoded.
- Rename and Duplicate flush the current project first when acting on the open
  project, so autosave cannot race the file operation. Renaming the open project
  also updates `ProjectState.name`. Deleting the open project flushes, deletes
  the folder, and replaces the workspace with a fresh 2048x2048 document behind
  the still-open gallery so autosave cannot recreate the deleted folder.
- Loading a new document temporarily holds both the old and new pixel buffers.
  `mountWorkspace` then disposes the old document: listeners and history are
  dropped, layer and stroke canvases are shrunk to 1x1 to release their backing
  stores immediately, and the layer list is emptied. `Canvas2DRenderer.destroy`
  also drops its composite buffers. This is the path that keeps repeated gallery
  opens from accumulating canvases.
- Project load errors are shown in a "Project error" dialog inside the gallery;
  the gallery stays open and the current document is untouched. Escape closes an
  open dialog or menu, then the gallery. Layer shortcuts pause while the gallery
  is open, but Ctrl+S still saves the current document.
- The old dev-only "Open last project" button was removed because the gallery
  now covers that flow.
- Export and import use the official dialog plugin's save/open pickers plus
  `@tauri-apps/plugin-fs` `writeFile`/`readFile`. The dialog plugin adds the
  picked path to the fs scope for the current session, so export destinations do
  not need a broad static scope, and the fs permission identifiers stay limited
  to the app projects folder. The capability grants only `dialog:allow-open` and
  `dialog:allow-save`.
- Android uses the Storage Access Framework through the dialog plugin. That
  returns a `content://` URI, which the fs plugin reads and writes through the
  content resolver, so no custom Kotlin, external-storage permission, or
  MediaStore code was added. Saving to Pictures or Downloads makes the file
  visible to the Android gallery and other apps.
- Android sharing is handled by that same system picker: the user can save into
  Downloads, Pictures, or a cloud provider and then share from the owning app.
  The official opener plugin only opens URLs on Android, and there is no
  official Tauri share-sheet plugin; adding a community native plugin was not
  necessary for this flow.
- PNG and JPG export flatten through the renderer's `compositeDocument` at full
  document size. `compositeDocument` gained an optional background fill, used
  for white PNGs and always for JPG. The JPG slider is clamped to 0.5-1.0
  (default 0.9). Cancelling the system save dialog is silent.
- Exported file names are derived from the project name, with filesystem-unsafe
  characters replaced. Images default to the Pictures folder and project files
  to Downloads; Android only uses the file name from the dialog default path.
- Project export re-encodes the current in-memory document with `saveToBytes`,
  so unsaved changes are included even if autosave has not run yet.
- Import validates the picked file with `loadFromBytes`, generates a fresh
  UUID, writes it into the projects folder with `saveProject` (new folder,
  thumbnail, and meta), then mounts that same document without decoding it a
  second time. Import failures show the gallery error dialog and leave the
  current document open.
- The export options dialog is portalled to `document.body`; the top bar uses
  `backdrop-filter`, which would otherwise become the containing block for the
  fixed-position dialog scrim.
- Android 15+ always draws edge to edge, and Android WebView does not expose
  the status-bar and navigation-bar insets to CSS (`env(safe-area-inset-*)`
  only reports the display cutout). `MainActivity` therefore applies
  `systemBars() | displayCutout() | ime()` as padding on the content view, which
  moves the whole WebView, including all fixed-position overlays, inside the
  safe area. The theme paints the now-visible system-bar strips with the app
  background (`#1b1b1b`) and `enableEdgeToEdge` forces light system-bar icons
  because Inkwell's chrome is always dark.
- Android release builds are signed from a local keystore when
  `src-tauri/gen/android/keystore.properties` exists; the Gradle file creates
  the `release` signing config only in that case, so a fresh clone still builds
  an unsigned release APK exactly as before. This checkout's keystore is
  `%USERPROFILE%\inkwell-upload.jks` (alias `upload`); keep that file backed up
  because future updates must be signed with the same key.
- Flips change pixels, never the viewport. Horizontal uses
  `translate(width, 0) scale(-1, 1)` and vertical uses
  `translate(0, height) scale(1, -1)`; each layer is copied into one reusable
  document-sized temp canvas with `imageSmoothingEnabled = false`, cleared, and
  drawn back at identity. Every touched layer bumps `dirtyVersion`.
- Each flip pushes exactly one history entry with `bytes: 0`. `undo()` and
  `redo()` rerun the same flip on the captured layer ids, so a flip is its own
  inverse and deleted layers are skipped safely.
- `flipDocument` applies to every layer regardless of lock so the artwork stays
  aligned. `flipLayer` refuses a locked layer with the "Layer is locked" toast.
  Both ignore calls while a stroke is active.
- No view-flip (`flipX`/`flipY`) existed in `Viewport`, so there was nothing to
  remove and the viewport remains unmirrored.
- The top bar shows separate flip buttons with dashed-axis icons (44 px hit
  targets). The layer row menu has Flip Horizontal and Flip Vertical for one
  layer. Ctrl/Cmd+Shift+H and Ctrl/Cmd+Shift+V flip the canvas and show the
  "Canvas flipped" toast.
- The flip self-test builds two-layer asymmetric 64x48 documents, then checks
  FNV hashes for double flips, moves a single pixel to `(width - 1 - x, y)` and
  `(x, height - 1 - y)`, and interleaves a `StrokeEntry` before and after a flip
  to prove undo and redo restore the right orientation.
- `src/lib/engine/input.ts` routes every coalesced pen/mouse sample through one
  `Stabilizer` per workspace. It builds a `StabPoint` from `offsetX/offsetY`
  (canvas-relative CSS pixels), pressure, tilt, and `event.timeStamp`, calls
  `add()`, then converts each emitted screen point with `viewport.screenToDoc`
  and passes it to `BrushEngine.extend`. Touch never enters this path.
- `pointerdown` starts the brush first, then configures and `begin()`s the
  stabilizer at the same screen point, so a refused stroke (locked/hidden layer)
  never leaves stabilizer state behind. Every new stroke calls `begin()` again.
- `pointerup` feeds its own position through the stabilizer before `end()`, so
  the catch-up converges to the actual pen-lift position. It keeps the last
  pressure and tilt because Pointer Events report pressure 0 on lift.
  `pointercancel`, lost capture, and window blur end without that extra sample.
  Catch-up output is flushed to the brush before `brush.end()`, which composites
  and snapshots the dirty rect, so catch-up ink is always inside the history
  entry.
- The viewport is assumed fixed during a stroke. Pan/zoom/rotate that arrives
  mid-stroke is ignored for that stroke; the next `pointerdown` re-begins.
- `BrushEngine` no longer smooths positions or snaps to the last raw point at
  `end()`; those jobs belong to the stabilizer and its catch-up. `extend()` now
  stamps straight from the previous point to the supplied one.
- `BrushPreset.smoothing` was replaced by `BrushPreset.stabilization`. Old
  preset smoothing values map 1:1 to smooth-mode amounts (`0.2` -> `0.2`) with
  `catchUp: true`; this keeps the relative feel even though the old per-event
  EMA was frame-rate dependent.
- There is no straight-line/Shift drawing feature in the app, so no bypass path
  exists yet. Any future line tool should skip the stabilizer and feed the brush
  directly.
- The "Stab" slider and mode dropdown from the first wiring pass were replaced
  by `StabilizationPopover.svelte`. It closes on Escape, on a pointerdown outside
  its anchor, and when another top-bar control is used.
- `ToolState.stabilizationOverride` is `null` until the user edits the active
  brush's settings. `ToolState.stabilization` returns the override when present,
  otherwise the active preset's `stabilization`. Overrides are kept per brush id,
  so `selectBrush` and `selectTool` load the recalled brush's own override
  instead of clearing it.
- Every brush's override and `showRope` are stored together under the single
  localStorage key `inkwell.stabilization` as `{ overrides, showRope }`, where
  `overrides` is keyed by brush id. Values written by older builds as
  `{ override, showRope }` are migrated onto the initially active brush. Stored
  values are validated on load and malformed entries are ignored; `showRope`
  defaults to true and the amount is clamped to 0..1. The ToolState constructor
  restores it, so no Svelte effect is needed for the initial load.
- Settings changes persist immediately, including each step of an amount drag.
  The payload is tiny and this keeps the restore path simple.
- Brush size is remembered per brush id under its own localStorage key
  `inkwell.brushSizes` as `Record<brushId, size>` clamped to 1..256 and
  validated on load. `ToolState.size` is a getter/setter over a private `$state`
  field, so the existing `bind:value` slider writes persist on every step
  without an extra Svelte effect. `selectBrush`/`selectTool` load the recalled
  brush's remembered size instead of resetting it to the preset default. Opacity
  still follows the preset default on every brush switch.
- The popover writes through `setStabilization(patch)`, which snapshots the
  current effective settings into the active brush's override entry. Reset
  deletes that entry so the preset applies again. The reset button is disabled
  while the preset is already in effect.
- Alt+[ and Alt+] adjust by 5% through `adjustStabilizationAmount`, which also
  creates an override. They are ignored while the gallery is open or focus is in
  an editable field.
- Every brush preset defaults to smooth 0.2 with catch-up, so a fresh install
  and "Reset to brush default" both produce Smooth 20%; per-brush overrides
  still take precedence when present.
- The rope guide is a full-window `<canvas>` above the drawing canvas and below
  the UI layer, scaled by `devicePixelRatio` and redrawn only while a rope stroke
  is active. `ViewportInput` exposes `ropeActive` plus the last emitted brush
  point and the last raw pen point; the page draws them from an `onRope`
  callback, so samples that stay inside the rope still update the guide without
  marking the document dirty. `ropeActive` is only set when the effective mode
  is rope and the amount is above 0.
- The guide uses `rgba(120, 200, 255, 0.6)` for both the line and a 3 px pen dot.
  It is cleared on pointerup/cancel and when "Show rope" is turned off.
- The stabilized-stroke self-test draws a rope stroke shorter than the rope, so
  the only ink past the touch point comes from catch-up, then checks that the
  pixel at the pen-lift point is painted, that undo restores the exact layer
  hash, and that redo restores the stroke hash.
- `out` is a 384-point buffer allocated in the constructor. `add()` never
  allocates: it overwrites the buffer and exposes `out[0 .. outCount)`. Rope
  movement is interpolated every 4 px, capped at 64 steps per sample, so worst
  case output (64 x 4 curve points plus catch-up) still fits. Emitted points
  that repeat the previous position within 0.001 px are dropped.
- Position filters follow the spec: smooth uses
  `tau = amount^1.5 * 0.15 s`, average uses `1 + round(amount * 24)` points with
  linear weights favouring newer samples, and rope uses
  `amount^1.3 * 150 px`. Pressure and tilt always use a 0.02 s EMA in non-off
  modes. Sample `dt` is clamped to 1..50 ms and non-finite input is ignored.
- Curve rounding emits 2-4 points per filtered segment (2 for short segments,
  +1 at 16 px, +1 at 32 px) on a quadratic from the previous segment midpoint to
  the new one, with the previous filtered point as control. Skipped when the
  effective mode is off.
- `end()` with catch-up eases from the last emitted point (not the filtered
  point, so there is no jump) to the last raw sample over 1-12 steps using
  quadratic ease-out, and converges pressure/tilt to the last raw values. With
  catch-up off it emits nothing.
- The stabilizer self-test uses 48,000 samples (4 revolutions at 240 Hz) and
  measures only the second half so the filters settle. "Mean jitter" is the mean
  absolute radial deviation from that run's mean radius, which removes the
  constant corner-cutting lag of smooth/rope so it measures noise only.
  "End-point error" is the distance from the final output to the last raw
  sample. It runs on an isolated stabilizer from `?selftest` or F3.
- Selection lives in `src/lib/engine/selection/selection.ts`; `Document` owns
  one as `document.selection`, sized to the document. The mask is an
  OffscreenCanvas where only alpha is meaningful (0 unselected, 255 selected).
  White RGB keeps the mask readable while debugging.
- Combine modes draw a white antialiased shape into one reused document-sized
  scratch canvas, then apply `source-over` (add), `destination-out` (subtract),
  or `destination-in` (intersect). Replace clears the mask before copying.
- Bounds are found by scanning alpha > 0 over the union of the previous bounds
  and the new shape's bounds. Shape bounds come from scanning the scratch
  canvas, so callers pass only a draw callback and never geometry.
- Each selection mutation takes `record = true`. Entries store the before/after
  `ImageData` of only the changed region plus both bounds; undo and redo restore
  the region and bounds and bump `version`. `flipDocument` calls the mask flip
  with `record: false` so the pixel flip and selection flip share one entry.
  Flipping an empty selection is a no-op and adds no bytes.
- Feather uses `ctx.filter = 'blur(Npx)'` only after a 3x3 probe confirms the
  engine really spreads alpha; otherwise it runs a separable two-pass box blur
  on the alpha channel and rewrites RGB to white.
- The magic wand reads the source with `getImageData`, then uses an iterative
  scanline fill with reusable visited, result, image, and span buffers. Colors
  compare by the largest channel difference including alpha, with tolerance
  clamped to 0..255. Non-contiguous mode scans every pixel instead of filling.
  Document-level samples are the active layer or a freshly flattened visible
  composite.
- Outline tracing is a marching-squares pass over a one-pixel-padded alpha grid,
  so a solid rectangle still yields a closed contour at the mask edge. Segments
  are cached by `version`; regions wider or taller than 4096 trace a
  half-resolution copy and scale coordinates back by 2.
- The selection self-test runs last on `?selftest` or F3. It checks combine
  modes by mask hash through undo/redo, tight and enlarged bounds, wand
  tolerance 0/40, contiguous islands, composite sampling, outline closure and
  caching, feather edges, and selection mirroring during document flips.
- Selection input lives in `src/lib/engine/selection/selectTool.ts` and is
  routed from `ViewportInput` when `tools.tool === "select"`. Pen and mouse
  only; touch remains navigation. The select path bypasses the stabilizer and
  ignores gestures while `transformActive` is set for the future transform
  prompt. Space+pen or Space+mouse starts a pan before selection starts.
- Rect and ellipse drag from pointerdown to the current document point. The
  lasso stores document points in a growable preallocated Float32Array and only
  appends a point after 2 screen pixels of movement, then closes and fills on
  pointerup; fewer than 3 points is ignored. A tap with no drag deselects only
  in `replace` mode, which is treated as the unmodified case.
- The wand commits on pointerup when total movement stays under 8 screen pixels.
  `wandSample: "all"` maps to the existing flattened-composite sampling path.
  Tool state defaults are tolerance 32, contiguous on, sample layer.
- `Document.selectionPreview` is transient drag geometry. It never marks the
  project dirty; the select tool calls the renderer directly, so dragging only
  redraws the overlay and does not re-composite layers.
- Marching ants draw after the cached layer composite. Outline segments are
  stitched into closed polylines by their shared endpoints so the dash pattern
  runs continuously, converted to screen space by hand, culled by loop bounds,
  and stroked as a solid black 1px underlay plus a white 1px dashed 4/4 line.
  A 100 ms interval advances `lineDashOffset` at 10 fps and only runs while the
  selection is non-empty and the tab is visible; it only calls `markDirty`, so
  the composite cache is reused.
- The live rect/ellipse/lasso outline draws in document space through the
  viewport matrix with a 1/zoom line width, keeping the drag overlay readable
  through rotation and zoom.
- Stroke clipping is incremental: after each stamp batch, `BrushEngine` copies
  that batch's raw (or grained) pixels into `Document.clippedStrokeCanvas` and
  applies `destination-in` with the mask. The renderer and commit path both read
  the clipped buffer when `strokeClipped` is set, so preview and result match.
  Smudge and blur mask each stamp temp before it touches the layer.
- `dirtyRect()` intersects the stroke rectangle with the selection bounds when
  a selection exists, so history snapshots never include unselected pixels.
  Fully outside-selection strokes produce an empty clipped buffer and no
  history entry.
- With the select tool active the canvas uses a crosshair and the brush-size
  cursor is hidden; pointer drawing is suppressed until a drawing tool is
  selected again.
- `src/lib/engine/selection/transform.ts` holds `FloatingSelection`: a canvas
  cropped to the selection bounds, its source rect, an affine matrix mapping
  cropped-canvas coordinates to document coordinates, the source layer id, and
  the pre-lift layer snapshot for cancel. Begin copies the masked layer pixels,
  then erases them with `destination-out`.
- The renderer draws the floating canvas inside its layer's part of the
  composite (after the layer canvas and any stroke, before layer opacity/blend
  and clipping), so the transform preview respects blending, clipping, and
  opacity. Smoothing is `high`, except a pure integer translation uses nearest
  neighbor.
- `TransformFrame` computes the oriented box, eight handle positions, the
  rotate handle, and the pivot in screen space. Handles draw as 14 px squares
  with 44 px square hit areas; the rotate handle sits 40 px outward from the
  top edge along its normal.
- `TransformTool` handles move, corner/edge scale, rotation, flips, and arrow
  nudges. Each drag recomputes the matrix from the drag-start matrix and the
  current pointer, so updates allocate nothing and never push history. Corner
  scaling is uniform by default; Snap rounds rotation deltas to 15-degree
  steps. Arrow keys move 1 document pixel, or 10 with Shift.
- A rotated delta is a screen-space angle, but the matrix applies it in the
  floating canvas's local frame. When the matrix is mirrored (det < 0 after
  Flip H/V), a positive local rotation turns the other way on screen, so
  `applyRotation` negates the delta in that case and the box keeps following
  the pointer. The selection hardening self-test drags the rotate handle by
  30 degrees for no flip, Flip H, and Flip V and checks the box turns with the
  pointer every time.
- Commit draws the floating canvas through the matrix (with `source-atop` on
  alpha-locked layers), rebuilds the mask from the cropped old mask through the
  same matrix, rescans its bounds, and pushes one entry containing layer and
  mask before/after images over the union of the old and new regions. Cancel
  uses the stored snapshot and pushes nothing.
- Undo and redo are ignored while a transform is floating. Layer operations,
  selection mutations, tool changes, and opening a project commit the floating
  transform first. Tool-driven commits switch back to the previous tool; manual
  Done/Cancel return to the tool that started the transform.
- Autosave is paused while a transform is active: document changes mark the
  project dirty but do not schedule a save. A manual or forced save commits the
  transform first and then saves. The commit's final change schedules the next
  autosave.
- While transforming, the selection bar replaces its contents with Uniform,
  Snap, Flip H, Flip V, Cancel, and Done. Selecting any other tool
  auto-commits through the tool-change effect.
- The proper selection UI is `SelectionBar.svelte`, anchored bottom-center and
  shown while the select tool is active, a selection exists, or a transform is
  active. The top bar keeps only a compact Select button for entering selection
  mode; the previous temporary shape/mode/transform chips were removed. The UI
  wrapper stays pointer-events none and only the bar's own box opts in.
- Selection edit operations live on Document. Clear, fill, and cut snapshot only
  the selection bounds, and cut stores its before/after in one entry. Read-only
  copy and duplicate work on locked/hidden layers; pixel edits refuse them.
  Clear and cut also refuse alpha-locked layers, while fill uses `source-atop`.
- The clipboard is app-level (`selection/clipboard.ts`) so it survives document
  switches. It stores a cropped OffscreenCanvas; writing the PNG to the system
  clipboard is best-effort and failures are ignored.
- Paste creates a layer above the active one, positions the clipboard around the
  viewport center (clamped to remain partly on-canvas), replaces the selection
  with the pasted alpha, pushes one combined paste+selection history entry, and
  starts a transform immediately. Cancelling that transform restores the pasted
  layer; undoing the paste removes the layer and restores the previous
  selection. Duplicate-to-layer pushes one layer-insertion entry.
- Feather opens a small popover with a 0-100 px slider; the range `change` event
  applies it on release. Edit is an overflow menu with 44 px rows.
- Shortcuts: Ctrl/Cmd+A select all, Ctrl/Cmd+D deselect, Ctrl/Cmd+Shift+I
  invert, Ctrl/Cmd+C/X/V copy/cut/paste, Delete clears selected pixels (or the
  layer when nothing is selected), and Ctrl/Cmd+T transforms. Plain W selects
  the wand, M selects the rectangular marquee, B the brush, and E the eraser.
  These do not overlap the existing Ctrl+Shift+H/V/N/J/E flips and layer
  shortcuts. Selecting a drawing tool leaves the selection alive, so strokes
  continue to clip to it.
- Every successful edit action uses the shared toast, including "Selection
  cleared", "Copied", "Cut", "Pasted as new layer", "Duplicated to new layer",
  and "Selection feathered". Refusals come from Document notices.
- Selection bounds scans use a 32-bit word view of mask pixels instead of
  four-byte indexing. `selectAll` and `invert` no longer snapshot full masks:
  select-all stores only the old bounded region and redo refills white; invert
  uses exact integer alpha inversion and is its own history inverse. This keeps
  the 4096 select/invert path under budget and removes large temporary images.
- Feather is limited to the selection bounds expanded by three times the
  radius. Regions larger than 1024 px are downsampled, blurred at scaled radius,
  and upscaled back with nearest-neighbour alpha. A solid full-document mask
  writes only the four border bands, leaving the opaque interior untouched.
  Feather history stores the pre-blur region and redoes by reapplying the same
  deterministic blur, instead of keeping a second full ImageData.
- Outline tracing switches to a half-resolution copy above 2048 px (instead of
  4096) to stay within the frame budget for 4096 documents while keeping
  screen-space stroke rendering unchanged.
- Stroke buffers are never cleared full size. The next stroke clears only the
  previous dirty footprint; stamping, grain, and selection clipping stay within
  their batch rectangles. Commit composites the dirty rect through a reusable
  region-sized temp and `putImageData`, so a 4096 canvas is not redrawn or
  read back wholesale. The clipped preview uses a clip plus `copy` draw instead
  of a separate `clearRect`.
- The hardening self-test also verifies that `History.undo` cannot delete a
  layer while its transform is floating, then forcibly removes the layer to
  confirm `cancelTransform` is safe with a missing layer. Document disposal
  shrinks the selection mask, scratch canvas, feather canvases, and floating
  canvas to 1x1 and clears floating/selection state; the page commits before
  switching documents. It also drags the rotate handle clockwise by 30 degrees
  with no flip, Flip H, and Flip V, and requires the box's handle to turn
  clockwise by the same amount in all three cases.
- Memory checks repeat deselect/select/begin/cancel cycles on a 512 document
  and require the mask and scratch canvas identities to stay stable, every
  floating canvas to be shrunk to 1x1, and heap growth to remain under 32 MiB.
  The performance check warms filter/tip paths, then logs select-all, invert,
  feather(30), outline, and an 80 px stroke on a 4096 document against the
  150 ms budget.
- CI is one GitHub Actions workflow (`.github/workflows/build.yml`) that runs
  when a GitHub release is published, plus manual dispatch. A push to `master`
  no longer triggers a build. Every target still publishes workflow artifacts,
  and a final job attaches the installers, APK, and AAB to the published release
  so downloads live on the Release page. Desktop builds are unsigned, and macOS
  ships as a universal (arm64 + x64) app and dmg.
- Android CI always signs a release APK/AAB. It uses the upload keystore when the
  secrets exist (`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`,
  `ANDROID_KEY_ALIAS`); otherwise it generates a throwaway keystore on the
  runner, because a universal debug APK keeps Rust debug symbols and is about
  500 MB while the release APK is about 20 MB.
- The Linux CI job builds only `.deb` and `.rpm`. Tauri's AppImage bundles
  WebKitGTK and is 70-100 MB even for a small app, so CI leaves it out; build it
  locally with `yarn tauri build --bundles appimage`.
- The app icon is a flat, retro brush mark: cream rounded tile, mustard disc,
  ink brush, and terracotta ferrule. `src-tauri/icons/app-icon.svg` is the
  master artwork. `app-icon.manifest.json` feeds it to `yarn tauri icon` so the
  Android adaptive-icon background is the same cream as the tile instead of
  white. Re-running that command also refreshes `src-tauri/gen/android`.
- `Logo.svelte` mirrors the icon artwork as inline SVG for in-app branding (the
  canvas corner and the gallery header); `static/favicon.svg` and
  `static/favicon.png` are the same mark for the web favicon.
- The Rust setup hook applies the bundled default icon to every window, so dev
  builds show it in the title bar and taskbar as well as packaged builds.
- Image import decoding lives in `src/lib/engine/imageDecode.ts`. Files over
  50 MB are rejected before decoding; images over 8192 px on a side or 33
  million pixels are decoded a second time with `createImageBitmap` resize
  options (`resizeQuality: "high"`) so no canvas above the limits is ever
  allocated. A small image keeps `scale = 1` and is drawn with smoothing off so
  its pixels stay exact; a downscaled image uses high-quality smoothing.
  `importImage.ts` keeps only `fitPlacement`. Layers decode through
  `decodeImageFile` and reference windows through `decodeImageBitmap`, both
  backed by the same limits/resize helper.
- `fitPlacement` centers the placed image and returns `{ x, y, scale }`. Its
  `x`/`y` are rounded from the rounded draw size, so the drawn rectangle, the
  selection rectangle, and the transform frame all line up.
- `Document.importImageAsLayer` inserts the layer above the active one and
  records the added layer object plus its pixels in a single `Import Image`
  history entry, so undo removes the layer and redo reinserts the same object
  with identical pixels. Reusing the object keeps redo bit-exact.
- Single-file imports select the placed rectangle and start a floating
  transform inside the same import history entry, mirroring paste. Undo after a
  commit therefore goes transform first, then import, as expected. The
  transform start also means the imported pixels can be nudged or scaled
  immediately without a second gesture.
- Multi-file imports skip the adjust transform because five transforms in a row
  would interrupt the flow. Files import sequentially, awaiting each decode; if
  the 20-layer cap is reached the loop stops and reports how many files were
  imported (for example "Imported 3 of 5, layer limit reached").
- The layers panel header has an Import button that synchronously clicks a
  hidden multi-file input, so the browser treats the picker as a user gesture.
  The input's value is cleared before the async import starts so choosing the
  same file again still fires `change`.
- The top-bar Import image button (44 px) has its own hidden multi-file input
  and routes picks through `requestImport`, which shows `ImportChooser` unless a
  target is remembered. The layers panel Import button still calls
  `importImages` directly, so it never shows the chooser.
- The remembered import target is stored under `inkwell.importTarget` as
  `"layer"` or `"reference"`, restored by `ImportChoiceState` on startup. The
  chooser's "Remember my choice" toggle only writes when it is on for the chosen
  action, so one-off imports keep asking. "Reset import choice" in the layers
  panel header menu clears the saved target and is disabled while nothing is
  remembered.
- The chooser is a modal sheet inside the UI layer with a scrim, a file count,
  Escape to cancel, and 44 px buttons. "As reference" sends the picked files to
  `ReferenceState.add`, which opens one floating window per file.
- Reference windows are non-modal DOM overlays in the UI layer, so they never
  touch the document, history, layers, or exports. The top-bar hide-all toggle
  (and Shift+Tab) merely unmounts them; their state and rects stay, so showing
  them again restores the same layout.
- Reference decoding uses the shared `imageDecode.ts` path via
  `decodeImageBitmap`, capped at 4096 px per side (16.7 MP) with the same 50 MB
  file cap. Each window owns one `ImageBitmap`, drawn from the original Blob
  kept for import-to-layer; `remove` and project changes close the bitmap.
- Windows start at 280 px wide, with the height from the image aspect ratio
  (120-360 px), placed top-right and staggered 24 px. The default view fits and
  centers the image. Every window rect is clamped inside the viewport with a
  56 px top inset so the header never hides under the top bar; `clampAll` runs
  on `resize` and `orientationchange`.
- A window's header is 44 px tall for the drag hit area, with only the top 36 px
  painted dark, and its minimize/options/close buttons are 44x44. The
  bottom-right resize handle is a 44x44 hit area with a small corner mark;
  resizing is clamped to 160x120 and the viewport.
- Drag, resize, pan, pinch, and the header controls use Pointer Events with
  capture. Content panning ignores menu targets. While the position is locked,
  the window refuses header drags and resizes (the handle is hidden) but the
  image can still be panned and zoomed.
- Wheel zoom is non-passive and anchored at the pointer; pinch keeps the image
  point under the two-finger center fixed while scaling. Double tap (touch,
  320 ms / 24 px) and double-click (pen, mouse) fit the image, matching the Fit
  menu item. Tapping anywhere in a window brings it to front.
- The ⋯ menu holds opacity (10-100%), Flip, Grayscale, Fit, Lock position, and
  Import to layer. The menu is constrained to the window box and scrolls so it
  never intercepts pointer events outside the window. Grayscale is a CSS
  `filter` and opacity is CSS, so toggling them does not redraw the canvas.
- The canvas coalesces redraws through one `requestAnimationFrame` frame and
  only re-renders when the bitmap, size, zoom, pan, or flip changes, using
  `imageSmoothingQuality: "high"`.
- "Import to layer" wraps the stored blob in a `File` and reuses `importImages`,
  so it decodes with the shared path, respects the 20-layer cap, and adds one
  history entry through `Document.importImageAsLayer`.
- Reference windows are cleared whenever `mountWorkspace` opens a different
  project (open, create, import, or delete), but opening and closing the gallery
  keeps them because it does not remount the workspace.
- Reference eyedropper sampling reuses the workspace `Eyedropper` through a new
  `sampleImage(bitmap, x, y, size)` path, so the 9x9 scratch canvas, alpha
  weighting, and unpremultiplied averaging are identical to document picks.
  `referenceScreenToBitmap` inverts the window's center+pan+zoom+flip transform;
  the bitmap is the source, so sampling ignores the grayscale CSS filter.
- While the eyedropper tool is active, `ReferenceWindow` forwards pen and mouse
  down/move/up to the page callbacks instead of panning, and pen hover updates
  the shared loupe without a button press. Touch still pans and pinches. The
  page draws the loupe on the rope overlay, which now sits above the UI layer
  so the loupe is visible over the window being sampled.
- Reference files live in `projects/<id>/references/`: one
  `<id>.<png|jpg|webp>` per window (original blob bytes) plus
  `references.json` (`version: 1` and every window field). The index uses the
  same temp-write-then-rename helper as project files, is written after the
  images, and stale image/temp files are deleted afterwards. The `.inkwell` zip
  format is untouched.
- The index parser validates the version, requires finite numbers and booleans,
  rejects ids that are not `[A-Za-z0-9_-]+`, and rejects any file name with path
  separators. A corrupt index is ignored as a whole; a corrupt entry, missing
  image, or failed decode only skips that window, with a console warning.
- Reference changes bump `ReferenceState.revision`; the page debounces one
  second and writes with the project id captured at schedule time. Writes are
  chained so they never overlap. Opening, creating, or importing a project
  flushes the old project's references first, and pagehide/visibility-hidden
  flush the current one, so closing the app does not lose the last move.
  Reference writes never call `project.touch()` or push history.
- Opening a project reads `references.json` before mounting, mounts the
  document (which clears the previous windows), then decodes the saved blobs
  with the shared 4096 px decoder and restores every window clamped to the
  current app size. Extra entries beyond four are ignored. Deleting a project
  removes its folder recursively, including references; duplicating copies the
  references folder file by file.
- `mountWorkspace` clears the reference state inside `untrack`, like the layer
  mirror. The one-time startup mount effect calls it, and tracking the clear
  would make that effect read and write `references.items`, which caused an
  infinite `effect_update_depth_exceeded` loop and a blank app on launch.
- The top bar adds a "Reference" button (its own hidden multi-file picker,
  disabled at four windows) and "Hide all"/"Show all", both highlighted while
  any reference is visible. Shift+Tab still toggles them.
- `runReferenceSelfTest` uses a temporary project id, saves two PNG references
  with different rects, views, opacity, flip, grayscale, lock, minimize, and z,
  reloads them through the real storage + a fresh `ReferenceState`, then
  overwrites one image with junk and checks the project still loads with only
  the healthy window. It deletes its folder at the end. It needs the Tauri
  filesystem, so it logs SKIP on the web dev server instead of failing.
- Drag-and-drop now goes through `requestImport` too, so dropped files follow the
  same remembered target or show the chooser.
- The "Adjust after import" toggle is stored under
  `inkwell.adjustAfterImport` as `"1"`/`"0"` (default on) and restored by
  `ToolState` on startup.
- Drag-and-drop is wired on the workspace only when
  `matchMedia("(any-pointer: fine)")` reports a pointing device, so touch-only
  Android devices keep their native behavior. The Tauri window sets
  `dragDropEnabled: false` so WebView2 delivers HTML5 drop events with `File`
  objects instead of swallowing them as native Tauri drops.
- Importing while a transform is floating commits it first. If a stroke is
  somehow still active the document refuses with "Finish the current stroke
  first" instead of touching pixels mid-stroke.
- The dev import self-test generates its PNGs with `OffscreenCanvas`, imports a
  100x100 transparent logo (checks transparent margins and an opaque center), a
  3000x3000 photo into a 2048 document (checks scaling and the layer name), a
  10000 px wide image (checks decode downscaling), and an invalid file (checks
  the message and that no layer was added). It then checks undo/redo counts and
  FNV pixel hashes through the real `History`.
- Color state keeps HSV as the source of truth: `ColorState.rgb` and `.hex` are
  derived. `setRGB`/`setHex` keep the previous hue when the incoming color is
  achromatic (`s = 0`) or black (`v = 0`), and keep the previous saturation for
  black as well, so picking gray or black does not reset the picker.
- `hsvToRgb`/`rgbToHsv` allocate their result; `hsvToRgbInto`/`rgbToHsvInto`
  write into a reusable output object. RGB channels are rounded to 0..255
  integers, HSV hue is wrapped to 0..360, and saturation/value are clamped to
  0..1. `parseHex` accepts 3- and 6-digit hex with or without `#`.
- `BrushEngine.color` is an `RGB` object. The engine caches the CSS tint string
  and rebuilds it only when a channel changes, then selects the matching entry
  from the existing tinted-tip cache, so changing color never regenerates the
  procedural tip mask. The color picker drives the shared `color` instance
  directly instead of keeping its own HSV copy.
- The color self-test uses a fixed `mulberry32` seed, so the 1000-color
  round-trip is deterministic. It requires a maximum channel error of 1 after
  `rgbToHsv` -> `hsvToRgb` and runs from `?selftest` or F3 before the other dev
  self-tests.
- `ColorWheel.svelte` is a 260x260 CSS-pixel canvas scaled by
  `devicePixelRatio`. The hue ring has an outer radius of 130 and a thickness of
  28, and the inner square is `floor(102 * sqrt(2)) = 144` px so its corners
  touch the ring's inner circle. Hue 0 sits at the top and increases clockwise.
- The ring is cached in an OffscreenCanvas per device-pixel ratio. It uses
  `createConicGradient(-PI/2, ...)` with six equal hue stops (which are exact
  under RGB interpolation) and falls back to 360 one-degree wedges on engines
  without conic gradients. The square layer is rebuilt only when the hue changes;
  markers are redrawn on every color change through one requestAnimationFrame
  callback.
- Pointer presses pick exactly one mode: a press whose distance from the center
  is within the ring starts hue mode, a press inside the square starts SV mode,
  and anything else is ignored. Both modes capture the pointer; hue mode keeps
  using `atan2` after the pointer leaves the ring, and SV mode relies on
  `setSV`'s 0..1 clamp, so the marker never leaves the square.
- The color panel captures the current color as "previous" when it mounts, i.e.
  when the popover opens. Tapping the previous swatch restores it and leaves the
  pair unchanged, so it always means "the color before this panel opened".
- Recents and saved swatches share the localStorage key
  `inkwell.colorSwatches` as `{ recents, saved }`. Loads validate every entry
  with `parseHex`, drop duplicates, and cap the lists at 20 and 30. Recent colors
  are pushed only when a stroke commits visible ink: erasers, smudge, blur, and
  strokes that produce no history entry are skipped. Writing a recents list
  fails silently when storage is blocked.
- Saved swatches can be removed with a 500 ms long-press or by toggling the
  small Edit button into remove mode. Long-press handles pointer presses;
  keyboard activation is handled by the click event and uses the same remove
  mode, so mouse, pen, touch, and keyboard all have a path. "+" saves the current
  color once and is disabled at 30 swatches.
- The color popover is 300 px wide and scrolls inside
  `calc(100vh - 72px)`. Only the popover box opts into pointer events; the
  top-bar outside-tap handler already treats the popover as inside the bar
  because it is a DOM child, so taps on the canvas close it while taps inside it
  do not.
- `ColorPanel.svelte` replaces the old `ColorPicker.svelte`, which was removed.
  Hex still applies on Enter or blur and reverts invalid text to the current
  color. H/S/B sliders are 44 px tall; the S and B tracks use the current hue as
  their full-color end.
- `src/lib/engine/eyedropper.ts` owns a reusable 9x9 sample canvas and an 11x11
  loupe canvas, both created with `willReadFrequently: true`. Sampling copies a
  clamped `size x size` document region with `drawImage` (no scaling), reads it
  back, and averages RGB weighted by alpha. The returned RGB is unpremultiplied
  because `getImageData` already unpremultiplies; a fully transparent region
  returns `null`.
- The `all` source asks `Canvas2DRenderer.getCompositeCanvas()`, which is the
  same `compositeDocument` pass the exporter uses: full document size, no
  viewport transform, and no drop shadow. The accessor ensures buffers exist and
  calls `compositeIfNeeded`, so a dirty layer signature recomposites before the
  tiny region is copied.
- The eyedropper is a transient tool. `ToolState.selectEyedropper()` records
  `previousTool` and `restorePreviousTool()` returns to it after a pick, Escape,
  pointer cancel, or Alt release. `transform` and `eyedropper` fall back to
  `brush`. Entering the tool is refused with "Finish the transform first" while
  the transform tool or a floating selection is active, so the existing
  tool-change auto-commit cannot fire.
- Eyedropper pointer handling lives in `ViewportInput` and bypasses the
  stabilizer. Pen and mouse only (touch stays navigation), with the same
  space-pan and capture rules as the other tools. Pointer moves are coalesced
  into one `requestAnimationFrame` sample using the latest position; pointerdown
  and pointerup sample immediately. Escape, `pointercancel`, lost capture, and
  window blur cancel without changing the color. Null samples toast
  "Nothing to pick" and also return to the previous tool.
- `I` selects the eyedropper and holding `Alt` selects it temporarily. Both
  keydown and keyup prevent the browser menu; keyup and window blur restore the
  previous tool if the temporary Alt mode is still active. The Alt+[ / Alt+]
  stabilization shortcuts still run because their handler is independent of the
  active tool.
- The loupe is drawn in screen space on the existing overlay canvas, 120 px
  wide with a 7 px ring. It sits 90 px above the pointer and flips below when
  the top would leave the screen. The 11x11 view is drawn with nearest-neighbor
  scaling, the center pixel gets a 1 px box, the ring's top half shows the
  sampled color (with alpha) and the bottom half the current brush color, and a
  hex label sits under the circle. The overlay is cleared on apply/cancel, so
  panning afterward has no leftover pixels.
- The top-bar eyedropper button is a 44 px icon with a small corner `...`
  button; a 500 ms long-press opens the same options popover. The popover holds
  four sample-size buttons and an All layers / Current layer segmented control.
  It opens below the button, closes on outside taps or Escape, and only its own
  box receives pointer events.
- The eyedropper self-test builds a 64x64 document with a hidden background, an
  opaque base layer, and a top layer set to multiply at 50% opacity. It compares
  expected color values within +-1, the 50% alpha patch within +-2, clamps both
  size-9 corners, and repaints the base to prove the cached composite
  recomposites after `dirtyVersion` changes.
- Press-and-hold picking lives in `ViewportInput`. `beginStroke` stamps and
  renders immediately, then arms one 450 ms timer. A move of 6 or more screen
  pixels clears the timer permanently for that press, so a stroke that has moved
  past the threshold can never be converted. Pointerup, pointercancel, window
  blur, tool teardown, and the barrel conversion all clear it as well.
- At 450 ms, `BrushEngine.cancel()` drops the stroke. Normal brushes only ever
  wrote into the stroke buffers, so cancel clears the stroke's raw rect and
  resets the stroke flags. Smudge and blur write to the layer live, so cancel
  restores the full-layer backup captured at pointerdown. Cancel never pushes
  history and never emits a document change. It bumps `dirtyVersion` so the
  renderer's cached composite (which contains the preview) is rebuilt; the input
  then asks the renderer to redraw through its own callback.
- The brush's `onChange` callback in the page only marks the renderer dirty
  while `document.strokeActive` is true. A committed stroke emits the normal
  document change, which marks the project dirty and schedules autosave. A
  canceled hold therefore leaves a clean project, and a long smudge no longer
  schedules autosave mid-stroke.
- The hold conversion keeps the pointer captured and immediately starts an
  eyedropper pick at the last pointer position. `onHoldToPick` asks the page to
  select the eyedropper, which records `previousTool`; release applies the color
  and restores that tool. A 10 ms `navigator.vibrate` call is attempted when the
  API exists and failures are ignored.
- Pen barrel picking is enabled only for `pointerType === "pen"` with
  `barrelButtonPicks` on. A pointerdown with `button === 2` or `buttons & 2`
  converts to a pick (canceling an active stroke), and a pointermove that starts
  reporting `buttons & 2` mid-stroke converts too. It is ignored while a
  transform or another pointer interaction owns the gesture. The branch calls
  `preventDefault`, and the app-wide context-menu handler also blocks the menu.
- The two eyedropper gesture settings persist together under
  `inkwell.eyedropper` as `{ holdToPick, barrelButtonPicks }`, validated as
  booleans on load. Defaults are hold on and barrel off.
- The loupe label is placed below the circle when there is room and above it
  otherwise, with both axes clamped to the viewport, so it never covers the
  magnified view and stays visible after resize or rotation. The overlay
  redraws on every resize through `resizeRopeOverlay`, and the color popover
  uses a viewport-relative `max-width` so it reflows instead of clipping.
- Corrupt `inkwell.colorSwatches` JSON now explicitly resets both recent and
  saved lists to empty instead of relying on their initial values.
- The gesture self-test dispatches synthetic pen pointer events on a
  transparent, layout-participating canvas: a 500 ms hold must call
  `onHoldToPick`, leave history empty, and leave the layer hash unchanged, while
  a move past 6 px must commit exactly one entry. A quick tap is also checked to
  stay a normal stroke.
- Storage modules are thin facades that pick a Tauri filesystem adapter or a
  browser IndexedDB adapter at runtime based on `__TAURI_INTERNALS__`. Tauri
  modules are imported dynamically, so web builds never touch the Tauri APIs.
- The browser adapter uses raw IndexedDB instead of a dependency such as Dexie
  to avoid lockfile churn, and keeps metadata/thumbnails,
  project zip bytes, and reference files in separate stores written in single
  transactions.
- Web exports and project import use the browser download and file input
  paths. The browser export returns the downloaded file name so the existing
  "Exported to ..." notice still has a destination to show.
- `projects.tauri.ts` still owns the `.tmp` + rename atomic writes on desktop;
  IndexedDB transactions provide atomicity for the browser stores.
- Cloud authentication is Phase 1 only: self-hosted PocketBase, with only the
  built-in Discord OAuth2 provider enabled and email/password, OTP, and MFA
  disabled by migration. Discord credentials come from server environment
  variables and are never committed. The users create rule stays open because
  PocketBase's first-time OAuth2 sign-up uses the record create endpoint;
  password and OTP are disabled, so open records cannot sign in without Discord.
- Discord sign-in uses PocketBase's manual OAuth2 code exchange rather than the
  popup flow. Desktop and web now share one behavior: store the PKCE state and
  verifier in `sessionStorage`, navigate to Discord, return to the app origin
  with `?code&state`, validate state, exchange through PocketBase, and clean
  the URL. The previous Rust loopback OAuth listener was removed.
- Production builds inject the two public endpoints at build time via
  `.env.production` and the GitHub Actions `env` block:
  `VITE_POCKETBASE_URL=https://6ymz4tj16knks5z.pwz5.pbcloud.app` and
  `VITE_ROOMS_URL=wss://inkwells.1980s.tech/ws`. Development defaults stay
  local unless overridden in `.env`.
- The client uses a small typed `fetch` wrapper in `src/lib/auth/pocketbase.ts`
  instead of adding the PocketBase JS SDK, keeping the root lockfile unchanged.
- The PB session token is persisted in webview `localStorage` under
  `inkwell.auth` for now. Launch refresh validates it when the server is
  reachable and clears it on auth errors, while keeping the cached session when
  offline. Moving it to Tauri Stronghold is deferred.
- The account menu is a self-contained top-bar component. Both desktop and web
  use a full-page redirect back to the current origin/path, store the PKCE
  provider state and verifier in `sessionStorage`, validate state on return,
  exchange through PocketBase, clean the URL with `history.replaceState`, and
  mark the gallery to open on the Cloud tab. Sessions persist in `localStorage`
  and refresh via `/auth-refresh` on load.
- OAuth works without extra routes/rewrites because the callback lands on the
  app root path; Discord Developer Portal must register each exact origin +
  path: `http://localhost:1420/` for dev, the production web origin, and
  `http://tauri.localhost/` for Windows Tauri production builds. macOS/Linux
  Tauri production uses the `tauri://localhost` custom scheme, which providers
  may not accept as an OAuth redirect URI.
- `.env.production` and `.github/workflows/build.yml` inject
  `VITE_POCKETBASE_URL=https://6ymz4tj16knks5z.pwz5.pbcloud.app` and
  `VITE_ROOMS_URL=wss://inkwells.1980s.tech/ws` for all production builds.
  `VITE_POCKETBASE_URL`/`VITE_ROOMS_URL` are build-time variables; HTTPS pages
  require HTTPS PocketBase and `wss://` rooms.
- Cloud projects are Phase 2: `projects` stores metadata, owner, editor
  `members`, `viewers`, and protected snapshot/thumbnail files; `project_invites`
  stores owner-managed role codes. API rules allow owners and editors to update
  project content, owners alone to manage membership/delete, and viewers to
  read only.
- A PocketBase hook on project updates restores the original owner/members/
  viewers when the requester is not the owner, so editors cannot escalate their
  access through the record API.
- Invite codes are created by the owner in the Share dialog and redeemed through
  the authenticated `POST /api/inkwell/redeem-invite` hook route, which appends
  the user to `members` or `viewers`. Codes stay reusable until revoked.
- Signed-in users can view other users' profile records so project members can
  be expanded; email visibility remains false and auth fields stay hidden. The
  users create rule is tightened to `@request.context = "oauth2"`.
- Cloud thumbnails and snapshots are protected files fetched with a short-lived
  `/api/files/token` token. The gallery stores only blob URLs for display and
  revokes them on refresh/unmount like local thumbnails.
- `ProjectState` gains cloud/readOnly flags. `attachCloud` routes autosave to
  `saveCloudProject`; local projects still use the existing filesystem/IndexedDB
  adapters. Cloud project cards support rename, share/people, and delete;
  duplicating cloud projects is left for later.
- Viewer access blocks drawing tools in `ViewportInput.readOnly` with a toast
  while keeping wheel zoom, space-drag pan, and touch navigation available.
- Realtime rooms live in `server/rooms/` as a small Node ESM WebSocket service
  with its own `package.json`/lockfile, so the root Yarn setup stays untouched.
  It validates every join by refreshing the PocketBase token and reading the
  project record to derive the role; tokens are never accepted from a query
  string. Room state is memory-only.
- Lock ownership is one layer per connection: requesting a new layer lock
  releases the previous one, conflict requests are denied without stealing the
  lock, viewers cannot acquire locks, and disconnect releases all held locks.
- The client auto-locks the active layer for owners/editors. `Document` gets a
  pure `layerEditGuard` callback checked by `BrushEngine.begin` (using the
  existing notice toast path) and `applyRemoteLayerProperties` for metadata
  updates without local history entries. `LayerState` forwards only local UI
  metadata edits to peers; remote edits bypass that path to avoid echo loops.
- Remote cursors are sent at most ~30 Hz from screen-to-document coordinates in
  the existing pointer cursor callback, stored in a non-reactive map, and drawn
  on the existing overlay canvas with names and deterministic colors. Presence
  avatars in the top bar use the collaborator's mapped Discord avatar URL with
  a colored-initial fallback; remote lock badges include the holder name.
- `project-updated` notices are sent when a cloud autosave updates
  `project.lastSavedAt` after joining; peers see a toast and clicking drawing is
  unaffected.
- Phase 4 tile sync uses 128 px PNG tiles encoded with OffscreenCanvas and sent
  as base64 JSON so the room protocol stays simple and inspectable. `Document`
  exposes `onPixelsChanged(layerId, rect)` populated by strokes, direct tools,
  undo/redo entries, selection clear/fill/cut, transforms, flips, clears, and
  merges. Dirty rects are coalesced and encoded per tile after a short debounce;
  sending is sequential through one reusable `TileEncoder`.
- Remote tiles are decoded with `createImageBitmap` and applied through
  `Document.applyRemoteTile`, which replaces the tile pixels, bumps
  `dirtyVersion`, emits a document change for renderer/autosave, and pushes no
  local history. Only layers that already exist on both sides sync; layer
  add/delete/reorder remains out of Phase 4 scope.
- The room service stores the latest tile per `layerId:tx,ty` in memory (with
  a server-assigned monotonic version) and returns stored tiles in `welcome`
  so late joiners overlay them on the PocketBase snapshot. The room also
  reports an `epoch`; clients reset their tile-version map only when the room
  epoch or project changes, and tile acks record the sender's own versions.
- Tile and preview messages are rejected for viewers and for layers currently
  locked by another connection. Tile payloads are validated (integer coords,
  bounded size, base64 shape) before storage/broadcast.
- Live previews are approximate overlay strokes, not engine pixels: stabilized
  stroke points are throttled (~20 Hz) with color, size, and eraser flag, kept
  as a bounded point trail per connection, drawn on the overlay canvas, and
  cleared on pointerup/cancel/leave. Committed pixels still arrive only via
  tiles, preserving engine ownership and local undo semantics.
- Remote tile/layer-metadata application sets `Document.changeIsRemote` while
  emitting the change. Renderer, layers state, and overlays still update, but
  `ProjectState` ignores it for dirty/autosave and the save-notice trigger, so
  one user's stroke does not make every peer autosave and bounce
  "saved changes" toasts back and forth.
- The Cloud gallery tab adds **Import to cloud**. It picks a local `.inkwell`
  file, validates and loads it through `loadFromBytes` (including the 20-layer
  cap and format version checks), then uploads a fresh snapshot and thumbnail
  via `createCloudProject`, owned by the signed-in user. Imported projects
  mount as owner-editable cloud projects; `release-0.9.0.md` documents the
  feature.
- While a stroke is active, the renderer recomposites only the document rectangle the brush touched since the last frame (Document.expandStrokeDirty / consumeStrokeDirtyRect, compositeDocumentRegion) instead of rebuilding the whole layer stack every rAF. The first stroke frame, any structural or external pixel change (remote tiles, layer operations bump externalPixelVersion), and stroke state changes (grain, clipping, erase, opacity, active layer) fall back to a full composite; stroke end/commit still does one full composite so the cached stack matches committed pixels. The dirty rect is shared from the brush's stamp footprint and cleared at stroke begin/end/cancel.
- Input batches each pointer event: ViewportInput.extendStroke wraps all coalesced samples and stabilizer outputs in BrushEngine.beginBatch() / endBatch(), so grain, selection clipping, the document dirty rect, and the renderer change notification run once per event over the unioned rectangle instead of once per stabilizer point. Stroke preview messages also go out once per event (still throttled in the page). Rects returned by atchRect, strokeRect, and dirtyRect reuse three scratch objects, and missing getCoalescedEvents no longer allocates an empty array.
- Stroke commits draw the stroke canvas directly onto the active layer with the stroke's alpha and composite operation instead of copying the layer region into a temp, reading it back, and putImageData-ing it onto the layer. StrokeEntry now stores only the before snapshot up front and captures the after snapshot lazily on first undo (reading the current layer rect before restoring before), so undo/redo stays bit-identical and the history cap still counts both snapshots conservatively. Direct-tool strokes skip their eager after readback the same way.
- Brush cursor state and overlay repaints are coalesced into one requestAnimationFrame: pointer moves only record the latest cursor position (the DOM updates once per frame), and rope, remote cursor/preview, pan/zoom, and reference-hover redraws go through scheduleOverlay(). Overlay drawing caches collaborator label widths and avoids allocating a ind closure per cursor. Pending cursor/overlay frames are cancelled on workspace teardown.
- makeThumbnail caches its encoded PNG per document state (	humbnailCache keyed by a hash of size, transform version, floating layer, and each layer's id/dirtyVersion/visibility/clipping/opacity/blend), so the second thumbnail request in a save (zip + gallery file, or cloud snapshot + thumbnail) reuses the first result instead of flattening and encoding the stack twice.
- Direct-tool selection clipping (clipStampToSelection) reads only the stamp-sized sub-rectangle of the document mask that overlaps the stamp instead of drawing the full document-sized mask with a translate for every smudge/blur stamp.
- Document.grainedStrokeCanvas and Document.clippedStrokeCanvas are lazy getters backed by nullable canvases; the stroke buffers are allocated on the first grained or selection-clipped stroke, saving two document-sized canvases for the common plain-stroke case (about 128 MB at 4096x4096). BrushEngine fetches those 2D contexts through ensureGrainedContext / ensureClippedContext and only clears buffers that exist.
- Remote collaboration tiles decoded in the same animation frame are applied together: decoded ImageBitmaps queue in pendingRemoteTiles and lushRemoteTiles calls Document.applyRemoteTile(..., emit=false) for each then one emitRemoteChange(), so a burst (for example a late-joiner welcome tile list) triggers one layers sync and one composite instead of one per tile. Pending bitmaps are closed and the frame cancelled on esetTileSync.
- The renderer now requests the main canvas with { alpha: false, desynchronized: true }. drawShadow caches the blurred document shadow in an offscreen bitmap keyed by the viewport's linear matrix (zoom/rotation), document size, and DPR, drawing it at the translated position each frame so stroke and pan frames skip shadowBlur; oversized projected quads (zoomed far in) still use the direct shadow pass so the cache stays bounded to roughly screen size. Rotated brush stamps set the matrix directly and reset to identity instead of save/	ranslate/otate/estore per stamp.
- Local collaboration tile sync now tracks exact 128px tiles per stroke: Document.expandStrokeDirty marks each tile a stamp touches in a reusable bitset/list, 
otifyPixelsChanged forwards that index list to listeners, and queueLayerTiles stores a per-layer set of packed (ty << 16) | tx tiles so lushTileSync encodes only the touched tiles instead of every tile in the dirty bounding box. Non-stroke pixel changes (clear/fill/flip/selection) still fall back to converting their changed rect to tiles. The engine tile constant is duplicated as STROKE_TILE_SIZE = 128 (matching collab/tiles.ts) to avoid an engine-to-collab import.
- Selection scans are bounded: pplySelectionShape/Selection.applyShape accept an optional geometric hint from SelectTool (rect/ellipse/lasso bounds), drawShape clears only the previous scratch region and reads/scans only the padded hint region, combine clears and draws only the affected union region clipped from the scratch shape sub-rect, oundsFromImage scans rows from both edges (only the first/last non-empty column matter), scanMaskBounds accepts a hint region for paste/import/transform masks, flood-fill writes only its shape-bounds sub-rect into the scratch canvas with 32-bit result words, deselect clears only the old bounds, and flip undo/redo skips the full after-region read when it is not recording history (bounds mirror exactly).
- .inkwell packing in saveToBytes now uses fflate's asynchronous zip (worker-thread packing) via packZip, so autosaves no longer block the main thread while assembling the archive. Cached layer PNG buffers are copied to the worker rather than consumed (consume left off) so the per-layer PNG cache stays reusable. If Worker is unavailable or the async pack fails, packZip falls back to zipSync with the same level-6 options.
- During incremental stroke frames Canvas2DRenderer.draw() only repaints the screen-space clip of the document dirty rectangle (background + cached composite), leaving the cached shadow and unaffected pixels alone; full frames still redraw everything for pan/zoom, ants ticks, structural changes, or full composites. The dirty screen rectangle accumulates across composite updates and resets after each draw.
- CompositeBuffers (createCompositeBuffers) now allocates its group, clip, and layer scratch canvases lazily on first use and exposes dispose() to shrink them; exports, thumbnails, wand sampling, and renderer teardown release them explicitly, so an ordinary solo-layer document avoids allocating unused document-sized scratch canvases.
- Marching-ant loop stitching keys endpoints by numeric doubled-coordinate keys instead of template strings, avoiding per-segment string allocation for complex selections.
- Clear Selection, Fill Selection, Cut Selection, and transform commits now use the lazy-after history pattern: only the before snapshot is captured at commit time, the after image is read from the current layer/mask when undo first runs, and the history byte estimate counts both snapshots conservatively. This removes an extra full-region getImageData from those commits and halves their memory until undone.
- Autosave defers while a stroke is active (retrying after 1 s; the stroke commit reschedules the normal delay), and cloud projects use a 15 s autosave debounce versus 4 s for local projects. Manual saves and window-hide/pagehide saves are unchanged.
- Document.compositeCanvasProvider is installed by Canvas2DRenderer and returns its cached flattened composite; makeThumbnail scales that directly when available instead of allocating four document-sized canvases and recompositing the stack, falling back to compositeDocument otherwise. Layer thumbnails reuse their cached OffscreenCanvas in place, and LayerState.setThumbnailsWanted (driven by LayersPanel mount/unmount) pauses thumbnail generation while the panel is closed, redrawing stale layers when it reopens.
- Reference windows draw bitmap resampling with low smoothing while panning/zooming/pinching and redraw with high smoothing 120 ms after the last view change. BrushPicker preset previews render lazily via IntersectionObserver as rows scroll into view instead of all synchronously on first open. BrushEngine caches the active layer's 2D context for direct-tool stamps, and brush cursor position updates are written directly to the cursor element's transform once per rAF (only visibility goes through Svelte state).
- The app no longer mounts a scratch 2048x2048 document at launch behind the gallery. ProjectState.flush() treats 'no workspace yet' as nothing to save, and a galleryOpen effect mounts the scratch document only when the gallery closes without a project having been opened or created.
- Reference windows draw bitmap resampling with low smoothing while panning/zooming/pinching and redraw with high smoothing 120 ms after the last view change. BrushPicker preset previews render lazily via IntersectionObserver as rows scroll into view instead of all synchronously on first open. BrushEngine caches the active layer's 2D context for direct-tool stamps, and brush cursor position updates are written directly to the cursor element's transform once per rAF (only visibility goes through Svelte state).
- Collaboration tile sync flushes with a 4-encoder pool (encoding touched tiles in parallel chunks) and sends PNG payloads in binary WebSocket frames: [u32 LE header length][UTF-8 JSON header with layerId/tx/ty/length (and version on broadcast)][raw PNG bytes...]. The room service accepts binary tile batches (PNG-signature and size validated, stored as base64 for JSON welcome snapshots), broadcasts them as binary batches to peers, and replies with one batched tile-acks message; the legacy JSON tile/tiles handlers remain for compatibility. Remote tile decoding uses a bounded 4-way decode queue and re-checks the latest tile version before applying, dropping stale bitmaps.
- The main canvas no longer requests a desynchronized context, and partial stroke repaints clip to an integer, axis-aligned device-pixel bounding box in screen space (with the cached shadow redrawn inside the clip) instead of an antialiased document-space clip path. This avoids GPU/compositor artifacts and the full-canvas clip layer that could make stroke frames slower.
- Opt-in perf HUD (src/lib/ui/PerfHud.svelte, src/lib/engine/perf.ts) enabled with ?perf in the URL or by quickly tapping the bottom-left Inkwell logo 5 times (stored under localStorage key inkwell.perf, so it works on Android where the URL cannot be edited; tap 5 times again to disable). It shows 500 ms rolling stats: fps, frame avg/max, rAF interval avg/max, screen draw avg/max and partial-frame %, document composite avg/max and partial %, dirty area, brush event ms avg/max, stamp count, stroke commit ms, plus doc size/layers/zoom/active layer/blend/brush/canvas backing resolution/DPR/CSS viewport.
- `StrokeEntry` copies the committed rectangle into its own plain object. The brush passes reusable scratch rects to history, so sharing them made each undo restore an earlier snapshot into the newest stroke's region.
- PWA support is web-only and uses `vite-plugin-pwa` (Workbox `generateSW`): `registerType: "prompt"`, `injectRegister: null`, scope and base `/`, `clientsClaim: true`, and `skipWaiting: false`. `src/lib/ui/PwaPrompts.svelte` registers `virtual:pwa-register` from `onMount` only when `isTauri()` is false and owns the Install, offline-ready, and Reload banners. The Reload button calls `updateServiceWorker(true)`; dismissing with Later leaves work untouched. Install dismissal is remembered for the session in `sessionStorage` under `inkwell.pwaInstallDismissed`.
- `adapter-static` writes `build/index.html` after the client bundle exists, so Workbox cannot discover it by globbing. The precache list adds `/` through `additionalManifestEntries` with a per-build revision (`Date.now().toString(36)`) and uses `navigateFallback: "/"`; Vite preview does not serve `/index.html`, and offline launches plus OAuth-style `/?code&state` navigations work through `/`. Icons and `manifest.webmanifest` are excluded from `globPatterns` and supplied once by `includeAssets` and the manifest icons list so no precache entry is duplicated.
- The manifest uses the app's dark `#2b2b2b` theme/background, `display: "standalone"`, the existing `512x512` app icon for `any`, a flattened full-bleed `#F4E7D0` version of it for the `512x512` maskable icon, and a `180x180` `apple-touch-icon`. `app.html` carries the theme-color, description, and iOS web-app meta tags.
- iPad/web (WebKit) stability: WebKit enforces a per-page total canvas memory cap (typically 384 MB, with silent blank/black canvases once exceeded) and retains unreferenced canvas backing stores until GC. Selection mask and scratch canvases are now lazy (saving two document-sized canvases on documents that never select), solo normal-blend opacity-1 strokes draw directly into the cleared composite target instead of a full-document layer scratch (saving one document-sized canvas and one cross-canvas blit per stroke frame), renderer resize/destroy and temporary export/thumbnail/import/selection canvases shrink replaced canvases to 1x1 immediately, and returning from background/pageshow invalidates the cached composite so the frame is rebuilt from layers instead of showing a cleared cache.
- Renderer selection lives in `src/lib/engine/rendererFactory.ts`: `webgl2Supported(document)` probes a throwaway canvas for WebGL2, `MAX_TEXTURE_SIZE` >= padded document size, and at least five fragment texture units, then `WebGL2Renderer` is constructed (and falls back to `Canvas2DRenderer` on failure); `?renderer=2d` forces Canvas2D. `WebGL2Renderer` (`src/lib/engine/webglRenderer.ts`) keeps every document canvas padded to 256 px tiles so dirty stroke and direct-tool layer regions upload as fixed 256x256 `texSubImage2D` tiles from one reusable scratch `OffscreenCanvas`; uploads use premultiplied alpha and all document FBO passes treat row 0 as document top, making `gl.scissor`, `readPixels`, and tile uploads share document coordinates. `Renderer` gained `backend` and optional `readCompositeRegion`, which powers eyedropper sampling and the loupe; `Document.compositeThumbnailProvider` lets the WebGL renderer scale the composite into a small GPU target and read back a reusable thumbnail canvas without allocating a document-sized Canvas2D composite. Project export still uses the shared Canvas2D `compositeDocument` path. Layer/stroke/floating uploads are skipped while unchanged; compositing runs on two ping-pong document targets with lazy scratch targets only for clipped groups, `strokeGeneration` on `Document` clears stale stroke textures at each stroke start, and context loss/restore plus visibility/pageshow invalidate cached frames. The page workspace binding was changed to `$state.raw` so the existing tool-sync effect actually reruns when a workspace mounts (select/eyedropper/transform input previously stayed on the initial brush tool).
- WebGL2 presents by redrawing the full canvas from the cached composite texture every frame because the default WebGL drawing buffer is cleared after compositing when preserveDrawingBuffer is false (WebKit clears it reliably, which made partial screen repaints blank the rest of the canvas during strokes). Document compositing still updates only dirty regions; the Canvas2D fallback retains its partial screen path.
- WebGL2 texture uploads copy each 256 px tile from the source OffscreenCanvas into one hidden HTML 256x256 scratch canvas, then upload that HTMLCanvasElement with texSubImage2D. WebKit has historic reliability issues with OffscreenCanvas as a TexImageSource (notably stale/skipped uploads on iPadOS), while OffscreenCanvas-to-2D-canvas drawImage and HTMLCanvasElement-to-WebGL uploads are well supported. Floating-selection textures are padded to 256 px multiples so every target can be tile-uploaded with full 256x256 tiles; the floating shader samples and bounds-checks against the padded texture dimensions so padding stays transparent and reused textures clear stale pixels.
- `scripts/resize.js` resizes an `.inkwell` project in pure Node: it unzips with fflate, decodes each layer PNG (8/16-bit RGB/RGBA/grayscale/palette, non-interlaced), resamples layers with premultiplied alpha (area averaging downscale, Catmull-Rom bicubic upscale), resamples the thumbnail to the new aspect ratio at the 320 px cap, updates only the manifest width/height, and writes through `<output>.tmp` then renames. CLI accepts `input width height [output]` or `input --size WxH [-o output]`; without `-o` it writes `<name>-<W>x<H>.inkwell` next to the input so the original is preserved by default, while `-o <same path>` replaces the original atomically.
- iOS WebKit performance pass: the WebGL renderer creates its context with preserveDrawingBuffer: true only on Apple mobile WebKit, which makes partial dirty-rect screen repaints safe again during strokes (background, shadow, and composite quad are repainted only inside the dirty screen rect instead of clearing and redrawing the full viewport every frame; non-Apple contexts keep the cheaper full-screen redraw with preserveDrawingBuffer: false). Stroke/direct-tool texture uploads pick the smallest pooled hidden HTML scratch canvas (8, 16, 32, 64, 128, or 256 px) that covers the dirty rectangle and upload aligned tiles of that size, instead of uploading a full 256 px tile every frame. `src/lib/engine/displayScale.ts` exposes `effectiveDevicePixelRatio()`, which caps the main canvas and rope-overlay backing scale at 1.5x on Apple mobile web (iPhone/iPad/iPod, including iPadOS desktop-mode UA) while leaving Android/desktop at native DPR; append `?dpr=2` (or another positive value) to the URL to override the cap. Both renderers and the overlay use this effective DPR.
- WebGL2 GPU live strokes: `Renderer.createStrokeSink()` returns a `StrokePreviewSink` (`begin`, `addStamp`, `finishInto`, `cancel`) from `WebGL2Renderer`; `BrushEngine` uses it when there is no active direct tool, grain is off, and the selection is empty (the Canvas2D renderer and special strokes keep the old path). The sink caches tip mask canvases as GPU textures via the hidden HTML scratch canvas, packs stamp instances into a preallocated Float32Array (center, half size, cos/sin, flow, rgb), and draws them with one `drawArraysInstanced` call scissored to the batch bounds into the existing document stroke FBO. On pointer-up `finishInto` flushes pending stamps, reads back only the stroke rectangle with `readPixels`, un-premultiplies it into an ImageData, and puts it into the canonical CPU `strokeCanvas` so existing history/undo/tile sync/commit behavior is unchanged; if the context was lost or readback fails, the engine replays the recorded stamp list into `strokeCanvas` as a fallback. After a GPU stroke commit, `pendingCommitUpload` lets the next layer sync upload only that stroke rectangle instead of the whole layer. Hidden layers release their GPU layer textures immediately and are re-uploaded from the CPU canvas when shown again. WebGL context loss now shows "Graphics paused � restoring..." / repeated-failure reload notice and "Graphics restored", with CPU replay keeping in-progress strokes committable while the GPU is lost. The new-project large-canvas warning mentions CPU/GPU memory and tablet layer limits. Live collaboration still uses the existing preview trails + committed 128 px tile batches (operation-batch remote stroke streaming and WebGPU remain future work).
