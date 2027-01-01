import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Card,
  Group,
  Loader,
  Modal,
  ScrollArea,
  Stack,
  Tabs,
  Text,
} from "@mantine/core";
import {
  IconArrowLeft,
  IconBroadcast,
  IconEye,
  IconRefresh,
  IconTrophy,
} from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import { invoke } from "@tauri-apps/api/core";
import { useAtom, useSetAtom } from "jotai";
import { useCallback, useEffect, useState } from "react";
import { activeTabAtom, tabsAtom, watchSelectedEventAtom } from "@/state/atoms";
import { openLichessWatchTab } from "./openWatchTab";

interface BroadcastRoundItem {
  id: string;
  name: string;
  ongoing?: boolean;
  finished?: boolean;
  startsAt?: number;
}

interface BroadcastTourItem {
  tour: {
    id: string;
    name: string;
    slug?: string;
    tier?: number;
  };
  round: BroadcastRoundItem;
  rounds?: BroadcastRoundItem[];
}

interface BroadcastGameItem {
  id: string;
  name?: string;
  status?: string;
  players?: Array<{
    name?: string;
    title?: string;
    rating?: number;
    fed?: string;
  }>;
}

interface ArenaItem {
  id: string;
  fullName?: string;
  name?: string;
  nbPlayers?: number;
  clock?: { limit: number; increment: number };
  perf?: { name?: string };
  variant?: { name?: string };
}

interface ArenaLiveGame {
  gameId: string;
  white: string;
  black: string;
  label?: string;
}

