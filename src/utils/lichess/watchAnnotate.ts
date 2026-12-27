import { getWatchLiveSans } from "./watch";
import { makeSquare, makeUci, type Move, parseUci } from "chessops";
import { type Chess, normalizeMove } from "chessops/chess";
import { produce } from "immer";
import type { BestMoves } from "@/bindings";
import { commands } from "@/bindings";
import type { TreeStore } from "@/state/store/tree";
import { type Annotation, ANNOTATION_INFO } from "@/utils/annotation";
import { positionFromFen } from "@/utils/chessops";
import { getAnnotation } from "@/utils/score";
import type { TreeNode } from "@/utils/treeReducer";

export interface WatchEngine {
  id: string;
  type: string;
  path?: string;
  settings: { name: string; value: unknown }[];
}

interface PosAnalysis {
  best: BestMoves[];
  /** true when captured from the live engine while that position was current */
  live: boolean;
}

function pieceValue(role: string): number {
  switch (role) {
    case "pawn":
      return 90;
    case "knight":
    case "bishop":
      return 300;
    case "rook":
      return 500;
    case "queen":
      return 1000;
    default:
      return 0;
  }
}

function countMaterial(pos: ReturnType<typeof positionFromFen>[0]): number {
  if (!pos) return 0;
  if (pos.isCheckmate()) return -10000;
  let white = 0;
  let black = 0;
  for (const [, piece] of pos.board) {
    const v = pieceValue(piece.role);
    if (piece.color === "white") white += v;
    else black += v;
  }
  return pos.turn === "white" ? white - black : black - white;
}

function qsearch(
  pos: NonNullable<ReturnType<typeof positionFromFen>[0]>,
  alpha: number,
  beta: number,
): number {
  const standPat = countMaterial(pos);
  if (standPat >= beta) return beta;
  if (alpha < standPat) alpha = standPat;
  const captures: { move: Parameters<typeof pos.play>[0]; value: number }[] = [];
  for (const [from, dests] of pos.allDests()) {
    const piece = pos.board.get(from);
    if (!piece) continue;
    for (const to of dests) {
      const target = pos.board.get(to);
      const ep = piece.role === "pawn" && !target && to !== from && to % 8 !== from % 8;
      if (!target && !ep) continue;
      const value = target ? pieceValue(target.role) : 90;
      const promo = piece.role === "pawn" && (to < 8 || to >= 56);
      if (promo) {
        for (const promotion of ["queen", "rook", "bishop", "knight"] as const) {
          captures.push({ move: { from, to, promotion }, value });
        }
      } else {
        captures.push({ move: { from, to }, value });
      }
    }
  }
  captures.sort((a, b) => b.value - a.value);
  for (const c of captures) {
    const next = pos.clone();
    next.play(c.move);
    const score = -qsearch(next, -beta, -alpha);
    if (score >= beta) return beta;
    if (score > alpha) alpha = score;
  }
  return alpha;
}

function naiveEval(pos: NonNullable<ReturnType<typeof positionFromFen>[0]>): number {
  let best = Number.NEGATIVE_INFINITY;
  for (const [from, dests] of pos.allDests()) {
    for (const to of dests) {
      const piece = pos.board.get(from);
      const promo = piece?.role === "pawn" && (to < 8 || to >= 56);
      const moves = promo
        ? (["queen", "rook", "bishop", "knight"] as const).map((promotion) => ({
            from,
            to,
            promotion,
          }))
        : [{ from, to }];
      for (const m of moves) {
        const next = pos.clone();
        next.play(m);
        best = Math.max(best, -qsearch(next, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY));
      }
    }
  }
  return best;
}

/** Same sacrifice heuristic as the Rust report (prev material eval dropped by > 100). */
export function isSacrifice(prevFen: string, nextFen: string): boolean {
  const [prev] = positionFromFen(prevFen);
  const [next] = positionFromFen(nextFen);
  if (!prev || !next) return false;
  const prevEval = naiveEval(prev);
  const curEval = -naiveEval(next);
  return prevEval > curEval + 100;
}

