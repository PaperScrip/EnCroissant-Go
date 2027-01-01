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
  Tabs,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import {
  IconAlertTriangle,
  IconEye,
  IconLink,
  IconRefresh,
  IconTrash,
  IconTrophy,
  IconUserPlus,
  IconX,
} from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import { invoke } from "@tauri-apps/api/core";
import { useAtom, useSetAtom } from "jotai";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  activeTabAtom,
  type FollowedLichessPlayer,
  tabsAtom,
  watchFollowedChessComPlayersAtom,
  watchFollowedPlayersAtom,
  watchSelectedEventAtom,
} from "@/state/atoms";
import {
  type ChessComRecentGame,
  fetchChessComRecentGames,
  parseChessComGameUrl,
} from "@/utils/chess.com/watch";
import { createTab } from "@/utils/tabs";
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
  const [followedChessCom, setFollowedChessCom] = useAtom(watchFollowedChessComPlayersAtom);
  const [persistedEvent, setPersistedEvent] = useAtom(watchSelectedEventAtom);
  const setTabs = useSetAtom(tabsAtom);
  const setActiveTab = useSetAtom(activeTabAtom);
  const navigate = useNavigate();

  const [hubTab, setHubTab] = useState<string | null>("lichess");
  const [statuses, setStatuses] = useState<Record<string, LichessStatusEntry>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [inputModalMode, setInputModalMode] = useState<"smart" | "player" | null>(null);
  const [tournamentOpen, setTournamentOpen] = useState(false);

  // Chess.com state
  const [ccLinkInput, setCcLinkInput] = useState("");
  const [ccLinkError, setCcLinkError] = useState<string | null>(null);
  const [ccGamesByUser, setCcGamesByUser] = useState<Record<string, ChessComRecentGame[]>>({});
  const [ccLoadingUser, setCcLoadingUser] = useState<string | null>(null);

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
    void openLichessWatchTab({
      info: {
        gameId: p.gameId,
        kind: "game",
        followedUsername: p.username,
      },
      tabName: `观战 ${p.username}`,
      setTabs,
      setActiveTab,
    });
    void navigate({ to: "/" });
  };

  const handleUnfollow = (id: string) => {
    setFollowed((prev) => prev.filter((p) => p.id.toLowerCase() !== id.toLowerCase()));
  };

  const handleWatchChessComLink = () => {
    const raw = ccLinkInput.trim();
    if (!raw) {
      setCcLinkError("请输入 Chess.com 对局链接或对局 ID");
      return;
    }
    const parsed =
      parseChessComGameUrl(raw) ??
      (/^\d{5,}$/.test(raw) ? { gameType: "live" as const, gameId: raw } : null);
    if (!parsed) {
      setCcLinkError("链接格式无效，例如 https://www.chess.com/game/live/123456789");
      return;
    }
    setCcLinkError(null);
    void openLichessWatchTab({
      info: {
        gameId: parsed.gameId,
        kind: "chesscom",
        chessComType: parsed.gameType,
      },
      tabName: `Chess.com ${parsed.gameId}`,
      setTabs,
      setActiveTab,
    });
    setCcLinkInput("");
    void navigate({ to: "/" });
  };

  const handleLoadChessComRecent = async (username: string) => {
    const key = username.toLowerCase();
    setCcLoadingUser(key);
    try {
      const games = await fetchChessComRecentGames(username, 5);
      setCcGamesByUser((prev) => ({ ...prev, [key]: games }));
      if (games.length === 0) {
        notifications.show({
          title: username,
          message: "近期公开归档中没有已结束对局",
          color: "gray",
        });
      }
    } catch (err) {
      notifications.show({
        title: "读取 Chess.com 近期对局失败",
        message: err instanceof Error ? err.message : String(err),
        color: "red",
      });
    } finally {
      setCcLoadingUser(null);
    }
  };

  const handleOpenChessComPgn = async (g: ChessComRecentGame) => {
    if (!g.pgn) {
      notifications.show({
        title: "无 PGN 数据",
        message: "该对局未提供 PGN",
        color: "yellow",
      });
      return;
    }
    await createTab({
      tab: { name: `${g.white} vs ${g.black}`, type: "analysis" },
      setTabs,
      setActiveTab,
      pgn: g.pgn,
    });
    void navigate({ to: "/" });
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
              <Group gap="xs" wrap="nowrap" style={{ minWidth: 0, flex: 1 }}>
                {p.title && (
                  <Badge size="xs" color="yellow" variant="filled" style={{ flexShrink: 0 }}>
                    {p.title}
                  </Badge>
                )}
                <Text size="sm" fw={600} truncate>
                  {p.username}
                </Text>
                {p.tier === "playing" && (
                  <Badge size="xs" color="green" variant="light" style={{ flexShrink: 0 }}>
                    对局中{p.metaLabel ? ` · ${p.metaLabel}` : ""}
                  </Badge>
                )}
                {p.tier === "online" && (
                  <Badge size="xs" color="teal" variant="outline" style={{ flexShrink: 0 }}>
                    在线
                  </Badge>
                )}
                {p.tier === "offline" && (
                  <Badge size="xs" color="gray" variant="outline" style={{ flexShrink: 0 }}>
                    离线
                  </Badge>
                )}
              </Group>
              <Group gap={6} wrap="nowrap" style={{ flexShrink: 0 }} onClick={(e) => e.stopPropagation()}>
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

  const persistedEventLabel =
    persistedEvent?.tab === "broadcast" && persistedEvent.broadcast
      ? `${persistedEvent.broadcast.tourName}${persistedEvent.broadcast.roundName ? ` · ${persistedEvent.broadcast.roundName}` : ""}`
      : persistedEvent?.tab === "arena" && persistedEvent.arena
        ? persistedEvent.arena.fullName
        : null;

  return (
    <Stack h="100%" p="md" gap="sm" className="watch-hub-page" data-testid="watch-hub-page">
      <Group justify="space-between" wrap="wrap" gap="xs">
        <Group gap="xs">
          <Title order={4}>观战中心</Title>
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

      {persistedEventLabel && (
        <Card
          withBorder
          p="xs"
          radius="sm"
          data-testid="watch-persisted-event-banner"
          style={{
            borderColor: "var(--mantine-color-grape-6)",
            cursor: "pointer",
          }}
          onClick={() => setTournamentOpen(true)}
        >
          <Group justify="space-between" wrap="nowrap" gap="xs">
            <Group gap="xs" wrap="nowrap" style={{ minWidth: 0, flex: 1 }}>
              <Badge size="xs" color="grape" variant="light" style={{ flexShrink: 0 }}>
                上次赛事
              </Badge>
              <Text size="xs" fw={600} truncate title={persistedEventLabel}>
                {persistedEventLabel}
              </Text>
            </Group>
            <Group gap={4} wrap="nowrap" style={{ flexShrink: 0 }} onClick={(e) => e.stopPropagation()}>
              <Button size="compact-xs" color="grape" variant="light" onClick={() => setTournamentOpen(true)}>
                继续查看
              </Button>
              <ActionIcon
                size="sm"
                variant="subtle"
                color="gray"
                aria-label="清除上次赛事"
                onClick={() => setPersistedEvent(null)}
              >
                <IconX size="0.85rem" />
              </ActionIcon>
            </Group>
          </Group>
        </Card>
      )}

      <Tabs value={hubTab} onChange={setHubTab} style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
        <Tabs.List mb="xs">
          <Tabs.Tab value="lichess" data-testid="watch-tab-lichess">
            Lichess ({followed.length})
          </Tabs.Tab>
          <Tabs.Tab value="chesscom" data-testid="watch-tab-chesscom">
            Chess.com ({followedChessCom.length})
          </Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="lichess" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
          {error && (
            <Alert color="red" variant="light" mb="xs">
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
        </Tabs.Panel>

        <Tabs.Panel value="chesscom" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
          <ScrollArea flex={1}>
            <Stack gap="sm" pb="md">
              <Alert
                color="yellow"
                variant="light"
                p="xs"
                icon={<IconAlertTriangle size="0.95rem" />}
                data-testid="chesscom-instability-note"
              >
                <Text size="xs">
                  此功能依赖 Chess.com 非公开接口，可能出现故障。单局观战请粘贴对局链接或 ID；下方棋手关注仅展示官方公开 API 返回的近期已结束对局，不检测实时开局。
                </Text>
              </Alert>

              <Card withBorder p="xs" radius="sm">
                <Stack gap={6}>
                  <Text size="xs" fw={600}>
                    Chess.com 单局链接观战（轮询）
                  </Text>
                  <Group gap="xs" wrap="nowrap" align="flex-start">
                    <TextInput
                      size="xs"
                      flex={1}
                      placeholder="https://www.chess.com/game/live/123456789 或对局 ID"
                      value={ccLinkInput}
                      error={ccLinkError}
                      data-testid="chesscom-link-input"
                      onChange={(e) => {
                        setCcLinkInput(e.currentTarget.value);
                        if (ccLinkError) setCcLinkError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleWatchChessComLink();
                      }}
                    />
                    <Button
                      size="xs"
                      leftSection={<IconEye size="0.85rem" />}
                      onClick={handleWatchChessComLink}
                      data-testid="chesscom-watch-btn"
                    >
                      开始观战
                    </Button>
                  </Group>
                </Stack>
              </Card>

              <Divider label="已关注的 Chess.com 棋手（近期已结束对局）" labelPosition="left" />

              {followedChessCom.length === 0 ? (
                <Card withBorder p="md" radius="sm" ta="center">
                  <Stack align="center" gap="xs">
                    <Text size="xs" c="dimmed">
                      还没有关注的 Chess.com 棋手。点击“关注棋手”并切换到 Chess.com 添加。
                    </Text>
                    <Button
                      size="xs"
                      variant="light"
                      leftSection={<IconUserPlus size="0.85rem" />}
                      onClick={() => setInputModalMode("player")}
                    >
                      关注 Chess.com 棋手
                    </Button>
                  </Stack>
                </Card>
              ) : (
                <Stack gap="xs">
                  {followedChessCom.map((p) => {
                    const key = p.username.toLowerCase();
                    const games = ccGamesByUser[key];
                    const isLoadingUser = ccLoadingUser === key;
                    return (
                      <Card key={p.username} withBorder p="xs" radius="sm">
                        <Stack gap={6}>
                          <Group justify="space-between" wrap="nowrap" gap="xs">
                            <Group gap="xs" wrap="nowrap" style={{ minWidth: 0, flex: 1 }}>
                              {p.title && (
                                <Badge size="xs" color="yellow" variant="filled">
                                  {p.title}
                                </Badge>
                              )}
                              <Text size="sm" fw={600} truncate>
                                {p.username}
                              </Text>
                              <Badge size="xs" color="gray" variant="outline">
                                仅近期已结束
                              </Badge>
                            </Group>
                            <Group gap={6} wrap="nowrap">
                              <Button
                                size="compact-xs"
                                variant="light"
                                loading={isLoadingUser}
                                onClick={() => void handleLoadChessComRecent(p.username)}
                              >
                                查看近期对局
                              </Button>
                              <ActionIcon
                                size="sm"
                                color="red"
                                variant="subtle"
                                aria-label={`取消关注 ${p.username}`}
                                onClick={() =>
                                  setFollowedChessCom((prev) =>
                                    prev.filter((x) => x.username.toLowerCase() !== key),
                                  )
                                }
                              >
                                <IconTrash size="0.9rem" />
                              </ActionIcon>
                            </Group>
                          </Group>
                          {games && games.length > 0 && (
                            <Stack gap={4} pl="xs">
                              {games.map((g, idx) => (
                                <Group
                                  key={g.url || idx}
                                  justify="space-between"
                                  wrap="nowrap"
                                  gap="xs"
                                  style={{ cursor: "pointer" }}
                                  onClick={() => void handleOpenChessComPgn(g)}
                                >
                                  <Text size="xs" truncate style={{ minWidth: 0, flex: 1 }}>
                                    {g.white} vs {g.black} · {g.result}
                                    {g.timeClass ? ` (${g.timeClass})` : ""}
                                  </Text>
                                  <Button size="compact-xs" variant="subtle">
                                    打开复盘
                                  </Button>
                                </Group>
                              ))}
                            </Stack>
                          )}
                        </Stack>
                      </Card>
                    );
                  })}
                </Stack>
              )}
            </Stack>
          </ScrollArea>
        </Tabs.Panel>
      </Tabs>

      <LichessWatchModal
        opened={inputModalMode !== null}
        mode={inputModalMode ?? "smart"}
        defaultPlatform={hubTab === "chesscom" ? "chesscom" : "lichess"}
        onClose={() => setInputModalMode(null)}
        onPlayerAdded={() => {
          setTimeout(() => void refreshStatuses(), 50);
        }}
      />
      <TournamentWatchModal opened={tournamentOpen} onClose={() => setTournamentOpen(false)} />
    </Stack>
  );
}
