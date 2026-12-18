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
  | {
      type: "tile-ack";
      layerId: string;
      tx: number;
      ty: number;
      version: number;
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