/**
 * Nodes of the spectated game's live line. Follows the recorded live moves by SAN so
 * that moves the spectator played (side variations) are never mistaken for game moves.
 * Falls back to children[0] when the tab has no recorded live line.
 */
function mainLine(root: TreeNode, liveSans: string[] | null = null): TreeNode[] {
  const nodes = [root];
  let node = root;
  if (liveSans) {
    for (const san of liveSans) {
      const i = node.children.findIndex((c) => c.san === san);
      if (i < 0) break;
      node = node.children[i];
      nodes.push(node);
    }
    return nodes;
  }
  while (node.children.length > 0) {
    node = node.children[0];
    nodes.push(node);
  }
  return nodes;
}

function canonicalUci(pos: Chess | null, move: Move): string {
  return makeUci(pos ? normalizeMove(pos, move) : move);
}

function sameMove(a: string, b: string): boolean {
  if (a === b) return true;
  return a.slice(0, 4) === b.slice(0, 4) && (a[4] ?? "") === (b[4] ?? "");
}

function sameMoveInPos(pos: Chess | null, a: Move | null, b: Move | null): boolean {
  if (!a || !b) return false;
  return sameMove(canonicalUci(pos, a), canonicalUci(pos, b));
}

function matchesMainLinePrefix(nodes: TreeNode[], moves: string[]): boolean {
  if (moves.length >= nodes.length) return false;
  const [pos] = positionFromFen(nodes[0].fen);
  for (let i = 0; i < moves.length; i++) {
    const nodeMove = nodes[i + 1].move;
    const engineMove = parseUci(moves[i]);
    if (!nodeMove || !engineMove) return false;
    if (!sameMoveInPos(pos, nodeMove, engineMove)) return false;
    pos?.play(nodeMove);
  }
  return true;
}

/** Converts a UCI move to board arrow endpoints, mapping king-onto-rook castling to the king's landing square. */
function recArrowForMove(pos: Chess | null, bestUci: string): { orig: string; dest: string } | null {
  const m = parseUci(bestUci);
  if (!m || !("from" in m)) return null;
  const orig = makeSquare(m.from);
  let dest = makeSquare(m.to);
  if (pos) {
    const piece = pos.board.get(m.from);
    const target = pos.board.get(m.to);
    if (piece?.role === "king" && target?.role === "rook" && target.color === piece.color) {
      const rank = piece.color === "white" ? "1" : "8";
      dest = (m.to > m.from ? "g" : "c") + rank;
    }
  }
  return orig && dest ? { orig, dest } : null;
}

/**
 * Adds Report-style annotations and engine-recommendation arrows to a spectated game
 * while an analysis engine is enabled. Uses the live engine's output directly; only
 * falls back to a single-position background search if a fast move was skipped.
 */
export class WatchAnnotator {
  private store: TreeStore;
  private tabId: string;
  private engine: WatchEngine | null = null;
  private analyses = new Map<number, PosAnalysis>();
  private frozen = new Set<number>();
  private appliedAuto = new Map<number, Annotation>();
  private pendingFrom: number | null = null;
  private stopped = false;
  private working = false;
  private bgSeq = 0;
  private lc0Weights:
    | ((base: { name: string; value: string }[]) => Promise<{ name: string; value: string }[]>)
    | null = null;

  private line(root: TreeNode): TreeNode[] {
    return mainLine(root, getWatchLiveSans(this.tabId));
  }

  constructor(store: TreeStore, tabId: string) {
    this.store = store;
    this.tabId = tabId;
  }

  setLc0WeightsResolver(
    fn: (base: { name: string; value: string }[]) => Promise<{ name: string; value: string }[]>,
  ) {
    this.lc0Weights = fn;
  }

