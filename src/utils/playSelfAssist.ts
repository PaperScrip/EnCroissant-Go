import { produce } from "immer";
import { commands, type BestMoves } from "@/bindings";
import { usableEngines } from "@/utils/stockfishNnue";
import type { TreeStore } from "@/state/store/tree";
import { ANNOTATION_INFO, type Annotation } from "@/utils/annotation";
import { positionFromFen } from "@/utils/chessops";
import type { LocalEngine } from "@/utils/engines";
import { getWinChance, normalizeScore } from "@/utils/score";
import { getNodeAtPath } from "@/utils/treeReducer";

function pickAssistEngine(all: LocalEngine[]): LocalEngine | null {
  const engines = usableEngines(all);
  if (engines.length === 0) return null;
  const sf = engines.find(
    (e) =>
      e.name.toLowerCase().includes("stockfish") ||
      e.path.toLowerCase().includes("stockfish"),
  );
  return sf ?? engines[0];
}

function classifyMove(
  beforeScore: BestMoves["score"]["value"],
  afterScore: BestMoves["score"]["value"],
  color: "white" | "black",
  beforeBest: BestMoves[],
): Annotation {
  const beforeCp = normalizeScore(beforeScore, color);
  const afterCp = normalizeScore(afterScore, color);
  const delta = getWinChance(beforeCp) - getWinChance(afterCp);
  if (delta >= 20) return "??";
  if (delta >= 10) return "?";
  if (delta >= 5) return "?!";
  if (delta <= 1 && beforeBest.length >= 2) {
    const secondCp = normalizeScore(beforeBest[1].score.value, color);
    if (getWinChance(beforeCp) - getWinChance(secondCp) >= 15) {
      return "!";
    }
  }
  return "";
}

/**
 * Evaluates ONLY the human player's just-played move (at `movePath`) and writes
 * the score + move classification annotation onto that node alone.
 * Never annotates opponent moves and never writes recommendation/best-move arrows.
 */
export async function evaluateSelfMoveOnly(opts: {
  taskId: string;
  store: TreeStore;
  movePath: number[];
  engines: LocalEngine[];
}): Promise<void> {
  const { taskId, store, movePath, engines } = opts;
  if (movePath.length === 0) return;

  const chosen = pickAssistEngine(engines);
  if (!chosen) return;

  const state = store.getState();
  const prevPath = movePath.slice(0, -1);
  const prevNode = getNodeAtPath(state.root, prevPath);
  const curNode = getNodeAtPath(state.root, movePath);
  if (!prevNode || !curNode || !curNode.move) return;

  const [posBefore] = positionFromFen(prevNode.fen);
  if (!posBefore) return;
  const moveColor = posBefore.turn;

  const uciOpts = (chosen.settings ?? []).map((s) => ({
    name: s.name,
    value: s.value?.toString() ?? "",
  }));

  const { makeUci } = await import("chessops");
  const uciMove = makeUci(curNode.move);

  const res = await commands.analyzeGame(
    taskId,
    chosen.path,
    { t: "Time", c: 250 },
    {
      fen: prevNode.fen,
      moves: [uciMove],
      annotateNovelties: false,
      referenceDb: null,
      reversed: false,
    },
    uciOpts,
  );

  if (res.status !== "ok" || !Array.isArray(res.data) || res.data.length === 0) return;

  const beforeBest: BestMoves[] = res.data[0]?.best ?? [];
  const afterBest: BestMoves[] = res.data[1]?.best ?? [];
  const afterScore = afterBest[0]?.score ?? null;

  let annotation: Annotation = "";
  if (beforeBest.length > 0 && afterBest.length > 0) {
    annotation = classifyMove(
      beforeBest[0].score.value,
      afterBest[0].score.value,
      moveColor,
      beforeBest,
    );
  }

  store.setState(
    produce(store.getState(), (draft) => {
      const target = getNodeAtPath(draft.root, movePath);
      if (!target) return;
      if (afterScore) {
        target.score = afterScore;
      }
      if (annotation && !target.annotations.includes(annotation)) {
        target.annotations = [...target.annotations, annotation].sort((a, b) =>
          ANNOTATION_INFO[a].nag > ANNOTATION_INFO[b].nag ? 1 : -1,
        );
      }
      // Explicitly ensure no recommendation/hint arrows are ever attached
      delete target.watchRec;
    }),
  );
}
