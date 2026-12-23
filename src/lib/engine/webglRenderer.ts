import { isAppleMobileWeb } from "./displayScale";
import type { BlendMode } from "./layer";
import type { Document, Layer } from "./document";
import type { Rect } from "./history";
import { perf } from "./perf";
import {
  PIXELATED_ZOOM,
  buildAntsLoops,
  computeLayerSignature,
  type AntsLoop,
  type Renderer,
  type StrokePreviewSink,
} from "./renderer";
import type { FloatingSelection } from "./selection/transform";
import type { Mat2D, Viewport } from "./viewport";

const TILE_SIZE = 256;
/** Small pooled upload canvases keep tiny stroke updates from uploading a full tile. */
const SCRATCH_SIZES = [8, 16, 32, 64, 128, 256] as const;
const CONTEXT_OPTIONS: WebGLContextAttributes = {
  alpha: false,
  antialias: false,
  depth: false,
  stencil: false,
  preserveDrawingBuffer: false,
  powerPreference: "high-performance",
};

const BACKGROUND_R = 43 / 255;
const BACKGROUND_G = 43 / 255;
const BACKGROUND_B = 43 / 255;

const SHADOW_BLUR_CSS = 24;
const SHADOW_OFFSET_Y_CSS = 8;
const SHADOW_ALPHA = 0.55;
const SHADOW_PAD_CSS = 36;

const ANTS_DASH_LENGTH = 4;
const ANTS_TICK_MS = 100;
const ANTS_OFFSET_CYCLE = 8;
const ANTS_CULL_PADDING = 8;

const PREVIEW_ELLIPSE_SEGMENTS = 64;
const PREVIEW_SCRATCH_POINTS = (PREVIEW_ELLIPSE_SEGMENTS + 4) * 2;

const BLEND_INDEX: Record<BlendMode, number> = {
  normal: 0,
  multiply: 1,
  screen: 2,
  overlay: 3,
  darken: 4,
  lighten: 5,
  "color-dodge": 6,
  "color-burn": 7,
  "soft-light": 8,
  "hard-light": 9,
  difference: 10,
};

const LAYER_VERTEX_SHADER = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

const LAYER_FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform vec2 uPadSize;
uniform sampler2D uBackdrop;
uniform sampler2D uLayer;
uniform sampler2D uStroke;
uniform sampler2D uBaseClip;
uniform sampler2D uFloating;
uniform int uHasBackdrop;
uniform int uStrokeOp;
uniform float uStrokeOpacity;
uniform int uClipToBase;
uniform int uEraseByBaseStroke;
uniform int uHasFloating;
uniform mat3 uFloatInv;
uniform vec2 uFloatSize;
uniform int uFloatNearest;
uniform float uOpacity;
uniform int uBlendMode;

out vec4 outColor;

float blendChannel(int mode, float b, float s) {
  if (mode == 1) return b * s;
  if (mode == 2) return b + s - b * s;
  if (mode == 3) {
    return mix(2.0 * b * s, 1.0 - 2.0 * (1.0 - b) * (1.0 - s), step(0.5, b));
  }
  if (mode == 4) return min(b, s);
  if (mode == 5) return max(b, s);
  if (mode == 6) {
    if (b <= 0.0) return 0.0;
    if (s >= 1.0) return 1.0;
    return min(1.0, b / (1.0 - s));
  }
  if (mode == 7) {
    if (b >= 1.0) return 1.0;
    if (s <= 0.0) return 0.0;
    return 1.0 - min(1.0, (1.0 - b) / s);
  }
  if (mode == 8) {
    if (s <= 0.5) return b - (1.0 - 2.0 * s) * b * (1.0 - b);
    float d = b <= 0.25
      ? ((16.0 * b - 12.0) * b + 4.0) * b
      : sqrt(b);
    return b + (2.0 * s - 1.0) * (d - b);
  }
  if (mode == 9) {
    return mix(2.0 * b * s, 1.0 - 2.0 * (1.0 - b) * (1.0 - s), step(0.5, s));
  }
  if (mode == 10) return abs(b - s);
  return s;
}

vec3 blendColor(int mode, vec3 b, vec3 s) {
  return vec3(
    blendChannel(mode, b.r, s.r),
    blendChannel(mode, b.g, s.g),
    blendChannel(mode, b.b, s.b)
  );
}

vec4 sampleFloating(vec2 doc) {
  if (uHasFloating == 0) return vec4(0.0);
  vec3 local = uFloatInv * vec3(doc, 1.0);
  if (local.x < 0.0 || local.y < 0.0 ||
      local.x >= uFloatSize.x || local.y >= uFloatSize.y) {
    return vec4(0.0);
  }
  if (uFloatNearest == 1) {
    return texelFetch(uFloating, ivec2(floor(local.xy)), 0);
  }
  return texture(uFloating, local.xy / uFloatSize);
}

void main() {
  vec2 uv = gl_FragCoord.xy / uPadSize;
  vec2 doc = gl_FragCoord.xy;

  vec4 stage = texture(uLayer, uv);

  if (uStrokeOp != 0) {
    vec4 s = texture(uStroke, uv) * uStrokeOpacity;
    if (uStrokeOp == 1) {
      stage = s + stage * (1.0 - s.a);
    } else if (uStrokeOp == 2) {
      stage *= (1.0 - s.a);
    } else {
      stage = s * stage.a + stage * (1.0 - s.a);
    }
  }

  if (uHasFloating == 1) {
    vec4 f = sampleFloating(doc);
    stage = f + stage * (1.0 - f.a);
  }

  if (uEraseByBaseStroke == 1) {
    vec4 es = texture(uStroke, uv) * uStrokeOpacity;
    stage *= (1.0 - es.a);
  }

  if (uClipToBase == 1) {
    stage *= texture(uBaseClip, uv).a;
  }

  stage *= uOpacity;

  if (uHasBackdrop == 0) {
    outColor = stage;
    return;
  }

  vec4 dst = texture(uBackdrop, uv);
  float sa = stage.a;
  float da = dst.a;
  vec3 sc = sa > 0.0 ? stage.rgb / sa : vec3(0.0);
  vec3 dc = da > 0.0 ? dst.rgb / da : vec3(0.0);
  vec3 blended = blendColor(uBlendMode, dc, sc);
  vec3 rgb =
    stage.rgb * (1.0 - da) +
    sa * da * blended +
    dst.rgb * (1.0 - sa);
  float alpha = sa + da * (1.0 - sa);
  outColor = vec4(rgb, alpha);
}
`;

const PRESENT_VERTEX_SHADER = `#version 300 es
uniform mat3 uDocToClip;
uniform vec2 uDocSize;
out vec2 vDocUv;

void main() {
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  vec2 docPos = corner * uDocSize;
  vec3 clip = uDocToClip * vec3(docPos, 1.0);
  gl_Position = vec4(clip.xy, 0.0, 1.0);
  vDocUv = corner;
}
`;

const PRESENT_FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform sampler2D uComposite;
uniform vec2 uDocSize;
uniform vec2 uPadSize;
uniform int uPixelated;
in vec2 vDocUv;
out vec4 outColor;

void main() {
  vec2 texel = vDocUv * uDocSize;
  if (uPixelated == 1) {
    ivec2 p = clamp(
      ivec2(floor(texel)),
      ivec2(0),
      ivec2(uDocSize) - 1
    );
    outColor = texelFetch(uComposite, p, 0);
  } else {
    outColor = texture(uComposite, texel / uPadSize);
  }
}
`;

const FULLSCREEN_VERTEX_SHADER = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

const SHADOW_FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform vec2 uCanvasSize;
uniform vec2 uScreenSize;
uniform mat3 uScreenToDoc;
uniform vec2 uDocSize;
uniform vec2 uShadowOffsetDoc;
uniform float uZoom;
uniform float uBlurCss;
out vec4 outColor;

void main() {
  vec2 css = vec2(
    gl_FragCoord.x * uScreenSize.x / uCanvasSize.x,
    (uCanvasSize.y - gl_FragCoord.y) * uScreenSize.y / uCanvasSize.y
  );
  vec2 doc = (uScreenToDoc * vec3(css, 1.0)).xy;
  vec2 p = doc - uShadowOffsetDoc;
  vec2 q = abs(p - uDocSize * 0.5) - uDocSize * 0.5;
  float dist =
    (length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0)) * uZoom;
  float t = clamp(0.5 - dist / (2.0 * uBlurCss), 0.0, 1.0);
  float alpha = 0.55 * t * t * (3.0 - 2.0 * t);
  if (alpha <= 0.001) discard;
  outColor = vec4(0.0, 0.0, 0.0, alpha);
}
`;

const THUMBNAIL_FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform sampler2D uComposite;
uniform vec2 uDocSize;
uniform vec2 uPadSize;
uniform vec2 uTargetSize;
out vec4 outColor;

void main() {
  vec2 uv = gl_FragCoord.xy / uTargetSize;
  outColor = texture(uComposite, (uv * uDocSize) / uPadSize);
}
`;

const OVERLAY_VERTEX_SHADER = `#version 300 es
layout(location = 0) in vec2 aPos;
layout(location = 1) in vec4 aColor;
uniform vec2 uViewport;
out vec4 vColor;

void main() {
  vec2 clip = vec2(
    aPos.x / uViewport.x * 2.0 - 1.0,
    1.0 - aPos.y / uViewport.y * 2.0
  );
  gl_Position = vec4(clip, 0.0, 1.0);
  vColor = aColor;
}
`;

const OVERLAY_FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec4 vColor;
out vec4 outColor;

void main() {
  outColor = vColor;
}
`;

const STAMP_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aCenter;
layout(location = 1) in vec2 aHalfSize;
layout(location = 2) in vec2 aRotation;
layout(location = 3) in float aFlow;
layout(location = 4) in vec3 aColor;

uniform vec2 uPadSize;

out vec2 vTipUv;
out float vFlow;
out vec3 vColor;

void main() {
  vec2 corner =
    vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1)) * 2.0 - 1.0;
  vec2 local = corner * aHalfSize;
  vec2 rotated = vec2(
    local.x * aRotation.x - local.y * aRotation.y,
    local.x * aRotation.y + local.y * aRotation.x
  );
  vec2 doc = aCenter + rotated;
  gl_Position = vec4(
    doc.x / uPadSize.x * 2.0 - 1.0,
    doc.y / uPadSize.y * 2.0 - 1.0,
    0.0,
    1.0
  );
  vTipUv = corner * 0.5 + 0.5;
  vFlow = aFlow;
  vColor = aColor;
}
`;

const STAMP_FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform sampler2D uTip;

in vec2 vTipUv;
in float vFlow;
in vec3 vColor;

out vec4 outColor;

