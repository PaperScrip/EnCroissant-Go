import {
  Alert,
  Box,
  Button,
  Divider,
  Group,
  Modal,
  Paper,
  ScrollArea,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconAlertCircle, IconDownload, IconFileImport } from "@tabler/icons-react";
import { resolve } from "@tauri-apps/api/path";
import { open } from "@tauri-apps/plugin-dialog";
import { deriveFilenameFromUrl, importLocalFileToDir } from "@/utils/bundledEngines";
import { type Dispatch, type SetStateAction, useState } from "react";
import { useTranslation } from "react-i18next";
import useSWRImmutable from "swr/immutable";
import { commands, type PuzzleDatabaseInfo } from "@/bindings";
import { getDefaultPuzzleDatabases } from "@/utils/db";
import { getPuzzlesDir } from "@/utils/directories";
import { formatBytes, formatNumber } from "@/utils/format";
import { getPuzzleDatabases } from "@/utils/puzzles";
import ProgressButton from "../common/ProgressButton";

function AddPuzzle({
  puzzleDbs,
  opened,
  setOpened,
  setPuzzleDbs,
}: {
  puzzleDbs: PuzzleDatabaseInfo[];
  opened: boolean;
  setOpened: (opened: boolean) => void;
  setPuzzleDbs: Dispatch<SetStateAction<PuzzleDatabaseInfo[]>>;
}) {
  const { t } = useTranslation();
  const { data: dbs, error } = useSWRImmutable(
    "default_puzzle_databases",
    getDefaultPuzzleDatabases,
  );

  return (
    <Modal opened={opened} onClose={() => setOpened(false)} title={t("Databases.Add.Title")}>
      <ScrollArea.Autosize mah={500} offsetScrollbars>
        <Stack>
          <ExternalPuzzleImport setPuzzleDbs={setPuzzleDbs} />
          {dbs?.map((db, i) => (
            <PuzzleDbCard
              puzzleDb={db}
              databaseId={i}
              key={i}
              setPuzzleDbs={setPuzzleDbs}
              initInstalled={puzzleDbs.some(
                (e) => e.title.replace(/\.(duckdb|db3)$/i, "") === db.title,
              )}
            />
          ))}
          {error && (
            <Alert icon={<IconAlertCircle size="1rem" />} title={t("Common.Error")} color="red">
              {t("Databases.Add.ErrorFetch")}
            </Alert>
          )}
        </Stack>
      </ScrollArea.Autosize>
    </Modal>
  );
}

function PuzzleDbCard({
  setPuzzleDbs,
  puzzleDb,
  databaseId,
  initInstalled,
}: {
  setPuzzleDbs: Dispatch<SetStateAction<PuzzleDatabaseInfo[]>>;
  puzzleDb: PuzzleDatabaseInfo & { downloadLink: string };
  databaseId: number;
  initInstalled: boolean;
}) {
  const { t } = useTranslation();
  const [inProgress, setInProgress] = useState<boolean>(false);

  async function downloadDatabase(id: number, url: string, name: string) {
    setInProgress(true);
    const puzzlesDir = await getPuzzlesDir();
    const path = await resolve(puzzlesDir, `${name}.duckdb`);
    await commands.downloadFile(`puzzle_db_${id}`, url, path, null, null, null);
    setPuzzleDbs(await getPuzzleDatabases());
  }

  return (
    <Paper withBorder radius="md" p={0} key={puzzleDb.title}>
      <Group wrap="nowrap" gap={0} grow>
        <Box p="md" flex={1}>
          <Text tt="uppercase" c="dimmed" fw={700} size="xs">
            {t("Puzzle.Database")}
          </Text>
          <Text fw="bold" mb="xs">
            {puzzleDb.title}
          </Text>

          <Text size="xs" c="dimmed">
            {puzzleDb.description}
          </Text>
          <Divider />
          <Group wrap="nowrap" grow my="md">
            <Stack gap={0} align="center">
              <Text tt="uppercase" c="dimmed" fw={700} size="xs">
                {t("Common.Size")}
              </Text>
              <Text size="xs">{formatBytes(puzzleDb.storageSize)}</Text>
            </Stack>
            <Stack gap={0} align="center">
              <Text tt="uppercase" c="dimmed" fw={700} size="xs">
                {t("Puzzle.Puzzles")}
              </Text>
              <Text size="xs">{formatNumber(puzzleDb.puzzleCount)}</Text>
            </Stack>
          </Group>
          <ProgressButton
            id={`puzzle_db_${databaseId}`}
            initInstalled={initInstalled}
            labels={{
              completed: t("Common.Installed"),
              action: t("Common.Install"),
              inProgress: t("Common.Downloading"),
              finalizing: t("Common.Extracting"),
            }}
            onClick={() => {
              if (!puzzleDb.downloadLink) return;
              downloadDatabase(databaseId, puzzleDb.downloadLink, puzzleDb.title);
            }}
            inProgress={inProgress}
            setInProgress={setInProgress}
          />
        </Box>
      </Group>
    </Paper>
  );
}

