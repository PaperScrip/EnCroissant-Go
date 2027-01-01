import { Button, Checkbox, Group, Modal, NumberInput, Select, Stack, Text } from "@mantine/core";
import { useForm } from "@mantine/form";
import { useAtom, useAtomValue } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { memo, useContext, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { commands, type GoMode } from "@/bindings";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { enginesAtom, referenceDbAtom } from "@/state/atoms";
import type { LocalEngine } from "@/utils/engines";
import {
  lc0AnalysisWeightsAtom,
  resolveLc0AnalysisWeights,
  withLc0AnalysisWeights,
} from "@/utils/lc0AnalysisWeights";
import { isLc0Engine } from "@/utils/rodentPersonalities";
import Lc0AnalysisWeightsSelect from "@/components/engines/Lc0AnalysisWeightsSelect";
import { notifications } from "@mantine/notifications";
import {
  isStockfishMissingNnue,
  SF_NNUE_MISSING_MESSAGE,
  usableEngines,
} from "@/utils/stockfishNnue";

const reportSettingsAtom = atomWithStorage("report-settings", {
  novelty: true,
  reversed: true,
  variations: true,
  goMode: { t: "Time", c: 500 } as Exclude<GoMode, { t: "Infinite" }>,
  engine: "",
});

function ReportModal({
  tab,
  initialFen,
  moves,
  reportingMode,
  closeReportingMode,
  setInProgress,
}: {
  tab: string;
  initialFen: string;
  moves: string[];
  reportingMode: boolean;
  closeReportingMode: () => void;
  setInProgress: (value: boolean) => void;
}) {
  const { t } = useTranslation();

  const referenceDb = useAtomValue(referenceDbAtom);
  const engines = useAtomValue(enginesAtom);
  const localEngines = useMemo(
    () => (engines ?? []).filter((e): e is LocalEngine => e.type === "local"),
    [engines],
  );
  const store = useContext(TreeStateContext)!;
  const addAnalysis = useStore(store, (s) => s.addAnalysis);

  const [reportSettings, setReportSettings] = useAtom(reportSettingsAtom);
  const lc0AnalysisWeights = useAtomValue(lc0AnalysisWeightsAtom);

  const form = useForm({
    initialValues: reportSettings,
    validate: {
      engine: (value) => {
        if (!value) return t("Board.Analysis.EngineRequired");
      },
      novelty: (value) => {
        if (value && !referenceDb) return t("Board.Analysis.RefDBRequired");
      },
    },
  });

  const isFallback =
    localEngines.some((e) => e.id === reportSettings.engine && isStockfishMissingNnue(e)) ||
    (!localEngines.some((e) => e.id === reportSettings.engine) &&
      isStockfishMissingNnue(localEngines[0]));
  const fallbackEngine = isFallback ? usableEngines(localEngines)[0] : undefined;

  useEffect(() => {
    const available = usableEngines(localEngines);
    const preferred = localEngines.find((e) => e.id === reportSettings.engine);
    const engine =
      localEngines.length === 0
        ? ""
        : preferred && !isStockfishMissingNnue(preferred)
          ? preferred.id
          : (available[0] ?? localEngines[0]).id;

    form.setValues({ ...reportSettings, engine });
  }, [localEngines, reportSettings]);

  async function analyze() {
    const selectedEngine = localEngines.find((e) => e.id === form.values.engine);
    if (isStockfishMissingNnue(selectedEngine)) {
      notifications.show({ id: "sf-nnue-report", color: "orange", message: SF_NNUE_MISSING_MESSAGE });
      return;
    }
    setReportSettings(form.values);
    setInProgress(true);
    closeReportingMode();
    const engine = localEngines.find((e) => e.id === form.values.engine);
    let engineSettings = (engine?.settings ?? []).map((s) => ({
      ...s,
      value: s.value?.toString() ?? "",
    }));
    // Post-game report/review uses the dedicated Lc0 analysis net, not the play net.
    if (engine && isLc0Engine(engine)) {
      try {
        engineSettings = withLc0AnalysisWeights(
          engineSettings,
          await resolveLc0AnalysisWeights(lc0AnalysisWeights),
        );
      } catch {
        // Backend falls back to the bundled net when WeightsFile is missing.
      }
    }

    commands
      .analyzeGame(
        `report_${tab}`,
        engine?.path ?? "",
        form.values.goMode,
        {
          annotateNovelties: form.values.novelty,
          fen: initialFen,
          referenceDb,
          reversed: form.values.reversed,
          moves,
        },
        engineSettings,
      )
      .then((analysis) => {
        if (analysis.status === "ok") {
          addAnalysis(analysis.data, {
            showVariations: form.values.variations,
          });
        }
      })
      .finally(() => setInProgress(false));
  }

  return (
    <Modal
      opened={reportingMode}
      onClose={closeReportingMode}
      title={t("Board.Analysis.GenerateReport")}
    >
      <form onSubmit={form.onSubmit(() => analyze())}>
        <Stack>
          <Select
            allowDeselect={false}
            withAsterisk
            label={t("Common.Engine")}
            placeholder="Pick one"
            data={
              localEngines.map((engine) => {
                return {
                  value: engine.id,
                  label: engine.name,
                };
              }) ?? []
            }
            {...form.getInputProps("engine")}
          />
          {isStockfishMissingNnue(localEngines.find((e) => e.id === form.values.engine)) ? (
            <Text size="sm" c="orange">{SF_NNUE_MISSING_MESSAGE}</Text>
          ) : fallbackEngine && form.values.engine === fallbackEngine.id ? (
            <Text size="sm" c="orange">
              Stockfish 19 尚未下载 NNUE 权重网，报告暂时改用 {fallbackEngine.name}。
            </Text>
          ) : null}
          {isLc0Engine(localEngines.find((e) => e.id === form.values.engine)) && (
            <Lc0AnalysisWeightsSelect compact />
          )}
          <Group wrap="nowrap">
            <Select
              allowDeselect={false}
              comboboxProps={{
                position: "bottom",
                middlewares: { flip: false, shift: false },
              }}
              data={[
                { label: t("GoMode.Depth"), value: "Depth" },
                { label: t("Board.Analysis.Time"), value: "Time" },
                { label: t("GoMode.Nodes"), value: "Nodes" },
              ]}
              value={form.values.goMode.t}
              onChange={(v) => {
                if (v === form.values.goMode.t) return;
                switch (v) {
                  case "Depth":
                    form.setFieldValue("goMode", { t: "Depth", c: 20 });
                    break;
                  case "Time":
                    form.setFieldValue("goMode", { t: "Time", c: 500 });
                    break;
                  case "Nodes":
                    form.setFieldValue("goMode", { t: "Nodes", c: 1000000 });
                    break;
                }
              }}
            />
            <NumberInput
              min={1}
              value={form.values.goMode.c as number}
              onChange={(v) =>
                form.setFieldValue("goMode", {
                  ...(form.values.goMode as any),
                  c: (v || 1) as number,
                })
              }
            />
          </Group>

          <Checkbox
            label={t("Board.Analysis.Reversed")}
            description={t("Board.Analysis.Reversed.Desc")}
            {...form.getInputProps("reversed", { type: "checkbox" })}
          />

          <Checkbox
            label={t("Board.Analysis.AnnotateNovelties")}
            description={t("Board.Analysis.AnnotateNovelties.Desc")}
            {...form.getInputProps("novelty", { type: "checkbox" })}
          />

          <Checkbox
            label={t("Board.Analysis.ShowVariations")}
            description={t("Board.Analysis.ShowVariations.Desc")}
            {...form.getInputProps("variations", { type: "checkbox" })}
          />

          <Group justify="right">
            <Button type="submit">{t("Board.Analysis.Analyze")}</Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

export default memo(ReportModal);
