import {
  ActionIcon,
  Button,
  Center,
  Checkbox,
  Divider,
  FileInput,
  Group,
  Input,
  JsonInput,
  Modal,
  NumberInput,
  Paper,
  ScrollArea,
  Select,
  SimpleGrid,
  Space,
  Stack,
  Text,
  TextInput,
  ThemeIcon,
  Title,
  Tooltip,
  Progress,
} from "@mantine/core";
import { useToggle } from "@mantine/hooks";
import {
  IconCloud,
  IconCopy,
  IconCpu,
  IconDownload,
  IconFileImport,
  IconFolder,
  IconPhotoPlus,
  IconPlus,
  IconRefresh,
  IconSearch,
} from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import { platform } from "@tauri-apps/plugin-os";
import { notifications } from "@mantine/notifications";
import { resolve } from "@tauri-apps/api/path";
import { open } from "@tauri-apps/plugin-dialog";
import { useAtom } from "jotai";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import useSWRImmutable from "swr/immutable";
import { match, P } from "ts-pattern";
import { commands, events } from "@/bindings";
import { Route } from "@/routes/engines";
import { enginesAtom } from "@/state/atoms";
import {
  type Engine,
  engineSchema,
  type LocalEngine,
  requiredEngineSettings,
} from "@/utils/engines";
import {
  deriveFilenameFromUrl,
  importLocalFileToDir,
  LC0_DEFAULT_WEIGHTS_NAME,
  LC0_DEFAULT_WEIGHTS_URL,
  PATRICIA_DEFAULT_NNUE_NAME,
  PATRICIA_DEFAULT_NNUE_URL,
  RODENT4_PERSONALITIES_URL,
  RUBICHESS_DEFAULT_NNUE_NAME,
  RUBICHESS_DEFAULT_NNUE_URL,
  SF19_DEFAULT_NNUE_NAME,
  SF19_DEFAULT_NNUE_URL,
  syncBundledAndroidEngines,
} from "@/utils/bundledEngines";
import { getEngineWeightsDir } from "@/utils/directories";
import { baseName } from "./lc0CuratedNets";
import {
  isAndroidBundledStockfish,
  isStockfishMissingNnue,
  isStockfishNnueSizeValid,
} from "@/utils/stockfishNnue";
import { isAndroid } from "@/utils/platform";
import { unwrap } from "@/utils/unwrap";
import ConfirmModal from "../common/ConfirmModal";
import GenericCard from "../common/GenericCard";
import GoModeInput from "../common/GoModeInput";
import LocalImage from "../common/LocalImage";
import OpenFolderButton from "../common/OpenFolderButton";
import LinesSlider from "../panels/analysis/LinesSlider";
import AddEngine from "./AddEngine";
import Lc0WeightsSwitcher from "./Lc0WeightsSwitcher";
import Lc0AnalysisWeightsSelect from "./Lc0AnalysisWeightsSelect";

