import { ActionIcon } from "@mantine/core";
import { IconPlayerPause, IconPlayerPlay } from "@tabler/icons-react";
import { useAtomValue } from "jotai";
import { activeTabAtom, watchStatesAtom } from "@/state/atoms";
import { getWatchSession, getWatchTab } from "@/utils/lichess/watch";

export function WatchPauseButton() {
  const active = useAtomValue(activeTabAtom);
  const states = useAtomValue(watchStatesAtom);
  if (!active || !getWatchTab(active)) return null;
  const paused = states[active]?.paused ?? false;
  return (
    <ActionIcon
      className="lichess-watch-pause"
      variant={paused ? "filled" : "default"}
      color={paused ? "orange" : undefined}
      size="lg"
      aria-label={paused ? "继续更新棋盘" : "暂停更新棋盘"}
      title={paused ? "继续" : "暂停"}
      onClick={() => getWatchSession(active)?.togglePause()}
    >
      {paused ? <IconPlayerPlay /> : <IconPlayerPause />}
    </ActionIcon>
  );
}