  stop() {
    this.stopped = true;
    void commands.cancelAnalysis(`watch_annotate_${this.tabId}`).catch(() => {});
  }

  /** Called when the first enabled engine changes (null = none enabled). */
  setEngine(engine: WatchEngine | null) {
    const prev = this.engine?.id ?? null;
    const next = engine?.id ?? null;
    this.engine = engine;
    if (next && next !== prev) {
      const len = this.line(this.store.getState().root).length - 1;
      this.pendingFrom = len;
      this.analyses.clear();
      this.frozen.clear();
      this.appliedAuto.clear();
    }
    if (!next) {
      this.pendingFrom = null;
    }
    void this.process();
  }

  /** Live engine output for a position along the main line. */
  recordLive(engineId: string, searchingMoves: string[], best: BestMoves[]) {
    if (this.stopped || !this.engine || engineId !== this.engine.id || best.length === 0) return;
    const nodes = this.line(this.store.getState().root);
    if (!matchesMainLinePrefix(nodes, searchingMoves)) return;
    const ply = searchingMoves.length;
    if (this.pendingFrom === null || ply < this.pendingFrom) return;
    // Once the following move has been frozen, keep the snapshot before that move stable.
    if (this.frozen.has(ply + 1)) return;
    this.analyses.set(ply, { best, live: true });
    this.applyReady();
  }

  onTreeChange() {
    void this.process();
  }

  private async process() {
    if (this.stopped || !this.engine || this.pendingFrom === null) return;
    this.applyReady();
    if (this.working) return;
    this.working = true;
    try {
      while (!this.stopped && this.engine && this.pendingFrom !== null) {
        const nodes = this.line(this.store.getState().root);
        const last = nodes.length - 1;
        // If a large burst of historical moves arrived before any analysis existed,
        // don't launch excessive background searches; start from the recent tail.
        if (this.analyses.size === 0 && last - this.pendingFrom > 4) {
          this.pendingFrom = last;
          break;
        }
        // Only run background search for skipped earlier plies (strictly before last);
        // the live engine is already analyzing the current latest position.
        let missing = -1;
        const start = Math.max(this.pendingFrom, last - 4);
        for (let ply = start; ply < last; ply++) {
          if (!this.analyses.has(ply) && !this.isTerminal(nodes[ply])) {
            missing = ply;
            break;
          }
        }
        if (missing < 0) break;
        const ok = await this.backgroundAnalyse(nodes[missing], missing);
        if (!ok) break;
        this.applyReady();
      }
    } finally {
      this.working = false;
    }
  }

  private isTerminal(node: TreeNode) {
    const [pos] = positionFromFen(node.fen);
    return !pos || pos.isEnd();
  }

  private async backgroundAnalyse(node: TreeNode, ply: number): Promise<boolean> {
    const engine = this.engine;
    if (!engine || engine.type !== "local" || !engine.path) return false;
    let extra = engine.settings.map((s) => ({ name: s.name, value: s.value?.toString() ?? "" }));
    if (this.lc0Weights && /lc0/i.test(engine.path + engine.id)) {
      try {
        extra = await this.lc0Weights(extra);
      } catch {
        // backend falls back to bundled net
      }
    }
    const seq = ++this.bgSeq;
    try {
      // Analyze only this single position (moves: []) to avoid redundant full-game searches.
      const res = await commands.analyzeGame(
        `watch_annotate_${this.tabId}`,
        engine.path,
        { t: "Time", c: 300 },
        {
          fen: node.fen,
          moves: [],
          annotateNovelties: false,
          referenceDb: null,
          reversed: false,
        },
        extra,
      );
      if (this.stopped || seq !== this.bgSeq || this.engine?.id !== engine.id) return false;
      if (res.status !== "ok") return false;
      const entry = res.data[res.data.length - 1];
      if (!entry || entry.best.length === 0) return false;
      if (!this.analyses.has(ply)) this.analyses.set(ply, { best: entry.best, live: false });
      return true;
    } catch {
      return false;
    }
  }

