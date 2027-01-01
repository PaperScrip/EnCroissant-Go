import { appDataDir, join, resolve } from "@tauri-apps/api/path";
import {
  copyFile,
  exists,
  mkdir,
  readFile,
  readTextFile,
  remove,
  rename,
  writeFile,
  writeTextFile,
} from "@tauri-apps/plugin-fs";
import { info, warn } from "@tauri-apps/plugin-log";
import { getDefaultStore } from "jotai";
import { commands } from "@/bindings";
import { enginesAtom, enginesStorageAtom } from "@/state/atoms";
import type { Engine, LocalEngine } from "@/utils/engines";
import { getEngineWeightsDir } from "@/utils/directories";
import { isAndroid } from "@/utils/platform";
import { isStockfishNnueSizeValid } from "@/utils/stockfishNnue";

export const SF19_DEFAULT_NNUE_NAME = "nn-1a298aa575a0.nnue";
export const SF19_DEFAULT_NNUE_URL =
  "https://tests.stockfishchess.org/api/nn/nn-1a298aa575a0.nnue";

export const LC0_DEFAULT_WEIGHTS_NAME = "t1-256x10-distilled-swa-2432500.pb.gz";
export const LC0_DEFAULT_WEIGHTS_URL =
  "https://storage.lczero.org/files/networks-contrib/t1-256x10-distilled-swa-2432500.pb.gz";

export const PATRICIA_DEFAULT_NNUE_NAME = "fingolfin.nnue";
export const PATRICIA_DEFAULT_NNUE_URL =
  "https://github.com/Adam-Kulju/Patricia/raw/main/engine/nets/fingolfin.nnue";

export const RUBICHESS_DEFAULT_NNUE_NAME = "nn-843a8e0936-20261017.nnue";
export const RUBICHESS_DEFAULT_NNUE_URL =
  "https://github.com/Matthies/NN/raw/main/nn-843a8e0936-20261017.nnue";

export const RODENT4_PERSONALITIES_URL =
  "https://github.com/nescitus/rodent-iv/archive/refs/heads/master.zip";

export const BUNDLED_SF19_ID = "bundled-stockfish-19";
export const BUNDLED_LC0_ID = "bundled-lc0";
export const BUNDLED_PATRICIA_ID = "bundled-patricia-5";
export const BUNDLED_RUBICHESS_ID = "bundled-rubichess-2026";
export const BUNDLED_RODENT4_ID = "bundled-rodent-iv";

function isBundledSf19(engine: Engine): engine is LocalEngine {
  return (
    engine.type === "local" &&
    (engine.id === BUNDLED_SF19_ID || engine.path.endsWith("/libstockfish.so"))
  );
}

function isBundledLc0(engine: Engine): engine is LocalEngine {
  return (
    engine.type === "local" &&
    (engine.id === BUNDLED_LC0_ID || engine.path.endsWith("/liblc0.so"))
  );
}

function isBundledPatricia(engine: Engine): engine is LocalEngine {
  return (
    engine.type === "local" &&
    (engine.id === BUNDLED_PATRICIA_ID || engine.path.endsWith("/libpatricia.so"))
  );
}

function isBundledRubiChess(engine: Engine): engine is LocalEngine {
  return (
    engine.type === "local" &&
    (engine.id === BUNDLED_RUBICHESS_ID || engine.path.endsWith("/librubichess.so"))
  );
}

function isBundledRodent4(engine: Engine): engine is LocalEngine {
  return (
    engine.type === "local" &&
    (engine.id === BUNDLED_RODENT4_ID || engine.path.endsWith("/librodent4.so"))
  );
}

/** Lc0 network supplied by the user and bundled into the Android APK (gzip name: 128x10.T17.6-swa-20000). */
export const LC0_BUNDLED_WEIGHTS_NAME = "128x10.T17.6-swa-20000.pb.gz";

/** One-time migration flag: overwrite installs get the bundled weight paths wired in once. */
export const BUNDLED_WEIGHTS_MIGRATION_KEY = "android-bundled-weights-v2";