export default function EnginesPage() {
  const { t } = useTranslation();

  const [engines, setEngines] = useAtom(enginesAtom);
  const enginesList = useMemo(() => engines ?? [], [engines]);
  const [opened, setOpened] = useState(false);
  const [search, setSearch] = useState("");
  const { selected } = Route.useSearch();
  const navigate = useNavigate();
  const setSelected = (v: number | null) => {
    navigate({ to: "/engines", search: { selected: v ?? undefined } });
  };

  const android = isAndroid();
  useEffect(() => {
    if (android) {
      void syncBundledAndroidEngines();
    }
  }, [android]);

  const selectedEngine = selected !== undefined ? enginesList[selected] : null;
  const filteredEngines = useMemo(() => {
    const normalizedSearch = search.trim().toLowerCase();
    const indexedEngines = enginesList.map((item, index) => ({ item, index }));

    if (!normalizedSearch) {
      return indexedEngines;
    }

    return indexedEngines.filter(({ item }) => {
      const values = [
        item.name,
        item.id,
        item.type,
        item.type === "local" ? item.path : "",
        item.type === "local" ? (item.version ?? "") : "",
        item.type === "local" && item.elo ? item.elo.toString() : "",
      ];

      return values.some((value) => value.toLowerCase().includes(normalizedSearch));
    });
  }, [enginesList, search]);
  const hasSearch = search.trim().length > 0;
  const hasEngines = enginesList.length > 0;

  return (
    <Stack h="100%" className="engines-page">
      {!android && <AddEngine opened={opened} setOpened={setOpened} />}
      <Group align="baseline" py="sm" pl="lg" className="engines-page-header">
        <Title>{t("Engines.Title")}</Title>
        <OpenFolderButton base="Engines" folder="engines" />
        {android && (
          <Button
            size="xs"
            variant="light"
            leftSection={<IconRefresh size="0.9rem" />}
            onClick={() => void syncBundledAndroidEngines()}
          >
            Refresh Bundled Engines
          </Button>
        )}
      </Group>
      <Group grow flex={1} style={{ overflow: "hidden" }} align="start" px="md" pb="md">
        <Paper withBorder style={{ borderWidth: 2 }} h="100%" className="engines-list-panel">
          <Stack gap={0} h="100%" style={{ overflow: "hidden" }}>
            <Group p="xs" gap="xs">
              <Input
                size="sm"
                style={{ flexGrow: 1 }}
                leftSection={<IconSearch size="1rem" />}
                placeholder={t("Common.Search")}
                value={search}
                onChange={(e) => setSearch(e.currentTarget.value)}
              />
              {!android && (
                <Tooltip label={t("Common.AddNew")}>
                  <ActionIcon variant="default" size="lg" onClick={() => setOpened(true)}>
                    <IconPlus size="1rem" />
                  </ActionIcon>
                </Tooltip>
              )}
            </Group>
            <Divider />
            <ScrollArea flex={1}>
              <SimpleGrid cols={{ base: 1, md: 2 }} spacing={{ base: "md", md: "sm" }} p="xs">
                {filteredEngines.map(({ item, index }) => {
                  const stats =
                    item.type === "local"
                      ? [
                          {
                            label: "ELO",
                            value: item.elo ? item.elo.toString() : "??",
                          },
                        ]
                      : [{ label: "Type", value: "Cloud" }];
                  if (item.type === "local" && item.version) {
                    stats.push({
                      label: t("Common.Version"),
                      value: item.version,
                    });
                  }
                  return (
                    <GenericCard
                      id={index}
                      key={item.id}
                      isSelected={selected === index}
                      setSelected={setSelected}
                      error={undefined}
                      Header={<EngineName engine={item} />}
                      stats={stats}
                    />
                  );
                })}
              </SimpleGrid>
            </ScrollArea>
            {filteredEngines.length === 0 && (
              <Center h="100%">
                <Stack align="center" gap="sm">
                  <ThemeIcon size={64} radius="100%" variant="light" color="gray">
                    <IconCpu size={32} />
                  </ThemeIcon>
                  <Text c="dimmed" fw={500} ta="center">
                    {hasSearch ? t("Common.NoResults") : t("Engines.Empty.NoInstalled")}
                  </Text>
                  {!hasSearch && !hasEngines && (
                    <Text c="dimmed" size="sm" ta="center">
                      {t("Engines.Empty.AddHint")}
                    </Text>
                  )}
                </Stack>
              </Center>
            )}
          </Stack>
        </Paper>
        {!selectedEngine || selected === undefined ? (
          <Paper withBorder style={{ borderWidth: 2 }} p="md" h="100%" className="engine-settings-panel">
            <Center h="100%">
              <Stack align="center" gap="sm">
                <ThemeIcon size={80} radius="100%" variant="light" color="gray">
                  <IconCpu size={40} />
                </ThemeIcon>
                <Text c="dimmed" fw={500} size="lg">
                  {t("Engines.Settings.NoEngine")}
                </Text>
              </Stack>
            </Center>
          </Paper>
        ) : (
          <Paper withBorder style={{ borderWidth: 2 }} p="md" h="100%" className="engine-settings-panel">
            {selectedEngine.type === "local" ? (
              <EngineSettings selected={selected} setSelected={setSelected} />
            ) : (
              <Stack>
                <Divider variant="dashed" label={t("Common.GeneralSettings")} />

                <TextInput
                  w="50%"
                  label={t("Common.Name")}
                  value={selectedEngine.name}
                  onChange={(e) => {
                    setEngines(async (prev) => {
                      const copy = [...(await prev)];
                      copy[selected].name = e.currentTarget.value;
                      return copy;
                    });
                  }}
                />

                <Divider variant="dashed" label={t("Engines.Settings.AdvancedSettings")} />
                <Stack w="50%">
                  <Text fw="bold">{t("Engines.Settings.NumOfLines")}</Text>
                  <LinesSlider
                    value={
                      Number(
                        selectedEngine.settings?.find((setting) => setting.name === "MultiPV")
                          ?.value,
                      ) || 1
                    }
                    setValue={(v) => {
                      setEngines(async (prev) => {
                        const copy = [...(await prev)];
                        const setting = copy[selected].settings?.find(
                          (setting) => setting.name === "MultiPV",
                        );
                        if (setting) {
                          setting.value = v;
                        } else {
                          copy[selected].settings?.push({
                            name: "MultiPV",
                            value: v,
                          });
                        }
                        return copy;
                      });
                    }}
                  />
                </Stack>

                <Group justify="right">
                  <Button
                    color="red"
                    onClick={() => {
                      setEngines(async (prev) => {
                        const copy = [...(await prev)];
                        copy.splice(selected, 1);
                        return copy;
                      });
                      setSelected(null);
                    }}
                  >
                    {t("Common.Remove")}
                  </Button>
                </Group>
              </Stack>
            )}
          </Paper>
        )}
      </Group>
    </Stack>
  );
}

