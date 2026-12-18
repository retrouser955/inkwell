# Inkwell 0.8.0

This release brings Discord accounts, cloud projects, sharing, and real-time collaboration to both the desktop and web builds, while keeping Inkwell's local-first workflow intact.

## Highlights

### Discord sign-in
- Added Discord-only authentication through PocketBase, with a top-bar Account menu, profile display, cached sessions, and automatic session refresh on launch.
- Desktop and web now use the same redirect-based OAuth2 flow with PKCE. The desktop app no longer starts a local Rust callback server.
- Sign-in returns to the app origin, validates state, exchanges the code through PocketBase, cleans the URL, and opens the Cloud gallery tab.

### Cloud projects
- The gallery now has **Local** and **Cloud** tabs.
- Signed-in users can create, open, rename, delete, and autosave cloud projects; `.inkwell` snapshots and gallery thumbnails are stored in PocketBase with protected file access.
- Added project sharing with reusable invite codes and **Owner**, **Editor**, and **Viewer** roles.
- Viewers open projects read-only: drawing tools are refused with a toast while pan, zoom, and touch navigation still work.
- Added PocketBase migrations and hooks for the `users`, `projects`, and `project_invites` collections, including ownership and membership enforcement.

### Real-time collaboration
- Added a WebSocket room service (`server/rooms/`) with PocketBase token and project-membership verification.
- Live presence in the top bar, showing collaborator Discord avatars with colored-initial fallbacks.
- Remote cursors and in-progress stroke previews rendered on the overlay canvas with collaborator names and colors.
- Shared active-layer state, per-layer edit locks, layer lock badges, and automatic lock refusal when drawing on a layer held by someone else.
- Layer metadata changes (name, visibility, opacity, blend mode, lock states, clipping) sync between collaborators.
- Cloud saves notify peers with a "saved changes" notification.

### Real-time pixel sync
- Local pixel edits publish affected 128 px PNG tiles to the room; peers apply them directly to the matching layer without polluting local undo history.
- Synced operations include strokes, direct tools, undo/redo, selections (clear/fill/cut), transforms, flips, clears, and merges.
- Late joiners load the PocketBase snapshot plus the room's current tiles; tile versions and room epochs avoid duplicate or stale reapplication.
- Added live remote stroke preview trails that clear when the stroke commits or cancels.

### Web build parity
- Added an IndexedDB storage adapter for browser-local projects and references.
- Browser exports download PNG, JPG, and `.inkwell` files; project import uses a hidden file input.
- Discord sign-in, cloud projects, sharing, real-time presence, locks, tile sync, and previews now work in the browser as well as the desktop app.
- Production endpoints are injected at build time through `.env.production` and the GitHub Actions workflow.

## Fixes
- Fixed saving projects that contain fresh, never-painted transparent layers by ensuring layer canvases always have a 2D rendering context before PNG encoding.
- Fixed collaborator cursors and stroke previews appearing over the gallery.
- Fixed a startup effect that could replace an opened project with a new local scratch document.
- Prevented remote tile/metadata updates from marking projects dirty and causing save-notification loops.

## Polish
- Changed all brush presets to default to **Smooth stabilization at 20%**, while preserving per-brush overrides.
- Added collaborator Discord avatar images to the top-bar Live badge.
- Documented PocketBase Cloud deployment, room service deployment, Discord redirect URIs, and Caddy TLS troubleshooting.

## Upgrade notes
- Apply the new PocketBase migrations and restart PocketBase. If deploying to PocketBase Cloud, set `DISCORD_CLIENT_ID` and `DISCORD_CLIENT_SECRET` before applying migrations.
- Deploy or restart the room service (`server/rooms/`) so it includes the new tile and preview message handling.
- Update Discord Developer Portal OAuth2 redirect URIs: `http://localhost:1420/` for dev, your hosted web origin with trailing slash, and `http://tauri.localhost/` for Windows desktop production builds.
- Existing local projects, browser IndexedDB projects, and saved per-brush stabilization overrides remain intact.
- Room tile caches are held in memory and reset with the room; PocketBase autosave snapshots remain the durable copy.
