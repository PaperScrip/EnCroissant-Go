import { Button, Group, Modal, Stack, Text, TextInput } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useNavigate } from "@tanstack/react-router";
import { invoke } from "@tauri-apps/api/core";
import { useAtom, useSetAtom } from "jotai";
import { useState } from "react";
import { activeTabAtom, tabsAtom, watchFollowedPlayersAtom } from "@/state/atoms";
import { parseLichessGameLink, parseLichessWatchInput } from "@/utils/lichess/watch";
import { openLichessWatchTab } from "./openWatchTab";

export function LichessWatchModal({
  opened,
  onClose,
  mode = "smart",
  onPlayerAdded,
}: {
  opened: boolean;
  onClose: () => void;
  mode?: "smart" | "player";
  onPlayerAdded?: () => void;
}) {
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const setTabs = useSetAtom(tabsAtom);
  const setActiveTab = useSetAtom(activeTabAtom);
  const [followed, setFollowed] = useAtom(watchFollowedPlayersAtom);
  const navigate = useNavigate();

  const submit = async () => {
    const raw = input.trim();
    if (!raw) {
      setError(mode === "player" ? "请输入 Lichess 用户名或棋手主页链接" : "请输入 Lichess 对局链接或棋手用户名");
      return;
    }
    setError(null);

    if (mode === "smart") {
      // Full game URL opens spectator board immediately
      if (/lichess\.org\//i.test(raw) && !/lichess\.org\/@\//i.test(raw)) {
        const parsed = parseLichessGameLink(raw);
        if (!parsed.ok) {
          setError("无法解析该 Lichess 对局链接，请检查格式（例如 https://lichess.org/xxxxxxxx）。");
          return;
        }
        openLichessWatchTab({
          info: { gameId: parsed.gameId, orientation: parsed.orientation, kind: "game" },
          tabName: `观战 ${parsed.gameId}`,
          setTabs,
          setActiveTab,
        });
        setInput("");
        onClose();
        void navigate({ to: "/" });
        return;
      }
    }

    // Otherwise treat as player profile URL or username and look up on Lichess
    const parsedInput = parseLichessWatchInput(raw);
    if (!parsedInput || parsedInput.kind !== "player") {
      setError("请输入有效的 Lichess 用户名、棋手主页链接（lichess.org/@/用户名）或完整对局链接。");
      return;
    }

    setLoading(true);
    try {
      const user = await invoke<{ id: string; username: string; title?: string | null }>(
        "lichess_lookup_user",
        { username: parsedInput.username },
      );
      const exists = followed.some((p) => p.id.toLowerCase() === user.id.toLowerCase());
      if (!exists) {
        setFollowed((prev) => [
          ...prev,
          { id: user.id.toLowerCase(), username: user.username, title: user.title ?? null },
        ]);
      }
      notifications.show({
        title: exists ? "已在关注列表" : "已添加关注棋手",
        message: [user.title, user.username].filter(Boolean).join(" "),
        color: "green",
      });
      setInput("");
      onClose();
      onPlayerAdded?.();
    } catch (err) {
      setError(typeof err === "string" ? err : String(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={mode === "player" ? "关注 Lichess 棋手" : "链接观战 / 关注棋手"}
      centered
      classNames={{ content: "lichess-watch-modal" }}
    >
      <Stack gap="sm">
        <Text size="xs" c="dimmed">
          {mode === "player"
            ? "输入 Lichess 棋手用户名，或粘贴主页链接（如 https://lichess.org/@/DrNykterstein）。"
            : "粘贴完整 Lichess 对局链接可直接进入实时观战；输入用户名或棋手主页链接将查询并添加到关注列表。"}
        </Text>
        <TextInput
          label={mode === "player" ? "棋手用户名 / 主页链接" : "对局链接或棋手用户名"}
          placeholder={
            mode === "player"
              ? "DrNykterstein 或 https://lichess.org/@/DrNykterstein"
              : "https://lichess.org/xxxxxxxx 或 DrNykterstein"
          }
          value={input}
          onChange={(e) => {
            setInput(e.currentTarget.value);
            if (error) setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") void submit();
          }}
          error={error}
          data-autofocus
        />
        <Group justify="flex-end" gap="xs">
          <Button variant="default" onClick={onClose} disabled={loading}>
            取消
          </Button>
          <Button onClick={() => void submit()} loading={loading}>
            {mode === "player" ? "查询并关注" : "确定"}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
