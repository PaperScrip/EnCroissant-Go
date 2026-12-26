import type { DrawShape } from "@lichess-org/chessground/draw";
import type { Key } from "@lichess-org/chessground/types";
import { parseFen } from "chessops/fen";
import { parseSquare } from "chessops";
import { type RefObject, useEffect, useRef, useState } from "react";

interface Options {
  boardRef: RefObject<HTMLDivElement | null>;
  fen: string;
  orientation: "white" | "black";
  enabled: boolean;
  setShapes: (shapes: DrawShape[]) => void;
}

const DOUBLE_TAP_MS = 300;
const TAP_SLOP_PX = 12;

function squareAt(board: Element, x: number, y: number, orientation: "white" | "black"): Key | null {
  const r = board.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return null;
  if (x < r.left || x >= r.right || y < r.top || y >= r.bottom) return null;
  let file = Math.floor(((x - r.left) / r.width) * 8);
  let row = Math.floor(((y - r.top) / r.height) * 8);
  file = Math.max(0, Math.min(7, file));
  row = Math.max(0, Math.min(7, row));
  if (orientation === "black") {
    file = 7 - file;
    row = 7 - row;
  }
  return (String.fromCharCode(97 + file) + String(8 - row)) as Key;
}

function isEmptySquare(fen: string, key: Key): boolean {
  const setup = parseFen(fen);
  if (setup.isErr) return false;
  const sq = parseSquare(key);
  if (sq === undefined) return false;
  return !setup.unwrap().board.get(sq);
}

/**
 * Lichess mobile app drawing gestures:
 * - hold one finger on an empty square, then drag a second finger A -> B to draw an arrow,
 *   or tap the second finger on a square to toggle a circle;
 * - quickly double-tap an empty square to clear all drawings.
 * Committed shapes go through the same setShapes used by drawable.onChange (toggle semantics).
 */
