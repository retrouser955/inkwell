/**
 * Inkwell realtime room service (Phase 3).
 *
 * Verifies PocketBase auth tokens and project membership, then relays
 * presence, cursors, active layers, per-layer edit locks, layer metadata, and
 * project-updated notifications over WebSockets. Room state is in memory.
 */

import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { WebSocket, WebSocketServer } from "ws";

const PORT = Number(process.env.ROOMS_PORT || process.env.PORT || 8091);
// Platforms (including PocketBase Cloud backends) inject PORT and expect the
// process to listen on all interfaces; local runs stay loopback-only.
const HOST =
  process.env.ROOMS_HOST || (process.env.PORT ? "0.0.0.0" : "127.0.0.1");
const POCKETBASE_URL = (
  process.env.POCKETBASE_URL || "http://127.0.0.1:8090"
).replace(/\/+$/, "");
const HELLO_TIMEOUT_MS = 10_000;
const HEARTBEAT_MS = 30_000;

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

const rooms = new Map();
const wss = new WebSocketServer({ noServer: true });

const httpServer = createServer((req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
    return;
  }
  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "Not found" }));
});

httpServer.on("upgrade", (request, socket, head) => {
  const url = new URL(request.url || "/", `http://${request.headers.host}`);
  if (url.pathname !== "/ws") {
    socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }

  wss.handleUpgrade(request, socket, head, (ws) => {
    wss.emit("connection", ws, request);
  });
});

