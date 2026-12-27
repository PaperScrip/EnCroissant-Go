import { DragDropContext, Draggable, Droppable } from "@hello-pangea/dnd";
import {
  Accordion,
  ActionIcon,
  Badge,
  Button,
  Card,
  Group,
  Paper,
  Modal,
  Popover,
  ScrollArea,
  Space,
  Stack,
  Tabs,
  Text,
} from "@mantine/core";
import {
  IconChevronsRight,
  IconPlayerPause,
  IconSelector,
  IconSettings,
} from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import { useAtom, useAtomValue } from "jotai";
import { memo, startTransition, useContext, useDeferredValue, useEffect, useMemo, useOptimistic, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import {
  activeTabAtom,
  allEnabledAtom,
  currentAnalysisTabAtom,
  currentExpandedEnginesAtom,
  enableAllAtom,
  engineMovesFamily,
  enginesAtom,
} from "@/state/atoms";
import { getVariationLine } from "@/utils/chess";
import { getPiecesCount, hasCaptures, isOp1, positionFromFen } from "@/utils/chessops";
import type { Engine } from "@/utils/engines";
import { getInitials } from "@/utils/format";
import BestMoves, { arrowColors } from "./BestMoves";
import EngineSelection from "./EngineSelection";
import LogsPanel from "./LogsPanel";
import ReportPanel from "./ReportPanel";
import ScoreBubble from "./ScoreBubble";
import TablebaseInfo from "./TablebaseInfo";

function AnalysisPanel() {
  const { t } = useTranslation();

  const store = useContext(TreeStateContext)!;
  const rootFen = useStore(store, (s) => s.root.fen);
  const headers = useStore(store, (s) => s.headers);
  const currentNodeFen = useStore(
    store,
    useShallow((s) => s.currentNode().fen),
  );
  const moves = useStore(
    store,
    useShallow((s) => getVariationLine(s.root, s.position)),
  );
  const currentNodeHalfMoves = useStore(
    store,
    useShallow((s) => s.currentNode().halfMoves),
  );

  const [engines, setEngines] = useAtom(enginesAtom);
  const [optimisticEngines, setOptimisticEngines] = useOptimistic<Engine[], Engine[]>(
    engines ?? [],
    (_, newEngines) => newEngines,
  );

  const loadedEngines = useMemo(
    () => optimisticEngines.filter((e) => e.loaded),
    [optimisticEngines],
  );

  const [, enable] = useAtom(enableAllAtom);
  const allEnabled = useAtomValue(allEnabledAtom);

  const [tab, setTab] = useAtom(currentAnalysisTabAtom);
  const [enginePickerOpen, setEnginePickerOpen] = useState(false);
  const [enginePickerView, setEnginePickerView] = useState<"engines" | "logs">("engines");

  useEffect(() => {
    const openPicker = () => {
      setEnginePickerView("engines");
      setEnginePickerOpen(true);
    };
    const openLogs = () => {
      setEnginePickerView("logs");
      setEnginePickerOpen(true);
    };
    window.addEventListener("ec-open-engine-picker", openPicker);
    window.addEventListener("ec-open-engine-logs", openLogs);
    if (sessionStorage.getItem("ec-open-engine-picker") === "1") {
      sessionStorage.removeItem("ec-open-engine-picker");
      openPicker();
    }
    return () => {
      window.removeEventListener("ec-open-engine-picker", openPicker);
      window.removeEventListener("ec-open-engine-logs", openLogs);
    };
  }, []);
  const [expanded, setExpanded] = useAtom(currentExpandedEnginesAtom);

  const [pos] = positionFromFen(currentNodeFen);
  const navigate = useNavigate();

  // Feature 7: Long-press (~350ms) on an engine card, then drag to reorder.
  // Android WebView scrolls the parent ScrollArea and cancels pointer events, so once
  // the long-press activates we lock touch-action and preventDefault on a non-passive
  // window touchmove listener. Movement before activation still scrolls normally.
  const [longPressDrag, setLongPressDrag] = useState<{
    sourceIndex: number;
    targetIndex: number;
    deltaY: number;
  } | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressRef = useRef<{
    x: number;
    y: number;
    index: number;
    el: HTMLElement;
    active: boolean;
  } | null>(null);
  const dragRef = useRef<{ sourceIndex: number; targetIndex: number; startY: number } | null>(null);
  const suppressNextClickRef = useRef(false);
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const lockedScrollRef = useRef<{ el: HTMLElement; touchAction: string; overflow: string }[]>([]);
  const detachGestureRef = useRef<(() => void) | null>(null);
  const loadedEnginesRef = useRef(loadedEngines);
  loadedEnginesRef.current = loadedEngines;
  const enginesRef = useRef(optimisticEngines);
  enginesRef.current = optimisticEngines;

  const cancelLongPressTimer = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const unlockScroll = () => {
    for (const item of lockedScrollRef.current) {
      item.el.style.touchAction = item.touchAction;
      item.el.style.overflow = item.overflow;
    }
    lockedScrollRef.current = [];
  };

  const lockScrollFrom = (from: HTMLElement) => {
    unlockScroll();
    let node: HTMLElement | null = from;
    while (node) {
      const viewport = node.classList.contains("mantine-ScrollArea-viewport");
      if (viewport || node === from) {
        lockedScrollRef.current.push({
          el: node,
          touchAction: node.style.touchAction,
          overflow: node.style.overflow,
        });
        node.style.touchAction = "none";
        if (viewport) node.style.overflow = "hidden";
      }
      node = node.parentElement;
    }
  };

  const detachGesture = () => {
    detachGestureRef.current?.();
    detachGestureRef.current = null;
  };

  useEffect(
    () => () => {
      cancelLongPressTimer();
      detachGesture();
      unlockScroll();
    },
    [],
  );

  const computeTargetIndex = (clientY: number, fallback: number): number => {
    const items = loadedEnginesRef.current
      .map((e, idx) => {
        const el = cardRefs.current.get(e.id);
        const rect = el?.getBoundingClientRect();
        return { idx, mid: rect ? rect.top + rect.height / 2 : 0, hasRect: Boolean(rect) };
      })
      .filter((x) => x.hasRect);
    if (items.length === 0) return fallback;
    for (let i = 0; i < items.length; i++) {
      if (clientY < items[i].mid) return items[i].idx;
    }
    return items[items.length - 1].idx;
  };

  const commitReorder = (sourceIndex: number, targetIndex: number) => {
    if (sourceIndex === targetIndex) return;
    startTransition(async () => {
      const reordered = reorderEngines(enginesRef.current, sourceIndex, targetIndex);
      setOptimisticEngines(reordered);
      await setEngines(reordered);
    });
  };

  const finishDrag = (commit: boolean) => {
    cancelLongPressTimer();
    const drag = dragRef.current;
    dragRef.current = null;
    pressRef.current = null;
    detachGesture();
    unlockScroll();
    setLongPressDrag(null);
    if (commit && drag) {
      commitReorder(drag.sourceIndex, drag.targetIndex);
      window.setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 120);
    } else {
      suppressNextClickRef.current = false;
    }
  };

  const updateDragY = (clientY: number) => {
    const drag = dragRef.current;
    if (!drag) return;
    const nextTarget = computeTargetIndex(clientY, drag.targetIndex);
    drag.targetIndex = nextTarget;
    setLongPressDrag({
      sourceIndex: drag.sourceIndex,
      targetIndex: nextTarget,
      deltaY: clientY - drag.startY,
    });
  };

  const activateDrag = () => {
    const press = pressRef.current;
    if (!press || press.active) return;
    press.active = true;
    suppressNextClickRef.current = true;
    dragRef.current = {
      sourceIndex: press.index,
      targetIndex: press.index,
      startY: press.y,
    };
    lockScrollFrom(press.el);
    try {
      navigator.vibrate?.(15);
    } catch {
      // ignore
    }
    setLongPressDrag({
      sourceIndex: press.index,
      targetIndex: press.index,
      deltaY: 0,
    });
  };

  const attachGestureListeners = () => {
    detachGesture();
    const onTouchMove = (e: TouchEvent) => {
      const press = pressRef.current;
      const touch = e.touches[0];
      if (!press || !touch) return;
      if (dragRef.current) {
        if (e.cancelable) e.preventDefault();
        updateDragY(touch.clientY);
        return;
      }
      const dx = Math.abs(touch.clientX - press.x);
      const dy = Math.abs(touch.clientY - press.y);
      if (dx > 10 || dy > 10) {
        cancelLongPressTimer();
        pressRef.current = null;
        detachGesture();
      }
    };
    const onPointerMove = (e: PointerEvent) => {
      const press = pressRef.current;
      if (!press) return;
      if (dragRef.current) {
        if (e.cancelable) e.preventDefault();
        updateDragY(e.clientY);
        return;
      }
      const dx = Math.abs(e.clientX - press.x);
      const dy = Math.abs(e.clientY - press.y);
      if (dx > 10 || dy > 10) {
        cancelLongPressTimer();
        pressRef.current = null;
        detachGesture();
      }
    };
    const onEnd = () => {
      if (dragRef.current) {
        finishDrag(true);
        return;
      }
      cancelLongPressTimer();
      pressRef.current = null;
      detachGesture();
    };
    const onPointerCancel = () => {
      // Android WebView fires pointercancel when it starts scrolling. If the long-press
      // already activated, keep the drag alive through touch events until touchend.
      if (dragRef.current) return;
      cancelLongPressTimer();
      pressRef.current = null;
      detachGesture();
    };
    const onTouchCancel = () => {
      if (dragRef.current) {
        finishDrag(true);
        return;
      }
      cancelLongPressTimer();
      pressRef.current = null;
      detachGesture();
    };
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("pointermove", onPointerMove, { passive: false });
    window.addEventListener("touchend", onEnd);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("mouseup", onEnd);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("touchcancel", onTouchCancel);
    detachGestureRef.current = () => {
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("touchend", onEnd);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("mouseup", onEnd);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("touchcancel", onTouchCancel);
    };
  };

  return (
    <Stack h="100%" pl="sm">
      <Modal
        opened={enginePickerOpen}
        onClose={() => setEnginePickerOpen(false)}
        title={enginePickerView === "logs" ? t("Board.Analysis.Logs") : t("Board.Analysis.Engines")}
        centered
        size="md"
        classNames={{ content: "engine-picker-modal" }}
      >
        <Group gap="xs" mb="xs">
          <Button
            size="compact-sm"
            variant={enginePickerView === "engines" ? "filled" : "default"}
            onClick={() => setEnginePickerView("engines")}
          >
            {t("Board.Analysis.Engines")}
          </Button>
          <Button
            size="compact-sm"
            variant={enginePickerView === "logs" ? "filled" : "default"}
            onClick={() => setEnginePickerView("logs")}
          >
            {t("Board.Analysis.Logs")}
          </Button>
          <Button size="compact-sm" variant="subtle" onClick={() => navigate({ to: "/engines" })}>
            {t("Board.Analysis.ManageEngines")}
          </Button>
        </Group>
        {enginePickerView === "engines" ? <EngineSelection /> : <LogsPanel />}
      </Modal>
      <Tabs
        h="100%"
        orientation="vertical"
        placement="right"
        value={tab}
        onChange={(v) => setTab(v!)}
        style={{
          display: "flex",
        }}
        keepMounted={false}
      >
        <Tabs.List>
          <Tabs.Tab value="engines">{t("Board.Analysis.Engines")}</Tabs.Tab>
          <Tabs.Tab value="report">{t("Board.Analysis.Report")}</Tabs.Tab>
          <Tabs.Tab value="logs" disabled={loadedEngines.length === 0}>
            {t("Board.Analysis.Logs")}
          </Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel
          value="engines"
          style={{
            overflow: "hidden",
            display: tab === "engines" ? "flex" : "none",
            flexDirection: "column",
          }}
          pt="sm"
        >
          <ScrollArea
            offsetScrollbars
            onScrollPositionChange={() =>
              document.dispatchEvent(new Event("analysis-panel-scroll"))
            }
          >
            {pos &&
              (getPiecesCount(pos) <= 7 ||
                (getPiecesCount(pos) === 8 && (hasCaptures(pos) || isOp1(pos)))) && (
                <>
                  <TablebaseInfo fen={currentNodeFen} turn={pos.turn} />
                  <Space h="sm" />
                </>
              )}
            {loadedEngines.length > 1 && (
              <Paper withBorder p="xs" flex={1} className="engine-summary-row">
                <Group w="100%" gap="xs" wrap="nowrap">
                  <ActionIcon size="lg" variant="default" onClick={() => enable(!allEnabled)}>
                    {allEnabled ? (
                      <IconPlayerPause size="1.25rem" />
                    ) : (
                      <IconChevronsRight size="1.25rem" />
                    )}
                  </ActionIcon>
                  <Group grow flex={1} gap="xs">
                    {loadedEngines.map((engine, i) => (
                      <EngineSummary
                        key={engine.id}
                        engine={engine}
                        fen={rootFen}
                        moves={moves}
                        shorten={loadedEngines.length > 3}
                        i={i}
                      />
                    ))}
                  </Group>
                </Group>
              </Paper>
            )}
            <Stack mt="sm">
              <Accordion
                variant="separated"
                multiple
                chevronSize={0}
                value={expanded ?? loadedEngines.map((e) => e.id)}
                onChange={(v) => setExpanded(v)}
                styles={{
                  label: {
                    paddingTop: 0,
                    paddingBottom: 0,
                  },
                  content: {
                    padding: "0.3rem",
                  },
                }}
              >
                <DragDropContext
                  onDragEnd={({ destination, source }) => {
                    if (destination?.index === undefined) return;
                    startTransition(async () => {
                      const reordered = reorderEngines(
                        optimisticEngines,
                        source.index,
                        destination!.index,
                      );
                      setOptimisticEngines(reordered);
                      await setEngines(reordered);
                    });
                  }}
                >
                  <Droppable droppableId="droppable" direction="vertical">
                    {(provided) => (
                      <div ref={provided.innerRef} {...provided.droppableProps}>
                        <Stack w="100%" gap="xs">
                          {loadedEngines.map((engine, i) => {
                            const isDraggingThis = longPressDrag?.sourceIndex === i;
                            const isDropTarget =
                              longPressDrag !== null &&
                              longPressDrag.sourceIndex !== i &&
                              longPressDrag.targetIndex === i;
                            return (
                              <Draggable key={engine.id} draggableId={engine.id} index={i}>
                                {(provided) => (
                                  <div
                                    ref={(node) => {
                                      provided.innerRef(node);
                                      if (node) cardRefs.current.set(engine.id, node);
                                      else cardRefs.current.delete(engine.id);
                                    }}
                                    {...provided.draggableProps}
                                    data-engine-card-id={engine.id}
                                    data-engine-index={i}
                                    data-dragging={isDraggingThis ? "true" : undefined}
                                    style={{
                                      ...provided.draggableProps.style,
                                      touchAction: isDraggingThis ? "none" : "manipulation",
                                      userSelect: "none",
                                      WebkitUserSelect: "none",
                                      WebkitTouchCallout: "none",
                                      outline: isDraggingThis
                                        ? "2px solid var(--mantine-color-blue-5)"
                                        : isDropTarget
                                          ? "2px dashed var(--mantine-color-teal-5)"
                                          : undefined,
                                      borderRadius: 6,
                                      opacity: isDraggingThis ? 0.92 : 1,
                                      transform: isDraggingThis
                                        ? `translateY(${longPressDrag?.deltaY ?? 0}px) scale(1.01)`
                                        : provided.draggableProps.style?.transform,
                                      boxShadow: isDraggingThis ? "0 6px 16px rgba(0,0,0,0.35)" : undefined,
                                      zIndex: isDraggingThis ? 5 : undefined,
                                      transition: "outline 120ms ease, transform 120ms ease",
                                      position: "relative",
                                    }}
                                    onContextMenu={(e) => {
                                      if (dragRef.current || pressRef.current || longPressTimerRef.current) {
                                        e.preventDefault();
                                      }
                                    }}
                                    onPointerDown={(e) => {
                                      if (loadedEngines.length < 2) return;
                                      if (e.pointerType === "mouse" && e.button !== 0) return;
                                      const target = e.target as HTMLElement | null;
                                      if (target?.closest("input, select, textarea, .mantine-Slider-root, .mantine-Switch-root")) {
                                        return;
                                      }
                                      cancelLongPressTimer();
                                      const el = e.currentTarget;
                                      pressRef.current = {
                                        x: e.clientX,
                                        y: e.clientY,
                                        index: i,
                                        el,
                                        active: false,
                                      };
                                      attachGestureListeners();
                                      longPressTimerRef.current = setTimeout(() => {
                                        longPressTimerRef.current = null;
                                        activateDrag();
                                      }, 350);
                                    }}
                                    onClickCapture={(e) => {
                                      if (suppressNextClickRef.current) {
                                        e.stopPropagation();
                                        e.preventDefault();
                                        suppressNextClickRef.current = false;
                                      }
                                    }}
                                  >
                                    {isDraggingThis && (
                                      <Badge
                                        size="xs"
                                        color="blue"
                                        variant="filled"
                                        style={{
                                          position: "absolute",
                                          top: 4,
                                          right: 8,
                                          zIndex: 10,
                                          pointerEvents: "none",
                                        }}
                                      >
                                        拖动调整顺序
                                      </Badge>
                                    )}
                                    <Accordion.Item value={engine.id}>
                                      <BestMoves
                                        id={i}
                                        engine={engine}
                                        fen={rootFen}
                                        moves={moves}
                                        halfMoves={currentNodeHalfMoves}
                                        dragHandleProps={provided.dragHandleProps}
                                        orientation={headers.orientation || "white"}
                                      />
                                    </Accordion.Item>
                                  </div>
                                )}
                              </Draggable>
                            );
                          })}
                        </Stack>

                        {provided.placeholder}
                      </div>
                    )}
                  </Droppable>
                </DragDropContext>
              </Accordion>
              <Group gap="xs" className="manage-engines-row">
                <Button
                  flex={1}
                  variant="default"
                  onClick={() => {
                    navigate({ to: "/engines" });
                  }}
                  leftSection={<IconSettings size="0.875rem" />}
                >
                  {t("Board.Analysis.ManageEngines")}
                </Button>
                <Popover width={250} position="top-end" shadow="md">
                  <Popover.Target>
                    <ActionIcon variant="default" size="lg">
                      <IconSelector />
                    </ActionIcon>
                  </Popover.Target>

                  <Popover.Dropdown>
                    <EngineSelection />
                  </Popover.Dropdown>
                </Popover>
              </Group>
            </Stack>
          </ScrollArea>
        </Tabs.Panel>
        <Tabs.Panel
          value="report"
          pt="xs"
          style={{
            overflow: "hidden",
            display: tab === "report" ? "flex" : "none",
            flexDirection: "column",
          }}
        >
          <ReportPanel />
        </Tabs.Panel>
        <Tabs.Panel
          value="logs"
          pt="xs"
          style={{
            overflow: "hidden",
            display: tab === "logs" ? "flex" : "none",
            flexDirection: "column",
          }}
        >
          <LogsPanel />
        </Tabs.Panel>
      </Tabs>
    </Stack>
  );
}

