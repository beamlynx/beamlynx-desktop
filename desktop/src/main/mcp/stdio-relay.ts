// The process an MCP client (Claude Code, Claude Desktop, or any other
// MCP-compatible agent) actually spawns (`command: <installed binary>,
// args: ["--mcp"]`). Deliberately a thin relay, not the thing doing real
// work: it never touches the connection whitelist or pine-lang directly
// (see control-plane-server.ts, which is the enforcement point precisely
// because a hand-rolled client could spawn this same relay and skip
// whatever checks lived here instead). All it does is make sure the real,
// visible GUI is up, then proxy MCP tool calls to its control-plane server.
//
// Thin as a *transport*, but not as an *interface*: what the agent reads is
// rendered by format.ts, never pine-lang's API response verbatim. Those
// responses are shaped for beamlynx-ui, which needs the whole AST to draw
// the relationship graph; an agent needs a ranked list of what it can type
// next. See format.ts for the measurements behind that.
//
// No `run_sql` tool exists here, on purpose, with no flag to add it back --
// see beamlynx-plans/completed/2026-08-15-mcp-server-and-url-scheme.md and
// beamlynx-ui's store/mcp-query.ts for the reasoning. The same rule runs
// the other way too: no tool output may contain SQL either (format.ts).
import { app } from 'electron';
import { spawn } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as path from 'path';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { readControlPlaneInfo } from '../launch-secrets';
import { CONTROL_PLANE_PORT } from '../ports';
import { getLaunchPath, getResourcesRoot } from '../resources';
import { SERVER_INSTRUCTIONS } from './instructions';
import { callContext, describeCall, outcomeOf, type AgentActivity } from './activity';
import { INVESTIGATION_ENV, INVESTIGATION_HEADER, investigationIdFrom } from './investigations';
import { proposeAndWait, type ControlPlaneRequest } from './policy-proposals';
import { readUtf8Body } from './read-body';
import {
  MAX_LIST_ITEMS,
  MAX_STRING_LENGTH,
  MAX_VARIABLES,
  sqlVariablesSchema,
  variablesSchema,
  type VariableValue,
} from './variables-schema';
import {
  formatCompletion,
  formatConnections,
  formatPolicy,
  formatRows,
  formatTableMatches,
} from './format';
import type { BuildResponse } from './format';

// How long a launch of the app may take, until its window can take work:
// the pine server's JVM boot plus loading the UI.
const GUI_LAUNCH_TIMEOUT_MS = 60000;

// How long a call waits for an app that is running but whose window is still
// loading or reloading, for example just after a restart. After that the call
// goes ahead, and the app answers that it isn't ready.
const WINDOW_READY_TIMEOUT_MS = 15000;

// Client-side timeouts for control-plane calls. The routes that wait on the
// page get render-bridge.ts's 60 s plus room to answer; the long-polls hold
// for 25 s (LONG_POLL_TIMEOUT_MS in control-plane-server.ts). Notes and
// activity are extras around a tool call, so they never hold one up.
const PAGE_REQUEST_TIMEOUT_MS = 70000;
const LONG_POLL_REQUEST_TIMEOUT_MS = 35000;
const SIDE_REQUEST_TIMEOUT_MS = 2000;

const NOT_RUNNING_MESSAGE =
  "Beamlynx isn't running, or is still starting. Call the tool again in a few seconds; it starts the app if needed.";

// This Claude session, as beamlynx knows it: made up when the relay starts,
// sent on every control-plane request. The app shows everything that comes
// with one id as one investigation (see investigations.ts). One relay process
// serves exactly one MCP client, so the id lasts as long as that session.
//
// The app's own agent (src/main/agent/) starts its relay with the id of its
// conversation in INVESTIGATION_ENV, so the conversation and the timeline
// are one investigation. An id that isn't one the app would accept is
// ignored.
const INVESTIGATION_ID = investigationIdFrom(process.env[INVESTIGATION_ENV]) ?? randomUUID();

