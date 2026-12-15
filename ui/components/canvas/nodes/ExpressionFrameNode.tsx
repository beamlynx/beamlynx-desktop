import React from 'react';
import { observer } from 'mobx-react-lite';
import { NodeProps } from 'reactflow';
import { CanvasExpressionFrameNodeData } from '../../../store/canvas/canvas.model';
import { useCanvasStore } from '../canvas-context';

/**
 * With every expression shown (store/canvas/all-expressions.ts), the box
 * around one expression's graph. Its label is the expression's chip label in
 * the strip: its number, or `|= name`.
 *
 * The frame shows no outline at rest (styles/globals.css): the gaps between
 * expressions group them. Switching to an expression outlines its frame for
 * a moment (`flash`). Another expression's tables are dimmed
 * (`.canvas-other-expression`). A click anywhere on another expression works
 * on it instead, as its chip in the strip does. Hovering it lifts the whole
 * expression (Canvas.tsx) and outlines it faintly (`hovered`), so you see
 * what the click will bring forward.
 *
 * Behind everything (zIndex -2), with no fill, so the tables read as always.
 * The working expression's frame lets every click through, so rubber-band
 * selection starts anywhere inside it.
 */
const ExpressionFrameNode: React.FC<NodeProps<CanvasExpressionFrameNodeData>> = observer(({ data }) => {
  const canvasStore = useCanvasStore();
  return (
    <div
      data-testid={`expression-frame-${data.block}`}
      className={[
        'expression-frame',
        data.active && 'flash',
        !data.active && canvasStore.hoveredExpression === data.block && 'hovered',
      ]
        .filter(Boolean)
        .join(' ')}
      title={data.active ? undefined : 'Work on this expression. [ and ] step through them'}
      onMouseEnter={() => !data.active && canvasStore.setHoveredExpression(data.block)}
      onMouseLeave={() => !data.active && canvasStore.setHoveredExpression(null)}
      style={{
        width: data.width,
        height: data.height,
        boxSizing: 'border-box',
        pointerEvents: data.active ? 'none' : 'auto',
        cursor: data.active ? 'default' : 'pointer',
      }}
    >
      <div
        style={{
          padding: '4px 10px',
          fontFamily: 'var(--canvas-font)',
          fontSize: 'calc(11px * var(--text-scale, 1))',
          fontWeight: 600,
          whiteSpace: 'nowrap',
          color: data.active ? 'var(--canvas-text)' : 'var(--canvas-text-dim)',
        }}
      >
        {data.label}
      </div>
    </div>
  );
});

export default ExpressionFrameNode;
