// A query that ends in a `|` with nothing after it. Pine reports the empty
// step as a table with no name yet (`x_2`), which nothing draws. The
// operation bar works on where the query goes on, so it must be the table
// before the `|`, or the bar hides itself.
//
// The ASTs are pine-lang's own, built against its test schema.
//
// Run with: node -r tsx/cjs --test __tests__
const { test } = require('node:test');
const assert = require('node:assert/strict');
const asts = require('./fixtures/trailing-pipe-asts.json');
const { Session } = require('../store/session.ts');
const { CanvasStore } = require('../store/canvas/canvas.store.ts');

const storeFor = expression => {
  const session = new Session('trailing-pipe', { connections: [], accessPolicies: [] });
  session.connectionId = 'conn-1';
  session.expression = expression;
  session.ast = asts[expression];
  return new CanvasStore(session);
};

test('a trailing | leaves the operation bar on the last table', () => {
  const store = storeFor('company as c | employee as e .company_id |');
  assert.equal(store.mainAst.current, 'x_2');
  assert.deepEqual(
    store.canvasGraph.nodes.filter(n => n.type === 'table-node').map(n => n.id),
    ['c', 'e'],
  );
  assert.equal(store.nextStepAlias, 'e');
  assert.equal(store.operationAnchor, 'e');
});

test('without the trailing |, the bar is on the same table', () => {
  const store = storeFor('company as c | employee as e .company_id');
  assert.equal(store.nextStepAlias, 'e');
  assert.equal(store.operationAnchor, 'e');
});
