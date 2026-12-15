// Every expression of a tab on one canvas (GlobalStore.showAllExpressions).
// An expression here is one query block of the tab (tab-blocks.ts). They
// sit in a row, in the tab's order, the first one under the start of the
// strip at the top. Each gets a frame with its label, the same label as its
// chip in the strip.
//
// Every expression keeps its place whichever one the canvas works on, so
// switching moves no table: the one worked on lights up, the one left dims,
// and the view glides over (Canvas.tsx). The one worked on is laid out as
// always, and drawn moved over into its place (`mainShift`).
//
// The other expressions are only drawn. Their nodes are not part of
// CanvasStore.canvasGraph, so focus, the bar and every gesture keep working
// on the one expression. Clicking one of them switches to it.

import {
  CanvasEdge,
  CanvasExpressionFrameNode,
  CanvasGraph,
  CanvasNode,
  otherExpressionId,
} from './canvas.model';
import { nodeBox, nodeWidth } from './layout';

/** Inside a frame, around its graph. */
const framePad = 12;
/** Room for the label, above the graph inside the frame. */
const frameHeader = 20;
/** Between two frames. */
const frameGap = 56;
/** The box an empty expression (one still being built, or a new one) takes. */
const emptyBox = { width: nodeWidth, height: 64 };
/** Between the strip and the graph, as layout.ts leaves. */
const stripGap = 36;

type Box = { x0: number; y0: number; x1: number; y1: number };

const boxOf = (nodes: CanvasNode[]): Box | null => {
  if (!nodes.length) return null;
  const boxes = nodes.map(nodeBox);
  return {
    x0: Math.min(...boxes.map(b => b.x)),
    y0: Math.min(...boxes.map(b => b.y)),
    x1: Math.max(...boxes.map(b => b.x + b.width)),
    y1: Math.max(...boxes.map(b => b.y + b.height)),
  };
};

const isStrip = (n: CanvasNode) => n.type === 'lineage-node';

/** One expression of the tab: its label, and its graph (null while it isn't built). The main one's graph is unused. */
export type ExpressionGraph = { label: string; graph: CanvasGraph | null };

/**
 * The others, laid out: frames and nodes to add to the canvas, their edges,
 * and how far right to draw the main expression's nodes (negative: left),
 * strip aside, so it sits in its place in the row.
 */
export type OtherExpressions = { nodes: CanvasNode[]; edges: CanvasEdge[]; mainShift: number };

export const noOtherExpressions: OtherExpressions = { nodes: [], edges: [], mainShift: 0 };

/**
 * The frames of every expression, and the nodes and edges of every
 * expression but the main one, in their places in the row. `main` is the
 * graph the canvas draws, strip included; the others' graphs have no strip.
 */
export function otherExpressionsLayout(
  main: CanvasGraph,
  mainBlock: number,
  expressions: ExpressionGraph[],
): OtherExpressions {
  if (expressions.length < 2) return noOtherExpressions;
  const strip = main.nodes.filter(isStrip);
  const stripBottom = strip.length ? Math.max(...strip.map(n => nodeBox(n).y + nodeBox(n).height)) : 0;
  const top = strip.length ? stripBottom + stripGap : 0;
  const stripLeft = strip.length ? Math.min(...strip.map(n => n.position.x)) : 0;
  // An empty main expression shows the start node at the strip's left (Canvas.tsx).
  const mainBox = boxOf(main.nodes.filter(n => !isStrip(n))) ?? {
    x0: stripLeft,
    y0: top,
    x1: stripLeft + emptyBox.width,
    y1: top + emptyBox.height,
  };

  const nodes: CanvasNode[] = [];
  const edges: CanvasEdge[] = [];
  const frame = (block: number, box: Box): CanvasExpressionFrameNode => ({
    id: `frame:${block}`,
    type: 'expression-frame',
    position: { x: box.x0 - framePad, y: box.y0 - framePad - frameHeader },
    draggable: false,
    selectable: false,
    focusable: false,
    zIndex: -2,
    data: {
      block,
      label: expressions[block].label,
      active: block === mainBlock,
      width: box.x1 - box.x0 + 2 * framePad,
      height: box.y1 - box.y0 + 2 * framePad + frameHeader,
    },
  });
  nodes.push(frame(mainBlock, mainBox));

  // Places expression `block` with its left edge at `x0` (to the right) or
  // its right edge at `x1` (to the left), its top level with the main one's.
  const place = (block: number, at: { x0: number } | { x1: number }): Box => {
    const graph = expressions[block].graph;
    const own = (graph && boxOf(graph.nodes)) ?? { x0: 0, y0: 0, x1: emptyBox.width, y1: emptyBox.height };
    const width = own.x1 - own.x0;
    const x0 = 'x0' in at ? at.x0 : at.x1 - width;
    const dx = x0 - own.x0;
    const dy = mainBox.y0 - own.y0;
    const box = { x0, y0: mainBox.y0, x1: x0 + width, y1: mainBox.y0 + own.y1 - own.y0 };
    for (const n of graph?.nodes ?? []) {
      nodes.push({
        ...n,
        id: otherExpressionId(block, n.id),
        position: { x: n.position.x + dx, y: n.position.y + dy },
        className: 'canvas-other-expression',
        draggable: false,
        selectable: false,
        focusable: false,
      } as CanvasNode);
    }
    for (const e of graph?.edges ?? []) {
      edges.push({
        ...e,
        id: otherExpressionId(block, e.id),
        source: otherExpressionId(block, e.source),
        target: otherExpressionId(block, e.target),
        otherExpression: true,
      });
    }
    nodes.push(frame(block, box));
    return box;
  };

  const step = framePad * 2 + frameGap;
  let left = mainBox.x0;
  for (let k = mainBlock - 1; k >= 0; k--) left = place(k, { x1: left - step }).x0;
  let right = mainBox.x1;
  for (let k = mainBlock + 1; k < expressions.length; k++) right = place(k, { x0: right + step }).x1;
  // The row starts where the strip does, so its chips read in the same
  // order as the frames below them, and the row is in the same place
  // whichever expression is worked on.
  const mainShift = stripLeft - (left - framePad);
  return {
    nodes: nodes.map(n => ({ ...n, position: { x: n.position.x + mainShift, y: n.position.y } })),
    edges,
    mainShift,
  };
}