void main() {
  float mask = texture(uTip, vTipUv).a;
  float alpha = mask * vFlow;
  if (alpha <= 0.0001) discard;
  outColor = vec4(vColor * alpha, alpha);
}
`;

/** Floats per GPU stamp instance: center, half size, rotation, flow, color. */
const STAMP_STRIDE = 10;
const STAMP_CAPACITY = 8192;
const TIP_TEXTURE_CACHE_LIMIT = 64;

interface DocTexture {
  texture: WebGLTexture;
}

interface DocTarget extends DocTexture {
  fbo: WebGLFramebuffer;
}

interface LayerGpu {
  target: DocTexture;
  canvas: OffscreenCanvas;
  version: number;
}

interface UploadScratch {
  canvas: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
}

interface LayerUniforms {
  padSize: WebGLUniformLocation | null;
  backdrop: WebGLUniformLocation | null;
  layer: WebGLUniformLocation | null;
  stroke: WebGLUniformLocation | null;
  baseClip: WebGLUniformLocation | null;
  floating: WebGLUniformLocation | null;
  hasBackdrop: WebGLUniformLocation | null;
  strokeOp: WebGLUniformLocation | null;
  strokeOpacity: WebGLUniformLocation | null;
  clipToBase: WebGLUniformLocation | null;
  eraseByBaseStroke: WebGLUniformLocation | null;
  hasFloating: WebGLUniformLocation | null;
  floatInv: WebGLUniformLocation | null;
  floatSize: WebGLUniformLocation | null;
  floatNearest: WebGLUniformLocation | null;
  opacity: WebGLUniformLocation | null;
  blendMode: WebGLUniformLocation | null;
}

interface PresentUniforms {
  docToClip: WebGLUniformLocation | null;
  docSize: WebGLUniformLocation | null;
  padSize: WebGLUniformLocation | null;
  pixelated: WebGLUniformLocation | null;
  composite: WebGLUniformLocation | null;
}

interface ShadowUniforms {
  canvasSize: WebGLUniformLocation | null;
  screenSize: WebGLUniformLocation | null;
  screenToDoc: WebGLUniformLocation | null;
  docSize: WebGLUniformLocation | null;
  shadowOffsetDoc: WebGLUniformLocation | null;
  zoom: WebGLUniformLocation | null;
  blurCss: WebGLUniformLocation | null;
}

interface ThumbnailUniforms {
  composite: WebGLUniformLocation | null;
  docSize: WebGLUniformLocation | null;
  padSize: WebGLUniformLocation | null;
  targetSize: WebGLUniformLocation | null;
}

interface OverlayUniforms {
  viewport: WebGLUniformLocation | null;
}

interface StampUniforms {
  tip: WebGLUniformLocation | null;
  padSize: WebGLUniformLocation | null;
}

interface TipTextureEntry {
  texture: WebGLTexture;
  canvas: OffscreenCanvas;
  size: number;
}

interface GpuPrograms {
  layer: WebGLProgram;
  layerU: LayerUniforms;
  present: WebGLProgram;
  presentU: PresentUniforms;
  shadow: WebGLProgram;
  shadowU: ShadowUniforms;
  thumbnail: WebGLProgram;
  thumbnailU: ThumbnailUniforms;
  overlay: WebGLProgram;
  overlayU: OverlayUniforms;
  stamp: WebGLProgram;
  stampU: StampUniforms;
}

function padSize(value: number): number {
  return Math.max(
    TILE_SIZE,
    Math.ceil(Math.max(1, value) / TILE_SIZE) * TILE_SIZE,
  );
}

/**
 * True when WebGL2 can hold document-sized textures on this device and the
 * probe context initializes. Runs on a throwaway canvas so the real canvas is
 * never poisoned with a context that cannot drive the Canvas2D fallback.
 */
export function webgl2Supported(document: Document): boolean {
  if (typeof globalThis.document === "undefined") return false;
  let probe: HTMLCanvasElement | null = null;
  try {
    probe = globalThis.document.createElement("canvas");
    const gl = probe.getContext("webgl2", CONTEXT_OPTIONS);
    if (!gl) return false;
    const maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    const maxUnits = gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) as number;
    const width = padSize(document.width);
    const height = padSize(document.height);
    if (width > maxTexture || height > maxTexture || maxUnits < 5) {
      return false;
    }
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  } finally {
    probe?.remove();
  }
}

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("Could not create a WebGL shader.");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? "unknown error";
    gl.deleteShader(shader);
    throw new Error(`WebGL shader compile failed: ${log}`);
  }
  return shader;
}

function linkProgram(
  gl: WebGL2RenderingContext,
  vertexSource: string,
  fragmentSource: string,
): WebGLProgram {
  const vertex = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    throw new Error("Could not create a WebGL program.");
  }
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? "unknown error";
    gl.deleteProgram(program);
    throw new Error(`WebGL program link failed: ${log}`);
  }
  return program;
}

function uniformLoc(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
  name: string,
): WebGLUniformLocation | null {
  return gl.getUniformLocation(program, name);
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/** Dynamic screen-space triangle batch for selection and transform overlays. */
class OverlayBuilder {
  data = new Float32Array(4096 * 6);
  count = 0;

  private dashOn = 0;
  private dashOff = 0;
  private dashPeriod = 1;
  private dashPhase = 0;

  reset(): void {
    this.count = 0;
  }

  private ensure(extraFloats: number): void {
    const needed = this.count + extraFloats;
    if (needed <= this.data.length) return;
    let size = this.data.length;
    while (size < needed) size *= 2;
    const next = new Float32Array(size);
    next.set(this.data.subarray(0, this.count));
    this.data = next;
  }

  private vertex(
    x: number,
    y: number,
    r: number,
    g: number,
    b: number,
    a: number,
  ): void {
    const i = this.count;
    this.data[i] = x;
    this.data[i + 1] = y;
    this.data[i + 2] = r;
    this.data[i + 3] = g;
    this.data[i + 4] = b;
    this.data[i + 5] = a;
    this.count = i + 6;
  }

  private triangle(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    r: number,
    g: number,
    b: number,
    a: number,
  ): void {
    this.ensure(18);
    this.vertex(x0, y0, r, g, b, a);
    this.vertex(x1, y1, r, g, b, a);
    this.vertex(x2, y2, r, g, b, a);
  }

  private quad(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    x3: number,
    y3: number,
    r: number,
    g: number,
    b: number,
    a: number,
  ): void {
    this.ensure(36);
    this.vertex(x0, y0, r, g, b, a);
    this.vertex(x1, y1, r, g, b, a);
    this.vertex(x2, y2, r, g, b, a);
    this.vertex(x2, y2, r, g, b, a);
    this.vertex(x1, y1, r, g, b, a);
    this.vertex(x3, y3, r, g, b, a);
  }

  line(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    width: number,
    r: number,
    g: number,
    b: number,
    a: number,
  ): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const length = Math.hypot(dx, dy);
    if (length < 1e-4) return;
    const half = width * 0.5;
    const nx = (-dy / length) * half;
    const ny = (dx / length) * half;
    this.quad(
      x0 + nx,
      y0 + ny,
      x0 - nx,
      y0 - ny,
      x1 + nx,
      y1 + ny,
      x1 - nx,
      y1 - ny,
      r,
      g,
      b,
      a,
    );
  }

  rectFill(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    r: number,
    g: number,
    b: number,
    a: number,
  ): void {
    this.quad(
      minX,
      minY,
      maxX,
      minY,
      minX,
      maxY,
      maxX,
      maxY,
      r,
      g,
      b,
      a,
    );
  }

  rectStroke(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    width: number,
    r: number,
    g: number,
    b: number,
    a: number,
  ): void {
    this.line(minX, minY, maxX, minY, width, r, g, b, a);
    this.line(maxX, minY, maxX, maxY, width, r, g, b, a);
    this.line(maxX, maxY, minX, maxY, width, r, g, b, a);
    this.line(minX, maxY, minX, minY, width, r, g, b, a);
  }

  circleFill(
    cx: number,
    cy: number,
    radius: number,
    segments: number,
    r: number,
    g: number,
    b: number,
    a: number,
  ): void {
    const step = (Math.PI * 2) / segments;
    let px = cx + radius;
    let py = cy;
    for (let i = 1; i <= segments; i++) {
      const angle = i * step;
      const nx = cx + Math.cos(angle) * radius;
      const ny = cy + Math.sin(angle) * radius;
      this.triangle(cx, cy, px, py, nx, ny, r, g, b, a);
      px = nx;
      py = ny;
    }
  }

  circleStroke(
    cx: number,
    cy: number,
    radius: number,
    width: number,
    segments: number,
    r: number,
    g: number,
    b: number,
    a: number,
  ): void {
    const step = (Math.PI * 2) / segments;
    let px = cx + radius;
    let py = cy;
    for (let i = 1; i <= segments; i++) {
      const angle = i * step;
      const nx = cx + Math.cos(angle) * radius;
      const ny = cy + Math.sin(angle) * radius;
      this.line(px, py, nx, ny, width, r, g, b, a);
      px = nx;
      py = ny;
    }
  }

  polylineSolidDoc(
    points: Float32Array,
    pointCount: number,
    matrix: Mat2D,
    width: number,
    r: number,
    g: number,
    b: number,
    a: number,
    closed: boolean,
  ): void {
    if (pointCount < 2) return;
    const m = matrix;
    let x0 = m.a * points[0] + m.c * points[1] + m.e;
    let y0 = m.b * points[0] + m.d * points[1] + m.f;
    const firstX = x0;
    const firstY = y0;
    for (let i = 1; i < pointCount; i++) {
      const docX = points[i * 2];
      const docY = points[i * 2 + 1];
      const x1 = m.a * docX + m.c * docY + m.e;
      const y1 = m.b * docX + m.d * docY + m.f;
      this.line(x0, y0, x1, y1, width, r, g, b, a);
      x0 = x1;
      y0 = y1;
    }
    if (closed) this.line(x0, y0, firstX, firstY, width, r, g, b, a);
  }

  private beginDash(
    on: number,
    off: number,
    offset: number,
  ): void {
    this.dashOn = on;
    this.dashOff = off;
    this.dashPeriod = Math.max(1e-4, on + off);
    const period = this.dashPeriod;
    this.dashPhase = ((offset % period) + period) % period;
  }

  private dashSegment(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    width: number,
    r: number,
    g: number,
    b: number,
    a: number,
  ): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const length = Math.hypot(dx, dy);
    if (length < 1e-4) return;
    let travelled = 0;
    let guard = 256;
    while (travelled < length - 1e-5 && guard-- > 0) {
      if (this.dashPhase >= this.dashPeriod - 1e-6) this.dashPhase = 0;
      const on = this.dashPhase < this.dashOn;
      const cycleLeft = on
        ? this.dashOn - this.dashPhase
        : this.dashPeriod - this.dashPhase;
      if (cycleLeft <= 1e-5) {
        this.dashPhase = 0;
        continue;
      }
      const chunk = Math.min(length - travelled, cycleLeft);
      if (on && chunk > 1e-4) {
        const t0 = travelled / length;
        const t1 = (travelled + chunk) / length;
        this.line(
          x0 + dx * t0,
          y0 + dy * t0,
          x0 + dx * t1,
          y0 + dy * t1,
          width,
          r,
          g,
          b,
          a,
        );
      }
      travelled += chunk;
      this.dashPhase += chunk;
    }
  }

  polylineDashedDoc(
    points: Float32Array,
    pointCount: number,
    matrix: Mat2D,
    width: number,
    r: number,
    g: number,
    b: number,
    a: number,
    closed: boolean,
    dashOn: number,
    dashOff: number,
    dashOffset: number,
  ): void {
    if (pointCount < 2) return;
    this.beginDash(dashOn, dashOff, dashOffset);
    const m = matrix;
    let x0 = m.a * points[0] + m.c * points[1] + m.e;
    let y0 = m.b * points[0] + m.d * points[1] + m.f;
    const firstX = x0;
    const firstY = y0;
    for (let i = 1; i < pointCount; i++) {
      const docX = points[i * 2];
      const docY = points[i * 2 + 1];
      const x1 = m.a * docX + m.c * docY + m.e;
      const y1 = m.b * docX + m.d * docY + m.f;
      this.dashSegment(x0, y0, x1, y1, width, r, g, b, a);
      x0 = x1;
      y0 = y1;
    }
    if (closed) {
      this.dashSegment(x0, y0, firstX, firstY, width, r, g, b, a);
    }
  }
}

/**
 * WebGL2 renderer. Layers, the stroke buffer, floating transforms, and the
 * document composite live in GPU textures instead of Canvas2D backing stores,
 * avoiding WebKit's per-page 2D canvas memory cap and slow cross-canvas blits.
 * The document layer canvases remain the source of truth; dirty regions are
 * uploaded asynchronously on demand.
 */
export class WebGL2Renderer implements Renderer {
  readonly backend = "webgl2" as const;

  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly document: Document;
  private readonly viewport: Viewport;

  private readonly docWidth: number;
  private readonly docHeight: number;
  private readonly padWidth: number;
  private readonly padHeight: number;

  private programs: GpuPrograms | null = null;
  private emptyVao: WebGLVertexArrayObject | null = null;
  private overlayVao: WebGLVertexArrayObject | null = null;
  private overlayBuffer: WebGLBuffer | null = null;
  private overlayBufferBytes = 0;
  private emptyTexture: WebGLTexture | null = null;

  private stampVao: WebGLVertexArrayObject | null = null;
  private stampBuffer: WebGLBuffer | null = null;
  private readonly stampData = new Float32Array(STAMP_CAPACITY * STAMP_STRIDE);
  private stampCount = 0;
  private stampMinX = 0;
  private stampMinY = 0;
  private stampMaxX = 0;
  private stampMaxY = 0;
  private stampBoundsValid = false;
  private gpuStrokeActive = false;
  private gpuStampTip: TipTextureEntry | null = null;
  private readonly tipTextures = new Map<string, TipTextureEntry>();
  private readonly tipScratchCanvas: HTMLCanvasElement;
  private readonly tipScratchContext: CanvasRenderingContext2D;
  private readonly strokeSink: StrokePreviewSink;

  private compositeA: DocTarget | null = null;
  private compositeB: DocTarget | null = null;
  private scratchA: DocTarget | null = null;
  private scratchB: DocTarget | null = null;
  private strokeTarget: DocTarget | null = null;
  private finalComposite: DocTarget | null = null;

  private readonly layerGpus = new Map<string, LayerGpu>();
  private floatingTarget: DocTexture | null = null;
  private floatingRef: FloatingSelection | null = null;
  private floatingCanvas: OffscreenCanvas | null = null;

  /**
   * Hidden HTML canvases used as WebGL texture upload sources, pooled by size.
   * WebKit has long-standing issues treating OffscreenCanvas as a
   * TexImageSource (stale or skipped updates), while HTMLCanvasElement uploads
   * are reliable. Small dirty stroke rectangles use a matching small scratch
   * canvas instead of uploading a full 256 px tile each frame.
   */
  private readonly uploadScratch = new Map<number, UploadScratch>();
  private readonly partialScreen: boolean;
  private readonly emptyPixel = new Uint8Array(4);

  private thumbnailCanvas: OffscreenCanvas | null = null;
  private thumbnailContext: OffscreenCanvasRenderingContext2D | null = null;
  private thumbnailTarget: DocTarget | null = null;
  private thumbnailWidth = 0;
  private thumbnailHeight = 0;
  private thumbnailImage: ImageData | null = null;
  private thumbnailReadBuffer = new Uint8Array(0);
  private readBuffer = new Uint8Array(0);

  private screenWidth = 0;
  private screenHeight = 0;
  private devicePixelRatio = 1;
  private dirty = false;
  private frameId: number | null = null;

  private compositeSignature = 0;
  private compositeBaseSignature = 0;
  private compositeValid = false;
  private compositeFullDirty = true;
  private previewActive = false;
  private previewLayerId = "";
  private previewGrained = false;
  private previewClipped = false;
  private previewErases = false;
  private previewOpacity = 1;

  private docDirtyValid = false;
  private docDirtyMinX = 0;
  private docDirtyMinY = 0;
  private docDirtyMaxX = 0;
  private docDirtyMaxY = 0;

  private screenFrameValid = false;
  private frameA = 0;
  private frameB = 0;
  private frameC = 0;
  private frameD = 0;
  private frameE = 0;
  private frameF = 0;
  private frameDpr = 0;
  private frameScreenWidth = 0;
  private frameScreenHeight = 0;
  private frameDocWidth = 0;
  private frameDocHeight = 0;

  private antsTimer: number | null = null;
  private antsOffset = 0;
  private antsVersion = -1;
  private antsLoops: AntsLoop[] = [];

  private strokeGeneration = -1;
  private contextLost = false;
  private contextLossCount = 0;
  /** Dirty rect of the layer changed by a just-committed GPU stroke. */
  private pendingCommitUpload: { layerId: string; rect: Rect } | null = null;

  private readonly builder = new OverlayBuilder();
  private readonly previewScratch = new Float32Array(PREVIEW_SCRATCH_POINTS);
  private readonly docToClip = new Float32Array(9);
  private readonly screenToDoc = new Float32Array(9);
  private readonly shadowOffsetDoc = new Float32Array(2);
  private readonly floatInv = new Float32Array(9);
  private readonly shadowDocSize = new Float32Array(2);
  private readonly docSizeUniform = new Float32Array(2);

  constructor(
    canvas: HTMLCanvasElement,
    document: Document,
    viewport: Viewport,
  ) {
    // Apple mobile WebKit clears unpreserved WebGL buffers after compositing,
    // so preserve the drawing buffer there to allow partial dirty-rect screen
    // repaints during strokes. Chromium keeps the cheaper full-screen redraw.
    this.partialScreen = isAppleMobileWeb();
    const gl = canvas.getContext(
      "webgl2",
      this.partialScreen
        ? { ...CONTEXT_OPTIONS, preserveDrawingBuffer: true }
        : CONTEXT_OPTIONS,
    );
    if (!gl) throw new Error("WebGL2 is not available.");

    this.canvas = canvas;
    this.gl = gl;
    this.document = document;
    this.viewport = viewport;
    this.docWidth = document.width;
    this.docHeight = document.height;
    this.padWidth = padSize(document.width);
    this.padHeight = padSize(document.height);

    const maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    if (this.padWidth > maxTexture || this.padHeight > maxTexture) {
      throw new Error("Document size exceeds WebGL2 texture limits.");
    }

    this.docSizeUniform[0] = this.docWidth;
    this.docSizeUniform[1] = this.docHeight;
    this.shadowDocSize[0] = this.docWidth;
    this.shadowDocSize[1] = this.docHeight;

    if (typeof globalThis.document === "undefined") {
      throw new Error("WebGL upload scratch canvas is not available.");
    }
    for (const size of SCRATCH_SIZES) {
      const scratch = this.createUploadScratch(size);
      if (!scratch) {
        this.releaseUploadScratch();
        throw new Error("WebGL upload scratch canvas is not available.");
      }
      this.uploadScratch.set(size, scratch);
    }

    const tipScratch = globalThis.document.createElement("canvas");
    tipScratch.width = 8;
    tipScratch.height = 8;
    tipScratch.setAttribute("aria-hidden", "true");
    tipScratch.style.cssText =
      "position:fixed;left:-10000px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;";
    globalThis.document.body?.appendChild(tipScratch);
    const tipScratchContext = tipScratch.getContext("2d");
    if (!tipScratchContext) {
      tipScratch.remove();
      this.releaseUploadScratch();
      throw new Error("WebGL tip scratch canvas is not available.");
    }
    this.tipScratchCanvas = tipScratch;
    this.tipScratchContext = tipScratchContext;
    this.strokeSink = {
      begin: this.beginGpuStroke,
      addStamp: this.addGpuStamp,
      finishInto: this.finishGpuStrokeInto,
      cancel: this.cancelGpuStroke,
    };

    this.initGpu();

    document.compositeThumbnailProvider = this.provideThumbnailCanvas;
    if (typeof globalThis.document !== "undefined") {
      globalThis.document.addEventListener(
        "visibilitychange",
        this.onVisibilityChange,
      );
    }
    if (typeof window !== "undefined") {
      window.addEventListener("pageshow", this.onPageShow);
    }
    canvas.addEventListener("webglcontextlost", this.onContextLost);
    canvas.addEventListener("webglcontextrestored", this.onContextRestored);
  }

  resize(
    screenWidth: number,
    screenHeight: number,
    devicePixelRatio: number,
  ): void {
    const nextDpr = Math.max(1, devicePixelRatio || 1);
    const pixelWidth = Math.max(1, Math.round(screenWidth * nextDpr));
    const pixelHeight = Math.max(1, Math.round(screenHeight * nextDpr));

    if (
      this.screenWidth === screenWidth &&
      this.screenHeight === screenHeight &&
      this.devicePixelRatio === nextDpr &&
      this.canvas.width === pixelWidth &&
      this.canvas.height === pixelHeight
    ) {
      return;
    }

    this.screenWidth = screenWidth;
    this.screenHeight = screenHeight;
    this.devicePixelRatio = nextDpr;
    this.screenFrameValid = false;

    if (this.canvas.width !== pixelWidth) this.canvas.width = pixelWidth;
    if (this.canvas.height !== pixelHeight) this.canvas.height = pixelHeight;

    this.markDirty();
  }

  markDirty(): void {
    this.dirty = true;
    if (this.frameId === null) {
      this.frameId = requestAnimationFrame(this.frame);
    }
  }

  getCompositeCanvas(): OffscreenCanvas | null {
    return null;
  }

  readCompositeRegion(
    docX: number,
    docY: number,
    width: number,
    height: number,
  ): ImageData | null {
    if (this.contextLost || width <= 0 || height <= 0) return null;
    this.compositeIfNeeded();
    const finalTarget = this.finalComposite;
    if (!finalTarget) return null;

    const out = new ImageData(width, height);
    const left = Math.max(0, Math.floor(docX));
    const top = Math.max(0, Math.floor(docY));
    const right = Math.min(this.docWidth, Math.ceil(docX + width));
    const bottom = Math.min(this.docHeight, Math.ceil(docY + height));
    if (right <= left || bottom <= top) return out;

    const readWidth = right - left;
    const readHeight = bottom - top;
    const needed = readWidth * readHeight * 4;
    if (this.readBuffer.length < needed) {
      this.readBuffer = new Uint8Array(needed);
    }

    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, finalTarget.fbo);
    gl.readPixels(
      left,
      top,
      readWidth,
      readHeight,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      this.readBuffer,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    const outX = left - Math.floor(docX);
    const outY = top - Math.floor(docY);
    const src = this.readBuffer;
    const dst = out.data;
    for (let row = 0; row < readHeight; row++) {
      for (let col = 0; col < readWidth; col++) {
        const si = (row * readWidth + col) * 4;
        const di = ((row + outY) * width + (col + outX)) * 4;
        const alpha = src[si + 3];
        if (alpha === 0) {
          dst[di] = 0;
          dst[di + 1] = 0;
          dst[di + 2] = 0;
          dst[di + 3] = 0;
        } else {
          const scale = 255 / alpha;
          dst[di] = Math.min(255, Math.round(src[si] * scale));
          dst[di + 1] = Math.min(255, Math.round(src[si + 1] * scale));
          dst[di + 2] = Math.min(255, Math.round(src[si + 2] * scale));
          dst[di + 3] = alpha;
        }
      }
    }
    return out;
  }

  destroy(): void {
    if (this.frameId !== null) {
      cancelAnimationFrame(this.frameId);
      this.frameId = null;
    }
    this.stopAntsTimer();
    this.antsLoops = [];
    this.antsVersion = -1;

    if (typeof globalThis.document !== "undefined") {
      globalThis.document.removeEventListener(
        "visibilitychange",
        this.onVisibilityChange,
      );
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("pageshow", this.onPageShow);
    }
    this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
    this.canvas.removeEventListener(
      "webglcontextrestored",
      this.onContextRestored,
    );

    if (this.document.compositeThumbnailProvider === this.provideThumbnailCanvas) {
      this.document.compositeThumbnailProvider = null;
    }

    if (!this.contextLost) this.releaseGpuResources();
    this.programs = null;
    this.finalComposite = null;
    this.compositeValid = false;
    this.previewActive = false;
    this.screenFrameValid = false;
    this.docDirtyValid = false;
    this.compositeFullDirty = true;

    if (this.thumbnailCanvas) {
      this.thumbnailCanvas.width = 1;
      this.thumbnailCanvas.height = 1;
    }
    this.thumbnailCanvas = null;
    this.thumbnailContext = null;
    this.thumbnailImage = null;
    this.thumbnailTarget = null;
    this.thumbnailWidth = 0;
    this.thumbnailHeight = 0;

    this.releaseUploadScratch();
    this.tipTextures.clear();
    this.gpuStampTip = null;
    this.tipScratchCanvas.remove();
    this.tipScratchCanvas.width = 1;
    this.tipScratchCanvas.height = 1;

    if (this.canvas.width > 1) this.canvas.width = 1;
    if (this.canvas.height > 1) this.canvas.height = 1;
  }

  // ---------------------------------------------------------------- GPU setup

  private initGpu(): void {
    const gl = this.gl;
    this.programs = this.createPrograms(gl);

    const emptyVao = gl.createVertexArray();
    if (!emptyVao) throw new Error("Could not create a WebGL vertex array.");
    this.emptyVao = emptyVao;

    const emptyTexture = gl.createTexture();
    if (!emptyTexture) throw new Error("Could not create a WebGL texture.");
    gl.bindTexture(gl.TEXTURE_2D, emptyTexture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      this.emptyPixel,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.emptyTexture = emptyTexture;

    this.compositeA = this.createDocTarget();
    this.compositeB = this.createDocTarget();
    this.scratchA = null;
    this.scratchB = null;
    this.strokeTarget = null;
    this.finalComposite = this.compositeA;
    this.layerGpus.clear();
    this.floatingTarget = null;
    this.floatingRef = null;
    this.floatingCanvas = null;
    this.floatingTargetWidth = 0;
    this.floatingTargetHeight = 0;
    this.thumbnailTarget = null;
    this.thumbnailWidth = 0;
    this.thumbnailHeight = 0;
    this.thumbnailImage = null;
    this.strokeGeneration = -1;
    this.pendingCommitUpload = null;
    this.stampCount = 0;
    this.stampBoundsValid = false;
    this.gpuStrokeActive = false;
    this.gpuStampTip = null;
    this.tipTextures.clear();

    this.initOverlayGpu(gl);
    this.initStampGpu(gl);
    this.setSamplerUnits();
  }

  private initStampGpu(gl: WebGL2RenderingContext): void {
    if (this.stampBuffer) gl.deleteBuffer(this.stampBuffer);
    if (this.stampVao) gl.deleteVertexArray(this.stampVao);
    this.stampBuffer = null;
    this.stampVao = null;

    const vao = gl.createVertexArray();
    const buffer = gl.createBuffer();
    if (!vao || !buffer) {
      throw new Error("Could not create WebGL stamp buffers.");
    }
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.stampData.byteLength, gl.DYNAMIC_DRAW);

    const stride = STAMP_STRIDE * 4;
    const attributes: Array<[number, number, number]> = [
      [0, 2, 0],
      [1, 2, 8],
      [2, 2, 16],
      [3, 1, 24],
      [4, 3, 28],
    ];
    for (const [location, size, offset] of attributes) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset);
      gl.vertexAttribDivisor(location, 1);
    }
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.stampVao = vao;
    this.stampBuffer = buffer;
  }

  private initOverlayGpu(gl: WebGL2RenderingContext): void {
    if (this.overlayBuffer) gl.deleteBuffer(this.overlayBuffer);
    if (this.overlayVao) gl.deleteVertexArray(this.overlayVao);
    this.overlayVao = null;
    this.overlayBuffer = null;
    this.overlayBufferBytes = 0;

    const vao = gl.createVertexArray();
    const buffer = gl.createBuffer();
    if (!vao || !buffer) {
      throw new Error("Could not create overlay buffers.");
    }
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    this.overlayBufferBytes = this.builder.data.byteLength;
    gl.bufferData(gl.ARRAY_BUFFER, this.overlayBufferBytes, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 24, 8);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.overlayVao = vao;
    this.overlayBuffer = buffer;
  }

  private setSamplerUnits(): void {
    const programs = this.programs;
    if (!programs) return;
    const gl = this.gl;
    gl.useProgram(programs.layer);
    gl.uniform1i(programs.layerU.backdrop, 0);
    gl.uniform1i(programs.layerU.layer, 1);
    gl.uniform1i(programs.layerU.stroke, 2);
    gl.uniform1i(programs.layerU.baseClip, 3);
    gl.uniform1i(programs.layerU.floating, 4);
    gl.uniform2f(
      programs.layerU.padSize,
      this.padWidth,
      this.padHeight,
    );

    gl.useProgram(programs.present);
    gl.uniform1i(programs.presentU.composite, 0);
    gl.uniform2f(
      programs.presentU.docSize,
      this.docWidth,
      this.docHeight,
    );
    gl.uniform2f(
      programs.presentU.padSize,
      this.padWidth,
      this.padHeight,
    );

    gl.useProgram(programs.thumbnail);
    gl.uniform1i(programs.thumbnailU.composite, 0);
    gl.uniform2f(
      programs.thumbnailU.docSize,
      this.docWidth,
      this.docHeight,
    );
    gl.uniform2f(
      programs.thumbnailU.padSize,
      this.padWidth,
      this.padHeight,
    );

    gl.useProgram(programs.shadow);
    gl.uniform2f(
      programs.shadowU.docSize,
      this.docWidth,
      this.docHeight,
    );
    gl.uniform2f(programs.shadowU.shadowOffsetDoc, 0, 0);
    gl.uniform1f(programs.shadowU.zoom, 1);
    gl.uniform1f(programs.shadowU.blurCss, SHADOW_BLUR_CSS);

    gl.useProgram(programs.overlay);
    gl.uniform2f(programs.overlayU.viewport, 1, 1);

    gl.useProgram(programs.stamp);
    gl.uniform1i(programs.stampU.tip, 0);
    gl.uniform2f(programs.stampU.padSize, this.padWidth, this.padHeight);
    gl.useProgram(null);
  }

  private createPrograms(gl: WebGL2RenderingContext): GpuPrograms {
    const layer = linkProgram(
      gl,
      LAYER_VERTEX_SHADER,
      LAYER_FRAGMENT_SHADER,
    );
    const present = linkProgram(
      gl,
      PRESENT_VERTEX_SHADER,
      PRESENT_FRAGMENT_SHADER,
    );
    const shadow = linkProgram(
      gl,
      FULLSCREEN_VERTEX_SHADER,
      SHADOW_FRAGMENT_SHADER,
    );
    const thumbnail = linkProgram(
      gl,
      FULLSCREEN_VERTEX_SHADER,
      THUMBNAIL_FRAGMENT_SHADER,
    );
    const overlay = linkProgram(
      gl,
      OVERLAY_VERTEX_SHADER,
      OVERLAY_FRAGMENT_SHADER,
    );
    const stamp = linkProgram(gl, STAMP_VERTEX_SHADER, STAMP_FRAGMENT_SHADER);

    return {
      layer,
      layerU: {
        padSize: uniformLoc(gl, layer, "uPadSize"),
        backdrop: uniformLoc(gl, layer, "uBackdrop"),
        layer: uniformLoc(gl, layer, "uLayer"),
        stroke: uniformLoc(gl, layer, "uStroke"),
        baseClip: uniformLoc(gl, layer, "uBaseClip"),
        floating: uniformLoc(gl, layer, "uFloating"),
        hasBackdrop: uniformLoc(gl, layer, "uHasBackdrop"),
        strokeOp: uniformLoc(gl, layer, "uStrokeOp"),
        strokeOpacity: uniformLoc(gl, layer, "uStrokeOpacity"),
        clipToBase: uniformLoc(gl, layer, "uClipToBase"),
        eraseByBaseStroke: uniformLoc(gl, layer, "uEraseByBaseStroke"),
        hasFloating: uniformLoc(gl, layer, "uHasFloating"),
        floatInv: uniformLoc(gl, layer, "uFloatInv"),
        floatSize: uniformLoc(gl, layer, "uFloatSize"),
        floatNearest: uniformLoc(gl, layer, "uFloatNearest"),
        opacity: uniformLoc(gl, layer, "uOpacity"),
        blendMode: uniformLoc(gl, layer, "uBlendMode"),
      },
      present,
      presentU: {
        docToClip: uniformLoc(gl, present, "uDocToClip"),
        docSize: uniformLoc(gl, present, "uDocSize"),
        padSize: uniformLoc(gl, present, "uPadSize"),
        pixelated: uniformLoc(gl, present, "uPixelated"),
        composite: uniformLoc(gl, present, "uComposite"),
      },
      shadow,
      shadowU: {
        canvasSize: uniformLoc(gl, shadow, "uCanvasSize"),
        screenSize: uniformLoc(gl, shadow, "uScreenSize"),
        screenToDoc: uniformLoc(gl, shadow, "uScreenToDoc"),
        docSize: uniformLoc(gl, shadow, "uDocSize"),
        shadowOffsetDoc: uniformLoc(gl, shadow, "uShadowOffsetDoc"),
        zoom: uniformLoc(gl, shadow, "uZoom"),
        blurCss: uniformLoc(gl, shadow, "uBlurCss"),
      },
      thumbnail,
      thumbnailU: {
        composite: uniformLoc(gl, thumbnail, "uComposite"),
        docSize: uniformLoc(gl, thumbnail, "uDocSize"),
        padSize: uniformLoc(gl, thumbnail, "uPadSize"),
        targetSize: uniformLoc(gl, thumbnail, "uTargetSize"),
      },
      overlay,
      overlayU: {
        viewport: uniformLoc(gl, overlay, "uViewport"),
      },
      stamp,
      stampU: {
        tip: uniformLoc(gl, stamp, "uTip"),
        padSize: uniformLoc(gl, stamp, "uPadSize"),
      },
    };
  }

  private createTexture(width: number, height: number): WebGLTexture {
    const gl = this.gl;
    const texture = gl.createTexture();
    if (!texture) throw new Error("Could not create a WebGL texture.");
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  }

  private createTarget(width: number, height: number): DocTarget {
    const gl = this.gl;
    const texture = this.createTexture(width, height);
    const fbo = gl.createFramebuffer();
    if (!fbo) throw new Error("Could not create a WebGL framebuffer.");
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      texture,
      0,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { texture, fbo };
  }

  private createDocTarget(): DocTarget {
    return this.createTarget(this.padWidth, this.padHeight);
  }

  private createDocTexture(): DocTexture {
    return { texture: this.createTexture(this.padWidth, this.padHeight) };
  }

  private ensureScratch(): boolean {
    if (this.scratchA && this.scratchB) return true;
    this.scratchA = this.createDocTarget();
    this.scratchB = this.createDocTarget();
    return true;
  }

  private ensureStrokeTarget(): DocTarget {
    if (!this.strokeTarget) {
      this.strokeTarget = this.createDocTarget();
    }
    return this.strokeTarget;
  }

  private releaseTexture(texture: WebGLTexture | null): void {
    if (texture) this.gl.deleteTexture(texture);
  }

  private releaseTarget(target: DocTarget | null): void {
    if (!target) return;
    this.gl.deleteFramebuffer(target.fbo);
    this.gl.deleteTexture(target.texture);
  }

  private releaseGpuResources(): void {
    const gl = this.gl;
    for (const layer of this.layerGpus.values()) {
      this.releaseTexture(layer.target.texture);
    }
    this.layerGpus.clear();
    this.releaseTexture(this.floatingTarget?.texture ?? null);
    this.floatingTarget = null;
    this.floatingRef = null;
    this.floatingCanvas = null;
    this.releaseTarget(this.compositeA);
    this.releaseTarget(this.compositeB);
    this.releaseTarget(this.scratchA);
    this.releaseTarget(this.scratchB);
    this.releaseTarget(this.strokeTarget);
    this.releaseTarget(this.thumbnailTarget);
    this.compositeA = null;
    this.compositeB = null;
    this.scratchA = null;
    this.scratchB = null;
    this.strokeTarget = null;
    this.thumbnailTarget = null;
    this.thumbnailWidth = 0;
    this.thumbnailHeight = 0;
    this.releaseTexture(this.emptyTexture);
    this.emptyTexture = null;
    for (const tip of this.tipTextures.values()) {
      gl.deleteTexture(tip.texture);
    }
    this.tipTextures.clear();
    this.gpuStampTip = null;

    if (this.programs) {
      const p = this.programs;
      gl.deleteProgram(p.layer);
      gl.deleteProgram(p.present);
      gl.deleteProgram(p.shadow);
      gl.deleteProgram(p.thumbnail);
      gl.deleteProgram(p.overlay);
      gl.deleteProgram(p.stamp);
    }
    if (this.overlayBuffer) gl.deleteBuffer(this.overlayBuffer);
    if (this.overlayVao) gl.deleteVertexArray(this.overlayVao);
    if (this.emptyVao) gl.deleteVertexArray(this.emptyVao);
    if (this.stampBuffer) gl.deleteBuffer(this.stampBuffer);
    if (this.stampVao) gl.deleteVertexArray(this.stampVao);
    this.overlayBuffer = null;
    this.overlayVao = null;
    this.overlayBufferBytes = 0;
    this.emptyVao = null;
    this.stampBuffer = null;
    this.stampVao = null;
    this.stampCount = 0;
    this.stampBoundsValid = false;
    this.gpuStrokeActive = false;
  }

  // ------------------------------------------------------------- context/life

  private readonly onContextLost = (event: Event) => {
    event.preventDefault();
    this.contextLost = true;
    this.contextLossCount++;
    this.stopAntsTimer();
    this.document.emitNotice(
      this.contextLossCount >= 2
        ? "Graphics unavailable — reload if this persists"
        : "Graphics paused — restoring...",
    );
  };

  private readonly onContextRestored = () => {
    this.contextLost = false;
    try {
      this.initGpu();
    } catch (error) {
      console.error("[webgl] Could not restore WebGL resources:", error);
      return;
    }
    if (this.contextLossCount > 0) {
      this.document.emitNotice("Graphics restored");
    }
    this.invalidateAfterResume();
    this.markDirty();
  };

  private readonly onVisibilityChange = () => {
    this.syncAntsTimer();
    if (
      typeof globalThis.document === "undefined" ||
      globalThis.document.visibilityState === "visible"
    ) {
      this.invalidateAfterResume();
    }
    this.markDirty();
  };

  private readonly onPageShow = () => {
    this.invalidateAfterResume();
    this.markDirty();
  };

  private invalidateAfterResume(): void {
    this.compositeValid = false;
    this.compositeFullDirty = true;
    this.docDirtyValid = false;
    this.screenFrameValid = false;
    this.previewActive = false;
  }

  // ---------------------------------------------------------- texture uploads

  private createUploadScratch(size: number): UploadScratch | null {
    const document = globalThis.document;
    if (!document) return null;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    canvas.setAttribute("aria-hidden", "true");
    canvas.style.cssText =
      "position:fixed;left:-10000px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;";
    document.body?.appendChild(canvas);
    const context = canvas.getContext("2d");
    if (!context) {
      canvas.remove();
      return null;
    }
    return { canvas, context };
  }

  private releaseUploadScratch(): void {
    for (const scratch of this.uploadScratch.values()) {
      scratch.canvas.remove();
      scratch.canvas.width = 1;
      scratch.canvas.height = 1;
    }
    this.uploadScratch.clear();
  }

  private prepareUpload(gl: WebGL2RenderingContext): void {
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  }

  private resetUploadScratch(scratch: UploadScratch): void {
    const ctx = scratch.context;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.imageSmoothingEnabled = false;
  }

  /**
   * Uploads the whole source into a padded target texture as 256 px tiles
   * through the hidden HTML scratch canvas. Tiles outside the source clear the
   * corresponding padding/stale area (including reused floating textures).
   */
  private uploadWholeCanvas(
    texture: WebGLTexture,
    canvas: OffscreenCanvas,
    textureWidth = this.padWidth,
    textureHeight = this.padHeight,
  ): void {
    if (canvas.width <= 0 || canvas.height <= 0) return;
    const scratch = this.uploadScratch.get(TILE_SIZE);
    if (!scratch) return;
    const gl = this.gl;
    this.prepareUpload(gl);
    const ctx = scratch.context;
    this.resetUploadScratch(scratch);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    for (let ty = 0; ty < textureHeight; ty += TILE_SIZE) {
      for (let tx = 0; tx < textureWidth; tx += TILE_SIZE) {
        ctx.clearRect(0, 0, TILE_SIZE, TILE_SIZE);
        const sx0 = tx;
        const sy0 = ty;
        const sx1 = Math.min(tx + TILE_SIZE, canvas.width);
        const sy1 = Math.min(ty + TILE_SIZE, canvas.height);
        if (sx1 > sx0 && sy1 > sy0) {
          ctx.drawImage(
            canvas,
            sx0,
            sy0,
            sx1 - sx0,
            sy1 - sy0,
            0,
            0,
            sx1 - sx0,
            sy1 - sy0,
          );
        }
        gl.texSubImage2D(
          gl.TEXTURE_2D,
          0,
          tx,
          ty,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          scratch.canvas,
        );
      }
    }
  }

  private uploadRegion(
    texture: WebGLTexture,
    canvas: OffscreenCanvas,
    x: number,
    y: number,
    width: number,
    height: number,
  ): void {
    const left = Math.max(0, Math.floor(x));
    const top = Math.max(0, Math.floor(y));
    const right = Math.min(this.docWidth, Math.ceil(x + width));
    const bottom = Math.min(this.docHeight, Math.ceil(y + height));
    if (right <= left || bottom <= top) return;

    // Pick the smallest pooled scratch canvas that covers the dirty rectangle,
    // then upload aligned tiles of that size. Most stroke frames touch only a
    // small patch, avoiding a full 256x256 canvas upload every frame.
    const maxSpan = Math.max(right - left, bottom - top);
    let tileSize: number = SCRATCH_SIZES[0];
    for (let i = 1; i < SCRATCH_SIZES.length; i++) {
      tileSize = SCRATCH_SIZES[i];
      if (tileSize >= maxSpan) break;
    }
    const scratch = this.uploadScratch.get(tileSize);
    if (!scratch) return;

    const gl = this.gl;
    this.prepareUpload(gl);
    const ctx = scratch.context;
    this.resetUploadScratch(scratch);

    const tileX0 = Math.floor(left / tileSize) * tileSize;
    const tileY0 = Math.floor(top / tileSize) * tileSize;
    const tileX1 = Math.ceil(right / tileSize) * tileSize;
    const tileY1 = Math.ceil(bottom / tileSize) * tileSize;

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    for (let ty = tileY0; ty < tileY1; ty += tileSize) {
      for (let tx = tileX0; tx < tileX1; tx += tileSize) {
        ctx.clearRect(0, 0, tileSize, tileSize);
        const sx0 = Math.max(tx, 0);
        const sy0 = Math.max(ty, 0);
        const sx1 = Math.min(tx + tileSize, canvas.width);
        const sy1 = Math.min(ty + tileSize, canvas.height);
        if (sx1 > sx0 && sy1 > sy0) {
          ctx.drawImage(
            canvas,
            sx0,
            sy0,
            sx1 - sx0,
            sy1 - sy0,
            sx0 - tx,
            sy0 - ty,
            sx1 - sx0,
            sy1 - sy0,
          );
        }
        gl.texSubImage2D(
          gl.TEXTURE_2D,
          0,
          tx,
          ty,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          scratch.canvas,
        );
      }
    }
  }

  // --------------------------------------------------- GPU live stroke preview

  createStrokeSink(): StrokePreviewSink {
    return this.strokeSink;
  }

  /** Uploads a tip mask canvas (white alpha shape) to a cached GPU texture. */
  private getTipTexture(
    tipKey: string,
    tipCanvas: OffscreenCanvas,
    tipSize: number,
  ): TipTextureEntry {
    const existing = this.tipTextures.get(tipKey);
    if (
      existing &&
      existing.canvas === tipCanvas &&
      existing.size === tipSize
    ) {
      return existing;
    }

    const gl = this.gl;
    let entry = existing;
    if (!entry) {
      const texture = gl.createTexture();
      if (!texture) throw new Error("Could not create a tip texture.");
      entry = { texture, canvas: tipCanvas, size: tipSize };
      this.tipTextures.set(tipKey, entry);
      if (this.tipTextures.size > TIP_TEXTURE_CACHE_LIMIT) {
        const oldestKey = this.tipTextures.keys().next().value;
        if (oldestKey !== undefined && oldestKey !== tipKey) {
          const oldest = this.tipTextures.get(oldestKey);
          if (oldest) gl.deleteTexture(oldest.texture);
          this.tipTextures.delete(oldestKey);
        }
      }
    }

    const scratch = this.tipScratchCanvas;
    if (scratch.width !== tipSize || scratch.height !== tipSize) {
      scratch.width = tipSize;
      scratch.height = tipSize;
    }
    const ctx = this.tipScratchContext;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, tipSize, tipSize);
    ctx.drawImage(tipCanvas, 0, 0, tipSize, tipSize);

    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, entry.texture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      scratch,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    entry.canvas = tipCanvas;
    entry.size = tipSize;
    return entry;
  }

  private readonly beginGpuStroke = (): void => {
    if (this.contextLost) return;
    this.ensureStrokeTarget();
    this.clearStrokeTarget();
    this.strokeGeneration = this.document.strokeGeneration;
    this.gpuStrokeActive = true;
    this.stampCount = 0;
    this.stampBoundsValid = false;
    this.gpuStampTip = null;
  };

  private readonly addGpuStamp = (
    tipCanvas: OffscreenCanvas,
    tipKey: string,
    tipSize: number,
    docX: number,
    docY: number,
    drawWidth: number,
    drawHeight: number,
    cos: number,
    sin: number,
    flow: number,
    red: number,
    green: number,
    blue: number,
  ): void => {
    if (!this.gpuStrokeActive || this.contextLost) return;

    const tip = this.getTipTexture(tipKey, tipCanvas, tipSize);
    if (tip !== this.gpuStampTip) {
      if (this.stampCount > 0) this.flushGpuStamps();
      this.gpuStampTip = tip;
    }
    if (this.stampCount >= STAMP_CAPACITY) this.flushGpuStamps();

    const halfW = drawWidth * 0.5;
    const halfH = drawHeight * 0.5;
    const base = this.stampCount * STAMP_STRIDE;
    const data = this.stampData;
    data[base] = docX;
    data[base + 1] = docY;
    data[base + 2] = halfW;
    data[base + 3] = halfH;
    data[base + 4] = cos;
    data[base + 5] = sin;
    data[base + 6] = flow;
    data[base + 7] = red / 255;
    data[base + 8] = green / 255;
    data[base + 9] = blue / 255;
    this.stampCount++;

    const extent = Math.sqrt(halfW * halfW + halfH * halfH) + 1;
    const minX = docX - extent;
    const minY = docY - extent;
    const maxX = docX + extent;
    const maxY = docY + extent;
    if (!this.stampBoundsValid) {
      this.stampMinX = minX;
      this.stampMinY = minY;
      this.stampMaxX = maxX;
      this.stampMaxY = maxY;
      this.stampBoundsValid = true;
    } else {
      if (minX < this.stampMinX) this.stampMinX = minX;
      if (minY < this.stampMinY) this.stampMinY = minY;
      if (maxX > this.stampMaxX) this.stampMaxX = maxX;
      if (maxY > this.stampMaxY) this.stampMaxY = maxY;
    }
  };

  private readonly flushGpuStamps = (): void => {
    if (!this.gpuStrokeActive || this.stampCount === 0) return;
    const programs = this.programs;
    const tip = this.gpuStampTip;
    if (!programs || !tip || this.contextLost) {
      this.stampCount = 0;
      this.stampBoundsValid = false;
      return;
    }

    const gl = this.gl;
    const target = this.ensureStrokeTarget();
    const minX = clamp(Math.floor(this.stampMinX), 0, this.docWidth);
    const minY = clamp(Math.floor(this.stampMinY), 0, this.docHeight);
    const maxX = clamp(Math.ceil(this.stampMaxX), 0, this.docWidth);
    const maxY = clamp(Math.ceil(this.stampMaxY), 0, this.docHeight);
    const count = this.stampCount;
    this.stampCount = 0;
    this.stampBoundsValid = false;
    if (maxX <= minX || maxY <= minY) return;

    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, this.padWidth, this.padHeight);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(minX, minY, maxX - minX, maxY - minY);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.colorMask(true, true, true, true);
    gl.useProgram(programs.stamp);
    this.bindTex(0, tip.texture);
    gl.bindVertexArray(this.stampVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.stampBuffer);
    gl.bufferSubData(
      gl.ARRAY_BUFFER,
      0,
      this.stampData,
      0,
      count * STAMP_STRIDE,
    );
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
  };

  private readonly cancelGpuStroke = (): void => {
    this.gpuStrokeActive = false;
    this.stampCount = 0;
    this.stampBoundsValid = false;
    this.gpuStampTip = null;
  };

  /**
   * Reads the accumulated GPU stroke region back to straight-alpha pixels and
   * writes it into the CPU stroke buffer so the existing history/commit path
   * stays unchanged. Returns false if the readback could not be performed.
   */
  private readonly finishGpuStrokeInto = (
    rect: Rect,
    targetCanvas: OffscreenCanvas,
  ): boolean => {
    if (!this.gpuStrokeActive) return false;
    this.flushGpuStamps();
    const target = this.strokeTarget;
    const gl = this.gl;
    if (this.contextLost || !target) {
      this.cancelGpuStroke();
      return false;
    }

    const left = clamp(Math.floor(rect.x), 0, this.docWidth);
    const top = clamp(Math.floor(rect.y), 0, this.docHeight);
    const right = clamp(Math.ceil(rect.x + rect.width), 0, this.docWidth);
    const bottom = clamp(Math.ceil(rect.y + rect.height), 0, this.docHeight);
    const committedLayerId = this.document.activeLayerId;
    this.cancelGpuStroke();
    if (right <= left || bottom <= top) return true;

    const width = right - left;
    const height = bottom - top;
    const needed = width * height * 4;
    if (this.readBuffer.length < needed) {
      this.readBuffer = new Uint8Array(needed);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.readPixels(
      left,
      top,
      width,
      height,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      this.readBuffer,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    const image = new ImageData(width, height);
    const src = this.readBuffer;
    const dst = image.data;
    for (let i = 0; i < needed; i += 4) {
      const alpha = src[i + 3];
      if (alpha === 0) {
        dst[i] = 0;
        dst[i + 1] = 0;
        dst[i + 2] = 0;
        dst[i + 3] = 0;
      } else {
        const scale = 255 / alpha;
        dst[i] = Math.min(255, Math.round(src[i] * scale));
        dst[i + 1] = Math.min(255, Math.round(src[i + 1] * scale));
        dst[i + 2] = Math.min(255, Math.round(src[i + 2] * scale));
        dst[i + 3] = alpha;
      }
    }

    const context = targetCanvas.getContext("2d");
    if (!context) return false;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.putImageData(image, left, top);
    context.restore();
    // The brush commit draws the stroke into exactly this rectangle of the
    // active layer, so the next sync can upload only this region.
    this.pendingCommitUpload = {
      layerId: committedLayerId,
      rect: { x: left, y: top, width, height },
    };
    return true;
  };

  private syncLayers(
    strokeDirty: Rect | null,
    activeStroke: boolean,
  ): void {
    const doc = this.document;
    const layers = doc.layers;

    for (const id of this.layerGpus.keys()) {
      let layer: Layer | null = null;
      for (let i = 0; i < layers.length; i++) {
        if (layers[i].id === id) {
          layer = layers[i];
          break;
        }
      }
      const entry = this.layerGpus.get(id);
      // Release GPU textures for removed or hidden layers immediately; they
      // are re-uploaded from the canonical CPU layer canvas when shown again.
      if (!layer || !layer.visible || (entry && entry.canvas !== layer.canvas)) {
        if (entry) this.releaseTexture(entry.target.texture);
        this.layerGpus.delete(id);
      }
    }

    const activeId = doc.activeLayerId;
    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      if (!layer.visible) continue;
      let entry = this.layerGpus.get(layer.id);
      if (!entry || entry.canvas !== layer.canvas) {
        if (entry) this.releaseTexture(entry.target.texture);
        const target = this.createDocTexture();
        entry = {
          target,
          canvas: layer.canvas,
          version: layer.dirtyVersion,
        };
        this.layerGpus.set(layer.id, entry);
        this.uploadWholeCanvas(target.texture, layer.canvas);
        continue;
      }
      if (entry.version === layer.dirtyVersion) continue;
      if (
        activeStroke &&
        layer.id === activeId &&
        strokeDirty !== null
      ) {
        this.uploadRegion(
          entry.target.texture,
          layer.canvas,
          strokeDirty.x,
          strokeDirty.y,
          strokeDirty.width,
          strokeDirty.height,
        );
      } else if (!(activeStroke && layer.id === activeId)) {
        const pending = this.pendingCommitUpload;
        if (pending && pending.layerId === layer.id) {
          this.uploadRegion(
            entry.target.texture,
            layer.canvas,
            pending.rect.x,
            pending.rect.y,
            pending.rect.width,
            pending.rect.height,
          );
          this.pendingCommitUpload = null;
        } else {
          this.uploadWholeCanvas(entry.target.texture, layer.canvas);
        }
      } else {
        continue;
      }
      entry.version = layer.dirtyVersion;
    }

    this.syncFloating();
  }

  private syncFloating(): void {
    const floating = this.document.floatingSelection;
    if (!floating) {
      if (this.floatingTarget) {
        this.releaseTexture(this.floatingTarget.texture);
        this.floatingTarget = null;
      }
      this.floatingRef = null;
      this.floatingCanvas = null;
      return;
    }

    const canvas = floating.canvas;
    if (
      this.floatingRef === floating &&
      this.floatingCanvas === canvas &&
      this.floatingTarget
    ) {
      return;
    }

    if (canvas.width <= 0 || canvas.height <= 0) return;
    const textureWidth = padSize(canvas.width);
    const textureHeight = padSize(canvas.height);
    if (
      !this.floatingTarget ||
      this.floatingTargetWidth !== textureWidth ||
      this.floatingTargetHeight !== textureHeight
    ) {
      if (this.floatingTarget) {
        this.releaseTexture(this.floatingTarget.texture);
      }
      const texture = this.createTexture(textureWidth, textureHeight);
      this.floatingTarget = { texture };
      this.floatingTargetWidth = textureWidth;
      this.floatingTargetHeight = textureHeight;
    }
    this.uploadWholeCanvas(
      this.floatingTarget.texture,
      canvas,
      textureWidth,
      textureHeight,
    );
    this.floatingRef = floating;
    this.floatingCanvas = canvas;
  }

  private floatingTargetWidth = 0;
  private floatingTargetHeight = 0;

  // ------------------------------------------------------------- compositing

  private rememberPreview(): void {
    const doc = this.document;
    this.previewActive = doc.strokeActive;
    if (!this.previewActive) return;
    this.previewLayerId = doc.activeLayerId;
    this.previewGrained = doc.strokeGrained;
    this.previewClipped = doc.strokeClipped;
    this.previewErases = doc.strokeErases;
    this.previewOpacity = doc.strokeOpacity;
  }

  private previewMatches(): boolean {
    const doc = this.document;
    return (
      this.previewLayerId === doc.activeLayerId &&
      this.previewGrained === doc.strokeGrained &&
      this.previewClipped === doc.strokeClipped &&
      this.previewErases === doc.strokeErases &&
      this.previewOpacity === doc.strokeOpacity
    );
  }

  private markCompositeRegionDirty(rect: Rect): void {
    const minX = rect.x;
    const minY = rect.y;
    const maxX = rect.x + rect.width;
    const maxY = rect.y + rect.height;
    if (!this.docDirtyValid) {
      this.docDirtyMinX = minX;
      this.docDirtyMinY = minY;
      this.docDirtyMaxX = maxX;
      this.docDirtyMaxY = maxY;
      this.docDirtyValid = true;
      return;
    }
    if (minX < this.docDirtyMinX) this.docDirtyMinX = minX;
    if (minY < this.docDirtyMinY) this.docDirtyMinY = minY;
    if (maxX > this.docDirtyMaxX) this.docDirtyMaxX = maxX;
    if (maxY > this.docDirtyMaxY) this.docDirtyMaxY = maxY;
  }

  private strokeSourceCanvas(): OffscreenCanvas {
    const doc = this.document;
    if (doc.strokeClipped) return doc.clippedStrokeCanvas;
    if (doc.strokeGrained) return doc.grainedStrokeCanvas;
    return doc.strokeCanvas;
  }

  private clearStrokeTarget(): void {
    const target = this.ensureStrokeTarget();
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    gl.colorMask(true, true, true, true);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private compositeIfNeeded(): void {
    const doc = this.document;

    if (doc.strokeActive) {
      if (this.gpuStrokeActive) this.flushGpuStamps();
      const baseSignature = computeLayerSignature(doc, true);
      const dirty = doc.consumeStrokeDirtyRect();

      if (doc.strokeGeneration !== this.strokeGeneration) {
        this.strokeGeneration = doc.strokeGeneration;
        this.clearStrokeTarget();
      }

      this.syncLayers(dirty, true);
      if (dirty !== null && !this.gpuStrokeActive) {
        const target = this.ensureStrokeTarget();
        this.uploadRegion(
          target.texture,
          this.strokeSourceCanvas(),
          dirty.x,
          dirty.y,
          dirty.width,
          dirty.height,
        );
      }

      if (
        this.compositeValid &&
        baseSignature === this.compositeBaseSignature
      ) {
        if (dirty === null) {
          if (this.previewActive && this.previewMatches()) return;
          if (!this.previewActive) return;
          this.fullComposite();
          return;
        }

        if (
          doc.floatingSelection === null &&
          (!this.previewActive || this.previewMatches())
        ) {
          const compositeStart = perf.enabled ? performance.now() : 0;
          this.compositeArea(
            dirty.x,
            dirty.y,
            dirty.width,
            dirty.height,
          );
          if (perf.enabled) {
            perf.recordComposite(
              "partial",
              performance.now() - compositeStart,
              dirty.width * dirty.height,
            );
          }
          this.markCompositeRegionDirty(dirty);
          this.compositeBaseSignature = baseSignature;
          this.compositeSignature = computeLayerSignature(doc, false);
          this.rememberPreview();
          this.compositeValid = true;
          return;
        }
      }

      this.fullComposite();
      return;
    }

    doc.clearStrokeDirty();
    const signature = computeLayerSignature(doc, false);
    if (this.compositeValid && signature === this.compositeSignature) {
      this.syncFloating();
      return;
    }
    this.fullComposite();
  }

  private fullComposite(): void {
    const doc = this.document;
    if (!this.compositeA || !this.compositeB) return;
    this.syncLayers(null, false);

    const compositeStart = perf.enabled ? performance.now() : 0;
    this.compositeArea(0, 0, this.docWidth, this.docHeight);
    if (perf.enabled) {
      perf.recordComposite(
        "full",
        performance.now() - compositeStart,
        this.docWidth * this.docHeight,
      );
    }
    this.compositeFullDirty = true;
    this.docDirtyValid = false;
    this.compositeSignature = computeLayerSignature(doc, false);
    this.compositeBaseSignature = computeLayerSignature(doc, true);
    this.compositeValid = true;
    this.pendingCommitUpload = null;
    this.rememberPreview();
  }

  private configureLayerPass(
    target: DocTarget,
    backdropTexture: WebGLTexture | null,
    hasBackdrop: boolean,
    layerTexture: WebGLTexture,
    strokeTexture: WebGLTexture | null,
    strokeOp: number,
    strokeOpacity: number,
    eraseByBaseStroke: boolean,
    clipBaseTexture: WebGLTexture | null,
    floating: FloatingSelection | null,
    opacity: number,
    blendMode: number,
  ): void {
    const gl = this.gl;
    const programs = this.programs;
    if (!programs) return;
    const u = programs.layerU;
    const empty = this.emptyTexture as WebGLTexture;
    const floatingTex =
      floating && this.floatingTarget
        ? this.floatingTarget.texture
        : empty;

    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);

    this.bindTex(0, backdropTexture ?? empty);
    this.bindTex(1, layerTexture);
    this.bindTex(2, strokeTexture ?? empty);
    this.bindTex(3, clipBaseTexture ?? empty);
    this.bindTex(4, floatingTex);

    gl.uniform1i(u.hasBackdrop, hasBackdrop ? 1 : 0);
    gl.uniform1i(u.strokeOp, strokeTexture ? strokeOp : 0);
    gl.uniform1f(u.strokeOpacity, strokeOpacity);
    gl.uniform1i(u.clipToBase, clipBaseTexture ? 1 : 0);
    gl.uniform1i(u.eraseByBaseStroke, eraseByBaseStroke ? 1 : 0);
    gl.uniform1i(u.hasFloating, floating && floatingTex !== empty ? 1 : 0);
    if (floating && floatingTex !== empty) {
      const m = floating.matrix;
      const det = m.a * m.d - m.b * m.c;
      if (Math.abs(det) < 1e-12) {
        gl.uniform1i(u.hasFloating, 0);
        this.floatInv.fill(0);
      } else {
        const invDet = 1 / det;
        const ia = m.d * invDet;
        const ib = -m.b * invDet;
        const ic = -m.c * invDet;
        const id = m.a * invDet;
        const ie = (m.c * m.f - m.d * m.e) * invDet;
        const ifVal = (m.b * m.e - m.a * m.f) * invDet;
        this.floatInv[0] = ia;
        this.floatInv[1] = ib;
        this.floatInv[2] = 0;
        this.floatInv[3] = ic;
        this.floatInv[4] = id;
        this.floatInv[5] = 0;
        this.floatInv[6] = ie;
        this.floatInv[7] = ifVal;
        this.floatInv[8] = 1;
      }
      gl.uniformMatrix3fv(u.floatInv, false, this.floatInv);
      gl.uniform2f(
        u.floatSize,
        this.floatingTargetWidth,
        this.floatingTargetHeight,
      );
      gl.uniform1i(
        u.floatNearest,
        floating.isIntegerTranslation() ? 1 : 0,
      );
    } else {
      gl.uniform1i(u.floatNearest, 0);
    }
    gl.uniform1f(u.opacity, clamp01(opacity));
    gl.uniform1i(u.blendMode, blendMode);

    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private bindTex(unit: number, texture: WebGLTexture): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
  }

  private layerStrokeParams(
    layer: Layer,
    activeId: string,
  ): { op: number; opacity: number } {
    const doc = this.document;
    if (!doc.strokeActive || layer.id !== activeId) {
      return { op: 0, opacity: 0 };
    }
    const op = doc.strokeErases ? 2 : layer.alphaLock ? 3 : 1;
    return { op, opacity: clamp01(doc.strokeOpacity) };
  }

  private compositeArea(
    areaX: number,
    areaY: number,
    areaWidth: number,
    areaHeight: number,
  ): void {
    const gl = this.gl;
    const doc = this.document;
    const programs = this.programs;
    const compositeA = this.compositeA;
    const compositeB = this.compositeB;
    if (!programs || !compositeA || !compositeB) return;

    const x = clamp(Math.floor(areaX), 0, this.docWidth);
    const y = clamp(Math.floor(areaY), 0, this.docHeight);
    const right = clamp(Math.ceil(areaX + areaWidth), 0, this.docWidth);
    const bottom = clamp(Math.ceil(areaY + areaHeight), 0, this.docHeight);
    if (right <= x || bottom <= y) return;

    const empty = this.emptyTexture as WebGLTexture;
    const strokeTexture =
      doc.strokeActive && this.strokeTarget
        ? this.strokeTarget.texture
        : empty;

    gl.useProgram(programs.layer);
    gl.uniform2f(programs.layerU.padSize, this.padWidth, this.padHeight);
    gl.viewport(0, 0, this.padWidth, this.padHeight);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(x, y, right - x, bottom - y);
    gl.colorMask(true, true, true, true);

    gl.bindFramebuffer(gl.FRAMEBUFFER, compositeA.fbo);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    let accRead: DocTarget = compositeA;
    let accWrite: DocTarget = compositeB;
    const layers = doc.layers;
    const activeId = doc.activeLayerId;
    const floating = doc.floatingSelection;
    const docStrokeActive = doc.strokeActive;
    const strokeErases = doc.strokeErases;
    const strokeOpacity = clamp01(doc.strokeOpacity);

    let index = 0;
    while (index < layers.length) {
      let end = index + 1;
      while (end < layers.length && layers[end].clipped) end++;

      const base = layers[index];
      if (base.visible) {
        const baseGpu = this.layerGpus.get(base.id);
        if (!baseGpu) {
          index = end;
          continue;
        }
        const baseTarget = baseGpu.target;
        const baseHasStroke =
          docStrokeActive && base.id === activeId;
        const baseFloating =
          floating !== null && floating.layerId === base.id
            ? floating
            : null;
        const baseStroke = this.layerStrokeParams(base, activeId);

        if (end === index + 1) {
          // Solo layer: combine the layer, live stroke, and floating pixels
          // directly into the accumulation target in one pass.
          this.configureLayerPass(
            accWrite,
            accRead.texture,
            true,
            baseTarget.texture,
            baseHasStroke ? strokeTexture : null,
            baseStroke.op,
            baseHasStroke ? baseStroke.opacity : 0,
            false,
            null,
            baseFloating,
            base.opacity,
            BLEND_INDEX[base.blend],
          );
          const swap = accRead;
          accRead = accWrite;
          accWrite = swap;
        } else {
          if (!this.ensureScratch()) {
            index = end;
            continue;
          }
          const stageA = this.scratchA as DocTarget;
          const stageB = this.scratchB as DocTarget;

          // Group base into scratch A without opacity/blend yet.
          this.configureLayerPass(
            stageA,
            null,
            false,
            baseTarget.texture,
            baseHasStroke ? strokeTexture : null,
            baseStroke.op,
            baseHasStroke ? baseStroke.opacity : 0,
            false,
            null,
            baseFloating,
            1,
            0,
          );
          let groupRead = stageA;
          let groupWrite = stageB;

          for (let i = index + 1; i < end; i++) {
            const layer = layers[i];
            if (!layer.visible) continue;
            const layerGpu = this.layerGpus.get(layer.id);
            if (!layerGpu) continue;

            const layerHasStroke =
              docStrokeActive && layer.id === activeId;
            const layerStroke = this.layerStrokeParams(layer, activeId);
            const eraseByBase =
              baseHasStroke && strokeErases;
            const needsStroke = layerHasStroke || eraseByBase;
            const layerFloating =
              floating !== null && floating.layerId === layer.id
                ? floating
                : null;

            this.configureLayerPass(
              groupWrite,
              groupRead.texture,
              true,
              layerGpu.target.texture,
              needsStroke ? strokeTexture : null,
              layerHasStroke ? layerStroke.op : 0,
              needsStroke ? strokeOpacity : 0,
              eraseByBase,
              baseTarget.texture,
              layerFloating,
              layer.opacity,
              BLEND_INDEX[layer.blend],
            );
            const swap = groupRead;
            groupRead = groupWrite;
            groupWrite = swap;
          }

          // Blend the finished group over the accumulated lower stack.
          this.configureLayerPass(
            accWrite,
            accRead.texture,
            true,
            groupRead.texture,
            null,
            0,
            0,
            false,
            null,
            null,
            base.opacity,
            BLEND_INDEX[base.blend],
          );
          const swap = accRead;
          accRead = accWrite;
          accWrite = swap;
        }
      }
      index = end;
    }

    this.finalComposite = accRead;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindVertexArray(null);
  }

  // ------------------------------------------------------------ screen draw

  private readonly frame = () => {
    this.frameId = null;
    if (!this.dirty) return;
    this.dirty = false;
    this.draw();
  };

  private draw(): void {
    if (this.contextLost || this.screenWidth <= 0 || this.screenHeight <= 0) {
      return;
    }
    const programs = this.programs;
    if (!programs) return;

    const perfStart = perf.enabled ? performance.now() : 0;
    this.compositeIfNeeded();
    const drawStart = perf.enabled ? performance.now() : 0;

    const context = this.gl;
    const dpr = this.devicePixelRatio;
    const m = this.viewport.matrix;

    // On Apple mobile WebKit the drawing buffer is created with
    // preserveDrawingBuffer: true, so partial dirty-rect screen repaints are
    // safe and avoid redrawing the whole viewport (plus the shadow shader)
    // on every stroke frame. Other WebGL contexts keep the full-screen redraw
    // from the cached composite.
    const canPartial =
      this.partialScreen &&
      this.finalComposite !== null &&
      this.screenFrameValid &&
      !this.compositeFullDirty &&
      this.docDirtyValid &&
      this.frameA === m.a &&
      this.frameB === m.b &&
      this.frameC === m.c &&
      this.frameD === m.d &&
      this.frameE === m.e &&
      this.frameF === m.f &&
      this.frameDpr === dpr &&
      this.frameScreenWidth === this.screenWidth &&
      this.frameScreenHeight === this.screenHeight &&
      this.frameDocWidth === this.docWidth &&
      this.frameDocHeight === this.docHeight &&
      this.canvas.width > 0 &&
      this.canvas.height > 0;

    if (canPartial) {
      this.drawPartialScreen(context);
    } else {
      this.drawFullScreen(context);
    }
    const drawEnd = perf.enabled ? performance.now() : 0;

    this.docDirtyValid = false;
    this.compositeFullDirty = false;

    this.drawOverlays();
    this.syncAntsTimer();

    this.screenFrameValid = true;
    this.frameA = m.a;
    this.frameB = m.b;
    this.frameC = m.c;
    this.frameD = m.d;
    this.frameE = m.e;
    this.frameF = m.f;
    this.frameDpr = dpr;
    this.frameScreenWidth = this.screenWidth;
    this.frameScreenHeight = this.screenHeight;
    this.frameDocWidth = this.docWidth;
    this.frameDocHeight = this.docHeight;

    if (perf.enabled) {
      perf.recordFrame(
        canPartial,
        perfStart,
        drawStart,
        drawEnd,
        performance.now(),
      );
    }
  }

  private drawFullScreen(gl: WebGL2RenderingContext): void {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.colorMask(true, true, true, true);
    gl.clearColor(BACKGROUND_R, BACKGROUND_G, BACKGROUND_B, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    this.drawShadow(gl, true);
    gl.disable(gl.SCISSOR_TEST);
    this.drawCompositeQuad(gl);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
  }

  private drawPartialScreen(gl: WebGL2RenderingContext): void {
    const m = this.viewport.matrix;
    const left = Math.max(0, Math.floor(this.docDirtyMinX) - 1);
    const top = Math.max(0, Math.floor(this.docDirtyMinY) - 1);
    const right = Math.min(
      this.docWidth,
      Math.ceil(this.docDirtyMaxX) + 1,
    );
    const bottom = Math.min(
      this.docHeight,
      Math.ceil(this.docDirtyMaxY) + 1,
    );
    if (right <= left || bottom <= top) return;

    const x0 = m.a * left + m.c * top + m.e;
    const y0 = m.b * left + m.d * top + m.f;
    const x1 = m.a * right + m.c * top + m.e;
    const y1 = m.b * right + m.d * top + m.f;
    const x2 = m.a * right + m.c * bottom + m.e;
    const y2 = m.b * right + m.d * bottom + m.f;
    const x3 = m.a * left + m.c * bottom + m.e;
    const y3 = m.b * left + m.d * bottom + m.f;
    const pad = 2;
    const minScreenX = Math.min(x0, x1, x2, x3) - pad;
    const minScreenY = Math.min(y0, y1, y2, y3) - pad;
    const maxScreenX = Math.max(x0, x1, x2, x3) + pad;
    const maxScreenY = Math.max(y0, y1, y2, y3) + pad;
    const scaleX = this.canvas.width / this.screenWidth;
    const scaleY = this.canvas.height / this.screenHeight;
    const minX = Math.max(0, Math.floor(minScreenX * scaleX));
    const minY = Math.max(0, Math.floor(minScreenY * scaleY));
    const maxX = Math.min(
      this.canvas.width,
      Math.ceil(maxScreenX * scaleX),
    );
    const maxY = Math.min(
      this.canvas.height,
      Math.ceil(maxScreenY * scaleY),
    );
    if (maxX <= minX || maxY <= minY) return;

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(minX, this.canvas.height - maxY, maxX - minX, maxY - minY);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.colorMask(true, true, true, true);
    gl.clearColor(BACKGROUND_R, BACKGROUND_G, BACKGROUND_B, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    this.drawShadow(gl, false);
    this.drawCompositeQuad(gl);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
  }

  private setDocToClipUniform(gl: WebGL2RenderingContext): void {
    const m = this.viewport.matrix;
    const sw = this.screenWidth;
    const sh = this.screenHeight;
    const out = this.docToClip;
    out[0] = (2 * m.a) / sw;
    out[1] = (-2 * m.b) / sh;
    out[2] = 0;
    out[3] = (2 * m.c) / sw;
    out[4] = (-2 * m.d) / sh;
    out[5] = 0;
    out[6] = (2 * m.e) / sw - 1;
    out[7] = 1 - (2 * m.f) / sh;
    out[8] = 1;
  }

  private drawCompositeQuad(gl: WebGL2RenderingContext): void {
    const programs = this.programs;
    const composite = this.finalComposite;
    if (!programs || !composite) return;
    const u = programs.presentU;

    this.setDocToClipUniform(gl);
    gl.useProgram(programs.present);
    this.bindTex(0, composite.texture);
    gl.uniformMatrix3fv(u.docToClip, false, this.docToClip);
    gl.uniform1i(
      u.pixelated,
      this.viewport.zoom > PIXELATED_ZOOM ? 1 : 0,
    );
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  }

  private drawShadow(gl: WebGL2RenderingContext, full: boolean): void {
    const programs = this.programs;
    if (!programs) return;
    const m = this.viewport.matrix;
    const det = m.a * m.d - m.b * m.c;
    if (Math.abs(det) < 1e-12) return;
    const invDet = 1 / det;
    const mat = this.screenToDoc;
    mat[0] = m.d * invDet;
    mat[1] = -m.b * invDet;
    mat[2] = 0;
    mat[3] = -m.c * invDet;
    mat[4] = m.a * invDet;
    mat[5] = 0;
    mat[6] = (-m.d * m.e + m.c * m.f) * invDet;
    mat[7] = (m.b * m.e - m.a * m.f) * invDet;
    mat[8] = 1;

    const offset = this.shadowOffsetDoc;
    offset[0] = -m.c * invDet * SHADOW_OFFSET_Y_CSS;
    offset[1] = m.a * invDet * SHADOW_OFFSET_Y_CSS;

    if (full) {
      const scaleX = this.canvas.width / this.screenWidth;
      const scaleY = this.canvas.height / this.screenHeight;
      const xs: number[] = [];
      for (let i = 0; i < 4; i++) {
        const docX = i === 1 || i === 2 ? this.docWidth : 0;
        const docY = i >= 2 ? this.docHeight : 0;
        const sx = m.a * docX + m.c * docY + m.e;
        const sy = m.b * docX + m.d * docY + m.f;
        xs.push(sx * scaleX);
        xs.push(sy * scaleY);
      }
      const padX = SHADOW_PAD_CSS * scaleX;
      const padY = SHADOW_PAD_CSS * scaleY;
      const minX = Math.max(
        0,
        Math.floor(Math.min(xs[0], xs[2], xs[4], xs[6]) - padX),
      );
      const minY = Math.max(
        0,
        Math.floor(Math.min(xs[1], xs[3], xs[5], xs[7]) - padY),
      );
      const maxX = Math.min(
        this.canvas.width,
        Math.ceil(Math.max(xs[0], xs[2], xs[4], xs[6]) + padX),
      );
      const maxY = Math.min(
        this.canvas.height,
        Math.ceil(Math.max(xs[1], xs[3], xs[5], xs[7]) + padY),
      );
      if (maxX <= minX || maxY <= minY) {
        gl.disable(gl.SCISSOR_TEST);
        return;
      }
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(
        minX,
        this.canvas.height - maxY,
        maxX - minX,
        maxY - minY,
      );
    }

    const u = programs.shadowU;
    gl.useProgram(programs.shadow);
    gl.uniform2f(
      u.canvasSize,
      this.canvas.width,
      this.canvas.height,
    );
    gl.uniform2f(u.screenSize, this.screenWidth, this.screenHeight);
    gl.uniformMatrix3fv(u.screenToDoc, false, mat);
    gl.uniform2f(u.docSize, this.docWidth, this.docHeight);
    gl.uniform2f(u.shadowOffsetDoc, offset[0], offset[1]);
    gl.uniform1f(u.zoom, this.viewport.zoom);
    gl.uniform1f(u.blurCss, SHADOW_BLUR_CSS);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);

    if (full) gl.disable(gl.SCISSOR_TEST);
  }

  // --------------------------------------------------------------- overlays

  private drawOverlays(): void {
    const doc = this.document;
    const builder = this.builder;
    builder.reset();

    this.appendSelectionPreview(builder, doc);
    this.appendSelectionAnts(builder, doc);
    this.appendTransformHandles(builder, doc);

    if (builder.count === 0) return;
    const gl = this.gl;
    const programs = this.programs;
    if (!programs || !this.overlayVao || !this.overlayBuffer) return;

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(programs.overlay);
    gl.uniform2f(
      programs.overlayU.viewport,
      this.screenWidth,
      this.screenHeight,
    );

    gl.bindVertexArray(this.overlayVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.overlayBuffer);
    const neededBytes = builder.count * 4;
    if (neededBytes > this.overlayBufferBytes) {
      this.overlayBufferBytes = builder.data.byteLength;
      gl.bufferData(
        gl.ARRAY_BUFFER,
        this.overlayBufferBytes,
        gl.DYNAMIC_DRAW,
      );
    }
    gl.bufferSubData(
      gl.ARRAY_BUFFER,
      0,
      builder.data,
      0,
      builder.count,
    );
    gl.drawArrays(gl.TRIANGLES, 0, builder.count / 6);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
  }

  private appendSelectionPreview(
    builder: OverlayBuilder,
    doc: Document,
  ): void {
    const preview = doc.selectionPreview;
    if (!preview) return;
    const m = this.viewport.matrix;
    let points: Float32Array<ArrayBufferLike> = this.previewScratch;
    let pointCount = 0;
    let closed = true;

    if (preview.shape === "rect") {
      const left = Math.min(preview.startDocX, preview.currentDocX);
      const top = Math.min(preview.startDocY, preview.currentDocY);
      const right = Math.max(preview.startDocX, preview.currentDocX);
      const bottom = Math.max(preview.startDocY, preview.currentDocY);
      points[0] = left;
      points[1] = top;
      points[2] = right;
      points[3] = top;
      points[4] = right;
      points[5] = bottom;
      points[6] = left;
      points[7] = bottom;
      pointCount = 4;
      closed = true;
    } else if (preview.shape === "ellipse") {
      const centerX = (preview.startDocX + preview.currentDocX) * 0.5;
      const centerY = (preview.startDocY + preview.currentDocY) * 0.5;
      const radiusX = Math.abs(preview.currentDocX - preview.startDocX) * 0.5;
      const radiusY = Math.abs(preview.currentDocY - preview.startDocY) * 0.5;
      const segs = PREVIEW_ELLIPSE_SEGMENTS;
      for (let i = 0; i < segs; i++) {
        const angle = (i / segs) * Math.PI * 2;
        points[i * 2] = centerX + Math.cos(angle) * radiusX;
        points[i * 2 + 1] = centerY + Math.sin(angle) * radiusY;
      }
      pointCount = segs;
      closed = true;
    } else {
      if (preview.pointCount < 2) return;
      points = preview.points;
      pointCount = preview.pointCount;
      closed = false;
    }

    builder.polylineSolidDoc(
      points,
      pointCount,
      m,
      1,
      0,
      0,
      0,
      0.75,
      closed,
    );
    builder.polylineDashedDoc(
      points,
      pointCount,
      m,
      1,
      1,
      1,
      1,
      0.95,
      closed,
      ANTS_DASH_LENGTH,
      ANTS_DASH_LENGTH,
      0,
    );
  }

  private appendSelectionAnts(
    builder: OverlayBuilder,
    doc: Document,
  ): void {
    const selection = doc.selection;
    if (selection.isEmpty()) return;
    if (doc.floatingSelection !== null) return;
    const loops = this.ensureAntsLoops();
    if (loops.length === 0) return;

    const matrix = this.viewport.matrix;
    const left = -ANTS_CULL_PADDING;
    const top = -ANTS_CULL_PADDING;
    const right = this.screenWidth + ANTS_CULL_PADDING;
    const bottom = this.screenHeight + ANTS_CULL_PADDING;

    // Solid black underlay across visible loops.
    for (let l = 0; l < loops.length; l++) {
      const loop = loops[l];
      const x0 = matrix.a * loop.minDocX + matrix.c * loop.minDocY + matrix.e;
      const y0 = matrix.b * loop.minDocX + matrix.d * loop.minDocY + matrix.f;
      const x1 = matrix.a * loop.maxDocX + matrix.c * loop.minDocY + matrix.e;
      const y1 = matrix.b * loop.maxDocX + matrix.d * loop.minDocY + matrix.f;
      const x2 = matrix.a * loop.maxDocX + matrix.c * loop.maxDocY + matrix.e;
      const y2 = matrix.b * loop.maxDocX + matrix.d * loop.maxDocY + matrix.f;
      const x3 = matrix.a * loop.minDocX + matrix.c * loop.maxDocY + matrix.e;
      const y3 = matrix.b * loop.minDocX + matrix.d * loop.maxDocY + matrix.f;
      const minX = Math.min(x0, x1, x2, x3);
      const maxX = Math.max(x0, x1, x2, x3);
      const minY = Math.min(y0, y1, y2, y3);
      const maxY = Math.max(y0, y1, y2, y3);
      if (maxX < left || minX > right || maxY < top || minY > bottom) {
        continue;
      }
      const points = loop.points;
      if (points.length < 4) continue;
      builder.polylineSolidDoc(
        points,
        points.length / 2,
        matrix,
        1,
        0,
        0,
        0,
        0.9,
        false,
      );
    }

    // Marching white dashes on top.
    const dashOffset = this.antsOffset;
    for (let l = 0; l < loops.length; l++) {
      const loop = loops[l];
      const x0 = matrix.a * loop.minDocX + matrix.c * loop.minDocY + matrix.e;
      const y0 = matrix.b * loop.minDocX + matrix.d * loop.minDocY + matrix.f;
      const x1 = matrix.a * loop.maxDocX + matrix.c * loop.minDocY + matrix.e;
      const y1 = matrix.b * loop.maxDocX + matrix.d * loop.minDocY + matrix.f;
      const x2 = matrix.a * loop.maxDocX + matrix.c * loop.maxDocY + matrix.e;
      const y2 = matrix.b * loop.maxDocX + matrix.d * loop.maxDocY + matrix.f;
      const x3 = matrix.a * loop.minDocX + matrix.c * loop.maxDocY + matrix.e;
      const y3 = matrix.b * loop.minDocX + matrix.d * loop.maxDocY + matrix.f;
      const minX = Math.min(x0, x1, x2, x3);
      const maxX = Math.max(x0, x1, x2, x3);
      const minY = Math.min(y0, y1, y2, y3);
      const maxY = Math.max(y0, y1, y2, y3);
      if (maxX < left || minX > right || maxY < top || minY > bottom) {
        continue;
      }
      const points = loop.points;
      if (points.length < 4) continue;
      builder.polylineDashedDoc(
        points,
        points.length / 2,
        matrix,
        1,
        1,
        1,
        1,
        0.95,
        false,
        ANTS_DASH_LENGTH,
        ANTS_DASH_LENGTH,
        dashOffset,
      );
    }
  }

  private appendTransformHandles(
    builder: OverlayBuilder,
    doc: Document,
  ): void {
    const floating = doc.floatingSelection;
    if (!floating) return;
    floating.frame.update(floating, this.viewport);
    const frame = floating.frame;
    const corners = frame.corners;
    const handles = frame.handles;

    // Oriented bounding box double stroke.
    const edges = [0, 1, 2, 3, 0];
    const drawBox = (
      width: number,
      r: number,
      g: number,
      b: number,
      a: number,
    ) => {
      for (let i = 0; i < 4; i++) {
        const a0 = edges[i] * 2;
        const a1 = edges[i + 1] * 2;
        builder.line(
          corners[a0],
          corners[a0 + 1],
          corners[a1],
          corners[a1 + 1],
          width,
          r,
          g,
          b,
          a,
        );
      }
    };
    drawBox(2, 0, 0, 0, 0.65);
    drawBox(1, 1, 1, 1, 0.95);

    const half = 7;
    const size = 14;
    for (let i = 0; i < 8; i++) {
      const x = handles[i * 2];
      const y = handles[i * 2 + 1];
      builder.rectFill(
        x - half,
        y - half,
        x + size - half,
        y + size - half,
        1,
        1,
        1,
        0.95,
      );
      builder.rectStroke(
        x - half,
        y - half,
        x + size - half,
        y + size - half,
        1,
        25 / 255,
        25 / 255,
        25 / 255,
        0.9,
      );
    }

    builder.line(
      frame.topMidX,
      frame.topMidY,
      frame.rotateX,
      frame.rotateY,
      1,
      1,
      1,
      1,
      0.95,
    );
    builder.circleFill(
      frame.rotateX,
      frame.rotateY,
      6,
      20,
      1,
      1,
      1,
      0.95,
    );
    builder.circleStroke(
      frame.rotateX,
      frame.rotateY,
      6,
      1,
      20,
      25 / 255,
      25 / 255,
      25 / 255,
      0.9,
    );

    builder.circleFill(
      frame.centerX,
      frame.centerY,
      3.5,
      16,
      20 / 255,
      20 / 255,
      20 / 255,
      0.9,
    );
    builder.circleStroke(
      frame.centerX,
      frame.centerY,
      3.5,
      1,
      16,
      1,
      1,
      1,
      0.95,
    );
  }

  private ensureAntsLoops(): AntsLoop[] {
    const selection = this.document.selection;
    if (this.antsVersion === selection.version) return this.antsLoops;
    this.antsVersion = selection.version;
    this.antsLoops = buildAntsLoops(selection.getOutline());
    return this.antsLoops;
  }

  private syncAntsTimer(): void {
    if (typeof window === "undefined") return;
    const visible =
      typeof globalThis.document === "undefined" ||
      globalThis.document.visibilityState === "visible";
    const shouldRun =
      visible &&
      !this.contextLost &&
      !this.document.selection.isEmpty() &&
      this.document.floatingSelection === null;

    if (shouldRun) {
      if (this.antsTimer === null) {
        this.antsTimer = window.setInterval(
          this.antsTick,
          ANTS_TICK_MS,
        );
      }
      return;
    }
    this.stopAntsTimer();
  }

  private stopAntsTimer(): void {
    if (this.antsTimer === null) return;
    window.clearInterval(this.antsTimer);
    this.antsTimer = null;
  }

  private readonly antsTick = () => {
    if (
      typeof globalThis.document !== "undefined" &&
      globalThis.document.visibilityState !== "visible"
    ) {
      return;
    }
    this.antsOffset = (this.antsOffset + 1) % ANTS_OFFSET_CYCLE;
    this.markDirty();
  };

  // ------------------------------------------------------- thumbnails / CPU

  private readonly provideThumbnailCanvas = (
    maxSize: number,
  ): OffscreenCanvas | null => {
    if (this.contextLost) return null;
    this.compositeIfNeeded();
    const composite = this.finalComposite;
    const programs = this.programs;
    if (!composite || !programs) return null;

    const scale = Math.min(
      1,
      maxSize / Math.max(this.docWidth, this.docHeight),
    );
    const width = Math.max(1, Math.round(this.docWidth * scale));
    const height = Math.max(1, Math.round(this.docHeight * scale));

    const gl = this.gl;
    if (
      !this.thumbnailTarget ||
      this.thumbnailWidth !== width ||
      this.thumbnailHeight !== height
    ) {
      this.releaseTarget(this.thumbnailTarget);
      this.thumbnailTarget = this.createTarget(width, height);
      this.thumbnailWidth = width;
      this.thumbnailHeight = height;
      this.thumbnailImage = null;
    }
    if (!this.thumbnailCanvas) {
      this.thumbnailCanvas = new OffscreenCanvas(width, height);
      this.thumbnailContext = this.thumbnailCanvas.getContext("2d");
      if (!this.thumbnailContext) return null;
    } else if (
      this.thumbnailCanvas.width !== width ||
      this.thumbnailCanvas.height !== height
    ) {
      this.thumbnailCanvas.width = width;
      this.thumbnailCanvas.height = height;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.thumbnailTarget.fbo);
    gl.viewport(0, 0, width, height);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.colorMask(true, true, true, true);
    gl.useProgram(programs.thumbnail);
    this.bindTex(0, composite.texture);
    gl.uniform2f(programs.thumbnailU.targetSize, width, height);
    gl.uniform2f(programs.thumbnailU.docSize, this.docWidth, this.docHeight);
    gl.uniform2f(programs.thumbnailU.padSize, this.padWidth, this.padHeight);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);

    const needed = width * height * 4;
    if (this.thumbnailReadBuffer.length < needed) {
      this.thumbnailReadBuffer = new Uint8Array(needed);
    }
    gl.readPixels(
      0,
      0,
      width,
      height,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      this.thumbnailReadBuffer,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    if (
      !this.thumbnailImage ||
      this.thumbnailImage.width !== width ||
      this.thumbnailImage.height !== height
    ) {
      this.thumbnailImage = new ImageData(width, height);
    }
    const src = this.thumbnailReadBuffer;
    const dst = this.thumbnailImage.data;
    for (let i = 0; i < needed; i += 4) {
      const alpha = src[i + 3];
      if (alpha === 0) {
        dst[i] = 0;
        dst[i + 1] = 0;
        dst[i + 2] = 0;
        dst[i + 3] = 0;
      } else {
        const factor = 255 / alpha;
        dst[i] = Math.min(255, Math.round(src[i] * factor));
        dst[i + 1] = Math.min(255, Math.round(src[i + 1] * factor));
        dst[i + 2] = Math.min(255, Math.round(src[i + 2] * factor));
        dst[i + 3] = alpha;
      }
    }
    const ctx = this.thumbnailContext;
    if (!ctx) return null;
    ctx.putImageData(this.thumbnailImage, 0, 0);
    return this.thumbnailCanvas;
  };
}
