import type { TreeNode } from "./treeReducer";

/**
 * Whether a full-game report exists for this tab.
 * `report.generated` is set when a report finishes; games analysed by older
 * builds (or loaded PGNs that already carry evaluations on the main line) are
 * detected by having engine scores on at least two main-line positions.
 */
export function hasGeneratedReport(
  root: TreeNode,
  report: { generated?: boolean } | undefined,
): boolean {
  if (report?.generated) return true;
  let scored = root.score ? 1 : 0;
  let node: TreeNode | undefined = root;
  while (node && node.children.length > 0) {
    node = node.children[0];
    if (node.score) scored++;
    if (scored >= 2) return true;
  }
  return false;
}
