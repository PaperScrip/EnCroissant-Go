import { Badge, Group, Text } from "@mantine/core";
import { useAtomValue } from "jotai";
import { activeTabAtom, watchStatesAtom } from "@/state/atoms";
import { getWatchTab } from "@/utils/lichess/watch";

export function LichessWatchStatus() {
  const active = useAtomValue(activeTabAtom);
  const states = useAtomValue(watchStatesAtom);
  if (!active || !getWatchTab(active)) return null;
  const s = states[active];
  const status = s?.status ?? "connecting";
  const statusLabel: Record<string, string> = {
    connecting: "连接中…",
    live: "直播中",
    reconnecting: "连接断开，正在重连…",
    finished: "已结束",
    notfound: "对局不存在",
    error: "连接失败",
  };
  const color =
    status === "live"
      ? "green"
      : status === "finished"
        ? "blue"
        : status === "reconnecting"
          ? "yellow"
          : status === "notfound" || status === "error"
            ? "red"
            : "gray";
  return (
    <div className="lichess-watch-status">
      <Group gap={6} wrap="nowrap">
        <Badge size="xs" color={color} variant="light" className="lichess-watch-badge">
          {statusLabel[status]}
        </Badge>
        {s?.paused && status !== "finished" && (
          <Badge size="xs" color="orange" variant="light" className="lichess-watch-paused">
            已暂停跟随
          </Badge>
        )}
        {s?.result && (
          <Text size="xs" fw={600} className="lichess-watch-result">
            {s.result}
            {s.saved === "saved"
              ? " · 已存入本地棋局库"
              : s.saved === "exists"
                ? " · 本地棋局库已有此局"
                : ""}
          </Text>
        )}
      </Group>
      <Text size="xs" c="dimmed" className="lichess-watch-delay">
        Lichess 观战数据延迟 3 个半回合
      </Text>
    </div>
  );
}
