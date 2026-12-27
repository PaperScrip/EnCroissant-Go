import { Channel, invoke } from "@tauri-apps/api/core";
import { parseUci } from "chessops";
import { atom } from "jotai";
import type { TreeStore } from "@/state/store/tree";
import { getPGN } from "@/utils/chess";
import { getDatabasesDir } from "@/utils/directories";
import type { GameHeaders, TreeNode } from "@/utils/treeReducer";
import { resolve } from "@tauri-apps/api/path";
import { commands } from "@/bindings";

export type WatchStatus =
  | "connecting"
  | "live"
  | "reconnecting"
  | "finished"
  | "notfound"
  | "error";

export interface WatchUiState {
  gameId: string;
  paused: boolean;
  status: WatchStatus;
  result: string | null;
  saved: "saved" | "exists" | "failed" | null;
  plies: number;
}

export const watchStatesAtom = atom<Record<string, WatchUiState>>({});

const STORAGE_KEY = "ec-lichess-watch-tabs";

type WatchTabInfo = { gameId: string; orientation?: "white" | "black" };

function readWatchTabs(): Record<string, WatchTabInfo> {
  try {
    return JSON.parse(sessionStorage.getItem(STORAGE_KEY) || "{}");
  } catch {
    return {};
  }
}

export function getWatchTab(tabId: string | undefined | null): WatchTabInfo | null {
  if (!tabId) return null;
  return readWatchTabs()[tabId] ?? null;
}

export function registerWatchTab(tabId: string, info: WatchTabInfo) {
  const all = readWatchTabs();
  all[tabId] = info;
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(all));
}

export type LinkParse =
  | { ok: true; gameId: string; orientation?: "white" | "black" }
  | { ok: false };

/** Accepts lichess game links (with /white, /black, query, fragment) or a bare game id. */
export function parseLichessGameLink(raw: string): LinkParse {
  let s = raw.trim();
  if (!s) return { ok: false };
  if (/^[a-zA-Z0-9]{8}([a-zA-Z0-9]{4})?$/.test(s)) {
    return { ok: true, gameId: s.slice(0, 8) };
  }
  if (!/^https?:\/\//i.test(s)) s = "https://" + s;
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    return { ok: false };
  }
  const host = url.hostname.toLowerCase();
  if (host !== "lichess.org" && host !== "www.lichess.org") return { ok: false };
  const parts = url.pathname.split("/").filter(Boolean);
  let idx = 0;
  if (parts[0] === "game" || parts[0] === "embed") idx = 1;
  const id = parts[idx] ?? "";
  if (!/^[a-zA-Z0-9]{8}([a-zA-Z0-9]{4})?$/.test(id)) return { ok: false };
  const rest = parts.slice(idx + 1);
  let orientation: "white" | "black" | undefined;
  if (rest.length > 0) {
    if (rest.length === 1 && (rest[0] === "white" || rest[0] === "black")) {
      orientation = rest[0];
    } else if (!(rest.length === 1 && rest[0] === "analysis")) {
      // e.g. /gameId/black/analysis is fine
      if (
        !(rest.length === 2 && (rest[0] === "white" || rest[0] === "black") && rest[1] === "analysis")
      ) {
        return { ok: false };
      }
      orientation = rest[0] as "white" | "black";
    }
  }
  if (id.length === 12 && !orientation) {
    // Player game ids: the colour is not encoded, keep default orientation.
  }
  return { ok: true, gameId: id.slice(0, 8), orientation };
}

export type ProbeResult = "ok" | "notfound" | "network";

/** Checks that the game exists before opening the spectator tab. */
export async function probeLichessGame(gameId: string): Promise<ProbeResult> {
  try {
    const res = await commands.httpGet(`https://lichess.org/game/export/${gameId}`, [
      ["Accept", "application/x-chess-pgn"],
    ]);
    if (res.status === "error") return "network";
    if (res.data.status === 404) return "notfound";
    if (res.data.ok) return "ok";
    if (res.data.status >= 500 || res.data.status === 429) return "network";
    return "notfound";
  } catch {
    return "network";
  }
}

type WatchEvent =
  | { kind: "open"; status: number }
  | { kind: "line"; line: string }
  | { kind: "end" }
  | { kind: "error"; message: string }
  | { kind: "stopped" };

interface Player {
  user?: { name?: string; title?: string };
  name?: string;
  aiLevel?: number;
  rating?: number;
}

function playerName(p: Player | undefined): string {
  if (!p) return "?";
  if (p.user?.name) return (p.user.title ? p.user.title + " " : "") + p.user.name;
  if (p.name) return p.name;
  if (p.aiLevel) return "Stockfish level " + p.aiLevel;
  return "Anonymous";
}

function samePos(a: number[], b: number[]) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function mainLineEnd(root: TreeNode): number[] {
  const path: number[] = [];
  let node = root;
  while (node.children.length > 0) {
    path.push(0);
    node = node.children[0];
  }
  return path;
}

