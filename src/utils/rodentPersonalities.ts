import type { OpponentSettings } from "@/components/boards/OpponentForm";
import { baseName, LC0_CURATED_NETS } from "@/components/engines/lc0CuratedNets";
import type { LocalEngine } from "@/utils/engines";

export interface RodentPersonality {
  /** Exact key used in Rodent IV's basic.ini (empty string = default.txt). */
  value: string;
  label: string;
  fileName: string;
}

// All 38 personalities bundled in public/rodent-iv/personalities/ and mapped in basic.ini.
export const RODENT_PERSONALITIES: RodentPersonality[] = [
  { value: "", label: "Default (默认)", fileName: "default.txt" },
  { value: "Alekhine", label: "Alekhine", fileName: "alekhine.txt" },
  { value: "Amanda", label: "Amanda", fileName: "amanda.txt" },
  { value: "Ampere", label: "Ampere", fileName: "ampere.txt" },
  { value: "Anand", label: "Anand", fileName: "anand.txt" },
  { value: "Anderssen", label: "Anderssen", fileName: "anderssen.txt" },
  { value: "Bosboom.txt", label: "Bosboom", fileName: "bosboom.txt" },
  { value: "Botvinnik", label: "Botvinnik", fileName: "botvinnik.txt" },
  { value: "Cloe", label: "Cloe", fileName: "cloe.txt" },
  { value: "Deborah", label: "Deborah", fileName: "deborah.txt" },
  { value: "Defender", label: "Defender", fileName: "defender.txt" },
  { value: "Dynamic", label: "Dynamic", fileName: "dynamic.txt" },
  { value: "Fischer", label: "Fischer", fileName: "fischer.txt" },
  { value: "Grumpy", label: "Grumpy", fileName: "grumpy.txt" },
  { value: "Karpov", label: "Karpov", fileName: "karpov.txt" },
  { value: "Kasparov", label: "Kasparov", fileName: "kasparov.txt" },
  { value: "Kortchnoi", label: "Kortchnoi", fileName: "kortchnoi.txt" },
  { value: "Larsen", label: "Larsen", fileName: "larsen.txt" },
  { value: "Lasker", label: "Lasker", fileName: "lasker.txt" },
  { value: "Marshall", label: "Marshall", fileName: "marshall.txt" },
  { value: "Morphy", label: "Morphy", fileName: "morphy.txt" },
  { value: "Nimzowitsch", label: "Nimzowitsch", fileName: "nimzowitsch.txt" },
  { value: "Partisan", label: "Partisan", fileName: "partisan.txt" },
  { value: "Pawnsacker", label: "Pawnsacker", fileName: "pawnsacker.txt" },
  { value: "Pedrita", label: "Pedrita", fileName: "pedrita.txt" },
  { value: "Petrosian", label: "Petrosian", fileName: "petrosian.txt" },
  { value: "Preston", label: "Preston", fileName: "preston.txt" },
  { value: "Reti", label: "Reti", fileName: "reti.txt" },
  { value: "Rubinstein", label: "Rubinstein", fileName: "rubinstein.txt" },
  { value: "Simple", label: "Simple", fileName: "simple.txt" },
  { value: "Spassky", label: "Spassky", fileName: "spassky.txt" },
  { value: "Spitfire", label: "Spitfire", fileName: "spitfire.txt" },
  { value: "Steinitz", label: "Steinitz", fileName: "steinitz.txt" },
  { value: "Strangler", label: "Strangler", fileName: "strangler.txt" },
  { value: "Swapper", label: "Swapper", fileName: "swapper.txt" },
  { value: "Tal", label: "Tal", fileName: "tal.txt" },
  { value: "Tarrasch", label: "Tarrasch", fileName: "tarrasch.txt" },
  { value: "Topalov", label: "Topalov", fileName: "topalov.txt" },
];

export function isLc0Engine(engine: LocalEngine | null | undefined): boolean {
  if (!engine) return false;
  const p = (engine.path ?? "").toLowerCase();
  const n = (engine.name ?? "").toLowerCase();
  return p.includes("lc0") || n.includes("lc0") || n.includes("leela");
}

export function isRodentEngine(engine: LocalEngine | null | undefined): boolean {
  if (!engine) return false;
  const p = (engine.path ?? "").toLowerCase();
  const n = (engine.name ?? "").toLowerCase();
  return p.includes("rodent") || n.includes("rodent");
}

export function getShortLc0NetLabel(weightsPath: string): string {
  const file = baseName(weightsPath);
  const curated = LC0_CURATED_NETS.find((n) => n.fileName === file);
  if (curated) {
    return curated.name.replace(" (默认)", "");
  }
  return file.replace(/\.pb\.gz$/i, "");
}

export function getOpponentDisplayName(settings: OpponentSettings): string {
  if (settings.type === "human") {
    return settings.name?.trim() || "Player";
  }
  if (settings.customName?.trim()) {
    return settings.customName.trim();
  }
  const engine = settings.engine;
  const base = engine?.name ?? "Engine";
  const opts = settings.engineSettings ?? engine?.settings ?? [];

  if (isLc0Engine(engine)) {
    const wf = opts.find((o) => o.name.toLowerCase() === "weightsfile")?.value;
    if (typeof wf === "string" && wf.trim()) {
      const shortNet = getShortLc0NetLabel(wf.trim());
      return `Lc0 (${shortNet})`;
    }
  }

  if (isRodentEngine(engine)) {
    const pers = opts.find((o) => o.name.toLowerCase() === "personality")?.value;
    if (typeof pers === "string" && pers.trim() && pers.trim() !== "---") {
      const found = RODENT_PERSONALITIES.find((p) => p.value === pers.trim());
      return `Rodent IV (${found ? found.label : pers.trim()})`;
    }
  }

  return base;
}
