import type { DrawBrushes, DrawShape } from "@lichess-org/chessground/draw";
import { ActionIcon, Box, Center, Group, Text, useMantineTheme } from "@mantine/core";
import { useElementSize } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import {
  IconChevronLeft,
  IconChevronRight,
  IconChevronsLeft,
  IconChevronsRight,
  IconGauge,
  IconSwitchVertical,
  IconTargetArrow,
} from "@tabler/icons-react";
import {
  makeSquare,
  makeUci,
  type NormalMove,
  type Piece,
  parseSquare,
  parseUci,
  type SquareName,
} from "chessops";
import { chessgroundDests, chessgroundMove } from "chessops/compat";
import { makeFen, parseFen } from "chessops/fen";
import { makeSan } from "chessops/san";
import { useAtom, useAtomValue } from "jotai";
import { memo, useCallback, useContext, useLayoutEffect, useMemo, useState } from "react";
import { useHotkeys } from "react-hotkeys-hook";
import { useTranslation } from "react-i18next";
import { match } from "ts-pattern";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { Chessground, type ChessgroundRef } from "@/chessground/Chessground";
import {
  autoPromoteAtom,
  bestMovesFamily,
  currentEvalOpenAtom,
  currentShowCommentsAtom,
  currentTabAtom,
  deckAtomFamily,
  enableBoardScrollAtom,
  eraseDrawablesOnClickAtom,
  forcedEnPassantAtom,
  is3dAtom,
  materialDisplayAtom,
  moveHighlightAtom,
  moveInputAtom,
  practiceCardStartTimeAtom,
  practiceSessionStatsAtom,
  practiceStateAtom,
  showArrowsAtom,
  showConsecutiveArrowsAtom,
  showCoordinatesAtom,
  showDestsAtom,
  showVariationArrowsAtom,
  snapArrowsAtom,
} from "@/state/atoms";
import { keyMapAtom } from "@/state/keybinds";
import classes from "@/styles/Chessboard.module.css";
import { ANNOTATION_INFO, isBasicAnnotation } from "@/utils/annotation";
import { getMoveDestination, getVariationLine } from "@/utils/chess";
import { chessopsError, forceEnPassant, positionFromFen } from "@/utils/chessops";
import { getTabFile, getTabGameNumber } from "@/utils/tabs";
import ShowMaterial from "../common/ShowMaterial";
import { TreeStateContext } from "../common/TreeStateContext";
import FideInfo from "../databases/FideInfo";
import { updateCardPerformance } from "../files/opening";
import { arrowColors } from "../panels/analysis/BestMoves";
import AnnotationHint from "./AnnotationHint";
import { WatchPauseButton } from "../watch/WatchPauseButton";
import { getWatchSession } from "@/utils/lichess/watch";
import {
  activeTabAtom,
  currentPlaySelfAssistAtom,
  currentThreatAtom,
  watchRecArrowColorAtom,
  watchRecArrowOpacityAtom,
  watchStatesAtom,
} from "@/state/atoms";
import { getClockInfo } from "@/utils/clock";
import { getWatchTab } from "@/utils/lichess/watch";
import { BoardBar } from "./BoardBar";
import Clock from "./Clock";
import EvalBar from "./EvalBar";
import { useTouchDraw } from "./useTouchDraw";
import MoveInput from "./MoveInput";
import PromotionModal from "./PromotionModal";

function NavClockBadge({
  seconds,
  color,
  active,
  edge,
}: {
  seconds: number;
  color: "white" | "black";
  active: boolean;
  edge: "top" | "bottom";
}) {
  const s = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return (
    <div
      className={`nav-clock-badge nav-clock-${color} ${active ? "nav-clock-active" : ""}`}
      data-testid={`nav-clock-${edge}`}
      data-clock-color={color}
      aria-label={`${color === "white" ? "白方" : "黑方"}剩余时间 ${mins}分${secs}秒`}
    >
      <span className="nav-clock-min">{String(mins).padStart(2, "0")}</span>
      <span className="nav-clock-sec">{String(secs).padStart(2, "0")}</span>
    </div>
  );
}

