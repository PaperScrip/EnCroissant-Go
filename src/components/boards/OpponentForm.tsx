import {
  Divider,
  Group,
  InputWrapper,
  SegmentedControl,
  Select,
  Stack,
  TextInput,
} from "@mantine/core";
import { resolve } from "@tauri-apps/api/path";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { commands, type GoMode } from "@/bindings";
import GoModeInput from "@/components/common/GoModeInput";
import TimeInput, { type TimeType } from "@/components/common/TimeInput";
import { baseName, formatNetSize, LC0_CURATED_NETS } from "@/components/engines/lc0CuratedNets";
import EngineSettingsForm from "@/components/panels/analysis/EngineSettingsForm";
import type { TimeControlField } from "@/utils/clock";
import { getEngineWeightsDir } from "@/utils/directories";
import type { EngineSettings, LocalEngine } from "@/utils/engines";
import {
  isLc0Engine,
  isRodentEngine,
  RODENT_PERSONALITIES,
} from "@/utils/rodentPersonalities";
import { EnginesSelect } from "./EnginesSelect";

export type OpponentSettings =
  | {
      type: "human";
      timeControl?: TimeControlField;
      name?: string;
      timeUnit?: TimeType;
      incrementUnit?: TimeType;
    }
  | {
      type: "engine";
      timeControl?: TimeControlField;
      engine: LocalEngine | null;
      go: GoMode;
      engineSettings?: EngineSettings;
      customName?: string;
      timeUnit?: TimeType;
      incrementUnit?: TimeType;
    };

export const DEFAULT_TIME_CONTROL: TimeControlField = {
  seconds: 180_000,
  increment: 2_000,
};

function upsertEngineOption(
  settings: EngineSettings,
  name: string,
  value: string | null,
): EngineSettings {
  const next = settings.filter((s) => s.name.toLowerCase() !== name.toLowerCase());
  if (value !== null && value !== "") {
    next.push({ name, value });
  }
  return next;
}

