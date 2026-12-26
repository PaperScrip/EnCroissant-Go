import {
  ActionIcon,
  Badge,
  Card,
  Group,
  Progress,
  SimpleGrid,
  Stack,
  Text,
  Tooltip,
} from "@mantine/core";
import {
  IconArrowDownRight,
  IconArrowRight,
  IconArrowUpRight,
  IconCircleCheckFilled,
  IconDownload,
  type IconProps,
  IconRefresh,
  IconTrash,
} from "@tabler/icons-react";
import { basename } from "@tauri-apps/api/path";
import { notifications } from "@mantine/notifications";
import { IconX } from "@tabler/icons-react";
import { resolve } from "@tauri-apps/api/path";
import { info } from "@tauri-apps/plugin-log";
import { useAtom, useAtomValue } from "jotai";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DatabaseInfo } from "@/bindings";
import { commands, events } from "@/bindings";
import { databaseConversionStateAtom } from "@/state/atoms";
import { downloadChessCom } from "@/utils/chess.com/api";
import { getDatabases, query_games } from "@/utils/db";
import { capitalize } from "@/utils/format";
import { downloadLichess } from "@/utils/lichess/api";
import { getDatabasesDir } from "@/utils/directories";
import { unwrap } from "@/utils/unwrap";
import LichessLogo from "./LichessLogo";

interface AccountCardProps {
  type: "lichess" | "chesscom";
  database: DatabaseInfo | null;
  title: string;
  updatedAt: number;
  total: number;
  stats: {
    value: number;
    label: string;
    diff?: number;
  }[];
  logout: () => void;
  reload: () => void;
  setDatabases: (databases: DatabaseInfo[]) => void;
  token?: string;
}

