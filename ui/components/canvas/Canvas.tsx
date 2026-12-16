import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import { Portal } from '@mui/material';
import ReactFlow, {
  Background,
  BackgroundVariant,
  ConnectionLineType,
  getRectOfNodes,
  Node,
  NodeTypes,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
} from 'reactflow';
import 'reactflow/dist/style.css';
import { observer } from 'mobx-react-lite';
import { useStores } from '../../store/store-container';
import { CanvasStore } from '../../store/canvas/canvas.store';
import {
  CanvasContainerNodeData,
  CanvasExpressionFrameNodeData,
  CanvasLineageNodeData,
  CanvasNode,
  otherExpressionId,
  otherExpressionOf,
  CanvasStartNodeData,
  CanvasTableNodeData,
  START_NODE_ID,
} from '../../store/canvas/canvas.model';
import { useCanvasKeybindings } from '../../hooks/useCanvasKeybindings';
import { useRoomForBarList } from './useRoomForBarList';
import { focusIntoView } from './focus-into-view';
import { intoView } from '../../store/canvas/into-view';
import { CanvasStoreContext } from './canvas-context';
import TableNode from './nodes/TableNode';
import StartNode from './nodes/StartNode';
import NestedContainerNode from './nodes/NestedContainerNode';
import TraceEdge from './edges/TraceEdge';
import Picker from './Picker';
import MultiSelectToolbar from './MultiSelectToolbar';
import OperationBar, { operationBarSpace } from './OperationBar';
import CanvasToolbar, { CanvasToolbarExtraAction } from './CanvasToolbar';
import PineDoc from '../PineDoc';
import CanvasVariables from './CanvasVariables';
import LineageNode from './nodes/LineageNode';
import CountLineNode from './nodes/CountLineNode';
import NameLineNode from './nodes/NameLineNode';
import ExpressionFrameNode from './nodes/ExpressionFrameNode';
import LineageEdge from './edges/LineageEdge';

const nodeTypes: NodeTypes = {
  'table-node': TableNode,
  'start-node': StartNode,
  'nested-container': NestedContainerNode,
  'lineage-node': LineageNode,
  'count-line': CountLineNode,
  'name-line': NameLineNode,
  'expression-frame': ExpressionFrameNode,
};

const edgeTypes = { trace: TraceEdge, lineage: LineageEdge };

// How long a nested query's expand/collapse animation runs - the same as
// the `canvas-entering`/`canvas-exiting` animations in styles/globals.css.
const NESTED_MOTION_MS = 250;

// 'info' (connecting/loading - nothing wrong, just not ready yet) reuses the
// same neutral accent the rest of canvas mode already uses for "in
// progress" (--canvas-trace, the trace/pin color), rather than the warning
// red - a session waiting on its first build isn't an error, and badging it
// like one read as broken/stuck rather than "give it a moment".
const Banner = ({ children, variant = 'warn' }: { children: React.ReactNode; variant?: 'warn' | 'info' }) => (
  <div
    style={{
      position: 'absolute',
      top: 8,
      right: 8,
      zIndex: 15,
      padding: '4px 10px',
      borderRadius: 3,
      fontSize: 'calc(13px * var(--text-scale, 1))',
      fontFamily: 'var(--canvas-font)',
      background: variant === 'warn' ? 'var(--canvas-warn)' : 'var(--canvas-trace)',
      color: 'var(--canvas-accent-text)',
    }}
  >
    {children}
  </div>
);

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 1.2;
// Between the strip and a new query's start node, as layout.ts leaves between the strip and the tables.
const STRIP_GAP = 36;

