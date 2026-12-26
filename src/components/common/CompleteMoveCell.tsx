import { ActionIcon, Box, Menu, Portal, Text, Tooltip } from "@mantine/core";
import {
  IconArrowsJoin,
  IconChevronsUp,
  IconChevronUp,
  IconCopy,
  IconFlag,
  IconX,
} from "@tabler/icons-react";
import equal from "fast-deep-equal";
import { useAtomValue } from "jotai";
import { memo, type ReactNode, type RefObject, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { useStoreWithEqualityFn } from "zustand/traditional";
import Comment from "@/components/common/Comment";
import { useDeleteMove } from "@/hooks/useDeleteMove";
import { currentTabAtom } from "@/state/atoms";
import type { Annotation } from "@/utils/annotation";
import { hasMorePriority, stripClock } from "@/utils/chess";
import { getTabFile } from "@/utils/tabs";
import { type TreeNode, treeIterator } from "@/utils/treeReducer";
import MoveCell from "./MoveCell";
import { TreeStateContext } from "./TreeStateContext";

const transpositionCache = new WeakMap<TreeNode, Map<string, number[][]>>();

function getTranspositionMap(root: TreeNode) {
  if (transpositionCache.has(root)) {
    return transpositionCache.get(root)!;
  }

  const map = new Map<string, number[][]>();
  const iterator = treeIterator(root);

  for (const item of iterator) {
    const strippedFen = stripClock(item.node.fen);
    if (!map.has(strippedFen)) {
      map.set(strippedFen, []);
    }
    map.get(strippedFen)!.push(item.position);
  }

  transpositionCache.set(root, map);
  return map;
}

function getTranspositions(fen: string, position: number[], root: TreeNode) {
  if (position.length === 0 || position.every((v) => v === 0)) return [];

  const map = getTranspositionMap(root);
  const strippedFen = stripClock(fen);

  const matchingPositions = map.get(strippedFen) || [];

  return matchingPositions.filter((targetPosition) => !hasMorePriority(position, targetPosition));
}

// Right-click menu of a move cell, with the hooks only the menu needs
function MoveMenu({
  movePath,
  opened,
  onClose,
  children,
}: {
  movePath: number[];
  opened: boolean;
  onClose: () => void;
  children: (ref: RefObject<HTMLButtonElement | null>) => ReactNode;
}) {
  const store = useContext(TreeStateContext)!;
  const deleteMove = useDeleteMove();
  const promoteVariation = useStore(store, (s) => s.promoteVariation);
  const promoteToMainline = useStore(store, (s) => s.promoteToMainline);
  const copyVariationPgn = useStore(store, (s) => s.copyVariationPgn);
  const setStart = useStore(store, (s) => s.setStart);
  // v11: the dropdown is rendered in a Portal, so it is outside the target button.
  // Treat it as "inside" too, otherwise the touchstart of a tap on a menu item
  // closes (unmounts) the menu before the item's click can run.
  const dropdownRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const listener = (event: Event) => {
      const target = event.target as Node | null;
      if (!target) return;
      const path = event.composedPath();
      if (buttonRef.current && path.includes(buttonRef.current)) return;
      if (dropdownRef.current && path.includes(dropdownRef.current)) return;
      onClose();
    };
    document.addEventListener("mousedown", listener);
    document.addEventListener("touchstart", listener);
    return () => {
      document.removeEventListener("mousedown", listener);
      document.removeEventListener("touchstart", listener);
    };
  }, [onClose]);
  const ref = buttonRef;
  const currentTab = useAtomValue(currentTabAtom);
  const tabFile = getTabFile(currentTab);

  const { t } = useTranslation();

  return (
    <Menu opened={opened} width={200}>
      <Menu.Target>{children(ref)}</Menu.Target>

      <Portal>
        <Menu.Dropdown ref={dropdownRef} onClick={onClose}>
          {tabFile?.metadata.type === "repertoire" && (
            <Menu.Item
              leftSection={<IconFlag size="0.875rem" />}
              onClick={() => setStart(movePath)}
            >
              {t("Menu.MarkAsStart")}
            </Menu.Item>
          )}
          <Menu.Item
            leftSection={<IconChevronsUp size="0.875rem" />}
            onClick={() => promoteToMainline(movePath)}
          >
            {t("Menu.PromoteToMainLine")}
          </Menu.Item>

          <Menu.Item
            leftSection={<IconChevronUp size="0.875rem" />}
            onClick={() => promoteVariation(movePath)}
          >
            {t("Menu.PromoteVariation")}
          </Menu.Item>

          <Menu.Item
            leftSection={<IconCopy size="0.875rem" />}
            onClick={() => copyVariationPgn(movePath)}
          >
            {t("Menu.CopyVariationPGN")}
          </Menu.Item>

          <Menu.Item
            color="red"
            leftSection={<IconX size="0.875rem" />}
            onClick={() => deleteMove(movePath)}
          >
            {t("Menu.DeleteMove")}
          </Menu.Item>
        </Menu.Dropdown>
      </Portal>
    </Menu>
  );
}