const BUNDLED_WEIGHTS_MARKER = ".bundled-weights.json";

type BundledWeightEntry = { name: string; size: number; sha256: string };

export type BundledWeightPaths = {
  sfEvalFile?: string;
  lc0WeightsFile?: string;
};

async function fileSizeOnDisk(path: string): Promise<number | null> {
  try {
    const res = await commands.getFileSize(path);
    return res.status === "ok" ? res.data : null;
  } catch {
    return null;
  }
}

async function removeIfExists(path: string): Promise<void> {
  try {
    if (await exists(path)) await remove(path);
  } catch {
    // ignore
  }
}

/**
 * Copies one bundled weight asset (served by the WebView from the frontend bundle, like the
 * Rodent IV personalities) into weightsDir, atomically (tmp file + rename), streaming so
 * the ~100 MB NNUE is never held in JS memory at once. Skips the copy when the file on disk
 * already has the bundled size and the marker records the same bundled sha256/size.
 */
async function unpackBundledWeight(
  entry: BundledWeightEntry,
  weightsDir: string,
  marker: Record<string, { size: number; sha256: string }>,
): Promise<string | null> {
  const dest = await join(weightsDir, entry.name);
  const recorded = marker[entry.name];
  const onDisk = await fileSizeOnDisk(dest);
  if (
    recorded &&
    recorded.sha256 === entry.sha256 &&
    recorded.size === entry.size &&
    onDisk === entry.size
  ) {
    return dest;
  }
  // On Android the bundled weights live in the APK's assets/weights/ (not in the WebView
  // frontend bundle) and MainActivity unpacks them into <filesDir>/engines/weights/ before
  // the WebView starts. If the file is already there with the bundled size, use it.
  if (onDisk === entry.size) {
    marker[entry.name] = { size: entry.size, sha256: entry.sha256 };
    return dest;
  }

  const resp = await fetch("/weights/" + encodeURIComponent(entry.name));
  if (!resp.ok) {
    warn("Bundled weight " + entry.name + " not found in assets (HTTP " + resp.status + ")");
    return null;
  }

  const tmp = dest + ".tmp";
  await removeIfExists(tmp);
  if (resp.body) {
    await writeFile(tmp, resp.body);
  } else {
    await writeFile(tmp, new Uint8Array(await resp.arrayBuffer()));
  }

  const written = await fileSizeOnDisk(tmp);
  if (written !== entry.size) {
    warn("Bundled weight " + entry.name + ": wrote " + written + " bytes, expected " + entry.size);
    await removeIfExists(tmp);
    return null;
  }

  await removeIfExists(dest);
  await rename(tmp, dest);
  marker[entry.name] = { size: entry.size, sha256: entry.sha256 };
  info("Unpacked bundled weight " + entry.name + " (" + entry.size + " bytes) to " + dest);
  return dest;
}

let unpackPromise: Promise<BundledWeightPaths> | null = null;

/** Unpacks the APK-bundled SF19 NNUE and Lc0 network into <engines dir>/weights (once per launch). */
export function ensureBundledWeightsUnpacked(): Promise<BundledWeightPaths> {
  if (!unpackPromise) {
    unpackPromise = doUnpackBundledWeights().catch((e) => {
      warn("Failed to unpack bundled weights: " + String(e));
      unpackPromise = null;
      return {};
    });
  }
  return unpackPromise;
}