function EngineSettings({
  selected,
  setSelected,
}: {
  selected: number;
  setSelected: (v: number | null) => void;
}) {
  const { t } = useTranslation();

  const [engines, setEngines] = useAtom(enginesAtom);
  const engine = engines![selected] as LocalEngine;
  const { data: options } = useSWRImmutable(["engine-config", engine.path], async ([, path]) => {
    return unwrap(await commands.getEngineConfig(path));
  });

  function setEngine(newEngine: LocalEngine) {
    setEngines(async (prev) => {
      const copy = [...(await prev)];
      copy[selected] = newEngine;
      return copy;
    });
  }

  useEffect(() => {
    if (options) {
      const settings = [...(engine.settings || [])];
      const missing = requiredEngineSettings.filter(
        (field) => !settings.find((setting) => setting.name === field),
      );
      for (const field of requiredEngineSettings) {
        if (!settings.find((setting) => setting.name === field)) {
          const option = options.options.find((option) => option.value.name === field);
          if (option && option.type !== "button") {
            settings.push({
              name: field,
              value: option.value.default as string | number | boolean | null,
            });
          }
        }
      }
      if (missing.length > 0) {
        setEngine({ ...engine, settings });
      }
    }
  }, [options]);

  const completeOptions =
    options?.options
      .filter((option) => option.type !== "button")
      .map((option) => {
        const setting = engine.settings?.find((setting) => setting.name === option.value.name);
        return {
          ...option,
          value: {
            ...option.value,
            value: setting?.value !== undefined ? setting.value : option.value.default,
          },
        };
      }) || [];

  function changeImage() {
    open({
      title: "Select image",
    }).then((res) => {
      if (typeof res === "string") {
        setEngine({ ...engine, image: res });
      }
    });
  }

  function setSetting(
    name: string,
    value: string | number | boolean | null,
    def: string | number | boolean | null,
  ) {
    const newSettings = engine.settings || [];
    const setting = newSettings.find((setting) => setting.name === name);
    if (setting) {
      setting.value = value;
    } else {
      newSettings.push({ name, value });
    }
    if (value !== def || requiredEngineSettings.includes(name)) {
      setEngine({
        ...engine,
        settings: newSettings,
      });
    } else {
      setEngine({
        ...engine,
        settings: newSettings.filter((setting) => setting.name !== name),
      });
    }
  }

  // Downloads can finish after other engine settings change; bind to the engine that started it.
  const weightEngineId = engine.id;
  function setWeightSetting(
    name: string,
    value: string | number | boolean | null,
    _def: string | number | boolean | null,
  ) {
    setEngines(async (prev) => {
      const copy = [...(await prev)];
      const index = copy.findIndex((e) => e.id === weightEngineId);
      if (index >= 0) {
        const target = copy[index];
        const settings = [...(target.settings ?? [])];
        const at = settings.findIndex((s) => s.name === name);
        if (at >= 0) settings[at] = { name, value };
        else settings.push({ name, value });
        copy[index] = { ...target, settings } as Engine;
      }
      return copy;
    });
  }

  const [deleteModal, toggleDeleteModal] = useToggle();
  const [jsonModal, toggleJSONModal] = useToggle();
  const syzygyPathSeparator = platform() === "windows" ? ";" : ":";

  return (
    <ScrollArea h="100%" offsetScrollbars>
      <Stack className="engine-settings-stack">
        <Divider variant="dashed" label={t("Common.GeneralSettings")} />
        <Group grow align="start" wrap="nowrap" className="engine-general-group">
          <Stack>
            <Group wrap="nowrap" w="100%" className="engine-general-name-row">
              <TextInput
                flex={1}
                label={t("Common.Name")}
                value={engine.name}
                onChange={(e) => setEngine({ ...engine, name: e.currentTarget.value })}
              />
              <TextInput
                label={t("Common.Version")}
                w="5rem"
                value={engine.version}
                placeholder="?"
                onChange={(e) => setEngine({ ...engine, version: e.currentTarget.value })}
              />
            </Group>
            <Group grow className="engine-general-elo-row">
              <NumberInput
                label="ELO"
                value={engine.elo || undefined}
                min={0}
                placeholder={t("Common.Unknown")}
                onChange={(v) =>
                  setEngine({
                    ...engine,
                    elo: typeof v === "number" ? v : undefined,
                  })
                }
              />
            </Group>
          </Stack>
          <Center className="engine-image-dropzone">
            {engine.image ? (
              <Paper withBorder style={{ cursor: "pointer" }} onClick={changeImage}>
                <LocalImage
                  src={engine.image}
                  alt={engine.name}
                  mah="10rem"
                  maw="100%"
                  fit="contain"
                />
              </Paper>
            ) : (
              <ActionIcon
                size="10rem"
                variant="subtle"
                styles={{
                  root: {
                    border: "1px dashed",
                  },
                }}
                onClick={changeImage}
              >
                <IconPhotoPlus size="2.5rem" />
              </ActionIcon>
            )}
          </Center>
        </Group>
        <Divider variant="dashed" label={t("Engines.Settings.SearchSettings")} />
        <GoModeInput
          goMode={engine.go || null}
          setGoMode={(v) => setEngine({ ...engine, go: v })}
        />

        <Divider variant="dashed" label="Neural Network Weights (外部链接下载 / 本地导入)" />
        <NeuralNetworkWeightsCard key={engine.id} engine={engine} setSetting={setWeightSetting} />

        <Divider variant="dashed" label={t("Engines.Settings.AdvancedSettings")} />
        <SimpleGrid cols={2} className="engine-uci-grid">
          {completeOptions
            .filter((option: { type: string }) => option.type !== "check")
            // Lc0 WeightsFile is the Play default; analysis uses 分析专用权重网 above.
            .filter(
              (option: any) =>
                !(
                  (engine.name.toLowerCase().includes("lc0") ||
                    engine.path.toLowerCase().includes("liblc0")) &&
                  String(option.value?.name).toLowerCase() === "weightsfile"
                ),
            )
            .map((option: any) => {
              return match(option)
                .with({ type: "spin", value: P.select() }, (v: any) => {
                  return (
                    <NumberInput
                      key={v.name}
                      label={v.name}
                      min={Number(v.min)}
                      max={Number(v.max)}
                      value={Number(v.value)}
                      onChange={(e) => setSetting(v.name, e, Number(v.default))}
                    />
                  );
                })
                .with({ type: "combo", value: P.select() }, (v: any) => {
                  return (
                    <Select
                      key={v.name}
                      label={v.name}
                      data={v.var}
                      value={v.value}
                      onChange={(e) => setSetting(v.name, e, v.default)}
                    />
                  );
                })
                .with({ type: "string", value: P.select() }, (v: any) => {
                  if (v.name.toLowerCase() === "syzygypath") {
                    return (
                      <Group key={v.name} align="end" wrap="nowrap">
                        <TextInput
                          flex={1}
                          label={v.name}
                          placeholder={`/path/to/tb${syzygyPathSeparator}/path/to/tb2`}
                          value={v.value || ""}
                          onChange={(e) => setSetting(v.name, e.currentTarget.value, v.default)}
                        />
                        <Button
                          variant="default"
                          leftSection={<IconFolder size="1rem" />}
                          onClick={async () => {
                            const selected = await open({
                              multiple: true,
                              directory: true,
                            });
                            if (!selected) return;

                            const directories = Array.isArray(selected) ? selected : [selected];
                            setSetting(v.name, directories.join(syzygyPathSeparator), v.default);
                          }}
                        >
                          {t("Common.Open")}
                        </Button>
                      </Group>
                    );
                  }
                  if (v.name.toLowerCase().includes("file")) {
                    const file = v.value ? new File([v.value], v.value) : null;
                    return (
                      <FileInput
                        key={v.name}
                        clearable
                        label={v.name}
                        value={file}
                        onClick={async () => {
                          const selected = await open({
                            multiple: false,
                          });
                          if (!selected) return;
                          setSetting(v.name, selected as string, v.default);
                        }}
                        onChange={(e) => {
                          if (e === null) {
                            setSetting(v.name, null, v.default);
                          }
                        }}
                      />
                    );
                  }
                  return (
                    <TextInput
                      key={v.name}
                      label={v.name}
                      value={v.value || ""}
                      onChange={(e) => setSetting(v.name, e.currentTarget.value, v.default)}
                    />
                  );
                })
                .otherwise(() => null);
            })}
        </SimpleGrid>
        <SimpleGrid cols={2} className="engine-uci-grid engine-uci-checks">
          {completeOptions
            .filter((option) => option.type === "check")
            .map((o) => {
              return (
                <Checkbox
                  key={o.value.name}
                  label={o.value.name}
                  checked={!!o.value.value}
                  disabled={o.value.name === "UCI_Chess960"}
                  onChange={(e) =>
                    setSetting(o.value.name, e.currentTarget.checked, o.value.default as boolean)
                  }
                />
              );
            })}
        </SimpleGrid>

        <Group justify="end" className="engine-settings-actions">
          <Button variant="default" onClick={() => toggleJSONModal(true)}>
            {t("Engines.Settings.EditJSON")}
          </Button>
          <Button
            variant="default"
            onClick={() =>
              setEngine({
                ...engine,
                settings: options?.options
                  .filter((option) => requiredEngineSettings.includes(option.value.name))
                  .filter((option) => option.type !== "button")
                  .map((option) => ({
                    name: option.value.name,
                    value: option.value.default as string | number | boolean | null,
                  })),
              })
            }
          >
            {t("Engines.Settings.Reset")}
          </Button>
          <Button
            leftSection={<IconCopy size="1rem" />}
            variant="default"
            onClick={() => {
              const duplicatedEngine: LocalEngine = {
                ...engine,
                id: crypto.randomUUID(),
                name: `${engine.name} (Copy)`,
                settings: engine.settings?.map((setting) => ({ ...setting })),
              };
              setEngines(async (prev) => {
                const copy = [...(await prev)];
                copy.splice(selected + 1, 0, duplicatedEngine);
                return copy;
              });
              setSelected(selected + 1);
            }}
          >
            {t("Common.Duplicate")}
          </Button>
          <Button color="red" onClick={() => toggleDeleteModal()}>
            {t("Common.Remove")}
          </Button>
        </Group>
        <ConfirmModal
          title={t("Engines.Remove.Title")}
          description={t("Engines.Remove.Message")}
          opened={deleteModal}
          onClose={toggleDeleteModal}
          onConfirm={() => {
            setEngines(async (prev) => (await prev).filter((e) => e.id !== engine.id));
            setSelected(null);
            toggleDeleteModal();
          }}
          confirmLabel={t("Common.Remove")}
        />
      </Stack>
      <JSONModal
        key={engine.id}
        opened={jsonModal}
        toggleOpened={toggleJSONModal}
        engine={engine}
        setEngine={(v) =>
          setEngines(async (prev) => {
            const copy = [...(await prev)];
            const hasDuplicateId = copy.some(
              (engine, index) => index !== selected && engine.id === v.id,
            );
            copy[selected] = hasDuplicateId ? { ...v, id: crypto.randomUUID() } : v;
            return copy;
          })
        }
      />
    </ScrollArea>
  );
}

