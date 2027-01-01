import { ActionIcon, Badge, Box, Button, Divider, Group, Stack, Text, Tooltip } from "@mantine/core";
import { IconEdit, IconZoomCheck } from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import { useAtom, useSetAtom } from "jotai";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { commands } from "@/bindings";
import { activeTabAtom, tabsAtom } from "@/state/atoms";
import { openFile } from "@/utils/files";
import { capitalize } from "@/utils/format";
import { unwrap } from "@/utils/unwrap";
import GamePreview from "../databases/GamePreview";
import GameSelector from "../panels/info/GameSelector";
import type { FileMetadata } from "./file";

function FileCard({
  selected,
  games,
  setGames,
  toggleEditModal,
}: {
  selected: FileMetadata;
  games: Map<number, string>;
  setGames: React.Dispatch<React.SetStateAction<Map<number, string>>>;
  toggleEditModal: () => void;
}) {
  const { t } = useTranslation();

  const [, setTabs] = useAtom(tabsAtom);
  const setActiveTab = useSetAtom(activeTabAtom);
  const navigate = useNavigate();

  const [selectedGame, setSelectedGame] = useState<string | null>(null);
  const [page, setPage] = useState(0);

  useEffect(() => {
    setPage(0);
  }, [selected]);

  useEffect(() => {
    async function loadGames() {
      const data = unwrap(await commands.readGames(selected.path, page, page));

      setSelectedGame(data[0]);
    }
    loadGames();
  }, [selected, page]);

  async function openGame() {
    await openFile(selected, setTabs, setActiveTab, {
      gameNumber: page,
      pgn: selectedGame || "",
    });
    navigate({ to: "/" });
  }

  return (
    <Stack h="100%" className="file-card-stack" style={{ minWidth: 0, overflow: "hidden" }}>
      <Stack align="center" gap={6} px="sm" w="100%" style={{ minWidth: 0, overflow: "hidden" }}>
        <Text
          ta="center"
          fz="md"
          fw="bold"
          lineClamp={2}
          w="100%"
          title={selected?.name}
          data-testid="file-card-title"
          style={{
            maxWidth: "100%",
            overflowWrap: "anywhere",
            wordBreak: "break-word",
            lineHeight: 1.3,
          }}
        >
          {selected?.name}
        </Text>
        <Badge>{t(`Files.FileType.${capitalize(selected.metadata.type)}`)}</Badge>
      </Stack>
      <Divider />

      <Group align="center" justify="space-between" px="sm" wrap="nowrap">
        <Group gap="xs" wrap="nowrap">
          <Button
            size="xs"
            variant="light"
            leftSection={<IconZoomCheck size="0.95rem" />}
            onClick={openGame}
            data-testid="file-card-open-btn"
          >
            {t("Common.Open")}
          </Button>
          <Tooltip label={t("Files.EditMetadata")}>
            <ActionIcon size="md" variant="subtle" onClick={() => toggleEditModal()}>
              <IconEdit size="1rem" />
            </ActionIcon>
          </Tooltip>
        </Group>
        <Text size="sm" c="dimmed" style={{ whiteSpace: "nowrap" }}>
          {selected?.numGames} {t("Common.Games")}
        </Text>
      </Group>

      {selectedGame && (
        <>
          <Box h={0} flex={1} style={{ minHeight: 0 }}>
            <Divider />
            <GameSelector
              setGames={setGames}
              games={games}
              activePage={page}
              path={selected.path}
              setPage={setPage}
              total={selected.numGames}
            />
            <Divider />
          </Box>
          <Box h="55%" px="xs" pb="xs" className="file-card-preview">
            <GamePreview pgn={selectedGame} />
          </Box>
        </>
      )}
    </Stack>
  );
}

export default FileCard;