const Flow: React.FC<{
  canvasStore: CanvasStore;
  toolbarExtraAction?: CanvasToolbarExtraAction;
  recenterRequestCount?: number;
  zoomRef: React.MutableRefObject<((direction: 1 | -1) => void) | undefined>;
}> = observer(({ canvasStore, toolbarExtraAction, recenterRequestCount, zoomRef }) => {
  const reactFlowInstance = useReactFlow();
  // Ctrl/Cmd with + or - (useCanvasKeybindings, outside ReactFlow's provider).
  // It is the user's own zoom, so it is kept like a pinch or a scroll.
  // Presses in quick succession go on from where the last one is heading,
  // not from the middle of its animation.
  const zoomTarget = useRef<{ view: { x: number; y: number; zoom: number }; at: number }>();
  zoomRef.current = direction => {
    const last = zoomTarget.current;
    const { x, y, zoom } = last && Date.now() - last.at < 200 ? last.view : reactFlowInstance.getViewport();
    const area = graphArea.current;
    const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom * (direction > 0 ? 1.2 : 1 / 1.2)));
    // Around the middle of the canvas, as a browser zooms.
    const cx = (area?.clientWidth ?? 0) / 2;
    const cy = (area?.clientHeight ?? 0) / 2;
    const view = { x: cx - ((cx - x) * next) / zoom, y: cy - ((cy - y) * next) / zoom, zoom: next };
    reactFlowInstance.setViewport(view, { duration: 150 });
    zoomTarget.current = { view, at: Date.now() };
    canvasStore.setUserView(view);
  };
  const { canvasGraph } = canvasStore;
  const graphArea = useRef<HTMLDivElement>(null);
  const room = useRoomForBarList(canvasStore, reactFlowInstance, graphArea, MIN_ZOOM);

  // An empty query shows the start node, whose click picks the first table.
  // A query of a tab with several (a new one is only a comment) has the
  // strip above it: the start node goes under the strip.
  // With every expression shown, the tab's other expressions are drawn
  // beside this one, dimmed, each in a frame (store/canvas/all-expressions.ts).
  // They are drawn only; canvasGraph stays the one expression.
  const others = canvasStore.otherExpressions;
  const derivedNodes: CanvasNode[] = useMemo(() => {
    // While every expression is shown, this one is drawn in its place in
    // the row; the strip stays where it is.
    const shift = others.mainShift;
    const shifted = shift
      ? canvasGraph.nodes.map(n =>
          n.type === 'lineage-node' ? n : { ...n, position: { x: n.position.x + shift, y: n.position.y } },
        )
      : canvasGraph.nodes;
    const strip = canvasGraph.nodes.filter(n => n.type === 'lineage-node');
    if (strip.length < canvasGraph.nodes.length) return [...others.nodes, ...shifted];
    const below = strip.length
      ? Math.max(...strip.map(n => n.position.y + (n.data as CanvasLineageNodeData).height)) + STRIP_GAP
      : 0;
    // Under where the strip is laid out, not where it is drawn: that is
    // where the empty expression's frame is (all-expressions.ts).
    const left = strip.length ? Math.min(...strip.map(n => n.position.x)) : 0;
    return [
      ...others.nodes,
      ...shifted,
      { id: START_NODE_ID, type: 'start-node', position: { x: left + shift, y: below }, data: {} } as CanvasNode,
    ];
  }, [canvasGraph.nodes, others.nodes, others.mainShift]);

  // A click on another expression's table, or in its frame, works on it.
  const onNodeClick = useCallback(
    (_e: React.MouseEvent, node: Node) => {
      const block =
        otherExpressionOf(node.id) ??
        (node.type === 'expression-frame' ? (node.data as CanvasExpressionFrameNodeData).block : null);
      if (block !== null) canvasStore.selectQuery(block);
    },
    [canvasStore],
  );
  // Hovering another expression lifts all of it, not only the table under
  // the pointer: its nodes share the id prefix ReactFlow puts in data-id.
  const onNodeMouseEnter = useCallback(
    (_e: React.MouseEvent, node: Node) => {
      const block = otherExpressionOf(node.id);
      if (block !== null) canvasStore.setHoveredExpression(block);
    },
    [canvasStore],
  );
  const onNodeMouseLeave = useCallback(
    (_e: React.MouseEvent, node: Node) => {
      if (otherExpressionOf(node.id) !== null) canvasStore.setHoveredExpression(null);
    },
    [canvasStore],
  );

  // ReactFlow's `nodes` prop is "controlled", but that doesn't mean it can
  // be handed a fresh MobX-derived array directly on every render - without
  // an `onNodesChange` to consume, ReactFlow has no path to apply its own
  // drag/selection changes anywhere, so they got silently discarded the
  // next time anything re-rendered (confirmed live: neither node dragging
  // nor rubber-band selection persisted). `useNodesState` (the same hook
  // the classic graph already uses in Graph.box.tsx) gives ReactFlow local,
  // React-owned state it's allowed to mutate; the effect below is what
  // keeps that state in sync with the MobX-derived graph whenever *that*
  // actually changes, mirroring Graph.box.tsx's layoutedNodes -> setNodes
  // pattern exactly.
  const [nodes, setNodes, onNodesChange] = useNodesState<
    CanvasTableNodeData | CanvasStartNodeData | CanvasContainerNodeData | CanvasLineageNodeData
  >([]);

  // Expanding or collapsing a nested query animates (styles/globals.css): a
  // node that appears grows in (`canvas-entering`), and one that goes is
  // kept for the length of the animation to shrink out (`canvas-exiting`),
  // so a container visibly collapses into its node while another opens.
  // Nodes that stay just move, by a CSS transition on their position.
  const previous = useRef<CanvasNode[] | null>(null);
  //
  // With every expression shown, switching expressions renames nodes: the
  // one worked on drops the `x<block>:` prefix, the one left gets it. A node
  // that was there under its other name, in the same place, stays: it only
  // lights up (`canvas-lighting`) or dims (`canvas-dimming`).
  const previousMain = useRef(canvasStore.mainBlock);
  useEffect(() => {
    const before = previous.current;
    const beforeMain = previousMain.current;
    previous.current = derivedNodes;
    previousMain.current = canvasStore.mainBlock;
    // The first graph, and a switch between tabs or connections, just appear.
    if (!before || before.length === 0) {
      setNodes(derivedNodes);
      return;
    }
    const keyOf = (n: CanvasNode, main: number) => {
      const block = otherExpressionOf(n.id);
      if (block !== null) return n.id.replace(/^x\d+:/, `${block}:`);
      if (n.type === 'expression-frame' || n.type === 'lineage-node' || n.type === 'start-node') return n.id;
      return `${main}:${n.id}`;
    };
    const wasBy = new Map(before.map(n => [keyOf(n, beforeMain), n]));
    const nowKeys = new Set(derivedNodes.map(n => keyOf(n, canvasStore.mainBlock)));
    const now = new Set(derivedNodes.map(n => n.id));
    const was = new Set(before.map(n => n.id));
    const renamed = (n: CanvasNode) => {
      const old = wasBy.get(keyOf(n, canvasStore.mainBlock));
      return old && old.id !== n.id ? old : undefined;
    };
    const leaving = before
      .filter(n => !now.has(n.id) && !nowKeys.has(keyOf(n, beforeMain)))
      .map(n => ({
        ...n,
        className: 'canvas-exiting',
        draggable: false,
        selectable: false,
        style: { ...n.style, pointerEvents: 'none' as const },
      }));
    // Two expressions that share a table name share its id too (`t`), so
    // a switch hands the id from one table to the other. That is not a move:
    // the card jumps to the other table's place without sliding
    // (`canvas-swap`) and lights up there, while the one left is drawn
    // under its other name (`x<block>:t`) and dims where it stands.
    const beforeById = new Map(before.map(n => [n.id, n]));
    const swapped = (n: CanvasNode) => {
      const old = beforeById.get(n.id);
      return !!old && keyOf(old, beforeMain) !== keyOf(n, canvasStore.mainBlock);
    };
    let swaps = false;
    setNodes([
      ...leaving,
      ...derivedNodes.map(n => {
        if (swapped(n)) {
          swaps = true;
          return { ...n, className: [n.className, 'canvas-lighting canvas-swap'].filter(Boolean).join(' ') };
        }
        if (was.has(n.id)) return n;
        const old = renamed(n);
        const motion = !old ? 'canvas-entering' : otherExpressionOf(n.id) === null ? 'canvas-lighting' : 'canvas-dimming';
        return { ...n, className: [n.className, motion].filter(Boolean).join(' ') };
      }),
    ]);
    if (leaving.length === 0 && !swaps) return;
    // Afterwards, nodes that left go, and a swapped card moves smoothly again.
    const t = setTimeout(
      () =>
        setNodes(ns =>
          ns
            .filter(n => n.className !== 'canvas-exiting')
            .map(n =>
              n.className?.includes('canvas-swap')
                ? { ...n, className: n.className.replace(/\s*canvas-swap/, '').trim() || undefined }
                : n,
            ),
        ),
      NESTED_MOTION_MS,
    );
    return () => clearTimeout(t);
  }, [derivedNodes, setNodes]);

  // A new graph fits the view to it. A view the user moved to themselves
  // stays, like a dragged table: the graph then only pans the table the
  // keyboard is on (often the one just added) into it. Reset layout forgets
  // the user's view and fits again.
  //
  // With every expression shown, the fit takes them all in when they fit at
  // the smallest zoom. When they don't, it fits the one worked on, and the
  // others show at its sides: fitting them all would leave it off the edge.
  const fitGraph = () => {
    const area = graphArea.current;
    const frame = canvasStore.showsAllExpressions
      ? reactFlowInstance.getNode(`frame:${canvasStore.mainBlock}`)
      : undefined;
    if (frame && area) {
      const all = getRectOfNodes(reactFlowInstance.getNodes());
      const zoom = Math.min(area.clientWidth / all.width, area.clientHeight / all.height) * 0.9;
      // Capped, so the neighbours still show at its sides.
      if (zoom < MIN_ZOOM) return reactFlowInstance.fitView({ duration: 200, nodes: [frame], maxZoom: 0.8 });
    }
    reactFlowInstance.fitView({ duration: 200 });
  };
  // Switching to another expression never changes the zoom: it is the
  // user's. A click (on the canvas, or a chip) leaves the view where it is.
  // Only `]`/`[` pans, as far as it takes to bring the expression into view:
  // with every expression shown its frame, else its table the keyboard is on.
  const panToExpression = () => {
    const area = graphArea.current;
    const frame = canvasStore.showsAllExpressions
      ? reactFlowInstance.getNode(`frame:${canvasStore.mainBlock}`)
      : undefined;
    let next: ReturnType<typeof intoView> = null;
    if (frame && area) {
      const data = frame.data as { width: number; height: number };
      next = intoView({
        node: { ...frame.position, width: frame.width ?? data.width, height: frame.height ?? data.height },
        width: area.clientWidth,
        height: area.clientHeight,
        current: reactFlowInstance.getViewport(),
      });
    } else next = focusIntoView(reactFlowInstance, canvasStore, graphArea);
    if (next) reactFlowInstance.setViewport(next, { duration: 300 });
  };
  const lastBlock = useRef(canvasStore.mainBlock);
  useEffect(() => {
    if (derivedNodes.length === 0) return;
    const switched = lastBlock.current !== canvasStore.mainBlock;
    lastBlock.current = canvasStore.mainBlock;
    const byKey = canvasStore.takeSteppedByKey();
    const t = setTimeout(() => {
      // Under an open bar list, the graph keeps clear of it instead (useRoomForBarList).
      if (room.listOpen) return room.makeRoom();
      if (switched) return byKey ? panToExpression() : undefined;
      const view = canvasStore.userView;
      if (!view) return fitGraph();
      const next = focusIntoView(reactFlowInstance, canvasStore, graphArea);
      if (next) reactFlowInstance.setViewport(next, { duration: 200 });
    }, 50);
    return () => clearTimeout(t);
    // Switching to another query block refits too, whatever its node count.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [derivedNodes.length, canvasGraph.edges.length, recenterRequestCount, canvasStore.layoutResets, canvasStore.mainBlock]);

  // The table the keyboard is on stays in view: moving between tables walks
  // the view along with them, panning as little as it takes, at the same
  // zoom (into-view.ts). Under an open bar list, useRoomForBarList decides.
  const focused = canvasStore.focusedAlias;
  useEffect(() => {
    if (room.listOpen) return;
    const next = focusIntoView(reactFlowInstance, canvasStore, graphArea);
    if (next) reactFlowInstance.setViewport(next, { duration: 200 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focused]);

  // A pan or zoom of the user's own (it has an event; the canvas's own moves
  // don't) is kept, like a dragged table.
  const onMoveEnd = useCallback(
    (event: unknown, viewport: { x: number; y: number; zoom: number }) => {
      if (event) canvasStore.setUserView(viewport);
    },
    [canvasStore],
  );

  const onNodeDragStop = (_e: React.MouseEvent, node: CanvasNode) => {
    if (node.type === 'table-node' || node.type === 'lineage-node') {
      canvasStore.setNodePosition(node.id, node.position);
    }
  };

  // A click selects a table, and Shift+drag over empty canvas selects
  // several. A plain drag over empty canvas pans (the ReactFlow props below).
  const onSelectionChange = useCallback(
    ({ nodes }: { nodes: Node[] }) => {
      // A checkpoint's node isn't a table: the multi-select toolbar's bulk
      // actions don't apply to it.
      canvasStore.setSelectedAliases(
        nodes.filter(n => n.type === 'table-node' && !(n.data as CanvasTableNodeData).checkpoint).map(n => n.id),
      );
    },
    [canvasStore],
  );

  // Right-click is a pan gesture now, not a context-menu trigger - suppress
  // the browser's native menu so it doesn't pop up mid-drag/on release.
  const suppressContextMenu = (e: React.MouseEvent) => e.preventDefault();

  // Orthogonal "trace" routing (sharp right-angle bends, no curve) instead
  // of ReactFlow's default bezier - the signature move of the schematic
  // redesign: a database's tables and joins are discrete, structured
  // things, not an organic flow, so the edges read that way too. The
  // square pins on TableNode (RelationDots) are where these traces
  // "solder" onto a node, the same visual idea carried through both.
  // `unresolved` (relation === null - pipeline.md) gets its own distinct
  // color from `uncertain` (a heuristic/synthetic-resolved join - a real,
  // working join that just isn't backed by a real FK constraint) - these
  // are different kinds of "not quite right" (one is broken, one is just a
  // guess worth double-checking) and
  // sharing a color would blur that. A plain, fully-resolved join is
  // deliberately NOT drawn in the accent color, unlike those two - the
  // accent is reserved for TraceEdge.tsx's own join-type icon now (see its
  // comment), so an ordinary working join reads as quiet structure (same
  // neutral tone as a node's own border) and only something worth a
  // second look (broken, or a guess) or something clickable (the icon)
  // draws the eye.
  // Memoized on the graph's edges: the list is new only when the graph is.
  const edges = useMemo(() => canvasGraph.edges.map(e => {
    // The lineage strip's arrows: one block is made from another. A curve
    // with an arrowhead, dashed in the nested-query colour, so it never
    // reads as a join's square trace (see LineageEdge.tsx).
    if (e.derivation) {
      return { ...e, selectable: false, focusable: false, type: 'lineage', data: { use: e.derivation } };
    }
    // Edges are a derived, read-only rendering of the joins in ast.joins -
    // there's no gesture that does anything with a ReactFlow-*selected*
    // edge, so letting them be clickable/selectable at all was just a way to
    // end up with an inert highlighted edge and no idea why. The join-type
    // pill (TraceEdge.tsx's own EdgeLabelRenderer overlay) still opens a
    // picker on click - that's handled entirely on the overlay's own
    // onClick, bypassing ReactFlow's selection machinery altogether, so it
    // doesn't need selectable/focusable to be true.
    const base = {
      ...e,
      selectable: false,
      focusable: false,
      type: 'trace',
      style: { stroke: 'var(--canvas-node-border)', strokeWidth: 1.5 },
      // ReactFlow only forwards an edge's own recognized fields (id/source/
      // target/style/markerEnd/...) to its custom edge component - the rest
      // of `...e` above (joinType, joinTargetAlias, unresolved, uncertain)
      // never reaches TraceEdge.tsx as props. `unresolved`/`uncertain` never
      // needed to (only the style computed below does); joinType/
      // joinTargetAlias do, via the one field ReactFlow does pass through.
      data: { joinType: e.joinType, joinTargetAlias: e.joinTargetAlias },
    };
    if (e.unresolved) {
      return {
        ...base,
        style: { ...base.style, stroke: 'var(--canvas-trace-unresolved)', strokeDasharray: '4 4' },
      };
    }
    if (e.uncertain) {
      return {
        ...base,
        style: { ...base.style, stroke: 'var(--canvas-trace-uncertain)', strokeDasharray: '4 4' },
      };
    }
    return base;
  }), [canvasGraph.edges]);

  // Another expression's joins: a plain line, with no join-type icon to
  // click, dimmed with its tables (`.canvas-other-expression` in globals.css).
  const otherEdges = useMemo(
    () =>
      others.edges.map(e => ({
        ...e,
        selectable: false,
        focusable: false,
        type: e.derivation ? 'lineage' : 'trace',
        className: 'canvas-other-expression',
        style: { stroke: 'var(--canvas-node-border)', strokeWidth: 1.5 },
        data: e.derivation ? { use: e.derivation } : {},
      })),
    [others.edges],
  );
  const allEdges = useMemo(() => [...otherEdges, ...edges], [otherEdges, edges]);
  const hovered = canvasStore.hoveredExpression;

  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        background: 'var(--canvas-bg)',
      }}
    >
      {/* Hovering another expression lifts all of it: its nodes' ids share a prefix. */}
      {hovered !== null && (
        <style>{`.canvas-flow .react-flow__node.canvas-other-expression[data-id^="${otherExpressionId(hovered, '')}"] { opacity: 0.75; }`}</style>
      )}
      {!canvasGraph.parsing && canvasStore.isConnecting && (
        <Banner variant="info">Connecting…</Banner>
      )}
      {/* No banner while the database can't be reached: nothing is wrong
          with the expression, and the band above the results says why, once
          (ErrorMessage.tsx). */}
      {!canvasGraph.parsing &&
        !canvasStore.isConnecting &&
        !canvasStore.session.databaseUnreachable && <Banner>Not parsing - showing last valid graph</Banner>}
      {/* What this query is for, in the author's own words - see PineDoc.tsx.
          Outside the graph wrapper below on purpose, so it stays legible at
          full opacity even while the graph is dimmed for a parse failure:
          that is exactly when knowing what the query was meant to do is
          worth most. */}
      <PineDoc canvasStore={canvasStore} />
      <CanvasVariables canvasStore={canvasStore} />
      <div
        ref={graphArea}
        style={{
          width: '100%',
          // The graph ends above the operation bar, so the bar never covers a node.
          height: canvasStore.operationAnchor ? `calc(100% - ${operationBarSpace}px)` : '100%',
          opacity: canvasGraph.parsing ? 1 : 0.4,
          pointerEvents: canvasGraph.parsing ? 'auto' : 'none',
        }}
      >
        <ReactFlow
          className="canvas-flow"
          nodes={nodes}
          edges={allEdges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onNodeDragStop={onNodeDragStop}
          onMoveStart={room.onMoveStart}
          onMoveEnd={onMoveEnd}
          onSelectionChange={onSelectionChange}
          onNodeClick={onNodeClick}
          onNodeMouseEnter={onNodeMouseEnter}
          onNodeMouseLeave={onNodeMouseLeave}
          onPaneContextMenu={suppressContextMenu}
          onNodeContextMenu={suppressContextMenu}
          connectionLineType={ConnectionLineType.Bezier}
          nodesConnectable={false}
          elementsSelectable={true}
          deleteKeyCode={null}
          // The new keyboard-focus/navigation layer (useCanvasKeybindings)
          // replaces reactflow's own native keyboard handling rather than
          // living alongside it - the same call this app already made for
          // the classic graph view (see session.ts's tabCycleRequestCount
          // comment: "React Flow makes every node/edge natively tabbable,
          // which is what this replaces"). Confirmed in reactflow's own
          // source (@reactflow/core's arrowKeyDiffs handling): with
          // `nodesFocusable` at its true default, an arrow key fired at a
          // node that's both draggable and (box-)selected nudges its x/y -
          // a real collision with j/k/arrow-driven focus navigation, not a
          // hypothetical one. `disableKeyboardA11y` turns off the matching
          // pane-level arrow-key handling for the same reason.
          nodesFocusable={false}
          disableKeyboardA11y
          minZoom={MIN_ZOOM}
          maxZoom={MAX_ZOOM}
          // Moving around works as in Miro's hand tool. Dragging empty canvas
          // with the left or the right button pans it; dragging a table
          // still moves the table. The scroll wheel zooms, and a pinch on a
          // trackpad too. Shift+drag over empty canvas selects several
          // tables (ReactFlow's default selection key).
          panOnDrag={[0, 2]}
          zoomOnScroll
          zoomOnPinch
          // Handles the initial fit on mount - ReactFlow does this itself
          // once node dimensions are actually measured, which is more
          // reliable than the manual setTimeout-based fitView below for the
          // "just switched back to this view, nothing's been measured yet"
          // case (confirmed: switching away and back left the graph pinned
          // at the top-left instead of centered - a fresh mount, with a
          // graph already restored from the session's expression, is
          // exactly the case the effect's fixed 50ms delay was too early
          // for). The effect still does the work for later node/edge count
          // changes, where dimensions are already known.
          fitView
          proOptions={{ hideAttribution: true }}
        >
          {/* The blueprint grid - a faint dot lattice, the backdrop every
              schematic is drawn on. Dots (not lines/cross) read as graph
              paper rather than a spreadsheet or literal ruled page. */}
          <Background
            variant={BackgroundVariant.Dots}
            gap={16}
            size={1}
            color="var(--canvas-grid-dot)"
          />
        </ReactFlow>
      </div>
      {/* In a portal on <body>: the canvas pane clips what overflows it, so
          a popover opened near its edge was cut off. Context still reaches
          it through the portal. */}
      <Portal>
        <Picker />
      </Portal>
      <CanvasToolbar canvasStore={canvasStore} extraAction={toolbarExtraAction} />
      <OperationBar canvasStore={canvasStore} />
      <MultiSelectToolbar canvasStore={canvasStore} />
    </div>
  );
});

