import { Badge, Button, Group, Paper, Progress, Stack, Text } from "@mantine/core";
import { IconX } from "@tabler/icons-react";
import { makeSquare, makeUci, parseUci } from "chessops";
import { normalizeMove } from "chessops/chess";
import { produce } from "immer";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import { commands, type MoveAnalysis } from "@/bindings";
import { useProgress } from "@/hooks/useProgress";
import {
  enginesAtom,
  watchQuickReportDepthAtom,
  watchQuickReportEnabledAtom,
  watchQuickReportEngineAtom,
} from "@/state/atoms";
import type { TreeStore } from "@/state/store/tree";
import { positionFromFen } from "@/utils/chessops";
import type { LocalEngine } from "@/utils/engines";
import {
  lc0AnalysisWeightsAtom,
  resolveLc0AnalysisWeights,
  withLc0AnalysisWeights,
} from "@/utils/lc0AnalysisWeights";
import { isLc0Engine } from "@/utils/rodentPersonalities";
import { isStockfishMissingNnue, usableEngines, SF_NNUE_MISSING_MESSAGE } from "@/utils/stockfishNnue";
import { notifications } from "@mantine/notifications";
import type { TreeNode } from "@/utils/treeReducer";

function pickQuickReportEngine(all: LocalEngine[], configuredId: string): LocalEngine | null {
  const locals = usableEngines(all);
  if (locals.length === 0) return null;
  if (configuredId) {
    const exact = locals.find((e) => e.id === configuredId);
    if (exact) return exact;
  }
  const sf = locals.find(
    (e) =>
      e.name.toLowerCase().includes("stockfish") ||
      e.path.toLowerCase().includes("stockfish"),
  );
  return sf ?? locals[0];
}

function normalizeBestUci(fen: string, rawUci: string): { orig: string; dest: string; norm: string } | null {
  const [pos] = positionFromFen(fen);
  const parsed = parseUci(rawUci);
  if (!pos || !parsed) return null;
  const norm = normalizeMove(pos, parsed);
  if ("from" in norm && "to" in norm) {
    return {
      orig: makeSquare(norm.from),
      dest: makeSquare(norm.to),
      norm: makeUci(norm),
    };
  }
  return null;
}

function applyWatchRecArrows(store: TreeStore, analysis: MoveAnalysis[]) {
  store.setState(
    produce(store.getState(), (draft) => {
      let cur: TreeNode | undefined = draft.root;
      let idx = 0;
      while (cur && cur.children.length > 0 && idx < analysis.length) {
        const parentBest = analysis[idx]?.best?.[0];
        const nextNode: TreeNode = cur.children[0];
        if (parentBest && parentBest.uciMoves.length > 0 && nextNode.move) {
          const rec = normalizeBestUci(cur.fen, parentBest.uciMoves[0]);
          const playedUci = makeUci(nextNode.move);
          if (rec && rec.norm !== playedUci) {
            nextNode.watchRec = { orig: rec.orig, dest: rec.dest };
          } else {
            delete nextNode.watchRec;
          }
        }
        cur = nextNode;
        idx++;
      }
    }),
  );
}

export interface QuickReportRequest {
  initialFen: string;
  uciMoves: string[];
}

/**
 * Floating non-blocking Quick Report popup for mid-game spectator joins.
 * Shows progress bar and Cancel button; never blocks the initial board load.
 */