const LOCAL_DB = "local_games.duckdb";

export class WatchSession {
  readonly tabId: string;
  readonly gameId: string;
  private store: TreeStore;
  private update: (patch: Partial<WatchUiState>) => void;
  private setTabName: (name: string) => void;
  private orientation?: "white" | "black";
  private stopped = false;
  private sessionSeq = 0;
  private currentSession: string | null = null;
  private applied = 0; // plies applied to the tree
  private replayPly = 0; // ply index within the current connection
  private paused = false;
  private finished = false;
  private savedDone = false;
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribe: (() => void) | null = null;
  private headersSet = false;
  private programmatic = false;

  constructor(opts: {
    tabId: string;
    gameId: string;
    orientation?: "white" | "black";
    store: TreeStore;
    update: (patch: Partial<WatchUiState>) => void;
    setTabName: (name: string) => void;
  }) {
    this.tabId = opts.tabId;
    this.gameId = opts.gameId;
    this.orientation = opts.orientation;
    this.store = opts.store;
    this.update = opts.update;
    this.setTabName = opts.setTabName;
  }

  start() {
    // Count moves already in the tree (e.g. after leaving and returning to the tab).
    this.applied = mainLineEnd(this.store.getState().root).length;
    if (this.orientation) {
      const h = this.store.getState().headers;
      if (h.orientation !== this.orientation) {
        this.store.getState().setHeaders({ ...h, orientation: this.orientation });
      }
    }
    this.unsubscribe = this.store.subscribe((state) => {
      if (this.programmatic || this.paused) return;
      if (!samePos(state.position, mainLineEnd(state.root))) {
        this.paused = true;
        this.update({ paused: true });
      }
    });
    void this.connect();
  }

  stop() {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.unsubscribe?.();
    if (this.currentSession) {
      void invoke("lichess_watch_stop", { session: this.currentSession }).catch(() => {});
    }
  }

  setPaused(paused: boolean) {
    this.paused = paused;
    this.update({ paused });
    if (!paused) {
      this.programmatic = true;
      this.store.getState().goToEnd();
      this.programmatic = false;
    }
  }

  togglePause() {
    this.setPaused(!this.paused);
  }

  private async connect() {
    if (this.stopped || this.finished) return;
    const session = `watch-${this.tabId}-${++this.sessionSeq}`;
    this.currentSession = session;
    this.replayPly = 0;
    let opened = false;
    let sawFinal = false;
    let notFound = false;
    let failed = false;
    const channel = new Channel<WatchEvent>();
    channel.onmessage = (ev) => {
      if (this.stopped || session !== this.currentSession) return;
      switch (ev.kind) {
        case "open":
          if (ev.status === 404) notFound = true;
          else if (ev.status >= 200 && ev.status < 300) {
            opened = true;
            this.retry = 0;
            this.update({ status: "live" });
          } else failed = true;
          break;
        case "line":
          if (this.handleLine(ev.line)) sawFinal = true;
          break;
        case "error":
          failed = true;
          break;
        default:
          break;
      }
    };
    try {
      await invoke("lichess_watch_stream", { session, gameId: this.gameId, onEvent: channel });
    } catch {
      failed = true;
    }
    if (this.stopped || session !== this.currentSession) return;
    this.currentSession = null;
    if (notFound) {
      this.update({ status: "notfound" });
      return;
    }
    if (sawFinal) {
      this.finished = true;
      return;
    }
    void opened;
    void failed;
    this.scheduleReconnect();
  }

  private scheduleReconnect() {
    if (this.stopped || this.finished) return;
    this.update({ status: "reconnecting" });
    const delay = Math.min(1000 * 2 ** this.retry, 10000);
    this.retry++;
    this.retryTimer = setTimeout(() => void this.connect(), delay);
  }