interface CanvasProps {
  sessionId: string;
  /** An extra icon appended to the top-left toolbar, past undo/redo -
   * currently only ever NewLayoutView's orientation toggle. Optional since
   * Canvas itself doesn't otherwise know anything about the layout using
   * it. */
  toolbarExtraAction?: CanvasToolbarExtraAction;
  /**
   * Bump this (any change, not the value itself, is what matters - same
   * convention as session.tabCycleRequestCount) to force a re-fit/re-center
   * of the graph, e.g. after New Layout's orientation toggle resizes the
   * canvas pane's container. ReactFlow doesn't re-center on its own when its
   * container's size changes - only on node/edge count changes (see the
   * effect below) - so a pane resize otherwise leaves the graph off-center
   * or partly cut off until the next edit.
   */
  recenterRequestCount?: number;
}

const Canvas: React.FC<CanvasProps> = observer(({ sessionId, toolbarExtraAction, recenterRequestCount }) => {
  const { global } = useStores();
  const session = global.getSession(sessionId);
  const canvasStore = useMemo(() => session.getCanvasStore(), [session]);
  useEffect(() => canvasStore.start(), [canvasStore]);
  const zoomRef = useRef<(direction: 1 | -1) => void>();
  const zoom = useCallback((direction: 1 | -1) => zoomRef.current?.(direction), []);
  useCanvasKeybindings({ canvasStore, session, global, zoom });

  return (
    <CanvasStoreContext.Provider value={canvasStore}>
      <ReactFlowProvider>
        <Flow
          canvasStore={canvasStore}
          toolbarExtraAction={toolbarExtraAction}
          recenterRequestCount={recenterRequestCount}
          zoomRef={zoomRef}
        />
      </ReactFlowProvider>
    </CanvasStoreContext.Provider>
  );
});

export default Canvas;