export function WatchQuickReportModal({
  tabId,
  store,
  request,
  onDone,
}: {
  tabId: string;
  store: TreeStore;
  request: QuickReportRequest | null;
  onDone: () => void;
}) {
  const enabled = useAtomValue(watchQuickReportEnabledAtom);
  const configuredEngineId = useAtomValue(watchQuickReportEngineAtom);
  const depth = useAtomValue(watchQuickReportDepthAtom);
  const engines = useAtomValue(enginesAtom);
  const lc0AnalysisWeights = useAtomValue(lc0AnalysisWeightsAtom);

  const taskId = `watch_quick_${tabId}`;
  const { progress, clear: clearProgress } = useProgress(taskId);
  const [running, setRunning] = useState(false);
  const [engineLabel, setEngineLabel] = useState("");
  const canceledRef = useRef(false);
  const startedKeyRef = useRef<string | null>(null);
  const onDoneRef = useRef(onDone);
  const enginesRef = useRef(engines);
  const lc0WeightsRef = useRef(lc0AnalysisWeights);
  useEffect(() => {
    onDoneRef.current = onDone;
    enginesRef.current = engines;
    lc0WeightsRef.current = lc0AnalysisWeights;
  }, [onDone, engines, lc0AnalysisWeights]);

  const handleCancel = useCallback(() => {
    canceledRef.current = true;
    startedKeyRef.current = null;
    setRunning(false);
    clearProgress();
    void commands.cancelAnalysis(taskId).catch(() => {});
    onDoneRef.current();
  }, [taskId, clearProgress]);

  useEffect(() => {
    if (!request) {
      startedKeyRef.current = null;
      setRunning(false);
      return;
    }
    if (!enabled || request.uciMoves.length === 0) {
      startedKeyRef.current = null;
      setRunning(false);
      onDoneRef.current();
      return;
    }

    const reqKey = `${tabId}:${request.initialFen}:${request.uciMoves.length}:${configuredEngineId}:${depth}`;
    if (startedKeyRef.current === reqKey) return;

    const locals = (enginesRef.current ?? []).filter((e): e is LocalEngine => e.type === "local");
    const chosen = pickQuickReportEngine(locals, configuredEngineId);
    if (!chosen) {
      if (locals.some(isStockfishMissingNnue)) {
        notifications.show({ id: "sf-nnue-quick-report", color: "orange", message: SF_NNUE_MISSING_MESSAGE });
      }
      onDoneRef.current();
      return;
    }

    if (
      configuredEngineId
        ? locals.some((e) => e.id === configuredEngineId && isStockfishMissingNnue(e))
        : locals.some(isStockfishMissingNnue)
    ) {
      notifications.show({
        id: "sf-nnue-quick-report",
        color: "orange",
        message: "Stockfish 19 尚未下载 NNUE，快速 Report 已改用 " + chosen.name + "。",
      });
    }

    startedKeyRef.current = reqKey;
    canceledRef.current = false;
    clearProgress();
    setEngineLabel(chosen.name);
    setRunning(true);

    let disposed = false;
    (async () => {
      try {
        let uciOpts = (chosen.settings ?? []).map((s) => ({
          name: s.name,
          value: s.value?.toString() ?? "",
        }));
        if (isLc0Engine(chosen)) {
          try {
            uciOpts = withLc0AnalysisWeights(
              uciOpts,
              await resolveLc0AnalysisWeights(lc0WeightsRef.current),
            );
          } catch {
            // fallback to bundled net
          }
        }
        const safeDepth = Math.max(2, Math.min(24, Number(depth) || 8));
        const res = await commands.analyzeGame(
          taskId,
          chosen.path,
          { t: "Depth", c: safeDepth },
          {
            annotateNovelties: false,
            fen: request.initialFen,
            referenceDb: null,
            reversed: false,
            moves: request.uciMoves,
          },
          uciOpts,
        );
        if (disposed || canceledRef.current) return;
        if (res.status === "ok" && Array.isArray(res.data) && res.data.length > 0) {
          store.getState().addAnalysis(res.data, { showVariations: false });
          applyWatchRecArrows(store, res.data);
        }
      } catch (err) {
        console.warn("Quick watch report failed:", err);
      } finally {
        if (!disposed) {
          setRunning(false);
          startedKeyRef.current = null;
          onDoneRef.current();
        }
      }
    })();

    return () => {
      disposed = true;
      startedKeyRef.current = null;
      if (!canceledRef.current) {
        canceledRef.current = true;
        void commands.cancelAnalysis(taskId).catch(() => {});
      }
    };
  }, [request, enabled, configuredEngineId, depth, tabId, taskId, store, clearProgress]);

  if (!running || !request || !enabled) return null;

  const pct = Math.max(0, Math.min(100, Math.round(progress)));

  return (
    <Paper
      shadow="lg"
      radius="md"
      p="sm"
      withBorder
      className="watch-quick-report-popup"
      data-testid="watch-quick-report-popup"
      style={{
        position: "fixed",
        right: 16,
        bottom: 16,
        width: 300,
        maxWidth: "calc(100vw - 32px)",
        zIndex: 450,
        background: "var(--mantine-color-body)",
      }}
    >
      <Stack gap={6}>
        <Group justify="space-between" wrap="nowrap" gap="xs">
          <Group gap={6} wrap="nowrap">
            <Text size="xs" fw={700}>
              快速 Report 补全评注
            </Text>
            <Badge size="xs" variant="light">
              {engineLabel || "引擎"} · D{depth}
            </Badge>
          </Group>
          <Text size="xs" fw={600} c="dimmed">
            {pct}%
          </Text>
        </Group>
        <Progress value={pct} size="sm" radius="xl" animated striped />
        <Group justify="space-between" align="center">
          <Text size="xs" c="dimmed">
            已走 {request.uciMoves.length} 步
          </Text>
          <Button
            size="compact-xs"
            color="red"
            variant="light"
            leftSection={<IconX size="0.8rem" />}
            onClick={handleCancel}
            data-testid="watch-quick-report-cancel"
          >
            取消
          </Button>
        </Group>
      </Stack>
    </Paper>
  );
}
