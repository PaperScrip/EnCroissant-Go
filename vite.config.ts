/// <reference types="vitest/config" />
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import { defineConfig } from "vite";
import * as os from "node:os";


/**
 * v11: with build.target "safari13", the CSS minifier lowers logical properties
 * (inset-inline-start, padding-inline-start, ...) to physical ones guarded by
 * `:not(:lang(ae, ar, ...))` for LTR. `:not()` containing a `:lang()` with a
 * comma-separated language list is rejected by this Chromium/WebView, so every such
 * LTR rule was dropped: Mantine Switch thumbs stayed on the left when ON, and Slider
 * mark labels all stacked at the left end of the track.
 * Rewrite it to the equivalent `:not(:is(:lang(ae), :lang(ar), ...))`, which is valid.
 */
function fixNotLangListSelectors() {
    const rewrite = (css: string) =>
        css.replace(/:not\(:lang\(([^()]*?,[^()]*?)\)\)/g, (_m, list: string) => {
            const langs = list
                .split(",")
                .map((l) => l.trim())
                .filter(Boolean);
            return `:not(:is(${langs.map((l) => `:lang(${l})`).join(", ")}))`;
        });
    return {
        name: "fix-not-lang-list-selectors",
        enforce: "post" as const,
        generateBundle(_options: unknown, bundle: Record<string, { type: string; fileName: string; source?: string | Uint8Array }>) {
            for (const file of Object.values(bundle)) {
                if (file.type === "asset" && file.fileName.endsWith(".css") && typeof file.source === "string") {
                    file.source = rewrite(file.source);
                }
            }
        },
        transformIndexHtml: undefined,
    };
}

const isDebug = !!process.env.TAURI_ENV_DEBUG;
const host = process.env.TAURI_DEV_HOST;

// https://vitejs.dev/config/
export default defineConfig({
    plugins: [
        tanstackRouter({
            target: "react",
        }),
        react({ compiler: true }),
        fixNotLangListSelectors(),
    ],
    server: {
        port: 1420,
        strictPort: true,
        host: host || false,
        hmr: host
            ? {
                  protocol: "ws",
                  host,
                  port: 1421,
              }
            : undefined,
        watch: {
            ignored: ["**/src-tauri/**"],
        },
    },
    build: {
        minify: isDebug ? false : "esbuild",
        sourcemap: isDebug ? "inline" : false,
        target: process.env.TAURI_ENV_PLATFORM == "windows" ? "chrome105" : "safari13",
    },
    resolve: {
        alias: {
            "@": resolve(import.meta.dirname, "./src"),
        },
    },
    test: {
        environment: "jsdom",
    },
    define: {
        "import.meta.env.VITE_PLATFORM": JSON.stringify(os.platform()),
    },
});