  /** Returns true if this line is the final game description. */
  private handleLine(line: string): boolean {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line);
    } catch {
      return false;
    }
    if (msg.players && !msg.status) {
      this.applyDescription(msg);
      return false;
    }
    if (msg.status) {
      this.applyDescription(msg);
      const status = msg.status as { id?: number; name?: string };
      const name = status?.name ?? "";
      if (name === "started" || name === "created") return false;
      this.onFinished(msg);
      return true;
    }
    if (typeof msg.fen === "string") {
      this.applyPosition(msg as { fen: string; lm?: string; wc?: number; bc?: number });
    }
    return false;
  }

  private applyDescription(msg: Record<string, unknown>) {
    const players = msg.players as { white?: Player; black?: Player } | undefined;
    if (!players) return;
    const white = playerName(players.white);
    const black = playerName(players.black);
    const state = this.store.getState();
    const h = state.headers;
    const variant = (msg.variant as { name?: string } | undefined)?.name;
    const next: GameHeaders = {
      ...h,
      white,
      black,
      white_elo: players.white?.rating ?? null,
      black_elo: players.black?.rating ?? null,
      site: `https://lichess.org/${this.gameId}`,
      event:
        h.event && h.event !== "?"
          ? h.event
          : `${msg.rated ? "Rated" : "Casual"} ${(msg.speed as string) ?? ""} game`.replace(/\s+/g, " "),
      other: { ...(h.other ?? {}), ...(variant ? { Variant: variant } : {}) },
    };
    if (typeof msg.createdAt === "number" && !this.headersSet) {
      const d = new Date(msg.createdAt);
      next.date = d.toISOString().slice(0, 10).replace(/-/g, ".");
    }
    this.headersSet = true;
    state.setHeaders(next);
    this.setTabName(`观战 ${white} vs ${black}`);
  }

  private applyPosition(msg: { fen: string; lm?: string; wc?: number; bc?: number }) {
    const store = this.store;
    if (!msg.lm) {
      // Starting position of the game (first line of positions on every connection).
      this.replayPly = 0;
      if (this.applied === 0 && store.getState().root.fen.split(" ")[0] !== msg.fen.split(" ")[0]) {
        store.getState().setFen(msg.fen);
      }
      return;
    }
    this.replayPly++;
    if (this.replayPly <= this.applied) {
      // Already applied earlier (replay after reconnect or returning to the tab).
      return;
    }
    const move = parseUci(msg.lm);
    if (!move) return;
    const before = store.getState();
    const prevPos = [...before.position];
    const wasAtEnd = samePos(prevPos, mainLineEnd(before.root));
    const endNode = before.getNode(mainLineEnd(before.root));
    const moverIsWhite = endNode ? endNode.fen.split(" ")[1] === "w" : true;
    const clockSec = moverIsWhite ? msg.wc : msg.bc;
    this.programmatic = true;
    store.getState().appendMove({
      payload: move,
      clock: clockSec !== undefined ? Math.round(clockSec * 1000) : undefined,
    });
    this.applied++;
    if (this.paused || !wasAtEnd) {
      // Keep the user's view where it was while paused / browsing.
      store.setState({ position: prevPos });
    } else {
      store.getState().goToEnd();
    }
    this.programmatic = false;
    this.update({ plies: this.applied });
  }

  private onFinished(msg: Record<string, unknown>) {
    const winner = msg.winner as string | undefined;
    const status = (msg.status as { name?: string } | undefined)?.name ?? "";
    let outcome: "1-0" | "0-1" | "1/2-1/2" | "*" = "*";
    if (winner === "white") outcome = "1-0";
    else if (winner === "black") outcome = "0-1";
    else if (status !== "aborted" && status !== "noStart") outcome = "1/2-1/2";
    const store = this.store;
    store.getState().setResult(outcome);
    const statusText: Record<string, string> = {
      mate: "将杀",
      resign: "认输",
      stalemate: "逼和",
      timeout: "超时",
      outoftime: "超时",
      draw: "和棋",
      aborted: "对局中止",
      noStart: "未开始",
      cheat: "违规",
      variantEnd: "变体结束",
    };
    const label =
      outcome === "1-0" ? "白胜 1-0" : outcome === "0-1" ? "黑胜 0-1" : outcome === "1/2-1/2" ? "和棋 1/2-1/2" : "无结果";
    this.update({
      status: "finished",
      result: `对局结束：${label}${statusText[status] ? "（" + statusText[status] + "）" : ""}`,
    });
    if (!this.paused) {
      this.programmatic = true;
      store.getState().goToEnd();
      this.programmatic = false;
    }
    void this.saveToLocalDb(outcome);
  }

  private async saveToLocalDb(outcome: string) {
    if (this.savedDone) return;
    this.savedDone = true;
    try {
      const { root, headers } = this.store.getState();
      const site = `https://lichess.org/${this.gameId}`;
      const dbDir = await getDatabasesDir();
      const dbPath = await resolve(dbDir, LOCAL_DB);
      const has = await invoke<boolean>("local_db_has_site", { dbPath, site }).catch(() => false);
      if (has) {
        this.update({ saved: "exists" });
        return;
      }
      const pgn = getPGN(root, {
        headers: { ...headers, site, result: outcome as GameHeaders["result"] },
        glyphs: true,
        comments: true,
        variations: true,
        extraMarkups: false,
      });
      const res = await commands.appendPgnToDb(
        dbPath,
        pgn,
        "本地对局库",
        "EnCroissant-Go 对局模式与斗蛐蛐自动保存的对局",
      );
      if (res.status === "error") {
        this.savedDone = false;
        this.update({ saved: "failed" });
      } else {
        this.update({ saved: "saved" });
      }
    } catch (e) {
      console.error("watch save failed", e);
      this.savedDone = false;
      this.update({ saved: "failed" });
    }
  }
}

const sessions = new Map<string, WatchSession>();

export function getWatchSession(tabId: string) {
  return sessions.get(tabId);
}
export function setWatchSession(tabId: string, s: WatchSession | null) {
  if (s) sessions.set(tabId, s);
  else sessions.delete(tabId);
}
