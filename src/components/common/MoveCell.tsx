import { Box, rgba, useMantineTheme } from "@mantine/core";
import { IconFlag } from "@tabler/icons-react";
import { useAtom } from "jotai";
import { type ReactNode, type RefObject, useRef } from "react";
import { currentShowCommentsAtom, moveNotationTypeAtom } from "@/state/atoms";
import { ANNOTATION_INFO, type Annotation, addPieceSymbol } from "@/utils/annotation";
import classes from "./MoveCell.module.css";

interface MoveCellProps {
  annotations: Annotation[];
  isStart: boolean;
  isCurrentVariation: boolean;
  move: string;
  onClick: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  fullWidth?: boolean;
  rightAccessory?: ReactNode;
  ref?: RefObject<HTMLButtonElement>;
}

const LONG_PRESS_MS = 450;

// v11: time of the last long-press that opened a move menu. Kept at module level
// because opening the menu mounts MoveMenu, which remounts the MoveCell and would
// otherwise lose an instance-level flag, letting the click after finger lift
// jump to the move.
let suppressClickAfterLongPress = false;

function MoveCell(props: MoveCellProps) {
  const [moveNotationType] = useAtom(moveNotationTypeAtom);
  const [showComments] = useAtom(currentShowCommentsAtom);
  const visualAnnotation = showComments ? props.annotations[0] : "";

  const longPressTimer = useRef<number | null>(null);
  const longPressTriggered = useRef(false);

  const clearLongPress = () => {
    if (longPressTimer.current !== null) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };

  const color = ANNOTATION_INFO[visualAnnotation]?.color || "gray";
  const theme = useMantineTheme();
  const hoverOpacity = props.isCurrentVariation ? 0.25 : 0.1;
  let baseLight = theme.colors.gray[8];
  let hoverLight = rgba(baseLight, hoverOpacity);
  let baseDark = theme.colors.gray[1];
  let hoverDark = rgba(baseDark, hoverOpacity);
  let darkBg = "transparent";
  let lightBg = "transparent";

  if (color !== "gray") {
    baseLight = theme.colors[color][6];
    hoverLight = rgba(baseLight, hoverOpacity);
    baseDark = theme.colors[color][6];
    hoverDark = rgba(baseDark, hoverOpacity);
  }

  if (props.isCurrentVariation) {
    darkBg = rgba(theme.colors[color][6], 0.2);
    lightBg = rgba(theme.colors[color][6], 0.2);
    hoverLight = rgba(lightBg, 0.25);
    hoverDark = rgba(darkBg, 0.25);
  }

  return (
    <Box
      ref={props.ref}
      component="button"
      className={`${classes.cell} ${props.fullWidth ? classes.cellFullWidth : ""}`}
      style={{
        "--light-color": baseLight,
        "--light-hover-color": hoverLight,
        "--dark-color": baseDark,
        "--dark-hover-color": hoverDark,
        "--dark-bg": darkBg,
        "--light-bg": lightBg,
      }}
      onClick={() => {
        if (longPressTriggered.current || suppressClickAfterLongPress) {
          suppressClickAfterLongPress = false;
          longPressTriggered.current = false;
          return;
        }
        props.onClick();
      }}
      onContextMenu={(e) => {
        // Native long-press contextmenu (Android) / right click: don't let the
        // click that may follow the same press jump to the move.
        if ((e.nativeEvent as PointerEvent).pointerType !== "mouse") {
          suppressClickAfterLongPress = true;
        }
        props.onContextMenu(e);
      }}
      onTouchStart={(e) => {
        // A new touch is a new gesture: a click suppressed from an earlier
        // long-press must not swallow this tap.
        suppressClickAfterLongPress = false;
        longPressTriggered.current = false;
        clearLongPress();
        const syntheticEvent = e as unknown as React.MouseEvent;
        longPressTimer.current = window.setTimeout(() => {
          longPressTriggered.current = true;
          suppressClickAfterLongPress = true;
          props.onContextMenu(syntheticEvent);
        }, LONG_PRESS_MS);
      }}
      onTouchMove={clearLongPress}
      onTouchEnd={clearLongPress}
      onTouchCancel={clearLongPress}
    >
      <Box component="span" className={classes.moveText}>
        {props.isStart && <IconFlag style={{ marginRight: 5 }} size="0.875rem" />}
        {moveNotationType === "symbols" ? addPieceSymbol(props.move) : props.move}
        {showComments ? props.annotations.join("") : ""}
      </Box>
      {props.rightAccessory && (
        <Box component="span" className={classes.rightAccessory}>
          {props.rightAccessory}
        </Box>
      )}
    </Box>
  );
}

export default MoveCell;