export function TournamentWatchModal({
  opened,
  onClose,
}: {
  opened: boolean;
  onClose: () => void;
}) {
  const [persistedEvent, setPersistedEvent] = useAtom(watchSelectedEventAtom);
  const [tab, setTab] = useState<string | null>(persistedEvent?.tab ?? "broadcast");
  const setTabs = useSetAtom(tabsAtom);
  const setActiveTab = useSetAtom(activeTabAtom);
  const navigate = useNavigate();

  // Broadcast state
  const [bcLoading, setBcLoading] = useState(false);
  const [bcError, setBcError] = useState<string | null>(null);
  const [broadcasts, setBroadcasts] = useState<BroadcastTourItem[]>([]);
  const [selectedBc, setSelectedBc] = useState<BroadcastTourItem | null>(null);
  const [selectedRoundId, setSelectedRoundId] = useState<string | null>(null);
  const [roundLoading, setRoundLoading] = useState(false);
  const [roundGames, setRoundGames] = useState<BroadcastGameItem[]>([]);
  const [roundTabs, setRoundTabs] = useState<BroadcastRoundItem[]>([]);

  // Arena state
  const [arenaLoading, setArenaLoading] = useState(false);
  const [arenaError, setArenaError] = useState<string | null>(null);
  const [arenas, setArenas] = useState<ArenaItem[]>([]);
  const [selectedArena, setSelectedArena] = useState<ArenaItem | null>(null);
  const [arenaGamesLoading, setArenaGamesLoading] = useState(false);
  const [arenaGames, setArenaGames] = useState<ArenaLiveGame[]>([]);

  const loadBroadcasts = useCallback(async () => {
    setBcLoading(true);
    setBcError(null);
    try {
      const data = await invoke<{
        active?: BroadcastTourItem[];
        upcoming?: BroadcastTourItem[];
        past?: { currentPageResults?: BroadcastTourItem[] };
      }>("lichess_broadcasts_top");
      const active = Array.isArray(data?.active) ? data.active : [];
      const upcoming = Array.isArray(data?.upcoming) ? data.upcoming : [];
      const past = Array.isArray(data?.past?.currentPageResults)
        ? data.past.currentPageResults
        : [];
      setBroadcasts(active.length > 0 ? active : [...upcoming.slice(0, 6), ...past.slice(0, 6)]);
    } catch (err) {
      setBcError(String(err));
    } finally {
      setBcLoading(false);
    }
  }, []);

  const loadBroadcastRound = useCallback(async (roundId: string) => {
    setSelectedRoundId(roundId);
    setRoundLoading(true);
    setBcError(null);
    try {
      const data = await invoke<{
        games?: BroadcastGameItem[];
        rounds?: BroadcastRoundItem[];
      }>("lichess_broadcast_round", { roundId });
      setRoundGames(Array.isArray(data?.games) ? data.games : []);
      if (Array.isArray(data?.rounds) && data.rounds.length > 0) {
        setRoundTabs(data.rounds);
      }
    } catch (err) {
      setBcError(String(err));
      setRoundGames([]);
    } finally {
      setRoundLoading(false);
    }
  }, []);

  const loadArenas = useCallback(async () => {
    setArenaLoading(true);
    setArenaError(null);
    try {
      const data = await invoke<{ started?: ArenaItem[] }>("lichess_arenas_current");
      const list = Array.isArray(data?.started) ? data.started : [];
      list.sort((a, b) => (b.nbPlayers ?? 0) - (a.nbPlayers ?? 0));
      setArenas(list);
    } catch (err) {
      setArenaError(String(err));
    } finally {
      setArenaLoading(false);
    }
  }, []);

  const loadArenaGames = useCallback(async (arena: ArenaItem) => {
    setSelectedArena(arena);
    setArenaGamesLoading(true);
    setArenaError(null);
    try {
      const detail = await invoke<{
        featured?: {
          id?: string;
          white?: { name?: string; title?: string; rating?: number };
          black?: { name?: string; title?: string; rating?: number };
        };
        standing?: {
          players?: Array<{ name?: string; title?: string; rating?: number; score?: number }>;
        };
      }>("lichess_arena_detail", { tournamentId: arena.id });

      const games: ArenaLiveGame[] = [];
      const seen = new Set<string>();
      if (detail?.featured?.id) {
        seen.add(detail.featured.id);
        const w = detail.featured.white;
        const b = detail.featured.black;
        games.push({
          gameId: detail.featured.id,
          white: [w?.title, w?.name].filter(Boolean).join(" ") || "White",
          black: [b?.title, b?.name].filter(Boolean).join(" ") || "Black",
          label: "头台焦点战",
        });
      }
      const topPlayers = (detail?.standing?.players ?? [])
        .map((p) => p.name)
        .filter((n): n is string => Boolean(n))
        .slice(0, 20);
      if (topPlayers.length > 0) {
        const statuses = await invoke<
          Array<{
            name?: string;
            title?: string;
            playingId?: string;
            playing?: string;
          }>
        >("lichess_users_status", { ids: topPlayers }).catch(() => []);
        for (const st of statuses) {
          const gid =
            st.playingId ||
            (typeof st.playing === "string"
              ? st.playing.match(/lichess\.org\/([A-Za-z0-9]{8,12})/)?.[1]
              : undefined);
          if (gid && !seen.has(gid)) {
            seen.add(gid);
            const playerLabel = [st.title, st.name].filter(Boolean).join(" ") || "棋手";
            games.push({
              gameId: gid,
              white: playerLabel,
              black: "进行中对局",
              label: "前排实时台次",
            });
          }
        }
      }
      setArenaGames(games);
    } catch (err) {
      setArenaError(String(err));
      setArenaGames([]);
    } finally {
      setArenaGamesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!opened) return;
    void loadBroadcasts();
    void loadArenas();
    if (persistedEvent?.tab === "broadcast" && persistedEvent.broadcast) {
      const bc = persistedEvent.broadcast;
      setTab("broadcast");
      setSelectedBc({
        tour: { id: bc.tourId, name: bc.tourName },
        round: { id: bc.roundId, name: bc.roundName ?? "Round" },
      });
      setRoundTabs([{ id: bc.roundId, name: bc.roundName ?? "Round" }]);
      void loadBroadcastRound(bc.roundId);
    } else if (persistedEvent?.tab === "arena" && persistedEvent.arena) {
      const ar = persistedEvent.arena;
      setTab("arena");
      void loadArenaGames({ id: ar.id, fullName: ar.fullName });
    }
  }, [opened]);

  const watchBroadcastGame = (g: BroadcastGameItem) => {
    if (!selectedBc || !selectedRoundId) return;
    const w = g.players?.[0]?.name || "White";
    const b = g.players?.[1]?.name || "Black";
    openLichessWatchTab({
      info: {
        gameId: g.id,
        kind: "broadcast",
        broadcastRoundId: selectedRoundId,
        broadcastGameId: g.id,
        whiteName: w,
        blackName: b,
        eventName: selectedBc.tour.name,
      },
      tabName: `转播 ${w} vs ${b}`,
      setTabs,
      setActiveTab,
    });
    onClose();
    void navigate({ to: "/" });
  };

  const watchArenaGame = (g: ArenaLiveGame) => {
    openLichessWatchTab({
      info: { gameId: g.gameId, kind: "game" },
      tabName: `观战 ${g.white}`,
      setTabs,
      setActiveTab,
    });
    onClose();
    void navigate({ to: "/" });
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title="锦标赛观战"
      size="lg"
      centered
      classNames={{ content: "tournament-watch-modal" }}
    >
      <Tabs value={tab} onChange={setTab}>
        <Group justify="space-between" mb="xs">
          <Tabs.List>
            <Tabs.Tab value="broadcast" leftSection={<IconBroadcast size="0.95rem" />}>
              线下大赛转播 (Broadcast)
            </Tabs.Tab>
            <Tabs.Tab value="arena" leftSection={<IconTrophy size="0.95rem" />}>
              站内线上锦标赛 (Arena)
            </Tabs.Tab>
          </Tabs.List>
          <ActionIcon
            variant="default"
            size="sm"
            aria-label="刷新赛事"
            onClick={() => {
              if (tab === "broadcast") {
                if (selectedRoundId) void loadBroadcastRound(selectedRoundId);
                else void loadBroadcasts();
              } else {
                if (selectedArena) void loadArenaGames(selectedArena);
                else void loadArenas();
              }
            }}
          >
            <IconRefresh size="0.9rem" />
          </ActionIcon>
        </Group>

        <Tabs.Panel value="broadcast">
          {bcError && (
            <Alert color="red" variant="light" mb="xs">
              {bcError}
            </Alert>
          )}
          {!selectedBc ? (
            <ScrollArea h={280}>
              {bcLoading ? (
                <Group justify="center" py="xl">
                  <Loader size="sm" />
                </Group>
              ) : broadcasts.length === 0 ? (
                <Text size="sm" c="dimmed" ta="center" py="lg">
                  当前没有进行中的官方转播赛事
                </Text>
              ) : (
                <Stack gap="xs">
                  {broadcasts.map((item) => (
                    <Card
                      key={item.tour.id + "-" + item.round.id}
                      withBorder
                      p="xs"
                      radius="sm"
                      style={{ cursor: "pointer" }}
                      onClick={() => {
                        setSelectedBc(item);
                        setRoundTabs(item.rounds ?? [item.round]);
                        setPersistedEvent({
                          tab: "broadcast",
                          broadcast: {
                            tourId: item.tour.id,
                            tourName: item.tour.name,
                            roundId: item.round.id,
                            roundName: item.round.name,
                          },
                        });
                        void loadBroadcastRound(item.round.id);
                      }}
                    >
                      <Group justify="space-between" wrap="nowrap" gap="xs">
                        <Stack gap={2} style={{ minWidth: 0 }}>
                          <Text size="sm" fw={600} truncate>
                            {item.tour.name}
                          </Text>
                          <Text size="xs" c="dimmed" truncate>
                            {item.round.name}
                          </Text>
                        </Stack>
                        <Badge
                          size="xs"
                          color={item.round.ongoing ? "green" : "gray"}
                          variant="light"
                        >
                          {item.round.ongoing ? "进行中" : "查看台次"}
                        </Badge>
                      </Group>
                    </Card>
                  ))}
                </Stack>
              )}
            </ScrollArea>
          ) : (
            <Stack gap="xs">
              <Group gap="xs" wrap="nowrap">
                <Button
                  size="compact-xs"
                  variant="default"
                  leftSection={<IconArrowLeft size="0.8rem" />}
                  onClick={() => {
                    setSelectedBc(null);
                    setSelectedRoundId(null);
                    setRoundGames([]);
                    setPersistedEvent(null);
                  }}
                >
                  返回赛事列表
                </Button>
                <Text size="sm" fw={600} truncate>
                  {selectedBc.tour.name}
                </Text>
              </Group>
              {roundTabs.length > 1 && (
                <Group gap={4} wrap="wrap">
                  {roundTabs.slice(-8).map((r) => (
                    <Button
                      key={r.id}
                      size="compact-xs"
                      variant={selectedRoundId === r.id ? "filled" : "default"}
                      onClick={() => {
                        if (selectedBc) {
                          setPersistedEvent({
                            tab: "broadcast",
                            broadcast: {
                              tourId: selectedBc.tour.id,
                              tourName: selectedBc.tour.name,
                              roundId: r.id,
                              roundName: r.name,
                            },
                          });
                        }
                        void loadBroadcastRound(r.id);
                      }}
                    >
                      {r.name}
                    </Button>
                  ))}
                </Group>
              )}
              <ScrollArea h={220}>
                {roundLoading ? (
                  <Group justify="center" py="xl">
                    <Loader size="sm" />
                  </Group>
                ) : roundGames.length === 0 ? (
                  <Text size="sm" c="dimmed" ta="center" py="lg">
                    该轮暂无对局数据
                  </Text>
                ) : (
                  <Stack gap={6}>
                    {roundGames.map((g, idx) => {
                      const w = g.players?.[0];
                      const b = g.players?.[1];
                      return (
                        <Card key={g.id} withBorder p="xs" radius="sm">
                          <Group justify="space-between" wrap="nowrap" gap="xs">
                            <Stack gap={2} style={{ minWidth: 0 }}>
                              <Text size="xs" fw={600} truncate>
                                #{idx + 1} {[w?.title, w?.name || "White"].filter(Boolean).join(" ")}{" "}
                                {w?.rating ? `(${w.rating})` : ""} vs{" "}
                                {[b?.title, b?.name || "Black"].filter(Boolean).join(" ")}{" "}
                                {b?.rating ? `(${b.rating})` : ""}
                              </Text>
                              <Text size="xs" c="dimmed">
                                状态：{g.status || "*"}
                              </Text>
                            </Stack>
                            <Button
                              size="compact-xs"
                              variant="light"
                              leftSection={<IconEye size="0.8rem" />}
                              onClick={() => watchBroadcastGame(g)}
                            >
                              观战
                            </Button>
                          </Group>
                        </Card>
                      );
                    })}
                  </Stack>
                )}
              </ScrollArea>
            </Stack>
          )}
        </Tabs.Panel>

        <Tabs.Panel value="arena">
          {arenaError && (
            <Alert color="red" variant="light" mb="xs">
              {arenaError}
            </Alert>
          )}
          {!selectedArena ? (
            <ScrollArea h={280}>
              {arenaLoading ? (
                <Group justify="center" py="xl">
                  <Loader size="sm" />
                </Group>
              ) : arenas.length === 0 ? (
                <Text size="sm" c="dimmed" ta="center" py="lg">
                  当前没有进行中的 Arena 锦标赛
                </Text>
              ) : (
                <Stack gap="xs">
                  {arenas.map((a) => {
                    const tc = a.clock
                      ? `${Math.round(a.clock.limit / 60)}+${a.clock.increment}`
                      : "";
                    return (
                      <Card
                        key={a.id}
                        withBorder
                        p="xs"
                        radius="sm"
                        style={{ cursor: "pointer" }}
                        onClick={() => {
                          setPersistedEvent({
                            tab: "arena",
                            arena: { id: a.id, fullName: a.fullName || a.name || a.id },
                          });
                          void loadArenaGames(a);
                        }}
                      >
                        <Group justify="space-between" wrap="nowrap" gap="xs">
                          <Stack gap={2} style={{ minWidth: 0 }}>
                            <Text size="sm" fw={600} truncate>
                              {a.fullName || a.name || a.id}
                            </Text>
                            <Text size="xs" c="dimmed">
                              {[tc, a.perf?.name || a.variant?.name].filter(Boolean).join(" · ")}
                            </Text>
                          </Stack>
                          <Badge size="xs" variant="light" color="blue">
                            {a.nbPlayers ?? 0} 人
                          </Badge>
                        </Group>
                      </Card>
                    );
                  })}
                </Stack>
              )}
            </ScrollArea>
          ) : (
            <Stack gap="xs">
              <Group gap="xs" wrap="nowrap">
                <Button
                  size="compact-xs"
                  variant="default"
                  leftSection={<IconArrowLeft size="0.8rem" />}
                  onClick={() => {
                    setSelectedArena(null);
                    setArenaGames([]);
                    setPersistedEvent(null);
                  }}
                >
                  返回 Arena 列表
                </Button>
                <Text size="sm" fw={600} truncate>
                  {selectedArena.fullName || selectedArena.name}
                </Text>
              </Group>
              <ScrollArea h={230}>
                {arenaGamesLoading ? (
                  <Group justify="center" py="xl">
                    <Loader size="sm" />
                  </Group>
                ) : arenaGames.length === 0 ? (
                  <Text size="sm" c="dimmed" ta="center" py="lg">
                    暂无进行中的前排对局，请稍后刷新
                  </Text>
                ) : (
                  <Stack gap={6}>
                    {arenaGames.map((g) => (
                      <Card key={g.gameId} withBorder p="xs" radius="sm">
                        <Group justify="space-between" wrap="nowrap" gap="xs">
                          <Stack gap={2} style={{ minWidth: 0 }}>
                            <Group gap={6} wrap="nowrap">
                              <Text size="xs" fw={600} truncate>
                                {g.white} vs {g.black}
                              </Text>
                              {g.label && (
                                <Badge size="xs" variant="light" color="green">
                                  {g.label}
                                </Badge>
                              )}
                            </Group>
                            <Text size="xs" c="dimmed">
                              lichess.org/{g.gameId}
                            </Text>
                          </Stack>
                          <Button
                            size="compact-xs"
                            variant="light"
                            leftSection={<IconEye size="0.8rem" />}
                            onClick={() => watchArenaGame(g)}
                          >
                            观战
                          </Button>
                        </Group>
                      </Card>
                    ))}
                  </Stack>
                )}
              </ScrollArea>
            </Stack>
          )}
        </Tabs.Panel>
      </Tabs>
    </Modal>
  );
}