async function doUnpackBundledWeights(): Promise<BundledWeightPaths> {
  const result: BundledWeightPaths = {};
  const manifestResp = await fetch("/weights/manifest.json");
  if (!manifestResp.ok) return result;
  const manifest: { version: number; files: BundledWeightEntry[] } = await manifestResp.json();

  const weightsDir = await getEngineWeightsDir();
  const markerPath = await join(weightsDir, BUNDLED_WEIGHTS_MARKER);
  let marker: Record<string, { size: number; sha256: string }> = {};
  try {
    marker = JSON.parse(await readTextFile(markerPath)) ?? {};
  } catch {
    marker = {};
  }
  const before = JSON.stringify(marker);

  for (const entry of manifest.files ?? []) {
    try {
      const path = await unpackBundledWeight(entry, weightsDir, marker);
      if (!path) continue;
      if (entry.name === SF19_DEFAULT_NNUE_NAME) result.sfEvalFile = path;
      if (entry.name === LC0_BUNDLED_WEIGHTS_NAME) result.lc0WeightsFile = path;
    } catch (e) {
      warn("Failed to unpack bundled weight " + entry.name + ": " + String(e));
    }
  }

  // The no-NNUE package keeps Stockfish. Reuse a previously unpacked, downloaded,
  // or imported default network when it is complete.
  if (!result.sfEvalFile && !(manifest.files ?? []).some((e) => e.name === SF19_DEFAULT_NNUE_NAME)) {
    const candidates = [
      await join(weightsDir, SF19_DEFAULT_NNUE_NAME),
      await join(await appDataDir(), "engines", "weights", SF19_DEFAULT_NNUE_NAME),
    ];
    for (const candidate of candidates) {
      if (isStockfishNnueSizeValid(candidate, await fileSizeOnDisk(candidate))) {
        result.sfEvalFile = candidate;
        break;
      }
    }
    // Do not keep a truncated official network in the shared location.
    if (!result.sfEvalFile) {
      const partial = candidates[0];
      const size = await fileSizeOnDisk(partial);
      if (size !== null) await removeIfExists(partial);
    }
    if (marker[SF19_DEFAULT_NNUE_NAME]) {
      delete marker[SF19_DEFAULT_NNUE_NAME];
    }
  }

  const after = JSON.stringify(marker);
  if (after !== before) {
    try {
      await writeTextFile(markerPath, after);
    } catch (e) {
      warn("Failed to write bundled weights marker: " + String(e));
    }
  }
  return result;
}

function upsertSetting(
  settings: { name: string; value?: unknown }[],
  name: string,
  value: string,
): boolean {
  const existing = settings.find((s) => s.name === name);
  if (!existing) {
    settings.push({ name, value } as { name: string; value?: unknown });
    return true;
  }
  if (existing.value !== value) {
    existing.value = value;
    return true;
  }
  return false;
}

async function ensureRodentPersonalitiesUnpacked(): Promise<void> {
  try {
    const baseDir = await appDataDir();
    const persDir = await join(baseDir, "rodent-iv", "personalities");
    const marker = await join(persDir, "basic.ini");
    const markerSize = await fileSizeOnDisk(marker);
    if (markerSize !== null && markerSize > 0) return;

    await mkdir(persDir, { recursive: true });
    const manifestResp = await fetch("/rodent-iv/manifest.json");
    if (!manifestResp.ok) return;
    const files: string[] = await manifestResp.json();
    await Promise.all(
      files.map(async (rel) => {
        const resp = await fetch(`/rodent-iv/personalities/${rel}`);
        if (!resp.ok) return;
        const text = await resp.text();
        const dest = await join(persDir, rel);
        await writeTextFile(dest, text);
      }),
    );
    info(`Unpacked ${files.length} Rodent IV personalities to ${persDir}`);
  } catch (e) {
    warn(`Failed to unpack Rodent IV personalities: ${String(e)}`);
  }
}

/**
 * On Android, auto-registers bundled engines from nativeLibraryDir
 * and refreshes their executable paths on every startup (since Android changes
 * the nativeLibraryDir hash on APK reinstall/update).
 */