wss.on("connection", (ws) => {
  ws.isAlive = true;
  ws.on("pong", () => {
    ws.isAlive = true;
  });

  const client = {
    ws,
    connectionId: randomUUID(),
    authenticated: false,
    room: null,
    projectId: "",
    user: null,
    role: "",
    activeLayerId: null,
    cursor: null,
  };

  const helloTimer = setTimeout(() => {
    if (!client.authenticated) {
      send(client, {
        type: "error",
        code: "hello_timeout",
        message: "Timed out waiting for the room join request.",
      });
      ws.close(4000, "hello timeout");
    }
  }, HELLO_TIMEOUT_MS);

  ws.on("message", (raw, isBinary) => {
    if (isBinary) {
      handleBinaryTiles(client, raw);
      return;
    }
    let message;
    try {
      message = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (typeof message !== "object" || message === null) return;
    if (typeof message.type !== "string") return;

    if (!client.authenticated) {
      if (message.type === "hello") {
        clearTimeout(helloTimer);
        void handleHello(client, message);
      }
      return;
    }

    handleRoomMessage(client, message);
  });

  ws.on("close", () => {
    clearTimeout(helloTimer);
    leaveRoom(client);
  });

  ws.on("error", () => {
    // The close event performs the cleanup.
  });
});

async function handleHello(client, message) {
  const projectId = typeof message.projectId === "string" ? message.projectId : "";
  const token = typeof message.token === "string" ? message.token : "";
  if (!projectId || !token) {
    send(client, {
      type: "error",
      code: "bad_hello",
      message: "Missing project or auth token.",
    });
    client.ws.close(4000, "bad hello");
    return;
  }

  let identity;
  try {
    identity = await authenticate(projectId, token);
  } catch (error) {
    const code = error?.closeCode || 1011;
    const messageText =
      error instanceof Error ? error.message : "Could not join the room.";
    send(client, {
      type: "error",
      code: error?.code || "join_failed",
      message: messageText,
    });
    client.ws.close(code, messageText.slice(0, 120));
    return;
  }

  if (client.ws.readyState !== WebSocket.OPEN) return;

  client.authenticated = true;
  client.projectId = projectId;
  client.user = identity.user;
  client.role = identity.role;

  let room = rooms.get(projectId);
  if (!room) {
    room = {
      epoch: randomUUID(),
      clients: new Map(),
      locks: new Map(),
      layerMeta: new Map(),
      tiles: new Map(),
      tileSeq: 0,
    };
    rooms.set(projectId, room);
  }
  client.room = room;
  room.clients.set(client.connectionId, client);

  send(client, {
    type: "welcome",
    connectionId: client.connectionId,
    projectId,
    epoch: room.epoch,
    role: client.role,
    users: presenceList(room),
    locks: lockList(room),
    layerMeta: [...room.layerMeta].map(([layerId, changes]) => ({
      layerId,
      changes,
    })),
    tiles: [...room.tiles.values()],
  });

  broadcast(
    room,
    { type: "presence", users: presenceList(room) },
    client.connectionId,
  );
  broadcast(room, { type: "locks", locks: lockList(room) }, client.connectionId);
}

function handleRoomMessage(client, message) {
  const room = client.room;
  if (!room) return;

  switch (message.type) {
    case "cursor": {
      if (message.docX === null || message.docY === null) {
        client.cursor = null;
        broadcast(
          room,
          {
            type: "cursor",
            connectionId: client.connectionId,
            userId: client.user.id,
            docX: null,
            docY: null,
          },
          client.connectionId,
        );
        return;
      }
      if (
        typeof message.docX !== "number" ||
        typeof message.docY !== "number" ||
        !Number.isFinite(message.docX) ||
        !Number.isFinite(message.docY)
      ) {
        return;
      }
      client.cursor = { docX: message.docX, docY: message.docY };
      broadcast(
        room,
        {
          type: "cursor",
          connectionId: client.connectionId,
          userId: client.user.id,
          docX: message.docX,
          docY: message.docY,
        },
        client.connectionId,
      );
      return;
    }

    case "active-layer": {
      client.activeLayerId =
        typeof message.layerId === "string" && message.layerId.length > 0
          ? message.layerId
          : null;
      broadcast(room, { type: "presence", users: presenceList(room) });
      return;
    }

    case "lock-request": {
      const layerId =
        typeof message.layerId === "string" ? message.layerId : "";
      if (!layerId) return;
      if (client.role === "viewer") {
        send(client, {
          type: "lock-denied",
          layerId,
          reason: "Viewer access is read-only.",
        });
        return;
      }

      const changed = releaseLocksFor(room, client.connectionId);
      const holder = room.locks.get(layerId);
      if (holder && holder.connectionId !== client.connectionId) {
        if (changed) broadcastLocks(room);
        send(client, {
          type: "lock-denied",
          layerId,
          holder,
        });
        return;
      }

      if (!holder) {
        room.locks.set(layerId, {
          layerId,
          connectionId: client.connectionId,
          userId: client.user.id,
          userName: displayName(client.user),
        });
        broadcastLocks(room);
      } else if (changed) {
        broadcastLocks(room);
      }
      return;
    }

    case "lock-release": {
      let changed = false;
      if (typeof message.layerId === "string" && message.layerId.length > 0) {
        const lock = room.locks.get(message.layerId);
        if (lock && lock.connectionId === client.connectionId) {
          room.locks.delete(message.layerId);
          changed = true;
        }
      } else {
        changed = releaseLocksFor(room, client.connectionId);
      }
      if (changed) broadcastLocks(room);
      return;
    }

    case "layer-meta": {
      if (client.role === "viewer") return;
      const layerId =
        typeof message.layerId === "string" ? message.layerId : "";
      if (!layerId) return;
      if (!canEditLayer(room, client, layerId)) return;
      const changes = sanitizeLayerChanges(message.changes);
      if (!changes) return;
      const existing = room.layerMeta.get(layerId);
      room.layerMeta.set(layerId, { ...existing, ...changes });
      broadcast(room, { type: "layer-meta", layerId, changes }, client.connectionId);
      return;
    }

    case "tile": {
      const entry = acceptTile(room, client, message);
      if (!entry) return;
      broadcast(room, { type: "tile", ...entry }, client.connectionId);
      send(client, {
        type: "tile-ack",
        layerId: entry.layerId,
        tx: entry.tx,
        ty: entry.ty,
        version: entry.version,
      });
      return;
    }

    case "tiles": {
      if (client.role === "viewer") return;
      const list = Array.isArray(message.tiles) ? message.tiles : [];
      if (list.length === 0 || list.length > 64) return;
      const accepted = [];
      for (const item of list) {
        const entry = acceptTile(room, client, item);
        if (entry) accepted.push(entry);
      }
      if (accepted.length === 0) return;
      broadcast(room, { type: "tiles", tiles: accepted }, client.connectionId);
      send(client, {
        type: "tile-acks",
        acks: accepted.map((entry) => ({
          layerId: entry.layerId,
          tx: entry.tx,
          ty: entry.ty,
          version: entry.version,
        })),
      });
      return;
    }

    case "preview": {
      if (client.role === "viewer") return;
      const layerId =
        typeof message.layerId === "string" && message.layerId.length > 0
          ? message.layerId
          : null;
      if (layerId && !canEditLayer(room, client, layerId)) return;
      const active = message.active === true;
      const docX = typeof message.docX === "number" && Number.isFinite(message.docX) ? message.docX : 0;
      const docY = typeof message.docY === "number" && Number.isFinite(message.docY) ? message.docY : 0;
      const color = /^#[0-9a-fA-F]{6}$/.test(message.color || "")
        ? message.color
        : "#79a9ff";
      const size =
        typeof message.size === "number" &&
        Number.isFinite(message.size) &&
        message.size > 0
          ? Math.min(8192, message.size)
          : 4;
      const erasing = message.erasing === true;

      broadcast(
        room,
        {
          type: "preview",
          connectionId: client.connectionId,
          userId: client.user.id,
          name: displayName(client.user),
          layerId,
          docX,
          docY,
          color,
          size,
          erasing,
          active,
        },
        client.connectionId,
      );
      return;
    }

    case "project-updated": {
      broadcast(
        room,
        {
          type: "project-updated",
          connectionId: client.connectionId,
          userId: client.user.id,
          name: displayName(client.user),
          at: Date.now(),
        },
        client.connectionId,
      );
      return;
    }

    default:
      return;
  }
}

async function authenticate(projectId, token) {
  let authResponse;
  try {
    authResponse = await fetch(
      `${POCKETBASE_URL}/api/collections/users/auth-refresh`,
      {
        method: "POST",
        headers: { Authorization: token, Accept: "application/json" },
      },
    );
  } catch {
    throw joinError(1011, "pb_unavailable", "PocketBase is unavailable.");
  }

  if (authResponse.status === 400 || authResponse.status === 401 || authResponse.status === 403) {
    throw joinError(4001, "auth_failed", "Sign in with Discord again.");
  }
  if (!authResponse.ok) {
    throw joinError(
      1011,
      "pb_unavailable",
      `PocketBase auth check failed (${authResponse.status}).`,
    );
  }

  const authData = await authResponse.json().catch(() => null);
  const record = authData?.record;
  const userId = typeof record?.id === "string" ? record.id : "";
  if (!userId) {
    throw joinError(4001, "auth_failed", "PocketBase returned no user.");
  }

  const freshToken =
    typeof authData?.token === "string" && authData.token
      ? authData.token
      : token;

  let projectResponse;
  try {
    projectResponse = await fetch(
      `${POCKETBASE_URL}/api/collections/projects/records/${encodeURIComponent(projectId)}`,
      { headers: { Authorization: freshToken, Accept: "application/json" } },
    );
  } catch {
    throw joinError(1011, "pb_unavailable", "PocketBase is unavailable.");
  }

  if (
    projectResponse.status === 403 ||
    projectResponse.status === 404
  ) {
    throw joinError(
      4003,
      "no_access",
      "You do not have access to this project.",
    );
  }
  if (!projectResponse.ok) {
    throw joinError(
      1011,
      "pb_unavailable",
      `PocketBase project check failed (${projectResponse.status}).`,
    );
  }

  const project = await projectResponse.json().catch(() => null);
  const owner = typeof project?.owner === "string" ? project.owner : "";
  const members = Array.isArray(project?.members) ? project.members : [];
  const viewers = Array.isArray(project?.viewers) ? project.viewers : [];

  let role = "";
  if (owner === userId) role = "owner";
  else if (members.includes(userId)) role = "editor";
  else if (viewers.includes(userId)) role = "viewer";
  if (!role) {
    throw joinError(
      4003,
      "no_access",
      "You do not have access to this project.",
    );
  }

  return {
    role,
    user: {
      id: userId,
      name: typeof record.name === "string" ? record.name : "",
      username:
        typeof record.discordUsername === "string"
          ? record.discordUsername
          : "",
      avatarURL: typeof record.avatarURL === "string" ? record.avatarURL : "",
    },
  };
}

function joinError(closeCode, code, message) {
  const error = new Error(message);
  error.closeCode = closeCode;
  error.code = code;
  return error;
}

function leaveRoom(client) {
  const room = client.room;
  if (!room) return;
  client.room = null;
  room.clients.delete(client.connectionId);
  const changed = releaseLocksFor(room, client.connectionId);

  if (room.clients.size === 0) {
    rooms.delete(client.projectId);
    return;
  }

  broadcast(room, { type: "presence", users: presenceList(room) });
  if (changed) broadcastLocks(room);
}

function releaseLocksFor(room, connectionId) {
  let changed = false;
  for (const [layerId, lock] of room.locks) {
    if (lock.connectionId === connectionId) {
      room.locks.delete(layerId);
      changed = true;
    }
  }
  return changed;
}

function broadcastLocks(room) {
  broadcast(room, { type: "locks", locks: lockList(room) });
}

function presenceList(room) {
  return [...room.clients.values()].map((client) => ({
    connectionId: client.connectionId,
    userId: client.user.id,
    name: displayName(client.user),
    username: client.user.username,
    avatarURL: client.user.avatarURL,
    role: client.role,
    activeLayerId: client.activeLayerId,
    cursor: client.cursor,
  }));
}

function lockList(room) {
  return [...room.locks.values()];
}

function displayName(user) {
  return (
    user.name || (user.username ? `@${user.username}` : "") || "Collaborator"
  );
}

function canEditLayer(room, client, layerId) {
  const lock = room.locks.get(layerId);
  return !lock || lock.connectionId === client.connectionId;
}

function isBase64Tile(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 2_000_000 &&
    value.length % 4 === 0 &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(value)
  );
}

