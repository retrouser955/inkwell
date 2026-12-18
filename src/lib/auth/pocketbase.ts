/**
 * Minimal PocketBase REST client for Discord-only authentication.
 * Kept dependency-free and free of Svelte/Tauri imports.
 */

export const AUTH_COLLECTION = "users";
export const DISCORD_PROVIDER = "discord";
export const DISCORD_REDIRECT_PORT = 14210;
export const DISCORD_REDIRECT_URL = `http://127.0.0.1:${DISCORD_REDIRECT_PORT}/callback`;

const DEFAULT_POCKETBASE_URL = "http://127.0.0.1:8090";

export interface DiscordAuthProvider {
  name: string;
  displayName: string;
  state: string;
  authURL: string;
  codeVerifier: string;
}

export interface AuthUser {
  id: string;
  name: string;
  username: string;
  avatarURL: string;
  email: string;
}

export interface AuthSession {
  token: string;
  user: AuthUser;
}

export class PocketBaseError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "PocketBaseError";
    this.status = status;
  }
}

export function pocketBaseUrl(): string {
  const env = import.meta.env as Record<string, unknown>;
  const configured = env.VITE_POCKETBASE_URL;
  if (typeof configured === "string") {
    const trimmed = configured.trim().replace(/\/+$/, "");
    if (trimmed.length > 0) return trimmed;
  }
  return DEFAULT_POCKETBASE_URL;
}

export async function getDiscordProvider(): Promise<DiscordAuthProvider> {
  const data = await pocketBaseJson(
    `/api/collections/${AUTH_COLLECTION}/auth-methods`,
    { method: "GET", headers: { Accept: "application/json" } },
  );

  const providers = readProviders(data);
  const discord = providers.find(
    (provider) => readString(provider.name) === DISCORD_PROVIDER,
  );
  if (!discord) {
    throw new Error(
      "Discord sign-in is not enabled on this PocketBase server.",
    );
  }

  return {
    name: DISCORD_PROVIDER,
    displayName: readString(discord.displayName) || "Discord",
    state: requireString(discord.state, "Discord auth state"),
    authURL: requireString(
      readString(discord.authURL) || readString(discord.authUrl),
      "Discord auth URL",
    ),
    codeVerifier: requireString(
      discord.codeVerifier,
      "Discord code verifier",
    ),
  };
}

/**
 * PocketBase returns an authorize URL ending in `&redirect_uri=`. Appending
 * our loopback URL completes it; the value is encoded so query parsing is
 * unambiguous.
 */
export function buildDiscordAuthUrl(
  provider: DiscordAuthProvider,
  redirectURL: string,
): string {
  return `${provider.authURL}${encodeURIComponent(redirectURL)}`;
}

export async function exchangeDiscordCode(
  code: string,
  codeVerifier: string,
  redirectURL: string,
): Promise<AuthSession> {
  const data = await pocketBaseJson(
    `/api/collections/${AUTH_COLLECTION}/auth-with-oauth2`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        provider: DISCORD_PROVIDER,
        code,
        codeVerifier,
        redirectURL,
      }),
    },
  );
  return parseSession(data);
}

export async function refreshPocketBaseSession(
  token: string,
): Promise<AuthSession> {
  const data = await pocketBaseJson(
    `/api/collections/${AUTH_COLLECTION}/auth-refresh`,
    {
      method: "POST",
      headers: { Authorization: token, Accept: "application/json" },
    },
  );
  return parseSession(data);
}

export async function pocketBaseFetch(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const url = /^https?:\/\//i.test(path)
    ? path
    : `${pocketBaseUrl()}${path}`;
  try {
    return await fetch(url, init);
  } catch {
    throw new Error(
      `Could not reach PocketBase at ${pocketBaseUrl()}. Is the server running?`,
    );
  }
}

export async function pocketBaseJson(
  path: string,
  init: RequestInit = {},
): Promise<unknown> {
  const response = await pocketBaseFetch(path, init);

  const text = await response.text();
  let data: unknown = null;
  if (text.length > 0) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!response.ok) {
    const message =
      readErrorMessage(data) ??
      `PocketBase request failed (${response.status}).`;
    throw new PocketBaseError(message, response.status);
  }

  return data;
}

function parseSession(value: unknown): AuthSession {
  const record = asRecord(value);
  if (!record) {
    throw new Error("PocketBase returned an invalid auth response.");
  }

  const token = requireString(record.token, "auth token");
  const rawUser = asRecord(record.record);
  if (!rawUser) {
    throw new Error("PocketBase returned an invalid user record.");
  }

  const user: AuthUser = {
    id: requireString(rawUser.id, "user id"),
    name: readString(rawUser.name),
    username: readString(rawUser.discordUsername),
    avatarURL: readString(rawUser.avatarURL),
    email: readString(rawUser.email),
  };

  return { token, user };
}

function readProviders(data: unknown): Record<string, unknown>[] {
  const record = asRecord(data);
  const oauth2 = asRecord(record?.oauth2);
  const modern = Array.isArray(oauth2?.providers) ? oauth2.providers : null;
  const legacy = Array.isArray(record?.authProviders)
    ? record.authProviders
    : null;
  const raw = modern ?? legacy ?? [];
  return raw
    .map((entry) => asRecord(entry))
    .filter((entry): entry is Record<string, unknown> => entry !== null);
}

function readErrorMessage(value: unknown): string | null {
  const record = asRecord(value);
  if (!record) return null;

  const messages: string[] = [];
  const message = readString(record.message);
  if (message) messages.push(message);

  const data = asRecord(record.data);
  if (data) {
    for (const fieldError of Object.values(data)) {
      const field = asRecord(fieldError);
      const fieldMessage = readString(field?.message);
      if (fieldMessage && !messages.includes(fieldMessage)) {
        messages.push(fieldMessage);
      }
    }
  }

  return messages.length > 0 ? messages.join(" ") : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`PocketBase did not return a valid ${label}.`);
  }
  return value;
}
