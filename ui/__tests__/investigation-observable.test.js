const test = require('node:test');
const assert = require('node:assert');
const { autorun } = require('mobx');
const { Investigation } = require('../store/investigations');

test('the sidebar and timeline see the question when the agent sets it', () => {
  const investigation = new Investigation('a', 's');
  const seen = [];
  const stop = autorun(() => seen.push(investigation.question));
  investigation.apply({ id: 'q', tool: 'set_question', phase: 'start', at: Date.now(), detail: 'Why did signups drop?' });
  stop();
  assert.deepStrictEqual(seen, [undefined, 'Why did signups drop?']);
});

test('a conversation with the built-in agent: messages are steps, the person’s newest is the title', () => {
  const investigation = new Investigation('c', 's');
  const titles = [];
  const stop = autorun(() => titles.push(investigation.question));
  investigation.markBuiltIn();
  investigation.addMessage('user', '  How many orders last week?  ');
  investigation.addMessage('agent', 'There were 42.');
  investigation.addMessage('user', 'x'.repeat(200));
  investigation.addMessage('agent', '   ');
  stop();
  assert.strictEqual(investigation.builtIn, true);
  assert.deepStrictEqual(
    investigation.steps.map(s => [s.kind, s.by]),
    [['message', 'user'], ['message', 'agent'], ['message', 'user']],
  );
  assert.strictEqual(titles[1], 'How many orders last week?');
  assert.strictEqual(investigation.question.length, 120);
  assert.ok(investigation.question.endsWith('…'));
});

test('answering and why it stopped are observable', () => {
  const investigation = new Investigation('c', 's');
  const seen = [];
  const stop = autorun(() => seen.push([investigation.answering, investigation.problem]));
  investigation.setAnswering(true);
  investigation.setAnswering(false, 'Stopped.');
  stop();
  assert.deepStrictEqual(seen, [
    [false, undefined],
    [true, undefined],
    [false, 'Stopped.'],
  ]);
});

test('a built-in conversation keeps the person’s message as its question, whatever the agent sets', () => {
  const investigation = new Investigation('c', 's');
  investigation.markBuiltIn();
  investigation.addMessage('user', 'Which tenants churned?');
  investigation.apply({ id: 'q', tool: 'set_question', phase: 'start', at: Date.now(), detail: 'Churned tenants' });
  investigation.apply({ id: 'r', tool: 'run_query', phase: 'start', at: Date.now(), summary: 'q', question: 'Something else' });
  assert.strictEqual(investigation.question, 'Which tenants churned?');
  assert.deepStrictEqual(investigation.steps.map(s => s.kind), ['message']);
});
