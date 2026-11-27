# Inkwell

A Procreate-style raster drawing app for artists, built with Tauri 2, Svelte 5,
TypeScript, and Vite. Target platforms are Windows desktop with a pen tablet and
Android tablets.

## Requirements

- Node.js and Yarn
- Rust (stable) with the Tauri prerequisites for your platform
- For Android: Android Studio or the Android SDK command-line tools, Android
  SDK Platform 37, build-tools 37.0.0, NDK r27, and a JDK 17+ with `JAVA_HOME`,
  `ANDROID_HOME`, and `NDK_HOME` set

## Run on desktop

```sh
yarn
yarn tauri dev
```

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

## Decisions

- The initial view fits the whole 2048x2048 document with 48 px padding.
  Later window resizes keep the current view instead of refitting.
- Wheel zooms around the cursor; Alt+wheel rotates around the cursor;
  Space+left-drag pans.
- Two touch pointers drive pan, pinch zoom, and rotation together. A single
  touch pointer does nothing.
- Zoom is clamped to 0.1x–32x. Layers switch to nearest-neighbor sampling
  above 2x zoom.
- Brush defaults: size 64 doc px, opacity 1, flow 1, hardness 0.8, spacing
  0.1, pressure-to-size 0.8, pressure-to-opacity 0.5, smoothing 0.4.
- Mouse pressure is fixed at 0.5; pen pressure comes from the pointer event.
  Touch never draws, and touch is ignored while a pen is down.
- Flow is applied per stamp. Opacity is applied once when the completed stroke
  buffer is composited onto the active layer.
- Smoothing is capped at 0.99 so the maximum setting still advances.
- Eraser strokes use destination-out on the active layer. During an eraser
  stroke, a scratch copy of the active layer is composited with the stroke
  buffer so the preview shows the erased result.
- History snapshots the before/after pixels of the stroke dirty rectangle at
  pointerup. The active layer is untouched until then, so no earlier copy is
  needed. Undo/redo is ignored while a stroke is in progress.
- History keeps a single undo/redo stack capped at 50 entries or 200 MB of
  snapshot data, dropping the oldest entry first. New strokes discard redo.
- Two-finger tap undoes and three-finger tap redoes. Two-finger navigation waits
  for 10 px of movement before it starts, so a tap does not move the view.
  Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z also undo/redo.
