import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Card,
  Divider,
  Group,
  Loader,
  ScrollArea,
  Stack,
  Text,
  Title,
} from "@mantine/core";
import {
  IconEye,
  IconLink,
  IconRefresh,
  IconTrash,
  IconTrophy,
  IconUserPlus,
} from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import { invoke } from "@tauri-apps/api/core";
import { useAtom, useSetAtom } from "jotai";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  activeTabAtom,
  type FollowedLichessPlayer,
  tabsAtom,
  watchFollowedPlayersAtom,
} from "@/state/atoms";
import { LichessWatchModal } from "./LichessWatchModal";
import { openLichessWatchTab } from "./openWatchTab";
import { TournamentWatchModal } from "./TournamentWatchModal";

interface LichessStatusEntry {
  id: string;
  name?: string;
  title?: string;
  online?: boolean;
  playing?: string | boolean;
  playingId?: string;
  playingMeta?: {
    id?: string;
    speed?: string;
    perf?: string;
    variant?: string;
  };
}

interface EnrichedPlayer {
  id: string;
  username: string;
  title?: string | null;
  tier: "playing" | "online" | "offline";
  gameId?: string;
  metaLabel?: string;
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

export default function WatchHubPage() {
  const [followed, setFollowed] = useAtom(watchFollowedPlayersAtom);
  const setTabs = useSetAtom(tabsAtom);
  const setActiveTab = useSetAtom(activeTabAtom);
  const navigate = useNavigate();

  const [statuses, setStatuses] = useState<Record<string, LichessStatusEntry>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [inputModalMode, setInputModalMode] = useState<"smart" | "player" | null>(null);
  const [tournamentOpen, setTournamentOpen] = useState(false);

  const refreshStatuses = useCallback(
    async (list: FollowedLichessPlayer[] = followed) => {
      if (list.length === 0) {
        setStatuses({});
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const res = await invoke<LichessStatusEntry[]>("lichess_users_status", {
          ids: list.map((p) => p.id),
        });
        const map: Record<string, LichessStatusEntry> = {};
        if (Array.isArray(res)) {
          for (const item of res) {
            if (item?.id) {
              map[item.id.toLowerCase()] = item;
            }
          }
        }
        setStatuses(map);
      } catch (err) {
        setError(String(err));
      } finally {
        setLoading(false);
      }
    },
    [followed],
  );

  // Auto-query followed players' live status every time the Spectator Hub opens or list grows
  useEffect(() => {
    void refreshStatuses(followed);
  }, [followed.length]);

  const grouped = useMemo(() => {
    const playing: EnrichedPlayer[] = [];
    const online: EnrichedPlayer[] = [];
    const offline: EnrichedPlayer[] = [];

    for (const p of followed) {
      const st = statuses[p.id.toLowerCase()];
      const gid = extractPlayingId(st);
      const title = st?.title ?? p.title ?? null;
      const username = st?.name || p.username;
      const metaParts = [st?.playingMeta?.speed, st?.playingMeta?.perf, st?.playingMeta?.variant]
        .filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx)
        .filter((v) => v !== "standard");
      const metaLabel = metaParts.join(" · ");

      if (gid) {
        playing.push({ id: p.id, username, title, tier: "playing", gameId: gid, metaLabel });
      } else if (st?.online) {
        online.push({ id: p.id, username, title, tier: "online" });
      } else {
        offline.push({ id: p.id, username, title, tier: "offline" });
      }
    }

    const byName = (a: EnrichedPlayer, b: EnrichedPlayer) =>
      a.username.localeCompare(b.username, undefined, { sensitivity: "base" });
    playing.sort(byName);
    online.sort(byName);
    offline.sort(byName);

    return { playing, online, offline };
  }, [followed, statuses]);

  const handleWatchPlayer = (p: EnrichedPlayer) => {
    if (!p.gameId) return;
    openLichessWatchTab({
      info: { gameId: p.gameId, kind: "game" },
      tabName: `观战 ${p.username}`,
      setTabs,
      setActiveTab,
    });
    void navigate({ to: "/" });
  };

  const handleUnfollow = (id: string) => {
    setFollowed((prev) => prev.filter((p) => p.id.toLowerCase() !== id.toLowerCase()));
  };

