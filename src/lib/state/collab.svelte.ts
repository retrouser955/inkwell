import {
  collabRoomsUrl,
  type ClientMessage,
  type CollabRole,
  type CursorPosition,
  type LayerChanges,
  type LayerLock,
  type PresenceUser,
  type ProjectUpdatedInfo,
} from "$lib/collab/protocol";

export type CollabStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting";

const FATAL_CLOSE_CODES = new Set([4000, 4001, 4003]);

const BLEND_MODES = new Set([
  "normal",
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "color-dodge",
  "color-burn",
  "soft-light",
  "hard-light",
  "difference",
]);

/**
 * WebSocket collaboration session for the open cloud project: presence,
 * cursors, active layers, per-layer locks, layer metadata, and save notices.
 */
export class CollabState {
  status = $state<CollabStatus>("disconnected");
  projectId = $state("");
  connectionId = $state("");
  role = $state<CollabRole | null>(null);
  users = $state.raw<PresenceUser[]>([]);
  locks = $state.raw<LayerLock[]>([]);
  error = $state("");

  readonly connected = $derived(this.status === "connected");

  /** Called whenever remote cursors change so overlays can repaint. */
  onCursor: (() => void) | null = null;
  onLayerMeta: ((layerId: string, changes: LayerChanges) => void) | null =
    null;
  onProjectUpdated: ((info: ProjectUpdatedInfo) => void) | null = null;
  onLockDenied: ((message: string) => void) | null = null;

  /** Remote cursors keyed by connection id (self excluded). */
  readonly cursors = new Map<string, CursorPosition>();

  private socket: WebSocket | null = null;
  private intent: {
    projectId: string;
    token: string;
    userId: string;
  } | null = null;
  private generation = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private lastActiveLayer: string | null = null;
  private lastCursorVisible = false;

  connect(projectId: string, token: string, userId: string): void {
    if (!projectId || !token || !userId) {
      this.disconnect();
      return;
    }

    const intent = this.intent;
    if (
      intent &&
      intent.projectId === projectId &&
      intent.token === token &&
      intent.userId === userId &&
      this.status !== "disconnected"
    ) {
      return;
    }

    this.disconnect();
    this.intent = { projectId, token, userId };
    this.projectId = projectId;
    this.error = "";
    this.reconnectAttempts = 0;
    this.openSocket();
  }

  disconnect(): void {
    this.clearReconnect();
    this.generation++;
    this.intent = null;

    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try {
        socket.close(1000, "left");
      } catch {
        // Already closed.
      }
    }

