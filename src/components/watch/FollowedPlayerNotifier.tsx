import { ActionIcon, Group, Paper, Stack, Text, ThemeIcon } from "@mantine/core";
import { IconEye, IconX } from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import { invoke } from "@tauri-apps/api/core";
import { useAtomValue, useSetAtom } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import { commands } from "@/bindings";
import {
  activeTabAtom,
  tabsAtom,
  watchFollowedPlayersAtom,
  watchFollowedPopupEnabledAtom,
} from "@/state/atoms";
import { getWatchTab } from "@/utils/lichess/watch";
import { openLichessWatchTab } from "./openWatchTab";

interface LichessStatusEntry {
  id: string;
  name?: string;
  online?: boolean;
  playing?: string | boolean;
  playingId?: string;
  playingMeta?: {
    id?: string;
    speed?: string;
    perf?: string;
  };
}

export interface FollowedLiveAlert {
  playerId: string;
  playerName: string;
  opponent: string;
  timeControl: string;
  gameId: string;
}

const SPEED_ZH: Record<string, string> = {
  ultraBullet: "超子弹",
  bullet: "子弹",
  blitz: "闪电",
  rapid: "快棋",
  classical: "慢棋",
  correspondence: "通讯棋",
};

function formatTimeControlLabel(summary: Record<string, unknown> | null, fallbackSpeed?: string): string {
  const clock = summary?.clock as { initial?: number; increment?: number } | undefined;
  const speed = (summary?.speed as string | undefined) ?? fallbackSpeed;
  const speedZh = speed ? (SPEED_ZH[speed] ?? speed) : "";
  if (clock && typeof clock.initial === "number") {
    const mins = clock.initial >= 60 ? String(Math.round((clock.initial / 60) * 10) / 10) : `${clock.initial}秒`;
    const inc = typeof clock.increment === "number" ? clock.increment : 0;
    const tc = clock.initial >= 60 ? `${mins}+${inc}` : `${mins}+${inc}`;
    return speedZh ? `${tc} ${speedZh}` : tc;
  }
  return speedZh || "实时对局";
}

function extractPlayingId(st?: LichessStatusEntry): string | undefined {
  if (!st) return undefined;
  if (st.playingMeta?.id) return st.playingMeta.id;
  if (st.playingId) return st.playingId;
  if (typeof st.playing === "string") {
    const m = st.playing.match(/lichess\.org\/([A-Za-z0-9]{8,12})/);
    if (m) return m[1];
  }
  return undefined;
}

const NOTIFIED_KEY = "ec-notified-live-games";

