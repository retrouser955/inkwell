<script lang="ts">
  import {
    referenceScreenToBitmap,
    type BitmapPoint,
  } from "$lib/engine/eyedropper";
  import {
    REFERENCE_MAX_ZOOM,
    REFERENCE_MIN_ZOOM,
    REFERENCE_TAB_HEIGHT,
    references,
    type Reference,
  } from "$lib/state/references.svelte";

  interface Props {
    reference: Reference;
    onImportToLayer: (reference: Reference) => void;
    /** True while the eyedropper tool owns input. */
    eyedropperActive: boolean;
    onEyedropperHover: (
      reference: Reference,
      bitmapX: number,
      bitmapY: number,
      screenX: number,
      screenY: number,
    ) => void;
    onEyedropperApply: (
      reference: Reference,
      bitmapX: number,
      bitmapY: number,
      screenX: number,
      screenY: number,
    ) => void;
    onEyedropperCancel: () => void;
  }

  let {
    reference,
    onImportToLayer,
    eyedropperActive,
    onEyedropperHover,
    onEyedropperApply,
    onEyedropperCancel,
  }: Props = $props();

  const TAB_MAX_WIDTH = 220;
  const TAP_DISTANCE = 24;
  const TAP_WINDOW_MS = 320;
  const PAN_SLOP = 6;

  let contentElement = $state<HTMLDivElement | null>(null);
  let canvasElement = $state<HTMLCanvasElement | null>(null);
  let menuOpen = $state(false);

  // --- Canvas drawing: coalesced through one rAF frame. -------------------
  let frame = 0;
  let highQuality = false;
  let qualityTimer: ReturnType<typeof setTimeout> | null = null;
  const QUALITY_SETTLE_MS = 120;

  function requestDraw(): void {
    if (frame !== 0) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      draw();
    });
  }

  /** Draws with low smoothing during gestures, then redraws sharp when idle. */
  function requestQualityDraw(): void {
    highQuality = false;
    requestDraw();
    if (qualityTimer !== null) clearTimeout(qualityTimer);
    qualityTimer = setTimeout(() => {
      qualityTimer = null;
      highQuality = true;
      requestDraw();
    }, QUALITY_SETTLE_MS);
  }

  function draw(): void {
    const canvas = canvasElement;
    if (!canvas) return;

    const cssWidth = canvas.clientWidth;
    const cssHeight = canvas.clientHeight;
    if (cssWidth < 1 || cssHeight < 1) return;

    const dpr = window.devicePixelRatio || 1;
    const pixelWidth = Math.max(1, Math.round(cssWidth * dpr));
    const pixelHeight = Math.max(1, Math.round(cssHeight * dpr));
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;

    const context = canvas.getContext("2d");
    if (!context) return;

    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);

    const bitmap = reference.bitmap;
    const zoom = reference.viewZoom;
    const flip = reference.flipX ? -1 : 1;

    context.save();
    context.translate(
      cssWidth / 2 + reference.viewPanX,
      cssHeight / 2 + reference.viewPanY,
    );
    context.scale(flip * zoom, zoom);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = highQuality ? "high" : "low";
    try {
      context.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
    } catch {
      // The bitmap may be closed while the window is being removed.
    }
    context.restore();
  }

  $effect(() => {
    // Redraw only when the view, size, or source changes.
    reference.bitmap;
    reference.viewZoom;
    reference.viewPanX;
    reference.viewPanY;
    reference.flipX;
    reference.w;
    reference.h;
    reference.minimized;
    canvasElement;
    requestQualityDraw();
  });

  $effect(() => {
    return () => {
      if (frame !== 0) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      if (qualityTimer !== null) {
        clearTimeout(qualityTimer);
        qualityTimer = null;
      }
    };
  });

  $effect(() => {
    const onResize = () => requestDraw();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  });

  // --- Wheel zoom, anchored at the pointer. -------------------------------
  $effect(() => {
    const content = contentElement;
    if (!content) return;

    const onWheel = (event: WheelEvent): void => {
      if (isMenuTarget(event.target)) return;
      event.preventDefault();
      event.stopPropagation();

      const rect = content.getBoundingClientRect();
      const localX = event.clientX - rect.left;
      const localY = event.clientY - rect.top;
      const oldZoom = reference.viewZoom;
      const nextZoom = clamp(
        oldZoom * Math.exp(-event.deltaY * 0.0015),
        REFERENCE_MIN_ZOOM,
        REFERENCE_MAX_ZOOM,
      );
      if (nextZoom === oldZoom) return;

      const centerX = rect.width / 2;
      const centerY = rect.height / 2;
      const imageX = (localX - centerX - reference.viewPanX) / oldZoom;
      const imageY = (localY - centerY - reference.viewPanY) / oldZoom;

      references.update(reference.id, {
        viewZoom: nextZoom,
        viewPanX: localX - centerX - imageX * nextZoom,
        viewPanY: localY - centerY - imageY * nextZoom,
      });
    };

    content.addEventListener("wheel", onWheel, { passive: false });
    return () => content.removeEventListener("wheel", onWheel);
  });

  // --- Window state helpers. ----------------------------------------------
  function isMenuTarget(target: EventTarget | null): boolean {
    return target instanceof Element && target.closest(".ref-menu") !== null;
  }

  function onWindowPointerDown(event: PointerEvent): void {
    references.bringToFront(reference.id);
    if (!menuOpen) return;

    const target = event.target;
    if (
      target instanceof Element &&
      target.closest(".ref-menu, .menu-toggle") !== null
    ) {
      return;
    }
    menuOpen = false;
  }

  function minimize(): void {
    menuOpen = false;
    references.update(reference.id, { minimized: true });
  }

  function restore(): void {
    references.update(reference.id, { minimized: false });
    requestQualityDraw();
  }

  function close(): void {
    references.remove(reference.id);
  }

  function toggleMenu(): void {
    menuOpen = !menuOpen;
  }

  function toggleFlip(): void {
    references.update(reference.id, { flipX: !reference.flipX });
  }

  function toggleGrayscale(): void {
    references.update(reference.id, { grayscale: !reference.grayscale });
  }

  function toggleLock(): void {
    references.update(reference.id, { locked: !reference.locked });
  }

  function fit(): void {
    references.fit(reference.id);
  }

  function onDoubleClick(event: MouseEvent): void {
    if (isMenuTarget(event.target)) return;
    fit();
  }

  function changeOpacity(event: Event): void {
    const input = event.currentTarget;
    if (!(input instanceof HTMLInputElement)) return;
    references.update(reference.id, {
      opacity: Number(input.value) / 100,
    });
  }

  function importToLayer(): void {
    menuOpen = false;
    onImportToLayer(reference);
  }

  function releasePointer(target: EventTarget | null, pointerId: number): void {
    if (!(target instanceof HTMLElement)) return;
    try {
      if (target.hasPointerCapture(pointerId)) {
        target.releasePointerCapture(pointerId);
      }
    } catch {
      // The pointer may already be inactive.
    }
  }

  // --- Move by the header. ------------------------------------------------
  let movePointerId: number | null = null;
  let moveStartX = 0;
  let moveStartY = 0;
  let moveStartRectX = 0;
  let moveStartRectY = 0;

  function startMove(event: PointerEvent): void {
    if (reference.locked) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (event.button === 2 || (event.buttons & 2) === 2) return;

    // Header controls keep their own click behavior.
    if (
      event.target instanceof Element &&
      event.target.closest("button") !== null
    ) {
      return;
    }

    const header = event.currentTarget;
    if (!(header instanceof HTMLElement)) return;

    event.preventDefault();
    header.setPointerCapture(event.pointerId);
    menuOpen = false;
    movePointerId = event.pointerId;
    moveStartX = event.clientX;
    moveStartY = event.clientY;
    moveStartRectX = reference.x;
    moveStartRectY = reference.y;
  }

  function moveWindow(event: PointerEvent): void {
    if (movePointerId === null || event.pointerId !== movePointerId) return;
    event.preventDefault();
    references.update(reference.id, {
      x: moveStartRectX + event.clientX - moveStartX,
      y: moveStartRectY + event.clientY - moveStartY,
    });
  }

  function endMove(event: PointerEvent): void {
    if (movePointerId === null || event.pointerId !== movePointerId) return;
    releasePointer(event.currentTarget, event.pointerId);
    movePointerId = null;
  }

  function cancelMove(): void {
    movePointerId = null;
  }

  // --- Resize from the bottom-right corner. -------------------------------
  let resizePointerId: number | null = null;
  let resizeStartX = 0;
  let resizeStartY = 0;
  let resizeStartW = 0;
  let resizeStartH = 0;

  function startResize(event: PointerEvent): void {
    if (reference.locked) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (event.button === 2 || (event.buttons & 2) === 2) return;

    const handle = event.currentTarget;
    if (!(handle instanceof HTMLElement)) return;

    event.preventDefault();
    event.stopPropagation();
    handle.setPointerCapture(event.pointerId);
    menuOpen = false;
    resizePointerId = event.pointerId;
    resizeStartX = event.clientX;
    resizeStartY = event.clientY;
    resizeStartW = reference.w;
    resizeStartH = reference.h;
  }

  function moveResize(event: PointerEvent): void {
    if (resizePointerId === null || event.pointerId !== resizePointerId) return;
    event.preventDefault();
    references.update(reference.id, {
      w: resizeStartW + event.clientX - resizeStartX,
      h: resizeStartH + event.clientY - resizeStartY,
    });
  }

  function endResize(event: PointerEvent): void {
    if (resizePointerId === null || event.pointerId !== resizePointerId) {
      return;
    }
    releasePointer(event.currentTarget, event.pointerId);
    resizePointerId = null;
  }

  function cancelResize(): void {
    resizePointerId = null;
  }

  // --- Pan and pinch inside the content. ----------------------------------
  interface TouchPoint {
    x: number;
    y: number;
  }

  const touchPoints = new Map<number, TouchPoint>();

  let panPointerId: number | null = null;
  let panStartClientX = 0;
  let panStartClientY = 0;
  let panStartPanX = 0;
  let panStartPanY = 0;
  let panMoved = false;

  let pinchActive = false;
  let pinchStartDistance = 1;
  let pinchStartZoom = 1;
  let pinchImageX = 0;
  let pinchImageY = 0;

  let lastTapTime = 0;
  let lastTapX = 0;
  let lastTapY = 0;

  // --- Eyedropper forwarding. ---------------------------------------------
  const samplePoint: BitmapPoint = { x: 0, y: 0 };
  let eyedropperPointerId: number | null = null;

  function isSamplePointer(event: PointerEvent): boolean {
    return event.pointerType === "pen" || event.pointerType === "mouse";
  }

  function toBitmapPoint(event: PointerEvent): BitmapPoint {
    const content = contentElement;
    if (!content) {
      samplePoint.x = 0;
      samplePoint.y = 0;
      return samplePoint;
    }

    const rect = content.getBoundingClientRect();
    return referenceScreenToBitmap(
      event.clientX - rect.left,
      event.clientY - rect.top,
      rect.width,
      rect.height,
      reference.bitmap.width,
      reference.bitmap.height,
      reference.viewZoom,
      reference.viewPanX,
      reference.viewPanY,
      reference.flipX,
      samplePoint,
    );
  }

  function emitEyedropperHover(event: PointerEvent): void {
    const point = toBitmapPoint(event);
    onEyedropperHover(
      reference,
      point.x,
      point.y,
      event.clientX,
      event.clientY,
    );
  }

  function emitEyedropperApply(event: PointerEvent): void {
    const point = toBitmapPoint(event);
    onEyedropperApply(
      reference,
      point.x,
      point.y,
      event.clientX,
      event.clientY,
    );
  }

  function onContentLeave(): void {
    if (!eyedropperActive) return;
    if (eyedropperPointerId !== null) return;
    onEyedropperCancel();
  }

  $effect(() => {
    // Leaving the eyedropper must clear a hover loupe.
    if (eyedropperActive) return;
    eyedropperPointerId = null;
    onEyedropperCancel();
  });

  $effect(() => {
    return () => {
      // Hiding or closing the window while hovering must clear the loupe.
      onEyedropperCancel();
    };
  });

  function startPan(event: PointerEvent): void {
    if (isMenuTarget(event.target)) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (event.button === 2 || (event.buttons & 2) === 2) return;

    const content = contentElement;
    if (!content) return;

    if (eyedropperActive && isSamplePointer(event)) {
      // Sample the reference instead of panning while the eyedropper is on.
      event.preventDefault();
      content.setPointerCapture(event.pointerId);
      menuOpen = false;
      eyedropperPointerId = event.pointerId;
      emitEyedropperHover(event);
      return;
    }

    event.preventDefault();
    content.setPointerCapture(event.pointerId);
    menuOpen = false;

    if (event.pointerType === "touch") {
      touchPoints.set(event.pointerId, {
        x: event.clientX,
        y: event.clientY,
      });
      if (touchPoints.size >= 2) {
        beginPinch();
        return;
      }
    }

    panPointerId = event.pointerId;
    panStartClientX = event.clientX;
    panStartClientY = event.clientY;
    panStartPanX = reference.viewPanX;
    panStartPanY = reference.viewPanY;
    panMoved = false;
  }

  function beginPinch(): void {
    const content = contentElement;
    const points = Array.from(touchPoints.values());
    if (!content || points.length < 2) return;

    const [a, b] = points;
    const rect = content.getBoundingClientRect();
    const centerX = (a.x + b.x) / 2 - rect.left;
    const centerY = (a.y + b.y) / 2 - rect.top;

    pinchStartDistance = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
    pinchStartZoom = reference.viewZoom;
    pinchActive = true;
    panPointerId = null;

    // Image point under the pinch center, kept fixed while scaling.
    pinchImageX =
      (centerX - rect.width / 2 - reference.viewPanX) / reference.viewZoom;
    pinchImageY =
      (centerY - rect.height / 2 - reference.viewPanY) / reference.viewZoom;
  }

  function updatePinch(): void {
    const content = contentElement;
    const points = Array.from(touchPoints.values());
    if (!content || points.length < 2) return;

    const [a, b] = points;
    const rect = content.getBoundingClientRect();
    const centerX = (a.x + b.x) / 2 - rect.left;
    const centerY = (a.y + b.y) / 2 - rect.top;
    const distance = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
    const zoom = clamp(
      pinchStartZoom * (distance / pinchStartDistance),
      REFERENCE_MIN_ZOOM,
      REFERENCE_MAX_ZOOM,
    );

    references.update(reference.id, {
      viewZoom: zoom,
      viewPanX: centerX - rect.width / 2 - pinchImageX * zoom,
      viewPanY: centerY - rect.height / 2 - pinchImageY * zoom,
    });
  }

  function movePan(event: PointerEvent): void {
    if (eyedropperActive && isSamplePointer(event)) {
      if (event.pointerId === eyedropperPointerId) {
        event.preventDefault();
        emitEyedropperHover(event);
      } else if (event.buttons === 0 && eyedropperPointerId === null) {
        emitEyedropperHover(event);
      }
      return;
    }

    if (event.pointerType === "touch" && touchPoints.has(event.pointerId)) {
      touchPoints.set(event.pointerId, {
        x: event.clientX,
        y: event.clientY,
      });
      if (pinchActive) {
        event.preventDefault();
        updatePinch();
        return;
      }
    }

    if (panPointerId === null || event.pointerId !== panPointerId) return;
    event.preventDefault();

    const dx = event.clientX - panStartClientX;
    const dy = event.clientY - panStartClientY;
    if (!panMoved && Math.hypot(dx, dy) > PAN_SLOP) panMoved = true;

    references.update(reference.id, {
      viewPanX: panStartPanX + dx,
      viewPanY: panStartPanY + dy,
    });
  }

  function endPan(event: PointerEvent): void {
    const content = event.currentTarget;

    if (event.pointerId === eyedropperPointerId) {
      eyedropperPointerId = null;
      if (event.type === "pointerup") {
        emitEyedropperApply(event);
      } else {
        onEyedropperCancel();
      }
      releasePointer(content, event.pointerId);
      return;
    }

    if (event.pointerType === "touch") {
      touchPoints.delete(event.pointerId);

      if (pinchActive) {
        pinchActive = false;
        const remaining = touchPoints.entries().next();
        if (remaining.done) {
          panPointerId = null;
        } else {
          const [id, point] = remaining.value;
          panPointerId = id;
          panStartClientX = point.x;
          panStartClientY = point.y;
          panStartPanX = reference.viewPanX;
          panStartPanY = reference.viewPanY;
          panMoved = true;
        }
        releasePointer(content, event.pointerId);
        return;
      }

      if (panPointerId !== null && event.pointerId === panPointerId) {
        const wasTap = !panMoved;
        releasePointer(content, event.pointerId);
        panPointerId = null;
        if (wasTap) registerTap(event);
      }
      return;
    }

    if (panPointerId !== null && event.pointerId === panPointerId) {
      releasePointer(content, event.pointerId);
      panPointerId = null;
    }
  }

  function cancelPan(event: PointerEvent): void {
    if (event.pointerId === eyedropperPointerId) {
      eyedropperPointerId = null;
      onEyedropperCancel();
      releasePointer(event.currentTarget, event.pointerId);
      return;
    }

    touchPoints.delete(event.pointerId);
    if (panPointerId === event.pointerId) panPointerId = null;
    if (touchPoints.size < 2) pinchActive = false;
  }

  function registerTap(event: PointerEvent): void {
    const now = performance.now();
    if (
      now - lastTapTime < TAP_WINDOW_MS &&
      Math.hypot(event.clientX - lastTapX, event.clientY - lastTapY) <
        TAP_DISTANCE
    ) {
      lastTapTime = 0;
      references.fit(reference.id);
      return;
    }

    lastTapTime = now;
    lastTapX = event.clientX;
    lastTapY = event.clientY;
  }

  function clamp(value: number, min: number, max: number): number {
    if (!Number.isFinite(value)) return min;
    return value < min ? min : value > max ? max : value;
  }
