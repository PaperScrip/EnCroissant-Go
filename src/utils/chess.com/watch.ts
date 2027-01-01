import { makeSan } from "chessops/san";
import { makeFen } from "chessops/fen";
import { produce } from "immer";
import type { TreeStore } from "@/state/store/tree";
import { positionFromFen } from "@/utils/chessops";
import { apiFetch, apiHeaders } from "@/utils/http";
import { playSound } from "@/utils/sound";
import { createNode, getNodeAtPath, type GameHeaders, type TreeNode } from "@/utils/treeReducer";
import { decodeTCN } from "./tcn";
import type { WatchUiState } from "@/utils/lichess/watch";

export interface ParsedChessComGame {
  gameType: "live" | "daily";
  gameId: string;
}

export function parseChessComGameUrl(raw: string): ParsedChessComGame | null {
  const s = raw.trim();
  if (!s) return null;
  const m =
    s.match(/chess\.com\/game\/(live|daily)\/(\d+)/i) ||
    s.match(/chess\.com\/(live|daily)\/game\/(\d+)/i) ||
    s.match(/chess\.com\/game\/(\d+)/i);
  if (m) {
    if (m.length === 3 && (m[1]?.toLowerCase() === "live" || m[1]?.toLowerCase() === "daily")) {
      return { gameType: m[1].toLowerCase() as "live" | "daily", gameId: m[2] };
    }
    if (m[1] && /^\d+$/.test(m[1])) {
      return { gameType: "live", gameId: m[1] };
    }
  }
  return null;
}

export function parseChessComPlayerInput(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  const m = s.match(/chess\.com\/member\/([A-Za-z0-9_-]{2,40})/i);
  if (m) return m[1];
  if (/^[A-Za-z0-9_-]{2,40}$/.test(s)) return s;
  return null;
}

export interface ChessComPlayerProfile {
  username: string;
  title?: string | null;
}

export async function lookupChessComPlayer(username: string): Promise<ChessComPlayerProfile> {
  const clean = username.trim().toLowerCase();
  const res = await apiFetch(`https://api.chess.com/pub/player/${encodeURIComponent(clean)}`, {
    method: "GET",
    headers: apiHeaders(),
  });
  if (!res.ok) {
    throw new Error(`未找到 Chess.com 棋手 "${username}" (HTTP ${res.status})`);
  }
  const data = (await res.json()) as { username?: string; title?: string };
  return {
    username: data.username || username.trim(),
    title: data.title ?? null,
  };
}

export interface ChessComRecentGame {
  url: string;
  white: string;
  whiteRating?: number;
  black: string;
  blackRating?: number;
  timeClass?: string;
  timeControl?: string;
  result: string;
  endTime: number;
  pgn?: string;
}

export async function fetchChessComRecentGames(
  username: string,
  limit = 5,
): Promise<ChessComRecentGame[]> {
  const clean = username.trim().toLowerCase();
  const archRes = await apiFetch(
    `https://api.chess.com/pub/player/${encodeURIComponent(clean)}/games/archives`,
    { method: "GET", headers: apiHeaders() },
  );
  if (!archRes.ok) {
    throw new Error(`无法获取 Chess.com 对局归档 (HTTP ${archRes.status})`);
  }
  const archJson = (await archRes.json()) as { archives?: string[] };
  const archives = Array.isArray(archJson.archives) ? archJson.archives : [];
  if (archives.length === 0) return [];

  const latestUrl = archives[archives.length - 1];
  const gamesRes = await apiFetch(latestUrl, { method: "GET", headers: apiHeaders() });
  if (!gamesRes.ok) {
    throw new Error(`无法读取 Chess.com 近期对局 (HTTP ${gamesRes.status})`);
  }
  const gamesJson = (await gamesRes.json()) as {
    games?: Array<{
      url?: string;
      pgn?: string;
      end_time?: number;
      time_class?: string;
      time_control?: string;
      white?: { username?: string; rating?: number; result?: string };
      black?: { username?: string; rating?: number; result?: string };
    }>;
  };
  const games = Array.isArray(gamesJson.games) ? gamesJson.games : [];
  return games
    .slice()
    .sort((a, b) => (b.end_time ?? 0) - (a.end_time ?? 0))
    .slice(0, limit)
    .map((g) => {
      const wRes = g.white?.result ?? "";
      const bRes = g.black?.result ?? "";
      let result = "*";
      if (wRes === "win") result = "1-0";
      else if (bRes === "win") result = "0-1";
      else if (wRes || bRes) result = "1/2-1/2";
      return {
        url: g.url ?? "",
        white: g.white?.username ?? "White",
        whiteRating: g.white?.rating,
        black: g.black?.username ?? "Black",
        blackRating: g.black?.rating,
        timeClass: g.time_class,
        timeControl: g.time_control,
        result,
        endTime: g.end_time ?? 0,
        pgn: g.pgn,
      };
    });
}

