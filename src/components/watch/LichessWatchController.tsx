import { atom, useAtomValue, useStore as useJotaiStore } from "jotai";
import { useCallback, useContext, useEffect, useMemo, useState } from "react";
import {
  enginesAtom,
  tabEngineSettingsFamily,
  tabsAtom,
  watchStatesAtom,
} from "@/state/atoms";
import {
  lc0AnalysisWeightsAtom,
  resolveLc0AnalysisWeights,
  withLc0AnalysisWeights,
} from "@/utils/lc0AnalysisWeights";
import {
  getWatchLiveSans,
  getWatchTab,
  liveLinePath,
  setWatchSession,
  WatchSession,
  type WatchUiState,
} from "@/utils/lichess/watch";
import {
  setWatchAnnotator,
  WatchAnnotator,
  type WatchEngine,
} from "@/utils/lichess/watchAnnotate";
import type { TreeNode } from "@/utils/treeReducer";
import { TreeStateContext } from "../common/TreeStateContext";
import { ChessComWatchSession } from "@/utils/chess.com/watch";
import { type QuickReportRequest, WatchQuickReportModal } from "./WatchQuickReportModal";

function mainLineLen(root: TreeNode, tabId: string): number {
  const live = getWatchLiveSans(tabId);
  if (live) return liveLinePath(root, live).length;
  let n = 0;
  let cur = root;
  while (cur.children.length > 0) {
    n++;
    cur = cur.children[0];
  }
  return n;
}

function WatchEngineTracker({
  tabId,
  annotator,
}: {
  tabId: string;
  annotator: WatchAnnotator;
}) {
  const firstEnabledAtom = useMemo(
    () =>
      atom<WatchEngine | null>((get) => {
        const engines = get(enginesAtom);
        if (!Array.isArray(engines)) return null;
        for (const e of engines) {
          if (!e.loaded) continue;
          const settings = get(
            tabEngineSettingsFamily({
              engineId: e.id,
              defaultSettings: e.settings ?? undefined,
              defaultGo: e.go ?? undefined,
              tab: tabId,
            }),
          );
          if (settings.enabled) {
            return {
              id: e.id,
              type: e.type,
              path: e.type === "local" ? e.path : undefined,
              settings: settings.settings ?? [],
            };
          }
        }
        return null;
      }),
    [tabId],
  );

  const activeEngine = useAtomValue(firstEnabledAtom);
  const engineKey = activeEngine ? `${activeEngine.id}:${JSON.stringify(activeEngine.settings)}` : "";

  useEffect(() => {
    annotator.setEngine(activeEngine);
  }, [annotator, engineKey]);

  return null;
}

/** Connects a spectator tab to the Lichess game stream while the tab is visible. */
export function LichessWatchController({ tabId }: { tabId: string }) {
  const store = useContext(TreeStateContext)!;
  const jotai = useJotaiStore();
  const [annotator, setAnnotator] = useState<WatchAnnotator | null>(null);
  const [quickReportReq, setQuickReportReq] = useState<QuickReportRequest | null>(null);
  const handleQuickReportDone = useCallback(() => setQuickReportReq(null), []);

  const [regTick, setRegTick] = useState(0);
  useEffect(() => {
    const onReg = () => setRegTick((n) => n + 1);
    window.addEventListener("ec-watch-registered", onReg);
    return () => window.removeEventListener("ec-watch-registered", onReg);
  }, []);

  useEffect(() => {
    const info = getWatchTab(tabId);
    if (!info) return;
    const update = (patch: Partial<WatchUiState>) => {
      jotai.set(watchStatesAtom, (prev) => {
        const base: WatchUiState = prev[tabId] ?? {
          gameId: info.gameId,
          paused: false,
          status: "connecting",
          result: null,
          saved: null,
          plies: 0,
        };
        return { ...prev, [tabId]: { ...base, ...patch } };
      });
    };
    update({ status: "connecting" });

    const liveAnnotator = new WatchAnnotator(store, tabId);
    liveAnnotator.setLc0WeightsResolver(async (baseOpts) => {
      const weights = jotai.get(lc0AnalysisWeightsAtom);
      return withLc0AnalysisWeights(baseOpts, await resolveLc0AnalysisWeights(weights));
    });
    setWatchAnnotator(tabId, liveAnnotator);
    setAnnotator(liveAnnotator);

    let lastLen = mainLineLen(store.getState().root, tabId);
    const unsubTree = store.subscribe((state) => {
      const len = mainLineLen(state.root, tabId);
      if (len !== lastLen) {
        lastLen = len;
        liveAnnotator.onTreeChange();
      }
    });

    const setTabName = (name: string) => {
      jotai.set(tabsAtom, (prev) =>
        prev.map((t) => (t.value === tabId && t.name !== name ? { ...t, name } : t)),
      );
    };
    const onInitialMoves = (initialFen: string, uciMoves: string[]) => {
      setQuickReportReq({ initialFen, uciMoves });
    };

    const session =
      info.kind === "chesscom"
        ? new ChessComWatchSession({
            tabId,
            gameType: info.chessComType ?? "live",
            gameId: info.gameId,
            onInitialMoves,
            store,
            update,
            setTabName,
          })
        : new WatchSession({
            tabId,
            gameId: info.gameId,
            orientation: info.orientation,
            followedUsername: info.followedUsername,
            kind: info.kind,
            broadcastRoundId: info.broadcastRoundId,
            broadcastGameId: info.broadcastGameId,
            whiteName: info.whiteName,
            blackName: info.blackName,
            eventName: info.eventName,
            onInitialMoves,
            store,
            update,
            setTabName,
          });
    setWatchSession(tabId, session as unknown as WatchSession);
    session.start();
    return () => {
      unsubTree();
      liveAnnotator.stop();
      setWatchAnnotator(tabId, null);
      setAnnotator(null);
      session.stop();
      setWatchSession(tabId, null);
    };
  }, [tabId, store, jotai, regTick]);

  return (
    <>
      {annotator && <WatchEngineTracker tabId={tabId} annotator={annotator} />}
      <WatchQuickReportModal
        tabId={tabId}
        store={store}
        request={quickReportReq}
        onDone={handleQuickReportDone}
      />
    </>
  );
}
