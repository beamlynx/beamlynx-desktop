// One turn of a conversation with the app's own agent: the person's message,
// then as many model calls and tool calls as the answer takes.
//
// Kept free of Electron and of the network, so tests can drive it with a fake
// model and fake tools. built-in-agent.ts gives it the real ones: Claude
// through the Anthropic SDK, and Beamlynx's own MCP tools through a relay.
//
// The history only grows. Each reply is kept whole, thinking blocks
// included, because the API checks that earlier turns come back unchanged.
import type {
  BetaContentBlock,
  BetaMessage,
  BetaMessageParam,
  BetaTextBlockParam,
  BetaToolResultBlockParam,
  BetaToolUseBlock,
} from '@anthropic-ai/sdk/resources/beta/messages/messages';

// More than any real question needs. It stops a model that keeps calling
// tools without getting anywhere.
export const MAX_MODEL_CALLS = 40;

export type ToolOutcome = { text: string; isError: boolean };

export type ChatTurnDeps = {
  /** One model call over the whole history. */
  send: (messages: BetaMessageParam[], signal: AbortSignal) => Promise<BetaMessage>;
  /** One tool call. Its errors become an error result, which the model reads. */
  callTool: (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<ToolOutcome>;
  /** The model's words, as each reply arrives. */
  onText: (text: string) => void;
};

/**
 * How the turn ended.
 * - done: the model answered.
 * - cancelled: the person pressed Stop.
 * - refusal: the model declined to go on.
 * - max_tokens: a reply was cut off. Its tool calls didn't run.
 * - too_many_calls: MAX_MODEL_CALLS was reached.
 */
export type TurnEnd = 'done' | 'cancelled' | 'refusal' | 'max_tokens' | 'too_many_calls';

const NOT_RUN = 'This tool call did not run: the turn ended first.';

function toolUses(content: BetaMessageParam['content'] | BetaContentBlock[]): BetaToolUseBlock[] {
  if (typeof content === 'string') return [];
  return (content as { type: string }[]).filter((b): b is BetaToolUseBlock => b.type === 'tool_use');
}

function unanswered(history: BetaMessageParam[]): BetaToolUseBlock[] {
  const last = history[history.length - 1];
  return last?.role === 'assistant' ? toolUses(last.content) : [];
}

const errorResult = (id: string, text: string): BetaToolResultBlockParam => ({
  type: 'tool_result',
  tool_use_id: id,
  content: text,
  is_error: true,
});

/**
 * Runs one turn, adding to `history` in place. Returns how it ended.
 * Throws when the model can't be reached; what was added before stays.
 */
export async function runTurn(
  history: BetaMessageParam[],
  userText: string,
  deps: ChatTurnDeps,
  signal: AbortSignal,
): Promise<TurnEnd> {
  // A turn that ended between a tool call and its result left calls without
  // an answer. The API refuses a history like that, so they are answered
  // here, in the same message as the person's words.
  const owed = unanswered(history).map(t => errorResult(t.id, NOT_RUN));
  const text: BetaTextBlockParam = { type: 'text', text: userText };
  history.push({ role: 'user', content: owed.length ? [...owed, text] : userText });

  for (let calls = 0; calls < MAX_MODEL_CALLS; calls++) {
    if (signal.aborted) return 'cancelled';
    let reply: BetaMessage;
    try {
      reply = await deps.send(history, signal);
    } catch (e) {
      if (signal.aborted) return 'cancelled';
      throw e;
    }
    history.push({ role: 'assistant', content: reply.content });

    for (const block of reply.content) {
      if (block.type === 'text' && block.text.trim()) deps.onText(block.text);
    }

    // A refused or cut-off reply may end in half a tool call. None of its
    // calls run; the next turn answers them as not run.
    if (reply.stop_reason === 'refusal') return 'refusal';
    if (reply.stop_reason === 'max_tokens') return 'max_tokens';

    const uses = toolUses(reply.content);
    if (uses.length === 0) return 'done';

    // Every call gets its result in one message, as the API expects. A call
    // cut short by Stop is answered as not run.
    const results: BetaToolResultBlockParam[] = [];
    for (const use of uses) {
      if (signal.aborted) {
        results.push(errorResult(use.id, NOT_RUN));
        continue;
      }
      const args = use.input && typeof use.input === 'object' ? (use.input as Record<string, unknown>) : {};
      try {
        const outcome = await deps.callTool(use.name, args, signal);
        results.push({ type: 'tool_result', tool_use_id: use.id, content: outcome.text, is_error: outcome.isError });
      } catch (e) {
        results.push(errorResult(use.id, signal.aborted ? NOT_RUN : e instanceof Error ? e.message : String(e)));
      }
    }
    history.push({ role: 'user', content: results });
    if (signal.aborted) return 'cancelled';
  }
  return 'too_many_calls';
}
