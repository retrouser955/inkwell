<script lang="ts">
  import { untrack } from "svelte";
  import {
    createCloudProject as createCloudProjectOnServer,
    loadCloudProject,
  } from "$lib/cloud/projects";
  import type { CloudRole } from "$lib/cloud/projects";
  import { presenceColor } from "$lib/collab/protocol";
  import type { TileBinaryPayload, TileEntry } from "$lib/collab/protocol";
  import {
    TILE_SIZE,
    TileEncoder,
    base64ToBytes,
    bytesToBase64,
    tileKey,
    tileRange,
  } from "$lib/collab/tiles";
  import { collab } from "$lib/state/collab.svelte";
  import { BrushEngine } from "$lib/engine/brush";
  import { getBrushPreset } from "$lib/engine/brushes/presets";
  import { Document, MAX_LAYERS } from "$lib/engine/document";
  import { Eyedropper } from "$lib/engine/eyedropper";
  import type { SampledColor } from "$lib/engine/eyedropper";
  import { exportJpg, exportPng } from "$lib/engine/export";
  import { decodeImageFile } from "$lib/engine/imageDecode";
  import type { ImageBackground } from "$lib/engine/export";
  import { History } from "$lib/engine/history";
  import type { Rect } from "$lib/engine/history";
  import { ViewportInput } from "$lib/engine/input";
  import { perf } from "$lib/engine/perf";
  import { loadFromBytes } from "$lib/engine/project/deserialize";
  import { saveToBytes } from "$lib/engine/project/serialize";
  import { Canvas2DRenderer } from "$lib/engine/renderer";
  import { SelectTool } from "$lib/engine/selection/selectTool";
  import { TransformTool } from "$lib/engine/selection/transform";
  import { Viewport } from "$lib/engine/viewport";
  import { auth } from "$lib/state/auth.svelte";
  import { tools } from "$lib/state/tools.svelte";
  import { color, recentColors } from "$lib/state/color.svelte";
  import { importChoice } from "$lib/state/importChoice.svelte";
  import type { ImportTarget } from "$lib/state/importChoice.svelte";
  import { layers } from "$lib/state/layers.svelte";
  import { project } from "$lib/state/project.svelte";
  import { references } from "$lib/state/references.svelte";
  import type { Reference } from "$lib/state/references.svelte";
  import { pickProjectFile, saveExportFile } from "$lib/storage/exports";
  import { loadProject, saveProject } from "$lib/storage/projects";
  import { loadReferences, saveReferences } from "$lib/storage/references";
  import type { ProjectMeta } from "$lib/storage/projects";
  import type { ReferenceFileEntry } from "$lib/engine/references/format";
  import BrushCursor from "$lib/ui/BrushCursor.svelte";
  import Gallery from "$lib/ui/Gallery.svelte";
  import ImportChooser from "$lib/ui/ImportChooser.svelte";
  import Logo from "$lib/ui/Logo.svelte";
  import PerfHud from "$lib/ui/PerfHud.svelte";
  import ReferenceWindow from "$lib/ui/ReferenceWindow.svelte";
  import SelectionBar from "$lib/ui/SelectionBar.svelte";
  import Toast from "$lib/ui/Toast.svelte";
  import ToolSliders from "$lib/ui/ToolSliders.svelte";
  import TopBar from "$lib/ui/TopBar.svelte";

  let canvasElement = $state<HTMLCanvasElement | null>(null);
  let ropeCanvas = $state<HTMLCanvasElement | null>(null);
  let brushEngine = $state<BrushEngine | null>(null);
  let history = $state<History | null>(null);
  let canUndo = $state(false);
  let canRedo = $state(false);
  let hasSelection = $state(false);
  let viewportZoom = $state(1);
  let toolBeforeTransform: "brush" | "eraser" | "select" = "brush";
  let toastMessage = $state("");
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  let galleryOpen = $state(true);
  const PERF_STORAGE_KEY = "inkwell.perf";
  let perfEnabled = $state(false);
  let perfInitialized = false;
  let brandTapCount = 0;
  let brandTapTimer: ReturnType<typeof setTimeout> | null = null;
  let altEyedropperActive = false;
  let pendingImportFiles = $state<File[]>([]);
  let importChooserOpen = $state(false);

  /** Reused loupe state for the overlay; never allocated per pointer move. */
  const loupeState = {
    screenX: 0,
    screenY: 0,
    docX: 0,
    docY: 0,
    color: null as SampledColor | null,
  };
  let loupeActive = false;

  let cursor = $state({
    visible: false,
  });
  let cursorElement = $state<HTMLDivElement | null>(null);
  let cursorFrame = 0;
  let pendingCursorScreenX = 0;
  let pendingCursorScreenY = 0;
  let pendingCursorVisible = false;
  let overlayFrame = 0;
  const labelWidthCache = new Map<string, number>();
  const CURSOR_FONT = "600 11px Inter, 'Segoe UI', system-ui, sans-serif";
  const PREVIEW_FONT = "600 10px Inter, 'Segoe UI', system-ui, sans-serif";

  const collabCursorPoint = { docX: 0, docY: 0 };
  let lastCollabCursorSentAt = 0;
  let collabCursorVisible = false;
  let lastCollabSaveNotice = "";
  let collabSaveKey = "";

  const TILE_ENCODE_CONCURRENCY = 4;
  const TILE_SEND_BATCH = 8;
  const REMOTE_DECODE_CONCURRENCY = 4;
  const tileEncoders = Array.from(
    { length: TILE_ENCODE_CONCURRENCY },
    () => new TileEncoder(),
  );
  const tileVersions = new Map<string, number>();
  /** Pending local tiles per layer, packed as (ty << 16) | tx. */
  const pendingTiles = new Map<string, Set<number>>();
  let tileFlushTimer: ReturnType<typeof setTimeout> | null = null;
  let tileFlushRunning = false;
  let tileFlushAgain = false;
  let tileVersionsProject = "";
  let tileVersionsEpoch = "";
  /** True once binary tile frames go unacknowledged on this connection. */
  let legacyTileTransport = false;
  interface PendingTileFallback {
    layerId: string;
    tx: number;
    ty: number;
    bytes: Uint8Array;
    timer: ReturnType<typeof setTimeout>;
  }
  const TILE_ACK_TIMEOUT_MS = 1000;
  const pendingTileFallbacks = new Map<string, PendingTileFallback>();

  interface PendingRemoteTile {
    document: Document;
    projectId: string;
    key: string;
    version: number;
    layerId: string;
    x: number;
    y: number;
    width: number;
    height: number;
    bitmap: ImageBitmap;
  }
  interface RemoteDecodeTask {
    document: Document;
    projectId: string;
    key: string;
    tile: TileEntry;
  }
  const pendingRemoteTiles: PendingRemoteTile[] = [];
  const remoteDecodeQueue: RemoteDecodeTask[] = [];
  let remoteDecodeActive = 0;
  let remoteTileFrame = 0;
  let previewActive = false;
  let previewLayerId: string | null = null;
  let previewLastSentAt = 0;

  interface Workspace {
    document: Document;
    viewport: Viewport;
    resizeObserver: ResizeObserver;
    applySize: () => void;
    unsubscribeChange: () => void;
    unsubscribeNotice: () => void;
    unsubscribeTransform: () => void;
    unsubscribePixels: () => void;
    input: ViewportInput;
    renderer: Canvas2DRenderer;
    eyedropper: Eyedropper;
    selectTool: SelectTool;
    transformTool: TransformTool;
  }

  let workspace: Workspace | null = null;

  /** Sizes the screen-space overlay to the viewport in device pixels. */
  const resizeRopeOverlay = () => {
    const overlay = ropeCanvas;
    if (!overlay) return;

    const bounds = overlay.getBoundingClientRect();
    const cssWidth = Math.max(1, bounds.width || window.innerWidth);
    const cssHeight = Math.max(1, bounds.height || window.innerHeight);
    const dpr = window.devicePixelRatio || 1;

    overlay.width = Math.max(1, Math.round(cssWidth * dpr));
    overlay.height = Math.max(1, Math.round(cssHeight * dpr));
    drawOverlay();
  };

  /**
   * Rope guide and eyedropper loupe. Both live on the overlay canvas and never
   * touch the document or history.
   */
  const drawOverlay = () => {
    const overlay = ropeCanvas;
    if (!overlay) return;

    const context = overlay.getContext("2d");
    if (!context) return;

    const dpr = window.devicePixelRatio || 1;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, overlay.width, overlay.height);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);

    // The overlay sits above the UI layer (for the eyedropper loupe), so hide
    // its contents while the gallery is open to avoid ghost collaborator
    // cursors/previews drawing over the gallery.
    if (galleryOpen) return;

    const input = workspace?.input;
    if (tools.showRope && input?.ropeActive) {
      context.strokeStyle = "rgba(120, 200, 255, 0.6)";
      context.fillStyle = "rgba(120, 200, 255, 0.6)";
      context.lineWidth = 1;

      context.beginPath();
      context.moveTo(input.ropeBrushScreenX, input.ropeBrushScreenY);
      context.lineTo(input.ropePenScreenX, input.ropePenScreenY);
      context.stroke();

      context.beginPath();
      context.arc(input.ropePenScreenX, input.ropePenScreenY, 3, 0, Math.PI * 2);
      context.fill();
    }

    const current = workspace;
    if (current && collab.connected) {
      const matrix = current.viewport.matrix;
      const users = collab.users;
      context.font = CURSOR_FONT;
      for (const [connectionId, point] of collab.cursors) {
        let user: (typeof users)[number] | undefined;
        for (let i = 0; i < users.length; i++) {
          if (users[i].connectionId === connectionId) {
            user = users[i];
            break;
          }
        }
        const color = presenceColor(user?.userId ?? connectionId);
        const sx =
          matrix.a * point.docX + matrix.c * point.docY + matrix.e;
        const sy =
          matrix.b * point.docX + matrix.d * point.docY + matrix.f;

        context.save();
        context.fillStyle = color;
        context.strokeStyle = "rgba(0, 0, 0, 0.65)";
        context.lineWidth = 1;
        context.beginPath();
        context.moveTo(sx, sy);
        context.lineTo(sx + 11, sy + 4);
        context.lineTo(sx + 4, sy + 11);
        context.closePath();
        context.fill();
        context.stroke();

        const label = user?.name || "Collaborator";
        context.font = CURSOR_FONT;
        const textWidth = cachedTextWidth(context, CURSOR_FONT, label);
        const labelX = sx + 12;
        const labelY = sy + 14;
        context.fillStyle = "rgba(18, 18, 18, 0.86)";
        context.fillRect(labelX, labelY, textWidth + 12, 18);
        context.fillStyle = color;
        context.textBaseline = "middle";
        context.fillText(label, labelX + 6, labelY + 9.5);
        context.restore();
      }

      const zoom = current.viewport.zoom;
      context.font = PREVIEW_FONT;
      for (const preview of collab.previews.values()) {
        const points = preview.points;
        if (points.length === 0) continue;

        const width = Math.max(1, preview.size * zoom);
        context.save();
        context.lineCap = "round";
        context.lineJoin = "round";
        context.globalAlpha = preview.erasing ? 0.28 : 0.42;
        context.strokeStyle = preview.erasing ? "#ffffff" : preview.color;
        context.fillStyle = preview.erasing ? "#ffffff" : preview.color;
        context.lineWidth = width;
        if (preview.erasing) {
          const dash = Math.max(3, width * 0.45);
          context.setLineDash([dash, dash]);
        }

        if (points.length === 1) {
          const point = points[0];
          const sx = matrix.a * point.docX + matrix.c * point.docY + matrix.e;
          const sy = matrix.b * point.docX + matrix.d * point.docY + matrix.f;
          context.beginPath();
          context.arc(sx, sy, Math.max(1.5, width * 0.5), 0, Math.PI * 2);
          context.fill();
        } else {
          context.beginPath();
          for (let i = 0; i < points.length; i++) {
            const point = points[i];
            const sx = matrix.a * point.docX + matrix.c * point.docY + matrix.e;
            const sy = matrix.b * point.docX + matrix.d * point.docY + matrix.f;
            if (i === 0) context.moveTo(sx, sy);
            else context.lineTo(sx, sy);
          }
          context.stroke();
        }

        const last = points[points.length - 1];
        const lastX = matrix.a * last.docX + matrix.c * last.docY + matrix.e;
        const lastY = matrix.b * last.docX + matrix.d * last.docY + matrix.f;
        context.globalAlpha = 1;
        context.setLineDash([]);
        context.font = PREVIEW_FONT;
        const label = preview.name;
        const textWidth = cachedTextWidth(context, PREVIEW_FONT, label);
        context.fillStyle = "rgba(18, 18, 18, 0.78)";
        context.fillRect(lastX + 8, lastY + 8, textWidth + 10, 16);
        context.fillStyle = preview.color;
        context.textBaseline = "middle";
        context.fillText(label, lastX + 13, lastY + 16.5);
        context.restore();
      }
    }

    if (loupeActive && current) {
      current.eyedropper.drawLoupe(
        context,
        loupeState.screenX,
        loupeState.screenY,
        loupeState.docX,
        loupeState.docY,
        loupeState.color,
        color.hex,
        window.innerWidth,
        window.innerHeight,
      );
    }
  };

  /** Coalesces overlay repaints (cursors, previews, rope) into one rAF. */
  const scheduleOverlay = () => {
    if (overlayFrame !== 0) return;
    overlayFrame = requestAnimationFrame(() => {
      overlayFrame = 0;
      drawOverlay();
    });
  };

  function cachedTextWidth(
    context: CanvasRenderingContext2D,
    font: string,
    label: string,
  ): number {
    const key = `${font}|${label}`;
    const cached = labelWidthCache.get(key);
    if (cached !== undefined) return cached;
    const width = context.measureText(label).width;
    if (labelWidthCache.size > 256) labelWidthCache.clear();
    labelWidthCache.set(key, width);
    return width;
  }

  const showToast = (message: string) => {
    toastMessage = message;
    if (toastTimer !== null) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastMessage = "";
      toastTimer = null;
    }, 1500);
  };

  function readPerfEnabled(): boolean {
    if (typeof window === "undefined") return false;
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.has("perf") && params.get("perf") !== "0") return true;
      return window.localStorage.getItem(PERF_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  }

  function togglePerf(): void {
    const next = !perfEnabled;
    perfEnabled = next;
    perf.enabled = next;
    if (next) perf.reset();
    try {
      if (next) window.localStorage.setItem(PERF_STORAGE_KEY, "1");
      else window.localStorage.removeItem(PERF_STORAGE_KEY);
    } catch {
      // localStorage can be unavailable in restricted webviews.
    }
    showToast(next ? "Perf HUD on" : "Perf HUD off");
  }

  function handleBrandTap(): void {
    brandTapCount++;
    if (brandTapTimer !== null) clearTimeout(brandTapTimer);
    if (brandTapCount >= 5) {
      brandTapCount = 0;
      brandTapTimer = null;
      togglePerf();
      return;
    }
    brandTapTimer = setTimeout(() => {
      brandTapCount = 0;
      brandTapTimer = null;
    }, 1500);
  }

  function perfInfo(): string {
    const current = workspace;
    if (!current) return "no workspace mounted";
    const doc = current.document;
    const layer = doc.activeLayer;
    const canvas = canvasElement;
    const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
    const view = typeof window === "undefined" ? "" : `${window.innerWidth}x${window.innerHeight} css`;
    return (
      `doc ${doc.width}x${doc.height} · ${doc.layers.length} layers · zoom ${current.viewport.zoom.toFixed(2)} · ` +
      `${layer.blend}${layer.clipped ? " clipped" : ""} · ${tools.activeBrushId} size ${tools.size} · ` +
      `canvas ${canvas?.width ?? 0}x${canvas?.height ?? 0} px @${dpr.toFixed(2)} dpr · view ${view}`
    );
  }

  const activeBrush = $derived(getBrushPreset(tools.activeBrushId));

  let cursorDiameter = $derived(
    Math.max(2, tools.size * viewportZoom),
  );

  const handleCursor = (
    screenX: number,
    screenY: number,
    visible: boolean,
  ) => {
    pendingCursorScreenX = screenX;
    pendingCursorScreenY = screenY;
    pendingCursorVisible = visible;
    if (cursorFrame === 0) {
      cursorFrame = requestAnimationFrame(() => {
        cursorFrame = 0;
        const element = cursorElement;
        if (element) {
          element.style.transform =
            `translate(${pendingCursorScreenX}px, ${pendingCursorScreenY}px) ` +
            "translate(-50%, -50%)";
        }
        if (cursor.visible !== pendingCursorVisible) {
          cursor.visible = pendingCursorVisible;
        }
      });
    }

    const current = workspace;
    if (!current || !collab.connected) return;

    if (!visible) {
      if (collabCursorVisible) {
        collabCursorVisible = false;
        collab.sendCursor(null, null);
      }
      return;
    }

    const now = performance.now();
    if (collabCursorVisible && now - lastCollabCursorSentAt < 33) return;
    lastCollabCursorSentAt = now;
    collabCursorVisible = true;
    current.viewport.screenToDoc(screenX, screenY, collabCursorPoint);
    collab.sendCursor(collabCursorPoint.docX, collabCursorPoint.docY);
  };

  function resetTileSync(): void {
    if (tileFlushTimer !== null) {
      clearTimeout(tileFlushTimer);
      tileFlushTimer = null;
    }
    if (remoteTileFrame !== 0) {
      cancelAnimationFrame(remoteTileFrame);
      remoteTileFrame = 0;
    }
    for (const item of pendingRemoteTiles) item.bitmap.close();
    pendingRemoteTiles.length = 0;
    remoteDecodeQueue.length = 0;
    pendingTiles.clear();
    clearTileFallbacks();
    legacyTileTransport = false;
    tileFlushAgain = false;
    tileVersions.clear();
    tileVersionsProject = "";
    tileVersionsEpoch = "";
    previewActive = false;
    previewLayerId = null;
  }

  function scheduleTileFlush(): void {
    if (tileFlushTimer !== null) return;
    tileFlushTimer = setTimeout(() => {
      tileFlushTimer = null;
      void flushTileSync();
    }, 12);
  }

  function clearTileFallback(layerId: string, tx: number, ty: number): void {
    const key = tileKey(layerId, tx, ty);
    const pending = pendingTileFallbacks.get(key);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingTileFallbacks.delete(key);
  }

  function clearTileFallbacks(): void {
    for (const pending of pendingTileFallbacks.values()) {
      clearTimeout(pending.timer);
    }
    pendingTileFallbacks.clear();
  }

  /**
   * Schedules a legacy JSON fallback for a binary tile. Older room servers
   * silently drop binary frames, leaving the cursor working but no pixels
   * syncing; a missing ack promotes this connection to JSON tile messages.
   */
  function scheduleTileFallback(tile: TileBinaryPayload): void {
    const key = tileKey(tile.layerId, tile.tx, tile.ty);
    const previous = pendingTileFallbacks.get(key);
    if (previous) clearTimeout(previous.timer);

    const pending: PendingTileFallback = {
      layerId: tile.layerId,
      tx: tile.tx,
      ty: tile.ty,
      bytes: tile.bytes,
      timer: setTimeout(() => {
        if (pendingTileFallbacks.get(key) !== pending) return;
        pendingTileFallbacks.delete(key);
        if (!collab.connected) return;
        legacyTileTransport = true;
        collab.sendTile(
          pending.layerId,
          pending.tx,
          pending.ty,
          bytesToBase64(pending.bytes),
        );
      }, TILE_ACK_TIMEOUT_MS),
    };
    pendingTileFallbacks.set(key, pending);
  }

  function queueLayerTiles(
    doc: Document,
    layerId: string,
    rect: Rect,
    tiles: Int32Array | null,
    tileCount: number,
  ): void {
    if (!project.cloud) return;

    let set = pendingTiles.get(layerId);
    if (!set) {
      set = new Set<number>();
      pendingTiles.set(layerId, set);
    }

    if (tiles && tileCount > 0) {
      // Strokes report the exact tile indices they touched.
      const cols = doc.tileColumnCount;
      for (let i = 0; i < tileCount; i++) {
        const index = tiles[i];
        const ty = Math.floor(index / cols);
        const tx = index - ty * cols;
        set.add((ty << 16) | tx);
      }
    } else {
      const range = tileRange(rect, doc.width, doc.height);
      if (!range) {
        if (set.size === 0) pendingTiles.delete(layerId);
        return;
      }
      for (let ty = range.ty0; ty <= range.ty1; ty++) {
        for (let tx = range.tx0; tx <= range.tx1; tx++) {
          set.add((ty << 16) | tx);
        }
      }
    }
    scheduleTileFlush();
  }

  async function flushTileSync(): Promise<void> {
    if (tileFlushRunning) {
      tileFlushAgain = true;
      return;
    }
    tileFlushRunning = true;

    try {
      while (pendingTiles.size > 0) {
        const doc = workspace?.document;
        if (!doc || !collab.connected || !project.cloud) {
          pendingTiles.clear();
          break;
        }

        const entries = [...pendingTiles.entries()];
        pendingTiles.clear();
        const sendBatch: TileBinaryPayload[] = [];
        const flushSendBatch = (): void => {
          if (sendBatch.length === 0) return;
          if (legacyTileTransport) {
            for (const tile of sendBatch) {
              collab.sendTile(
                tile.layerId,
                tile.tx,
                tile.ty,
                bytesToBase64(tile.bytes),
              );
            }
          } else {
            collab.sendTileBatch(sendBatch);
            for (const tile of sendBatch) scheduleTileFallback(tile);
          }
          sendBatch.length = 0;
        };

        for (const [layerId, tileSet] of entries) {
          if (!workspace || workspace.document !== doc) return;
          if (!collab.connected) {
            pendingTiles.clear();
            return;
          }

          const layer = doc.getLayer(layerId);
          if (!layer) continue;

          const tiles = Array.from(tileSet);
          for (let start = 0; start < tiles.length; start += tileEncoders.length) {
            const chunk = tiles.slice(start, start + tileEncoders.length);
            const encoded = await Promise.all(
              chunk.map(async (packed, slot) => {
                const tx = packed & 0xffff;
                const ty = packed >>> 16;
                try {
                  const bytes = await tileEncoders[slot].encode(
                    layer.canvas,
                    tx,
                    ty,
                    doc.width,
                    doc.height,
                  );
                  return { layerId, tx, ty, bytes };
                } catch (error) {
                  console.warn("[collab] Could not encode a tile:", error);
                  return null;
                }
              }),
            );
            if (!collab.connected || workspace?.document !== doc) return;
            for (const tile of encoded) {
              if (!tile) continue;
              sendBatch.push(tile);
              if (sendBatch.length >= TILE_SEND_BATCH) flushSendBatch();
            }
          }
        }
        flushSendBatch();
      }
    } finally {
      tileFlushRunning = false;
      if (tileFlushAgain) {
        tileFlushAgain = false;
        scheduleTileFlush();
      }
    }
  }

  function ensureTileVersionScope(pid: string): void {
    if (tileVersionsProject !== pid || tileVersionsEpoch !== collab.epoch) {
      tileVersionsProject = pid;
      tileVersionsEpoch = collab.epoch;
      tileVersions.clear();
      remoteDecodeQueue.length = 0;
    }
  }

  function recordTileAck(
    layerId: string,
    tx: number,
    ty: number,
    version: number,
  ): void {
    clearTileFallback(layerId, tx, ty);
    if (!project.cloud) return;
    const pid = project.currentId;
    if (!pid) return;
    ensureTileVersionScope(pid);
    const key = tileKey(layerId, tx, ty);
    const previous = tileVersions.get(key);
    if (previous === undefined || version > previous) {
      tileVersions.set(key, version);
    }
  }

  /**
   * Applies every decoded remote tile queued for the current frame in one
   * document change, so a burst of tiles causes one layer sync and one
   * composite instead of one per tile.
   */
  function flushRemoteTiles(): void {
    remoteTileFrame = 0;
    if (pendingRemoteTiles.length === 0) return;

    const batch = pendingRemoteTiles.splice(0, pendingRemoteTiles.length);
    let appliedDocument: Document | null = null;
    try {
      for (const item of batch) {
        if (
          !workspace ||
          workspace.document !== item.document ||
          project.currentId !== item.projectId ||
          tileVersions.get(item.key) !== item.version
        ) {
          continue;
        }
        if (
          item.document.applyRemoteTile(
            item.layerId,
            item.x,
            item.y,
            item.width,
            item.height,
            item.bitmap,
            false,
          )
        ) {
          appliedDocument = item.document;
        }
      }
      if (appliedDocument && workspace?.document === appliedDocument) {
        appliedDocument.emitRemoteChange();
      }
    } finally {
      for (const item of batch) item.bitmap.close();
    }
  }

  function enqueueRemoteTile(tile: TileEntry): void {
    const doc = workspace?.document;
    const pid = project.currentId;
    if (!doc || !project.cloud) return;

    ensureTileVersionScope(pid);

    const key = tileKey(tile.layerId, tile.tx, tile.ty);
    const previous = tileVersions.get(key);
    if (previous !== undefined && tile.version <= previous) return;
    tileVersions.set(key, tile.version);

    remoteDecodeQueue.push({ document: doc, projectId: pid, key, tile });
    pumpRemoteDecodeQueue();
  }

  function pumpRemoteDecodeQueue(): void {
    while (
      remoteDecodeActive < REMOTE_DECODE_CONCURRENCY &&
      remoteDecodeQueue.length > 0
    ) {
      const task = remoteDecodeQueue.shift();
      if (!task) break;
      remoteDecodeActive++;
      void decodeRemoteTile(task).finally(() => {
        remoteDecodeActive--;
        pumpRemoteDecodeQueue();
      });
    }
  }

  async function decodeRemoteTile(task: RemoteDecodeTask): Promise<void> {
    const { document: doc, projectId: pid, key, tile } = task;
    if (
      !workspace ||
      workspace.document !== doc ||
      project.currentId !== pid
    ) {
      return;
    }

    let bitmap: ImageBitmap;
    try {
      const bytes = tile.bytes
        ? new Uint8Array(tile.bytes)
        : new Uint8Array(base64ToBytes(tile.data));
      bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    } catch (error) {
      console.warn("[collab] Could not decode a tile:", error);
      return;
    }

    if (
      !workspace ||
      workspace.document !== doc ||
      project.currentId !== pid ||
      tileVersions.get(key) !== tile.version
    ) {
      bitmap.close();
      return;
    }
    const x = tile.tx * TILE_SIZE;
    const y = tile.ty * TILE_SIZE;
    if (x >= doc.width || y >= doc.height) {
      bitmap.close();
      return;
    }
    const width = Math.min(bitmap.width, doc.width - x);
    const height = Math.min(bitmap.height, doc.height - y);
    pendingRemoteTiles.push({
      document: doc,
      projectId: pid,
      key,
      version: tile.version,
      layerId: tile.layerId,
      x,
      y,
      width,
      height,
      bitmap,
    });
    if (remoteTileFrame === 0) {
      remoteTileFrame = requestAnimationFrame(flushRemoteTiles);
    }
  }

  function sendStrokePreview(
    active: boolean,
    docX: number,
    docY: number,
  ): void {
    collab.sendPreview({
      layerId: active ? previewLayerId : null,
      docX,
      docY,
      color: color.hex,
      size: tools.size,
      erasing: tools.tool === "eraser",
      active,
    });
  }

  function handleStrokePreview(
    phase: "start" | "move" | "end",
    docX: number,
    docY: number,
  ): void {
    if (!project.cloud || !collab.connected) return;

    if (phase === "start") {
      previewActive = true;
      previewLayerId = layers.activeLayerId || null;
      previewLastSentAt = performance.now();
      sendStrokePreview(true, docX, docY);
      return;
    }

    if (phase === "move") {
      if (!previewActive) return;
      const now = performance.now();
      if (now - previewLastSentAt < 50) return;
      previewLastSentAt = now;
      sendStrokePreview(true, docX, docY);
      return;
    }

    if (!previewActive) return;
    previewActive = false;
    sendStrokePreview(false, 0, 0);
    previewLayerId = null;
  }

  /** Tears down the current document, renderer, input, and project tracking. */
  const closeWorkspace = () => {
    const current = workspace;
    if (!current) return;
    workspace = null;

    current.resizeObserver.disconnect();
    window.removeEventListener("resize", current.applySize);
    current.unsubscribeChange();
    current.unsubscribeNotice();
    current.unsubscribeTransform();
    current.unsubscribePixels();
    current.input.destroy();
    current.renderer.destroy();
    resetTileSync();

    if (cursorFrame !== 0) {
      cancelAnimationFrame(cursorFrame);
      cursorFrame = 0;
    }
    if (overlayFrame !== 0) {
      cancelAnimationFrame(overlayFrame);
      overlayFrame = 0;
    }

    project.detach();
    layers.detach();

    brushEngine = null;
    history = null;
    canUndo = false;
    canRedo = false;
    hasSelection = false;
    cursor.visible = false;

    // Release layer canvases, history snapshots, and document-sized buffers
    // before the new document takes over.
    current.document.dispose();
  };

  const mountWorkspace = (
    canvas: HTMLCanvasElement,
    inkDocument: Document,
    meta: ProjectMeta | null,
    cloudRole: CloudRole | null = null,
  ) => {
    if (workspace?.document.floatingSelection) {
      workspace.document.commitTransform();
    }
    closeWorkspace();

    // Reference windows belong to the project that was open. Untracked because
    // the startup mount effect owns this call and must not track writes.
    untrack(() => references.clear());

    untrack(() => layers.attach(inkDocument));
    const viewport = new Viewport();
    const renderer = new Canvas2DRenderer(canvas, inkDocument, viewport);
    const unsubscribeChange = inkDocument.onChange(() => {
      renderer.markDirty();
      hasSelection = !inkDocument.selection.isEmpty();
    });
    const unsubscribeNotice = inkDocument.onNotice(showToast);
    const unsubscribeTransform = inkDocument.onTransformChange((active) => {
      if (!active && tools.tool === "transform") {
        tools.setTool(toolBeforeTransform);
      }
    });
    const unsubscribePixels = inkDocument.onPixelsChanged(
      (layerId, rect, tiles, tileCount) => {
        if (project.cloud) {
          queueLayerTiles(inkDocument, layerId, rect, tiles, tileCount);
        }
      },
    );

    const historyManager = new History(inkDocument, () => {
      canUndo = historyManager.canUndo;
      canRedo = historyManager.canRedo;
    });

    const selectTool = new SelectTool(inkDocument, viewport, () => {
      renderer.markDirty();
    });
    selectTool.shape = untrack(() => tools.selectShape);
    selectTool.mode = untrack(() => tools.selectMode);
    selectTool.tolerance = untrack(() => tools.wandTolerance);
    selectTool.contiguous = untrack(() => tools.wandContiguous);
    selectTool.sample = untrack(() => tools.wandSample);

    const transformTool = new TransformTool(inkDocument, viewport, () => {
      renderer.markDirty();
    });
    transformTool.uniform = untrack(() => tools.transformUniform);
    transformTool.snap = untrack(() => tools.transformSnap);

    const brush = new BrushEngine(
      inkDocument,
      untrack(() => getBrushPreset(tools.activeBrushId)),
      historyManager,
      () => {
        if (inkDocument.strokeActive) {
          // Preview ticks only repaint; only a committed change marks the
          // project dirty and schedules an autosave.
          renderer.markDirty();
        } else {
          inkDocument.emitChange();
        }
      },
      showToast,
      () => recentColors.push(color.hex),
    );

    const eyedropper = new Eyedropper();

    const input = new ViewportInput(
      canvas,
      viewport,
      brush,
      historyManager,
      selectTool,
      transformTool,
      handleCursor,
      () => {
        renderer.markDirty();
        viewportZoom = viewport.zoom;
        scheduleOverlay();
      },
      scheduleOverlay,
    );
    input.enabled = !untrack(() => galleryOpen);
    input.selectActive = untrack(() => tools.tool === "select");
    input.eyedropper = {
      sample: (docX, docY) =>
        eyedropper.sample(
          inkDocument,
          renderer,
          docX,
          docY,
          tools.eyedropperSize,
          tools.eyedropperSource,
        ),
      hover: (sample, screenX, screenY, docX, docY) => {
        loupeState.screenX = screenX;
        loupeState.screenY = screenY;
        loupeState.docX = docX;
        loupeState.docY = docY;
        loupeState.color = sample;
        loupeActive = true;
        drawOverlay();
      },
      apply: (sample) => {
        loupeActive = false;
        drawOverlay();

        if (!sample) {
          showToast("Nothing to pick");
        } else {
          color.setRGB(sample.r, sample.g, sample.b);
        }
        tools.restorePreviousTool();
      },
      cancel: () => {
        loupeActive = false;
        drawOverlay();
        tools.restorePreviousTool();
      },
    };
    input.onHoldToPick = () => tools.selectEyedropper();
    input.onReadOnly = () => showToast("Viewer access is read-only");
    input.onStrokePreview = handleStrokePreview;
    inkDocument.layerEditGuard = (layerId) => collab.lockReason(layerId);
    hasSelection = !inkDocument.selection.isEmpty();

    untrack(() => {
      if (meta && cloudRole) {
        project.attachCloud(inkDocument, meta, cloudRole === "viewer");
      } else if (meta) {
        project.attachLoaded(inkDocument, meta);
      } else {
        project.attachNew(inkDocument);
      }
    });

    brushEngine = brush;
    history = historyManager;

    let hasFitted = false;

    const applySize = () => {
      const bounds = canvas.getBoundingClientRect();
      const screenWidth = Math.max(1, bounds.width);
      const screenHeight = Math.max(1, bounds.height);

      renderer.resize(
        screenWidth,
        screenHeight,
        window.devicePixelRatio || 1,
      );
      resizeRopeOverlay();

      if (!hasFitted && screenWidth > 1 && screenHeight > 1) {
        viewport.fit(
          inkDocument.width,
          inkDocument.height,
          screenWidth,
          screenHeight,
          48,
        );
        hasFitted = true;
        viewportZoom = viewport.zoom;
        renderer.markDirty();
      }
    };

    applySize();

    const resizeObserver = new ResizeObserver(applySize);
    resizeObserver.observe(canvas);
    window.addEventListener("resize", applySize);

    workspace = {
      document: inkDocument,
      viewport,
      resizeObserver,
      applySize,
      unsubscribeChange,
      unsubscribeNotice,
      unsubscribeTransform,
      unsubscribePixels,
      input,
      renderer,
      eyedropper,
      selectTool,
      transformTool,
    };
  };

  const REFERENCE_SAVE_DELAY_MS = 1000;

  let referenceSaveTimer: ReturnType<typeof setTimeout> | null = null;
  let savedReferenceRevision = 0;
  let referenceSaveUnwritten = false;
  let referenceSaveChain: Promise<void> = Promise.resolve();

  /** Serializes reference writes so two saves never overlap. */
  const writeReferences = (projectId: string): Promise<void> => {
    const items = references.toSaveItems();

    referenceSaveChain = referenceSaveChain
      .catch(() => {
        // A failed write must not block later ones.
      })
      .then(async () => {
        try {
          await saveReferences(projectId, items);
        } catch (error) {
          console.warn("[references] Could not save references:", error);
        }
      });

    return referenceSaveChain;
  };

  const cancelReferenceSaveTimer = (): void => {
    if (referenceSaveTimer === null) return;
    clearTimeout(referenceSaveTimer);
    referenceSaveTimer = null;
  };

  /**
   * Writes pending reference changes immediately, used before a project switch
   * and when the window is hidden. Setting the revision first stops the clear
   * that follows a switch from scheduling an empty save.
   */
  const flushReferenceSave = async (projectId: string): Promise<void> => {
    cancelReferenceSaveTimer();
    const unsaved = referenceSaveUnwritten;
    referenceSaveUnwritten = false;
    savedReferenceRevision = references.revision;
    if (projectId === "" || !unsaved) return;
    await writeReferences(projectId);
  };

  const readProjectReferences = async (
    id: string,
  ): Promise<ReferenceFileEntry[]> => {
    try {
      return await loadReferences(id);
    } catch (error) {
      console.warn("[references] Could not load references:", error);
      return [];
    }
  };

  const openGalleryProject = async (id: string): Promise<void> => {
    const saved = await project.flush();
    if (!saved) {
      throw new Error(
        project.error || "Could not save the current project.",
      );
    }
    await flushReferenceSave(project.currentId);

    const canvas = canvasElement;
    if (!canvas) throw new Error("The canvas is not ready.");

    const loaded = await loadProject(id);
    const savedReferences = await readProjectReferences(id);
    mountWorkspace(canvas, loaded.doc, loaded.meta);
    await references.restore(savedReferences);
    showToast(`Opened ${loaded.meta.name}`);
  };

  const createGalleryProject = async (
    name: string,
    width: number,
    height: number,
  ): Promise<void> => {
    const saved = await project.flush();
    if (!saved) {
      throw new Error(
        project.error || "Could not save the current project.",
      );
    }
    await flushReferenceSave(project.currentId);

    const canvas = canvasElement;
    if (!canvas) throw new Error("The canvas is not ready.");

    mountWorkspace(canvas, new Document(width, height), null);
    project.setName(name);
    project.touch();
    void project.saveNow();
    showToast(`Created ${name}`);
  };

  const openCloudGalleryProject = async (id: string): Promise<void> => {
    const saved = await project.flush();
    if (!saved) {
      throw new Error(
        project.error || "Could not save the current project.",
      );
    }
    await flushReferenceSave(project.currentId);

    const canvas = canvasElement;
    if (!canvas) throw new Error("The canvas is not ready.");

    const loaded = await loadCloudProject(
      id,
      auth.token,
      auth.user?.id ?? "",
    );
    const savedReferences = await readProjectReferences(id);
    mountWorkspace(canvas, loaded.doc, loaded.meta, loaded.role);
    await references.restore(savedReferences);
    showToast(`Opened ${loaded.meta.name}`);
  };

  const createCloudGalleryProject = async (
    name: string,
    width: number,
    height: number,
  ): Promise<void> => {
    const saved = await project.flush();
    if (!saved) {
      throw new Error(
        project.error || "Could not save the current project.",
      );
    }
    await flushReferenceSave(project.currentId);

    const canvas = canvasElement;
    if (!canvas) throw new Error("The canvas is not ready.");

    const inkDocument = new Document(width, height);
    let meta: ProjectMeta;
    try {
      meta = await createCloudProjectOnServer(
        inkDocument,
        { name, width, height },
        auth.token,
        auth.user?.id ?? "",
      );
    } catch (error) {
      inkDocument.dispose();
      throw error;
    }

    mountWorkspace(canvas, inkDocument, meta, "owner");
    showToast(`Created ${name}`);
  };

  const handleCurrentProjectDeleted = (): void => {
    // The folder is already gone; drop pending writes so they cannot recreate
    // it, and never flush references back into a deleted project.
    cancelReferenceSaveTimer();
    referenceSaveUnwritten = false;
    savedReferenceRevision = references.revision;

    const canvas = canvasElement;
    if (!canvas) return;

    mountWorkspace(canvas, new Document(2048, 2048), null);
  };

  const exportPngProject = async (
    background: ImageBackground,
  ): Promise<string | null> => {
    const inkDocument = workspace?.document;
    if (!inkDocument) throw new Error("No document is open.");

    const bytes = await exportPng(inkDocument, background);
    return saveExportFile(project.name, bytes, "png");
  };

  const exportJpgProject = async (
    quality: number,
  ): Promise<string | null> => {
    const inkDocument = workspace?.document;
    if (!inkDocument) throw new Error("No document is open.");

    const bytes = await exportJpg(inkDocument, quality);
    return saveExportFile(project.name, bytes, "jpg");
  };

  const exportProjectFile = async (): Promise<string | null> => {
    const inkDocument = workspace?.document;
    if (!inkDocument) throw new Error("No document is open.");
    if (inkDocument.floatingSelection) inkDocument.commitTransform();

    const bytes = await saveToBytes(inkDocument, {
      id: project.currentId,
      name: project.name,
      createdAt: project.createdAtIso,
    });
    return saveExportFile(project.name, bytes, "project");
  };

  const importCloudGalleryProject = async (): Promise<boolean> => {
    const bytes = await pickProjectFile();
    if (bytes === null) return false;

    const saved = await project.flush();
    if (!saved) {
      throw new Error(
        project.error || "Could not save the current project.",
      );
    }
    await flushReferenceSave(project.currentId);

    const loaded = await loadFromBytes(bytes);
    let mounted = false;

    try {
      const canvas = canvasElement;
      if (!canvas) throw new Error("The canvas is not ready.");

      const name =
        loaded.meta.name.trim().slice(0, 120) || "Imported project";
      const meta = await createCloudProjectOnServer(
        loaded.doc,
        { name, width: loaded.doc.width, height: loaded.doc.height },
        auth.token,
        auth.user?.id ?? "",
      );

      mountWorkspace(canvas, loaded.doc, meta, "owner");
      mounted = true;
      showToast(`Imported ${meta.name} to cloud`);
      return true;
    } catch (error) {
      if (!mounted) loaded.doc.dispose();
      throw error;
    }
  };

  const importGalleryProject = async (): Promise<boolean> => {
    const bytes = await pickProjectFile();
    if (bytes === null) return false;

    const saved = await project.flush();
    if (!saved) {
      throw new Error(
        project.error || "Could not save the current project.",
      );
    }
    await flushReferenceSave(project.currentId);

    const loaded = await loadFromBytes(bytes);
    let mounted = false;

    try {
      const meta = await saveProject(loaded.doc, {
        id: crypto.randomUUID(),
        name: loaded.meta.name.trim() || "Imported project",
        createdAt: loaded.meta.createdAt,
      });

      const canvas = canvasElement;
      if (!canvas) throw new Error("The canvas is not ready.");

      mountWorkspace(canvas, loaded.doc, meta);
      mounted = true;
      showToast(`Imported ${meta.name}`);
      return true;
    } catch (error) {
      if (!mounted) loaded.doc.dispose();
      throw error;
    }
  };

  const undo = () => {
    history?.undo();
  };

  const redo = () => {
    history?.redo();
  };

  const selectAll = () => {
    if (workspace?.document.selectAll()) showToast("Selected all");
  };

  const deselectSelection = () => {
    if (workspace?.document.deselect()) showToast("Deselected");
  };

  const invertSelection = () => {
    if (workspace?.document.invertSelection()) {
      showToast("Selection inverted");
    }
  };

  const clearSelectionPixels = () => {
    if (workspace?.document.clearSelection()) showToast("Selection cleared");
  };

  const fillSelectionPixels = () => {
    if (workspace?.document.fillSelection(color.hex)) {
      showToast("Filled selection");
    }
  };

  const copySelectionPixels = () => {
    if (workspace?.document.copySelection()) showToast("Copied");
  };

  const cutSelectionPixels = () => {
    if (workspace?.document.cutSelection()) showToast("Cut");
  };

  const duplicateSelectionPixels = () => {
    if (workspace?.document.duplicateToNewLayer()) {
      showToast("Duplicated to new layer");
    }
  };

  const pasteClipboard = () => {
    const current = workspace;
    if (!current) return;
    if (current.document.floatingSelection) current.document.commitTransform();

    const previous = currentPaintTool();
    const rect = canvasElement?.getBoundingClientRect();
    const screenX = rect ? rect.width * 0.5 : window.innerWidth * 0.5;
    const screenY = rect ? rect.height * 0.5 : window.innerHeight * 0.5;
    const point = current.viewport.screenToDoc(screenX, screenY);
    const pasted = current.document.pasteClipboard(point.docX, point.docY);
    if (!pasted) return;

    if (current.document.floatingSelection) {
      toolBeforeTransform = previous;
      tools.setTool("transform");
    }
    showToast("Pasted as new layer");
  };

  const featherSelection = (radiusPx: number) => {
    if (workspace?.document.featherSelection(radiusPx)) {
      showToast("Selection feathered");
    }
  };

  const currentPaintTool = (): "brush" | "eraser" | "select" => {
    if (tools.tool === "brush" || tools.tool === "eraser") return tools.tool;
    if (tools.tool === "eyedropper") {
      const previous = tools.previousTool;
      if (
        previous === "brush" ||
        previous === "eraser" ||
        previous === "select"
      ) {
        return previous;
      }
    }
    return "select";
  };

  /** Refuses to enter the eyedropper while a floating transform is active. */
  const canStartEyedropper = (): boolean => {
    if (tools.tool === "transform" || workspace?.document.floatingSelection) {
      showToast("Finish the transform first");
      return false;
    }
    return true;
  };

  const requestEyedropper = (): void => {
    if (!canStartEyedropper()) return;
    tools.selectEyedropper();
  };

  const beginAltEyedropper = (): void => {
    if (tools.tool === "eyedropper") return;
    if (!canStartEyedropper()) return;
    altEyedropperActive = true;
    tools.selectEyedropper();
  };

  const LARGE_IMPORT_BYTES = 10 * 1024 * 1024;
  const dragDropEnabled =
    typeof window !== "undefined" &&
    window.matchMedia("(any-pointer: fine)").matches;

  const isSupportedImageFile = (file: File): boolean =>
    file.type === "image/png" ||
    file.type === "image/jpeg" ||
    file.type === "image/webp";

  /**
   * Imports files one at a time, awaiting each. A multi-file selection skips
   * the adjust transform so the user is not forced through one per file.
   */
  const importImages = async (files: File[]): Promise<void> => {
    const doc = workspace?.document;
    if (!doc) return;
    if (doc.floatingSelection) doc.commitTransform();

    const multiple = files.length > 1;
    let imported = 0;
    let stoppedAtCap = false;

    for (const file of files) {
      if (workspace?.document !== doc) return;

      if (doc.layers.length >= MAX_LAYERS) {
        stoppedAtCap = true;
        break;
      }

      if (file.size > LARGE_IMPORT_BYTES) showToast("Importing image...");

      try {
        const canvas = await decodeImageFile(file);
        if (workspace?.document !== doc) return;

        const layer = doc.importImageAsLayer(
          canvas,
          file.name,
          !multiple && tools.adjustAfterImport,
        );
        if (!layer) {
          stoppedAtCap = doc.layers.length >= MAX_LAYERS;
          break;
        }

        imported++;
        showToast(`Imported ${layer.name}`);

        if (doc.floatingSelection) {
          toolBeforeTransform = currentPaintTool();
          tools.setTool("transform");
        }
      } catch (error) {
        showToast(
          error instanceof Error ? error.message : "Could not read image",
        );
      }
    }

    if (stoppedAtCap) {
      showToast(
        `Imported ${imported} of ${files.length}, layer limit reached`,
      );
    }
  };

  const handleDragOver = (event: DragEvent): void => {
    if (!dragDropEnabled || galleryOpen) return;
    const transfer = event.dataTransfer;
    if (!transfer || !Array.from(transfer.types).includes("Files")) return;
    event.preventDefault();
    transfer.dropEffect = "copy";
  };

  /** Sends files to the remembered destination, or asks where they should go. */
  const requestImport = (files: File[]): void => {
    if (files.length === 0) return;

    const remembered = importChoice.remembered;
    if (remembered !== null) {
      routeImport(files, remembered);
      return;
    }

    pendingImportFiles = files;
    importChooserOpen = true;
  };

  const routeImport = (files: File[], target: ImportTarget): void => {
    if (target === "layer") {
      void importImages(files);
      return;
    }

    void addReferences(files);
  };

  /** "As reference" destination: one floating window per picked file. */
  const addReferences = async (files: File[]): Promise<void> => {
    for (const file of files) {
      await references.add(file);
    }
  };

  const toggleReferences = (): void => {
    if (references.count === 0) return;
    references.toggleHidden();
    showToast(references.hidden ? "References hidden" : "References shown");
  };

  const importReferenceToLayer = (reference: Reference): void => {
    const file = new File([reference.blob], reference.name, {
      type: reference.blob.type,
    });
    void importImages([file]);
  };

  /**
   * Reference eyedropper: the window forwards bitmap coordinates; the shared
   * eyedropper samples them and drives the same loupe overlay.
   */
  const hoverReferenceSample = (
    reference: Reference,
    bitmapX: number,
    bitmapY: number,
    screenX: number,
    screenY: number,
  ): void => {
    const current = workspace;
    if (!current) return;

    const sampled = current.eyedropper.sampleImage(
      reference.bitmap,
      bitmapX,
      bitmapY,
      tools.eyedropperSize,
    );

    loupeState.screenX = screenX;
    loupeState.screenY = screenY;
    loupeState.docX = bitmapX;
    loupeState.docY = bitmapY;
    loupeState.color = sampled;
    loupeActive = true;
    scheduleOverlay();
  };

  const applyReferenceSample = (
    reference: Reference,
    bitmapX: number,
    bitmapY: number,
    screenX: number,
    screenY: number,
  ): void => {
    const current = workspace;
    if (!current) return;

    const sampled = current.eyedropper.sampleImage(
      reference.bitmap,
      bitmapX,
      bitmapY,
      tools.eyedropperSize,
    );

    loupeState.screenX = screenX;
    loupeState.screenY = screenY;
    loupeState.docX = bitmapX;
    loupeState.docY = bitmapY;
    loupeState.color = sampled;
    loupeActive = false;
    drawOverlay();

    if (!sampled) {
      showToast("Nothing to pick");
    } else {
      color.setRGB(sampled.r, sampled.g, sampled.b);
    }
    tools.restorePreviousTool();
  };

  const cancelReferenceSample = (): void => {
    if (!loupeActive) return;
    loupeActive = false;
    drawOverlay();
  };

  const chooseImportTarget = (
    target: ImportTarget,
    remember: boolean,
  ): void => {
    if (remember) importChoice.remember(target);

    const files = pendingImportFiles;
    pendingImportFiles = [];
    importChooserOpen = false;
    routeImport(files, target);
  };

  const cancelImportChoice = (): void => {
    pendingImportFiles = [];
    importChooserOpen = false;
  };

  const handleDrop = (event: DragEvent): void => {
    if (!dragDropEnabled || galleryOpen) return;
    const transfer = event.dataTransfer;
    if (!transfer) return;
    event.preventDefault();

    const files = Array.from(transfer.files).filter(isSupportedImageFile);
    if (files.length > 0) requestImport(files);
  };

  const startTransform = () => {
    const doc = workspace?.document;
    if (!doc || doc.floatingSelection) return;

    const previous = currentPaintTool();
    if (!doc.beginTransform()) return;
    toolBeforeTransform = previous;
    tools.setTool("transform");
  };

  const commitTransform = () => {
    workspace?.transformTool.commit();
  };

  const cancelTransform = () => {
    workspace?.transformTool.cancel();
  };

  const flipTransform = (axis: "h" | "v") => {
    workspace?.transformTool.flip(axis);
  };

  const addLayerShortcut = () => {
    if (!layers.addLayer()) showToast("Layer limit reached (20)");
  };

  const duplicateLayerShortcut = () => {
    const layer = layers.activeLayer;
    if (!layer) return;
    if (!layers.duplicateLayer(layer.id)) {
      showToast("Layer limit reached (20)");
    }
  };

  const mergeLayerShortcut = () => {
    const layer = layers.activeLayer;
    if (!layer) return;
    if (layers.mergeDown(layer.id)) return;

    const bottomId = layers.layers[0]?.id;
    showToast(
      bottomId === layer.id
        ? "Can't merge the bottom layer"
        : "Layer is locked",
    );
  };

  const clearLayerShortcut = () => {
    const layer = layers.activeLayer;
    if (!layer) return;
    if (!layers.clearLayer(layer.id)) showToast("Layer is locked");
  };

  const flipCanvasShortcut = (axis: "h" | "v") => {
    if (layers.flipDocument(axis)) showToast("Canvas flipped");
  };

  $effect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;

      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "s"
      ) {
        event.preventDefault();
        void project.saveNow();
        return;
      }

      if (event.key === "Alt") {
        // Keep the browser menu from stealing focus, then switch temporarily.
        event.preventDefault();
        if (!event.repeat && !galleryOpen && !isEditable(target)) {
          beginAltEyedropper();
        }
        return;
      }

      if (galleryOpen) return;

      if (
        event.key === "Tab" &&
        event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !isEditable(target) &&
        references.count > 0
      ) {
        event.preventDefault();
        toggleReferences();
        return;
      }

      if (
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !isEditable(target)
      ) {
        const plainKey = event.key.toLowerCase();
        if (plainKey === "b") {
          event.preventDefault();
          tools.selectTool("brush");
          return;
        }
        if (plainKey === "e") {
          event.preventDefault();
          tools.selectTool("eraser");
          return;
        }
        if (plainKey === "i") {
          event.preventDefault();
          requestEyedropper();
          return;
        }
        if (plainKey === "w") {
          event.preventDefault();
          tools.selectShape = "wand";
          tools.setTool("select");
          return;
        }
        if (plainKey === "m") {
          event.preventDefault();
          tools.selectShape = "rect";
          tools.setTool("select");
          return;
        }
      }

      if (
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        (event.key === "[" || event.key === "]") &&
        !isEditable(target)
      ) {
        event.preventDefault();
        tools.adjustStabilizationAmount(
          event.key === "]" ? 0.05 : -0.05,
        );
        return;
      }

      if (event.key === "Delete") {
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        if (target !== document.body && target !== document.documentElement) {
          return;
        }
        event.preventDefault();
        if (workspace?.document.selection.isEmpty()) {
          clearLayerShortcut();
        } else {
          clearSelectionPixels();
        }
        return;
      }

      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (isEditable(target)) return;

      const key = event.key.toLowerCase();
      if (key === "a" && !event.shiftKey) {
        event.preventDefault();
        selectAll();
        return;
      }
      if (key === "d" && !event.shiftKey) {
        event.preventDefault();
        deselectSelection();
        return;
      }
      if (key === "i" && event.shiftKey) {
        event.preventDefault();
        invertSelection();
        return;
      }
      if (key === "c" && !event.shiftKey) {
        event.preventDefault();
        copySelectionPixels();
        return;
      }
      if (key === "x" && !event.shiftKey) {
        event.preventDefault();
        cutSelectionPixels();
        return;
      }
      if (key === "v" && !event.shiftKey) {
        event.preventDefault();
        pasteClipboard();
        return;
      }
      if (key === "t" && !event.shiftKey) {
        event.preventDefault();
        startTransform();
        return;
      }
      if (key === "n" && event.shiftKey) {
        event.preventDefault();
        addLayerShortcut();
      } else if (key === "j" && !event.shiftKey) {
        event.preventDefault();
        duplicateLayerShortcut();
      } else if (key === "e" && !event.shiftKey) {
        event.preventDefault();
        mergeLayerShortcut();
      } else if (key === "h" && event.shiftKey) {
        event.preventDefault();
        flipCanvasShortcut("h");
      } else if (key === "v" && event.shiftKey) {
        event.preventDefault();
        flipCanvasShortcut("v");
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== "Alt") return;
      event.preventDefault();
      if (!altEyedropperActive) return;
      altEyedropperActive = false;
      tools.restorePreviousTool();
    };

    const onWindowBlur = () => {
      if (!altEyedropperActive) return;
      altEyedropperActive = false;
      tools.restorePreviousTool();
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onWindowBlur);
    };
  });

  $effect(() => {
    if (!import.meta.env.DEV) return;

    const runSelfTest = () => {
      void (async () => {
        const { runColorSelfTest } = await import(
          "$lib/dev/colorSelfTest"
        );
        runColorSelfTest();

        const { runEyedropperSelfTest } = await import(
          "$lib/dev/eyedropperSelfTest"
        );
        await runEyedropperSelfTest();

        const { runLayerSelfTest } = await import(
          "$lib/dev/layerSelfTest"
        );
        runLayerSelfTest();

        const { runProjectSelfTest } = await import(
          "$lib/dev/projectSelfTest"
        );
        await runProjectSelfTest();

        const { runImportSelfTest } = await import(
          "$lib/dev/importSelfTest"
        );
        await runImportSelfTest();

        const { runReferenceSelfTest } = await import(
          "$lib/dev/referenceSelfTest"
        );
        await runReferenceSelfTest();

        const { runFlipSelfTest } = await import(
          "$lib/dev/flipSelfTest"
        );
        runFlipSelfTest();

        const { runStabilizerSelfTest } = await import(
          "$lib/dev/stabilizerSelfTest"
        );
        runStabilizerSelfTest();

        const { runStabilizedStrokeSelfTest } = await import(
          "$lib/dev/stabilizedStrokeSelfTest"
        );
        runStabilizedStrokeSelfTest();

        const { runSelectionSelfTest } = await import(
          "$lib/dev/selectionSelfTest"
        );
        runSelectionSelfTest();

        const {
          runSelectionHardeningSelfTest,
          runSelectionPerformanceTest,
        } = await import("$lib/dev/selectionHardeningSelfTest");
        runSelectionHardeningSelfTest();
        runSelectionPerformanceTest();
      })().catch((error: unknown) => {
        console.error("[self-test]", error);
      });
    };

    if (new URLSearchParams(window.location.search).has("selftest")) {
      runSelfTest();
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "F3") return;
      event.preventDefault();
      runSelfTest();
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  // The initial scratch document is created only when the gallery closes
  // without opening a project, so launch does not allocate a blank workspace
  // behind the gallery. Opening/creating a project mounts its own workspace
  // first, which this effect then leaves alone.
  $effect(() => {
    const open = galleryOpen;
    const canvas = canvasElement;
    if (open || !canvas) return;

    untrack(() => {
      if (!workspace) {
        mountWorkspace(canvas, new Document(2048, 2048), null);
      }
    });
  });

  $effect(() => {
    if (perfInitialized) return;
    perfInitialized = true;
    const enabled = readPerfEnabled();
    perfEnabled = enabled;
    perf.enabled = enabled;
    if (enabled) perf.reset();
  });

  $effect(() => {
    const canvas = canvasElement;
    if (!canvas) return;

    return () => {
      closeWorkspace();

      if (toastTimer !== null) {
        clearTimeout(toastTimer);
        toastTimer = null;
      }
      toastMessage = "";
    };
  });

  $effect(() => {
    // Apply the latest position whenever the cursor element is mounted.
    const element = cursorElement;
    if (!element) return;
    element.style.transform =
      `translate(${pendingCursorScreenX}px, ${pendingCursorScreenY}px) ` +
      "translate(-50%, -50%)";
  });

  $effect(() => {
    const engine = brushEngine;
    if (engine) {
      engine.preset = activeBrush;
      engine.size = tools.size;
      engine.opacity = tools.opacity;
      engine.color = color.rgb;
      engine.mode = tools.tool === "eraser" ? "eraser" : "brush";

      const stabilization = tools.stabilization;
      engine.stabilization.mode = stabilization.mode;
      engine.stabilization.amount = stabilization.amount;
      engine.stabilization.catchUp = stabilization.catchUp;
    }
  });

  $effect(() => {
    const current = workspace;
    if (current) {
      current.input.enabled = !galleryOpen;
      current.input.readOnly = project.readOnly;
    }
  });

  $effect(() => {
    // Opening the gallery clears any overlay content above the UI layer;
    // closing it redraws current remote cursors/previews and the rope guide.
    galleryOpen;
    untrack(() => drawOverlay());
  });

  $effect(() => {
    const current = workspace;
    if (!current) return;

    current.input.selectActive = tools.tool === "select";
    current.input.setEyedropperActive(tools.tool === "eyedropper");
    current.input.holdToPick = tools.holdToPick;
    current.input.barrelButtonPicks = tools.barrelButtonPicks;
    if (tools.tool === "eyedropper") cursor.visible = false;
    current.selectTool.shape = tools.selectShape;
    current.selectTool.mode = tools.selectMode;
    current.selectTool.tolerance = tools.wandTolerance;
    current.selectTool.contiguous = tools.wandContiguous;
    current.selectTool.sample = tools.wandSample;
    current.transformTool.uniform = tools.transformUniform;
    current.transformTool.snap = tools.transformSnap;
  });

  $effect(() => {
    const tool = tools.tool;
    const doc = workspace?.document;
    if (!doc || !doc.floatingSelection) return;
    if (tool === "transform") return;
    doc.commitTransform();
  });

  $effect(() => {
    // Redraw (or clear) the rope guide when the toggle changes.
    tools.showRope;
    drawOverlay();
  });

  $effect(() => {
    references.setNoticeHandler(showToast);
  });

  $effect(() => {
    void (async () => {
      const search = window.location.search;
      if (auth.isWebCallback(search)) {
        const signedIn = await auth.completeWebCallback(search);
        window.history.replaceState(
          null,
          "",
          `${window.location.pathname}${window.location.hash}`,
        );
        if (!signedIn && auth.error) showToast(auth.error);
      }
      await auth.init();
    })();
  });

  $effect(() => {
    layers.onPropertiesChanged = (id, partial) => {
      collab.sendLayerMeta(id, partial);
    };
    collab.onCursor = () => scheduleOverlay();
    collab.onLayerMeta = (layerId, changes) => {
      workspace?.document.applyRemoteLayerProperties(layerId, changes);
    };
    collab.onProjectUpdated = (info) => {
      showToast(`${info.name} saved changes`);
    };
    collab.onLockDenied = (message) => showToast(message);
    collab.onTile = (tile) => enqueueRemoteTile(tile);
    collab.onTileAck = (layerId, tx, ty, version) =>
      recordTileAck(layerId, tx, ty, version);
    collab.onPreview = () => scheduleOverlay();

    return () => {
      layers.onPropertiesChanged = null;
      collab.onCursor = null;
      collab.onLayerMeta = null;
      collab.onProjectUpdated = null;
      collab.onLockDenied = null;
      collab.onTile = null;
      collab.onTileAck = null;
      collab.onPreview = null;
    };
  });

  $effect(() => {
    const cloud = project.cloud;
    const projectId = project.currentId;
    const token = auth.token;
    const userId = auth.user?.id ?? "";
    const signedIn = auth.status === "signedIn";

    if (!cloud || !projectId || !signedIn || !token || !userId) {
      collabCursorVisible = false;
      previewActive = false;
      previewLayerId = null;
      collab.disconnect();
      return;
    }

    collab.connect(projectId, token, userId);
  });

  $effect(() => {
    const connected = collab.connected;
    const connectionId = collab.connectionId;
    const layerId = layers.activeLayerId;
    const role = collab.role;
    const readOnly = project.readOnly;

    if (!connected || !connectionId || layerId === "") return;

    collab.sendActiveLayer(layerId);
    if (role === "viewer" || readOnly) {
      collab.releaseLayerLock();
    } else {
      collab.requestLayerLock(layerId);
    }
  });

  $effect(() => {
    const connected = collab.connected;
    const sessionKey = connected
      ? `${collab.projectId}:${collab.connectionId}`
      : "";
    const cloud = project.cloud;
    const currentProjectId = project.currentId;
    const savedAt = project.lastSavedAt ?? "";

    if (!connected || !cloud || collab.projectId !== currentProjectId) {
      collabSaveKey = "";
      return;
    }

    if (collabSaveKey !== sessionKey) {
      collabSaveKey = sessionKey;
      lastCollabSaveNotice = savedAt;
      return;
    }

    if (savedAt === "" || savedAt === lastCollabSaveNotice) return;
    lastCollabSaveNotice = savedAt;
    untrack(() => collab.notifyProjectUpdated());
  });

  $effect(() => {
    // Debounced reference persistence: reference changes never touch the
    // document, its dirty flag, or history.
    const revision = references.revision;
    const projectId = project.currentId;
    if (revision === savedReferenceRevision || projectId === "") return;

    savedReferenceRevision = revision;
    referenceSaveUnwritten = true;
    cancelReferenceSaveTimer();
    referenceSaveTimer = setTimeout(() => {
      referenceSaveTimer = null;
      referenceSaveUnwritten = false;
      void writeReferences(projectId);
    }, REFERENCE_SAVE_DELAY_MS);
  });

  $effect(() => {
    const flush = () => {
      if (project.currentId === "") return;
      void flushReferenceSave(project.currentId);
    };

    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };

    window.addEventListener("pagehide", flush);
    window.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("visibilitychange", onVisibility);
    };
  });

  $effect(() => {
    // Leaving the eyedropper must clear a reference hover loupe.
    if (tools.tool !== "eyedropper" && loupeActive) {
      loupeActive = false;
      drawOverlay();
    }
  });

  $effect(() => {
    const onResize = () => references.clampAll();

    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
    };
  });

  function isEditable(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    if (target.isContentEditable) return true;

    const tagName = target.tagName;
    return (
      tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT"
    );
  }
