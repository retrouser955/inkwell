/**
 * Realtime collaboration protocol types shared by the browser client.
 * The room service (server/rooms/index.mjs) mirrors these JSON messages.
 */

import type { LayerProperties } from "$lib/engine/document";

export type CollabRole = "owner" | "editor" | "viewer";

export interface CollabUser {
  id: string;
  name: string;
  username: string;
  avatarURL: string;
}

export interface CursorPosition {
  docX: number;
  docY: number;
}

export interface PresenceUser {
  connectionId: string;
  userId: string;
  name: string;
  username: string;
  avatarURL: string;
  role: CollabRole;
  activeLayerId: string | null;
  cursor: CursorPosition | null;
}

export interface LayerLock {
  layerId: string;
  connectionId: string;
  userId: string;
  userName: string;
}

export type LayerChanges = LayerProperties;

export interface LayerMetaEntry {
  layerId: string;
  changes: LayerChanges;
}

export interface ProjectUpdatedInfo {
  connectionId: string;
  userId: string;
  name: string;
  at: number;
}

export interface TileEntry {
  layerId: string;
  tx: number;
  ty: number;
  version: number;
  /** Base64-encoded PNG of the tile (at most 128x128). */
  data: string;
  /** Raw PNG bytes when the tile arrived in a binary batch frame. */
  bytes?: Uint8Array;
}

/** Client-sent tile payload before the room assigns a version. */
export interface TilePayload {
  layerId: string;
  tx: number;
  ty: number;
  /** Base64-encoded PNG of the tile (at most 128x128). */
  data: string;
}

/** Binary tile upload entry; bytes are the raw PNG payload. */
export interface TileBinaryPayload {
  layerId: string;
  tx: number;
  ty: number;
  bytes: Uint8Array;
}

const BINARY_HEADER_MAX_BYTES = 65536;
const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

/**
 * Encodes a batch of tiles as one binary WebSocket frame:
 * [u32 little-endian header length][UTF-8 JSON header][raw PNG bytes...].
 */
export function encodeTileBatch(tiles: TileBinaryPayload[]): ArrayBuffer {
  const header = {
    type: "tiles",
    tiles: tiles.map((tile) => ({
      layerId: tile.layerId,
      tx: tile.tx,
      ty: tile.ty,
      length: tile.bytes.byteLength,
    })),
  };
  const headerBytes = textEncoder.encode(JSON.stringify(header));
  let total = 4 + headerBytes.byteLength;
  for (const tile of tiles) total += tile.bytes.byteLength;

  const buffer = new ArrayBuffer(total);
  const view = new DataView(buffer);
  const output = new Uint8Array(buffer);
  view.setUint32(0, headerBytes.byteLength, true);
  output.set(headerBytes, 4);
  let offset = 4 + headerBytes.byteLength;
  for (const tile of tiles) {
    output.set(tile.bytes, offset);
    offset += tile.bytes.byteLength;
  }
  return buffer;
}

