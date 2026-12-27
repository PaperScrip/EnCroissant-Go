import { Select, Text } from "@mantine/core";
import { useAtom } from "jotai";
import { useEffect, useMemo, useState } from "react";
import { baseName, LC0_BUNDLED_NET_FILE } from "@/components/engines/lc0CuratedNets";
import {
  getBundledLc0WeightsPath,
  lc0AnalysisWeightsAtom,
  lc0NetLabel,
  listLocalLc0Nets,
  type Lc0NetChoice,
} from "@/utils/lc0AnalysisWeights";

/**
 * Selector for the Lc0 net used ONLY by analysis (live analysis + post-game report).
 * Writes the dedicated `lc0-analysis-weights` setting; never touches the engine's
 * WeightsFile (Play Chess default) nor any per-game play selection.
 */
export default function Lc0AnalysisWeightsSelect({
  size = "xs",
  compact = false,
}: {
  size?: "xs" | "sm";
  compact?: boolean;
}) {
  const [stored, setStored] = useAtom(lc0AnalysisWeightsAtom);
  const [nets, setNets] = useState<Lc0NetChoice[]>([]);
  const [bundledPath, setBundledPath] = useState<string>("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [list, bundled] = await Promise.all([listLocalLc0Nets(), getBundledLc0WeightsPath()]);
        if (cancelled) return;
        setNets(list);
        setBundledPath(bundled);
      } catch {
        // browser preview without Tauri
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const data = useMemo(() => {
    const list = [...nets];
    if (bundledPath && !list.some((n) => n.value === bundledPath)) {
      list.unshift({ value: bundledPath, label: lc0NetLabel(LC0_BUNDLED_NET_FILE) });
    }
    if (stored && !list.some((n) => n.value === stored)) {
      list.push({ value: stored, label: `${lc0NetLabel(stored)} (文件缺失，将回退默认网)` });
    }
    return list;
  }, [nets, bundledPath, stored]);

  // Empty stored value means bundled default.
  const storedMissing = Boolean(stored) && !nets.some((n) => n.value === stored) && nets.length > 0;
  const value = stored && !storedMissing ? stored : bundledPath || null;
  const activeLabel = lc0NetLabel(
    stored && !storedMissing ? stored : bundledPath || LC0_BUNDLED_NET_FILE,
  );

  return (
    <div className="lc0-analysis-weights" data-analysis-net={baseName(stored || LC0_BUNDLED_NET_FILE)}>
      <Select
        className="lc0-analysis-weights-select"
        label="分析专用权重网 (Analysis)"
        description={
          compact
            ? undefined
            : "仅用于棋盘实时分析和赛后报告/复盘；与对局界面为各方选择的权重网互不影响。默认使用预置强网 128x10。"
        }
        size={size}
        allowDeselect={false}
        withCheckIcon
        comboboxProps={{ withinPortal: true, zIndex: 1200 }}
        data={data}
        value={value}
        onChange={(val) => {
          if (!val) return;
          // Store "" for the bundled default so it keeps following the bundled net.
          setStored(bundledPath && val === bundledPath ? "" : val);
        }}
      />
      {compact && (
        <Text size="xs" c="dimmed" mt={2} lineClamp={1}>
          分析/复盘使用：{activeLabel}（不影响对局选网）
        </Text>
      )}
    </div>
  );
}