export default AddPuzzle;

function ExternalPuzzleImport({
  setPuzzleDbs,
}: {
  setPuzzleDbs: Dispatch<SetStateAction<PuzzleDatabaseInfo[]>>;
}) {
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [importingLocal, setImportingLocal] = useState(false);

  async function handleDownloadUrl() {
    const trimmed = url.trim();
    if (!trimmed) return;
    setLoading(true);
    try {
      const puzzlesDir = await getPuzzlesDir();
      const rawName = deriveFilenameFromUrl(trimmed, "puzzles.duckdb");
      const isZip = rawName.toLowerCase().endsWith(".zip");
      const finalName = rawName.toLowerCase().endsWith(".zst")
        ? rawName.slice(0, -4)
        : rawName;
      const targetPath = isZip ? puzzlesDir : await resolve(puzzlesDir, finalName);

      const res = await commands.downloadFile(
        `puzzle_url_${Date.now()}`,
        trimmed,
        targetPath,
        null,
        true,
        null,
      );
      if (res.status === "error") {
        throw new Error(res.error);
      }

      setPuzzleDbs(await getPuzzleDatabases());
      notifications.show({
        title: "Puzzle database added",
        message: isZip ? `Extracted into ${puzzlesDir}` : `Saved to ${targetPath}`,
        color: "green",
      });
      setUrl("");
    } catch (e) {
      notifications.show({
        title: "Download failed",
        message: e instanceof Error ? e.message : String(e),
        color: "red",
      });
    } finally {
      setLoading(false);
    }
  }

  async function handleImportLocal() {
    setImportingLocal(true);
    try {
      const picked = await open({
        multiple: false,
        title: "导入本地谜题库 (.duckdb / .db3)",
      });
      if (typeof picked !== "string") return;
      const puzzlesDir = await getPuzzlesDir();
      const dest = await importLocalFileToDir(picked, puzzlesDir);
      setPuzzleDbs(await getPuzzleDatabases());
      notifications.show({
        title: "谜题库导入成功",
        message: `已保存到 ${dest}`,
        color: "green",
      });
    } catch (e) {
      notifications.show({
        title: "谜题库导入失败",
        message: e instanceof Error ? e.message : String(e),
        color: "red",
      });
    } finally {
      setImportingLocal(false);
    }
  }

  return (
    <Paper withBorder radius="md" p="sm">
      <Stack gap="xs">
        <Text tt="uppercase" c="dimmed" fw={700} size="xs">
          External URL / Local Import (外部链接下载 / 本地导入)
        </Text>
        <Text size="xs" c="dimmed">
          Download a .duckdb, .db3, .zst, or .zip puzzle database from any URL, or import a local file.
        </Text>
        <Group gap="xs" wrap="nowrap">
          <TextInput
            size="xs"
            flex={1}
            placeholder="https://example.com/lichess_puzzles.duckdb"
            value={url}
            onChange={(e) => setUrl(e.currentTarget.value)}
          />
          <Button
            size="xs"
            loading={loading}
            disabled={!url.trim()}
            leftSection={<IconDownload size="0.9rem" />}
            onClick={() => void handleDownloadUrl()}
          >
            Download
          </Button>
          <Button
            size="xs"
            variant="default"
            loading={importingLocal}
            leftSection={<IconFileImport size="0.9rem" />}
            onClick={() => void handleImportLocal()}
            data-testid="puzzle-local-import-btn"
          >
            本地导入
          </Button>
        </Group>
      </Stack>
    </Paper>
  );
}