/** Decodes a binary tile batch frame into tile entries with raw PNG bytes. */
export function decodeTileBatch(buffer: ArrayBuffer): TileEntry[] {
  if (buffer.byteLength < 4) return [];
  const view = new DataView(buffer);
  const headerLength = view.getUint32(0, true);
  if (
    headerLength === 0 ||
    headerLength > BINARY_HEADER_MAX_BYTES ||
    4 + headerLength > buffer.byteLength
  ) {
    return [];
  }

  let header: unknown;
  try {
    header = JSON.parse(
      textDecoder.decode(new Uint8Array(buffer, 4, headerLength)),
    );
  } catch {
    return [];
  }
  const record = asRecord(header);
  const list = record && Array.isArray(record.tiles) ? record.tiles : null;
  if (!record || record.type !== "tiles" || !list) return [];

  const all = new Uint8Array(buffer);
  let offset = 4 + headerLength;
  const tiles: TileEntry[] = [];
  for (const raw of list) {
    const entry = asRecord(raw);
    if (!entry) break;
    const layerId = readString(entry.layerId);
    const tx = entry.tx;
    const ty = entry.ty;
    const version = entry.version;
    const length = entry.length;
    if (
      !layerId ||
      typeof tx !== "number" ||
      !Number.isInteger(tx) ||
      tx < 0 ||
      typeof ty !== "number" ||
      !Number.isInteger(ty) ||
      ty < 0 ||
      typeof version !== "number" ||
      !Number.isFinite(version) ||
      version < 0 ||
      typeof length !== "number" ||
      !Number.isInteger(length) ||
      length <= 0 ||
      offset + length > buffer.byteLength
    ) {
      break;
    }
    const bytes = all.slice(offset, offset + length);
    offset += length;
    tiles.push({ layerId, tx, ty, version, data: "", bytes });
  }
  return tiles;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export interface StrokePreviewInput {
  layerId: string | null;
  docX: number;
  docY: number;
  color: string;
  size: number;
  erasing: boolean;
  active: boolean;
}

export interface RemoteStrokePreview {
  layerId: string | null;
  connectionId: string;
  userId: string;
  name: string;
  color: string;
  size: number;
  erasing: boolean;
  points: CursorPosition[];
}

export type ClientMessage =
  | { type: "hello"; projectId: string; token: string }
  | { type: "cursor"; docX: number | null; docY: number | null }
  | { type: "active-layer"; layerId: string | null }
  | { type: "lock-request"; layerId: string }
  | { type: "lock-release"; layerId?: string }
  | { type: "layer-meta"; layerId: string; changes: LayerChanges }
  | { type: "tile"; layerId: string; tx: number; ty: number; data: string }
  | { type: "tiles"; tiles: TilePayload[] }
  | ({
      type: "preview";
    } & StrokePreviewInput)
  | { type: "project-updated" };

export type ServerMessage =
  | {
      type: "welcome";
      connectionId: string;
      projectId: string;
      epoch?: string;
      role: CollabRole;
      users: PresenceUser[];
      locks: LayerLock[];
      layerMeta: LayerMetaEntry[];
      tiles: TileEntry[];
    }
  | { type: "presence"; users: PresenceUser[] }
  | { type: "locks"; locks: LayerLock[] }
  | {
      type: "cursor";
      connectionId: string;
      userId: string;
      docX: number | null;
      docY: number | null;
    }
  | {
      type: "lock-denied";
      layerId: string;
      holder?: LayerLock;
      reason?: string;
    }
  | { type: "layer-meta"; layerId: string; changes: LayerChanges }
  | { type: "tile" } & TileEntry
  | { type: "tiles"; tiles: TileEntry[] }
  | {
      type: "tile-ack";
      layerId: string;
      tx: number;
      ty: number;
      version: number;
    }
  | {
      type: "tile-acks";
      acks: Array<{
        layerId: string;
        tx: number;
        ty: number;
        version: number;
      }>;
    }
  | ({
      type: "preview";
      connectionId: string;
      userId: string;
      name: string;
    } & StrokePreviewInput)
  | ({ type: "project-updated" } & ProjectUpdatedInfo)
  | { type: "error"; code?: string; message: string };

const DEFAULT_ROOMS_URL = "ws://127.0.0.1:8091/ws";

export function collabRoomsUrl(): string {
  const env = import.meta.env as Record<string, unknown>;
  const configured = env.VITE_ROOMS_URL;
  if (typeof configured === "string") {
    const trimmed = configured.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return DEFAULT_ROOMS_URL;
}

const PRESENCE_COLORS = [
  "#79a9ff",
  "#ffb86b",
  "#7fe0a6",
  "#ff8fb1",
  "#c79bff",
  "#6fd6e8",
  "#ffd166",
];

export function presenceColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return PRESENCE_COLORS[Math.abs(hash) % PRESENCE_COLORS.length];
}
