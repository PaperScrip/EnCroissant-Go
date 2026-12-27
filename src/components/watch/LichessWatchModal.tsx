import { Button, Group, Modal, Stack, Text, TextInput } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { useSetAtom, useStore as useJotaiStore } from "jotai";
import { useState } from "react";
import { activeTabAtom, tabFamily, tabsAtom } from "@/state/atoms";
import { createTab } from "@/utils/tabs";
import { parseLichessGameLink, probeLichessGame, registerWatchTab } from "@/utils/lichess/watch";

export function LichessWatchModal({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const setTabs = useSetAtom(tabsAtom);
  const setActiveTab = useSetAtom(activeTabAtom);
  const jotai = useJotaiStore();
  const navigate = useNavigate();

  async function submit() {
    setError(null);
    const parsed = parseLichessGameLink(value);
    if (!parsed.ok) {
      setError("链接格式无效：请输入 Lichess 对局链接，例如 https://lichess.org/abcd1234");
      return;
    }
    setLoading(true);
    const probe = await probeLichessGame(parsed.gameId);
    setLoading(false);
    if (probe === "notfound") {
      setError("找不到这盘对局：Lichess 上不存在该对局，请检查链接。");
      return;
    }
    if (probe === "network") {
      setError("网络连接失败：无法连接到 Lichess，请检查网络后重试。");
      return;
    }
    const id = await createTab({
      tab: { name: "观战 " + parsed.gameId, type: "analysis" },
      setTabs,
      setActiveTab,
    });
    registerWatchTab(id, { gameId: parsed.gameId, orientation: parsed.orientation });
    jotai.set(tabFamily(id), "analysis");
    window.dispatchEvent(new Event("ec-watch-registered"));
    onClose();
    setValue("");
    void navigate({ to: "/" });
  }

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title="Lichess 观战"
      centered
      className="lichess-watch-modal"
    >
      <Stack gap="xs">
        <TextInput
          className="lichess-watch-input"
          label="Lichess 对局链接"
          placeholder="https://lichess.org/abcd1234"
          value={value}
          error={error ? true : undefined}
          data-autofocus
          onChange={(e) => {
            setValue(e.currentTarget.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !loading) void submit();
          }}
        />
        {error && (
          <Text size="sm" c="red" className="lichess-watch-error">
            {error}
          </Text>
        )}
        <Text size="xs" c="dimmed">
          打开后棋盘会自动跟随对局更新，可在右侧选择引擎进行分析。
        </Text>
        <Group justify="flex-end" gap="xs">
          <Button variant="default" onClick={onClose}>
            取消
          </Button>
          <Button className="lichess-watch-submit" loading={loading} onClick={() => void submit()}>
            开始观战
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