export function OpponentForm({
  sameTimeControl,
  opponent,
  setOpponent,
  setOtherOpponent,
}: {
  sameTimeControl: boolean;
  opponent: OpponentSettings;
  setOpponent: React.Dispatch<React.SetStateAction<OpponentSettings>>;
  setOtherOpponent: React.Dispatch<React.SetStateAction<OpponentSettings>>;
}) {
  const { t } = useTranslation();
  const [localLc0Weights, setLocalLc0Weights] = useState<{ value: string; label: string }[]>([]);

  const isLc0 = opponent.type === "engine" && isLc0Engine(opponent.engine);
  const isRodent = opponent.type === "engine" && isRodentEngine(opponent.engine);

  const currentOptions = useMemo(() => {
    if (opponent.type !== "engine") return [];
    return opponent.engineSettings ?? opponent.engine?.settings ?? [];
  }, [opponent]);

  const currentWeightsFile = useMemo(() => {
    const opt = currentOptions.find((o) => o.name.toLowerCase() === "weightsfile");
    return typeof opt?.value === "string" ? opt.value : "";
  }, [currentOptions]);

  const currentPersonality = useMemo(() => {
    const opt = currentOptions.find((o) => o.name.toLowerCase() === "personality");
    if (typeof opt?.value !== "string" || opt.value === "---") return "";
    return opt.value;
  }, [currentOptions]);

  useEffect(() => {
    if (!isLc0) return;
    let cancelled = false;
    (async () => {
      try {
        const dir = await getEngineWeightsDir();
        const res = await commands.listDirFiles(dir);
        if (cancelled) return;
        const files = res.status === "ok" ? res.data : [];
        const pbFiles = files.filter((f) => /\.pb\.gz$/i.test(f));
        const items = await Promise.all(
          pbFiles.map(async (fileName) => {
            const fullPath = await resolve(dir, fileName);
            const curated = LC0_CURATED_NETS.find((n) => n.fileName === fileName);
            const label = curated
              ? `${curated.name.replace(" (默认)", "")}${curated.elo ? ` · Elo ${curated.elo}` : ""} · ${formatNetSize(curated.bytes)}`
              : fileName.replace(/\.pb\.gz$/i, "");
            return { value: fullPath, label, curatedOrder: curated ? LC0_CURATED_NETS.indexOf(curated) : 999 };
          }),
        );
        items.sort((a, b) => a.curatedOrder - b.curatedOrder || a.label.localeCompare(b.label));
        if (!cancelled) {
          setLocalLc0Weights(items.map(({ value, label }) => ({ value, label })));
        }
      } catch {
        // ignore in browser preview without Tauri
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isLc0]);

  const lc0SelectData = useMemo(() => {
    const list = [...localLc0Weights];
    if (currentWeightsFile && !list.some((item) => item.value === currentWeightsFile)) {
      const file = baseName(currentWeightsFile);
      const curated = LC0_CURATED_NETS.find((n) => n.fileName === file);
      list.unshift({
        value: currentWeightsFile,
        label: curated
          ? `${curated.name.replace(" (默认)", "")}${curated.elo ? ` · Elo ${curated.elo}` : ""}`
          : file.replace(/\.pb\.gz$/i, ""),
      });
    }
    return list;
  }, [localLc0Weights, currentWeightsFile]);

  const rodentSelectData = useMemo(
    () => RODENT_PERSONALITIES.map((p) => ({ value: p.value, label: p.label })),
    [],
  );

  function updateType(type: "engine" | "human") {
    if (type === "human") {
      setOpponent((prev) => ({
        ...prev,
        type: "human",
        name: "Player",
      }));
    } else {
      setOpponent((prev) => ({
        ...prev,
        type: "engine",
        engine: null,
        go: ("go" in prev && prev.go) || { t: "Depth", c: 24 },
      }));
    }
  }

  return (
    <Stack flex={1} className="opponent-form" gap="xs">
      <Select
        className="opponent-type-select"
        size="xs"
        allowDeselect={false}
        withCheckIcon={false}
        comboboxProps={{ withinPortal: true, zIndex: 400 }}
        data={[
          { value: "human", label: t("Board.Opponent.Human") },
          { value: "engine", label: t("Common.Engine") },
        ]}
        value={opponent.type}
        onChange={(value) => {
          if (value === "human" || value === "engine") updateType(value);
        }}
      />

      {opponent.type === "human" && (
        <TextInput
          value={opponent.name ?? ""}
          onChange={(e) => setOpponent((prev) => ({ ...prev, name: e.target.value }))}
        />
      )}

      {opponent.type === "engine" && (
        <EnginesSelect
          engine={opponent.engine}
          setEngine={(engine) =>
            setOpponent((prev) => ({
              ...prev,
              engine,
              engineSettings: engine?.settings || undefined,
            }))
          }
        />
      )}

      {isLc0 && (
        <Select
          label="权重网"
          placeholder="选择本地 Lc0 权重网"
          size="xs"
          allowDeselect={false}
          comboboxProps={{ withinPortal: true, zIndex: 400 }}
          data={lc0SelectData}
          value={currentWeightsFile || null}
          onChange={(val) => {
            if (!val) return;
            setOpponent((prev) => {
              if (prev.type !== "engine") return prev;
              const baseSettings = prev.engineSettings ?? prev.engine?.settings ?? [];
              return {
                ...prev,
                engineSettings: upsertEngineOption(baseSettings, "WeightsFile", val),
              };
            });
          }}
        />
      )}

      {isRodent && (
        <Select
          label="棋风个性 (Personality)"
          placeholder="选择 Rodent IV 个性"
          size="xs"
          searchable
          allowDeselect={false}
          comboboxProps={{ withinPortal: true, zIndex: 400 }}
          data={rodentSelectData}
          value={currentPersonality}
          onChange={(val) => {
            setOpponent((prev) => {
              if (prev.type !== "engine") return prev;
              const baseSettings = prev.engineSettings ?? prev.engine?.settings ?? [];
              return {
                ...prev,
                engineSettings: upsertEngineOption(baseSettings, "Personality", val ?? ""),
              };
            });
          }}
        />
      )}

      <Divider variant="dashed" label={t("Board.Opponent.TimeSettings")} />
      <SegmentedControl
        data={[
          { value: "time", label: t("GoMode.Time") },
          { value: "unlimited", label: t("Board.Opponent.Unlimited") },
        ]}
        value={opponent.timeControl ? "time" : "unlimited"}
        onChange={(v) => {
          setOpponent((prev) => ({
            ...prev,
            timeControl: v === "time" ? DEFAULT_TIME_CONTROL : undefined,
          }));
          if (sameTimeControl) {
            setOtherOpponent((prev) => ({
              ...prev,
              timeControl: v === "time" ? DEFAULT_TIME_CONTROL : undefined,
            }));
          }
        }}
      />
      <Group grow wrap="nowrap">
        {opponent.timeControl && (
          <>
            <InputWrapper label={t("GoMode.Time")}>
              <TimeInput
                defaultType="m"
                type={opponent.timeUnit}
                onTypeChange={(t) => {
                  setOpponent((prev) => ({ ...prev, timeUnit: t }));
                  if (sameTimeControl) {
                    setOtherOpponent((prev) => ({ ...prev, timeUnit: t }));
                  }
                }}
                value={opponent.timeControl.seconds}
                setValue={(v) => {
                  setOpponent((prev) => ({
                    ...prev,
                    timeControl: {
                      seconds: v.t === "Time" ? v.c : 0,
                      increment: prev.timeControl?.increment ?? 0,
                    },
                  }));
                  if (sameTimeControl) {
                    setOtherOpponent((prev) => ({
                      ...prev,
                      timeControl: {
                        seconds: v.t === "Time" ? v.c : 0,
                        increment: prev.timeControl?.increment ?? 0,
                      },
                    }));
                  }
                }}
              />
            </InputWrapper>
            <InputWrapper label={t("Board.Opponent.Increment")}>
              <TimeInput
                defaultType="s"
                type={opponent.incrementUnit}
                onTypeChange={(t) => {
                  setOpponent((prev) => ({ ...prev, incrementUnit: t }));
                  if (sameTimeControl) {
                    setOtherOpponent((prev) => ({ ...prev, incrementUnit: t }));
                  }
                }}
                value={opponent.timeControl.increment ?? 0}
                setValue={(v) => {
                  setOpponent((prev) => ({
                    ...prev,
                    timeControl: {
                      seconds: prev.timeControl?.seconds ?? 0,
                      increment: v.t === "Time" ? v.c : 0,
                    },
                  }));
                  if (sameTimeControl) {
                    setOtherOpponent((prev) => ({
                      ...prev,
                      timeControl: {
                        seconds: prev.timeControl?.seconds ?? 0,
                        increment: v.t === "Time" ? v.c : 0,
                      },
                    }));
                  }
                }}
              />
            </InputWrapper>
          </>
        )}
      </Group>

      {opponent.type === "engine" && (
        <Stack>
          {!opponent.timeControl && (
            <GoModeInput
              gameMode
              goMode={opponent.go}
              setGoMode={(go) =>
                setOpponent((prev) => {
                  if (prev.type === "human") {
                    return prev;
                  }
                  return {
                    ...prev,
                    go,
                  };
                })
              }
            />
          )}
          <TextInput
            label="PGN 显示名称（可选）"
            placeholder="留空则使用默认引擎名称"
            size="xs"
            value={opponent.customName ?? ""}
            onChange={(e) => {
              const val = e.currentTarget.value;
              setOpponent((prev) => {
                if (prev.type === "human") return prev;
                return { ...prev, customName: val };
              });
            }}
          />
          <Divider variant="dashed" label={t("Board.Opponent.EngineSettings", "Engine Settings")} />
          {opponent.engine && (
            <EngineSettingsForm
              engine={opponent.engine}
              remote={false}
              gameMode
              settings={{
                go: opponent.go,
                settings: opponent.engineSettings || opponent.engine.settings || [],
                enabled: true,
                synced: false,
              }}
              setSettings={(fn) =>
                setOpponent((prev) => {
                  if (prev.type === "human") {
                    return prev;
                  }
                  const newSettings = fn({
                    go: prev.go,
                    settings: prev.engineSettings || prev.engine?.settings || [],
                    enabled: true,
                    synced: false,
                  });
                  return {
                    ...prev,
                    go: newSettings.go,
                    engineSettings: newSettings.settings,
                  };
                })
              }
              minimal={true}
            />
          )}
        </Stack>
      )}
    </Stack>
  );
}
