import { Badge, Box, Button, Checkbox, Group, Loader, Popover, Stack, Text, UnstyledButton } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconCheck, IconChevronDown, IconDownload } from "@tabler/icons-react";
import { resolve } from "@tauri-apps/api/path";
import { useCallback, useEffect, useMemo, useState } from "react";
import { commands } from "@/bindings";
import { getEngineWeightsDir } from "@/utils/directories";
import {
  baseName,
  formatNetSize,
  LC0_CURATED_NETS,
  type Lc0CuratedNet,
  type Lc0NetCategory,
} from "./lc0CuratedNets";

type LocalInfo = { path: string; size: number };

const CATEGORY_ORDER: Lc0NetCategory[] = ["large", "medium", "small", "fun"];
/** Gap kept between the dropdown and every viewport edge. */
const VIEWPORT_MARGIN = 12;

export default function Lc0WeightsSwitcher({
  currentPath,
  onSelect,
  busy,
  onDownloadStart,
  onDownloadEnd,
  libraryOnly = false,
}: {
  currentPath: string;
  onSelect: (path: string) => void;
  /** True while the manual URL download is running. */
  busy: boolean;
  onDownloadStart: (id: string) => void;
  onDownloadEnd: () => void;
  /**
   * Library mode (engines page): picking/downloading a net only stores it locally for
   * Play Chess / the analysis selector. It never changes the analysis net or WeightsFile.
   */
  libraryOnly?: boolean;
}) {
  const [opened, setOpened] = useState(false);
  const [categories, setCategories] = useState<Record<Lc0NetCategory, boolean>>({ large: true, medium: true, small: true, fun: true });
  const [local, setLocal] = useState<Record<string, LocalInfo>>({});
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  const refreshLocal = useCallback(async () => {
    try {
      const dir = await getEngineWeightsDir();
      const next: Record<string, LocalInfo> = {};
      await Promise.all(
        LC0_CURATED_NETS.map(async (net) => {
          const path = await resolve(dir, net.fileName);
          // Backend get_file_size (never plugin-fs stat, which mobile capabilities block).
          const res = await commands.getFileSize(path);
          if (res.status === "ok" && typeof res.data === "number" && res.data > 0) {
            next[net.id] = { path, size: res.data };
          }
        }),
      );
      setLocal(next);
    } catch {
      // leave previous state
    }
  }, []);

  useEffect(() => {
    void refreshLocal();
  }, [refreshLocal]);

  useEffect(() => {
    if (opened) void refreshLocal();
  }, [opened, refreshLocal]);

  const currentBase = libraryOnly ? "" : baseName(currentPath || "");
  const activeNet = useMemo(
    () => LC0_CURATED_NETS.find((n) => n.fileName === currentBase) ?? null,
    [currentBase],
  );

  const triggerLabel = activeNet
    ? `${activeNet.name.replace(" (默认)", "")} · ${formatNetSize(activeNet.bytes)}`
    : currentBase
      ? currentBase.replace(/\.pb\.gz$/i, "")
      : "未选择";

  const visible = LC0_CURATED_NETS.filter((n) => categories[n.category]);
  const noneChecked = CATEGORY_ORDER.every((c) => !categories[c]);

  async function handlePick(net: Lc0CuratedNet) {
    if (downloadingId || busy) return;
    const present = local[net.id];
    if (present) {
      if (libraryOnly) {
        setOpened(false);
        notifications.show({
          title: "该权重网已在本地",
          message: `${net.name}：可在对局界面选择用于对局，或在「分析专用权重网」中选择用于分析。`,
          color: "blue",
        });
        return;
      }
      onSelect(present.path);
      setOpened(false);
      notifications.show({
        title: "已切换权重网",
        message: `WeightsFile → ${net.fileName}`,
        color: "green",
      });
      return;
    }
    const url = net.url ?? net.fallbackUrl;
    if (!url) return;
    const id = "lc0net_" + net.id + "_" + Date.now();
    setDownloadingId(net.id);
    onDownloadStart(id);
    try {
      const dir = await getEngineWeightsDir();
      const targetPath = await resolve(dir, net.fileName);
      const res = await commands.downloadFile(id, url, targetPath, null, true, null);
      if (res.status === "error") throw new Error(res.error);
      const check = await commands.getFileSize(targetPath);
      if (check.status !== "ok" || typeof check.data !== "number" || check.data <= 0) {
        throw new Error("Downloaded file is empty or missing");
      }
      setLocal((prev) => ({ ...prev, [net.id]: { path: targetPath, size: check.data as number } }));
      if (!libraryOnly) onSelect(targetPath);
      setOpened(false);
      notifications.show(
        libraryOnly
          ? {
              title: "权重网已下载到本地",
              message: `${net.name}：可在对局界面选择；分析专用权重网保持不变。`,
              color: "green",
            }
          : {
              title: "权重网已下载并切换",
              message: `${net.name} → ${targetPath}`,
              color: "green",
            },
      );
    } catch (e) {
      notifications.show({
        title: "Download failed",
        message: e instanceof Error ? e.message : String(e),
        color: "red",
      });
    } finally {
      setDownloadingId(null);
      onDownloadEnd();
      void refreshLocal();
    }
  }

  const categoryChecks: { key: Lc0NetCategory; label: string }[] = [
    { key: "large", label: "Large (>10MB)" },
    { key: "medium", label: "Medium (5-10MB)" },
    { key: "small", label: "Small (<5MB)" },
    { key: "fun", label: "Fun" },
  ];

  return (
    <Popover
      opened={opened}
      onChange={setOpened}
      position="bottom-start"
      width="target"
      offset={6}
      shadow="lg"
      withinPortal
      middlewares={{
        // flip before size: pick the side with more room instead of squashing the list.
        // Only flip between below/above the trigger; never jump to the left/right side.
        flip: {
          padding: VIEWPORT_MARGIN,
          crossAxis: false,
          fallbackPlacements: ["top-start", "bottom-start"],
          fallbackStrategy: "bestFit",
        },
        shift: { padding: VIEWPORT_MARGIN },
        size: {
          padding: VIEWPORT_MARGIN,
          apply({ availableHeight, elements }) {
            const cap = Math.max(96, Math.floor(availableHeight));
            elements.floating.style.maxHeight = `${cap}px`;
            elements.floating.style.setProperty("--lc0-net-available", `${cap}px`);
          },
        },
      }}
      zIndex={1000}
    >
      <Popover.Target>
        <Button
          className="lc0-net-switcher-trigger"
          size="xs"
          variant="light"
          fullWidth
          justify="space-between"
          rightSection={<IconChevronDown size="0.9rem" />}
          onClick={() => setOpened((o) => !o)}
          aria-expanded={opened}
        >
          {libraryOnly ? "权重网库（下载 / 管理，不影响分析网）" : `切换权重网 (${triggerLabel})`}
        </Button>
      </Popover.Target>
      <Popover.Dropdown
        p={6}
        className="lc0-net-switcher-dropdown"
        style={{
          // Fully opaque panel so nothing behind can bleed through.
          backgroundColor: "var(--mantine-color-dark-7, #1a1b1e)",
          backgroundImage: "none",
          opacity: 1,
          border: "1px solid var(--mantine-color-dark-3, #5c5f66)",
          boxShadow: "0 8px 24px rgba(0, 0, 0, 0.55)",
          zIndex: 1000,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          isolation: "isolate",
        }}
      >
        <Group gap="sm" wrap="wrap" px={4} pt={2} pb={6} className="lc0-net-switcher-filters" style={{ flexShrink: 0 }}>
          {categoryChecks.map(({ key, label }) => (
            <Checkbox
              key={key}
              size="xs"
              label={label}
              checked={categories[key]}
              onChange={(e) => {
                const checked = e.currentTarget.checked;
                setCategories((prev) => ({ ...prev, [key]: checked }));
              }}
              styles={{
                body: { alignItems: "center", minHeight: 28, cursor: "pointer" },
                label: { cursor: "pointer", paddingInlineStart: 6, whiteSpace: "nowrap" },
                input: { cursor: "pointer" },
              }}
            />
          ))}
        </Group>
        <div
          className="lc0-net-switcher-list"
          style={{
            // Never taller than the space the popover actually has inside the viewport.
            maxHeight: "min(220px, calc(100vh - 220px), calc(var(--lc0-net-available, 100vh) - 56px))",
            overflowY: "auto",
            overflowX: "hidden",
            WebkitOverflowScrolling: "touch",
            touchAction: "pan-y",
            overscrollBehavior: "contain",
            minHeight: 0,
            flex: "1 1 auto",
            paddingRight: 4,
            backgroundColor: "var(--mantine-color-dark-7, #1a1b1e)",
          }}
        >
          <Stack gap={4}>
            {noneChecked && (
              <Text size="xs" c="dimmed" ta="center" py="sm" className="lc0-net-switcher-empty">
                请至少勾选一个分类（Large / Medium / Small / Fun）
              </Text>
            )}
            {!noneChecked && visible.length === 0 && (
              <Text size="xs" c="dimmed" ta="center" py="sm" className="lc0-net-switcher-empty">
                当前筛选暂无权重网（可勾选 Fun 查看 Maia 与风格网）
              </Text>
            )}
            {visible.map((net) => {
              const isActive = activeNet?.id === net.id;
              const present = local[net.id];
              const isDownloading = downloadingId === net.id;
              const status = isActive
                ? { label: "当前使用", color: "teal" }
                : net.bundled && present
                  ? { label: "预置", color: "grape" }
                  : present
                    ? { label: "已下载", color: "blue" }
                    : { label: "点击下载", color: "gray" };
              return (
                <UnstyledButton
                  key={net.id}
                  className="lc0-net-switcher-row"
                  data-net-id={net.id}
                  onClick={() => void handlePick(net)}
                  disabled={Boolean(downloadingId) || busy}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    width: "100%",
                    minHeight: 40,
                    padding: "5px 8px",
                    borderRadius: 6,
                    border: isActive
                      ? "1px solid var(--mantine-color-teal-6)"
                      : "1px solid var(--mantine-color-dark-4)",
                    background: isActive ? "rgba(18, 184, 134, 0.14)" : "var(--mantine-color-dark-6)",
                    opacity: (downloadingId && !isDownloading) || busy ? 0.6 : 1,
                  }}
                >
                  <Box style={{ flex: 1, minWidth: 0 }}>
                    <Text size="xs" fw={600} lineClamp={1}>
                      {net.name}
                    </Text>
                    <Text size="xs" c="dimmed" lineClamp={1} style={{ fontSize: 10 }}>
                      {net.spec}
                    </Text>
                  </Box>
                  {net.elo !== undefined && (
                    <Badge size="xs" variant="light" color="yellow" style={{ flexShrink: 0 }}>
                      Elo {net.elo}
                    </Badge>
                  )}
                  <Badge size="sm" variant="outline" color="gray" style={{ flexShrink: 0 }}>
                    {formatNetSize(present?.size ?? net.bytes)}
                  </Badge>
                  <Badge
                    size="sm"
                    variant={isActive ? "filled" : "light"}
                    color={status.color}
                    style={{ flexShrink: 0, minWidth: 62 }}
                    leftSection={
                      isDownloading ? (
                        <Loader size={10} />
                      ) : isActive ? (
                        <IconCheck size={10} />
                      ) : !present ? (
                        <IconDownload size={10} />
                      ) : undefined
                    }
                  >
                    {isDownloading ? "下载中" : status.label}
                  </Badge>
                </UnstyledButton>
              );
            })}
          </Stack>
        </div>
      </Popover.Dropdown>
    </Popover>
  );
}