</script>

<main
  class="workspace"
  ondragover={handleDragOver}
  ondrop={handleDrop}
>
  <canvas
    class="canvas"
    class:select-tool={tools.tool === "select"}
    class:transform-tool={tools.tool === "transform"}
    class:eyedropper-tool={tools.tool === "eyedropper"}
    bind:this={canvasElement}
  ></canvas>
  <canvas
    class="rope-overlay"
    bind:this={ropeCanvas}
    aria-hidden="true"
  ></canvas>

  <div class="ui-layer">
    <TopBar
      {canUndo}
      {canRedo}
      onUndo={undo}
      onRedo={redo}
      onNotice={showToast}
      onRequestImport={requestImport}
      onImportImages={importImages}
      onAddReferences={addReferences}
      onToggleReferences={toggleReferences}
      onOpenGallery={() => {
        galleryOpen = true;
      }}
      onSelectEyedropper={requestEyedropper}
      onExportPng={exportPngProject}
      onExportJpg={exportJpgProject}
      onExportProject={exportProjectFile}
    />
    {#if !galleryOpen && (tools.tool === "select" || hasSelection || tools.tool === "transform")}
      <SelectionBar
        {hasSelection}
        transformActive={tools.tool === "transform"}
        onSelectAll={selectAll}
        onDeselect={deselectSelection}
        onInvert={invertSelection}
        onFeather={featherSelection}
        onTransform={startTransform}
        onClear={clearSelectionPixels}
        onFill={fillSelectionPixels}
        onCut={cutSelectionPixels}
        onCopy={copySelectionPixels}
        onPaste={pasteClipboard}
        onDuplicateToLayer={duplicateSelectionPixels}
        onTransformDone={commitTransform}
        onTransformCancel={cancelTransform}
        onTransformFlip={flipTransform}
      />
    {/if}
    <ToolSliders />
    <BrushCursor
      bind:element={cursorElement}
      diameter={cursorDiameter}
      visible={cursor.visible}
    />
    {#if references.count > 0 && !references.hidden}
      {#each references.items as reference (reference.id)}
        <ReferenceWindow
          {reference}
          eyedropperActive={tools.tool === "eyedropper"}
          onImportToLayer={importReferenceToLayer}
          onEyedropperHover={hoverReferenceSample}
          onEyedropperApply={applyReferenceSample}
          onEyedropperCancel={cancelReferenceSample}
        />
      {/each}
    {/if}
    <PerfHud enabled={perfEnabled} info={perfInfo} />
    <Toast message={toastMessage} />
    {#if importChooserOpen}
      <ImportChooser
        fileCount={pendingImportFiles.length}
        onChoose={chooseImportTarget}
        onCancel={cancelImportChoice}
      />
    {/if}
    {#if galleryOpen}
      <Gallery
        onClose={() => {
          galleryOpen = false;
        }}
        onOpenProject={openGalleryProject}
        onCreateProject={createGalleryProject}
        onOpenCloudProject={openCloudGalleryProject}
        onCreateCloudProject={createCloudGalleryProject}
        onCurrentDeleted={handleCurrentProjectDeleted}
        onImportProject={importGalleryProject}
        onImportCloudProject={importCloudGalleryProject}
      />
    {/if}
  </div>

  <button type="button" class="brand" onclick={handleBrandTap}>
    <Logo size={18} />
    <span>Inkwell</span>
  </button>
</main>

<style>
  .workspace {
    position: fixed;
    inset: 0;
    background-color: #2b2b2b;
  }

  .canvas {
    position: absolute;
    inset: 0;
    display: block;
    width: 100%;
    height: 100%;
    touch-action: none;
    cursor: none;
  }

  .canvas.select-tool {
    cursor: crosshair;
  }

  .canvas.transform-tool {
    cursor: default;
  }

  .canvas.eyedropper-tool {
    cursor: crosshair;
  }

  .rope-overlay {
    position: absolute;
    inset: 0;
    display: block;
    width: 100%;
    height: 100%;
    /* Above the UI layer so the eyedropper loupe stays visible over reference
       windows; it never receives pointer events. */
    z-index: 2;
    pointer-events: none;
  }

  .ui-layer {
    position: absolute;
    inset: 0;
    z-index: 1;
    pointer-events: none;
  }

  .brand {
    position: absolute;
    left: 16px;
    bottom: 12px;
    z-index: 3;
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 0;
    border: 0;
    background: transparent;
    color: #e6e6e6;
    font-family: inherit;
    font-size: 14px;
    font-weight: 600;
    letter-spacing: 0.04em;
    opacity: 0.75;
    pointer-events: auto;
    cursor: default;
    user-select: none;
    -webkit-tap-highlight-color: transparent;
  }
</style>