function CompleteMoveCell({
  movePath,
  halfMoves,
  move,
  fen,
  comment,
  annotations,
  showComments,
  first,
  targetRef,
  tableLayout,
  scoreText,
}: {
  halfMoves: number;
  comment: string;
  annotations: Annotation[];
  showComments: boolean;
  move?: string | null;
  fen?: string;
  first?: boolean;
  movePath: number[];
  targetRef: React.RefObject<HTMLSpanElement | null>;
  tableLayout?: boolean;
  scoreText?: string;
}) {
  const store = useContext(TreeStateContext)!;
  const isStart = useStore(store, (s) => equal(movePath, s.headers.start));

  const isCurrentVariation = useStore(store, (s) => equal(s.position, movePath));
  const transpositions = useStoreWithEqualityFn(
    store,
    (s) => (fen ? getTranspositions(fen, movePath, s.root) : []),
    (a, b) => equal(a, b),
  );
  const goToMove = useStore(store, (s) => s.goToMove);

  const moveNumber = Math.ceil(halfMoves / 2);
  const isWhite = halfMoves % 2 === 1;
  const hasNumber = !tableLayout && halfMoves > 0 && (first || isWhite);
  const [open, setOpen] = useState(false);
  // The menu is only mounted once it was opened, a big tree has thousands of cells
  const [menuMounted, setMenuMounted] = useState(false);

  const renderCell = (ref?: RefObject<HTMLButtonElement | null>) => (
    <MoveCell
      ref={ref as RefObject<HTMLButtonElement>}
      move={move!}
      annotations={annotations}
      isStart={isStart}
      isCurrentVariation={isCurrentVariation}
      onClick={() => goToMove(movePath)}
      onContextMenu={(e: React.MouseEvent) => {
        // v11: open (never toggle). On Android the long-press timer opens the menu
        // and the WebView then also fires a native contextmenu for the same press;
        // toggling made the second event close the menu right after it appeared.
        setMenuMounted(true);
        setOpen(true);
        e.preventDefault();
      }}
      fullWidth={tableLayout}
      rightAccessory={
        tableLayout && scoreText ? (
          <Text component="span" size="xs" c="dimmed">
            {scoreText}
          </Text>
        ) : undefined
      }
    />
  );

  return (
    <>
      <Box
        ref={isCurrentVariation ? targetRef : undefined}
        component="span"
        style={{
          display: tableLayout ? "block" : "inline-block",
          marginLeft: hasNumber ? 6 : 0,
          fontSize: "80%",
          width: tableLayout ? "100%" : undefined,
        }}
      >
        {hasNumber && `${moveNumber.toString()}${isWhite ? "." : "..."}`}
        {move &&
          (menuMounted ? (
            <MoveMenu movePath={movePath} opened={open} onClose={() => setOpen(false)}>
              {renderCell}
            </MoveMenu>
          ) : (
            renderCell()
          ))}
        {transpositions.length > 0 && (
          <Tooltip label="Transposition">
            <ActionIcon size="xs" onClick={() => goToMove(transpositions[0])}>
              <IconArrowsJoin size="0.875rem" />
            </ActionIcon>
          </Tooltip>
        )}
      </Box>
      {showComments && !tableLayout && comment && <Comment comment={comment} />}
    </>
  );
}

export default memo(CompleteMoveCell, (prev, next) => {
  return (
    prev.move === next.move &&
    prev.fen === next.fen &&
    prev.comment === next.comment &&
    equal(prev.annotations, next.annotations) &&
    prev.showComments === next.showComments &&
    prev.first === next.first &&
    equal(prev.movePath, next.movePath) &&
    prev.halfMoves === next.halfMoves &&
    prev.tableLayout === next.tableLayout &&
    prev.scoreText === next.scoreText
  );
});
