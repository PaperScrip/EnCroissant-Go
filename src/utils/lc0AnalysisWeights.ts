import { resolve } from "@tauri-apps/api/path";
import { atomWithStorage } from "jotai/utils";
import { commands } from "@/bindings";
import {
  baseName,
  formatNetSize,
  LC0_BUNDLED_NET_FILE,
  LC0_CURATED_NETS,
} from "@/components/engines/lc0CuratedNets";
import { getEngineWeightsDir } from "@/utils/directories";

/**
 * Dedicated Lc0 weights for ANALYSIS (live board analysis + post-game report/review).
 *
 * This is stored independently from the engine's own `WeightsFile` setting, which is the
 * default net used by Play Chess (each side can override it per game in OpponentForm).
 * Empty string = "use the bundled strong net" (128x10.T17.6-swa-20000.pb.gz).
 *
 * Nothing in Play Chess, the engines-page weights library, URL download or local import
 * writes this value; only the explicit "分析专用权重网" selectors do.
 */
export const lc0AnalysisWeightsAtom = atomWithStorage<string>("lc0-analysis-weights", "");

export type Lc0NetChoice = { value: string; label: string };

export async function getBundledLc0WeightsPath(): Promise<string> {
  const dir = await getEngineWeightsDir();
  return resolve(dir, LC0_BUNDLED_NET_FILE);
}

async function fileIsPresent(path: string): Promise<boolean> {
  try {
    const res = await commands.getFileSize(path);
    return res.status === "ok" && typeof res.data === "number" && res.data > 0;
  } catch {
    return false;
  }
}

/**
 * Resolves the net analysis must use: the dedicated analysis choice if it is set and the
 * file still exists, otherwise the bundled 128x10 net. Never reads the play WeightsFile.
 */
export async function resolveLc0AnalysisWeights(stored: string | null | undefined): Promise<string> {
  const candidate = (stored ?? "").trim();
  if (candidate && (await fileIsPresent(candidate))) return candidate;
  return getBundledLc0WeightsPath();
}

/** Returns a copy of the UCI options with WeightsFile forced to the analysis net. */
export function withLc0AnalysisWeights<T extends { name: string; value: string }>(
  options: T[],
  analysisPath: string,
): T[] {
  const next = options.filter((o) => o.name.toLowerCase() !== "weightsfile");
  next.push({ name: "WeightsFile", value: analysisPath } as T);
  return next;
}

export function lc0NetLabel(pathOrFile: string): string {
  const file = baseName(pathOrFile);
  const curated = LC0_CURATED_NETS.find((n) => n.fileName === file);
  if (curated) {
    const isBundled = file === LC0_BUNDLED_NET_FILE;
    return `${curated.name.replace(" (默认)", "")}${isBundled ? " (默认)" : ""}${
      curated.elo ? ` · Elo ${curated.elo}` : ""
    }`;
  }
  return file.replace(/\.pb\.gz$/i, "");
}

/** Lists every local .pb.gz net in the engines weights dir, curated nets first. */
export async function listLocalLc0Nets(): Promise<Lc0NetChoice[]> {
  const dir = await getEngineWeightsDir();
  const res = await commands.listDirFiles(dir);
  const files = res.status === "ok" ? res.data : [];
  const items = await Promise.all(
    files
      .filter((f) => /\.pb\.gz$/i.test(f))
      .map(async (fileName) => {
        const curated = LC0_CURATED_NETS.find((n) => n.fileName === fileName);
        const label = curated
          ? `${lc0NetLabel(fileName)} · ${formatNetSize(curated.bytes)}`
          : fileName.replace(/\.pb\.gz$/i, "");
        return {
          value: await resolve(dir, fileName),
          label,
          order: curated ? LC0_CURATED_NETS.indexOf(curated) : 999,
        };
      }),
  );
  items.sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
  return items.map(({ value, label }) => ({ value, label }));
}