export function useTouchDraw({ boardRef, fen, orientation, enabled, setShapes }: Options) {
  const [preview, setPreview] = useState<DrawShape | null>(null);
  const latest = useRef({ fen, orientation, enabled, setShapes });
  latest.current = { fen, orientation, enabled, setShapes };

  useEffect(() => {
    const container = boardRef.current;
    if (!container) return;

    let anchorId: number | null = null;
    let drawId: number | null = null;
    let drawOrig: Key | null = null;
    let drawCur: Key | null = null;
    let drawStart = { x: 0, y: 0 };
    let drawMoved = false;
    let anchorUsedForDraw = false;

    let singleId: number | null = null;
    let singleStart = { x: 0, y: 0, t: 0 };
    let singleSquare: Key | null = null;
    let singleMoved = false;
    let multiTouch = false;
    let lastTap: { t: number; square: Key } | null = null;

    const boardEl = () => container.querySelector("cg-board") ?? container;

    const findTouch = (list: TouchList, id: number | null) => {
      if (id === null) return null;
      for (let i = 0; i < list.length; i++) if (list[i].identifier === id) return list[i];
      return null;
    };

    const stop = (e: TouchEvent) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    };

    const onStart = (e: TouchEvent) => {
      const { fen, orientation, enabled } = latest.current;
      if (!enabled) return;
      const board = boardEl();

      if (anchorId !== null && drawId === null && e.touches.length >= 2) {
        // second finger while the anchor finger is held on an empty square
        const t = e.changedTouches[0];
        const sq = squareAt(board, t.clientX, t.clientY, orientation);
        if (!sq) return;
        drawId = t.identifier;
        drawOrig = sq;
        drawCur = sq;
        drawStart = { x: t.clientX, y: t.clientY };
        drawMoved = false;
        anchorUsedForDraw = true;
        multiTouch = true;
        lastTap = null;
        stop(e);
        return;
      }

      if (anchorId !== null && drawId !== null) {
        // ignore extra fingers while drawing
        if (e.touches.length > 1) stop(e);
        return;
      }

      if (e.touches.length === 1 && e.changedTouches.length === 1) {
        const t = e.changedTouches[0];
        const sq = squareAt(board, t.clientX, t.clientY, orientation);
        multiTouch = false;
        singleMoved = false;
        singleStart = { x: t.clientX, y: t.clientY, t: Date.now() };
        singleSquare = sq;
        singleId = t.identifier;
        if (sq && isEmptySquare(fen, sq)) {
          anchorId = t.identifier;
          anchorUsedForDraw = false;
        } else {
          anchorId = null;
        }
      } else {
        multiTouch = true;
        anchorId = null;
      }
    };

    const onMove = (e: TouchEvent) => {
      const { orientation } = latest.current;
      if (drawId !== null) {
        const t = findTouch(e.changedTouches, drawId) ?? findTouch(e.touches, drawId);
        if (t) {
          if (Math.hypot(t.clientX - drawStart.x, t.clientY - drawStart.y) > TAP_SLOP_PX) drawMoved = true;
          const sq = squareAt(boardEl(), t.clientX, t.clientY, orientation);
          if (sq && sq !== drawCur) {
            drawCur = sq;
            if (drawOrig && sq !== drawOrig) {
              setPreview({ orig: drawOrig, dest: sq, brush: "green" });
            } else if (drawOrig) {
              setPreview({ orig: drawOrig, brush: "green" });
            }
          } else if (sq && drawOrig && !drawMoved) {
            setPreview(null);
          }
        }
        stop(e);
        return;
      }
      if (singleId !== null) {
        const t = findTouch(e.changedTouches, singleId);
        if (t && Math.hypot(t.clientX - singleStart.x, t.clientY - singleStart.y) > TAP_SLOP_PX) {
          singleMoved = true;
        }
      }
    };

    const onEnd = (e: TouchEvent) => {
      const { setShapes, fen } = latest.current;
      const endedDraw = findTouch(e.changedTouches, drawId);
      if (drawId !== null && endedDraw) {
        const orig = drawOrig;
        const dest = drawCur;
        if (orig) {
          if (dest && dest !== orig && drawMoved) {
            setShapes([{ orig, dest, brush: "green" }]);
          } else {
            // tap: circle on the square where the second finger went down
            setShapes([{ orig, brush: "green" }]);
          }
        }
        setPreview(null);
        drawId = null;
        drawOrig = null;
        drawCur = null;
        stop(e);
      } else if (drawId !== null && findTouch(e.changedTouches, anchorId)) {
        // anchor lifted first: keep drawing with finger 2 until it lifts
        return;
      }

      const endedSingle = findTouch(e.changedTouches, singleId);
      if (endedSingle && anchorId === singleId && !anchorUsedForDraw && !multiTouch && !singleMoved) {
        const sq = singleSquare;
        const now = Date.now();
        const selected = container.querySelector("square.selected");
        if (sq && isEmptySquare(fen, sq) && !selected) {
          if (lastTap && now - lastTap.t <= DOUBLE_TAP_MS && lastTap.square === sq) {
            setShapes([]);
            lastTap = null;
          } else {
            lastTap = { t: now, square: sq };
          }
        } else {
          lastTap = null;
        }
      } else if (endedSingle) {
        lastTap = null;
      }

      if (endedSingle) singleId = null;
      if (findTouch(e.changedTouches, anchorId)) {
        anchorId = null;
        anchorUsedForDraw = false;
      }
      if (e.touches.length === 0) {
        anchorId = null;
        drawId = null;
        setPreview(null);
      }
    };

    const onCancel = () => {
      anchorId = null;
      drawId = null;
      singleId = null;
      setPreview(null);
    };

    const opts = { capture: true, passive: false } as const;
    container.addEventListener("touchstart", onStart, opts);
    container.addEventListener("touchmove", onMove, opts);
    container.addEventListener("touchend", onEnd, opts);
    container.addEventListener("touchcancel", onCancel, opts);
    return () => {
      container.removeEventListener("touchstart", onStart, opts);
      container.removeEventListener("touchmove", onMove, opts);
      container.removeEventListener("touchend", onEnd, opts);
      container.removeEventListener("touchcancel", onCancel, opts);
    };
  }, [boardRef]);

  return preview;
}