function AndroidBoardNav({
  orientation,
  turn,
  whiteClockSec,
  blackClockSec,
  isPlayMode,
}: {
  orientation: "white" | "black";
  turn: "white" | "black";
  whiteClockSec?: number;
  blackClockSec?: number;
  isPlayMode: boolean;
}) {
  const store = useContext(TreeStateContext)!;
  const activeTab = useAtomValue(activeTabAtom);
  const [threat, setThreat] = useAtom(currentThreatAtom);
  const [playSelfAssist, setPlaySelfAssist] = useAtom(currentPlaySelfAssistAtom);
  const isWatchTab = Boolean(activeTab && getWatchTab(activeTab));

  const next = useStore(store, (s) => s.goToNext);
  const previous = useStore(store, (s) => s.goToPrevious);
  const start = useStore(store, (s) => s.goToStart);
  const end = useStore(store, (s) => s.goToEnd);
  const handleEnd = () => {
    end();
    if (activeTab) {
      const session = getWatchSession(activeTab);
      if (session?.isPaused()) {
        session.setPaused(false);
      }
    }
  };
  const handleFlip = () => {
    const state = store.getState();
    const cur = state.headers.orientation || "white";
    state.setHeaders({
      ...state.headers,
      orientation: cur === "black" ? "white" : "black",
    });
  };

  const topColor: "white" | "black" = orientation === "white" ? "black" : "white";
  const bottomColor: "white" | "black" = orientation;
  const topSec = topColor === "white" ? whiteClockSec : blackClockSec;
  const bottomSec = bottomColor === "white" ? whiteClockSec : blackClockSec;
  const showClocks = topSec !== undefined || bottomSec !== undefined;

  return (
    <div className="android-board-nav" data-testid="android-board-nav">
      {showClocks && topSec !== undefined && (
        <NavClockBadge seconds={topSec} color={topColor} active={turn === topColor} edge="top" />
      )}
      <div className="android-board-nav-buttons">
        <ActionIcon variant="default" size="lg" onClick={start} aria-label="First move">
          <IconChevronsLeft />
        </ActionIcon>
        <ActionIcon variant="default" size="lg" onClick={previous} aria-label="Previous move">
          <IconChevronLeft />
        </ActionIcon>
        <ActionIcon variant="default" size="lg" onClick={next} aria-label="Next move">
          <IconChevronRight />
        </ActionIcon>
        <ActionIcon variant="default" size="lg" onClick={handleEnd} aria-label="Last move">
          <IconChevronsRight />
        </ActionIcon>
        <WatchPauseButton />
        {isWatchTab && (
          <ActionIcon
            variant={threat ? "filled" : "default"}
            color={threat ? "red" : undefined}
            size="lg"
            onClick={() => setThreat(!threat)}
            aria-label="威胁箭头"
            title="威胁箭头（显示对手威胁）"
            data-testid="watch-threat-toggle"
            data-active={threat ? "true" : "false"}
          >
            <IconTargetArrow />
          </ActionIcon>
        )}
        {isPlayMode && (
          <ActionIcon
            variant={playSelfAssist ? "filled" : "default"}
            color={playSelfAssist ? "blue" : undefined}
            size="lg"
            onClick={() => setPlaySelfAssist(!playSelfAssist)}
            aria-label="己方实时评价"
            title="己方实时评价（仅显示己方着法评价与评估条）"
            data-testid="play-self-assist-toggle"
            data-active={playSelfAssist ? "true" : "false"}
          >
            <IconGauge />
          </ActionIcon>
        )}
        <ActionIcon
          variant="default"
          size="lg"
          onClick={handleFlip}
          aria-label="翻转棋盘"
          title="翻转棋盘"
          className="flip-board-nav-btn"
        >
          <IconSwitchVertical />
        </ActionIcon>
      </div>
      {showClocks && bottomSec !== undefined && (
        <NavClockBadge seconds={bottomSec} color={bottomColor} active={turn === bottomColor} edge="bottom" />
      )}
    </div>
  );
}

