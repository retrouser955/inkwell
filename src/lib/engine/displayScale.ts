/**
 * Display-scale helpers shared by the page and renderers.
 *
 * iPadOS/iOS WebKit (Safari, home-screen web apps, and iOS browser shells)
 * is fill-rate bound at native 2x/3x WebGL backing resolutions. WebGL renderers
 * cap their canvas backing scale on Apple mobile devices; append `?dpr=2` to
 * the URL to opt back into the native ratio.
 */
const APPLE_MOBILE_WEB_DPR_CAP = 1.5;

let cachedAppleMobileWeb: boolean | null = null;

/** True on iPhone/iPad/iPod browsers, including iPadOS desktop-mode Safari. */
export function isAppleMobileWeb(): boolean {
  if (cachedAppleMobileWeb !== null) return cachedAppleMobileWeb;
  if (typeof navigator === "undefined") return false;

  const userAgent = navigator.userAgent || "";
  const platform = navigator.platform || "";
  const touchPoints =
    typeof navigator.maxTouchPoints === "number"
      ? navigator.maxTouchPoints
      : 0;
  const appleMobile =
    /iPhone|iPad|iPod/i.test(userAgent) ||
    (platform === "MacIntel" && touchPoints > 1);
  cachedAppleMobileWeb = appleMobile;
  return appleMobile;
}

export function effectiveDevicePixelRatio(): number {
  const raw =
    typeof window !== "undefined"
      ? Math.max(1, window.devicePixelRatio || 1)
      : 1;
  if (!isAppleMobileWeb()) return raw;

  let cap = APPLE_MOBILE_WEB_DPR_CAP;
  if (typeof window !== "undefined") {
    try {
      const requested = new URLSearchParams(window.location.search).get("dpr");
      if (requested !== null) {
        const parsed = Number(requested);
        if (Number.isFinite(parsed) && parsed > 0) cap = parsed;
      }
    } catch {
      // URL parsing is best-effort; keep the default cap.
    }
  }
  return Math.min(raw, cap);
}
