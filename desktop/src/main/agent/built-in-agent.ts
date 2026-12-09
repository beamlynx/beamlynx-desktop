// The agent built into the app: the person asks about their data in a tab,
// and Claude answers with the same tools an outside agent gets.
//
// It uses the person's own Anthropic API key (api-key.ts). Each conversation
// starts its own `beamlynx --mcp` relay, exactly as Claude Code would, and
// is an MCP client of it. So everything an outside agent goes through
// applies unchanged: only databases with agent access on, their masking,
// the results as format.ts writes them, and every call on the timeline. The
// relay takes the conversation's id as its investigation id, so the
// conversation and its timeline share one tab.
//
// Conversations live in memory and end when the app quits.
//
// The Anthropic SDK and the MCP client load with the first message, so an
// app that never uses this doesn't pay for them at start-up.
import type Anthropic from '@anthropic-ai/sdk';
import type { BetaMessageParam, BetaTool } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { randomUUID } from 'crypto';
import { app, BrowserWindow, ipcMain } from 'electron';
import { INVESTIGATION_ENV } from '../mcp/investigations';
import { getLaunchPath } from '../resources';
import { clearApiKey, getApiKey, getApiKeyStatus, setApiKey } from './api-key';
import { runTurn, type ToolOutcome, type TurnEnd } from './chat-turn';

const MODEL = 'claude-opus-5-5';
// Room for a long answer. Replies are streamed, so a big limit can't time out.
const MAX_TOKENS = 32000;
// Questions about data are mostly a few queries and a short answer. Medium
// keeps a chat quick and the person's bill low; Opus 5.5 defaults to it too,
// set here so it doesn't change under us.
const EFFORT = 'medium';
// A declined reply is retried on the model Anthropic picks for the kind of
// refusal, inside the same call.
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
// propose_policy_change waits up to 10 minutes for the person's answer.
const TOOL_TIMEOUT_MS = 11 * 60 * 1000;
// A relay is a whole Electron process. One whose conversation has been
// quiet this long is stopped; the next message starts it again.
const IDLE_MS = 15 * 60 * 1000;

const ABOUT_THE_APP = `You are the agent built into Beamlynx, a desktop app for exploring databases. The person
talks to you in a tab of the app. Each query you run shows in that tab's timeline, with its result,
so you don't need to repeat rows they can already see.

Answer the person's question about their data. Keep your messages short: say what you found, and
the number or the few rows that answer it. Use plain text; the chat shows no Markdown. The tab
already shows the person's message as the question, so don't call set_question. Do call
note_finding for what you learn.

What follows are the instructions of Beamlynx's tools, which you reach as an MCP client.`;

type Conversation = {
  id: string;
  history: BetaMessageParam[];
  mcp: Client | null;
  tools: BetaTool[];
  system: string;
  turn: AbortController | null;
  idle: NodeJS.Timeout | null;
};

function stopRelay(conversation: Conversation): void {
  const client = conversation.mcp;
  conversation.mcp = null;
  client?.close().catch(() => undefined);
}

const conversations = new Map<string, Conversation>();
let getWindow: () => BrowserWindow | null = () => null;

type AgentEvent =
  | { investigationId: string; kind: 'text'; text: string }
  | { investigationId: string; kind: 'busy'; busy: true }
  | { investigationId: string; kind: 'busy'; busy: false; end?: TurnEnd; error?: string };

function emit(event: AgentEvent): void {
  const webContents = getWindow()?.webContents;
  if (webContents && !webContents.isDestroyed()) webContents.send('agent:event', event);
}

// The relay, started the way the Agent page tells people to start it
// (mcp:get-setup-info in index.ts).
function relayCommand(): { command: string; args: string[] } {
  return app.isPackaged
    ? { command: getLaunchPath(), args: ['--mcp'] }
    : { command: process.execPath, args: [app.getAppPath(), '--mcp'] };
}

async function connect(conversation: Conversation): Promise<Client> {
  if (conversation.mcp) return conversation.mcp;
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  env[INVESTIGATION_ENV] = conversation.id;
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const client = new Client({ name: 'beamlynx-built-in-agent', version: app.getVersion() });
  // A relay that exits, on its own or after IDLE_MS, is started again with
  // the next message. Its tools and instructions come back the same, so the
  // conversation goes on where it was.
  client.onclose = () => {
    if (conversation.mcp === client) conversation.mcp = null;
  };
  await client.connect(new StdioClientTransport({ ...relayCommand(), env, stderr: 'ignore' }));
  const { tools } = await client.listTools();
  // Sorted, so the tools are the same bytes on every call and stay cached.
  conversation.tools = [...tools]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(t => ({ name: t.name, description: t.description ?? '', input_schema: t.inputSchema as BetaTool['input_schema'] }));
  conversation.system = `${ABOUT_THE_APP}\n\n${client.getInstructions() ?? ''}`;
  conversation.mcp = client;
  return client;
}

