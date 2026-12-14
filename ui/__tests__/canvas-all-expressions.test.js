// Every expression of a tab on one canvas (store/canvas/all-expressions.ts):
// the one the canvas works on stays where it is, the others sit beside it in
// the tab's order, each in a frame. The ASTs are pine-lang's own /build
// output (fixtures/named-block-asts.json).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const asts = require('./fixtures/named-block-asts.json');
const { buildCanvasGraph, nodeBox } = require('../store/canvas/layout.ts');
const { lineageOf } = require('../store/canvas/lineage.ts');
const { otherExpressionsLayout } = require('../store/canvas/all-expressions.ts');
const { otherExpressionOf } = require('../store/canvas/canvas.model.ts');
const { KEYBINDINGS, keybindingMatches } = require('../utils/keybindings.ts');

const texts = ['company as c | where: id = 1 | limit: 10 |= top', 'top | employee as e'];
const lineage = active => lineageOf(texts.map((text, k) => ({ name: k === 0 ? 'top' : null, text })), active);

const right = nodes => Math.max(...nodes.map(n => nodeBox(n).x + nodeBox(n).width));
const left = nodes => Math.min(...nodes.map(n => nodeBox(n).x));

test('an earlier expression sits to the left of the one worked on, which does not move', () => {
  const main = buildCanvasGraph(asts.main, {}, undefined, [], lineage(1));
  const before = main.nodes.map(n => ({ ...n.position }));
  const others = otherExpressionsLayout(main, 1, [
    { label: '|= top', graph: buildCanvasGraph(asts.block, {}) },
    { label: '2', graph: null },
  ]);
  assert.deepEqual(main.nodes.map(n => n.position), before);

  const drawn = others.nodes.filter(n => otherExpressionOf(n.id) === 0);
  assert.ok(drawn.length > 0);
  assert.ok(drawn.every(n => n.className === 'canvas-other-expression' && !n.draggable && !n.selectable));
  const mainTables = main.nodes.filter(n => n.type !== 'lineage-node');
  assert.ok(right(drawn) < left(mainTables));
  // Its joins name its own nodes.
  assert.ok(others.edges.every(e => otherExpressionOf(e.source) === 0 && otherExpressionOf(e.target) === 0));

  const frames = others.nodes.filter(n => n.type === 'expression-frame');
  assert.deepEqual(
    frames.map(f => [f.data.block, f.data.label, f.data.active]).sort(),
    [
      [0, '|= top', false],
      [1, '2', true],
    ],
  );
});

test('a later expression sits to the right, and one not built yet still gets a frame', () => {
  const main = buildCanvasGraph(asts.block, {}, undefined, [], lineage(0));
  const others = otherExpressionsLayout(main, 0, [
    { label: '|= top', graph: null },
    { label: '2', graph: null },
  ]);
  const frames = others.nodes.filter(n => n.type === 'expression-frame');
  const [first, second] = [0, 1].map(k => frames.find(f => f.data.block === k));
  assert.ok(second.position.x > first.position.x + first.data.width);
});

test('a tab with one expression shows nothing more', () => {
  const main = buildCanvasGraph(asts.block, {});
  assert.deepEqual(otherExpressionsLayout(main, 0, [{ label: '1', graph: null }]), {
    nodes: [],
    edges: [],
    stripShift: 0,
  });
});

test('? opens the shortcuts, as typed with Shift, but not with Ctrl', () => {
  const config = KEYBINDINGS.find(k => k.name === 'keyboard-shortcuts');
  const key = overrides => ({ code: 'Slash', key: '?', ctrlKey: false, metaKey: false, shiftKey: true, altKey: false, ...overrides });
  assert.ok(config.bareKey);
  assert.ok(keybindingMatches(config, key({})));
  assert.ok(!keybindingMatches(config, key({ ctrlKey: true })));
});
