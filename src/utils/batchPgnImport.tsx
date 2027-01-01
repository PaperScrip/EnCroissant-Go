import { appDataDir, resolve } from "@tauri-apps/api/path";
import { remove } from "@tauri-apps/plugin-fs";
import { commands } from "@/bindings";
import { notifications } from "@mantine/notifications";
import { open, type OpenDialogOptions } from "@tauri-apps/plugin-dialog";
import { friendlyFileName } from "@/utils/androidFileName";
import { importLocalFileToDir } from "@/utils/bundledEngines";
import { getOpeningBooksDir } from "@/utils/directories";

export type BatchImportResult = {
  succeeded: string[];
  failed: string[];
};

let sequence = 0;
let queue: Promise<unknown> = Promise.resolve();

export function normalizePickedFiles(picked: string | string[] | null | undefined): string[] {
  if (!picked) return [];
  return (Array.isArray(picked) ? picked : [picked]).filter(
    (p): p is string => typeof p === "string" && p.length > 0,
  );
}

export function isPickerCancelled(e: unknown): boolean {
  const message = e instanceof Error ? e.message : String(e);
  return message.toLowerCase().includes("file picker cancelled");
}

export async function pickMultiplePgn(options: Omit<OpenDialogOptions, "multiple" | "directory"> = {}): Promise<string[]> {
  try {
    const picked = await open({ ...options, multiple: true, directory: false });
    return normalizePickedFiles(picked);
  } catch (e) {
    if (isPickerCancelled(e)) return [];
    throw e;
  }
}

/** Runs imports strictly one at a time, continuing after individual failures. */
export async function runBatchImport(
  files: string[],
  importOne: (source: string) => Promise<string>,
): Promise<BatchImportResult> {
  const previous = queue;
  let release!: () => void;
  queue = new Promise<void>((r) => {
    release = r;
  });
  await previous;
  const id = "batch-pgn-import-" + ++sequence;
  const result: BatchImportResult = { succeeded: [], failed: [] };
  try {
    for (let i = 0; i < files.length; i++) {
      const progress = {
        id,
        title: "导入中 " + (i + 1) + "/" + files.length,
        message: friendlyFileName(files[i]),
        loading: true,
        autoClose: false as const,
        withCloseButton: false,
      };
      if (i === 0) notifications.show(progress);
      else notifications.update(progress);
      try {
        result.succeeded.push(await importOne(files[i]));
      } catch {
        result.failed.push(friendlyFileName(files[i]));
      }
    }
    const failed = result.failed.length;
    const summary = {
      id,
      title: "导入完成：成功 " + result.succeeded.length + " 个，失败 " + failed + " 个",
      message: failed ? (
        <div data-testid="batch-import-summary" style={{ maxHeight: 160, overflowY: "auto", overflowWrap: "anywhere" }}>
          <div>失败文件：</div>
          <ul style={{ margin: "4px 0 0", paddingLeft: 20 }}>
            {result.failed.map((name, i) => (
              <li key={i}>{name}</li>
            ))}
          </ul>
        </div>
      ) : (
        <div data-testid="batch-import-summary">
          {files.length === 1 ? "已保存到 " + result.succeeded[0] : "所有文件均已导入。"}
        </div>
      ),
      color: failed ? (result.succeeded.length ? "orange" : "red") : "green",
      loading: false,
      autoClose: failed ? (8000 as const) : (4500 as const),
      withCloseButton: true,
    };
    if (files.length) notifications.update(summary);
  } finally {
    release();
  }
  return result;
}

export function importFilesBatch(files: string[], documentDir: string | (() => Promise<string>)) {
  return runBatchImport(files, async (source) => {
    const isBook = /\.(bin|epd)$/i.test(friendlyFileName(source));
    const targetDir = isBook
      ? await getOpeningBooksDir()
      : typeof documentDir === "string"
        ? documentDir
        : await documentDir();
    return importLocalFileToDir(source, targetDir);
  });
}

export async function stageAndConvertPgn(
  files: string[],
  dbPath: string,
  title: string,
  description: string | null,
): Promise<BatchImportResult> {
  return runBatchImport(files, async (source) => {
    const dir = await resolve(await appDataDir(), "database-import-staging");
    const staged = await importLocalFileToDir(source, dir);
    try {
      const res = await commands.convertPgn([staged], dbPath, null, title, description);
      if (res.status === "error") throw new Error(String(res.error));
      return staged;
    } finally {
      await remove(staged).catch(() => {});
    }
  });
}