function JSONModal({
  opened,
  toggleOpened,
  engine,
  setEngine,
}: {
  opened: boolean;
  toggleOpened: () => void;
  engine: Engine;
  setEngine: (v: Engine) => void;
}) {
  const { t } = useTranslation();

  const [value, setValue] = useState(JSON.stringify(engine, null, 2));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (opened) {
      setValue(JSON.stringify(engine, null, 2));
      setError(null);
    }
  }, [opened, engine]);

  return (
    <Modal opened={opened} onClose={toggleOpened} title={t("Engines.Settings.EditJSON")} size="xl">
      <JsonInput
        autosize
        value={value}
        onChange={(e) => {
          setValue(e);
          setError(null);
        }}
        error={error}
      />
      <Space h="md" />
      <Button
        onClick={() => {
          const parseRes = engineSchema.safeParse(JSON.parse(value));
          if (parseRes.success) {
            setEngine(parseRes.data);
            setError(null);
            toggleOpened();
          } else {
            setError("Invalid Configuration"); // TODO: show better error message
          }
        }}
      >
        {t("Common.Save")}
      </Button>
    </Modal>
  );
}

function EngineName({ engine }: { engine: Engine }) {
  const { data: fileExists, isLoading } = useSWRImmutable(
    ["file-exists", engine.type === "local" ? engine.path : null],
    async ([, path]) => {
      if (path === null) return false;
      if (engine.type !== "local") return true;
      const res = await commands.fileExists(path);
      return res.status === "ok";
    },
  );

  const hasError = engine.type === "local" && !isLoading && !fileExists;

  return (
    <Group wrap="nowrap">
      {engine.image ? (
        <LocalImage src={engine.image} alt={engine.name} h="2.5rem" fit="contain" flex={0} />
      ) : engine.type !== "local" ? (
        <IconCloud size="2.5rem" />
      ) : (
        <IconCpu size="2.5rem" />
      )}
      <Stack gap={0}>
        <Text fw="bold" lineClamp={1} c={hasError ? "red" : undefined}>
          {engine.name} {hasError ? "(file missing)" : ""}
        </Text>
        <Text size="xs" c="dimmed" style={{ wordWrap: "break-word" }} lineClamp={1}>
          {engine.type === "local" ? engine.path.split(/\/|\\/).slice(-1)[0] : engine.url}
        </Text>
      </Stack>
    </Group>
  );
}