function formatBytes(n: number) {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

export function AccountCard({
  type,
  database,
  title,
  updatedAt,
  total,
  stats,
  logout,
  reload,
  setDatabases,
  token,
}: AccountCardProps) {
  const { t } = useTranslation();
  const items = stats.map((stat) => {
    let color = "gray.5";
    let DiffIcon: React.FC<IconProps> = IconArrowRight;
    if (stat.diff) {
      const sign = Math.sign(stat.diff);
      if (sign === 1) {
        DiffIcon = IconArrowUpRight;
        color = "green";
      } else {
        DiffIcon = IconArrowDownRight;
        color = "red";
      }
    }
    return (
      <Group key={stat.label} justify="space-between" wrap="nowrap">
        <Text size="xs" c="dimmed" fw={700} tt="uppercase">
          {capitalize(stat.label)}
        </Text>
        <Group gap={4}>
          {stat.diff !== undefined && stat.diff !== 0 && (
            <Badge color={color} variant="light" size="xs" leftSection={<DiffIcon size="0.8rem" />}>
              {Math.abs(stat.diff)}
            </Badge>
          )}
          <Text fw={700} size="sm">
            {stat.value}
          </Text>
        </Group>
      </Group>
    );
  });
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  // v11: live download details (bytes) and phase, so the card shows real progress
  // while downloading and while importing the PGN into the database.
  const [bytes, setBytes] = useState<{ downloaded: number; total: number | null } | null>(null);
  const [phase, setPhase] = useState<"download" | "import">("download");
  const conversionState = useAtomValue(databaseConversionStateAtom);
  const [, setConversionState] = useAtom(databaseConversionStateAtom);

  async function convert(filepath: string, timestamp: number | null, databaseDir: string) {
    info(`converting ${filepath} ${timestamp}`);
    const filename = title + (type === "lichess" ? " Lichess" : " Chess.com");
    const dbPath = await resolve(
      databaseDir,
      `${filepath
        .split(/(\\|\/)/g)
        .pop()
        ?.replace(".pgn", ".duckdb")}`,
    );
    const sourceFileName = await basename(filepath);
    setConversionState((prev) => ({
      ...prev,
      inProgress: true,
      targetDatabasePath: dbPath,
      targetDatabaseTitle: filename,
      sourceFileName,
    }));
    unwrap(
      await commands.convertPgn(
        [filepath],
        dbPath,
        timestamp ? timestamp / 1000 : null,
        filename,
        null,
      ),
    );
    events.progressEvent.emit({
      id: `${type}_${title}`,
      progress: 100,
      finished: true,
    });
  }

  useEffect(() => {
    const unlisten = events.progressEvent.listen(async (e) => {
      if (e.payload.id === `${type}_${title}`) {
        setProgress(e.payload.progress);
        if (e.payload.downloaded != null) {
          setBytes({ downloaded: e.payload.downloaded, total: e.payload.total ?? null });
        }
        if (e.payload.finished) {
          setLoading(false);
          setDatabases(await getDatabases());
        } else {
          setLoading(true);
        }
      }
    });
    return () => {
      unlisten.then((f) => f());
    };
  }, [setDatabases]);

  const downloadedGames = database?.type === "success" ? database.game_count : 0;
  const effectiveTotal = Math.max(total, downloadedGames);
  const percentage =
    effectiveTotal === 0 ? "0.00" : ((downloadedGames / effectiveTotal) * 100).toFixed(2);

  async function getLastGameDate({ database }: { database: DatabaseInfo }) {
    const games = await query_games(database.file, {
      options: {
        page: 1,
        pageSize: 1,
        sort: "date",
        direction: "desc",
        skipCount: false,
      },
    });
    if (games.count! > 0 && games.data[0].date && games.data[0].time) {
      const [year, month, day] = games.data[0].date.split(".").map(Number);
      const [hour, minute, second] = games.data[0].time.split(":").map(Number);
      const d = Date.UTC(year, month - 1, day, hour, minute, second);
      return d;
    }
    return null;
  }

  return (
    <Card withBorder radius="md" padding="lg">
      <Card.Section withBorder inheritPadding py="xs">
        <Group justify="space-between">
          <Group>
            {type === "lichess" ? (
              <LichessLogo />
            ) : (
              <img width={30} height={30} src="/chesscom.png" alt="chess.com" />
            )}
            <Text fw={600} size="sm">
              {title}
            </Text>
            {type === "lichess" && token && (
              <Tooltip label={t("Home.Accounts.Authenticated")}>
                <Text c="green" lh={0} style={{ cursor: "default" }}>
                  <IconCircleCheckFilled size="1.1rem" />
                </Text>
              </Tooltip>
            )}
          </Group>
          <Group gap={4}>
            <Tooltip label={t("Home.Accounts.UpdateStats")}>
              <ActionIcon variant="subtle" color="gray" onClick={() => reload()}>
                <IconRefresh size="1rem" />
              </ActionIcon>
            </Tooltip>
            <Tooltip label={t("Home.Accounts.DownloadGames")}>
              <ActionIcon
                variant="subtle"
                color="gray"
                loading={loading}
                disabled={loading}
                onClick={async () => {
                  setLoading(true);
                  setProgress(0);
                  setBytes(null);
                  setPhase("download");
                  try {
                    // Use the same resolved directory for the download and the conversion,
                    // so they can never disagree when no custom database directory is set.
                    const databaseDir = await getDatabasesDir();
                    const lastGameDate = database ? await getLastGameDate({ database }) : null;
                    if (type === "lichess") {
                      await downloadLichess(
                        title,
                        lastGameDate,
                        total - downloadedGames,
                        setProgress,
                        token,
                      );
                    } else {
                      await downloadChessCom(title, lastGameDate);
                    }
                    const p = await resolve(databaseDir, `${title}_${type}.pgn`);
                    // Do not use plugin-fs `stat`: neither `fs:default` nor `fs:write-all`
                    // grants `allow-stat`, so the call is rejected by the ACL and the
                    // catch used to treat a successful download as an empty file.
                    // `get_file_size` is an app command backed by std::fs::metadata.
                    const sizeResult = await commands.getFileSize(p);
                    if (sizeResult.status === "error") {
                      throw new Error(
                        typeof sizeResult.error === "string"
                          ? sizeResult.error
                          : String(sizeResult.error),
                      );
                    }
                    const downloadedSize = sizeResult.data ?? 0;
                    if (downloadedSize === 0) {
                      notifications.show({
                        title: t("Home.Accounts.DownloadGames"),
                        message:
                          lastGameDate === null
                            ? `No games found to download for this account (${title}).`
                            : `No new games found to download for this account (${title}).`,
                        color: "yellow",
                        icon: <IconX />,
                      });
                      return;
                    }
                    setPhase("import");
                    try {
                      await convert(p, lastGameDate, databaseDir);
                      const dbPath = p.replace(".pgn", ".duckdb");
                      await commands.deleteEmptyGames(dbPath);
                    } finally {
                      setConversionState((prev) => ({
                        ...prev,
                        inProgress: false,
                        totalGames: 0,
                        elapsedSeconds: 0,
                        targetDatabasePath: null,
                        targetDatabaseTitle: null,
                        sourceFileName: null,
                      }));
                    }
                  } catch (e) {
                    console.error(e);
                    notifications.show({
                      title: t("Home.Accounts.DownloadGames"),
                      message: e instanceof Error ? e.message : String(e),
                      color: "red",
                      icon: <IconX />,
                    });
                  } finally {
                    setLoading(false);
                  }
                }}
              >
                <IconDownload size="1rem" />
              </ActionIcon>
            </Tooltip>
            <Tooltip label={t("Home.Accounts.RemoveAccount")}>
              <ActionIcon variant="subtle" color="red" onClick={() => logout()}>
                <IconTrash size="1rem" />
              </ActionIcon>
            </Tooltip>
          </Group>
        </Group>
      </Card.Section>

      <Card.Section inheritPadding py="md">
        <SimpleGrid cols={1} spacing="xs">
          {items}
        </SimpleGrid>
      </Card.Section>

      <Card.Section inheritPadding pb="sm">
        <Stack gap={4}>
          <Group justify="space-between">
            <Text size="xs" c="dimmed">
              {t("Common.Games")}
            </Text>
            <Text size="xs" fw={500}>
              {downloadedGames} / {effectiveTotal}
            </Text>
          </Group>
          <Progress
            value={
              loading
                ? phase === "import"
                  ? 100
                  : Math.max(0, Math.min(100, progress ?? 0))
                : effectiveTotal === 0
                  ? 0
                  : (downloadedGames / effectiveTotal) * 100
            }
            size="sm"
            striped={loading}
            animated={loading}
          />
          <Group justify="space-between" mt={4}>
            <Text size="xs" c="dimmed">
              {t("Home.Accounts.LastUpdate", {
                date: new Date(updatedAt).toLocaleDateString(),
                interpolation: { escapeValue: false },
              })}
            </Text>
            {loading && (
              <Text size="xs" c="dimmed" className="account-download-progress">
                {phase === "import"
                  ? `${t("Databases.Add.Convert")}${conversionState.totalGames > 0 ? ` · ${conversionState.totalGames} ${t("Common.Games")}` : "…"}`
                  : `${(progress ?? 0).toFixed(0)}%${
                      bytes
                        ? ` · ${formatBytes(bytes.downloaded)}${bytes.total ? ` / ${formatBytes(bytes.total)}` : ""}`
                        : ""
                    }`}
              </Text>
            )}
          </Group>
        </Stack>
      </Card.Section>
    </Card>
  );
}