interface ChessComCallbackResponse {
  game?: {
    id?: number;
    moveList?: string;
    moveTimestamps?: string;
    isFinished?: boolean;
    pgnHeaders?: Record<string, string | number>;
  };
  players?: {
    top?: { username?: string; rating?: number; color?: string };
    bottom?: { username?: string; rating?: number; color?: string };
  };
}

export class ChessComWatchSession {
  private tabId: string;
  private gameType: "live" | "daily";
  private gameId: string;
  private store: TreeStore;
  private update: (patch: Partial<WatchUiState>) => void;
  private setTabName: (name: string) => void;
  private onInitialMoves?: (initialFen: string, uciMoves: string[]) => void;

  private stopped = false;
  private paused = false;
  private finished = false;
  private applied = 0;
  private liveSans: string[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private initialMovesFired = false;

  constructor(opts: {
    tabId: string;
    gameType: "live" | "daily";
    gameId: string;
    store: TreeStore;
    update: (patch: Partial<WatchUiState>) => void;
    setTabName: (name: string) => void;
    onInitialMoves?: (initialFen: string, uciMoves: string[]) => void;
  }) {
    this.tabId = opts.tabId;
    this.gameType = opts.gameType;
    this.gameId = opts.gameId;
    this.store = opts.store;
    this.update = opts.update;
    this.setTabName = opts.setTabName;
    this.onInitialMoves = opts.onInitialMoves;
  }

  start() {
    this.update({ status: "connecting", plies: 0 });
    void this.poll();
  }

  stop() {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  isPaused() {
    return this.paused;
  }

  setPaused(paused: boolean) {
    this.paused = paused;
    this.update({ paused });
    if (!paused) {
      const path = this.liveEnd(this.store.getState().root);
      this.store.setState({ position: path });
    }
  }

  togglePause() {
    this.setPaused(!this.paused);
  }

  private liveEnd(root: TreeNode): number[] {
    const path: number[] = [];
    let cur = root;
    for (const san of this.liveSans) {
      const idx = cur.children.findIndex((c) => c.san === san);
      if (idx === -1) break;
      path.push(idx);
      cur = cur.children[idx];
    }
    return path;
  }

  private async poll() {
    if (this.stopped || this.finished) return;
    try {
      const url = `https://www.chess.com/callback/${this.gameType}/game/${this.gameId}`;
      const res = await apiFetch(url, { method: "GET", headers: apiHeaders() });
      if (this.stopped) return;
      if (res.status === 404) {
        this.update({ status: "notfound" });
        return;
      }
      if (!res.ok) {
        this.update({ status: "reconnecting" });
        this.scheduleNext(4000);
        return;
      }
      const data = (await res.json()) as ChessComCallbackResponse;
      const g = data.game;
      if (!g) {
        this.update({ status: "reconnecting" });
        this.scheduleNext(4000);
        return;
      }

      const headersRaw = g.pgnHeaders ?? {};
      const white = String(headersRaw.White ?? data.players?.bottom?.username ?? "White");
      const black = String(headersRaw.Black ?? data.players?.top?.username ?? "Black");
      const whiteElo = Number(headersRaw.WhiteElo) || null;
      const blackElo = Number(headersRaw.BlackElo) || null;
      const event = String(headersRaw.Event ?? "Chess.com Live");
      const result = String(headersRaw.Result ?? "*");
      const tc = headersRaw.TimeControl ? String(headersRaw.TimeControl) : undefined;

      const st = this.store.getState();
      const nextHeaders: GameHeaders = {
        ...st.headers,
        white,
        black,
        white_elo: whiteElo,
        black_elo: blackElo,
        event,
        site: `https://www.chess.com/game/${this.gameType}/${this.gameId}`,
        time_control: tc ?? st.headers.time_control,
        result: (result === "1-0" || result === "0-1" || result === "1/2-1/2" ? result : "*") as GameHeaders["result"],
      };
      st.setHeaders(nextHeaders);
      this.setTabName(`Chess.com ${white} vs ${black}`);

      const moveList = g.moveList ?? "";
      const timestamps = (g.moveTimestamps ?? "")
        .split(",")
        .map((t) => Number.parseInt(t, 10))
        .filter((n) => Number.isFinite(n));

      const rootFen = this.store.getState().root.fen;
      const [pos] = positionFromFen(rootFen);
      if (pos && moveList.length >= 2) {
        const totalMoves = Math.floor(moveList.length / 2);
        const decodedMoves: { san: string; uci: string; fen: string; clockSec?: number }[] = [];
        let whiteClockSec: number | undefined;
        let blackClockSec: number | undefined;

        for (let i = 0; i < totalMoves; i++) {
          const code = moveList.slice(i * 2, i * 2 + 2);
          const mv = decodeTCN(code);
          const isWhite = pos.turn === "white";
          const san = makeSan(pos, mv);
          if (!san || san === "--") break;
          pos.play(mv);
          const rawTs = timestamps[i];
          const clkSec = rawTs !== undefined && rawTs >= 0 ? rawTs / 10 : undefined;
          if (clkSec !== undefined) {
            if (isWhite) whiteClockSec = clkSec;
            else blackClockSec = clkSec;
          }
          decodedMoves.push({
            san,
            uci: `${mv.from}${mv.to}`,
            fen: makeFen(pos.toSetup()),
            clockSec: clkSec,
          });
        }

        if (decodedMoves.length > this.applied) {
          const before = this.store.getState();
          const prevApplied = this.applied;
          let curPath = this.liveEnd(before.root);
          const [replayPos] = positionFromFen(before.root.fen);
          if (replayPos) {
            const nextState = produce(before, (draft) => {
              let parent = getNodeAtPath(draft.root, curPath);
              for (let i = 0; i < decodedMoves.length; i++) {
                const code = moveList.slice(i * 2, i * 2 + 2);
                const mv = decodeTCN(code);
                const san = makeSan(replayPos, mv);
                replayPos.play(mv);
                if (i < prevApplied) continue;
                if (!parent) break;
                let idx = parent.children.findIndex((c) => c.san === san);
                if (idx === -1) {
                  const node = createNode({
                    fen: makeFen(replayPos.toSetup()),
                    move: mv,
                    san,
                    halfMoves: parent.halfMoves + 1,
                    clock: decodedMoves[i].clockSec,
                  });
                  parent.children.unshift(node);
                  idx = 0;
                } else if (decodedMoves[i].clockSec !== undefined) {
                  parent.children[idx].clock = decodedMoves[i].clockSec;
                }
                parent = parent.children[idx];
                curPath = [...curPath, idx];
              }
            });
            this.liveSans = decodedMoves.map((d) => d.san);
            this.applied = decodedMoves.length;
            this.store.setState({
              ...nextState,
              position: this.paused ? before.position : curPath,
            });
            const lastSan = decodedMoves[decodedMoves.length - 1]?.san ?? "";
            if (prevApplied > 0) {
              playSound(lastSan.includes("x"), lastSan.includes("+"));
            }
          }
        }

        this.update({
          status: g.isFinished || result !== "*" ? "finished" : "live",
          plies: this.applied,
          liveSans: [...this.liveSans],
          whiteClockSec,
          blackClockSec,
          result: g.isFinished || result !== "*" ? `对局结束：${result}` : null,
        });

        if (!this.initialMovesFired && this.applied > 0 && this.onInitialMoves) {
          this.initialMovesFired = true;
          const root = this.store.getState().root;
          const ucis: string[] = [];
          let cur = root;
          for (const s of this.liveSans) {
            const ch = cur.children.find((c) => c.san === s);
            if (!ch?.move) break;
            // normalize uci
            const { makeUci } = await import("chessops");
            ucis.push(makeUci(ch.move));
            cur = ch;
          }
          if (ucis.length > 0) this.onInitialMoves(root.fen, ucis);
        }
      } else {
        this.update({ status: g.isFinished ? "finished" : "live", plies: this.applied });
      }

      if (g.isFinished || result === "1-0" || result === "0-1" || result === "1/2-1/2") {
        this.finished = true;
        return;
      }
      this.scheduleNext(2500);
    } catch {
      if (this.stopped) return;
      this.update({ status: "reconnecting" });
      this.scheduleNext(4000);
    }
  }

  private scheduleNext(ms: number) {
    if (this.stopped || this.finished) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.poll(), ms);
  }
}