const LARGE_BRUSH = 11;
const MEDIUM_BRUSH = 7.5;
const SMALL_BRUSH = 4;
const BAR_HEIGHT = "1.9rem";

interface ChessboardProps {
  editingMode: boolean;
  viewOnly?: boolean;
  disableVariations?: boolean;
  movable?: "both" | "white" | "black" | "turn" | "none";
  boardRef: React.MutableRefObject<HTMLDivElement | null>;
  whiteTime?: number;
  blackTime?: number;
  practicing?: boolean;
  selectedPiece?: Piece | null;
  onMove?: (uci: string) => void;
  cgRef?: React.Ref<ChessgroundRef>;
  enablePremoves?: boolean;
}

function Board({
  editingMode,
  viewOnly,
  disableVariations,
  movable = "turn",
  boardRef,
  whiteTime,
  blackTime,
  practicing,
  selectedPiece,
  onMove,
  cgRef,
  enablePremoves = false,
}: ChessboardProps) {
  const { t } = useTranslation();

  const is3d = useAtomValue(is3dAtom);

  const store = useContext(TreeStateContext)!;

  const root = useStore(store, (s) => s.root);
  const rootFen = useStore(store, (s) => s.root.fen);
  const moves = useStore(
    store,
    useShallow((s) => getVariationLine(s.root, s.position)),
  );
  const headers = useStore(store, (s) => s.headers);
  const currentNode = useStore(store, (s) => s.currentNode());

  const arrows = useAtomValue(
    bestMovesFamily({
      fen: rootFen,
      gameMoves: moves,
    }),
  );

  const goToNext = useStore(store, (s) => s.goToNext);
  const goToPrevious = useStore(store, (s) => s.goToPrevious);
  const storeMakeMove = useStore(store, (s) => s.makeMove);
  const setHeaders = useStore(store, (s) => s.setHeaders);
  const clearShapes = useStore(store, (s) => s.clearShapes);
  const setShapes = useStore(store, (s) => s.setShapes);
  const setFen = useStore(store, (s) => s.setFen);

  const [pos, error] = positionFromFen(currentNode.fen);
  const [whiteFideOpen, setWhiteFideOpen] = useState(false);
  const [blackFideOpen, setBlackFideOpen] = useState(false);

  const moveInput = useAtomValue(moveInputAtom);
  const showDests = useAtomValue(showDestsAtom);
  const moveHighlight = useAtomValue(moveHighlightAtom);
  const showArrows = useAtomValue(showArrowsAtom);
  const showVariationArrows = useAtomValue(showVariationArrowsAtom);
  const showConsecutiveArrows = useAtomValue(showConsecutiveArrowsAtom);
  const eraseDrawablesOnClick = useAtomValue(eraseDrawablesOnClickAtom);
  const autoPromote = useAtomValue(autoPromoteAtom);
  const forcedEP = useAtomValue(forcedEnPassantAtom);
  const showCoordinates = useAtomValue(showCoordinatesAtom);
  const materialDisplay = useAtomValue(materialDisplayAtom);

  let dests: Map<SquareName, SquareName[]> = pos ? chessgroundDests(pos) : new Map();
  if (forcedEP && pos) {
    dests = forceEnPassant(dests, pos);
  }

  const [pendingMove, setPendingMove] = useState<NormalMove | null>(null);

  const turn = pos?.turn || "white";
  const orientation = headers.orientation || "white";
  const toggleOrientation = () =>
    setHeaders({
      ...headers,
      fen: root.fen,
      orientation: orientation === "black" ? "white" : "black",
    });

  const keyMap = useAtomValue(keyMapAtom);
  useHotkeys(keyMap.SWAP_ORIENTATION.keys, () => toggleOrientation());
  const currentTab = useAtomValue(currentTabAtom);
  const tabFile = getTabFile(currentTab);
  const [evalOpen, setEvalOpen] = useAtom(currentEvalOpenAtom);
  const playSelfAssist = useAtomValue(currentPlaySelfAssistAtom);
  const threat = useAtomValue(currentThreatAtom);
  const activeTab = useAtomValue(activeTabAtom);
  const watchStates = useAtomValue(watchStatesAtom);
  const isPlayMode = currentTab?.type === "play";

  const [deck, setDeck] = useAtom(
    deckAtomFamily({
      file: tabFile?.path || "",
      game: getTabGameNumber(currentTab),
    }),
  );

  const [practiceState, setPracticeState] = useAtom(practiceStateAtom);
  const [sessionStats, setSessionStats] = useAtom(practiceSessionStatsAtom);
  const cardStartTime = useAtomValue(practiceCardStartTimeAtom);

  async function makeMove(move: NormalMove) {
    if (!pos) return;
    const san = makeSan(pos, move);
    if (practicing) {
      const c = deck.positions.find((c) => c.fen === currentNode.fen);
      if (!c) {
        return;
      }

      const i = deck.positions.indexOf(c);
      const timeTaken = Date.now() - cardStartTime;

      if (san !== c.answer) {
        if (sessionStats.mode !== "full") {
          updateCardPerformance(setDeck, i, c.card, 1);
        }
        setPracticeState({
          phase: "incorrect",
          currentFen: c.fen,
          answer: c.answer,
          playedMove: san,
          positionIndex: i,
          timeTaken,
        });
        setSessionStats((prev) => ({
          ...prev,
          incorrect: prev.incorrect + 1,
          streak: 0,
        }));
        notifications.show({
          title: t("Common.Incorrect"),
          message: t("Board.Practice.CorrectMoveWas", { move: c.answer }),
          color: "red",
        });
        await new Promise((resolve) => setTimeout(resolve, 500));
        goToNext();
      } else {
        storeMakeMove({
          payload: move,
        });
        setPendingMove(null);
        setPracticeState({
          phase: "correct",
          currentFen: c.fen,
          answer: c.answer,
          positionIndex: i,
          timeTaken,
        });
      }
    } else {
      storeMakeMove({
        payload: move,
        clock: pos.turn === "white" ? whiteTime : blackTime,
      });
      setPendingMove(null);

      if (onMove) {
        onMove(makeUci(move));
      }
    }
  }

  let shapes: DrawShape[] = [];
  if (!isPlayMode && (showArrows || threat) && (evalOpen || currentTab?.type === "analysis") && arrows.size > 0 && pos) {
    const entries = Array.from(arrows.entries()).sort((a, b) => a[0] - b[0]);
    for (const [i, moves] of entries) {
      if (i < 4) {
        const bestWinChance = moves[0].winChance;
        for (const [j, { pv, winChance }] of moves.entries()) {
          const posClone = pos.clone();
          let prevSquare = null;
          for (const [ii, uci] of pv.entries()) {
            const m = parseUci(uci)! as NormalMove;

            posClone.play(m);
            const from = makeSquare(m.from)!;
            const to = makeSquare(m.to)!;
            if (prevSquare === null) {
              prevSquare = from;
            }
            const brushSize = match(bestWinChance - winChance)
              .when(
                (d) => d < 2.5,
                () => LARGE_BRUSH,
              )
              .when(
                (d) => d < 5,
                () => MEDIUM_BRUSH,
              )
              .otherwise(() => SMALL_BRUSH);

            if (ii === 0 || (showConsecutiveArrows && j === 0 && ii % 2 === 0)) {
              if (
                ii < 5 && // max 3 arrows
                !shapes.find((s) => s.orig === from && s.dest === to) &&
                prevSquare === from
              ) {
                shapes.push({
                  orig: from,
                  dest: to,
                  brush: j === 0 ? arrowColors[i].strong : arrowColors[i].pale,
                  modifiers: {
                    lineWidth: brushSize,
                  },
                });
                prevSquare = to;
              } else {
                break;
              }
            }
          }
        }
      }
    }
  }

  // Variation arrows: show all children moves when there are alternatives
  if (showVariationArrows && !practicing && currentNode.children.length > 1) {
    for (const child of currentNode.children) {
      if (child.move) {
        const m = child.move as NormalMove;
        const from = makeSquare(m.from);
        const to = makeSquare(m.to);
        if (from && to && !shapes.find((s) => s.orig === from && s.dest === to)) {
          shapes.push({
            orig: from,
            dest: to,
            brush: "variation",
            modifiers: {
              lineWidth: MEDIUM_BRUSH,
            },
          });
        }
      }
    }
  }

  const awaitingMove = practicing && practiceState.phase === "waiting";
  if (!awaitingMove && currentNode.shapes.length > 0) {
    shapes = shapes.concat(currentNode.shapes);
  }

  const touchPreview = useTouchDraw({
    boardRef,
    fen: currentNode.fen,
    orientation,
    enabled: !editingMode,
    setShapes,
  });
  if (touchPreview) {
    shapes = shapes.concat([touchPreview]);
  }

  const position = useStore(store, (s) => s.position);
  const watchClockState = activeTab ? watchStates[activeTab] : undefined;
  const clockInfo = getClockInfo({
    headers,
    root,
    currentClock: currentNode.clock,
    position,
    pos,
    whiteTime,
    blackTime,
  });
  const navWhiteClockSec =
    whiteTime !== undefined
      ? whiteTime / 1000
      : watchClockState?.whiteClockSec ?? clockInfo.white.value;
  const navBlackClockSec =
    blackTime !== undefined
      ? blackTime / 1000
      : watchClockState?.blackClockSec ?? clockInfo.black.value;
  const hasClock =
    !isPlayMode &&
    (whiteTime !== undefined ||
      blackTime !== undefined ||
      !!headers.time_control ||
      !!headers.white_time_control ||
      !!headers.black_time_control);

  const practiceLock = !!practicing && !deck.positions.find((c) => c.fen === currentNode.fen);

  const movableColor: "white" | "black" | "both" | undefined = useMemo(() => {
    return practiceLock
      ? undefined
      : editingMode
        ? "both"
        : match(movable)
            .with("white", () => "white" as const)
            .with("black", () => "black" as const)
            .with("turn", () => turn)
            .with("both", () => "both" as const)
            .with("none", () => undefined)
            .exhaustive();
  }, [practiceLock, editingMode, movable, turn]);

  const theme = useMantineTheme();
  const color = ANNOTATION_INFO[currentNode.annotations[0]]?.color || "gray";
  const lightColor = theme.colors[color][6];
  const darkColor = theme.colors[color][8];

  const [enableBoardScroll] = useAtom(enableBoardScrollAtom);
  const [snapArrows] = useAtom(snapArrowsAtom);
  const showComments = useAtomValue(currentShowCommentsAtom);
  const visualAnnotation = showComments ? currentNode.annotations[0] : "";

  const setBoardFen = useCallback(
    (fen: string) => {
      if (!fen || !editingMode) {
        return;
      }
      const newFen = `${fen} ${currentNode.fen.split(" ").slice(1).join(" ")}`;

      if (newFen !== currentNode.fen) {
        setFen(newFen);
      }
    },
    [editingMode, currentNode, setFen],
  );

  useHotkeys(keyMap.TOGGLE_EVAL_BAR.keys, () => setEvalOpen((e) => !e));

  const square = getMoveDestination(currentNode);

  const lastMove =
    currentNode.move && square !== undefined
      ? [chessgroundMove(currentNode.move)[0], makeSquare(square)!]
      : undefined;

  const topPlayer = orientation === "white" ? headers.black : headers.white;
  const bottomPlayer = orientation === "white" ? headers.white : headers.black;
  const { ref: containerRef, height: containerHeight } = useElementSize();

  // Keep the annotation overlay exactly on top of the rendered <cg-board>. On some Android
  // WebViews the .chessboard flex container can end up wider than the square cg-board inside
  // it, so an overlay stretched with `inset: 0` would be too wide and shift the badge.
  // Measuring cg-board's rect relative to .chessboard makes the overlay immune to that.
  const [annotationRect, setAnnotationRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  useLayoutEffect(() => {
    const parent = boardRef.current;
    if (!parent) return;
    let observedBoard: Element | null = null;
    const measure = () => {
      const el = boardRef.current;
      if (!el) return;
      const cgBoard = el.querySelector("cg-board");
      if (!cgBoard) return;
      if (resizeObserver && observedBoard !== cgBoard) {
        if (observedBoard) resizeObserver.unobserve(observedBoard);
        resizeObserver.observe(cgBoard);
        observedBoard = cgBoard;
      }
      const cgRect = cgBoard.getBoundingClientRect();
      const parentRect = el.getBoundingClientRect();
      if (cgRect.width <= 0 || cgRect.height <= 0) return;
      // getBoundingClientRect is relative to the border box; absolute children are placed
      // relative to the padding box, so subtract the border widths.
      const next = {
        left: cgRect.left - parentRect.left - el.clientLeft,
        top: cgRect.top - parentRect.top - el.clientTop,
        width: cgRect.width,
        height: cgRect.height,
      };
      setAnnotationRect((prev) =>
        prev &&
        Math.abs(prev.left - next.left) < 0.5 &&
        Math.abs(prev.top - next.top) < 0.5 &&
        Math.abs(prev.width - next.width) < 0.5 &&
        Math.abs(prev.height - next.height) < 0.5
          ? prev
          : next,
      );
    };
    const resizeObserver =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => measure()) : null;
    resizeObserver?.observe(parent);
    // cg-board may be (re)created by chessground after this effect runs.
    const mutationObserver =
      typeof MutationObserver !== "undefined" ? new MutationObserver(() => measure()) : null;
    mutationObserver?.observe(parent, { childList: true, subtree: true });
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    measure();
    return () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("resize", measure);
    };
  }, [boardRef, is3d]);

  return (
    <>
      <Box
        w="100%"
        h="100%"
        ref={containerRef}
        className={currentTab?.type === "analysis" ? "analysis-board-root" : "play-board-root"}
      >
        <Box
          style={{
            display: "flex",
            flexDirection: "column",
            width: "100%",
            height: "100%",
            gap: "0.5rem",
            flexWrap: "nowrap",
            overflow: "hidden",
            margin: "0 auto",
            maxWidth:
              containerHeight > 0
                ? `calc(${containerHeight}px - 2 * ${BAR_HEIGHT} - 1rem + 25px + var(--mantine-spacing-sm))`
                : undefined,
          }}
        >
          {!isPlayMode && (
          <BoardBar
            className="board-player-bar"
            name={topPlayer}
            rating={orientation === "white" ? headers.black_elo : headers.white_elo}
            onNameClick={() => {
              if (orientation === "white") {
                setBlackFideOpen(true);
              } else {
                setWhiteFideOpen(true);
              }
            }}
            height={BAR_HEIGHT}
          >
            <ShowMaterial
              fen={currentNode.fen}
              color={orientation === "white" ? "black" : "white"}
              mode={materialDisplay}
            />
            {hasClock && (
              <Clock
                color={orientation === "black" ? "white" : "black"}
                turn={turn}
                whiteTime={whiteTime}
                blackTime={blackTime}
              />
            )}
          </BoardBar>
          )}
          <Group
            style={{
              position: "relative",
              flexWrap: "nowrap",
              flex: 1,
              minHeight: 0,
            }}
            gap="sm"
          >
            <AndroidBoardNav
              orientation={orientation}
              turn={turn}
              whiteClockSec={navWhiteClockSec}
              blackClockSec={navBlackClockSec}
              isPlayMode={isPlayMode}
            />
            <Box
              className="board-eval-slot"
              h="100%"
              style={{
                width: 25,
              }}
            >
              {!isPlayMode && !evalOpen && currentTab?.type !== "analysis" && (
                <Center h="100%" w="100%">
                  <ActionIcon
                    size="1rem"
                    onClick={() => setEvalOpen(true)}
                    onContextMenu={(e) => {
                      setEvalOpen(true);
                      e.preventDefault();
                    }}
                  >
                    <IconChevronRight />
                  </ActionIcon>
                </Center>
              )}
              {(isPlayMode ? playSelfAssist : evalOpen || currentTab?.type === "analysis") && (
                <EvalBar score={currentNode.score || null} orientation={orientation} />
              )}
            </Box>
            <Box
              style={
                isBasicAnnotation(visualAnnotation)
                  ? {
                      "--light-color": lightColor,
                      "--dark-color": darkColor,
                    }
                  : undefined
              }
              className={`${classes.chessboard} ${is3d ? "is3d" : ""}`}
              ref={boardRef}
              onClick={() => {
                eraseDrawablesOnClick && clearShapes();
              }}
              onWheel={(e) => {
                if (enableBoardScroll) {
                  if (e.deltaY > 0) {
                    goToNext();
                  } else {
                    goToPrevious();
                  }
                }
              }}
            >
              {!isPlayMode && currentNode.watchRec && (
                <WatchRecArrowLayer
                  rec={currentNode.watchRec}
                  orientation={orientation}
                  rect={annotationRect}
                />
              )}
              {(isPlayMode ? playSelfAssist : showComments) &&
                currentNode.annotations.length > 0 &&
                currentNode.move &&
                square !== undefined && (
                  <Box
                    pos="absolute"
                    style={
                      annotationRect
                        ? {
                            left: annotationRect.left,
                            top: annotationRect.top,
                            width: annotationRect.width,
                            height: annotationRect.height,
                            pointerEvents: "none",
                            zIndex: 10,
                          }
                        : {
                            inset: 0,
                            pointerEvents: "none",
                            zIndex: 10,
                          }
                    }
                  >
                    <AnnotationHint
                      orientation={orientation}
                      square={square}
                      annotation={currentNode.annotations[0]}
                    />
                  </Box>
                )}
              <PromotionModal
                pendingMove={pendingMove}
                cancelMove={() => setPendingMove(null)}
                confirmMove={(p) => {
                  if (pendingMove) {
                    makeMove({
                      from: pendingMove.from,
                      to: pendingMove.to,
                      promotion: p,
                    });
                  }
                }}
                turn={turn}
                orientation={orientation}
              />

              <Chessground
                ref={cgRef}
                setBoardFen={setBoardFen}
                orientation={orientation}
                fen={currentNode.fen}
                animation={{ enabled: !editingMode }}
                coordinates={showCoordinates !== "no"}
                coordinatesOnSquares={showCoordinates === "all"}
                movable={{
                  free: editingMode,
                  color: movableColor,
                  dests:
                    editingMode || viewOnly
                      ? undefined
                      : disableVariations && currentNode.children.length > 0
                        ? undefined
                        : dests,
                  showDests,
                  events: {
                    after(orig, dest, metadata) {
                      if (!editingMode) {
                        const from = parseSquare(orig)!;
                        const to = parseSquare(dest)!;

                        if (pos) {
                          if (
                            pos.board.get(from)?.role === "pawn" &&
                            ((dest[1] === "8" && turn === "white") ||
                              (dest[1] === "1" && turn === "black"))
                          ) {
                            if (autoPromote && !metadata.ctrlKey) {
                              makeMove({
                                from,
                                to,
                                promotion: "queen",
                              });
                            } else {
                              setPendingMove({
                                from,
                                to,
                              });
                            }
                          } else {
                            makeMove({
                              from,
                              to,
                            });
                          }
                        }
                      }
                    },
                  },
                }}
                events={{
                  select: (key) => {
                    if (editingMode && selectedPiece) {
                      const square = parseSquare(key);
                      if (square) {
                        const setup = parseFen(currentNode.fen).unwrap();
                        setup.board.set(square, selectedPiece);
                        setFen(makeFen(setup));
                      }
                    }
                  },
                }}
                turnColor={turn}
                check={moveHighlight && pos?.isCheck()}
                lastMove={moveHighlight && !editingMode ? lastMove : undefined}
                premovable={{
                  enabled: enablePremoves && !editingMode && !viewOnly,
                }}
                draggable={{
                  enabled: true,
                  deleteOnDropOff: editingMode,
                }}
                drawable={{
                  enabled: true,
                  visible: true,
                  defaultSnapToValidMove: snapArrows,
                  autoShapes: shapes,
                  brushes: {
                    variation: {
                      key: "v",
                      color: "#9b59b6",
                      opacity: 0.8,
                      lineWidth: 10,
                    },
                  } as unknown as DrawBrushes,
                  onChange: (shapes) => {
                    setShapes(shapes);
                  },
                }}
              />
            </Box>
          </Group>
          {!isPlayMode && (
          <BoardBar
            className="board-player-bar"
            name={bottomPlayer}
            rating={orientation === "white" ? headers.white_elo : headers.black_elo}
            onNameClick={() => {
              if (orientation === "white") {
                setWhiteFideOpen(true);
              } else {
                setBlackFideOpen(true);
              }
            }}
            height={BAR_HEIGHT}
          >
            {error && (
              <Text ta="center" c="red">
                {t(chessopsError(error))}
              </Text>
            )}

            {moveInput && <MoveInput currentNode={currentNode} />}

            <ShowMaterial fen={currentNode.fen} color={orientation} mode={materialDisplay} />
            {hasClock && (
              <Clock color={orientation} turn={turn} whiteTime={whiteTime} blackTime={blackTime} />
            )}
          </BoardBar>
          )}
        </Box>
      </Box>
      <FideInfo opened={whiteFideOpen} setOpened={setWhiteFideOpen} name={headers.white} />
      <FideInfo opened={blackFideOpen} setOpened={setBlackFideOpen} name={headers.black} />
    </>
  );
}