export async function syncBundledAndroidEngines(): Promise<boolean> {
  if (!isAndroid()) return false;

  const dirRes = await commands.getBundledEnginesDir();
  if (dirRes.status !== "ok" || !dirRes.data) {
    warn("Could not resolve Android bundled engines directory");
    return false;
  }

  const nativeLibDir = dirRes.data;
  const [sfPath, lc0Path, patriciaPath, rubiPath, rodentPath] = await Promise.all([
    join(nativeLibDir, "libstockfish.so"),
    join(nativeLibDir, "liblc0.so"),
    join(nativeLibDir, "libpatricia.so"),
    join(nativeLibDir, "librubichess.so"),
    join(nativeLibDir, "librodent4.so"),
  ]);

  const [sfExistsRes, lc0ExistsRes, patriciaExistsRes, rubiExistsRes, rodentExistsRes] =
    await Promise.all([
      commands.fileExists(sfPath),
      commands.fileExists(lc0Path),
      commands.fileExists(patriciaPath),
      commands.fileExists(rubiPath),
      commands.fileExists(rodentPath),
    ]);

  const hasSf = sfExistsRes.status === "ok" && sfExistsRes.data;
  const hasLc0 = lc0ExistsRes.status === "ok" && lc0ExistsRes.data;
  const hasPatricia = patriciaExistsRes.status === "ok" && patriciaExistsRes.data;
  const hasRubi = rubiExistsRes.status === "ok" && rubiExistsRes.data;
  const hasRodent = rodentExistsRes.status === "ok" && rodentExistsRes.data;

  if (!hasSf && !hasLc0 && !hasPatricia && !hasRubi && !hasRodent) {
    return false;
  }

  if (hasRodent) {
    await ensureRodentPersonalitiesUnpacked();
  }

  // Unpack APK-bundled SF19 NNUE + Lc0 network before wiring engine settings.
  const bundledWeights: BundledWeightPaths =
    hasSf || hasLc0 ? await ensureBundledWeightsUnpacked() : {};
  const migrateWeights =
    typeof localStorage !== "undefined" &&
    localStorage.getItem(BUNDLED_WEIGHTS_MIGRATION_KEY) !== "1";
  let weightsMigrationDone = true;

  const store = getDefaultStore();
  let changed = false;

  // Wait for engines/engines.json to finish loading from disk before merging bundled engines,
  // otherwise we would see the initial [] and overwrite the user's saved engine selections.
  const persisted = (await store.get(enginesStorageAtom)) ?? [];
  const next: Engine[] = [...persisted];
  {

    if (hasSf) {
      const idx = next.findIndex(isBundledSf19);
      if (idx >= 0) {
        const existing = next[idx] as LocalEngine;
        const settings = [...(existing.settings ?? [])];
        const mpv = settings.find((s) => s.name === "MultiPV");
        let settingsChanged = false;
        if (!mpv) {
          settings.push({ name: "MultiPV", value: 3 });
          settingsChanged = true;
        } else if (mpv.value === 1 || mpv.value === "1") {
          mpv.value = 3;
          settingsChanged = true;
        }
        const current = settings.find((s) => s.name === "EvalFile");
        const currentValue = typeof current?.value === "string" ? current.value.trim() : "";
        const currentValid =
          currentValue !== "" &&
          isStockfishNnueSizeValid(currentValue, await fileSizeOnDisk(currentValue));
        if (bundledWeights.sfEvalFile) {
          // Rebind after switching variants or when the previous file no longer exists.
          // Preserve a valid custom network chosen by the user.
          if ((!currentValid || migrateWeights) &&
              upsertSetting(settings, "EvalFile", bundledWeights.sfEvalFile)) {
            settingsChanged = true;
          }
        } else {
          if (current && !currentValid) {
            for (let i = settings.length - 1; i >= 0; i--) {
              if (settings[i].name === "EvalFile") settings.splice(i, 1);
            }
            settingsChanged = true;
          }
          if (migrateWeights) weightsMigrationDone = false;
        }
        if (existing.path !== sfPath || settingsChanged) {
          next[idx] = { ...existing, path: sfPath, settings };
          changed = true;
          info(`Refreshed bundled Stockfish 19 path: ${sfPath}`);
        }
      } else {
        const sfEngine: LocalEngine = {
          type: "local",
          id: BUNDLED_SF19_ID,
          name: "Stockfish 19 (Bundled)",
          version: "19",
          path: sfPath,
          elo: 3640,
          loaded: true,
          enabled: true,
          settings: [
            { name: "Threads", value: 4 },
            { name: "Hash", value: 128 },
            { name: "MultiPV", value: 3 },
            ...(bundledWeights.sfEvalFile
              ? [{ name: "EvalFile", value: bundledWeights.sfEvalFile }]
              : []),
          ],
        };
        next.unshift(sfEngine);
        changed = true;
        info(`Auto-registered bundled Stockfish 19: ${sfPath}`);
      }
    } else {
      // Upgrade from a Stockfish build to a package without libstockfish.so:
      // drop only the bundled entry. A Stockfish the user added from another path stays.
      const staleBundledSf = next.filter(
        (engine) =>
          engine.type === "local" &&
          (engine.id === BUNDLED_SF19_ID || engine.path === sfPath),
      );
      if (staleBundledSf.length > 0) {
        const removedLoaded = staleBundledSf.some((engine) => engine.loaded);
        for (let i = next.length - 1; i >= 0; i--) {
          const engine = next[i];
          if (
            engine.type === "local" &&
            (engine.id === BUNDLED_SF19_ID || engine.path === sfPath)
          ) {
            next.splice(i, 1);
          }
        }
        changed = true;
        info("Removed bundled Stockfish 19 because it is not included in this package");
        if (removedLoaded && !next.some((engine) => engine.loaded)) {
          const fallbackIndex = next.findIndex((engine) => engine.type === "local");
          if (fallbackIndex >= 0) {
            next[fallbackIndex] = { ...next[fallbackIndex], loaded: true };
          }
        }
      }
    }

    if (hasLc0) {
      const idx = next.findIndex(isBundledLc0);
      if (idx >= 0) {
        const existing = next[idx] as LocalEngine;
        const settings = [...(existing.settings ?? [])];
        const mpv = settings.find((s) => s.name === "MultiPV");
        let settingsChanged = false;
        if (!mpv) {
          settings.push({ name: "MultiPV", value: 3 });
          settingsChanged = true;
        } else if (mpv.value === 1 || mpv.value === "1") {
          mpv.value = 3;
          settingsChanged = true;
        }
        if (bundledWeights.lc0WeightsFile) {
          const current = settings.find((s) => s.name === "WeightsFile");
          const currentValue = typeof current?.value === "string" ? current.value.trim() : "";
          // One-time migration on overwrite install, or whenever WeightsFile is unset.
          if ((migrateWeights || currentValue === "") &&
              upsertSetting(settings, "WeightsFile", bundledWeights.lc0WeightsFile)) {
            settingsChanged = true;
          }
        } else if (migrateWeights && hasLc0) {
          weightsMigrationDone = false;
        }
        if (existing.path !== lc0Path || settingsChanged) {
          next[idx] = { ...existing, path: lc0Path, settings };
          changed = true;
          info(`Refreshed bundled Lc0 path: ${lc0Path}`);
        }
      } else {
        const lc0Engine: LocalEngine = {
          type: "local",
          id: BUNDLED_LC0_ID,
          name: "Lc0 (Bundled OpenCL/CPU)",
          version: "0.32.1",
          path: lc0Path,
          elo: 3500,
          loaded: true,
          enabled: false,
          settings: [
            { name: "Backend", value: "opencl" },
            { name: "MultiPV", value: 3 },
            ...(bundledWeights.lc0WeightsFile
              ? [{ name: "WeightsFile", value: bundledWeights.lc0WeightsFile }]
              : []),
          ],
        };
        next.push(lc0Engine);
        changed = true;
        info(`Auto-registered bundled Lc0: ${lc0Path}`);
      }
    }

    if (hasPatricia) {
      const idx = next.findIndex(isBundledPatricia);
      if (idx >= 0) {
        const existing = next[idx] as LocalEngine;
        if (existing.path !== patriciaPath) {
          next[idx] = { ...existing, path: patriciaPath };
          changed = true;
          info(`Refreshed bundled Patricia path: ${patriciaPath}`);
        }
      } else {
        const patriciaEngine: LocalEngine = {
          type: "local",
          id: BUNDLED_PATRICIA_ID,
          name: "Patricia 5.1 (Bundled)",
          version: "5.1",
          path: patriciaPath,
          elo: 3350,
          loaded: false,
          enabled: false,
          settings: [
            { name: "Threads", value: 4 },
            { name: "Hash", value: 64 },
            { name: "MultiPV", value: 3 },
          ],
        };
        next.push(patriciaEngine);
        changed = true;
        info(`Auto-registered bundled Patricia 5.1: ${patriciaPath}`);
      }
    }

    if (hasRubi) {
      const idx = next.findIndex(isBundledRubiChess);
      if (idx >= 0) {
        const existing = next[idx] as LocalEngine;
        if (existing.path !== rubiPath) {
          next[idx] = { ...existing, path: rubiPath };
          changed = true;
          info(`Refreshed bundled RubiChess path: ${rubiPath}`);
        }
      } else {
        const rubiEngine: LocalEngine = {
          type: "local",
          id: BUNDLED_RUBICHESS_ID,
          name: "RubiChess 2026 (Bundled)",
          version: "2026",
          path: rubiPath,
          elo: 3450,
          loaded: false,
          enabled: false,
          settings: [
            { name: "Threads", value: 4 },
            { name: "Hash", value: 128 },
            { name: "MultiPV", value: 3 },
          ],
        };
        next.push(rubiEngine);
        changed = true;
        info(`Auto-registered bundled RubiChess 2026: ${rubiPath}`);
      }
    }

    if (hasRodent) {
      const idx = next.findIndex(isBundledRodent4);
      if (idx >= 0) {
        const existing = next[idx] as LocalEngine;
        if (existing.path !== rodentPath) {
          next[idx] = { ...existing, path: rodentPath };
          changed = true;
          info(`Refreshed bundled Rodent IV path: ${rodentPath}`);
        }
      } else {
        const rodentEngine: LocalEngine = {
          type: "local",
          id: BUNDLED_RODENT4_ID,
          name: "Rodent IV (Bundled)",
          version: "0.33",
          path: rodentPath,
          elo: 3000,
          loaded: false,
          enabled: false,
          settings: [
            { name: "Threads", value: 2 },
            { name: "Hash", value: 64 },
          ],
        };
        next.push(rodentEngine);
        changed = true;
        info(`Auto-registered bundled Rodent IV: ${rodentPath}`);
      }
    }

  }

  if (changed) {
    await store.set(enginesAtom, next);
  }

  if (
    migrateWeights &&
    weightsMigrationDone &&
    (!hasSf || Boolean(bundledWeights.sfEvalFile)) &&
    (!hasLc0 || Boolean(bundledWeights.lc0WeightsFile)) &&
    typeof localStorage !== "undefined"
  ) {
    localStorage.setItem(BUNDLED_WEIGHTS_MIGRATION_KEY, "1");
    info("Applied bundled weights migration (android-bundled-weights-v2)");
  }

  return changed;
}

export function deriveFilenameFromUrl(url: string, fallbackName: string): string {
  try {
    const parsed = new URL(url.trim());
    const segments = parsed.pathname.split("/").filter(Boolean);
    const last = segments[segments.length - 1];
    if (last && last.length > 0) {
      return decodeURIComponent(last);
    }
  } catch {
    // ignore invalid URL
  }
  return fallbackName;
}

/**
 * Streams a user-picked local file (including Android content:// URIs) into a target directory
 * via Rust so large files (e.g. .duckdb puzzle DBs, .pb.gz weights) never load into JS RAM.
 */
export async function importLocalFileToDir(
  sourcePath: string,
  targetDir: string,
  targetFileName?: string,
  executable = false,
): Promise<string> {
  const res = await commands.importLocalFileToDir(
    sourcePath,
    targetDir,
    targetFileName?.trim() || null,
    executable ? true : null,
  );
  if (res.status === "error") {
    throw new Error(typeof res.error === "string" ? res.error : String(res.error));
  }
  return res.data;
}
