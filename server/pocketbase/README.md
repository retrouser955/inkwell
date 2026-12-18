# Inkwell PocketBase server

PocketBase backs Inkwell's Discord sign-in (Phase 1) and cloud project storage
with sharing and invite codes (Phase 2). The collections are managed by
`pb_migrations/` and `pb_hooks/`. The `users` collection is configured for
Discord OAuth2 only — password, OTP, and MFA auth are disabled.

## Requirements

- PocketBase v0.40+ (`pocketbase` executable on your PATH, or pass its path)
- A Discord application from the
  [Discord Developer Portal](https://discord.com/developers/applications)

## Discord application setup

1. Create an application in the Discord Developer Portal.
2. Open **OAuth2** and copy the **Client ID** and **Client Secret**.
3. Under **Redirects**, add the desktop callback:

   ```
   http://127.0.0.1:14210/callback
   ```

   Discord requires an exact match, including the port.

   For web builds, also add the exact origin + path where the app is served:

   ```
   http://localhost:1420/
   https://your-web-app.example.com/
   ```

   Use the exact address you open in the browser (localhost and 127.0.0.1 are
   different to Discord). The web flow returns to that page with `?code` and
   `?state` query parameters, exchanges them through PocketBase, then removes
   the query from the URL.

## Run locally

From `server/pocketbase/`, set the credentials in your shell and start
PocketBase:

PowerShell:

```powershell
$env:DISCORD_CLIENT_ID = "your-client-id"
$env:DISCORD_CLIENT_SECRET = "your-client-secret"
pocketbase serve --http=127.0.0.1:8090
```

bash:

```bash
export DISCORD_CLIENT_ID="your-client-id"
export DISCORD_CLIENT_SECRET="your-client-secret"
pocketbase serve --http=127.0.0.1:8090
```

Migrations in `pb_migrations/` and hooks in `pb_hooks/` are loaded when
`serve` starts. `pb_data/` is local server state and is gitignored.

If PocketBase is already running from another folder, restart it with the repo
migration and hook directories (and its existing data directory if you want to
keep existing accounts/projects):

```powershell
pocketbase serve --http=127.0.0.1:8090 `
  --dir="C:\path\to\pb_data" `
  --migrationsDir="C:\path\to\inkwell\server\pocketbase\pb_migrations" `
  --hooksDir="C:\path\to\inkwell\server\pocketbase\pb_hooks"
```

New migrations only apply on restart.

Create a dashboard superuser (for inspecting collections/logs, not needed for
app sign-in) with:

```powershell
pocketbase superusers create
```

The desktop and web apps default to `http://127.0.0.1:8090`. To point them at
another server, set `VITE_POCKETBASE_URL` before building or running the
frontend. For a hosted web build, `VITE_POCKETBASE_URL` must be HTTPS (browsers
block plain HTTP requests from HTTPS pages).

### Deploying to PocketBase Cloud

From this directory (`server/pocketbase`), using the
[PocketBase Cloud CLI](https://pocketbasecloud.com/docs/pocketbase/deploying-pocketbase/):

```sh
pbc login
pbc env set DISCORD_CLIENT_ID=your-client-id --target pocketbase --name inkwell-db
pbc env set DISCORD_CLIENT_SECRET=your-client-secret --target pocketbase --name inkwell-db
pbc pocketbase deploy --name inkwell-db
```

The deploy ships `pb_migrations/` and `pb_hooks/`; the migrations run on the
restart that follows. Set the two Discord env vars before the first deploy (or
redeploy after setting them) because the Discord migration fails with a clear
error if they are missing. The desktop redirect URI stays
`http://127.0.0.1:14210/callback`; add the hosted web app URL as an additional
redirect URI in the Discord Developer Portal — the desktop app handles its
loopback callback while the cloud PocketBase instance exchanges the code
server-side for both desktop and web.

Then set the app's build-time variables (for example in `.env`):

```sh
VITE_POCKETBASE_URL=https://inkwell-db.pocketbasecloud.com
VITE_ROOMS_URL=wss://inkwell-rooms.pocketbasecloud.com/ws
```

If the instance already exists in the portal, you can upload the two
`pb_migrations/*.js` files and `pb_hooks/main.pb.js` from the instance's Code
tab instead of using `deploy`, then set the env vars and deploy/restart from
the portal. Use a fresh instance (or one without conflicting `projects` /
`project_invites` collections) for this schema.

## What the migrations create

### Phase 1 — Discord auth

- A `users` auth collection with the default auth fields plus `name`,
  `discordUsername`, and `avatarURL`.
- OAuth2 enabled with only the built-in `discord` provider, mapping Discord's
  name, username, and avatar URL into those fields.
- Email/password, OTP, and MFA disabled.
- Users can update/delete only their own record. The create rule is restricted
  to OAuth2 sign-up requests, and signed-in users can view profiles so project
  members can be expanded (email visibility stays off).

### Phase 2 — Cloud projects and sharing

- `projects` collection: `name`, `width`, `height`, `owner`, `members`
  (editors), `viewers`, protected `.inkwell` snapshot and PNG thumbnail files,
  and timestamps. Owners and editors can update content; owners manage
  membership and delete; viewers are read-only.
- `project_invites` collection: owner-managed invite records with a role
  (`editor` or `viewer`) and a unique code.
- `pb_hooks/main.pb.js`:
  - Strips owner/members/viewers changes from editor project updates.
  - Adds `POST /api/inkwell/redeem-invite` for signed-in users to redeem an
    invite code into the project's `members` or `viewers` relation.