function sanitizeLayerChanges(value) {
  if (typeof value !== "object" || value === null) return null;
  const changes = {};

  if (typeof value.name === "string" && value.name.trim().length > 0) {
    changes.name = value.name.slice(0, 120);
  }
  if (typeof value.visible === "boolean") changes.visible = value.visible;
  if (typeof value.locked === "boolean") changes.locked = value.locked;
  if (typeof value.alphaLock === "boolean") changes.alphaLock = value.alphaLock;
  if (typeof value.clipped === "boolean") changes.clipped = value.clipped;
  if (
    typeof value.opacity === "number" &&
    Number.isFinite(value.opacity) &&
    value.opacity >= 0 &&
    value.opacity <= 1
  ) {
    changes.opacity = value.opacity;
  }
  if (typeof value.blend === "string" && BLEND_MODES.has(value.blend)) {
    changes.blend = value.blend;
  }

  return Object.keys(changes).length > 0 ? changes : null;
}

function handleBinaryTiles(client, raw) {
  if (!client.authenticated || client.role === "viewer") return;
  const room = client.room;
  if (!room) return;

  const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  if (buffer.length < 4) return;
  const headerLength = buffer.readUInt32LE(0);
  if (
    headerLength === 0 ||
    headerLength > 65536 ||
    4 + headerLength > buffer.length
  ) {
    return;
  }

  let header;
  try {
    header = JSON.parse(
      buffer.toString("utf8", 4, 4 + headerLength),
    );
  } catch {
    return;
  }
  if (
    typeof header !== "object" ||
    header === null ||
    header.type !== "tiles" ||
    !Array.isArray(header.tiles)
  ) {
    return;
  }
  const list = header.tiles;
  if (list.length === 0 || list.length > 64) return;

  let offset = 4 + headerLength;
  const accepted = [];
  const payloads = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null) return;
    const layerId = typeof item.layerId === "string" ? item.layerId : "";
    const tx = item.tx;
    const ty = item.ty;
    const length = item.length;
    if (
      !layerId ||
      !Number.isInteger(tx) ||
      !Number.isInteger(ty) ||
      tx < 0 ||
      ty < 0 ||
      tx > 4096 ||
      ty > 4096 ||
      !Number.isInteger(length) ||
      length <= 0 ||
      length > 1_500_000 ||
      offset + length > buffer.length
    ) {
      return;
    }
    const payload = buffer.subarray(offset, offset + length);
    offset += length;
    if (!isPngPayload(payload)) return;
    if (!canEditLayer(room, client, layerId)) continue;

    const entry = {
      layerId,
      tx,
      ty,
      version: ++room.tileSeq,
      data: payload.toString("base64"),
    };
    room.tiles.set(`${layerId}:${tx}:${ty}`, entry);
    accepted.push(entry);
    payloads.push(payload);
  }

  if (accepted.length === 0) return;
  broadcastBinary(room, accepted, payloads, client.connectionId);
  send(client, {
    type: "tile-acks",
    acks: accepted.map((entry) => ({
      layerId: entry.layerId,
      tx: entry.tx,
      ty: entry.ty,
      version: entry.version,
    })),
  });
}