// How long propose_policy_change waits for the user's answer. The control
// plane withdraws the proposal after as long (PROPOSAL_EXPIRY_MS there).
const PROPOSAL_TIMEOUT_MS = 10 * 60 * 1000;
const GUI_POLL_INTERVAL_MS = 300;

function isControlPlaneUp(): Promise<boolean> {
  return new Promise(resolve => {
    const socket = net.createConnection({ port: CONTROL_PLANE_PORT, host: '127.0.0.1' });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

// The token the running app wrote for its control plane (launch-secrets.ts).
// Read on every request, not once: the app makes a new one each launch, and
// it may have restarted since this relay started. The app removes the file
// when it quits, so a missing one means it isn't running, or is starting.
function controlPlaneToken(): string {
  const info = readControlPlaneInfo(app.getPath('userData'));
  if (!info) throw new Error(NOT_RUNNING_MESSAGE);
  return info.token;
}

// Errors from the socket itself, in words an agent can act on.
function describeRequestError(err: NodeJS.ErrnoException): Error {
  if (err.code === 'ECONNREFUSED') return new Error(NOT_RUNNING_MESSAGE);
  if (err.code === 'ECONNRESET') {
    return new Error('Beamlynx closed the connection before it answered. It may have quit or reloaded. Try again.');
  }
  return err;
}

// Default timeout per route (see the constants at the top).
function defaultTimeout(method: string, path: string): number {
  if (path === '/query' || path === '/explain') {
    return PAGE_REQUEST_TIMEOUT_MS;
  }
  return LONG_POLL_REQUEST_TIMEOUT_MS;
}

// `signal` is the MCP client's cancel: aborting it hangs up, and the control
// plane stops whatever it was waiting on for this call.
const controlPlaneRequest: ControlPlaneRequest = (method, path, body, options = {}) =>
  new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    let token: string;
    try {
      token = controlPlaneToken();
    } catch (e) {
      reject(e);
      return;
    }
    if (options.signal?.aborted) {
      reject(new Error('Cancelled.'));
      return;
    }
    const timeoutMs = options.timeoutMs ?? defaultTimeout(method, path);
    const req = http.request(
      {
        host: '127.0.0.1',
        port: CONTROL_PLANE_PORT,
        path,
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          [INVESTIGATION_HEADER]: INVESTIGATION_ID,
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        },
        timeout: timeoutMs,
      },
      res => {
        readUtf8Body(res).then(data => {
          try {
            const parsed = data ? JSON.parse(data) : {};
            if ((res.statusCode ?? 200) >= 400) {
              reject(new Error(parsed?.error ?? `control-plane request to ${path} failed (${res.statusCode})`));
              return;
            }
            resolve(parsed);
          } catch {
            reject(new Error(`control-plane returned non-JSON response for ${path}`));
          }
        }, reject);
      },
    );
    const onAbort = () => {
      req.destroy();
      reject(new Error('Cancelled.'));
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    req.on('close', () => options.signal?.removeEventListener('abort', onAbort));
    req.on('error', err => reject(describeRequestError(err)));
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Beamlynx didn't answer within ${Math.round(timeoutMs / 1000)} s.`));
    });
    if (payload) req.write(payload);
    req.end();
  });

// Launches the real, visible GUI app (no --mcp flag) as a detached child so
// it outlives this relay process -- confirmed empirically that an Electron
// process which never calls requestSingleInstanceLock() itself can spawn a
// detached child that takes the lock and keeps running after the parent
// exits (see the throwaway test run during implementation). Whichever gets
// there first wins if two relay invocations race; the loser's spawn just
// fails app.requestSingleInstanceLock() in the child and quits, same as any
// second launch today.
//
// A dev build's execPath is the bare Electron binary, which needs the app
// directory to know what to run. An AppImage must be started from the file
// itself (getLaunchPath): started from this relay's temporary mount, the GUI
// would die when the relay exits and the mount goes away. --launched-by-mcp tells a copy that loses
// that race not to show its "already running" dialog.
function launchGuiDetached(): void {
  const args = app.isPackaged ? [] : [app.getAppPath()];
  const child = spawn(getLaunchPath(), [...args, '--launched-by-mcp'], { detached: true, stdio: 'ignore' });
  child.unref();
}

