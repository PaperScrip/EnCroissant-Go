// Curated Lc0 weight networks for the in-app switcher.
//
// Every entry below was downloaded and its protobuf Format header inspected on 2026-12-27:
// all are NETWORK_SE_WITH_HEADFORMAT + POLICY_CONVOLUTION + (VALUE_WDL | VALUE_CLASSICAL)
// with ReLU activation, which is accepted by both Lc0's OpenCL backend (network_opencl.cc)
// and Eigen CPU backend. Transformer / attention-body / Mish nets (BT2/BT3/BT4,
// T1-256x10-distilled, ...) are deliberately excluded.

export type Lc0NetCategory = "large" | "medium" | "small" | "fun";

export interface Lc0CuratedNet {
  id: string;
  name: string;
  spec: string;
  fileName: string;
  /** Download URL; null for the bundled net (only downloaded from fallbackUrl if missing). */
  url: string | null;
  fallbackUrl?: string;
  bytes: number;
  category: Lc0NetCategory;
  bundled?: boolean;
  /** Verified published Elo only (omitted when no official/benchmark Elo exists). */
  elo?: number;
}

const MAIA = "https://github.com/CSSLab/maia-chess/raw/master/maia_weights";
const CONTRIB = "https://storage.lczero.org/files/networks-contrib";
const DKAPPE = "https://github.com/dkappe/leela-chess-weights";

export const LC0_BUNDLED_NET_FILE = "128x10.T17.6-swa-20000.pb.gz";

const CATEGORY_RANK: Record<Lc0NetCategory, number> = {
  medium: 0,
  large: 1,
  small: 2,
  fun: 3,
};

