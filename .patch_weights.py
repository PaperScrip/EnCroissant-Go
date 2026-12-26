p='src/utils/bundledEngines.ts'
s=open(p).read()
s=s.replace('import { copyFile, exists, mkdir, readFile, writeFile, writeTextFile } from "@tauri-apps/plugin-fs";',
 'import {\n  copyFile,\n  exists,\n  mkdir,\n  readFile,\n  readTextFile,\n  remove,\n  rename,\n  writeFile,\n  writeTextFile,\n} from "@tauri-apps/plugin-fs";')
s=s.replace('import { isAndroid } from "@/utils/platform";','import { getEngineWeightsDir } from "@/utils/directories";\nimport { isAndroid } from "@/utils/platform";')

unpack = r'''
/** Lc0 network supplied by the user and bundled into the Android APK (gzip name: 128x10.T17.6-swa-20000). */
export const LC0_BUNDLED_WEIGHTS_NAME = "128x10.T17.6-swa-20000.pb.gz";

/** One-time migration flag: overwrite installs get the bundled weight paths wired in once. */
export const BUNDLED_WEIGHTS_MIGRATION_KEY = "android-bundled-weights-v1";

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
 * Copies one bundled weight asset (served by the WebView from the APK assets, like the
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
  if (
    recorded &&
    recorded.sha256 === entry.sha256 &&
    recorded.size === entry.size &&
    (await fileSizeOnDisk(dest)) === entry.size
  ) {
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
'''
assert '\nasync function ensureRodentPersonalitiesUnpacked' in s
s=s.replace('\nasync function ensureRodentPersonalitiesUnpacked', unpack + '\nasync function ensureRodentPersonalitiesUnpacked',1)
open(p,'w').write(s)
print("ok")