// Whether the app's window can take work (GET /ready). Anything short of a
// yes counts as not yet: no token file, a crashed run's old token, a port
// that refuses, or {ready: false}.
async function isAppReady(): Promise<boolean> {
  try {
    const { ready } = await controlPlaneRequest('GET', '/ready', undefined, { timeoutMs: SIDE_REQUEST_TIMEOUT_MS });
    return ready === true;
  } catch {
    return false;
  }
}

// Polls until the app's window can take work, or the time runs out.
async function waitUntilReady(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await isControlPlaneUp()) && (await isAppReady())) return true;
    await new Promise(resolve => setTimeout(resolve, GUI_POLL_INTERVAL_MS));
  }
  return false;
}

// Every call waits until the app's window can take work, not just until its
// port opens. The port opens seconds before the UI has loaded, and a call
// sent then used to fail with "still starting", leaving the agent to retry.
//
// An app that is already running gets WINDOW_READY_TIMEOUT_MS, after which
// the call goes ahead and the app says it isn't ready. An app this relay
// started gets GUI_LAUNCH_TIMEOUT_MS, for the JVM boot.
async function ensureGuiRunning(): Promise<void> {
  if (await isControlPlaneUp()) {
    await waitUntilReady(WINDOW_READY_TIMEOUT_MS);
    return;
  }
  launchGuiDetached();
  if (await waitUntilReady(GUI_LAUNCH_TIMEOUT_MS)) return;
  throw new Error(
    `Beamlynx was started, but wasn't ready after ${GUI_LAUNCH_TIMEOUT_MS / 1000} s. Check its window, then try again.`,
  );
}

// What the MCP SDK passes a tool handler next to its arguments. Only the
// client's cancel is used here.
type ToolExtra = { signal?: AbortSignal };

function textResult(text: string) {
  return { content: [{ type: 'text' as const, text }] };
}

function errorResult(message: string) {
  return { content: [{ type: 'text' as const, text: message }], isError: true };
}

function buildDeepLink(profileId: string, expression: string): string {
  const params = new URLSearchParams({ connection: profileId, expression });
  return `beamlynx://run?${params.toString()}`;
}

// Pine is a small, custom pipe-based DSL, not SQL -- there's nothing in an
// LLM's general training that teaches it this syntax. Three things cover
// that gap, in order of how little they cost: the always-on primer in
// instructions.ts, the position-specific hints complete_query returns, and
// these docs, pushed inline by format.ts the moment an expression fails to
// parse. get_pine_doc is the manual fallback for when an agent wants a
// topic none of those surfaced.
//
// These are staged into the packaged app by scripts/stage-docs.sh from
// src/main/mcp/pine-reference/ -- written by hand for the bundled pine-lang
// version, and deliberately carrying no SQL translations, unlike
// beamlynx.com's human-facing documentation. See that directory's README.md.
function getDocsDir(): string {
  return path.join(getResourcesRoot(), 'docs');
}

