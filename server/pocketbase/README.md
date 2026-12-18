# Inkwell PocketBase server

PocketBase backs Inkwell's Discord sign-in (Phase 1) and future cloud project
storage. The `users` collection is managed by `pb_migrations/` and is configured
for Discord OAuth2 only — password, OTP, and MFA auth are disabled.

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

Migrations in `pb_migrations/` run automatically on `serve`. `pb_data/` is local
server state and is gitignored.

Create a dashboard superuser (for inspecting collections/logs, not needed for
app sign-in) with:

```powershell
pocketbase superusers create
```

The desktop app defaults to `http://127.0.0.1:8090`. To point it at another
server, set `VITE_POCKETBASE_URL` before building or running the frontend.

## What the migration creates

- A `users` auth collection with the default auth fields plus `name`,
  `discordUsername`, and `avatarURL`.
- OAuth2 enabled with only the built-in `discord` provider, mapping Discord's
  name, username, and avatar URL into those fields.
- Email/password, OTP, and MFA disabled.
- Users can only list, view, update, or delete their own record. The create
  rule is left open (PocketBase's default) because first-time OAuth2 sign-up
  goes through the record create endpoint; without password/OTP auth those
  records cannot sign in without Discord.
