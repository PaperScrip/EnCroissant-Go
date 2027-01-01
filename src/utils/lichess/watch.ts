import { Channel, invoke } from "@tauri-apps/api/core";
import { makeUci, parseUci } from "chessops";
import { makeFen } from "chessops/fen";
import { makeSan, parseSan } from "chessops/san";
import { produce } from "immer";
import { atom } from "jotai";
import type { TreeStore } from "@/state/store/tree";
import { getPGN } from "@/utils/chess";
import { getDatabasesDir } from "@/utils/directories";
import { createNode, getNodeAtPath, type GameHeaders, type TreeNode } from "@/utils/treeReducer";
import { positionFromFen } from "@/utils/chessops";
import { playSound } from "@/utils/sound";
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
  liveSans?: string[];
  whiteClockSec?: number;
  blackClockSec?: number;
}

export const watchStatesAtom = atom<Record<string, WatchUiState>>({});

const STORAGE_KEY = "ec-lichess-watch-tabs";

export interface WatchTabInfo {
  gameId: string;
  orientation?: "white" | "black";
  kind?: "game" | "broadcast" | "chesscom";
  chessComType?: "live" | "daily";
  followedUsername?: string;
  broadcastRoundId?: string;
  broadcastGameId?: string;
  whiteName?: string;
  blackName?: string;
  eventName?: string;
}

export type ParsedWatchInput =
  | { kind: "game"; gameId: string; orientation?: "white" | "black" }
  | { kind: "player"; username: string };