const ALL_CURATED_NETS: Lc0CuratedNet[] = [
  // Medium (5–10 MB)
  {
    id: "bundled-128x10-t17",
    name: "128x10 T17.6 (默认)",
    spec: "128x10 · 均衡",
    fileName: LC0_BUNDLED_NET_FILE,
    url: null,
    // Byte-identical copy (LD2) on the official Lc0 storage, used only if the bundled file is missing.
    fallbackUrl: `${CONTRIB}/LD2.pb.gz`,
    bytes: 6366549,
    category: "medium",
    bundled: true,
  },
  {
    id: "net-744706",
    name: "744706 (T79) 128x10",
    spec: "128x10 · 较新训练",
    fileName: "744706.pb.gz",
    url: `${CONTRIB}/744706.pb.gz`,
    bytes: 6358051,
    category: "medium",
  },
  {
    id: "t70-703810",
    name: "703810 (T70) 128x10",
    spec: "128x10 · T70 最终网",
    fileName: "703810.pb.gz",
    url: "https://storage.lczero.org/files/networks/b30e742bcfd905815e0e7dbd4e1bafb41ade748f85d006b8e28758f1a3107ae3",
    // Verified CCRL 40/15 main list: Lc0 0.26.2 w703810 64-bit = 3143 Elo (±20, 504 games)
    elo: 3143,
    bytes: 6433429,
    category: "medium",
  },
  {
    id: "t73-rl",
    name: "T73 RL 128x14",
    spec: "128x14 · 强化学习",
    fileName: "T73_RL.2-10000.pb.gz",
    url: `${CONTRIB}/T73_RL.2-10000`,
    bytes: 8591264,
    category: "medium",
  },
  // Large (> 10 MB)
  {
    id: "j64-210",
    name: "J64-210 192x16",
    spec: "192x16 · 大型",
    fileName: "J64-210.pb.gz",
    url: `${CONTRIB}/jhorthos/J64-210`,
    bytes: 20339950,
    category: "large",
  },
  {
    id: "lj1-50",
    name: "LJ1-50 192x20",
    spec: "192x20 · 大型",
    fileName: "LJ1-50.pb.gz",
    url: `${CONTRIB}/jhorthos/LJ1-50`,
    bytes: 26958505,
    category: "large",
  },
  {
    id: "t60b-7-135",
    name: "T60B.7-135 320x24",
    spec: "320x24 · T60 系列",
    fileName: "T60B.7-135.pb.gz",
    url: `${CONTRIB}/jhorthos/T60B.7-135`,
    bytes: 79421233,
    category: "large",
  },
  // Fun: Maia human-style nets (64x6 SE-ResNet) + dkappe/leela-chess-weights verified style nets
  ...[1100, 1200, 1300, 1400, 1500, 1600, 1700, 1800, 1900].map((elo, i) => ({
    id: `maia-${elo}`,
    name: `Maia ${elo}`,
    spec: "64x6 · 人类风格",
    fileName: `maia-${elo}.pb.gz`,
    url: `${MAIA}/maia-${elo}.pb.gz`,
    elo,
    bytes: [1313193, 1249692, 1244431, 1328977, 1258199, 1313870, 1313415, 1289431, 1262607][i],
    category: "fun" as const,
  })),
  {
    id: "dkappe-badgyal-8",
    name: "Bad Gyal 8",
    spec: "dkappe · 激进战术风格",
    fileName: "badgyal-8.pb.gz",
    url: `${DKAPPE}/files/3799966/badgyal-8.pb.gz`,
    bytes: 6521107,
    category: "fun",
  },
  {
    id: "dkappe-goodgyal-7",
    name: "Good Gyal 7",
    spec: "dkappe · 稳健局面风格",
    fileName: "goodgyal-7.pb.gz",
    url: `${DKAPPE}/files/3528155/goodgyal-7.pb.gz`,
    bytes: 20640654,
    category: "fun",
  },
  {
    id: "dkappe-evilgyal-6",
    name: "Evil Gyal 6",
    spec: "dkappe · 锐利反和风格",
    fileName: "evilgyal-6.pb.gz",
    url: `${DKAPPE}/files/3468575/evilgyal-6.pb.gz`,
    bytes: 1056477,
    category: "fun",
  },
  {
    id: "dkappe-meangirl-8",
    name: "Mean Girl 8",
    spec: "dkappe · 超轻量激进风格",
    fileName: "meangirl-8.pb.gz",
    url: `${DKAPPE}/releases/download/mean-girl-8/meangirl-8.pb.gz`,
    bytes: 746615,
    category: "fun",
  },
  {
    id: "dkappe-tinygyal-8",
    name: "Tiny Gyal 8",
    spec: "dkappe · 极简轻量趣味网",
    fileName: "tinygyal-8.pb.gz",
    url: `${DKAPPE}/files/4432261/tinygyal-8.pb.gz`,
    bytes: 430158,
    category: "fun",
  },
  {
    id: "dkappe-littleender",
    name: "LittleEnder",
    spec: "dkappe · 残局强化 SE 网",
    fileName: "le.pb.gz",
    url: `${DKAPPE}/releases/download/LittleEnder/le.pb.gz`,
    bytes: 6498738,
    category: "fun",
  },
  {
    id: "dkappe-mediumender",
    name: "MediumEnder",
    spec: "dkappe · 大型残局强化网",
    fileName: "me.pb.gz",
    url: `${DKAPPE}/releases/download/MediumEnder/me.pb.gz`,
    bytes: 20451757,
    category: "fun",
  },
];

const MB = 1024 * 1024;

// Bundled default net first, then Medium, Large, Small, Fun (stable within each category).
export const LC0_CURATED_NETS: Lc0CuratedNet[] = [...ALL_CURATED_NETS].sort((a, b) => {
  if (Boolean(a.bundled) !== Boolean(b.bundled)) return a.bundled ? -1 : 1;
  return CATEGORY_RANK[a.category] - CATEGORY_RANK[b.category];
});

export function formatNetSize(bytes: number): string {
  return (bytes / MB).toFixed(1) + " MB";
}

export function baseName(path: string): string {
  const clean = path.split(/[?#]/)[0];
  return clean.split(/[\\/]/).filter(Boolean).pop() ?? clean;
}
