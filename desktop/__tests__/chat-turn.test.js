// One turn of the app's own agent (src/main/agent/chat-turn.ts), with a fake
// model and fake tools. Runs against dist/; `npm test` builds first.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIST = path.join(__dirname, '..', 'dist', 'main', 'agent', 'chat-turn.js');
assert.ok(fs.existsSync(DIST), 'dist/main/agent/chat-turn.js is missing -- run `npm run build` first (npm test does).');
const { runTurn, MAX_MODEL_CALLS } = require(DIST);

const reply = (content, stop_reason) => ({ content, stop_reason });
const text = t => ({ type: 'text', text: t });
const use = (id, name, input = {}) => ({ type: 'tool_use', id, name, input });

// A model that gives these replies in order, and remembers what it was sent.
function fakeModel(replies) {
  const sent = [];
  return {
    sent,
    send: async messages => {
      sent.push(JSON.parse(JSON.stringify(messages)));
      const next = replies.shift();
      if (!next) throw new Error('no more replies');
      return typeof next === 'function' ? next() : next;
    },
  };
}

test('runs tool calls and answers with the model’s words', async () => {
  const model = fakeModel([
    reply([text('Looking.'), use('t1', 'run_query', { expression: 'user | count:' })], 'tool_use'),
    reply([text('There are 12 users.')], 'end_turn'),
  ]);
  const calls = [];
  const said = [];
  const history = [];
  const end = await runTurn(
    history,
    'How many users?',
    {
      send: model.send,
      callTool: async (name, args) => {
        calls.push([name, args]);
        return { text: '12', isError: false };
      },
      onText: t => said.push(t),
    },
    new AbortController().signal,
  );
  assert.equal(end, 'done');
  assert.deepEqual(calls, [['run_query', { expression: 'user | count:' }]]);
  assert.deepEqual(said, ['Looking.', 'There are 12 users.']);
  assert.deepEqual(
    history.map(m => m.role),
    ['user', 'assistant', 'user', 'assistant'],
  );
  assert.deepEqual(history[2].content, [{ type: 'tool_result', tool_use_id: 't1', content: '12', is_error: false }]);
});

test('earlier turns go back unchanged: the history only grows', async () => {
  const model = fakeModel([
    reply([{ type: 'thinking', thinking: '', signature: 'sig' }, text('Hi.')], 'end_turn'),
    reply([text('Again.')], 'end_turn'),
  ]);
  const history = [];
  const deps = { send: model.send, callTool: async () => ({ text: '', isError: false }), onText: () => {} };
  await runTurn(history, 'one', deps, new AbortController().signal);
  await runTurn(history, 'two', deps, new AbortController().signal);
  assert.deepEqual(model.sent[1].slice(0, 2), model.sent[0].concat([history[1]]));
  assert.deepEqual(history[1].content[0], { type: 'thinking', thinking: '', signature: 'sig' });
});

test('a tool that throws becomes an error result the model reads', async () => {
  const model = fakeModel([reply([use('t1', 'run_query')], 'tool_use'), reply([text('It failed.')], 'end_turn')]);
  const history = [];
  await runTurn(
    history,
    'q',
    {
      send: model.send,
      callTool: async () => {
        throw new Error('Connection "x" is not enabled for MCP access.');
      },
      onText: () => {},
    },
    new AbortController().signal,
  );
  assert.equal(history[2].content[0].is_error, true);
  assert.match(history[2].content[0].content, /not enabled/);
});

test('a refused or cut-off reply runs none of its tool calls; the next turn answers them', async () => {
  for (const stop of ['refusal', 'max_tokens']) {
    const model = fakeModel([reply([use('t1', 'run_query')], stop), reply([text('ok')], 'end_turn')]);
    let called = false;
    const history = [];
    const deps = {
      send: model.send,
      callTool: async () => {
        called = true;
        return { text: '', isError: false };
      },
      onText: () => {},
    };
    assert.equal(await runTurn(history, 'q', deps, new AbortController().signal), stop);
    assert.equal(called, false);
    await runTurn(history, 'next', deps, new AbortController().signal);
    const owed = history[2].content;
    assert.equal(owed[0].type, 'tool_result');
    assert.equal(owed[0].tool_use_id, 't1');
    assert.equal(owed[0].is_error, true);
    assert.deepEqual(owed[1], { type: 'text', text: 'next' });
  }
});

test('Stop during a model call ends the turn as cancelled', async () => {
  const stop = new AbortController();
  const model = fakeModel([
    () => {
      stop.abort();
      throw new Error('Request was aborted.');
    },
  ]);
  const history = [];
  const end = await runTurn(
    history,
    'q',
    { send: model.send, callTool: async () => ({ text: '', isError: false }), onText: () => {} },
    stop.signal,
  );
  assert.equal(end, 'cancelled');
  assert.deepEqual(history, [{ role: 'user', content: 'q' }]);
});

test('Stop during tool calls answers the rest as not run', async () => {
  const stop = new AbortController();
  const model = fakeModel([reply([use('a', 'x'), use('b', 'y')], 'tool_use')]);
  const history = [];
  const end = await runTurn(
    history,
    'q',
    {
      send: model.send,
      callTool: async () => {
        stop.abort();
        return { text: 'first', isError: false };
      },
      onText: () => {},
    },
    stop.signal,
  );
  assert.equal(end, 'cancelled');
  const results = history[2].content;
  assert.equal(results.length, 2);
  assert.equal(results[0].content, 'first');
  assert.equal(results[1].is_error, true);
});

test('a model that never stops calling tools is stopped', async () => {
  let n = 0;
  const history = [];
  const end = await runTurn(
    history,
    'q',
    {
      send: async () => reply([use(`t${++n}`, 'find_tables')], 'tool_use'),
      callTool: async () => ({ text: 'nothing', isError: false }),
      onText: () => {},
    },
    new AbortController().signal,
  );
  assert.equal(end, 'too_many_calls');
  assert.equal(n, MAX_MODEL_CALLS);
});

test('a model error is thrown, not swallowed', async () => {
  await assert.rejects(
    runTurn(
      [],
      'q',
      {
        send: async () => {
          throw new Error('401');
        },
        callTool: async () => ({ text: '', isError: false }),
        onText: () => {},
      },
      new AbortController().signal,
    ),
    /401/,
  );
});
