import { getVersion } from "@tauri-apps/api/app";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { commands } from "@/bindings";
import { isAndroid } from "@/utils/platform";

const APP_NAME = "EnCroissant";
const APP_REPO = "https://github.com/franciscoBSalgueiro/en-croissant";

let userAgent = APP_NAME;

export async function initUserAgent(): Promise<void> {
    try {
        const version = await getVersion();
        userAgent = `${APP_NAME}/${version} (${APP_REPO})`;
    } catch {
        userAgent = `${APP_NAME} (${APP_REPO})`;
    }
}

export function apiHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
        "User-Agent": userAgent,
        ...extra,
    };
}

export type ApiResponse = {
    ok: boolean;
    status: number;
    statusText: string;
    url: string;
    text: () => Promise<string>;
    json: () => Promise<any>;
};

/**
 * Fetches an external HTTP(S) GET endpoint.
 * On Android, routes through the Rust `http_get` command backed by reqwest + webpki-root-certs
 * so TLS verification and User-Agent headers work reliably without platform-verifier issues.
 */
export async function apiFetch(
    url: string,
    init?: { method?: string; headers?: Record<string, string> },
): Promise<ApiResponse> {
    const method = (init?.method ?? "GET").toUpperCase();
    // Route every GET through the Rust `http_get` command (reqwest + bundled Mozilla roots).
    // No platform gate: if platform detection ever failed on Android, the request would fall
    // through to `@tauri-apps/plugin-http`, whose rustls-platform-verifier is not initialised
    // on Android and fails with "error sending request for url (...)".
    if (method === "GET") {
        const headerEntries: [string, string][] = Object.entries(init?.headers ?? {});
        const res = await commands.httpGet(url, headerEntries.length > 0 ? headerEntries : null);
        if (res.status === "error") {
            // Only fall back to plugin-http off Android (e.g. if the command were unavailable).
            if (!isAndroid()) {
                return tauriFetch(url, init);
            }
            throw new Error(typeof res.error === "string" ? res.error : String(res.error));
        }
        const { status, ok, body } = res.data;
        return {
            ok,
            status,
            statusText: ok ? "OK" : `HTTP ${status}`,
            url,
            text: async () => body,
            json: async () => JSON.parse(body),
        };
    }
    return tauriFetch(url, init);
}
