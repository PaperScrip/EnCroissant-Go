import {
  ActionIcon,
  Badge,
  Box,
  Button,
  Checkbox,
  Divider,
  Group,
  Modal,
  NumberInput,
  Paper,
  Portal,
  ScrollArea,
  SegmentedControl,
  Stack,
  Text,
} from "@mantine/core";
import { useToggle } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import {
  IconArrowsExchange,
  IconFileText,
  IconPlus,
  IconPlayerStop,
  IconSwords,
  IconTrophy,
  IconX,
  IconZoomCheck,
} from "@tabler/icons-react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { resolve } from "@tauri-apps/api/path";
import { open } from "@tauri-apps/plugin-dialog";
import type { Piece } from "chessops";
import { makeUci, parseUci } from "chessops";
import { INITIAL_FEN } from "chessops/fen";
import { useAtom, useAtomValue } from "jotai";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { match } from "ts-pattern";
import { useStore } from "zustand";
import type { Outcome } from "@/bindings";
import {
  commands,
  type EngineLog,
  events,
  type GameConfig,
  type GameResult,
  type PlayerConfig,
} from "@/bindings";
import type { ChessgroundRef } from "@/chessground/Chessground";
import {
  activeTabAtom,
  flipBoardAfterMoveAtom,
  currentGameIdAtom,
  currentGameStateAtom,
  currentPlaySelfAssistAtom,
  currentPlayersAtom,
  enginesAtom,
  gameInputColorAtom,
  gameOpeningBookEnabledAtom,
  gameOpeningBookMaxPlyAtom,
  gameOpeningBookPathAtom,
  gamePlayer1SettingsAtom,
  gamePlayer2SettingsAtom,
  gameSameTimeControlAtom,
  tabsAtom,
} from "@/state/atoms";
import { getPGN } from "@/utils/chess";
import { positionFromFen } from "@/utils/chessops";
import { getDatabasesDir } from "@/utils/directories";
import { getOpponentDisplayName } from "@/utils/rodentPersonalities";
import type { GameHeaders } from "@/utils/treeReducer";
import { evaluateSelfMoveOnly } from "@/utils/playSelfAssist";
import type { LocalEngine } from "@/utils/engines";
import { unwrap } from "@/utils/unwrap";
import EngineLogsView from "../common/EngineLogsView";
import FileInput from "../common/FileInput";
import GameInfo from "../common/GameInfo";
import GameNotation from "../common/GameNotation";
import MoveControls from "../common/MoveControls";
import { TreeStateContext } from "../common/TreeStateContext";
import Board from "./Board";
import BoardControls from "./BoardControls";
import EditingCard from "./EditingCard";
import { OpponentForm, type OpponentSettings } from "./OpponentForm";

const LOCAL_GAMES_DB_FILENAME = "local_games.duckdb";
const LOCAL_GAMES_DB_TITLE = "本地对局库";
const LOCAL_GAMES_DB_DESC = "EnCroissant-Go 对局模式与斗蛐蛐自动保存的对局";

function gameResultToOutcome(result: GameResult): Outcome {
  if (result.type === "whiteWins") return "1-0";
  if (result.type === "blackWins") return "0-1";
  return "1/2-1/2";
}

function formatEloDiff(score: number): string {
  if (score >= 1) return "+∞ (> +800)";
  if (score <= 0) return "-∞ (< -800)";
  if (Math.abs(score - 0.5) < 1e-9) return "0.0";
  const diff = -400 * Math.log10(1 / score - 1);
  return `${diff >= 0 ? "+" : ""}${diff.toFixed(1)}`;
}

type BackendMove = { uci: string; clock: number | null };

function mapBackendMoves(moves: { uci: string; clock: bigint | null }[]): BackendMove[] {
  return moves.map((m) => ({
    uci: m.uci,
    clock: m.clock !== null ? Number(m.clock) : null,
  }));
}

interface BackendDuququMatchState {
  matchId: string;
  tabId: string;
  status: "running" | "finished" | "stopped";
  totalRounds: number;
  currentRound: number;
  nameA: string;
  nameB: string;
  aIsWhite: boolean;
  winsA: number;
  draws: number;
  lossesA: number;
  currentGameId: string;
  savedRounds: number;
  lastError: string | null;
}

interface DuququMatchState {
  matchId: string;
  backendDriven?: boolean;
  status: "running" | "finished" | "stopped";
  totalRounds: number;
  currentRound: number;
  contenderA: OpponentSettings;
  contenderB: OpponentSettings;
  nameA: string;
  nameB: string;
  /** True if Contender A plays White in currentRound. */
  aIsWhite: boolean;
  winsA: number;
  draws: number;
  lossesA: number;
  initialFen: string;
  initialMoves: string[];
}