function WatchRecArrowLayer({
  rec,
  orientation,
  rect,
}: {
  rec: { orig: string; dest: string };
  orientation: "white" | "black";
  rect: { left: number; top: number; width: number; height: number } | null;
}) {
  const arrowColor = useAtomValue(watchRecArrowColorAtom) || "#90EE90";
  const arrowOpacityPct = useAtomValue(watchRecArrowOpacityAtom);
  const arrowOpacity = Math.max(0.05, Math.min(1, (Number.isFinite(arrowOpacityPct) ? arrowOpacityPct : 70) / 100));
  const coords = (sq: string) => {
    const file = sq.charCodeAt(0) - 97;
    const rank = Number(sq[1]) - 1;
    if (orientation === "white") {
      return { x: file + 0.5, y: 7 - rank + 0.5 };
    }
    return { x: 7 - file + 0.5, y: rank + 0.5 };
  };
  const from = coords(rec.orig);
  const to = coords(rec.dest);
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.01) return null;
  const ux = dx / len;
  const uy = dy / len;
  const headLen = 0.38;
  const headHalfW = 0.24;
  // Slightly inset tip so it sits cleanly inside destination square
  const tipX = to.x - ux * 0.08;
  const tipY = to.y - uy * 0.08;
  const baseX = tipX - ux * headLen;
  const baseY = tipY - uy * headLen;
  const leftX = baseX - uy * headHalfW;
  const leftY = baseY + ux * headHalfW;
  const rightX = baseX + uy * headHalfW;
  const rightY = baseY - ux * headHalfW;
  return (
    <Box
      pos="absolute"
      style={
        rect
          ? {
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height,
              pointerEvents: "none",
              zIndex: 9,
            }
          : {
              inset: 0,
              pointerEvents: "none",
              zIndex: 9,
            }
      }
    >
      <svg
        className="watch-rec-arrow-layer"
        data-watch-rec={`${rec.orig}${rec.dest}`}
        data-arrow-color={arrowColor}
        data-arrow-opacity={String(arrowOpacity)}
        viewBox="0 0 8 8"
        style={{ width: "100%", height: "100%", display: "block", overflow: "visible" }}
      >
        <g opacity={arrowOpacity}>
          <line
            x1={from.x}
            y1={from.y}
            x2={baseX}
            y2={baseY}
            stroke={arrowColor}
            strokeWidth={0.18}
            strokeLinecap="round"
          />
          <polygon
            points={`${tipX},${tipY} ${leftX},${leftY} ${rightX},${rightY}`}
            fill={arrowColor}
          />
        </g>
      </svg>
    </Box>
  );
}

export default memo(Board);