function formatDownloadProgress(
  p: { downloaded: number; total: number | null; percent: number } | null,
): string {
  const mb = (n: number) => (n / (1024 * 1024)).toFixed(1) + " MB";
  if (!p || p.downloaded === 0) return "Starting download…";
  if (p.total) {
    return Math.min(100, p.percent).toFixed(1) + "%  ·  " + mb(p.downloaded) + " / " + mb(p.total);
  }
  return mb(p.downloaded) + " downloaded";
}

function NeuralNetworkWeightsCard({
  engine,
  setSetting,
}: {
  engine: LocalEngine;
  setSetting: (
    name: string,
    value: string | number | boolean | null,
    def: string | number | boolean | null,
  ) => void;
}) {
  const lowerName = engine.name.toLowerCase();
  const lowerPath = engine.path.toLowerCase();
  const isLc0 = lowerName.includes("lc0") || lowerPath.includes("liblc0");
  const isRubi = lowerName.includes("rubichess") || lowerPath.includes("librubichess");
  const isPatricia = lowerName.includes("patricia") || lowerPath.includes("libpatricia");
  const isRodent = lowerName.includes("rodent") || lowerPath.includes("librodent4");

  const optionName = isLc0
    ? "WeightsFile"
    : isRubi
      ? "NNUENetpath"
      : isRodent
        ? "PersonalityFile"
        : "EvalFile";

  const presetUrl = isLc0
    ? LC0_DEFAULT_WEIGHTS_URL
    : isRubi
      ? RUBICHESS_DEFAULT_NNUE_URL
      : isPatricia
        ? PATRICIA_DEFAULT_NNUE_URL
        : isRodent
          ? RODENT4_PERSONALITIES_URL
          : SF19_DEFAULT_NNUE_URL;

  const presetLabel = isLc0
    ? "Fill Lc0 Net URL"
    : isRubi
      ? "Fill RubiChess NNUE URL"
      : isPatricia
        ? "Fill Patricia Net URL"
        : isRodent
          ? "Fill Rodent IV Archive URL"
          : "Fill SF19 NNUE URL";

  const defaultFileName = isLc0
    ? LC0_DEFAULT_WEIGHTS_NAME
    : isRubi
      ? RUBICHESS_DEFAULT_NNUE_NAME
      : isPatricia
        ? PATRICIA_DEFAULT_NNUE_NAME
        : isRodent
          ? "rodent-iv-master.zip"
          : SF19_DEFAULT_NNUE_NAME;

  const currentPath =
    (engine.settings?.find((s) => s.name === optionName)?.value as string | null) ?? "";

  const [weightUrl, setWeightUrl] = useState("");
  const [downloading, setDownloading] = useState(false);
  const [downloadId, setDownloadId] = useState<string | null>(null);
  const [dlProgress, setDlProgress] = useState<{
    downloaded: number;
    total: number | null;
    percent: number;
  } | null>(null);
  const downloadIdRef = useRef<string | null>(null);

  useEffect(() => {
    const unlisten = events.progressEvent.listen(({ payload }) => {
      if (!downloadIdRef.current || payload.id !== downloadIdRef.current) return;
      const downloaded = typeof payload.downloaded === "number" ? payload.downloaded : 0;
      const total = typeof payload.total === "number" && payload.total > 0 ? payload.total : null;
      setDlProgress({ downloaded, total, percent: payload.progress ?? 0 });
    });
    return () => {
      unlisten.then((f) => f());
    };
  }, []);

  async function verifyStockfishWeight(path: string, isZip: boolean) {
    if (isZip || !isAndroidBundledStockfish(engine)) return;
    const size = await commands.getFileSize(path);
    if (size.status !== "ok" || !isStockfishNnueSizeValid(path, size.data)) {
      throw new Error("权重文件不完整或无法读取，请重新下载或导入 NNUE 文件。");
    }
  }

  async function handleDownloadWeight() {
    const trimmed = weightUrl.trim();
    if (!trimmed) return;
    setDownloading(true);
    const id = "weight_" + engine.id + "_" + Date.now();
    downloadIdRef.current = id;
    setDownloadId(id);
    setDlProgress({ downloaded: 0, total: null, percent: 0 });
    try {
      const weightsDir = await getEngineWeightsDir();
      const rawName = deriveFilenameFromUrl(trimmed, defaultFileName);
      const isZip = rawName.toLowerCase().endsWith(".zip");
      const finalName = rawName.toLowerCase().endsWith(".zst")
        ? rawName.slice(0, -4)
        : rawName;
      const targetPath = isZip ? weightsDir : await resolve(weightsDir, finalName);

      const res = await commands.downloadFile(
        id,
        trimmed,
        targetPath,
        null,
        true,
        null,
      );
      if (res.status === "error") {
        throw new Error(res.error);
      }

      await verifyStockfishWeight(targetPath, isZip);

      // Lc0: only save into the local library. Binding it to WeightsFile would change the
      // engine default, and the analysis net is controlled solely by 分析专用权重网.
      if (!isZip && !isLc0) {
        const bindName = finalName.toLowerCase().endsWith(".pb.gz")
          ? "WeightsFile"
          : finalName.toLowerCase().endsWith(".nnue")
            ? isRubi
              ? "NNUENetpath"
              : "EvalFile"
            : optionName;
        setSetting(bindName, targetPath, "");
      }

      notifications.show({
        title: "Resource downloaded",
        message: isZip
          ? `Extracted into ${weightsDir}`
          : isLc0
            ? `已保存到本地权重网库：${targetPath}（分析专用权重网保持不变）`
            : `Saved and bound to ${optionName}: ${targetPath}`,
        color: "green",
      });
      setWeightUrl("");
    } catch (e) {
      notifications.show({
        title: "Download failed",
        message: e instanceof Error ? e.message : String(e),
        color: "red",
      });
    } finally {
      setDownloading(false);
      downloadIdRef.current = null;
      setDownloadId(null);
    }
  }

  async function handleImportLocalWeight() {
    try {
      const selected = await open({
        multiple: false,
        title: isLc0
          ? "Select Lc0 weights (.pb.gz)"
          : isRodent
            ? "Select Rodent IV personality (.txt)"
            : "Select NNUE weights (.nnue)",
      });
      if (typeof selected !== "string") return;
      const weightsDir = await getEngineWeightsDir();
      const destPath = await importLocalFileToDir(selected, weightsDir);
      await verifyStockfishWeight(destPath, false);
      if (isLc0) {
        notifications.show({
          title: "Resource imported",
          message: `已导入本地权重网库：${destPath}（分析专用权重网保持不变）`,
          color: "green",
        });
        return;
      }
      const bindName = destPath.toLowerCase().endsWith(".pb.gz")
        ? "WeightsFile"
        : destPath.toLowerCase().endsWith(".nnue")
          ? isRubi
            ? "NNUENetpath"
            : "EvalFile"
          : optionName;
      setSetting(bindName, destPath, "");
      notifications.show({
        title: "Resource imported",
        message: `Bound ${bindName} to ${destPath}`,
        color: "green",
      });
    } catch (e) {
      notifications.show({
        title: "权重导入失败",
        message: e instanceof Error ? e.message : String(e),
        color: "red",
      });
    }
  }

  return (
    <Paper withBorder p="xs" radius="sm" className="engine-weights-card">
      <Stack gap="xs">
        <Group justify="space-between" wrap="wrap" gap="xs">
          <Text size="xs" fw={600}>
            {isPatricia ? (
              <>
                NNUE:{" "}
                <Text span c="teal" fw={400}>
                  Embedded (fingolfin / finarfin / feanor — ready out of the box)
                </Text>
              </>
            ) : (
              <>
                {isLc0 ? "对局默认权重网 (Play)" : optionName}:{" "}
                <Text span c={currentPath || isRodent ? "teal" : "dimmed"} fw={400}>
                  {currentPath
                    ? isLc0
                      ? baseName(currentPath)
                      : currentPath
                    : isRodent
                      ? "39 personalities pre-installed (default.txt)"
                      : "(Not set)"}
                </Text>
              </>
            )}
          </Text>
          {!isLc0 && (
            <Button
              size="compact-xs"
              variant="subtle"
              onClick={() => setWeightUrl(presetUrl)}
            >
              {presetLabel}
            </Button>
          )}
        </Group>
        {isStockfishMissingNnue(engine) && (
          <Text size="xs" c="orange" data-testid="sf-nnue-weights-hint">
            Stockfish 19 尚未安装 NNUE 权重网。点击「Fill SF19 NNUE URL」填入官方链接，再点击 Download；也可以点击 Local 导入本地文件。下载或导入后会自动绑定 EvalFile。
          </Text>
        )}
        {isLc0 && <Lc0AnalysisWeightsSelect />}
        {isLc0 && (
          <Lc0WeightsSwitcher
            libraryOnly
            currentPath={currentPath}
            busy={downloading}
            onSelect={() => {}}
            onDownloadStart={(id) => {
              downloadIdRef.current = id;
              setDownloadId(id);
              setDlProgress({ downloaded: 0, total: null, percent: 0 });
              setDownloading(true);
            }}
            onDownloadEnd={() => {
              setDownloading(false);
              downloadIdRef.current = null;
              setDownloadId(null);
            }}
          />
        )}
        <Group gap="xs" wrap="nowrap">
          <TextInput
            size="xs"
            flex={1}
            placeholder={presetUrl}
            value={weightUrl}
            onChange={(e) => setWeightUrl(e.currentTarget.value)}
          />
          <Button
            size="xs"
            loading={downloading}
            disabled={!weightUrl.trim()}
            leftSection={<IconDownload size="0.9rem" />}
            onClick={() => void handleDownloadWeight()}
          >
            Download
          </Button>
          <Button
            size="xs"
            variant="default"
            leftSection={<IconFileImport size="0.9rem" />}
            onClick={() => void handleImportLocalWeight()}
          >
            Local
          </Button>
        </Group>
        {downloading && downloadId && (
          <Stack gap={2} className="engine-weight-download-progress">
            <Progress
              size="md"
              radius="xl"
              striped
              animated
              value={dlProgress?.total ? Math.min(100, dlProgress.percent) : 100}
              aria-label="Download progress"
            />
            <Text size="xs" c="dimmed" ta="right">
              {formatDownloadProgress(dlProgress)}
            </Text>
          </Stack>
        )}
      </Stack>
    </Paper>
  );
}