async function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<ToolOutcome> {
  const result = await client.callTool({ name, arguments: args }, undefined, { signal, timeout: TOOL_TIMEOUT_MS });
  const content = Array.isArray(result.content) ? result.content : [];
  const text = content
    .map(c => (c && typeof c === 'object' && c.type === 'text' ? String(c.text) : ''))
    .filter(Boolean)
    .join('\n\n');
  return { text: text || '(no output)', isError: result.isError === true };
}

// What went wrong, in words the person can act on.
function describeError(e: unknown, Anthropic: typeof import('@anthropic-ai/sdk').default | undefined): string {
  if (!Anthropic) return e instanceof Error ? e.message : String(e);
  if (e instanceof Anthropic.AuthenticationError) {
    return 'Anthropic refused the API key. Check it under Agent → Setup.';
  }
  if (e instanceof Anthropic.PermissionDeniedError) {
    return `Anthropic refused the request: ${e.message}`;
  }
  if (e instanceof Anthropic.RateLimitError) {
    return 'Anthropic is limiting requests for this API key. Wait a minute, then try again.';
  }
  if (e instanceof Anthropic.APIConnectionError) {
    return "Couldn't reach Anthropic. Check the internet connection, then try again.";
  }
  if (e instanceof Anthropic.APIError) return `Anthropic answered with an error: ${e.message}`;
  return e instanceof Error ? e.message : String(e);
}

async function send(conversation: Conversation, text: string): Promise<void> {
  const apiKey = getApiKey();
  if (!apiKey) {
    emit({ investigationId: conversation.id, kind: 'busy', busy: false, error: 'Add your Anthropic API key under Agent → Setup first.' });
    return;
  }
  const turn = new AbortController();
  conversation.turn = turn;
  if (conversation.idle) clearTimeout(conversation.idle);
  conversation.idle = null;
  emit({ investigationId: conversation.id, kind: 'busy', busy: true });
  let sdk: typeof Anthropic | undefined;
  try {
    sdk = (await import('@anthropic-ai/sdk')).default;
    // Started before the first model call: the tools and instructions are
    // part of every request.
    await connect(conversation);
    const anthropic = new sdk({ apiKey });
    const end = await runTurn(
      conversation.history,
      text,
      {
        send: (messages, signal) =>
          anthropic.beta.messages
            .stream(
              {
                model: MODEL,
                max_tokens: MAX_TOKENS,
                output_config: { effort: EFFORT },
                betas: [FALLBACK_BETA],
                fallbacks: 'default',
                // Caches the conversation so far: each call resends it.
                cache_control: { type: 'ephemeral' },
                system: conversation.system,
                tools: conversation.tools,
                messages,
              },
              { signal },
            )
            .finalMessage(),
        // A relay that exited mid-turn is started again for the next call.
        callTool: async (name, args, signal) => callTool(await connect(conversation), name, args, signal),
        onText: t => emit({ investigationId: conversation.id, kind: 'text', text: t }),
      },
      turn.signal,
    );
    emit({ investigationId: conversation.id, kind: 'busy', busy: false, end });
  } catch (e) {
    emit({ investigationId: conversation.id, kind: 'busy', busy: false, error: describeError(e, sdk) });
  } finally {
    if (conversation.turn === turn) {
      conversation.turn = null;
      conversation.idle = setTimeout(() => {
        conversation.idle = null;
        if (!conversation.turn) stopRelay(conversation);
      }, IDLE_MS);
      conversation.idle.unref();
    }
  }
}

function close(id: string): void {
  const conversation = conversations.get(id);
  if (!conversation) return;
  conversation.turn?.abort();
  if (conversation.idle) clearTimeout(conversation.idle);
  stopRelay(conversation);
  conversations.delete(id);
}

export function closeAllConversations(): void {
  for (const id of [...conversations.keys()]) close(id);
}

export function registerBuiltInAgentIpc(window: () => BrowserWindow | null): void {
  getWindow = window;
  ipcMain.handle('agent:key-status', () => getApiKeyStatus());
  ipcMain.handle('agent:set-key', (_event, key: unknown) => (typeof key === 'string' ? setApiKey(key) : getApiKeyStatus()));
  ipcMain.handle('agent:clear-key', () => {
    closeAllConversations();
    return clearApiKey();
  });
  // A new conversation. Its relay starts with the first message.
  ipcMain.handle('agent:start', () => {
    const id = randomUUID();
    conversations.set(id, { id, history: [], mcp: null, tools: [], system: '', turn: null, idle: null });
    return { investigationId: id };
  });
  // False when the conversation is gone (the app restarted) or busy.
  ipcMain.handle('agent:send', (_event, id: unknown, text: unknown) => {
    const conversation = typeof id === 'string' ? conversations.get(id) : undefined;
    if (!conversation || conversation.turn || typeof text !== 'string' || !text.trim()) return false;
    void send(conversation, text.trim().slice(0, 20000));
    return true;
  });
  ipcMain.handle('agent:stop', (_event, id: unknown) => {
    if (typeof id === 'string') conversations.get(id)?.turn?.abort();
  });
  ipcMain.handle('agent:close', (_event, id: unknown) => {
    if (typeof id === 'string') close(id);
  });
}