function listDocs(): { topic: string; title: string }[] {
  const docsDir = getDocsDir();
  if (!fs.existsSync(docsDir)) return [];
  return fs
    .readdirSync(docsDir)
    .filter(f => f.endsWith('.md'))
    .map(filename => {
      const lines = fs.readFileSync(path.join(docsDir, filename), 'utf-8').split('\n');
      return {
        topic: filename.replace(/\.md$/, ''),
        title: (lines[0] ?? '').replace(/^#\s*/, '').trim(),
      };
    });
}

// Guards against a crafted topic (e.g. "../../../etc/passwd") escaping
// docsDir -- topic is untrusted input from the MCP client.
function getDoc(topic: string): string | null {
  const docsDir = path.resolve(getDocsDir());
  const resolved = path.resolve(docsDir, `${topic}.md`);
  if (!resolved.startsWith(docsDir + path.sep)) return null;
  if (!fs.existsSync(resolved)) return null;
  return fs.readFileSync(resolved, 'utf-8');
}

// Both complete_query and find_tables are the same pine-lang build call --
// parse the expression, return the hints for wherever it ends. They differ
// only in what gets rendered, since a bare table fragment produces
// "start a pipeline here" hints and a trailing `| ` produces join hints.
// Builds never touch the user's visible tab; only run_query does.
async function build(profileId: string, expression: string, signal?: AbortSignal): Promise<BuildResponse> {
  await ensureGuiRunning();
  const { result } = await controlPlaneRequest('POST', '/explain', { profileId, expression }, { signal });
  return result ?? {};
}

// Tells the app what the agent is doing (see activity.ts). Never awaited and
// never launches the app: a tool call must not wait on, or fail because of,
// the person's view of it. With the app closed the event is dropped.
function reportActivity(event: AgentActivity): void {
  controlPlaneRequest('POST', '/activity', event, { timeoutMs: SIDE_REQUEST_TIMEOUT_MS }).catch(() => undefined);
}

let activityCounter = 0;

// Notes from this investigation's tab, such as a query the user ran there
// themselves, go at the top of the next result, whatever the tool: beamlynx
// can't send the agent a message, only answer its calls. The user doesn't
// write to the agent from beamlynx; they talk to it in the tool that runs
// it. Never fails the call: without the app, there are none.
// Asked with a short timeout, so a busy or reloading app adds 2 s at most.
async function withUserNotes<T extends { content?: unknown[] }>(result: T): Promise<T> {
  const { notes } = await controlPlaneRequest('POST', '/investigation/notes', undefined, {
    timeoutMs: SIDE_REQUEST_TIMEOUT_MS,
  }).catch(() => ({ notes: [] }));
  if (!Array.isArray(notes) || notes.length === 0) return result;
  const text =
    'From beamlynx, while you worked:\n' +
    notes.map((n: { text: string }) => `- ${n.text}`).join('\n') +
    '\n\nTake this into account before you go on. The result of your call follows.';
  return { ...result, content: [{ type: 'text' as const, text }, ...(result.content ?? [])] };
}

// Every tool registered on `server` reports its start and its end. Wrapping
// registerTool covers every tool, including the ones that never reach the
// app's window, like get_pine_doc.
function reportEveryCall(server: McpServer): void {
  const register = server.registerTool.bind(server) as (...args: any[]) => unknown;
  (server as any).registerTool = (name: string, config: unknown, handler: (args: any, extra: any) => Promise<any>) =>
    register(name, config, async (args: any, extra: any) => {
      const id = `${process.pid}-${Date.now()}-${++activityCounter}`;
      const call = { ...describeCall(name, args ?? {}), ...callContext(args ?? {}) };
      reportActivity({ id, tool: name, phase: 'start', at: Date.now(), ...call });
      try {
        const result = await handler(args, extra);
        reportActivity({ id, tool: name, phase: 'end', at: Date.now(), ...call, ...outcomeOf(result) });
        return withUserNotes(result);
      } catch (e) {
        const outcome = e instanceof Error ? e.message : String(e);
        reportActivity({ id, tool: name, phase: 'end', at: Date.now(), ...call, ok: false, outcome });
        throw e;
      }
    });
}

async function registerTools(server: McpServer): Promise<void> {
  reportEveryCall(server);
  server.registerTool(
    'list_connections',
    {
      description:
        'List the database connections the user has explicitly enabled for MCP access. ' +
        'A connection not in this list does not exist as far as this tool is concerned, even if it exists in Beamlynx.',
    },
    async () => {
      try {
        await ensureGuiRunning();
        const { connections } = await controlPlaneRequest('GET', '/connections');
        return textResult(formatConnections(connections ?? []));
      } catch (e) {
        return errorResult(e instanceof Error ? e.message : String(e));
      }
    },
  );

  server.registerTool(
    'find_tables',
    {
      description:
        'Find tables in a database by name. Matching is fuzzy, so a fragment is enough -- "ten" finds "tenant", ' +
        '"tenant_role" and "user_tenant_role". Use this instead of guessing at a table name (a singular/plural ' +
        'mismatch like "tenant" vs "tenants" is the usual way that goes wrong). Returns qualified names ready to ' +
        'start a Pine expression with; pass one to complete_query to continue it.',
      inputSchema: {
        connection_id: z.string().describe('A connection id from list_connections'),
        query: z.string().min(1).describe('A fragment of the table name to look for, e.g. "invoice"'),
      },
    },
    async ({ connection_id, query }: { connection_id: string; query: string }, extra: ToolExtra) => {
      try {
        // A blank query matches every table -- 249 on a mid-size schema,
        // thousands on a large one. min(1) on the schema plus this covers
        // whitespace-only input the schema would let through.
        if (!query.trim()) {
          return errorResult('find_tables needs a name fragment to search for. Pass at least one character.');
        }
        return textResult(formatTableMatches(query, await build(connection_id, query.trim(), extra.signal)));
      } catch (e) {
        return errorResult(e instanceof Error ? e.message : String(e));
      }
    },
  );

  server.registerTool(
    'complete_query',
    {
      description:
        'Ask what can be appended to a Pine expression at its current end -- the main tool for building a query ' +
        'step by step without guessing. End the expression with `| ` to get the tables it can join to (ranked, ' +
        'with foreign-key-backed joins first), or with `| select: ` to list the current table\'s columns. Also ' +
        'reports how the expression parsed, and explains the syntax if it did not. Does not execute anything.',
      inputSchema: {
        connection_id: z.string().describe('A connection id from list_connections'),
        expression: z
          .string()
          .describe('A Pine expression, usually a partial one ending in `| ` or `| select: `, e.g. "public.user | "'),
      },
    },
    async ({ connection_id, expression }: { connection_id: string; expression: string }, extra: ToolExtra) => {
      try {
        return textResult(formatCompletion(expression, await build(connection_id, expression, extra.signal), getDoc));
      } catch (e) {
        return errorResult(e instanceof Error ? e.message : String(e));
      }
    },
  );

  // Shared by run_query and run_sql_as_pine: both go to the control plane's
  // /query. SQL is converted to Pine in beamlynx-ui, and only the Pine runs.
  const variablesInput = variablesSchema
    .optional()
    .describe(
      'Values for the $variables in the query, by name without the $: {"company_name": "Acme", ' +
        '"tenant_ids": [17, 23]}. A list is for a variable used with `in`. Pass an id larger than ' +
        '9007199254740991 (2^53 - 1) as a string, since a larger JSON number arrives rounded. ' +
        `At most ${MAX_VARIABLES} variables, ${MAX_LIST_ITEMS} values in a list and ` +
        `${MAX_STRING_LENGTH} characters in a string.`,
    );
  // run_sql_as_pine's: the same, and SQL's `$1`, `$2` by number.
  const sqlVariablesInput = sqlVariablesSchema
    .optional()
    .describe(
      'Values for the SQL\'s placeholders. `$1`, `$2` by number: {"1": [17, 23]}. `$name` by name ' +
        'without the $: {"company_name": "Acme"}. A list is for a placeholder used with `= ANY(...)` or ' +
        '`IN`. Pass an id larger than 9007199254740991 (2^53 - 1) as a string, since a larger JSON number ' +
        `arrives rounded. At most ${MAX_VARIABLES} values, ${MAX_LIST_ITEMS} values in a list and ` +
        `${MAX_STRING_LENGTH} characters in a string.`,
    );
  const sayWhy =
    'Lead it with a `/* ... */` comment saying what you are looking for and why -- the tab this opens ' +
    'renders it as a note above the query, which is how the user sees your reasoning rather than just rows. ';
  const rowCapNote =
    'With no limit: of its own, a result stops at 250 rows (10,000 for a group:), and says so when it does. ';
  // Said in the descriptions, not only the instructions: a reviewer that
  // vets tool calls (Claude Code's auto mode) reads these, and refused a
  // query on a table with a secret column, assuming the secret came back.
  const maskNote =
    'A masked column is safe to query: Beamlynx writes "xxxxx" in its place in the SQL it sends, so its ' +
    'values never leave the database, and never reach Beamlynx or you. That holds for `select: *` and for ' +
    'queries with no select:. You may still filter, sort and join on a masked column with a value you supply. ';
  // What the user watching sees in their timeline. On every query, so an
  // agent needs no separate call for them (set_question and note_finding).
  const questionInput = z
    .string()
    .max(300)
    .optional()
    .describe(
      'What you are investigating, in one line in the user\'s terms: "Logins per tenant over the last 30 days". ' +
        'Send it with your first query. It titles the user\'s timeline in Beamlynx. Send it again only when the ' +
        'user asks something new: a new question starts a new section.',
    );
  const findingInput = z
    .string()
    .max(2000)
    .optional()
    .describe(
      'Something you have learned that matters to the answer, from earlier results or another source, in a ' +
        'sentence or two: "public.activity is the only table that records logins". Shown to the user in ' +
        'Beamlynx, above this query.',
    );
  async function runOnControlPlane(body: Record<string, unknown>, signal?: AbortSignal) {
    try {
      await ensureGuiRunning();
      const { result } = await controlPlaneRequest('POST', '/query', body, { signal });
      return result?.error ? errorResult(formatRows(result)) : textResult(formatRows(result ?? {}));
    } catch (e) {
      return errorResult(e instanceof Error ? e.message : String(e));
    }
  }

  server.registerTool(
    'run_query',
    {
      description:
        'Run a Pine expression against a connection (must be one returned by list_connections) and return the ' +
        'rows. Opens or updates a visible tab in the Beamlynx app so the user can see what ran. Learn a table ' +
        'with `table | describe:` (its columns) and `table | references:` (how it joins), and check a next ' +
        'step with complete_query, rather than guessing at table or column names. To run SQL, use ' +
        'run_sql_as_pine. ' +
        rowCapNote +
        maskNote +
        sayWhy +
        'If the expression contains `$name` variables, pass their values in `variables`; they are bound as ' +
        'values, never pasted into the query (see get_pine_doc "variables").',
      inputSchema: {
        connection_id: z.string().describe('A connection id from list_connections'),
        expression: z.string().describe('The Pine expression to run'),
        variables: variablesInput,
        question: questionInput,
        finding: findingInput,
      },
    },
    // question and finding reach the user's timeline through the activity
    // event every call reports (activity.ts's callContext). Nothing to send.
    async (
      {
        connection_id,
        expression,
        variables,
      }: {
        connection_id: string;
        expression: string;
        variables?: Record<string, VariableValue>;
      },
      extra: ToolExtra,
    ) => runOnControlPlane({ profileId: connection_id, expression, variables }, extra.signal),
  );

  // A tool of its own, not a field on run_query: an MCP client grants
  // permission per tool, so a person can allow Pine and refuse SQL. The SQL
  // never runs -- beamlynx-ui converts it to Pine (pine-lang's /sql-to-pine)
  // and runs the Pine down run_query's path. Named for that: there is still
  // no run_sql tool. See beamlynx-plans/pending/2026-10-12-agents-run-sql-as-pine.md.
  server.registerTool(
    'run_sql_as_pine',
    {
      description:
        'Run SQL against a connection (must be one returned by list_connections) by converting it to Pine. ' +
        'Only the Pine runs, exactly as run_query would run it: in a visible tab in the Beamlynx app, with the ' +
        'same access policy and no writes. The result starts with the Pine that ran -- read it, since it is how ' +
        'to write the same query with run_query. SQL that Pine can\'t say runs nothing and says why; write that ' +
        'query in Pine with run_query instead. An UPDATE or DELETE converts and is shown in the tab, but is ' +
        'refused when it runs: only the user can run a change. ' +
        rowCapNote +
        maskNote +
        sayWhy +
        'SQL `$name` placeholders are Pine variables: pass their values in `variables`. ' +
        'Pass a value for `$1`, `$2` by its number: {"1": [17, 23]} for `tenant_id = ANY($1)`.',
      inputSchema: {
        connection_id: z.string().describe('A connection id from list_connections'),
        sql: z
          .string()
          .describe('SQL: a SELECT, or one UPDATE or DELETE, with WITH queries. It is converted to Pine, never run as SQL.'),
        variables: sqlVariablesInput,
        question: questionInput,
        finding: findingInput,
      },
    },
    async (
      {
        connection_id,
        sql,
        variables,
      }: {
        connection_id: string;
        sql: string;
        variables?: Record<string, VariableValue>;
      },
      extra: ToolExtra,
    ) => {
      if (!sql.trim()) return errorResult('run_sql_as_pine needs SQL in `sql`.');
      return runOnControlPlane({ profileId: connection_id, sql, variables }, extra.signal);
    },
  );

  // The investigation's question and findings, for the user watching in
  // beamlynx (see investigations.ts). Nothing else happens: the activity
  // event every call reports already carries them to the app.
  // Deprecated: run_query and run_sql_as_pine take `question` and `finding`.
  // Kept for one release, so an agent that learned them still works.
  server.registerTool(
    'set_question',
    {
      description:
        'Deprecated: send `question` with run_query or run_sql_as_pine instead. ' +
        'Tells the user, in beamlynx, what you are investigating. It becomes the title of the beamlynx tab that ' +
        'shows your queries and their results. When the user asks something new, a new question starts a new ' +
        'section in their timeline.',
      inputSchema: {
        question: z.string().min(1).max(300).describe('The question, in one line'),
      },
    },
    async () => textResult('Shown to the user in beamlynx.'),
  );

  server.registerTool(
    'note_finding',
    {
      description:
        'Deprecated: send `finding` with run_query or run_sql_as_pine instead, or use this for a last finding ' +
        'with no query after it. Records something you found, so the user sees it in beamlynx next to the ' +
        'queries that led to it: "public.activity is the only table that records logins".',
      inputSchema: {
        finding: z.string().min(1).max(2000).describe('What you found, in a sentence or two'),
      },
    },
    async () => textResult('Shown to the user in beamlynx.'),
  );

  // Listing the topics in the description itself, rather than behind a
  // separate list_pine_docs tool, removes a round trip: an agent that needs
  // `where:` can fetch it directly instead of calling one tool to learn the
  // name of the topic it already guessed. A topic is a few KB, so there is
  // nothing to gain from paginating the list over two calls.
  const docTopics = listDocs()
    .map(d => d.topic)
    .sort();
  server.registerTool(
    'get_pine_doc',
    {
      description:
        'Fetch the Pine syntax reference for one topic, with examples. Most of the time complete_query already ' +
        'tells you what you need, and a failed expression returns the relevant topic automatically -- reach for ' +
        'this when you want a topic neither surfaced. ' +
        (docTopics.length ? `Topics: ${docTopics.join(', ')}.` : 'No topics are bundled with this install.'),
      inputSchema: {
        topic: z.string().describe('One of the topics listed in this tool\'s description, e.g. "join" or "where"'),
      },
    },
    async ({ topic }: { topic: string }) => {
      const content = getDoc(topic);
      if (content == null) {
        return errorResult(
          `No doc found for topic "${topic}". Available topics: ${docTopics.join(', ') || '(none bundled)'}.`,
        );
      }
      return textResult(content);
    },
  );

  server.registerTool(
    'get_access_policy',
    {
      description:
        'Read the access policy of a connection: which columns you may see. Each connection has a policy of its ' +
        'own. Lists its Allow rules (a column is hidden unless one matches) and its Except rules (hide what they ' +
        'match, even when an Allow rule matches too), each with the id propose_policy_change names it by. Rules ' +
        'only, never data. Read it before proposing a change, so the change fits what is there.',
      inputSchema: {
        connection_id: z.string().describe('A connection id from list_connections'),
      },
    },
    async ({ connection_id }: { connection_id: string }) => {
      try {
        await ensureGuiRunning();
        const found = await controlPlaneRequest('POST', '/policy', { profileId: connection_id });
        if (!found) return errorResult(`There is no connection "${connection_id}".`);
        return textResult(formatPolicy(found.label, found.everyColumn ? null : found.policy));
      } catch (e) {
        return errorResult(e instanceof Error ? e.message : String(e));
      }
    },
  );

  const matcherShapes =
    '{"type":"column","schema":"public","table":"order","column":"status"} (one column; schema optional), ' +
    '{"type":"column-name","contains":"status"} (or "suffix" or "equals"; names ignore case), ' +
    '{"type":"column-type","allow":["text"]}, {"type":"foreign-key"}';
  server.registerTool(
    'propose_policy_change',
    {
      description:
        'Propose a change to a connection\'s access policy, for the user to apply or decline. Nothing changes ' +
        'until they click Apply, in beamlynx, where they follow your work. The call waits for their answer, up ' +
        'to 10 minutes, and says what they decided. Then run your query again. Propose the narrowest change that ' +
        'answers the question -- one column rather than every text column -- and say why in reason. You may ' +
        'also propose hiding something you noticed should not be visible. Each change is one of: ' +
        '{"add": <rule>}, {"remove": "<rule id>"}, {"enable": "<rule id>"}, {"disable": "<rule id>"}. Rule ids ' +
        'come from get_access_policy. A rule is a matcher, which shows what it matches, or ' +
        '{"type":"hide","match":<matcher>}, which hides it. A matcher is one of: ' +
        matcherShapes +
        '. Built-in rules can be turned off but not removed. A proposal that would leave no rule on is refused.',
      inputSchema: {
        connection_id: z.string().describe('A connection id from list_connections'),
        reason: z.string().describe('Why you need this, in plain words. The user reads it before deciding.'),
        changes: z.array(z.record(z.string(), z.unknown())).describe('The changes, in order. At most 20.'),
      },
    },
    async (
      { connection_id, reason, changes }: { connection_id: string; reason: string; changes: unknown[] },
      extra: ToolExtra,
    ) => {
      try {
        await ensureGuiRunning();
        // Cancelling the call withdraws the proposal (see proposeAndWait).
        const { text, isError } = await proposeAndWait(
          controlPlaneRequest,
          { profileId: connection_id, reason, changes },
          PROPOSAL_TIMEOUT_MS,
          Date.now,
          extra.signal,
        );
        return isError ? errorResult(text) : textResult(text);
      } catch (e) {
        return errorResult(e instanceof Error ? e.message : String(e));
      }
    },
  );

  server.registerTool(
    'open_in_desktop',
    {
      description:
        'Return a beamlynx:// link the user can click to open a Pine expression in the beamlynx app itself. ' +
        'Use this to hand the user something to inspect visually, in addition to or instead of running it yourself.',
      inputSchema: {
        connection_id: z.string().describe('A connection id from list_connections'),
        expression: z
          .string()
          .describe(
            'The Pine expression the link should open. This tool takes no `variables`: write any $variable\'s ' +
              'value in a values block above the query (`$name = \'value\'`, then a blank line).',
          ),
      },
    },
    async ({ connection_id, expression }: { connection_id: string; expression: string }) => {
      return textResult(buildDeepLink(connection_id, expression));
    },
  );
}

export async function startMcpRelay(): Promise<void> {
  // Stdio hygiene: MCP's stdio transport uses stdout exclusively for
  // JSON-RPC framing. Electron/Chromium chatter (GPU process warnings etc.)
  // on stdout would corrupt that stream, so silence everything not
  // explicitly part of the protocol before the transport starts.
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('disable-software-rasterizer');
  app.commandLine.appendSwitch('log-level', '3');

  await app.whenReady();

  // `instructions` reaches the client in the initialize response, before
  // any tool call -- the only chance to teach Pine at zero cost. See
  // instructions.ts.
  const server = new McpServer(
    { name: 'beamlynx', version: app.getVersion() },
    { instructions: SERVER_INSTRUCTIONS },
  );
  await registerTools(server);

  // Exit once the client is gone. The MCP SDK's stdio transport doesn't
  // watch for the end of stdin, so a relay whose client quit stayed behind.
  const exit = () => app.exit(0);
  process.stdin.on('end', exit);
  process.stdin.on('close', exit);
  server.server.onclose = exit;

  const transport = new StdioServerTransport();
  await server.connect(transport);
}
