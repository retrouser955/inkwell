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
3. Under **Redirects**, add exactly:

   ```
   http://127.0.0.1:14210/callback
   ```

   Discord requires an exact match, including the port. This is the desktop
   app's local OAuth callback listener.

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

The desktop app defaults to `http://127.0.0.1:8090`. To point it at another
server, set `VITE_POCKETBASE_URL` before building or running the frontend.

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
