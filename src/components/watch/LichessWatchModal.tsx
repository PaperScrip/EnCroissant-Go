import { Alert, Button, Group, Modal, SegmentedControl, Stack, Text, TextInput } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import { invoke } from "@tauri-apps/api/core";
import { useAtom, useSetAtom } from "jotai";
import { useState } from "react";
import {
  activeTabAtom,
  tabsAtom,
  watchFollowedChessComPlayersAtom,
  watchFollowedPlayersAtom,
} from "@/state/atoms";
import {
  lookupChessComPlayer,
  parseChessComGameUrl,
  parseChessComPlayerInput,
} from "@/utils/chess.com/watch";
import { parseLichessGameLink, parseLichessWatchInput } from "@/utils/lichess/watch";
import { openLichessWatchTab } from "./openWatchTab";

export function LichessWatchModal({
  opened,
  onClose,
  mode = "smart",
  defaultPlatform = "lichess",
  onPlayerAdded,
}: {
  opened: boolean;
  onClose: () => void;
  mode?: "smart" | "player";
  defaultPlatform?: "lichess" | "chesscom";
  onPlayerAdded?: () => void;
}) {
  const [platform, setPlatform] = useState<"lichess" | "chesscom">(defaultPlatform);
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const setTabs = useSetAtom(tabsAtom);
  const setActiveTab = useSetAtom(activeTabAtom);
  const [followed, setFollowed] = useAtom(watchFollowedPlayersAtom);
  const [followedChessCom, setFollowedChessCom] = useAtom(watchFollowedChessComPlayersAtom);
  const navigate = useNavigate();

  const submit = async () => {
    const raw = input.trim();
    if (!raw) {
      setError("请输入对局链接或棋手用户名");
      return;
    }
    setError(null);

    // Auto-detect Chess.com game link even when on Lichess tab
    const chessComGame = parseChessComGameUrl(raw);
    if (mode === "smart" && chessComGame) {
      void openLichessWatchTab({
        info: {
          gameId: chessComGame.gameId,
          kind: "chesscom",
          chessComType: chessComGame.gameType,
        },
        tabName: `Chess.com ${chessComGame.gameId}`,
        setTabs,
        setActiveTab,
      });
      setInput("");
      onClose();
      void navigate({ to: "/" });
      return;
    }

    // Numeric ID when explicitly on Chess.com smart watch
    if (mode === "smart" && platform === "chesscom" && /^\d{5,}$/.test(raw)) {
      void openLichessWatchTab({
        info: {
          gameId: raw,
          kind: "chesscom",
          chessComType: "live",
        },
        tabName: `Chess.com ${raw}`,
        setTabs,
        setActiveTab,
      });
      setInput("");
      onClose();
      void navigate({ to: "/" });
      return;
    }

    if (platform === "chesscom" || /chess\.com\/member\//i.test(raw)) {
      const uname = parseChessComPlayerInput(raw);
      if (!uname) {
        setError("请输入有效的 Chess.com 用户名、棋手主页链接或对局链接。");
        return;
      }
      setLoading(true);
      try {
        const profile = await lookupChessComPlayer(uname);
        const exists = followedChessCom.some(
          (p) => p.username.toLowerCase() === profile.username.toLowerCase(),
        );
        if (!exists) {
          setFollowedChessCom((prev) => [
            ...prev,
            { username: profile.username, title: profile.title ?? null },
          ]);
        }
        notifications.show({
          title: exists ? "已在 Chess.com 关注列表" : "已添加 Chess.com 棋手",
          message: [profile.title, profile.username].filter(Boolean).join(" "),
          color: "green",
        });
        setInput("");
        onClose();
        onPlayerAdded?.();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
      return;
    }

    if (mode === "smart") {
      // Full Lichess game URL opens spectator board immediately
      if (/lichess\.org\//i.test(raw) && !/lichess\.org\/@\//i.test(raw)) {
        const parsed = parseLichessGameLink(raw);
        if (!parsed.ok) {
          setError("无法解析该 Lichess 对局链接，请检查格式（例如 https://lichess.org/xxxxxxxx）。");
          return;
        }
        void openLichessWatchTab({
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

    // Lichess player lookup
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
      title={mode === "player" ? "关注棋手" : "链接观战 / 关注棋手"}
      centered
      classNames={{ content: "lichess-watch-modal" }}
    >
      <Stack gap="sm">
        <SegmentedControl
          size="xs"
          value={platform}
          onChange={(v) => {
            setPlatform(v as "lichess" | "chesscom");
            setError(null);
          }}
          data={[
            { label: "Lichess", value: "lichess" },
            { label: "Chess.com", value: "chesscom" },
          ]}
        />
        {platform === "chesscom" && (
          <Alert color="yellow" variant="light" p="xs" icon={<IconAlertTriangle size="0.9rem" />}>
            <Text size="xs">
              此功能依赖 Chess.com 非公开接口，可能出现故障；棋手关注仅展示公开 API 返回的近期已结束对局，不提供实时开局状态。
            </Text>
          </Alert>
        )}
        <Text size="xs" c="dimmed">
          {platform === "chesscom"
            ? mode === "player"
              ? "输入 Chess.com 用户名或主页链接（如 Hikaru 或 chess.com/member/Hikaru）。"
              : "粘贴 Chess.com 对局链接（如 https://www.chess.com/game/live/123456）或对局 ID 可直接轮询观战；输入用户名可添加关注。"
            : mode === "player"
              ? "输入 Lichess 棋手用户名，或粘贴主页链接（如 https://lichess.org/@/DrNykterstein）。"
              : "粘贴完整 Lichess / Chess.com 对局链接可直接进入实时观战；输入用户名将添加到关注列表。"}
        </Text>
        <TextInput
          label={
            platform === "chesscom"
              ? mode === "player"
                ? "Chess.com 用户名 / 主页链接"
                : "Chess.com 对局链接 / ID / 用户名"
              : mode === "player"
                ? "Lichess 用户名 / 主页链接"
                : "对局链接或棋手用户名"
          }
          placeholder={
            platform === "chesscom"
              ? mode === "player"
                ? "Hikaru 或 https://www.chess.com/member/Hikaru"
                : "https://www.chess.com/game/live/123456"
              : mode === "player"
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