    this.resetSession();
    this.status = "disconnected";
    this.projectId = "";
    this.error = "";
    this.lastActiveLayer = null;
    this.lastCursorVisible = false;
    this.onCursor?.();
  }

  sendCursor(docX: number | null, docY: number | null): void {
    if (this.status !== "connected") return;

    if (docX === null || docY === null) {
      if (!this.lastCursorVisible) return;
      this.lastCursorVisible = false;
      this.send({ type: "cursor", docX: null, docY: null });
      return;
    }

    this.lastCursorVisible = true;
    this.send({ type: "cursor", docX, docY });
  }

  sendActiveLayer(layerId: string | null): void {
    if (this.status !== "connected") return;
    if (this.lastActiveLayer === layerId) return;
    this.lastActiveLayer = layerId;
    this.send({ type: "active-layer", layerId });
  }

  requestLayerLock(layerId: string): void {
    if (this.status !== "connected" || !layerId) return;
    if (this.role === "viewer") return;
    this.send({ type: "lock-request", layerId });
  }

  releaseLayerLock(layerId?: string): void {
    if (this.status !== "connected") return;
    if (layerId) {
      this.send({ type: "lock-release", layerId });
    } else {
      this.send({ type: "lock-release" });
    }
  }

  sendLayerMeta(layerId: string, changes: LayerChanges): void {
    if (this.status !== "connected" || !layerId) return;
    const sanitized = parseLayerChanges(changes);
    if (!sanitized) return;
    this.send({ type: "layer-meta", layerId, changes: sanitized });
  }

  notifyProjectUpdated(): void {
    if (this.status !== "connected") return;
    this.send({ type: "project-updated" });
  }

  lockForLayer(layerId: string): LayerLock | undefined {
    for (const lock of this.locks) {
      if (lock.layerId === layerId) return lock;
    }
    return undefined;
  }

  /** Returns a notice message when another connection owns this layer. */
  lockReason(layerId: string): string | null {
    const lock = this.lockForLayer(layerId);
    if (!lock || lock.connectionId === this.connectionId) return null;
    return `Layer is locked by ${lock.userName}`;
  }

  private openSocket(): void {
    const intent = this.intent;
    if (!intent) return;

    this.clearReconnect();
    const generation = ++this.generation;
    this.status = this.reconnectAttempts > 0 ? "reconnecting" : "connecting";

    let socket: WebSocket;
    try {
      socket = new WebSocket(collabRoomsUrl());
    } catch {
      this.error = "Could not open the collaboration connection.";
      this.scheduleReconnect();
      return;
    }

    this.socket = socket;

    socket.onopen = () => {
      if (generation !== this.generation) return;
      this.send({
        type: "hello",
        projectId: intent.projectId,
        token: intent.token,
      });
    };

    socket.onmessage = (event) => {
      if (generation !== this.generation) return;
      if (typeof event.data !== "string") return;
      this.handleMessage(event.data);
    };

    socket.onerror = () => {
      // The close handler handles cleanup and reconnection.
    };

    socket.onclose = (event) => {
      if (generation !== this.generation) return;
      this.socket = null;

      this.resetSession();
      this.lastActiveLayer = null;
      this.lastCursorVisible = false;
      this.onCursor?.();

      if (!this.intent) {
        this.status = "disconnected";
        return;
      }

      if (FATAL_CLOSE_CODES.has(event.code)) {
        this.status = "disconnected";
        this.intent = null;
        if (!this.error) {
          this.error = event.reason || "Could not join collaboration.";
        }
        return;
      }

      this.status = "reconnecting";
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (!this.intent || this.reconnectTimer !== null) return;
    this.reconnectAttempts++;
    const delay = Math.min(
      10_000,
      500 * 2 ** Math.min(this.reconnectAttempts - 1, 5),
    );
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.intent) this.openSocket();
    }, delay);
  }

  private clearReconnect(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private resetSession(): void {
    this.connectionId = "";
    this.role = null;
    this.users = [];
    this.locks = [];
    this.cursors.clear();
  }

  private handleMessage(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }

    const message = asRecord(parsed);
    const type = readString(message?.type);
    if (!message || !type) return;

    switch (type) {
      case "welcome": {
        const connectionId = readString(message.connectionId);
        const role = readRole(message.role);
        if (!connectionId || !role) return;

        this.connectionId = connectionId;
        this.projectId = readString(message.projectId) || this.projectId;
        this.role = role;
        this.users = parsePresenceList(message.users);
        this.locks = parseLockList(message.locks);
        this.syncCursorsFromUsers();
        this.status = "connected";
        this.reconnectAttempts = 0;
        this.lastActiveLayer = null;
        this.lastCursorVisible = false;
        this.error = "";
        this.onCursor?.();

        const layerMeta = Array.isArray(message.layerMeta)
          ? message.layerMeta
          : [];
        for (const entry of layerMeta) {
          const record = asRecord(entry);
          const layerId = readString(record?.layerId);
          const changes = parseLayerChanges(record?.changes);
          if (layerId && changes) this.onLayerMeta?.(layerId, changes);
        }
        return;
      }

      case "presence": {
        this.users = parsePresenceList(message.users);
        this.syncCursorsFromUsers();
        this.onCursor?.();
        return;
      }

      case "locks": {
        this.locks = parseLockList(message.locks);
        return;
      }

      case "cursor": {
        const connectionId = readString(message.connectionId);
        if (!connectionId || connectionId === this.connectionId) return;

        const docX = message.docX;
        const docY = message.docY;
        if (
          typeof docX === "number" &&
          typeof docY === "number" &&
          Number.isFinite(docX) &&
          Number.isFinite(docY)
        ) {
          this.cursors.set(connectionId, { docX, docY });
        } else {
          this.cursors.delete(connectionId);
        }
        this.onCursor?.();
        return;
      }

      case "lock-denied": {
        const holder = parseLock(message.holder);
        const reason = readString(message.reason);
        this.onLockDenied?.(
          holder
            ? `Layer is locked by ${holder.userName}`
            : reason || "Layer is locked",
        );
        return;
      }

      case "layer-meta": {
        const layerId = readString(message.layerId);
        const changes = parseLayerChanges(message.changes);
        if (layerId && changes) this.onLayerMeta?.(layerId, changes);
        return;
      }

      case "project-updated": {
        const connectionId = readString(message.connectionId);
        const userId = readString(message.userId);
        if (!connectionId || connectionId === this.connectionId) return;
        this.onProjectUpdated?.({
          connectionId,
          userId,
          name: readString(message.name) || "A collaborator",
          at: typeof message.at === "number" ? message.at : Date.now(),
        });
        return;
      }

      case "error": {
        this.error = readString(message.message) || "Collaboration error.";
        return;
      }

      default:
        return;
    }
  }

  private syncCursorsFromUsers(): void {
    this.cursors.clear();
    for (const user of this.users) {
      if (user.connectionId === this.connectionId) continue;
      if (user.cursor) this.cursors.set(user.connectionId, user.cursor);
    }
  }

  private send(message: ClientMessage): void {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(JSON.stringify(message));
    } catch {
      // A close event will reset the session.
    }
  }
}