export function parseLichessWatchInput(raw: string): ParsedWatchInput | null {
  const s = raw.trim();
  if (!s) return null;
  const profileMatch = s.match(/^(?:https?:\/\/)?(?:www\.)?lichess\.org\/@\/([A-Za-z0-9_-]{2,40})(?:[/?#].*)?$/i);
  if (profileMatch) {
    return { kind: "player", username: profileMatch[1] };
  }
  if (/lichess\.org\//i.test(s)) {
    const parsed = parseLichessGameLink(s);
    if (parsed.ok) {
      return { kind: "game", gameId: parsed.gameId, orientation: parsed.orientation };
    }
    return null;
  }
  if (/^[A-Za-z0-9_-]{2,40}$/.test(s)) {
    return { kind: "player", username: s };
  }
  return null;
}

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

const LOCAL_DB = "local_games.duckdb";

const LINE_KEY = "ec-lichess-watch-lines";

type StoredLine = { sans: string[]; finished: boolean };

function readLines(): Record<string, StoredLine> {
  try {
    return JSON.parse(sessionStorage.getItem(LINE_KEY) || "{}");
  } catch {
    return {};
  }
}

function readLine(tabId: string): StoredLine | null {
  return readLines()[tabId] ?? null;
}

function writeLine(tabId: string, line: StoredLine) {
  try {
    const all = readLines();
    all[tabId] = line;
    sessionStorage.setItem(LINE_KEY, JSON.stringify(all));
  } catch {
    // ignore storage failures
  }
}

/**
 * Path of the live game's position after the given live moves. The live line is
 * followed by SAN, not by children[0], so moves the spectator played themselves
 * never change where the live game is, even while such a move is (temporarily)
 * the only continuation of the latest live position.
 */
export function liveLinePath(root: TreeNode, sans: string[]): number[] {
  const path: number[] = [];
  let node = root;
  for (const san of sans) {
    const i = node.children.findIndex((c) => c.san === san);
    if (i < 0) break;
    path.push(i);
    node = node.children[i];
  }
  return path;
}

/** Live-line SANs recorded for a spectator tab (null if the tab has no record). */
export function getWatchLiveSans(tabId: string | undefined | null): string[] | null {
  if (!tabId) return null;
  const l = readLine(tabId);
  return l ? l.sans : null;
}

function isPrefixPath(a: number[], b: number[]) {
  return a.length <= b.length && a.every((v, i) => v === b[i]);
}

function samePath(a: number[], b: number[]) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export class WatchSession {
  readonly tabId: string;
  readonly gameId: string;
  private store: TreeStore;
  private update: (patch: Partial<WatchUiState>) => void;
  private setTabName: (name: string) => void;
  private orientation?: "white" | "black";
  private followedUsername?: string;
  private orientationAutoSet = false;
  private kind: "game" | "broadcast";
  private broadcastRoundId?: string;
  private broadcastGameId?: string;
  private whiteHint?: string;
  private blackHint?: string;
  private eventHint?: string;
  private onInitialMoves?: (initialFen: string, uciMoves: string[]) => void;
  private initialMovesTimer: ReturnType<typeof setTimeout> | null = null;
  private initialMovesFired = false;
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
  /** SANs of the moves actually played in the spectated game (the main line). */
  private liveSans: string[] = [];

  constructor(opts: {
    tabId: string;
    gameId: string;
    orientation?: "white" | "black";
    followedUsername?: string;
    kind?: "game" | "broadcast";
    broadcastRoundId?: string;
    broadcastGameId?: string;
    whiteName?: string;
    blackName?: string;
    eventName?: string;
    onInitialMoves?: (initialFen: string, uciMoves: string[]) => void;
    store: TreeStore;
    update: (patch: Partial<WatchUiState>) => void;
    setTabName: (name: string) => void;
  }) {
    this.tabId = opts.tabId;
    this.gameId = opts.gameId;
    this.orientation = opts.orientation;
    this.followedUsername = opts.followedUsername;
    this.kind = opts.kind ?? "game";
    this.broadcastRoundId = opts.broadcastRoundId;
    this.broadcastGameId = opts.broadcastGameId;
    this.whiteHint = opts.whiteName;
    this.blackHint = opts.blackName;
    this.eventHint = opts.eventName;
    this.onInitialMoves = opts.onInitialMoves;
    this.store = opts.store;
    this.update = opts.update;
    this.setTabName = opts.setTabName;
  }

  private persistLine() {
    writeLine(this.tabId, { sans: this.liveSans, finished: this.finished });
  }

  private liveEnd(root: TreeNode = this.store.getState().root): number[] {
    return liveLinePath(root, this.liveSans);
  }

  start() {
    // Restore the live line recorded earlier (e.g. after leaving and returning to the tab).
    const root = this.store.getState().root;
    const stored = readLine(this.tabId);
    if (stored) {
      this.liveSans = [...stored.sans];
      if (stored.finished) this.finished = true;
    } else {
      // No record: fall back to the main line (tabs opened before this record existed).
      const sans: string[] = [];
      let node = root;
      while (node.children.length > 0) {
        node = node.children[0];
        if (node.san) sans.push(node.san);
      }
      this.liveSans = sans;
    }
    // Drop recorded moves that are no longer in the tree.
    const present = this.liveEnd(root).length;
    if (present < this.liveSans.length) this.liveSans = this.liveSans.slice(0, present);
    this.applied = this.liveSans.length;
    this.persistLine();
    if (this.applied > 0 && !this.initialMovesFired) {
      this.scheduleInitialMovesReport();
    }
    if (this.orientation) {
      const h = this.store.getState().headers;
      if (h.orientation !== this.orientation) {
        this.store.getState().setHeaders({ ...h, orientation: this.orientation });
      }
    }
    this.update({ plies: this.applied, liveSans: [...this.liveSans] });
    this.unsubscribe = this.store.subscribe((state) => {
      if (this.programmatic || this.paused) return;
      const end = this.liveEnd(state.root);
      // Browsing an earlier position of the live game pauses following.
      // Exploring a side variation (a move the spectator played) does not pause:
      // the next live move brings the board back to the latest live position.
      if (!samePath(state.position, end) && isPrefixPath(state.position, end)) {
        this.paused = true;
        this.update({ paused: true });
      }
    });
    void this.connect();
  }

  isPaused() {
    return this.paused;
  }

  private scheduleInitialMovesReport() {
    if (this.initialMovesFired || !this.onInitialMoves) return;
    if (this.initialMovesTimer) clearTimeout(this.initialMovesTimer);
    this.initialMovesTimer = setTimeout(() => {
      this.initialMovesTimer = null;
      if (this.stopped || this.initialMovesFired || !this.onInitialMoves) return;
      if (this.liveSans.length === 0) return;
      const root = this.store.getState().root;
      const uciMoves: string[] = [];
      let cur = root;
      for (const san of this.liveSans) {
        const child = cur.children.find((c) => c.san === san);
        if (!child || !child.move) break;
        uciMoves.push(makeUci(child.move));
        cur = child;
      }
      if (uciMoves.length > 0) {
        this.initialMovesFired = true;
        this.onInitialMoves(root.fen, uciMoves);
      }
    }, 450);
  }

  stop() {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.initialMovesTimer) clearTimeout(this.initialMovesTimer);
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
      this.store.setState({ position: this.liveEnd() });
      this.programmatic = false;
    }
  }

  togglePause() {
    this.setPaused(!this.paused);
  }

  private async connectBroadcast() {
    if (this.stopped || this.finished || !this.broadcastRoundId) return;
    const session = `watch-bc-${this.tabId}-${++this.sessionSeq}`;
    this.currentSession = session;
    let notFound = false;
    let sawFinal = false;
    let pgnBuf: string[] = [];

    const flushPgnBlock = () => {
      const text = pgnBuf.join("\n").trim();
      pgnBuf = [];
      if (!text) return;
      const headers: Record<string, string> = {};
      const headerRe = /^\[(\w+)\s+"([^"]*)"\]\s*$/gm;
      let m: RegExpExecArray | null;
      while ((m = headerRe.exec(text)) !== null) {
        headers[m[1]] = m[2];
      }
      const white = headers.White ?? "";
      const black = headers.Black ?? "";
      const gameUrl = headers.GameURL ?? headers.Site ?? "";
      const matchesId =
        Boolean(this.broadcastGameId) &&
        (gameUrl.includes(this.broadcastGameId!) || (headers.LichessURL ?? "").includes(this.broadcastGameId!));
      const matchesNames =
        Boolean(this.whiteHint && this.blackHint) &&
        white.toLowerCase() === this.whiteHint!.toLowerCase() &&
        black.toLowerCase() === this.blackHint!.toLowerCase();
      if (!matchesId && !matchesNames) return;

      // Update board headers
      const state = this.store.getState();
      const h = state.headers;
      state.setHeaders({
        ...h,
        white: white || this.whiteHint || h.white,
        black: black || this.blackHint || h.black,
        white_elo: headers.WhiteElo ? Number(headers.WhiteElo) || null : h.white_elo,
        black_elo: headers.BlackElo ? Number(headers.BlackElo) || null : h.black_elo,
        event: headers.Event || this.eventHint || h.event,
        round: headers.Round || h.round,
      date: headers.Date || headers.UTCDate || h.date,
        site: gameUrl || `https://lichess.org/broadcast/-/-/${this.broadcastRoundId}`,
      });
      this.setTabName(`转播 ${white || this.whiteHint || "?"} vs ${black || this.blackHint || "?"}`);

      // Extract SAN tokens along with optional [%clk H:MM:SS] comments before stripping other comments
      const bodyOnly = text
        .replace(/^\[[^\]]*\]\s*$/gm, " ")
        .replace(/\([^)]*\)/g, " ");
      const clkRe = /\[%clk\s+(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)\]/i;
      const rawItems: { san: string; clkSec?: number }[] = [];
      const tokenOrCommentRe = /\{[^}]*\}|[^\s{}]+/g;
      let tm: RegExpExecArray | null;
      while ((tm = tokenOrCommentRe.exec(bodyOnly)) !== null) {
        const part = tm[0];
        if (part.startsWith("{")) {
          const cm = clkRe.exec(part);
          if (cm && rawItems.length > 0) {
            const hrs = cm[1] ? Number.parseInt(cm[1], 10) : 0;
            const mins = Number.parseInt(cm[2], 10);
            const secs = Number.parseFloat(cm[3]);
            if (Number.isFinite(hrs) && Number.isFinite(mins) && Number.isFinite(secs)) {
              rawItems[rawItems.length - 1].clkSec = hrs * 3600 + mins * 60 + secs;
            }
          }
          continue;
        }
        if (/^\$\d+$/.test(part) || /^\d+\.(?:\.\.)?$/.test(part) || /^(1-0|0-1|1\/2-1\/2|\*)$/.test(part)) {
          continue;
        }
        rawItems.push({ san: part });
      }
      const startFen = headers.FEN || this.store.getState().root.fen;
      const [pos] = positionFromFen(startFen);
      if (!pos) return;
      if (this.applied === 0 && headers.FEN && this.store.getState().root.fen.split(" ")[0] !== headers.FEN.split(" ")[0]) {
        this.store.getState().setFen(headers.FEN);
      }
      this.replayPly = 0;
      let lastWc: number | undefined;
      let lastBc: number | undefined;
      for (const item of rawItems) {
        const moverIsWhite = pos.turn === "white";
        const mv = parseSan(pos, item.san);
        if (!mv) break;
        const uci = makeUci(mv);
        pos.play(mv);
        if (item.clkSec !== undefined) {
          if (moverIsWhite) lastWc = item.clkSec;
          else lastBc = item.clkSec;
        }
        this.applyPosition({
          fen: "",
          lm: uci,
          wc: moverIsWhite ? item.clkSec : lastWc,
          bc: moverIsWhite ? lastBc : item.clkSec,
        });
      }
      if (lastWc !== undefined || lastBc !== undefined) {
        this.update({ whiteClockSec: lastWc, blackClockSec: lastBc });
      }
      const res = headers.Result;
      if (res === "1-0" || res === "0-1" || res === "1/2-1/2") {
        sawFinal = true;
        this.finished = true;
        this.persistLine();
        this.update({ status: "finished", result: `对局结束：${res}` });
      }
    };

    const channel = new Channel<WatchEvent>();
    channel.onmessage = (ev) => {
      if (this.stopped || session !== this.currentSession) return;
      switch (ev.kind) {
        case "open":
          if (ev.status === 404) notFound = true;
          else if (ev.status >= 200 && ev.status < 300) {
            this.retry = 0;
            this.update({ status: "live" });
          }
          break;
        case "line": {
          const line = ev.line;
          if (line.startsWith("[Event ") && pgnBuf.some((l) => l.trim().length > 0)) {
            flushPgnBlock();
          }
          pgnBuf.push(line);
          if (line.trim() === "" && pgnBuf.some((l) => !l.startsWith("[") && l.trim().length > 0)) {
            flushPgnBlock();
          }
          break;
        }
        default:
          break;
      }
    };
    try {
      await invoke("lichess_broadcast_stream", {
        session,
        roundId: this.broadcastRoundId,
        onEvent: channel,
      });
    } catch {
      // reconnect below
    }
    flushPgnBlock();
    if (this.stopped || session !== this.currentSession) return;
    this.currentSession = null;
    if (notFound) {
      this.update({ status: "notfound" });
      return;
    }
    if (sawFinal) return;
    this.scheduleReconnect();
  }

  private async connect() {
    if (this.kind === "broadcast") {
      return this.connectBroadcast();
    }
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
    let autoOrientation = h.orientation;
    if (!this.orientation && this.followedUsername && !this.orientationAutoSet) {
      const target = this.followedUsername.toLowerCase();
      if (black.toLowerCase() === target) {
        autoOrientation = "black";
        this.orientationAutoSet = true;
      } else if (white.toLowerCase() === target) {
        autoOrientation = "white";
        this.orientationAutoSet = true;
      }
    }
    const next: GameHeaders = {
      ...h,
      orientation: autoOrientation,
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
    const endPath = this.liveEnd(before.root);
    if (endPath.length !== this.liveSans.length) return;
    const wasAtLiveEnd = samePath(prevPos, endPath);
    const onBranch = !isPrefixPath(prevPos, endPath);
    const endNode = getNodeAtPath(before.root, endPath);
    if (!endNode) return;
    const [pos] = positionFromFen(endNode.fen);
    if (!pos) return;
    const moverIsWhite = pos.turn === "white";
    const san = makeSan(pos, move);
    if (san === "--") return;
    pos.play(move);
    const clockSec = moverIsWhite ? msg.wc : msg.bc;
    if (msg.wc !== undefined || msg.bc !== undefined) {
      this.update({
        ...(msg.wc !== undefined ? { whiteClockSec: msg.wc } : {}),
        ...(msg.bc !== undefined ? { blackClockSec: msg.bc } : {}),
      });
    }

    this.programmatic = true;
    // Child index mapping at the old live end: old index -> new index (-1 = removed).
    let mapIndex: (i: number) => number = (i) => i;
    const next = produce(before, (draft) => {
      const parent = getNodeAtPath(draft.root, endPath);
      if (!parent) return;
      const oldSans = parent.children.map((c) => c.san);
      const i = parent.children.findIndex((c) => c.san === san);
      let target: TreeNode;
      if (i === -1) {
        // New live move: it becomes the main continuation; moves the spectator
        // played from this position stay as side variations after it.
        target = createNode({
          fen: makeFen(pos.toSetup()),
          move,
          san,
          halfMoves: parent.halfMoves + 1,
          clock: clockSec,
        });
        parent.children.unshift(target);
      } else {
        // The spectator already played this move as a branch: it is the actual
        // move, so promote it (with its own sub-branches) to the main line.
        target = parent.children[i];
        if (clockSec !== undefined) target.clock = clockSec;
        if (i !== 0) {
          parent.children.splice(i, 1);
          parent.children.unshift(target);
        }
      }
      const newSans = parent.children.map((c) => c.san);
      mapIndex = (old: number) => {
        const s0 = oldSans[old];
        if (s0 === undefined || s0 === null) return -1;
        return newSans.indexOf(s0);
      };
    });
    playSound(san.includes("x"), san.includes("+"));
    this.liveSans.push(san);
    this.applied = this.liveSans.length;
    this.persistLine();
    store.setState({ root: next.root, headers: next.headers, dirty: true });

    const follow = !this.paused && (wasAtLiveEnd || onBranch);
    if (follow) {
      // Show the updated live position (also when the spectator was exploring a branch).
      store.setState({ position: this.liveEnd() });
    } else {
      // Keep the user's view where it was while paused / browsing, fixing child
      // indices if children of the live-end node were reordered.
      let keep = [...prevPos];
      if (isPrefixPath(endPath, prevPos) && prevPos.length > endPath.length) {
        const k = endPath.length;
        const nIdx = mapIndex(prevPos[k]);
        if (nIdx < 0) {
          keep = prevPos.slice(0, k);
        } else {
          keep[k] = nIdx;
        }
      }
      store.setState({ position: keep });
    }
    this.programmatic = false;
    this.update({ plies: this.applied, liveSans: [...this.liveSans] });
    if (this.applied > 0 && !this.initialMovesFired) {
      this.scheduleInitialMovesReport();
    }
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
    this.finished = true;
    this.persistLine();
    if (!this.paused) {
      this.programmatic = true;
      store.setState({ position: this.liveEnd() });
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
