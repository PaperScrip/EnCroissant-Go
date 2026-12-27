import { ActionIcon, Group } from "@mantine/core";
import {
  IconChevronLeft,
  IconChevronRight,
  IconChevronsLeft,
  IconChevronsRight,
  IconSwitchVertical,
} from "@tabler/icons-react";
import { useAtomValue } from "jotai";
import { memo, useContext } from "react";
import { useHotkeys } from "react-hotkeys-hook";
import { useStore } from "zustand";
import { useDeleteMove } from "@/hooks/useDeleteMove";
import { activeTabAtom } from "@/state/atoms";
import { keyMapAtom } from "@/state/keybinds";
import { getWatchSession } from "@/utils/lichess/watch";
import { TreeStateContext } from "./TreeStateContext";
import { WatchPauseButton } from "../watch/WatchPauseButton";

function MoveControls({ readOnly }: { readOnly?: boolean }) {
  const store = useContext(TreeStateContext)!;
  const activeTab = useAtomValue(activeTabAtom);
  const next = useStore(store, (s) => s.goToNext);
  const previous = useStore(store, (s) => s.goToPrevious);
  const start = useStore(store, (s) => s.goToStart);
  const end = useStore(store, (s) => s.goToEnd);
  const deleteMove = useDeleteMove();
  const startBranch = useStore(store, (s) => s.goToBranchStart);
  const endBranch = useStore(store, (s) => s.goToBranchEnd);
  const nextBranch = useStore(store, (s) => s.nextBranch);
  const previousBranch = useStore(store, (s) => s.previousBranch);
  const nextBranching = useStore(store, (s) => s.nextBranching);
  const previousBranching = useStore(store, (s) => s.previousBranching);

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

  const keyMap = useAtomValue(keyMapAtom);
  useHotkeys(keyMap.PREVIOUS_MOVE.keys, previous);
  useHotkeys(keyMap.NEXT_MOVE.keys, next);
  useHotkeys(keyMap.GO_TO_START.keys, start);
  useHotkeys(keyMap.GO_TO_END.keys, handleEnd);
  useHotkeys(keyMap.DELETE_MOVE.keys, readOnly ? () => {} : () => deleteMove());
  useHotkeys(keyMap.GO_TO_BRANCH_START.keys, startBranch);
  useHotkeys(keyMap.GO_TO_BRANCH_END.keys, endBranch);
  useHotkeys(keyMap.NEXT_BRANCH.keys, nextBranch);
  useHotkeys(keyMap.PREVIOUS_BRANCH.keys, previousBranch);
  useHotkeys(keyMap.NEXT_BRANCHING.keys, nextBranching);
  useHotkeys(keyMap.PREVIOUS_BRANCHING.keys, previousBranching);

  return (
    <Group grow gap="xs" className="move-controls">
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
      <ActionIcon variant="default" size="lg" onClick={handleFlip} aria-label="翻转棋盘" title="翻转棋盘">
        <IconSwitchVertical />
      </ActionIcon>
    </Group>
  );
}

export default memo(MoveControls);
