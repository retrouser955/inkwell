<script lang="ts">
  import { untrack } from "svelte";
  import { BrushEngine } from "$lib/engine/brush";
  import { getBrushPreset } from "$lib/engine/brushes/presets";
  import { Document } from "$lib/engine/document";
  import { History } from "$lib/engine/history";
  import { ViewportInput } from "$lib/engine/input";
  import { Canvas2DRenderer } from "$lib/engine/renderer";
  import { Viewport } from "$lib/engine/viewport";
  import { tools } from "$lib/state/tools.svelte";
  import { layers } from "$lib/state/layers.svelte";
  import { project } from "$lib/state/project.svelte";
  import type { ProjectMeta } from "$lib/storage/projects";
  import BrushCursor from "$lib/ui/BrushCursor.svelte";
  import Toast from "$lib/ui/Toast.svelte";
  import ToolSliders from "$lib/ui/ToolSliders.svelte";
  import TopBar from "$lib/ui/TopBar.svelte";

  let canvasElement = $state<HTMLCanvasElement | null>(null);
  let brushEngine = $state<BrushEngine | null>(null);
  let history = $state<History | null>(null);
  let canUndo = $state(false);
  let canRedo = $state(false);
  let viewportZoom = $state(1);
  let toastMessage = $state("");
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  let cursor = $state({
    screenX: 0,
    screenY: 0,
    visible: false,
  });

  interface Workspace {
    resizeObserver: ResizeObserver;
    applySize: () => void;
    unsubscribeChange: () => void;
    input: ViewportInput;
    renderer: Canvas2DRenderer;
  }

  let workspace: Workspace | null = null;

  const showToast = (message: string) => {
    toastMessage = message;
    if (toastTimer !== null) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastMessage = "";
      toastTimer = null;
    }, 1500);
  };

  const activeBrush = $derived(getBrushPreset(tools.activeBrushId));

  let cursorDiameter = $derived(
    Math.max(2, tools.size * viewportZoom),
  );

  const handleCursor = (
    screenX: number,
    screenY: number,
    visible: boolean,
  ) => {
    cursor.screenX = screenX;
    cursor.screenY = screenY;
    cursor.visible = visible;
  };

  /** Tears down the current document, renderer, input, and project tracking. */
  const closeWorkspace = () => {
    const current = workspace;
    if (!current) return;
    workspace = null;

    current.resizeObserver.disconnect();
    window.removeEventListener("resize", current.applySize);
    current.unsubscribeChange();
    current.input.destroy();
    current.renderer.destroy();

    project.detach();
    layers.detach();

    brushEngine = null;
    history = null;
    canUndo = false;
    canRedo = false;
    cursor.visible = false;
  };

  const mountWorkspace = (
    canvas: HTMLCanvasElement,
    inkDocument: Document,
    meta: ProjectMeta | null,
  ) => {
    closeWorkspace();

    untrack(() => layers.attach(inkDocument));
    const viewport = new Viewport();
    const renderer = new Canvas2DRenderer(canvas, inkDocument, viewport);
    const unsubscribeChange = inkDocument.onChange(() => {
      renderer.markDirty();
    });

    const historyManager = new History(inkDocument, () => {
      canUndo = historyManager.canUndo;
      canRedo = historyManager.canRedo;
    });

    const brush = new BrushEngine(
      inkDocument,
      untrack(() => getBrushPreset(tools.activeBrushId)),
      historyManager,
      () => inkDocument.emitChange(),
      showToast,
    );

    const input = new ViewportInput(
      canvas,
      viewport,
      brush,
      historyManager,
      handleCursor,
      () => {
        renderer.markDirty();
        viewportZoom = viewport.zoom;
      },
    );

    untrack(() => {
      if (meta) project.attachLoaded(inkDocument, meta);
      else project.attachNew(inkDocument);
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
      resizeObserver,
      applySize,
      unsubscribeChange,
      input,
      renderer,
    };
  };

  const openLastProject = async () => {
    try {
      const loaded = await project.loadLastProject();
      if (!loaded) {
        showToast("No saved projects yet");
        return;
      }

      const canvas = canvasElement;
      if (!canvas) return;

      mountWorkspace(canvas, loaded.doc, loaded.meta);
      showToast(`Opened ${loaded.meta.name}`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error));
    }
  };

  const undo = () => {
    history?.undo();
  };

  const redo = () => {
    history?.redo();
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

      if (event.key === "Delete") {
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        if (target !== document.body && target !== document.documentElement) {
          return;
        }
        event.preventDefault();
        clearLayerShortcut();
        return;
      }

      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (isEditable(target)) return;

      const key = event.key.toLowerCase();
      if (key === "n" && event.shiftKey) {
        event.preventDefault();
        addLayerShortcut();
      } else if (key === "j" && !event.shiftKey) {
        event.preventDefault();
        duplicateLayerShortcut();
      } else if (key === "e" && !event.shiftKey) {
        event.preventDefault();
        mergeLayerShortcut();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  $effect(() => {
    if (!import.meta.env.DEV) return;

    const runSelfTest = () => {
      void (async () => {
        const { runLayerSelfTest } = await import(
          "$lib/dev/layerSelfTest"
        );
        runLayerSelfTest();

        const { runProjectSelfTest } = await import(
          "$lib/dev/projectSelfTest"
        );
        await runProjectSelfTest();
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

  $effect(() => {
    const canvas = canvasElement;
    if (!canvas) return;

    mountWorkspace(canvas, new Document(2048, 2048), null);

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
    const engine = brushEngine;
    if (engine) {
      engine.preset = activeBrush;
      engine.size = tools.size;
      engine.opacity = tools.opacity;
      engine.color = tools.color;
      engine.mode = tools.tool;
    }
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

<main class="workspace">
  <canvas class="canvas" bind:this={canvasElement}></canvas>

  <div class="ui-layer">
    <TopBar
      {canUndo}
      {canRedo}
      onUndo={undo}
      onRedo={redo}
      onNotice={showToast}
      onOpenLastProject={openLastProject}
    />
    <ToolSliders />
    <BrushCursor
      screenX={cursor.screenX}
      screenY={cursor.screenY}
      diameter={cursorDiameter}
      visible={cursor.visible}
    />
    <Toast message={toastMessage} />
  </div>

  <span class="brand">Inkwell</span>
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
    color: #e6e6e6;
    font-size: 14px;
    font-weight: 600;
    letter-spacing: 0.04em;
    opacity: 0.75;
    pointer-events: none;
  }
</style>
