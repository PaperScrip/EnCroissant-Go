import { platform } from "@tauri-apps/plugin-os";

export function safePlatform(): string {
  try {
    const p: string = platform();
    if (p && p !== "unknown") return p;
  } catch {
    // fall back to userAgent
  }
  if (typeof navigator !== "undefined" && /android/i.test(navigator.userAgent)) {
    return "android";
  }
  return "unknown";
}

export function isAndroid(): boolean {
  if (safePlatform() === "android") return true;
  return typeof navigator !== "undefined" && /android/i.test(navigator.userAgent);
}

export function isMobile(): boolean {
  const p = safePlatform();
  if (p === "android" || p === "ios") return true;
  return typeof navigator !== "undefined" && /android|iphone|ipad|ipod/i.test(navigator.userAgent);
}