function reorderEngines(
  engines: Engine[],
  sourceIndex: number,
  destinationIndex: number,
): Engine[] {
  const result = Array.from(engines);
  const loaded = result.filter((e) => e.loaded);
  const [removed] = loaded.splice(sourceIndex, 1);
  loaded.splice(destinationIndex, 0, removed);

  result.forEach((e, i) => {
    if (e.loaded) {
      result[i] = loaded.shift()!;
    }
  });

  return result;
}

function EngineSummary({
  engine,
  fen,
  moves,
  shorten,
  i,
}: {
  engine: Engine;
  fen: string;
  moves: string[];
  shorten: boolean;
  i: number;
}) {
  const activeTab = useAtomValue(activeTabAtom);
  const [ev] = useAtom(engineMovesFamily({ engine: engine.id, tab: activeTab! }));

  const curEval = useDeferredValue(
    useMemo(() => ev.get(`${fen}:${moves.join(",")}`), [ev, fen, moves]),
  );
  const score = curEval && curEval.length > 0 ? curEval[0].score : null;

  return (
    <Card withBorder c={arrowColors[i]?.strong} py={4} px="xs">
      <Group gap="xs" wrap="nowrap" justify="center">
        <Text
          fw="bold"
          fz="xs"
          style={{
            whiteSpace: "nowrap",
            overflow: "hidden",
          }}
        >
          {(shorten && engine.name.length > 3) || engine.name.length > 10
            ? `${getInitials(engine.name)}.`
            : engine.name}
        </Text>
        {score ? (
          <ScoreBubble size="sm" score={score} />
        ) : (
          <Text fz="sm" c="dimmed">
            ???
          </Text>
        )}
      </Group>
    </Card>
  );
}

export default memo(AnalysisPanel);