export const collab = new CollabState();

function parsePresenceList(value: unknown): PresenceUser[] {
  if (!Array.isArray(value)) return [];
  const users: PresenceUser[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    if (!record) continue;
    const connectionId = readString(record.connectionId);
    const userId = readString(record.userId);
    const role = readRole(record.role);
    if (!connectionId || !userId || !role) continue;
    users.push({
      connectionId,
      userId,
      name: readString(record.name) || "Collaborator",
      username: readString(record.username),
      avatarURL: readString(record.avatarURL),
      role,
      activeLayerId: readString(record.activeLayerId) || null,
      cursor: parseCursor(record.cursor),
    });
  }
  return users;
}

function parseLockList(value: unknown): LayerLock[] {
  if (!Array.isArray(value)) return [];
  const locks: LayerLock[] = [];
  for (const entry of value) {
    const lock = parseLock(entry);
    if (lock) locks.push(lock);
  }
  return locks;
}

function parseLock(value: unknown): LayerLock | null {
  const record = asRecord(value);
  if (!record) return null;
  const layerId = readString(record.layerId);
  const connectionId = readString(record.connectionId);
  const userId = readString(record.userId);
  if (!layerId || !connectionId || !userId) return null;
  return {
    layerId,
    connectionId,
    userId,
    userName: readString(record.userName) || "Collaborator",
  };
}

function parseCursor(value: unknown): CursorPosition | null {
  const record = asRecord(value);
  if (!record) return null;
  if (
    typeof record.docX !== "number" ||
    typeof record.docY !== "number" ||
    !Number.isFinite(record.docX) ||
    !Number.isFinite(record.docY)
  ) {
    return null;
  }
  return { docX: record.docX, docY: record.docY };
}

function parseLayerChanges(value: unknown): LayerChanges | null {
  const record = asRecord(value);
  if (!record) return null;
  const changes: LayerChanges = {};

  if (typeof record.name === "string") {
    const trimmed = record.name.trim();
    if (trimmed.length > 0) changes.name = record.name.slice(0, 120);
  }
  if (typeof record.visible === "boolean") changes.visible = record.visible;
  if (typeof record.locked === "boolean") changes.locked = record.locked;
  if (typeof record.alphaLock === "boolean") {
    changes.alphaLock = record.alphaLock;
  }
  if (typeof record.clipped === "boolean") changes.clipped = record.clipped;
  if (
    typeof record.opacity === "number" &&
    Number.isFinite(record.opacity) &&
    record.opacity >= 0 &&
    record.opacity <= 1
  ) {
    changes.opacity = record.opacity;
  }
  if (typeof record.blend === "string" && BLEND_MODES.has(record.blend)) {
    changes.blend = record.blend as LayerChanges["blend"];
  }

  return Object.keys(changes).length > 0 ? changes : null;
}

function readRole(value: unknown): CollabRole | null {
  return value === "owner" || value === "editor" || value === "viewer"
    ? value
    : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
}
