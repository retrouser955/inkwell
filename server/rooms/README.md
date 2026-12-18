# Inkwell realtime room service

Small WebSocket sidecar for Phase 3 collaboration. It verifies PocketBase auth
tokens and project membership on join, then relays live presence, cursors,
active layers, per-layer edit locks, layer metadata changes, and
project-updated notices. Room state is in memory and resets on restart.

## Run

```sh
cd server/rooms
yarn install
node index.mjs
```

It listens on `ws://127.0.0.1:8091/ws` by default.

Environment variables:

| Variable        | Default                 | Description                               |
| --------------- | ----------------------- | ----------------------------------------- |
| `ROOMS_PORT`    | `8091` (`PORT` also works) | WebSocket/HTTP port                    |
| `ROOMS_HOST`    | `127.0.0.1` (`0.0.0.0` when `PORT` is set) | Bind address           |
| `POCKETBASE_URL`| `http://127.0.0.1:8090` | PocketBase used for auth/member checks    |

`GET /health` returns `{ "ok": true, "rooms": <count> }` for a quick check.

## Join and message flow

1. Client opens `/ws` and sends `{ type: "hello", projectId, token }`.
2. Server calls PocketBase `auth-refresh` with the token, then loads the
   project record and derives the user's role (`owner`, `editor`, or `viewer`).
3. On success the server sends `welcome` with the connection id, role, room
   epoch, current presence, locks, cached layer metadata, and stored tiles.
4. Relayed messages:
   - `cursor` / `presence` / `active-layer`
   - `lock-request`, `lock-release` → `locks` and `lock-denied`
   - `layer-meta` (whitelisted layer properties only)
   - `tile` (base64 PNG patches stored in memory per room and versioned;
     sender receives `tile-ack`) and `preview` (ephemeral stroke trails)
   - `project-updated`
5. Locks are one per connection: switching layers releases the previous lock,
   and disconnect releases all locks. Viewers can join and watch but cannot
   acquire locks or publish tile/preview/layer-meta updates.
6. Tiles and layer metadata are ignored for layers locked by another
   connection. Tile storage is memory-only and resets with the room; PocketBase
   autosave snapshots remain the durable copy.

The app defaults to `ws://127.0.0.1:8091/ws`; set `VITE_ROOMS_URL` before
building/running the frontend to point elsewhere.

## Deploying as a PocketBase Cloud backend (Pro)

PocketBase Cloud hooks cannot host WebSockets directly; deploy this folder as a
Node backend next to the PocketBase instance instead (backend hosting requires
the Pro plan). It listens on the platform-injected `PORT` and binds `0.0.0.0`
automatically in that case.

```sh
pbc login
cd server/rooms
pbc backend deploy --name inkwell-rooms
```

Set these backend environment variables (portal Env Vars or `pbc env set ... --target backend --name inkwell-rooms`):

- `POCKETBASE_URL=https://<instance>.pocketbasecloud.com`
- `ROOMS_HOST=0.0.0.0` (optional; automatic when `PORT` is set)

The backend URL `https://inkwell-rooms.pocketbasecloud.com` exposes the app's
WebSocket endpoint at `wss://inkwell-rooms.pocketbasecloud.com/ws`. Set
`VITE_ROOMS_URL` to that URL in the desktop app build. `GET /health` is useful
as a smoke check. Backends inject `PORT`; do not set a fixed port there.