function loadNotifiedSet(): Set<string> {
  try {
    const raw = sessionStorage.getItem(NOTIFIED_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

function saveNotifiedSet(set: Set<string>) {
  try {
    sessionStorage.setItem(NOTIFIED_KEY, JSON.stringify(Array.from(set).slice(-80)));
  } catch {
    // ignore
  }
}

export function FollowedPlayerNotifier() {
  const enabled = useAtomValue(watchFollowedPopupEnabledAtom);
  // Unmounting stops timers and listeners and discards any in-flight polling results.
  if (!enabled) return null;
  return <ActiveFollowedPlayerNotifier />;
}

function ActiveFollowedPlayerNotifier() {
  const followed = useAtomValue(watchFollowedPlayersAtom);
  const tabs = useAtomValue(tabsAtom);
  const setTabs = useSetAtom(tabsAtom);
  const setActiveTab = useSetAtom(activeTabAtom);
  const navigate = useNavigate();

  const [alert, setAlert] = useState<FollowedLiveAlert | null>(null);
  const notifiedRef = useRef<Set<string>>(loadNotifiedSet());
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  const openWatchedGame = useCallback(
    (item: FollowedLiveAlert) => {
      setAlert(null);
      void openLichessWatchTab({
        info: {
          gameId: item.gameId,
          kind: "game",
          followedUsername: item.playerName,
        },
        tabName: `观战 ${item.playerName}`,
        setTabs,
        setActiveTab,
      });
      void navigate({ to: "/" });
    },
    [setTabs, setActiveTab, navigate],
  );

  // Allow deterministic preview/testing via custom event
  useEffect(() => {
    const onDemo = (ev: Event) => {
      const detail = (ev as CustomEvent<FollowedLiveAlert>).detail;
      if (detail?.gameId && detail?.playerName) {
        setAlert(detail);
      }
    };
    window.addEventListener("ec-followed-live-alert", onDemo);
    return () => window.removeEventListener("ec-followed-live-alert", onDemo);
  }, []);

  useEffect(() => {
    if (followed.length === 0) return;
    let disposed = false;

    const poll = async () => {
      if (disposed || document.visibilityState !== "visible") return;
      try {
        const res = await invoke<LichessStatusEntry[]>("lichess_users_status", {
          ids: followed.map((p) => p.id),
        });
        if (disposed || !Array.isArray(res)) return;

        // Collect currently watched gameIds so we don't pop for a game already open
        const openGameIds = new Set<string>();
        for (const t of tabsRef.current) {
          const info = getWatchTab(t.value);
          if (info?.gameId) openGameIds.add(info.gameId.slice(0, 8));
        }

        for (const st of res) {
          const gid = extractPlayingId(st);
          if (!gid) continue;
          const id8 = gid.slice(0, 8);
          if (notifiedRef.current.has(id8) || openGameIds.has(id8)) continue;

          const player = followed.find((p) => p.id.toLowerCase() === st.id?.toLowerCase());
          const playerName = st.name || player?.username || st.id;

          // Fetch opponent and time control
          let opponent = "未知对手";
          let summary: Record<string, unknown> | null = null;
          try {
            const sumRes = await commands.lichessGameSummary(id8);
            if (sumRes.status === "ok" && sumRes.data && typeof sumRes.data === "object") {
              summary = sumRes.data as Record<string, unknown>;
              const players = summary.players as {
                white?: { user?: { name?: string; id?: string } };
                black?: { user?: { name?: string; id?: string } };
              } | undefined;
              const wName = players?.white?.user?.name ?? players?.white?.user?.id ?? "";
              const bName = players?.black?.user?.name ?? players?.black?.user?.id ?? "";
              if (wName.toLowerCase() === playerName.toLowerCase() && bName) {
                opponent = bName;
              } else if (bName.toLowerCase() === playerName.toLowerCase() && wName) {
                opponent = wName;
              } else if (bName || wName) {
                opponent = bName || wName;
              }
            }
          } catch {
            // fall back to speed label
          }

          if (disposed) return;
          notifiedRef.current.add(id8);
          saveNotifiedSet(notifiedRef.current);

          setAlert({
            playerId: st.id,
            playerName,
            opponent,
            timeControl: formatTimeControlLabel(summary, st.playingMeta?.speed),
            gameId: id8,
          });
          break; // Show one popup at a time
        }
      } catch {
        // ignore transient network errors in background poll
      }
    };

    const initialTimer = setTimeout(() => void poll(), 4000);
    const interval = setInterval(() => void poll(), 45000);
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void poll();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      disposed = true;
      clearTimeout(initialTimer);
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [followed]);

  if (!alert) return null;

  return (
    <Paper
      shadow="xl"
      radius="md"
      p="xs"
      withBorder
      data-testid="followed-player-popup"
      onClick={() => openWatchedGame(alert)}
      style={{
        position: "fixed",
        top: 10,
        left: "50%",
        transform: "translateX(-50%)",
        width: 420,
        maxWidth: "calc(100vw - 24px)",
        zIndex: 900,
        cursor: "pointer",
        background: "var(--mantine-color-body)",
        borderColor: "var(--mantine-color-green-6)",
        borderWidth: 1.5,
      }}
    >
      <Group justify="space-between" wrap="nowrap" gap="xs">
        <Group gap="xs" wrap="nowrap" style={{ minWidth: 0, flex: 1 }}>
          <ThemeIcon color="green" variant="light" size="md" radius="xl" style={{ flexShrink: 0 }}>
            <IconEye size="1rem" />
          </ThemeIcon>
          <Stack gap={1} style={{ minWidth: 0, flex: 1 }}>
            <Text size="xs" fw={700} truncate data-testid="followed-player-popup-title">
              您关注的{alert.playerName}正在下棋!
            </Text>
            <Text size="xs" c="dimmed" truncate data-testid="followed-player-popup-body">
              {alert.playerName}正在和对手{alert.opponent}下{alert.timeControl}
            </Text>
          </Stack>
        </Group>
        <ActionIcon
          size="sm"
          variant="subtle"
          color="gray"
          aria-label="关闭提醒"
          onClick={(e) => {
            e.stopPropagation();
            setAlert(null);
          }}
        >
          <IconX size="0.9rem" />
        </ActionIcon>
      </Group>
    </Paper>
  );
}