  private applyReady() {
    if (!this.engine || this.pendingFrom === null) return;
    const nodes = this.line(this.store.getState().root);
    const last = nodes.length - 1;
    type Patch = {
      index: number;
      prevAuto: Annotation | null;
      annotation: Annotation | null;
      score: BestMoves["score"] | null;
      rec: { orig: string; dest: string } | null;
      freeze: boolean;
    };
    const patches: Patch[] = [];
    for (let i = this.pendingFrom + 1; i <= last; i++) {
      if (this.frozen.has(i)) continue;
      const before = this.analyses.get(i - 1);
      if (!before) continue;
      const after = this.analyses.get(i);
      const terminal = this.isTerminal(nodes[i]);

      const [prevPos] = positionFromFen(nodes[i - 1].fen);
      const playedMove = nodes[i].move;
      const bestUci = before.best[0]?.uciMoves[0];
      const bestMove = bestUci ? parseUci(bestUci) : null;
      let rec: Patch["rec"] = null;
      if (playedMove && bestUci && bestMove && !sameMoveInPos(prevPos, playedMove, bestMove)) {
        rec = recArrowForMove(prevPos, bestUci);
      }

      if (!after && !terminal) {
        const cur = nodes[i].watchRec;
        if ((cur?.orig ?? null) !== (rec?.orig ?? null) || (cur?.dest ?? null) !== (rec?.dest ?? null)) {
          patches.push({
            index: i,
            prevAuto: null,
            annotation: null,
            score: null,
            rec,
            freeze: false,
          });
        }
        continue;
      }

      let annotation: Annotation = "";
      let score: Patch["score"] = null;
      if (after) {
        const prevprev = i >= 2 ? (this.analyses.get(i - 2)?.best[0]?.score.value ?? null) : null;
        const color = nodes[i].halfMoves % 2 === 1 ? "white" : "black";
        annotation = getAnnotation(
          prevprev,
          before.best[0]?.score.value ?? null,
          after.best[0].score.value,
          color,
          before.best,
          isSacrifice(nodes[i - 1].fen, nodes[i].fen),
          nodes[i].san || "",
        );
        score = after.best[0].score;
      }

      const freeze = (Boolean(after) && i < last) || terminal;
      const prevAuto = this.appliedAuto.get(i) ?? null;
      patches.push({ index: i, prevAuto, annotation, score, rec, freeze });
      if (annotation) this.appliedAuto.set(i, annotation);
      else this.appliedAuto.delete(i);
      if (freeze) this.frozen.add(i);
    }
    if (patches.length === 0) return;

    const state = this.store.getState();
    const next = produce(state, (draft) => {
      const list = this.line(draft.root as TreeNode);
      for (const p of patches) {
        const node = list[p.index];
        if (!node) continue;
        if (p.score) node.score = p.score;
        if (p.annotation !== null) {
          if (p.prevAuto && p.prevAuto !== p.annotation) {
            node.annotations = node.annotations.filter((a) => a !== p.prevAuto);
          }
          if (p.annotation && !node.annotations.includes(p.annotation)) {
            node.annotations = [...node.annotations, p.annotation].sort((a, b) =>
              ANNOTATION_INFO[a].nag > ANNOTATION_INFO[b].nag ? 1 : -1,
            );
          }
        }
        node.watchRec = p.rec;
      }
    });
    this.store.setState(next);
  }
}

const annotators = new Map<string, WatchAnnotator>();

export function getWatchAnnotator(tabId: string | undefined | null): WatchAnnotator | null {
  if (!tabId) return null;
  return annotators.get(tabId) ?? null;
}

export function setWatchAnnotator(tabId: string, annotator: WatchAnnotator | null) {
  if (annotator) annotators.set(tabId, annotator);
  else annotators.delete(tabId);
}