function BoardGame() {
  const { t } = useTranslation();
  const activeTab = useAtomValue(activeTabAtom);

  const [editingMode, toggleEditingMode] = useToggle();
  const [compactLandscape, setCompactLandscape] = useState(false);
  const [setupOverlay, setSetupOverlay] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);

  useEffect(() => {
    const mq = window.matchMedia("(max-height: 520px) and (orientation: landscape)");
    const update = () => setCompactLandscape(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (!compactLandscape) {
      setSetupOverlay(null);
      return;
    }
    const update = () => {
      const top = document.getElementById("topRight");
      const bot = document.getElementById("bottomRight");
      if (!top) return;
      const a = top.getBoundingClientRect();
      const b = bot?.getBoundingClientRect();
      const bottom = b && b.height > 0 ? b.bottom : a.bottom;
      setSetupOverlay({
        left: a.left,
        top: a.top,
        width: a.width,
        height: Math.max(a.height, bottom - a.top),
      });
    };
    update();
    const id = window.setInterval(update, 400);
    window.addEventListener("resize", update);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("resize", update);
    };
  }, [compactLandscape]);
  const [selectedPiece, setSelectedPiece] = useState<Piece | null>(null);

  const [inputColor, setInputColor] = useAtom(gameInputColorAtom);
  function cycleColor() {
    setInputColor((prev) =>
      match(prev)
        .with("white", () => "black" as const)
        .with("black", () => "random" as const)
        .with("random", () => "white" as const)
        .exhaustive(),
    );
  }

  const [player1Settings, setPlayer1Settings] = useAtom(gamePlayer1SettingsAtom);
  const [player2Settings, setPlayer2Settings] = useAtom(gamePlayer2SettingsAtom);

  const isDualEngineSetup =
    player1Settings.type === "engine" && player2Settings.type === "engine";
  const [duququRounds, setDuququRounds] = useState<number>(2);
  const [duququMatch, setDuququMatch] = useState<DuququMatchState | null>(null);
  const [duququSummaryOpen, setDuququSummaryOpen] = useState(false);

  const duququMatchRef = useRef<DuququMatchState | null>(null);
  duququMatchRef.current = duququMatch;
  const duququStoppedRef = useRef(false);
  const nextRoundTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedGameIdsRef = useRef<Set<string>>(new Set());

  function getPlayers() {
    let isPlayer1White = inputColor === "white";

    if (inputColor === "random") {
      isPlayer1White = Math.random() > 0.5;
    }

    return {
      white: isPlayer1White ? player1Settings : player2Settings,
      black: isPlayer1White ? player2Settings : player1Settings,
    };
  }

  const store = useContext(TreeStateContext)!;
  const root = useStore(store, (s) => s.root);
  const headers = useStore(store, (s) => s.headers);
  const setFen = useStore(store, (s) => s.setFen);
  const setHeaders = useStore(store, (s) => s.setHeaders);
  const setResult = useStore(store, (s) => s.setResult);
  const appendMove = useStore(store, (s) => s.appendMove);
  const resetTree = useStore(store, (s) => s.reset);

  const [, setTabs] = useAtom(tabsAtom);
  const autoFlipBoard = useAtomValue(flipBoardAfterMoveAtom);

  const boardRef = useRef(null);
  const cgRef = useRef<ChessgroundRef>(null);
  const [gameState, setGameState] = useAtom(currentGameStateAtom);
  const [players, setPlayers] = useAtom(currentPlayersAtom);

  const [whiteTime, setWhiteTime] = useState<number | null>(null);
  const [blackTime, setBlackTime] = useState<number | null>(null);
  const [gameId, setGameId] = useAtom(currentGameIdAtom);

  const [logsOpened, toggleLogsOpened] = useToggle();
  const [logsColor, setLogsColor] = useState<"white" | "black">("white");
  const [engineLogs, setEngineLogs] = useState<EngineLog[]>([]);
  const [openingBookPath, setOpeningBookPath] = useAtom(gameOpeningBookPathAtom);
  const [openingBookEnabled, setOpeningBookEnabled] = useAtom(gameOpeningBookEnabledAtom);
  const [openingBookMaxPly, setOpeningBookMaxPly] = useAtom(gameOpeningBookMaxPlyAtom);

  const hasEngine = players.white.type === "engine" || players.black.type === "engine";

  const isPlayerVsEngine =
    (players.white.type === "human" && players.black.type === "engine") ||
    (players.black.type === "human" && players.white.type === "engine");

  const isHumanVsHuman = players.white.type === "human" && players.black.type === "human";

  const fetchEngineLogs = useCallback(async () => {
    if (!gameId || !hasEngine) return;
    let color = logsColor;
    if (players.white.type === "human" && players.black.type === "engine") {
      color = "black";
    } else if (players.black.type === "human" && players.white.type === "engine") {
      color = "white";
    }
    const result = await commands.getGameEngineLogs(gameId, color);
    if (result.status === "ok") {
      setEngineLogs(result.data);
    }
  }, [gameId, logsColor, hasEngine, players.white.type, players.black.type]);

  useEffect(() => {
    if (logsOpened) {
      fetchEngineLogs();
    }
  }, [logsOpened, fetchEngineLogs]);

  const syncTreeWithMoves = useCallback(
    (backendMoves: BackendMove[]) => {
      const currentRoot = store.getState().root;
      const treeMoves: string[] = [];
      let node = currentRoot;
      while (node.children.length > 0) {
        node = node.children[0];
        if (node.move) {
          treeMoves.push(makeUci(node.move));
        }
      }

      let needsReset = false;
      for (let i = 0; i < treeMoves.length; i++) {
        if (i >= backendMoves.length || treeMoves[i] !== backendMoves[i].uci) {
          needsReset = true;
          break;
        }
      }

      if (needsReset) {
        setFen(currentRoot.fen);
        for (const move of backendMoves) {
          const parsed = parseUci(move.uci);
          if (parsed) {
            appendMove({
              payload: parsed,
              clock: move.clock !== null ? Number(move.clock) : undefined,
            });
          }
        }
        return true;
      }

      if (backendMoves.length > treeMoves.length) {
        for (let i = treeMoves.length; i < backendMoves.length; i++) {
          const move = backendMoves[i];
          const parsed = parseUci(move.uci);
          if (parsed) {
            appendMove({
              payload: parsed,
              clock: move.clock !== null ? Number(move.clock) : undefined,
            });
          }
        }
        return true;
      }

      return false;
    },
    [store, setFen, appendMove],
  );

  const saveCompletedGameToLocalDb = useCallback(
    async (completedGameId: string, outcome: Outcome) => {
      if (outcome === "*" || savedGameIdsRef.current.has(completedGameId)) {
        return;
      }
      savedGameIdsRef.current.add(completedGameId);
      try {
        const { root: latestRoot, headers: latestHeaders } = store.getState();
        const finalHeaders: GameHeaders = {
          ...latestHeaders,
          result: outcome,
        };
        const pgnText = getPGN(latestRoot, {
          headers: finalHeaders,
          glyphs: true,
          comments: true,
          variations: false,
          extraMarkups: false,
        });
        const dbDir = await getDatabasesDir();
        const dbPath = await resolve(dbDir, LOCAL_GAMES_DB_FILENAME);
        const res = await commands.appendPgnToDb(
          dbPath,
          pgnText,
          LOCAL_GAMES_DB_TITLE,
          LOCAL_GAMES_DB_DESC,
        );
        if (res.status === "error") {
          console.error("Failed to auto-save PGN to local DB:", res.error);
          savedGameIdsRef.current.delete(completedGameId);
        }
      } catch (err) {
        console.error("Auto-save PGN exception:", err);
        savedGameIdsRef.current.delete(completedGameId);
      }
    },
    [store],
  );

  function changeToAnalysisMode() {
    setTabs((prev) =>
      prev.map((tab) => (tab.value === activeTab ? { ...tab, type: "analysis" } : tab)),
    );
  }

  const [pos, error] = useMemo(() => {
    let node = root;
    while (node.children.length > 0) {
      node = node.children[0];
    }
    return positionFromFen(node.fen);
  }, [root]);

  useEffect(() => {
    if (gameState !== "playing" || !isHumanVsHuman || !autoFlipBoard || !pos) return;

    const { headers, setHeaders } = store.getState();
    if (headers.orientation !== pos.turn) {
      setHeaders({ ...headers, orientation: pos.turn });
    }
  }, [gameState, isHumanVsHuman, autoFlipBoard, pos, headers.orientation, store]);

  function toPlayerConfig(settings: OpponentSettings, overrideName?: string): PlayerConfig {
    if (settings.type === "human") {
      return {
        type: "human",
        name: overrideName ?? settings.name ?? "Player",
      };
    }
    return {
      type: "engine",
      name: overrideName ?? getOpponentDisplayName(settings),
      path: settings.engine?.path ?? "",
      options: (settings.engineSettings ?? settings.engine?.settings ?? [])
        .filter((s) => s.name !== "MultiPV")
        .map((s) => ({
          name: s.name,
          value: s.value?.toString() ?? "",
        })),
      go: settings.timeControl ? null : settings.go,
    };
  }

  function getTreeMoves(): string[] {
    const moves: string[] = [];
    let node = store.getState().root;
    while (node.children.length > 0) {
      node = node.children[0];
      if (node.move) {
        moves.push(makeUci(node.move));
      }
    }
    return moves;
  }

  const launchSingleGame = useCallback(
    async (opts: {
      newGameId: string;
      whiteSettings: OpponentSettings;
      blackSettings: OpponentSettings;
      whiteName?: string;
      blackName?: string;
      initialFen: string;
      initialMoves: string[];
      eventOverride?: string;
      roundOverride?: string;
    }) => {
      const {
        newGameId,
        whiteSettings,
        blackSettings,
        whiteName,
        blackName,
        initialFen,
        initialMoves,
        eventOverride,
        roundOverride,
      } = opts;

      const playerSettings = { white: whiteSettings, black: blackSettings };
      setPlayers(playerSettings);

      const boardOrientation =
        blackSettings.type === "human" && whiteSettings.type === "engine"
          ? "black"
          : "white";

      setGameId(newGameId);

      const config: GameConfig = {
        white: toPlayerConfig(whiteSettings, whiteName),
        black: toPlayerConfig(blackSettings, blackName),
        whiteTimeControl: whiteSettings.timeControl
          ? {
              initialTime: whiteSettings.timeControl.seconds,
              increment: whiteSettings.timeControl.increment ?? 0,
            }
          : null,
        blackTimeControl: blackSettings.timeControl
          ? {
              initialTime: blackSettings.timeControl.seconds,
              increment: blackSettings.timeControl.increment ?? 0,
            }
          : null,
        initialFen: initialFen === INITIAL_FEN ? null : initialFen,
        initialMoves,
        openingBook:
          openingBookEnabled && openingBookPath
            ? { path: openingBookPath, maxPly: Math.max(1, openingBookMaxPly) }
            : null,
      } as GameConfig;

      const result = await commands.startGame(newGameId, config);
      const state = unwrap(result);

      setWhiteTime(state.whiteTime !== null ? Number(state.whiteTime) : null);
      setBlackTime(state.blackTime !== null ? Number(state.blackTime) : null);

      setGameState("playing");

      setFen(state.initialFen);
      for (const move of mapBackendMoves(state.moves)) {
        const parsed = parseUci(move.uci);
        if (parsed) {
          appendMove({
            payload: parsed,
            clock: move.clock ?? undefined,
          });
        }
      }

      const now = new Date();
      const dateStr = now.toISOString().slice(0, 10).replace(/-/g, ".");
      const timeStr = now.toISOString().slice(11, 19);

      const whiteIsEngine = whiteSettings.type === "engine";
      const blackIsEngine = blackSettings.type === "engine";
      let eventStr = eventOverride ?? "EnCroissant-Go Local Game";
      if (!eventOverride) {
        if (whiteIsEngine && blackIsEngine) {
          eventStr = "EnCroissant-Go 斗蛐蛐";
        } else if (whiteIsEngine || blackIsEngine) {
          eventStr = "EnCroissant-Go Local Game";
        } else {
          eventStr = "EnCroissant-Go Local Game";
        }
      }

      const formatTimeControl = (settings: OpponentSettings): string => {
        if (!settings.timeControl) return "-";
        const seconds = settings.timeControl.seconds / 1000;
        const increment = (settings.timeControl.increment ?? 0) / 1000;
        return increment ? `${seconds}+${increment}` : `${seconds}`;
      };

      const whiteTimeControl = formatTimeControl(whiteSettings);
      const blackTimeControl = formatTimeControl(blackSettings);
      const sameTc = whiteTimeControl === blackTimeControl;

      const currentHeaders = store.getState().headers;
      const newHeaders: Partial<GameHeaders> = {
        white: state.whitePlayer,
        black: state.blackPlayer,
        event: eventStr,
        site: "EnCroissant-Go",
        date: dateStr,
        time: timeStr,
        round: roundOverride ?? "1",
        result: "*",
        time_control: undefined,
        orientation: boardOrientation,
      };

      if (sameTc) {
        if (whiteTimeControl !== "-") {
          newHeaders.time_control = whiteTimeControl;
        }
      } else {
        newHeaders.white_time_control = whiteTimeControl;
        newHeaders.black_time_control = blackTimeControl;
      }

      if (whiteSettings.type === "engine") {
        newHeaders.white_elo = whiteSettings.engine?.elo ?? undefined;
      }

      if (blackSettings.type === "engine") {
        newHeaders.black_elo = blackSettings.engine?.elo ?? undefined;
      }

      setHeaders({
        ...currentHeaders,
        ...newHeaders,
        fen: state.initialFen,
      });

      setTabs((prev) =>
        prev.map((tab) =>
          tab.value === activeTab
            ? { ...tab, name: `${state.whitePlayer} vs. ${state.blackPlayer}` }
            : tab,
        ),
      );
    },
    [
      activeTab,
      appendMove,
      openingBookEnabled,
      openingBookMaxPly,
      openingBookPath,
      setFen,
      setGameId,
      setGameState,
      setHeaders,
      setPlayers,
      setTabs,
      store,
    ],
  );

  const launchSingleGameRef = useRef(launchSingleGame);
  launchSingleGameRef.current = launchSingleGame;

  async function startGame() {
    if (nextRoundTimerRef.current) {
      clearTimeout(nextRoundTimerRef.current);
      nextRoundTimerRef.current = null;
    }

    const startFen = store.getState().root.fen;
    const startMoves = getTreeMoves();

    if (isDualEngineSetup) {
      if (!player1Settings.engine || !player2Settings.engine) {
        notifications.show({
          title: "请选择双方引擎",
          message: "斗蛐蛐模式需要为双方各选择一个引擎。",
          color: "orange",
        });
        return;
      }
      const totalRounds = Math.max(1, Math.min(200, Math.trunc(duququRounds || 1)));
      const matchId = String(Date.now());
      let nameA = getOpponentDisplayName(player1Settings);
      let nameB = getOpponentDisplayName(player2Settings);
      if (nameA === nameB) {
        nameA = `${nameA} #1`;
        nameB = `${nameB} #2`;
      }
      const aIsWhiteRound1 =
        inputColor === "white"
          ? true
          : inputColor === "black"
            ? false
            : Math.random() > 0.5;

      const initialMatch: DuququMatchState = {
        matchId,
        backendDriven: true,
        status: "running",
        totalRounds,
        currentRound: 1,
        contenderA: player1Settings,
        contenderB: player2Settings,
        nameA,
        nameB,
        aIsWhite: aIsWhiteRound1,
        winsA: 0,
        draws: 0,
        lossesA: 0,
        initialFen: startFen,
        initialMoves: startMoves,
      };
      duququStoppedRef.current = false;
      setDuququMatch(initialMatch);
      duququMatchRef.current = initialMatch;
      setDuququSummaryOpen(false);

      const whiteSettings = aIsWhiteRound1 ? player1Settings : player2Settings;
      const blackSettings = aIsWhiteRound1 ? player2Settings : player1Settings;
      const whiteName = aIsWhiteRound1 ? nameA : nameB;
      const blackName = aIsWhiteRound1 ? nameB : nameA;

      setPlayers({ white: whiteSettings, black: blackSettings });
      const r1Id = `${activeTab}-match-${matchId}-r1`;
      setGameId(r1Id);
      setGameState("playing");
      setFen(startFen);

      const now = new Date();
      const dateStr = now.toISOString().slice(0, 10).replace(/-/g, ".");
      const timeStr = now.toISOString().slice(11, 19);
      const currentHeaders = store.getState().headers;
      setHeaders({
        ...currentHeaders,
        white: whiteName,
        black: blackName,
        event: "EnCroissant-Go 斗蛐蛐",
        site: "EnCroissant-Go",
        date: dateStr,
        time: timeStr,
        round: `1/${totalRounds}`,
        result: "*",
        orientation: "white",
        fen: startFen,
      });
      setTabs((prev) =>
        prev.map((tab) =>
          tab.value === activeTab ? { ...tab, name: `${whiteName} vs. ${blackName}` } : tab,
        ),
      );

      try {
        (window as unknown as { AndroidKeepAlive?: { start?: (tag: string, title: string) => void } })
          .AndroidKeepAlive?.start?.(`match:${matchId}`, `斗蛐蛐后台运行中 (1/${totalRounds})`);
      } catch {
        // non-Android
      }

      try {
        let dbPath: string | null = null;
        try {
          const dbDir = await getDatabasesDir();
          dbPath = await resolve(dbDir, LOCAL_GAMES_DB_FILENAME);
        } catch {
          dbPath = null;
        }
        await invoke<BackendDuququMatchState>("start_duququ_match", {
          config: {
            matchId,
            tabId: activeTab ?? "tab",
            totalRounds,
            contenderA: toPlayerConfig(player1Settings, nameA),
            contenderB: toPlayerConfig(player2Settings, nameB),
            nameA,
            nameB,
            eloA: player1Settings.engine?.elo ?? null,
            eloB: player2Settings.engine?.elo ?? null,
            timeControlA: player1Settings.timeControl
              ? {
                  initialTime: player1Settings.timeControl.seconds,
                  increment: player1Settings.timeControl.increment ?? 0,
                }
              : null,
            timeControlB: player2Settings.timeControl
              ? {
                  initialTime: player2Settings.timeControl.seconds,
                  increment: player2Settings.timeControl.increment ?? 0,
                }
              : null,
            aIsWhiteRound1,
            initialFen: startFen === INITIAL_FEN ? null : startFen,
            initialMoves: startMoves,
            openingBook:
              openingBookEnabled && openingBookPath
                ? { path: openingBookPath, maxPly: Math.max(1, openingBookMaxPly) }
                : null,
            dbPath,
          },
        });
      } catch (err) {
        console.error("Failed to start backend 斗蛐蛐 match:", err);
        setDuququMatch(null);
        setGameState("settingUp");
      }
      return;
    }

    setDuququMatch(null);
    setDuququSummaryOpen(false);
    const playerSettings = getPlayers();
    try {
      await launchSingleGame({
        newGameId: `${activeTab}-game-${Date.now()}`,
        whiteSettings: playerSettings.white,
        blackSettings: playerSettings.black,
        initialFen: startFen,
        initialMoves: startMoves,
      });
    } catch (err) {
      console.error("Failed to start game:", err);
    }
  }

  const handleGameFinished = useCallback(
    (finishedGameId: string, result: GameResult, moves: BackendMove[]) => {
      syncTreeWithMovesRef.current(moves);
      const outcome = gameResultToOutcome(result);
      setResult(outcome);
      const activeMatch = duququMatchRef.current;
      if (activeMatch?.backendDriven) {
        // Backend drives round transitions and saves each completed game to DuckDB directly.
        return;
      }
      void saveCompletedGameToLocalDb(finishedGameId, outcome);
      if (activeMatch && activeMatch.status === "running" && !duququStoppedRef.current) {
        const expectedPrefix = `${activeTab}-match-${activeMatch.matchId}-r${activeMatch.currentRound}`;
        if (finishedGameId === expectedPrefix) {
          let winsA = activeMatch.winsA;
          let draws = activeMatch.draws;
          let lossesA = activeMatch.lossesA;
          if (outcome === "1/2-1/2") {
            draws += 1;
          } else if (
            (outcome === "1-0" && activeMatch.aIsWhite) ||
            (outcome === "0-1" && !activeMatch.aIsWhite)
          ) {
            winsA += 1;
          } else {
            lossesA += 1;
          }

          if (activeMatch.currentRound < activeMatch.totalRounds) {
            const nextRound = activeMatch.currentRound + 1;
            const nextAIsWhite = !activeMatch.aIsWhite;
            const nextMatch: DuququMatchState = {
              ...activeMatch,
              currentRound: nextRound,
              aIsWhite: nextAIsWhite,
              winsA,
              draws,
              lossesA,
            };
            setDuququMatch(nextMatch);
            duququMatchRef.current = nextMatch;

            const whiteSettings = nextAIsWhite ? nextMatch.contenderA : nextMatch.contenderB;
            const blackSettings = nextAIsWhite ? nextMatch.contenderB : nextMatch.contenderA;
            const whiteName = nextAIsWhite ? nextMatch.nameA : nextMatch.nameB;
            const blackName = nextAIsWhite ? nextMatch.nameB : nextMatch.nameA;

            nextRoundTimerRef.current = setTimeout(() => {
              nextRoundTimerRef.current = null;
              if (duququStoppedRef.current) return;
              void launchSingleGameRef.current({
                newGameId: `${activeTab}-match-${nextMatch.matchId}-r${nextRound}`,
                whiteSettings,
                blackSettings,
                whiteName,
                blackName,
                initialFen: nextMatch.initialFen,
                initialMoves: nextMatch.initialMoves,
                eventOverride: "EnCroissant-Go 斗蛐蛐",
                roundOverride: `${nextRound}/${nextMatch.totalRounds}`,
              }).catch((err) => {
                console.error("Failed to start next 斗蛐蛐 round:", err);
                setGameState("gameOver");
                setDuququMatch((prev) => (prev ? { ...prev, status: "stopped" } : null));
              });
            }, 300);
            return;
          }

          // All rounds completed!
          const doneMatch: DuququMatchState = {
            ...activeMatch,
            status: "finished",
            winsA,
            draws,
            lossesA,
          };
          setDuququMatch(doneMatch);
          duququMatchRef.current = doneMatch;
          setDuququSummaryOpen(true);
          setGameState("gameOver");
          return;
        }
      }

      setGameState("gameOver");
    },
    [activeTab, saveCompletedGameToLocalDb, setGameState, setResult],
  );

  const handleGameFinishedRef = useRef(handleGameFinished);
  handleGameFinishedRef.current = handleGameFinished;

  useEffect(() => {
    return () => {
      if (nextRoundTimerRef.current) {
        clearTimeout(nextRoundTimerRef.current);
        nextRoundTimerRef.current = null;
      }
    };
  }, []);

  const playSelfAssist = useAtomValue(currentPlaySelfAssistAtom);
  const allEngines = useAtomValue(enginesAtom);
  const handleHumanMove = useCallback(
    async (uci: string) => {
      if (!gameId || gameState !== "playing") return;
      const humanMovePath = [...store.getState().position];
      try {
        await commands.makeGameMove(gameId, uci);
        if (playSelfAssist && humanMovePath.length > 0) {
          const locals = (allEngines ?? []).filter((e): e is LocalEngine => e.type === "local");
          void evaluateSelfMoveOnly({
            taskId: `play_assist_${activeTab ?? gameId}`,
            store,
            movePath: humanMovePath,
            engines: locals,
          }).catch(() => {});
        }
      } catch (err) {
        console.error("Failed to make move:", err);
      }
    },
    [gameId, gameState, playSelfAssist, allEngines, activeTab, store],
  );

  const pendingMovesRef = useRef<{ uci: string; clock: number | null }[] | null>(null);
  const pendingTimesRef = useRef<{
    white: number | null;
    black: number | null;
  } | null>(null);
  const throttleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const THROTTLE_MS = 150;

  const syncTreeWithMovesRef = useRef(syncTreeWithMoves);
  syncTreeWithMovesRef.current = syncTreeWithMoves;

  const applyPendingUpdates = useCallback(() => {
    if (pendingMovesRef.current) {
      syncTreeWithMovesRef.current(pendingMovesRef.current);
      pendingMovesRef.current = null;
    }
    if (pendingTimesRef.current) {
      setWhiteTime(pendingTimesRef.current.white);
      setBlackTime(pendingTimesRef.current.black);
      pendingTimesRef.current = null;
    }
    throttleTimerRef.current = null;

    setTimeout(() => {
      cgRef.current?.playPremove();
    }, 0);
  }, []);

  const scheduleUpdate = useCallback(() => {
    if (!throttleTimerRef.current) {
      throttleTimerRef.current = setTimeout(applyPendingUpdates, THROTTLE_MS);
    }
  }, [applyPendingUpdates]);

  const onTakeBack = useCallback(async () => {
    if (!gameId || gameState !== "playing") return;
    await commands.takeBackGameMove(gameId, null);
  }, [gameId, gameState]);

  useEffect(() => {
    if (gameState !== "playing" || !gameId) return;

    const currentGameId = gameId;

    const unlistenMove = events.gameMoveEvent.listen(({ payload }) => {
      if (payload.gameId !== currentGameId) return;

      pendingMovesRef.current = mapBackendMoves(payload.moves);
      pendingTimesRef.current = {
        white: payload.whiteTime !== null ? Number(payload.whiteTime) : null,
        black: payload.blackTime !== null ? Number(payload.blackTime) : null,
      };
      scheduleUpdate();
    });

    const unlistenClock = events.clockUpdateEvent.listen(({ payload }) => {
      if (payload.gameId !== currentGameId) return;
      setWhiteTime(payload.whiteTime !== null ? Number(payload.whiteTime) : null);
      setBlackTime(payload.blackTime !== null ? Number(payload.blackTime) : null);
    });

    const unlistenGameOver = events.gameOverEvent.listen(({ payload }) => {
      if (payload.gameId !== currentGameId) return;

      if (throttleTimerRef.current) {
        clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = null;
      }
      pendingMovesRef.current = null;
      pendingTimesRef.current = null;

      handleGameFinishedRef.current(
        currentGameId,
        payload.result,
        mapBackendMoves(payload.moves),
      );
    });

    return () => {
      if (throttleTimerRef.current) {
        clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = null;
      }
      unlistenMove.then((f) => f());
      unlistenClock.then((f) => f());
      unlistenGameOver.then((f) => f());
    };
  }, [gameId, gameState, scheduleUpdate]);

  useEffect(() => {
    if (gameState === "playing" && gameId) {
      const currentGameId = gameId;
      commands.getGameState(currentGameId).then((result) => {
        if (result.status === "ok") {
          const state = result.data;

          syncTreeWithMovesRef.current(mapBackendMoves(state.moves));

          setWhiteTime(state.whiteTime !== null ? Number(state.whiteTime) : null);
          setBlackTime(state.blackTime !== null ? Number(state.blackTime) : null);

          if (state.status !== "playing") {
            if (typeof state.status === "object" && "finished" in state.status) {
              handleGameFinishedRef.current(
                currentGameId,
                state.status.finished.result,
                mapBackendMoves(state.moves),
              );
            } else {
              setGameState("gameOver");
            }
          }
        }
      });
    }
  }, [gameId, gameState, setGameState]);

  // Listen to backend-driven 斗蛐蛐 match updates and sync immediately when screen wakes.
  useEffect(() => {
    const matchState = duququMatch;
    if (!matchState?.backendDriven) return;

    const applyBackendUpdate = (payload: BackendDuququMatchState) => {
      if (payload.matchId !== matchState.matchId) return;
      const prev = duququMatchRef.current;
      if (!prev) return;
      const roundChanged = payload.currentRound !== prev.currentRound;
      const updated: DuququMatchState = {
        ...prev,
        status: payload.status,
        currentRound: payload.currentRound,
        aIsWhite: payload.aIsWhite,
        winsA: payload.winsA,
        draws: payload.draws,
        lossesA: payload.lossesA,
      };
      setDuququMatch(updated);
      duququMatchRef.current = updated;

      if (payload.currentGameId && payload.currentGameId !== gameId) {
        setGameId(payload.currentGameId);
      }
      if (roundChanged) {
        const whiteSettings = payload.aIsWhite ? prev.contenderA : prev.contenderB;
        const blackSettings = payload.aIsWhite ? prev.contenderB : prev.contenderA;
        const whiteName = payload.aIsWhite ? prev.nameA : prev.nameB;
        const blackName = payload.aIsWhite ? prev.nameB : prev.nameA;
        setPlayers({ white: whiteSettings, black: blackSettings });
        setFen(prev.initialFen);
        const h = store.getState().headers;
        setHeaders({
          ...h,
          white: whiteName,
          black: blackName,
          round: `${payload.currentRound}/${payload.totalRounds}`,
          result: "*",
          fen: prev.initialFen,
        });
        setTabs((tabs) =>
          tabs.map((tab) =>
            tab.value === activeTab ? { ...tab, name: `${whiteName} vs. ${blackName}` } : tab,
          ),
        );
      }
      if (payload.status === "finished") {
        setDuququSummaryOpen(true);
        setGameState("gameOver");
        try {
          (window as unknown as { AndroidKeepAlive?: { stop?: (tag: string) => void } })
            .AndroidKeepAlive?.stop?.(`match:${payload.matchId}`);
        } catch {}
      } else if (payload.status === "stopped") {
        setGameState("gameOver");
        try {
          (window as unknown as { AndroidKeepAlive?: { stop?: (tag: string) => void } })
            .AndroidKeepAlive?.stop?.(`match:${payload.matchId}`);
        } catch {}
      }
    };

    const unlisten = listen<BackendDuququMatchState>("duququ-match-update", ({ payload }) => {
      applyBackendUpdate(payload);
    });

    const syncOnResume = async () => {
      if (document.visibilityState && document.visibilityState !== "visible") return;
      try {
        const latest = await invoke<BackendDuququMatchState | null>("get_duququ_match_state", {
          matchId: matchState.matchId,
        });
        if (latest) {
          applyBackendUpdate(latest);
          if (latest.currentGameId) {
            const res = await commands.getGameState(latest.currentGameId);
            if (res.status === "ok") {
              syncTreeWithMovesRef.current(mapBackendMoves(res.data.moves));
              setWhiteTime(res.data.whiteTime !== null ? Number(res.data.whiteTime) : null);
              setBlackTime(res.data.blackTime !== null ? Number(res.data.blackTime) : null);
            }
          }
        }
      } catch {
        // ignore
      }
    };

    document.addEventListener("visibilitychange", syncOnResume);
    window.addEventListener("focus", syncOnResume);
    return () => {
      unlisten.then((f) => f());
      document.removeEventListener("visibilitychange", syncOnResume);
      window.removeEventListener("focus", syncOnResume);
    };
  }, [activeTab, duququMatch?.matchId, duququMatch?.backendDriven, gameId, setFen, setGameId, setGameState, setHeaders, setPlayers, setTabs, store]);

  const movable = useMemo(() => {
    if (players.white.type === "human" && players.black.type === "human") {
      return "turn";
    }
    if (players.white.type === "human") {
      return "white";
    }
    if (players.black.type === "human") {
      return "black";
    }
    return "none";
  }, [players]);

  const [sameTimeControl, setSameTimeControl] = useAtom(gameSameTimeControlAtom);

  const onePlayerIsEngine = players.white.type !== players.black.type;
  const isEngineVsEngine = players.white.type === "engine" && players.black.type === "engine";

  function getResignationLosingColor(): "white" | "black" {
    if (isPlayerVsEngine) {
      return players.white.type === "human" ? "white" : "black";
    }
    return pos?.turn === "white" ? "white" : "black";
  }

  async function handleAbort() {
    duququStoppedRef.current = true;
    if (nextRoundTimerRef.current) {
      clearTimeout(nextRoundTimerRef.current);
      nextRoundTimerRef.current = null;
    }
    if (duququMatchRef.current?.status === "running") {
      const mid = duququMatchRef.current.matchId;
      if (duququMatchRef.current.backendDriven) {
        void invoke("stop_duququ_match", { matchId: mid }).catch(() => {});
        try {
          (window as unknown as { AndroidKeepAlive?: { stop?: (tag: string) => void } })
            .AndroidKeepAlive?.stop?.(`match:${mid}`);
        } catch {}
      }
      setDuququMatch((prev) => (prev ? { ...prev, status: "stopped" } : null));
    }
    if (!gameId) return;
    await commands.abortGame(gameId);
    setGameState("gameOver");
    setResult("*");
  }

  async function handleResign() {
    if (!gameId) return;
    const losingColor = getResignationLosingColor();
    await commands.resignGame(gameId, losingColor);
  }

  async function handleNewGame() {
    duququStoppedRef.current = true;
    if (nextRoundTimerRef.current) {
      clearTimeout(nextRoundTimerRef.current);
      nextRoundTimerRef.current = null;
    }
    setDuququMatch(null);
    setDuququSummaryOpen(false);
    setGameId(null);
    setGameState("settingUp");
    setWhiteTime(null);
    setBlackTime(null);
    resetTree();
  }

  async function handleSelectOpeningBook() {
    const selected = await open({
      multiple: false,
      filters: [
        {
          name: "Opening Book",
          extensions: ["pgn", "epd", "bin", "zip"],
        },
      ],
    });

    if (typeof selected === "string") {
      setOpeningBookPath(selected);
    }
  }

  const duququStats = useMemo(() => {
    if (!duququMatch) return null;
    const completed = duququMatch.winsA + duququMatch.draws + duququMatch.lossesA;
    if (completed === 0) {
      return {
        completed: 0,
        scoreA: 0.5,
        scoreB: 0.5,
        pctA: "0.0%",
        pctB: "0.0%",
        eloDiff: "0.0",
      };
    }
    const scoreA = (duququMatch.winsA + 0.5 * duququMatch.draws) / completed;
    const scoreB = 1 - scoreA;
    return {
      completed,
      scoreA,
      scoreB,
      pctA: `${(scoreA * 100).toFixed(1)}%`,
      pctB: `${(scoreB * 100).toFixed(1)}%`,
      eloDiff: formatEloDiff(scoreA),
    };
  }, [duququMatch]);

  return (
    <>
      <Modal
        opened={duququSummaryOpen && duququMatch !== null && duququStats !== null}
        onClose={() => setDuququSummaryOpen(false)}
        title={
          <Group gap="xs">
            <IconTrophy size={18} color="var(--mantine-color-yellow-5)" />
            <Text fw={700}>斗蛐蛐 · 赛后结算</Text>
          </Group>
        }
        centered
        size="md"
      >
        {duququMatch && duququStats && (
          <Stack gap="sm">
            <Paper withBorder p="sm" radius="md">
              <Stack gap={6}>
                <Group justify="space-between" wrap="nowrap">
                  <Text fw={700} size="sm" lineClamp={1}>
                    {duququMatch.nameA}
                  </Text>
                  <Badge color="teal" variant="light" size="sm">
                    胜率 {duququStats.pctA}
                  </Badge>
                </Group>
                <Text size="xs" c="dimmed">
                  {duququMatch.winsA} 胜 · {duququMatch.draws} 和 · {duququMatch.lossesA} 负
                </Text>
                <Divider variant="dashed" />
                <Group justify="space-between" wrap="nowrap">
                  <Text fw={700} size="sm" lineClamp={1}>
                    {duququMatch.nameB}
                  </Text>
                  <Badge color="blue" variant="light" size="sm">
                    胜率 {duququStats.pctB}
                  </Badge>
                </Group>
                <Text size="xs" c="dimmed">
                  {duququMatch.lossesA} 胜 · {duququMatch.draws} 和 · {duququMatch.winsA} 负
                </Text>
              </Stack>
            </Paper>

            <Paper withBorder p="sm" radius="md">
              <Group justify="space-between" align="center">
                <Box>
                  <Text size="xs" c="dimmed">
                    Elo 差距 ({duququMatch.nameA} 相对 {duququMatch.nameB})
                  </Text>
                  <Text size="lg" fw={800} c="yellow">
                    {duququStats.eloDiff} Elo
                  </Text>
                </Box>
                <Badge variant="outline" color="gray">
                  共 {duququStats.completed} / {duququMatch.totalRounds} 局
                </Badge>
              </Group>
            </Paper>

            <Text size="xs" c="dimmed">
              已自动将全部完成对局的 PGN 保存至「本地对局库」。
            </Text>

            <Group justify="flex-end" gap="xs">
              <Button variant="default" size="xs" onClick={() => setDuququSummaryOpen(false)}>
                关闭
              </Button>
              <Button
                variant="light"
                size="xs"
                onClick={() => {
                  setDuququSummaryOpen(false);
                  void handleNewGame();
                }}
              >
                新对局
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>

      <Portal target="#left" style={{ height: "100%" }}>
        <Board
          editingMode={gameState === "settingUp" && editingMode}
          viewOnly={gameState !== "playing" && !editingMode}
          disableVariations
          boardRef={boardRef}
          movable={gameState === "settingUp" && editingMode ? "none" : movable}
          whiteTime={gameState === "playing" ? (whiteTime ?? undefined) : undefined}
          blackTime={gameState === "playing" ? (blackTime ?? undefined) : undefined}
          onMove={handleHumanMove}
          selectedPiece={selectedPiece}
          cgRef={cgRef}
          enablePremoves={isPlayerVsEngine && gameState === "playing"}
        />
      </Portal>
      <Portal
        target={compactLandscape && gameState === "settingUp" && setupOverlay ? document.body : "#topRight"}
        style={
          compactLandscape && gameState === "settingUp" && setupOverlay
            ? {
                position: "fixed",
                left: setupOverlay.left,
                top: setupOverlay.top,
                width: setupOverlay.width,
                height: setupOverlay.height,
                zIndex: 30,
              }
            : { height: "100%", overflow: "hidden" }
        }
      >
        <div
          className="play-setup-fixed"
          style={
            compactLandscape && gameState === "settingUp" && setupOverlay
              ? {
                  position: "fixed",
                  left: setupOverlay.left,
                  top: setupOverlay.top,
                  width: setupOverlay.width,
                  height: setupOverlay.height,
                  zIndex: 30,
                }
              : { height: "100%" }
          }
        >
        <Paper
          withBorder
          shadow="sm"
          p="md"
          h="100%"
          className={gameState === "settingUp" ? "play-setup-panel" : "play-game-panel"}
        >
          {logsOpened ? (
            <EngineLogsView
              logs={engineLogs}
              onRefresh={fetchEngineLogs}
              additionalControls={
                <>
                  {players.white.type === "engine" && players.black.type === "engine" ? (
                    <SegmentedControl
                      value={logsColor}
                      onChange={(value) => setLogsColor(value as "white" | "black")}
                      data={[
                        { value: "white", label: "White" },
                        { value: "black", label: "Black" },
                      ]}
                    />
                  ) : (
                    <div />
                  )}
                  <ActionIcon flex={0} onClick={() => toggleLogsOpened()}>
                    <IconX size="1.2rem" />
                  </ActionIcon>
                </>
              }
            />
          ) : (
            <>
              {gameState === "settingUp" && (
                <Stack h="100%" gap={0} className="play-setup-stack">
                  <ScrollArea style={{ flex: 1, minHeight: 0 }} offsetScrollbars className="play-setup-scroll">
                    <Stack gap="xs">
                      <Group>
                        <Text flex={1} ta="center" fz="lg" fw="bold">
                          {match(inputColor)
                            .with("white", () => "White")
                            .with("random", () => "Random")
                            .with("black", () => "Black")
                            .exhaustive()}
                        </Text>
                        <ActionIcon onClick={cycleColor}>
                          <IconArrowsExchange />
                        </ActionIcon>
                        <Text flex={1} ta="center" fz="lg" fw="bold">
                          {match(inputColor)
                            .with("white", () => "Black")
                            .with("random", () => "Random")
                            .with("black", () => "White")
                            .exhaustive()}
                        </Text>
                      </Group>
                      <Box flex={1}>
                        <div className="play-opponents">
                          <OpponentForm
                            sameTimeControl={sameTimeControl}
                            opponent={player1Settings}
                            setOpponent={setPlayer1Settings}
                            setOtherOpponent={setPlayer2Settings}
                          />
                          <OpponentForm
                            sameTimeControl={sameTimeControl}
                            opponent={player2Settings}
                            setOpponent={setPlayer2Settings}
                            setOtherOpponent={setPlayer1Settings}
                          />
                        </div>
                      </Box>

                      <Paper withBorder p="sm">
                        <Stack gap="xs">
                          <Checkbox
                            label={t("Board.Opponent.SameTimeControl")}
                            checked={sameTimeControl}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setSameTimeControl(checked);
                              if (checked) {
                                setPlayer2Settings((prev) => ({
                                  ...prev,
                                  timeControl: player1Settings.timeControl,
                                  timeUnit: player1Settings.timeUnit,
                                  incrementUnit: player1Settings.incrementUnit,
                                }));
                              }
                            }}
                          />

                          <Divider variant="dashed" />

                          <Checkbox
                            label={t("Board.Opponent.EnableOpeningBook")}
                            checked={openingBookEnabled}
                            onChange={(e) => setOpeningBookEnabled(e.currentTarget.checked)}
                          />

                          {openingBookEnabled && (
                            <>
                              <FileInput
                                label="Opening book (.pgn/.epd/.bin/.zip)"
                                description={t("Import.PGN.ClickToSelect")}
                                filename={openingBookPath}
                                onClick={handleSelectOpeningBook}
                              />
                              {openingBookPath?.includes(".bin") && (
                                <NumberInput
                                  label="Polyglot max plies"
                                  description="Maximum number of plies from the starting position that the opening book will be used for."
                                  min={1}
                                  value={openingBookMaxPly}
                                  onChange={(value) => {
                                    if (typeof value === "number" && Number.isFinite(value)) {
                                      setOpeningBookMaxPly(Math.max(1, Math.trunc(value)));
                                    }
                                  }}
                                />
                              )}
                            </>
                          )}

                          {isDualEngineSetup && (
                            <>
                              <Divider variant="dashed" />
                              <Group justify="space-between" align="center" wrap="nowrap" gap="xs">
                                <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
                                  <IconSwords size={16} color="var(--mantine-color-yellow-5)" />
                                  <Box style={{ minWidth: 0 }}>
                                    <Text size="sm" fw={700} lh={1.2}>
                                      斗蛐蛐
                                    </Text>
                                    <Text size="xs" c="dimmed" lh={1.2} lineClamp={1}>
                                      每盘交替先手 · 赛后统计胜率与 Elo 差距
                                    </Text>
                                  </Box>
                                </Group>
                                <Group gap={6} wrap="nowrap" style={{ flexShrink: 0 }}>
                                  <Text size="xs" c="dimmed">
                                    对局轮数
                                  </Text>
                                  <NumberInput
                                    aria-label="对局轮数"
                                    size="xs"
                                    w={76}
                                    min={1}
                                    max={200}
                                    step={1}
                                    allowDecimal={false}
                                    value={duququRounds}
                                    onChange={(value) => {
                                      if (typeof value === "number" && Number.isFinite(value)) {
                                        setDuququRounds(Math.max(1, Math.min(200, Math.trunc(value))));
                                      }
                                    }}
                                  />
                                </Group>
                              </Group>
                            </>
                          )}
                        </Stack>
                      </Paper>
                    </Stack>
                  </ScrollArea>

                  <div className="play-start-bar">
                  <Divider pb="sm" />
                  <Button onClick={startGame} fullWidth variant="light" disabled={error !== null}>
                    {isDualEngineSetup ? `开始斗蛐蛐 (${duququRounds} 局)` : t("Board.Opponent.StartGame")}
                  </Button>
                  </div>
                </Stack>
              )}
              {(gameState === "playing" || gameState === "gameOver") && (
                <Stack h="100%" gap="xs" className="play-ingame-stack">
                  {duququMatch && duququStats && (
                    <Paper withBorder p="xs" radius="sm">
                      <Group justify="space-between" align="center" wrap="nowrap" gap="xs">
                        <Box style={{ minWidth: 0, flex: 1 }}>
                          <Group gap={6} wrap="nowrap">
                            <IconSwords size={14} color="var(--mantine-color-yellow-5)" />
                            <Text size="xs" fw={700} lineClamp={1}>
                              {duququMatch.status === "running"
                                ? `斗蛐蛐 · 第 ${duququMatch.currentRound} / ${duququMatch.totalRounds} 局`
                                : duququMatch.status === "finished"
                                  ? `斗蛐蛐完成 · ${duququStats.completed} 局 · ΔElo ${duququStats.eloDiff}`
                                  : `斗蛐蛐已停止 · 已完成 ${duququStats.completed} / ${duququMatch.totalRounds} 局`}
                            </Text>
                          </Group>
                          <Text size="xs" c="dimmed" lineClamp={1}>
                            {duququMatch.nameA} {duququMatch.winsA}胜 {duququMatch.draws}和 {duququMatch.lossesA}负 {duququMatch.nameB}
                            {duququStats.completed > 0 ? ` (${duququStats.pctA})` : ""}
                          </Text>
                        </Box>
                        {duququMatch.status === "running" ? (
                          <Button
                            size="compact-xs"
                            color="red"
                            variant="light"
                            leftSection={<IconPlayerStop size={12} />}
                            onClick={handleAbort}
                          >
                            停止
                          </Button>
                        ) : (
                          <Button
                            size="compact-xs"
                            color="yellow"
                            variant="light"
                            leftSection={<IconTrophy size={12} />}
                            onClick={() => setDuququSummaryOpen(true)}
                          >
                            结算
                          </Button>
                        )}
                      </Group>
                    </Paper>
                  )}

                  <Box flex={1} style={{ minHeight: 0, overflow: "auto" }}>
                    <GameInfo headers={headers} />
                  </Box>
                  <Group grow>
                    {gameState === "playing" && (
                      <Button
                        variant="default"
                        color="red"
                        onClick={isEngineVsEngine ? handleAbort : handleResign}
                        leftSection={<IconX />}
                      >
                        {isEngineVsEngine ? "Abort" : "Resign"}
                      </Button>
                    )}
                    {gameState === "gameOver" && (
                      <Button variant="default" onClick={handleNewGame} leftSection={<IconPlus />}>
                        New Game
                      </Button>
                    )}
                    <Button
                      variant="default"
                      onClick={() => changeToAnalysisMode()}
                      leftSection={<IconZoomCheck />}
                    >
                      Analyze
                    </Button>

                    {hasEngine && (
                      <Button
                        variant="default"
                        onClick={() => toggleLogsOpened()}
                        leftSection={<IconFileText size="1rem" />}
                      >
                        Engine Logs
                      </Button>
                    )}
                  </Group>
                </Stack>
              )}
            </>
          )}
        </Paper>
        </div>
      </Portal>
      <Portal target="#bottomRight" style={{ height: "100%" }}>
        {gameState === "settingUp" && editingMode ? (
          <EditingCard
            boardRef={boardRef}
            setEditingMode={toggleEditingMode}
            selectedPiece={selectedPiece}
            setSelectedPiece={setSelectedPiece}
          />
        ) : (
          <Stack h="100%" gap="xs">
            <GameNotation
              topBar
              controls={
                <BoardControls
                  editingMode={gameState === "settingUp" && editingMode}
                  toggleEditingMode={toggleEditingMode}
                  dirty={false}
                  canTakeBack={onePlayerIsEngine}
                  onTakeBack={onTakeBack}
                  disableVariations
                  allowEditing={gameState === "settingUp"}
                />
              }
            />
            <MoveControls />
          </Stack>
        )}
      </Portal>
    </>
  );
}

export default BoardGame;