function isPngPayload(buffer) {
  return (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  );
}

/** Builds a binary tile batch frame matching the client's decodeTileBatch. */
function buildBinaryTileFrame(entries, payloads) {
  const header = {
    type: "tiles",
    tiles: entries.map((entry, index) => ({
      layerId: entry.layerId,
      tx: entry.tx,
      ty: entry.ty,
      version: entry.version,
      length: payloads[index].length,
    })),
  };
  const headerBuffer = Buffer.from(JSON.stringify(header), "utf8");
  let total = 4 + headerBuffer.length;
  for (const payload of payloads) total += payload.length;
  const frame = Buffer.allocUnsafe(total);
  frame.writeUInt32LE(headerBuffer.length, 0);
  headerBuffer.copy(frame, 4);
  let offset = 4 + headerBuffer.length;
  for (const payload of payloads) {
    payload.copy(frame, offset);
    offset += payload.length;
  }
  return frame;
}

function broadcastBinary(room, entries, payloads, exceptConnectionId = null) {
  const data = buildBinaryTileFrame(entries, payloads);
  for (const client of room.clients.values()) {
    if (client.connectionId === exceptConnectionId) continue;
    if (client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(data, { binary: true });
    }
  }
}

function acceptTile(room, client, message) {
  if (client.role === "viewer") return null;
  if (typeof message !== "object" || message === null) return null;
  const layerId =
    typeof message.layerId === "string" ? message.layerId : "";
  const tx = message.tx;
  const ty = message.ty;
  const data = message.data;
  if (
    !layerId ||
    !Number.isInteger(tx) ||
    !Number.isInteger(ty) ||
    tx < 0 ||
    ty < 0 ||
    tx > 4096 ||
    ty > 4096 ||
    !isBase64Tile(data)
  ) {
    return null;
  }
  if (!canEditLayer(room, client, layerId)) return null;

  const entry = {
    layerId,
    tx,
    ty,
    version: ++room.tileSeq,
    data,
  };
  room.tiles.set(`${layerId}:${tx}:${ty}`, entry);
  return entry;
}

function broadcast(room, message, exceptConnectionId = null) {
  const data = JSON.stringify(message);
  for (const client of room.clients.values()) {
    if (client.connectionId === exceptConnectionId) continue;
    if (client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(data);
    }
  }
}

function send(client, message) {
  if (client.ws.readyState === WebSocket.OPEN) {
    client.ws.send(JSON.stringify(message));
  }
}

const heartbeat = setInterval(() => {
  for (const client of wss.clients) {
    if (!client.isAlive) {
      client.terminate();
      continue;
    }
    client.isAlive = false;
    client.ping();
  }
}, HEARTBEAT_MS);

wss.on("close", () => clearInterval(heartbeat));

httpServer.listen(PORT, HOST, () => {
  console.log(
    `[rooms] listening on ws://${HOST}:${PORT}/ws (PocketBase: ${POCKETBASE_URL})`,
  );
});

function shutdown() {
  clearInterval(heartbeat);
  for (const client of wss.clients) {
    client.close(1001, "Server shutting down");
  }
  wss.close();
  httpServer.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