</script>

{#if reference.minimized}
  <div
    class="ref-window minimized"
    style:left={`${reference.x}px`}
    style:top={`${reference.y}px`}
    style:width={`${Math.min(reference.w, TAB_MAX_WIDTH)}px`}
    style:height={`${REFERENCE_TAB_HEIGHT}px`}
    style:z-index={reference.z}
    onpointerdown={() => references.bringToFront(reference.id)}
    role="group"
    aria-label={`Reference: ${reference.name}`}
  >
    <button
      type="button"
      class="tab"
      title={reference.name}
      onclick={restore}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="4" y="5" width="16" height="14" rx="2"></rect>
        <circle cx="9" cy="10" r="1.3"></circle>
        <path d="M6 16l3.5-3.5 2.5 2.5 2-2 4 4"></path>
      </svg>
      <span class="tab-name">{reference.name}</span>
    </button>
  </div>
{:else}
  <div
    class="ref-window"
    class:locked={reference.locked}
    style:left={`${reference.x}px`}
    style:top={`${reference.y}px`}
    style:width={`${reference.w}px`}
    style:height={`${reference.h}px`}
    style:z-index={reference.z}
    onpointerdown={onWindowPointerDown}
    role="group"
    aria-label={`Reference: ${reference.name}`}
  >
    <div
      class="header"
      title={reference.locked
        ? `${reference.name} (position locked)`
        : reference.name}
      onpointerdown={startMove}
      onpointermove={moveWindow}
      onpointerup={endMove}
      onpointercancel={endMove}
      onlostpointercapture={cancelMove}
      role="group"
      aria-label={`${reference.name} header`}
    >
      <span class="name">{reference.name}</span>

      <div class="controls">
        <button
          type="button"
          class="header-button"
          aria-label="Minimize reference"
          title="Minimize"
          onclick={minimize}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 12h12"></path>
          </svg>
        </button>

        <button
          type="button"
          class="header-button menu-toggle"
          aria-label="Reference options"
          aria-expanded={menuOpen}
          title="Reference options"
          onclick={toggleMenu}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="6" cy="12" r="1.5"></circle>
            <circle cx="12" cy="12" r="1.5"></circle>
            <circle cx="18" cy="12" r="1.5"></circle>
          </svg>
        </button>

        <button
          type="button"
          class="header-button"
          aria-label="Close reference"
          title="Close"
          onclick={close}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M7 7l10 10"></path>
            <path d="M17 7L7 17"></path>
          </svg>
        </button>
      </div>
    </div>

    <div
      class="content"
      class:eyedropper={eyedropperActive}
      bind:this={contentElement}
      onpointerdown={startPan}
      onpointermove={movePan}
      onpointerup={endPan}
      onpointercancel={cancelPan}
      onpointerleave={onContentLeave}
      ondblclick={onDoubleClick}
      role="group"
      aria-label={`${reference.name} image`}
    >
      <canvas
        class="reference-canvas"
        class:grayscale={reference.grayscale}
        style:opacity={reference.opacity}
        bind:this={canvasElement}
        aria-hidden="true"
      ></canvas>

      {#if menuOpen}
        <div class="ref-menu" role="menu">
          <div class="menu-row">
            <span>Opacity</span>
            <span class="menu-value">
              {Math.round(reference.opacity * 100)}%
            </span>
          </div>
          <input
            class="opacity-slider"
            type="range"
            min="10"
            max="100"
            step="1"
            value={Math.round(reference.opacity * 100)}
            aria-label="Reference opacity"
            oninput={changeOpacity}
          />

          <button
            type="button"
            class="menu-item"
            role="menuitem"
            onclick={toggleFlip}
          >
            <span>Flip</span>
            <span class="check">{reference.flipX ? "On" : ""}</span>
          </button>
          <button
            type="button"
            class="menu-item"
            role="menuitem"
            onclick={toggleGrayscale}
          >
            <span>Grayscale</span>
            <span class="check">{reference.grayscale ? "✓" : ""}</span>
          </button>
          <button
            type="button"
            class="menu-item"
            role="menuitem"
            onclick={fit}
          >
            Fit
          </button>
          <button
            type="button"
            class="menu-item"
            role="menuitem"
            onclick={toggleLock}
          >
            <span>Lock position</span>
            <span class="check">{reference.locked ? "✓" : ""}</span>
          </button>
          <button
            type="button"
            class="menu-item"
            role="menuitem"
            onclick={importToLayer}
          >
            Import to layer
          </button>
        </div>
      {/if}
    </div>

    {#if !reference.locked}
      <div
        class="resize-handle"
        title="Resize"
        onpointerdown={startResize}
        onpointermove={moveResize}
        onpointerup={endResize}
        onpointercancel={endResize}
        onlostpointercapture={cancelResize}
        role="separator"
        aria-label="Resize reference window"
      ></div>
    {/if}
  </div>
{/if}

<style>
  .ref-window {
    position: absolute;
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    overflow: hidden;
    border: 1px solid rgba(255, 255, 255, 0.18);
    border-radius: 12px;
    background-color: rgba(14, 14, 14, 0.82);
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
    pointer-events: auto;
    touch-action: none;
    user-select: none;
  }

  .ref-window.minimized {
    border-radius: 10px;
  }

  .header {
    position: relative;
    display: flex;
    align-items: center;
    flex: none;
    gap: 4px;
    box-sizing: border-box;
    height: 44px;
    padding: 0 2px 0 10px;
    cursor: grab;
    touch-action: none;
  }

  .header::before {
    content: "";
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 36px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.07);
    background-color: rgba(22, 22, 22, 0.92);
    pointer-events: none;
  }

  .header > * {
    position: relative;
  }

  .locked .header {
    cursor: default;
  }

  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    color: rgba(255, 255, 255, 0.86);
    font-size: 12px;
    font-weight: 500;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .controls {
    display: flex;
    flex: none;
    align-items: center;
  }

  .header-button {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
    border: 0;
    border-radius: 8px;
    outline: none;
    background: transparent;
    color: rgba(255, 255, 255, 0.78);
    cursor: pointer;
    touch-action: manipulation;
  }

  .header-button:hover {
    background-color: rgba(255, 255, 255, 0.12);
  }

  .header-button:focus-visible {
    background-color: rgba(255, 255, 255, 0.16);
  }

  .header-button svg {
    width: 18px;
    height: 18px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .menu-toggle svg {
    fill: currentColor;
    stroke: none;
  }

  .content {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: hidden;
    background-color: rgba(10, 10, 10, 0.75);
    cursor: grab;
    touch-action: none;
  }

  .content:active {
    cursor: grabbing;
  }

  .content.eyedropper {
    cursor: crosshair;
  }

  .reference-canvas {
    position: absolute;
    inset: 0;
    display: block;
    width: 100%;
    height: 100%;
    pointer-events: none;
  }

  .reference-canvas.grayscale {
    filter: grayscale(1);
  }

  .resize-handle {
    position: absolute;
    right: 0;
    bottom: 0;
    width: 44px;
    height: 44px;
    cursor: nwse-resize;
    touch-action: none;
  }

  .resize-handle::before {
    content: "";
    position: absolute;
    right: 5px;
    bottom: 5px;
    width: 12px;
    height: 12px;
    border-right: 2px solid rgba(255, 255, 255, 0.55);
    border-bottom: 2px solid rgba(255, 255, 255, 0.55);
    border-radius: 0 0 5px 0;
    pointer-events: none;
  }

  .tab {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    height: 44px;
    padding: 0 12px;
    border: 0;
    outline: none;
    background-color: rgba(22, 22, 22, 0.94);
    color: rgba(255, 255, 255, 0.86);
    font-size: 12px;
    text-align: left;
    cursor: pointer;
    touch-action: manipulation;
  }

  .tab:hover {
    background-color: rgba(46, 46, 46, 0.96);
  }

  .tab svg {
    flex: none;
    width: 18px;
    height: 18px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
    stroke-linecap: round;
    stroke-linejoin: round;
    opacity: 0.8;
  }

  .tab-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ref-menu {
    position: absolute;
    top: 4px;
    right: 6px;
    z-index: 2;
    display: grid;
    gap: 2px;
    box-sizing: border-box;
    width: 200px;
    max-width: calc(100% - 12px);
    max-height: calc(100% - 8px);
    padding: 6px;
    overflow-y: auto;
    overscroll-behavior: contain;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 10px;
    background-color: rgba(32, 32, 32, 0.99);
    box-shadow: 0 12px 28px rgba(0, 0, 0, 0.55);
    touch-action: auto;
  }

  .menu-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 22px;
    padding: 0 6px;
    color: rgba(255, 255, 255, 0.7);
    font-size: 11px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }

  .menu-value {
    color: rgba(255, 255, 255, 0.85);
    font-variant-numeric: tabular-nums;
    letter-spacing: 0;
  }

  .opacity-slider {
    width: 100%;
    height: 28px;
    margin: 0 0 2px;
    accent-color: #7aa2ff;
    touch-action: none;
  }

  .menu-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    box-sizing: border-box;
    width: 100%;
    min-height: 34px;
    padding: 0 8px;
    border: 0;
    border-radius: 7px;
    outline: none;
    background: transparent;
    color: #e8e8e8;
    font-size: 12px;
    text-align: left;
    cursor: pointer;
    touch-action: manipulation;
  }

  .menu-item:hover {
    background-color: rgba(255, 255, 255, 0.08);
  }

  .menu-item:focus-visible {
    background-color: rgba(255, 255, 255, 0.14);
  }

  .check {
    color: #7aa2ff;
    font-size: 11px;
  }
</style>
