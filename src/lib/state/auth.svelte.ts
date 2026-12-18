import {
  DISCORD_REDIRECT_PORT,
  DISCORD_REDIRECT_URL,
  PocketBaseError,
  buildDiscordAuthUrl,
  exchangeDiscordCode,
  getDiscordProvider,
  refreshPocketBaseSession,
  type AuthSession,
  type AuthUser,
} from "$lib/auth/pocketbase";
import { isTauri } from "$lib/storage/platform";

const STORAGE_KEY = "inkwell.auth";
const PENDING_WEB_AUTH_KEY = "inkwell.auth.pending";
const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000;

export type AuthStatus = "signedOut" | "signingIn" | "signedIn";

interface OAuthCallbackPayload {
  query: string;
}

interface PendingWebAuth {
  state: string;
  codeVerifier: string;
  redirectURL: string;
}

/**
 * Discord-only account state. Desktop builds sign in through PocketBase's
 * manual OAuth2 code exchange with a system browser and local loopback
 * callback. Web builds use the same manual exchange via a full-page redirect
 * back to the app origin.
 */
export class AuthState {
  status = $state<AuthStatus>("signedOut");
  user = $state<AuthUser | null>(null);
  token = $state("");
  error = $state("");
  /** Set after a web redirect callback succeeds, so the gallery can open Cloud. */
  justSignedIn = $state(false);
  /** Set after a web redirect callback fails so the gallery shows the error. */
  webAuthFailed = $state(false);

  private initialized = false;
  private cancelFlow: (() => void) | null = null;

  readonly available = $derived(
    isTauri() || typeof window !== "undefined",
  );

  /** Restores a stored session and refreshes it when the server is reachable. */
  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;

    const stored = readStoredSession();
    if (!stored) return;

    this.applySession(stored);

    try {
      const refreshed = await refreshPocketBaseSession(stored.token);
      if (this.token !== stored.token) return;
      this.applySession(refreshed);
      persistSession(refreshed);
    } catch (error) {
      if (
        error instanceof PocketBaseError &&
        (error.status === 400 ||
          error.status === 401 ||
          error.status === 403 ||
          error.status === 404)
      ) {
        this.clearSession();
        clearStoredSession();
      }
      // Offline or server unreachable: keep the cached session for now.
    }
  }

  async signInWithDiscord(): Promise<boolean> {
    if (this.status === "signingIn") return false;
    if (this.status === "signedIn") return true;

    this.error = "";

    if (!isTauri()) {
      if (typeof window === "undefined") {
        this.error = "Discord sign-in is not available here.";
        return false;
      }

      this.status = "signingIn";
      try {
        const provider = await getDiscordProvider();
        const redirectURL = webRedirectUrl();
        writePendingWebAuth({
          state: provider.state,
          codeVerifier: provider.codeVerifier,
          redirectURL,
        });
        window.location.assign(buildDiscordAuthUrl(provider, redirectURL));
        return false;
      } catch (error) {
        this.status = "signedOut";
        this.error = error instanceof Error ? error.message : String(error);
        return false;
      }
    }

    this.status = "signingIn";

    let cancelReject: ((error: Error) => void) | null = null;
    const cancelPromise = new Promise<never>((_, reject) => {
      cancelReject = reject;
    });
    this.cancelFlow = () => {
      cancelReject?.(new Error("Discord sign-in was cancelled."));
    };

    let unlisten: (() => void) | null = null;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    let callbackReceived = false;

    try {
      const provider = await getDiscordProvider();

      const [{ invoke }, { listen }, { openUrl }] = await Promise.all([
        import("@tauri-apps/api/core"),
        import("@tauri-apps/api/event"),
        import("@tauri-apps/plugin-opener"),
      ]);

      let resolveCallback!: (payload: OAuthCallbackPayload) => void;
      const callbackPromise = new Promise<OAuthCallbackPayload>((resolve) => {
        resolveCallback = resolve;
      });
      unlisten = await listen<OAuthCallbackPayload>(
        "oauth-callback",
        (event) => {
          resolveCallback(event.payload);
        },
      );

      const timeoutPromise = new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          reject(
            new Error(
              "Discord sign-in timed out. Please try again.",
            ),
          );
        }, SIGN_IN_TIMEOUT_MS);
      });

      await invoke("start_oauth_callback", { port: DISCORD_REDIRECT_PORT });
      await openUrl(buildDiscordAuthUrl(provider, DISCORD_REDIRECT_URL));

      const payload = await Promise.race([
        callbackPromise,
        cancelPromise,
        timeoutPromise,
      ]);
      callbackReceived = true;

      const params = new URLSearchParams(payload.query);
      const providerError = params.get("error");
      if (providerError) {
        throw new Error(
          params.get("error_description") ||
            `Discord sign-in failed (${providerError}).`,
        );
      }

      if (params.get("state") !== provider.state) {
        throw new Error(
          "Discord sign-in returned an invalid state. Please try again.",
        );
      }

      const code = params.get("code");
      if (!code) {
        throw new Error("Discord did not return an authorization code.");
      }

      const session = await exchangeDiscordCode(
        code,
        provider.codeVerifier,
        DISCORD_REDIRECT_URL,
      );
      this.applySession(session);
      persistSession(session);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.error = message === "Discord sign-in was cancelled." ? "" : message;
      return false;
    } finally {
      if (timeout !== null) clearTimeout(timeout);
      if (unlisten !== null) {
        try {
          unlisten();
        } catch {
          // The listener may already be gone after a reload.
        }
      }
      this.cancelFlow = null;
      if (this.status === "signingIn") this.status = "signedOut";

      if (!callbackReceived) {
        void import("@tauri-apps/api/core")
          .then(({ invoke }) => invoke("cancel_oauth_callback"))
          .catch(() => {});
      }
    }
  }

  /** True when the browser URL carries an OAuth callback on the web build. */
  isWebCallback(search: string): boolean {
    if (isTauri()) return false;
    const params = new URLSearchParams(search);
    return params.has("code") || params.has("error");
  }

  /**
   * Completes the browser redirect flow: validates state against the pending
   * PKCE verifier, exchanges the code through PocketBase, and stores the
   * session. The caller cleans the query string from the URL.
   */
  async completeWebCallback(search: string): Promise<boolean> {
    if (isTauri()) return false;

    const params = new URLSearchParams(search);
    this.error = "";
    this.webAuthFailed = false;
    const pending = readPendingWebAuth();

    try {
      const providerError = params.get("error");
      if (providerError) {
        throw new Error(
          params.get("error_description") ||
            `Discord sign-in failed (${providerError}).`,
        );
      }

      const code = params.get("code");
      const state = params.get("state");
      if (!code || !state) {
        throw new Error("Discord did not return an authorization code.");
      }
      if (!pending) {
        throw new Error("The sign-in session expired. Please try again.");
      }
      if (state !== pending.state) {
        throw new Error(
          "Discord sign-in returned an invalid state. Please try again.",
        );
      }

      const session = await exchangeDiscordCode(
        code,
        pending.codeVerifier,
        pending.redirectURL,
      );
      this.applySession(session);
      persistSession(session);
      this.justSignedIn = true;
      this.initialized = true;
      return true;
    } catch (error) {
      this.status = "signedOut";
      this.error = error instanceof Error ? error.message : String(error);
      this.webAuthFailed = true;
      return false;
    } finally {
      clearPendingWebAuth();
    }
  }

  cancelSignIn(): void {
    if (this.status !== "signingIn") return;
    this.cancelFlow?.();
    if (isTauri()) {
      void import("@tauri-apps/api/core")
        .then(({ invoke }) => invoke("cancel_oauth_callback"))
        .catch(() => {});
    } else {
      this.status = "signedOut";
    }
  }

  signOut(): void {
    this.cancelFlow?.();
    this.clearSession();
    clearStoredSession();
    clearPendingWebAuth();
  }

  private applySession(session: AuthSession): void {
    this.token = session.token;
    this.user = session.user;
    this.status = "signedIn";
    this.error = "";
  }

  private clearSession(): void {
    this.token = "";
    this.user = null;
    this.status = "signedOut";
    this.error = "";
  }
}