  const renderSection = (label: string, color: string, items: EnrichedPlayer[]) => {
    if (items.length === 0) return null;
    return (
      <Stack gap={6} data-watch-tier={items[0].tier}>
        <Group gap="xs">
          <Badge size="sm" color={color} variant="light">
            {label} ({items.length})
          </Badge>
        </Group>
        {items.map((p) => (
          <Card
            key={p.id}
            withBorder
            p="xs"
            radius="sm"
            className="watch-player-row"
            data-player-id={p.id}
            data-player-tier={p.tier}
            style={{ cursor: p.gameId ? "pointer" : "default" }}
            onClick={() => {
              if (p.gameId) handleWatchPlayer(p);
            }}
          >
            <Group justify="space-between" wrap="nowrap" gap="xs">
              <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
                {p.title && (
                  <Badge size="xs" color="yellow" variant="filled">
                    {p.title}
                  </Badge>
                )}
                <Text size="sm" fw={600} truncate>
                  {p.username}
                </Text>
                {p.tier === "playing" && (
                  <Badge size="xs" color="green" variant="light">
                    对局中{p.metaLabel ? ` · ${p.metaLabel}` : ""}
                  </Badge>
                )}
                {p.tier === "online" && (
                  <Badge size="xs" color="teal" variant="outline">
                    在线
                  </Badge>
                )}
                {p.tier === "offline" && (
                  <Badge size="xs" color="gray" variant="outline">
                    离线
                  </Badge>
                )}
              </Group>
              <Group gap={6} wrap="nowrap" onClick={(e) => e.stopPropagation()}>
                {p.gameId && (
                  <Button
                    size="compact-xs"
                    color="green"
                    variant="light"
                    leftSection={<IconEye size="0.8rem" />}
                    onClick={() => handleWatchPlayer(p)}
                  >
                    观战
                  </Button>
                )}
                <ActionIcon
                  size="sm"
                  color="red"
                  variant="subtle"
                  aria-label={`取消关注 ${p.username}`}
                  onClick={() => handleUnfollow(p.id)}
                >
                  <IconTrash size="0.9rem" />
                </ActionIcon>
              </Group>
            </Group>
          </Card>
        ))}
      </Stack>
    );
  };

  return (
    <Stack h="100%" p="md" gap="sm" className="watch-hub-page" data-testid="watch-hub-page">
      <Group justify="space-between" wrap="wrap" gap="xs">
        <Group gap="xs">
          <Title order={4}>Lichess 观战中心</Title>
          {loading && <Loader size="xs" />}
        </Group>
        <Group gap="xs" wrap="wrap">
          <Button
            size="compact-sm"
            variant="filled"
            leftSection={<IconLink size="0.9rem" />}
            onClick={() => setInputModalMode("smart")}
            data-testid="watch-link-btn"
          >
            链接观战
          </Button>
          <Button
            size="compact-sm"
            variant="light"
            leftSection={<IconUserPlus size="0.9rem" />}
            onClick={() => setInputModalMode("player")}
            data-testid="watch-follow-btn"
          >
            关注棋手
          </Button>
          <Button
            size="compact-sm"
            variant="light"
            color="grape"
            leftSection={<IconTrophy size="0.9rem" />}
            onClick={() => setTournamentOpen(true)}
            data-testid="watch-tournament-btn"
          >
            锦标赛观战
          </Button>
          <Button
            size="compact-sm"
            variant="default"
            leftSection={<IconRefresh size="0.9rem" />}
            onClick={() => void refreshStatuses()}
            loading={loading}
            data-testid="watch-refresh-btn"
          >
            刷新
          </Button>
        </Group>
      </Group>

      <Divider />

      {error && (
        <Alert color="red" variant="light">
          {error}
        </Alert>
      )}

      <ScrollArea flex={1}>
        {followed.length === 0 ? (
          <Card withBorder p="lg" radius="md" ta="center">
            <Stack align="center" gap="xs">
              <Text size="sm" fw={600}>
                还没有关注的 Lichess 棋手
              </Text>
              <Text size="xs" c="dimmed">
                点击上方“关注棋手”添加常看的棋手，或点击“链接观战” / “锦标赛观战”直接进入实时对局。
              </Text>
              <Group gap="xs" mt="xs">
                <Button
                  size="xs"
                  variant="light"
                  leftSection={<IconUserPlus size="0.85rem" />}
                  onClick={() => setInputModalMode("player")}
                >
                  添加第一个棋手
                </Button>
                <Button
                  size="xs"
                  variant="light"
                  color="grape"
                  leftSection={<IconTrophy size="0.85rem" />}
                  onClick={() => setTournamentOpen(true)}
                >
                  浏览进行中的锦标赛
                </Button>
              </Group>
            </Stack>
          </Card>
        ) : (
          <Stack gap="md" pb="md">
            {renderSection("对局中", "green", grouped.playing)}
            {renderSection("在线未对局", "teal", grouped.online)}
            {renderSection("离线", "gray", grouped.offline)}
          </Stack>
        )}
      </ScrollArea>

      <LichessWatchModal
        opened={inputModalMode !== null}
        mode={inputModalMode ?? "smart"}
        onClose={() => setInputModalMode(null)}
        onPlayerAdded={() => {
          // Effect on followed.length also refreshes, and this handles re-checks cleanly
          setTimeout(() => void refreshStatuses(), 50);
        }}
      />
      <TournamentWatchModal opened={tournamentOpen} onClose={() => setTournamentOpen(false)} />
    </Stack>
  );
}
