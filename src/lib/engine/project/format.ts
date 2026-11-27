import { MAX_LAYERS } from "../document";
import { BLEND_MODES } from "../layer";
import type { BlendMode } from "../layer";

/** Current on-disk format. Loaders reject anything newer. */
export const MANIFEST_VERSION = 1;
export const MANIFEST_APP = "inkwell";
export const MANIFEST_FILE = "manifest.json";
export const THUMBNAIL_FILE = "thumbnail.png";

export const MIN_DOC_SIZE = 64;
export const MAX_DOC_SIZE = 8192;

export interface ManifestLayer {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  alphaLock: boolean;
  /** 0..1 */
  opacity: number;
  blend: BlendMode;
  clipped: boolean;
  /** Path inside the zip, always `layers/<id>.png`. */
  file: string;
}

export interface Manifest {
  version: typeof MANIFEST_VERSION;
  app: typeof MANIFEST_APP;
  id: string;
  name: string;
  width: number;
  height: number;
  /** ISO date string. */
  createdAt: string;
  /** ISO date string. */
  modifiedAt: string;
  activeLayerId: string;
  /** Bottom-to-top order, matching Document.layers. */
  layers: ManifestLayer[];
}

export function layerFilePath(layerId: string): string {
  return `layers/${layerId}.png`;
}

/**
 * Validates an unknown decoded manifest and returns a clean copy containing
 * only known fields. Every failure throws an Error that can be shown to a user.
 */
export function validateManifest(input: unknown): Manifest {
  const record = requireRecord(input, "manifest");

  const version = record.version;
  if (typeof version !== "number" || !Number.isFinite(version)) {
    throw new Error("Invalid project file: manifest version is missing.");
  }
  if (version > MANIFEST_VERSION) {
    throw new Error(
      `This project was saved by a newer version of Inkwell ` +
        `(format ${version}; this build supports ${MANIFEST_VERSION}).`,
    );
  }
  if (version !== MANIFEST_VERSION) {
    throw new Error(`Unsupported project format version ${version}.`);
  }

  const app = record.app;
  if (app !== MANIFEST_APP) {
    throw new Error("This file is not an Inkwell project.");
  }

  const id = requireString(record.id, "manifest id");
  if (id.length === 0) {
    throw new Error("Invalid project file: manifest id is empty.");
  }

  const name = requireString(record.name, "project name");
  const width = requireInteger(record.width, "document width");
  const height = requireInteger(record.height, "document height");
  checkDocumentSize(width, "width");
  checkDocumentSize(height, "height");

  const createdAt = requireDateString(record.createdAt, "createdAt");
  const modifiedAt = requireDateString(record.modifiedAt, "modifiedAt");

  const rawLayers = record.layers;
  if (!Array.isArray(rawLayers)) {
    throw new Error("Invalid project file: layers must be a list.");
  }
  if (rawLayers.length === 0) {
    throw new Error("Invalid project file: it contains no layers.");
  }
  if (rawLayers.length > MAX_LAYERS) {
    throw new Error(
      `Invalid project file: ${rawLayers.length} layers, but the ` +
        `maximum is ${MAX_LAYERS}.`,
    );
  }

  const layers: ManifestLayer[] = [];
  const ids = new Set<string>();

  for (let index = 0; index < rawLayers.length; index++) {
    const layer = validateLayer(rawLayers[index], index);
    if (ids.has(layer.id)) {
      throw new Error(
        `Invalid project file: duplicate layer id "${layer.id}".`,
      );
    }
    ids.add(layer.id);
    layers.push(layer);
  }

  const activeLayerId = requireString(
    record.activeLayerId,
    "active layer id",
  );
  if (!ids.has(activeLayerId)) {
    throw new Error(
      `Invalid project file: active layer "${activeLayerId}" does not exist.`,
    );
  }

  return {
    version: MANIFEST_VERSION,
    app: MANIFEST_APP,
    id,
    name,
    width,
    height,
    createdAt,
    modifiedAt,
    activeLayerId,
    layers,
  };
}

function validateLayer(input: unknown, index: number): ManifestLayer {
  const path = `layers[${index}]`;
  const record = requireRecord(input, path);

  const id = requireString(record.id, `${path}.id`);
  if (id.length === 0) {
    throw new Error(`Invalid project file: ${path}.id is empty.`);
  }

  const file = requireString(record.file, `${path}.file`);
  const expectedFile = layerFilePath(id);
  if (file !== expectedFile) {
    throw new Error(
      `Invalid project file: ${path}.file must be "${expectedFile}".`,
    );
  }

  const blend = record.blend;
  if (
    typeof blend !== "string" ||
    !BLEND_MODES.includes(blend as BlendMode)
  ) {
    throw new Error(
      `Invalid project file: ${path}.blend is not a known blend mode.`,
    );
  }

  const opacity = requireNumber(record.opacity, `${path}.opacity`);
  if (opacity < 0 || opacity > 1) {
    throw new Error(
      `Invalid project file: ${path}.opacity must be between 0 and 1.`,
    );
  }

  return {
    id,
    name: requireString(record.name, `${path}.name`),
    visible: requireBoolean(record.visible, `${path}.visible`),
    locked: requireBoolean(record.locked, `${path}.locked`),
    alphaLock: requireBoolean(record.alphaLock, `${path}.alphaLock`),
    opacity,
    blend: blend as BlendMode,
    clipped: requireBoolean(record.clipped, `${path}.clipped`),
    file,
  };
}

function checkDocumentSize(value: number, label: string): void {
  if (value < MIN_DOC_SIZE || value > MAX_DOC_SIZE) {
    throw new Error(
      `Invalid project file: document ${label} must be between ` +
        `${MIN_DOC_SIZE} and ${MAX_DOC_SIZE} pixels.`,
    );
  }
}

function requireRecord(
  value: unknown,
  label: string,
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Invalid project file: ${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string") {
    throw new Error(`Invalid project file: ${label} must be text.`);
  }
  return value;
}

function requireBoolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") {
    throw new Error(`Invalid project file: ${label} must be true or false.`);
  }
  return value;
}

function requireNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Invalid project file: ${label} must be a number.`);
  }
  return value;
}

function requireInteger(value: unknown, label: string): number {
  const number = requireNumber(value, label);
  if (!Number.isInteger(number)) {
    throw new Error(`Invalid project file: ${label} must be a whole number.`);
  }
  return number;
}

function requireDateString(value: unknown, label: string): string {
  const text = requireString(value, label);
  if (Number.isNaN(Date.parse(text))) {
    throw new Error(
      `Invalid project file: ${label} must be an ISO date string.`,
    );
  }
  return text;
}
