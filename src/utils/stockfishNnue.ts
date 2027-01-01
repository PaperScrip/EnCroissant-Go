import type { LocalEngine } from "@/utils/engines";
import { isAndroid } from "@/utils/platform";

export const SF_NNUE_NAME = "nn-1a298aa575a0.nnue";
export const SF_NNUE_SIZE = 98511183;
export const SF_NNUE_MISSING_SHORT = "请先下载 NNUE";
export const SF_NNUE_MISSING_MESSAGE =
  "Stockfish 19 需要先下载或导入 NNUE 权重网（nn-1a298aa575a0.nnue）。请前往「引擎」页面，选择 Stockfish 19，在神经网络权重卡片中下载。";

export function isAndroidBundledStockfish(engine: { type: string; id?: string; path?: string }) {
  return (
    isAndroid() &&
    engine.type === "local" &&
    (engine.id === "bundled-stockfish-19" || Boolean(engine.path?.endsWith("/libstockfish.so")))
  );
}

/** The bundled Android Stockfish has no embedded network. */
export function isStockfishMissingNnue(engine: LocalEngine | null | undefined): boolean {
  if (!engine || !isAndroidBundledStockfish(engine)) return false;
  const value = engine.settings?.find((s) => s.name === "EvalFile")?.value;
  return typeof value !== "string" || value.trim() === "" || value.trim() === SF_NNUE_NAME;
}

export function usableEngines(engines: LocalEngine[]): LocalEngine[] {
  return engines.filter((e) => !isStockfishMissingNnue(e));
}

export function isStockfishNnueSizeValid(path: string, size: number | null): boolean {
  if (size === null || size <= 0) return false;
  const name = path.split(/[\\/]/).pop();
  return name !== SF_NNUE_NAME || size === SF_NNUE_SIZE;
}