export const auth = new AuthState();

function readStoredSession(): AuthSession | null {
  if (typeof localStorage === "undefined") return null;

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;

    const data: unknown = JSON.parse(raw);
    if (typeof data !== "object" || data === null) return null;
    const record = data as Record<string, unknown>;

    const token = record.token;
    const userRecord = record.user;
    if (typeof token !== "string" || token.length === 0) return null;
    if (typeof userRecord !== "object" || userRecord === null) return null;

    const user = userRecord as Record<string, unknown>;
    if (typeof user.id !== "string" || user.id.length === 0) return null;

    return {
      token,
      user: {
        id: user.id,
        name: typeof user.name === "string" ? user.name : "",
        username: typeof user.username === "string" ? user.username : "",
        avatarURL: typeof user.avatarURL === "string" ? user.avatarURL : "",
        email: typeof user.email === "string" ? user.email : "",
      },
    };
  } catch {
    return null;
  }
}

function persistSession(session: AuthSession): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  } catch (error) {
    console.warn("[auth] Could not persist the session:", error);
  }
}

function clearStoredSession(): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (error) {
    console.warn("[auth] Could not clear the stored session:", error);
  }
}

/** Origin + path of the current page, used as the web OAuth redirect URL. */
function webRedirectUrl(): string {
  return `${window.location.origin}${window.location.pathname}`;
}

function writePendingWebAuth(pending: PendingWebAuth): void {
  if (typeof sessionStorage === "undefined") {
    throw new Error("Browser session storage is unavailable.");
  }
  try {
    sessionStorage.setItem(PENDING_WEB_AUTH_KEY, JSON.stringify(pending));
  } catch {
    throw new Error("Browser session storage is unavailable.");
  }
}

function readPendingWebAuth(): PendingWebAuth | null {
  if (typeof sessionStorage === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(PENDING_WEB_AUTH_KEY);
    if (!raw) return null;
    const data: unknown = JSON.parse(raw);
    if (typeof data !== "object" || data === null) return null;
    const record = data as Record<string, unknown>;
    if (
      typeof record.state !== "string" ||
      typeof record.codeVerifier !== "string" ||
      typeof record.redirectURL !== "string" ||
      !record.state ||
      !record.codeVerifier ||
      !record.redirectURL
    ) {
      return null;
    }
    return {
      state: record.state,
      codeVerifier: record.codeVerifier,
      redirectURL: record.redirectURL,
    };
  } catch {
    return null;
  }
}

function clearPendingWebAuth(): void {
  if (typeof sessionStorage === "undefined") return;
  try {
    sessionStorage.removeItem(PENDING_WEB_AUTH_KEY);
  } catch {
    // Ignore storage cleanup failures.
  }
}
