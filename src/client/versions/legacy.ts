import { HEADER } from '../../protocol/headers.js';
import { notification, request } from '../../protocol/jsonrpc.js';
import { parseTool } from '../../protocol/validate.js';
import { eraOf, isProtocolVersion, PROTOCOL_VERSIONS, type ProtocolVersion } from '../../protocol/versions.js';
import type { Implementation } from '../../types/implementation.js';
import type { JsonObject } from '../../types/json.js';
import type { CallToolResult, InputRequiredResult } from '../../types/results.js';
import type { CallToolOptions, DiscoverOptions, ListToolsOptions, ServerDescription, ToolList } from '../types/client.js';
import type { Context, Exchange, Outcome } from '../types/transport.js';
import { collectTools, protocol, readCallToolResult, readServer } from './common.js';

// How a server is talked to in the versions of 2025: an `initialize` handshake first, in
// which the version is agreed, and sometimes a session to name in every request after it.
//
// The client keeps nothing between calls, so each call here is a whole conversation: it
// greets the server, does its one thing, and closes the session if one was opened. That
// costs requests, and it rules out a server that expects one call to remember another.
//
// Nothing is declared in `capabilities`. In these versions a server asks for input by
// holding the connection open in the middle of a call, which a client without memory
// cannot serve; declaring nothing means it never asks.

/** The versions that work this way, newest first. */
export const LEGACY_VERSIONS: readonly ProtocolVersion[] = PROTOCOL_VERSIONS.filter((version) => eraOf(version) === 'legacy');

/** The first version that names itself in a header on every request after the handshake. */
const FIRST_VERSION_WITH_HEADER = '2025-06-18';

/** `initialize` requires the client to introduce itself, whether or not it was given a name. */
const ANONYMOUS: Implementation = { name: '@axium-lab/mcp', version: '0.0.0' };

/** What a handshake leaves behind for the requests that follow it. */
interface Session {
  /** The version the server chose. */
  version: ProtocolVersion;
  /** To send with every request: the version and, if the server opened one, the session. */
  headers: { [name: string]: string };
  /** Whether the server opened a session, which then has to be closed. */
  opened: boolean;
  /** What `initialize` answered: the server's name, capabilities and instructions. */
  greeting: JsonObject;
}

// ----------------------------------------------------------- a conversation --

/** The parts of a conversation that a caller may leave out, in any method. Both are kept unless it says so. */
type Courtesies = Pick<DiscoverOptions, 'sendInitialized' | 'closeSession'>;

/** Greets the server, agrees a version with it and, unless told not to, tells it the handshake is over. */
async function open(context: Context, sendInitialized: boolean): Promise<Outcome<Session>> {
  const { call, options, version } = context;

  const greeted = await call.send({
    httpMethod: 'POST',
    headers: {},
    message: request(call.nextId(), 'initialize', {
      // The version this client would like. The server answers with the one it will speak.
      protocolVersion: version,
      capabilities: {},
      clientInfo: options.clientInfo ?? ANONYMOUS,
    }),
  });
  if (!greeted.ok) return greeted;

  // `send` only succeeds on a request with a result; the fallback is for the compiler.
  const greeting = greeted.result ?? {};
  const chosen = greeting.protocolVersion;
  if (!isProtocolVersion(chosen) || eraOf(chosen) !== 'legacy') {
    return {
      ok: false,
      error: {
        kind: 'version_unsupported',
        message: `The server chose a protocol version this client does not speak: ${JSON.stringify(chosen)}`,
        supported: typeof chosen === 'string' ? [chosen] : [],
      },
    };
  }

  const headers: { [name: string]: string } = {};
  if (chosen >= FIRST_VERSION_WITH_HEADER) headers[HEADER.PROTOCOL_VERSION] = chosen;
  const sessionId = greeted.headers.get(HEADER.SESSION_ID);
  if (sessionId !== null && sessionId !== '') headers[HEADER.SESSION_ID] = sessionId;
  const session: Session = { version: chosen, headers, opened: HEADER.SESSION_ID in headers, greeting };
  if (!sendInitialized) return { ok: true, value: session };

  const told = await call.send({ httpMethod: 'POST', headers, message: notification('notifications/initialized') });
  const refused = !told.ok ? told : told.status >= 200 && told.status < 300 ? undefined : httpFailure('notifications/initialized', told.status);
  if (refused !== undefined) {
    await close(context, session);
    return refused;
  }
  return { ok: true, value: session };
}

function httpFailure(method: string, status: number): Outcome<never> {
  return { ok: false, error: { kind: 'http', message: `The server answered ${method} with HTTP ${status}`, status } };
}

/**
 * Closes the session, if there is one. A courtesy: a server may not allow it, and a call
 * that has run out of time cannot do it. Either way the session is left for the server to
 * expire, and what the call was for is not affected.
 */
async function close(context: Context, session: Session): Promise<void> {
  if (session.opened) await context.call.send({ httpMethod: 'DELETE', headers: session.headers });
}

/** Runs `work` inside a conversation of its own: handshake before, session closed after. */
async function converse<T>(context: Context, work: (session: Session) => Promise<Outcome<T>>, courtesies: Courtesies = {}): Promise<Outcome<T>> {
  const opened = await open(context, courtesies.sendInitialized !== false);
  if (!opened.ok) return opened;

  const outcome = await work(opened.value);
  if (courtesies.closeSession !== false) await close(context, opened.value);
  return outcome;
}

async function ask(context: Context, session: Session, method: string, params?: JsonObject, tool?: string): Promise<Outcome<JsonObject>> {
  const exchange: Exchange = { httpMethod: 'POST', headers: session.headers, message: request(context.call.nextId(), method, params) };
  if (tool !== undefined) exchange.tool = tool;

  const sent = await context.call.send(exchange);
  return sent.ok ? { ok: true, value: sent.result ?? {} } : sent;
}

// ----------------------------------------------------------------- discover --

export function discover(context: Context, options?: DiscoverOptions): Promise<Outcome<ServerDescription>> {
  const describe = async (session: Session): Promise<Outcome<ServerDescription>> => {
    const server = readServer(session.greeting, session.greeting.serverInfo, 'initialize');
    if (!server.ok) return server;
    // The handshake names one version, so that is all that is known of what the server speaks.
    return { ok: true, value: { protocolVersion: session.version, supportedVersions: [session.version], ...server.value } };
  };
  return converse(context, describe, options);
}

// --------------------------------------------------------------- tools/list --

export function listTools(context: Context, options?: ListToolsOptions): Promise<Outcome<ToolList>> {
  return converse(
    context,
    (session) => collectTools((cursor) => ask(context, session, 'tools/list', cursor === undefined ? undefined : { cursor }), parseTool, options),
    options,
  );
}

// --------------------------------------------------------------- tools/call --

/** Of `options`, only what shapes the conversation counts here: these versions have no use for the rest. */
export function callTool(
  context: Context,
  name: string,
  args: JsonObject | undefined,
  options?: CallToolOptions,
): Promise<Outcome<CallToolResult | InputRequiredResult>> {
  const call = async (session: Session): Promise<Outcome<CallToolResult | InputRequiredResult>> => {
    const called = await ask(context, session, 'tools/call', args === undefined ? { name } : { name, arguments: args }, name);
    if (!called.ok) return called;

    // These versions have no `input_required`: a result that claims to be one is not valid here.
    const resultType = called.value.resultType ?? 'complete';
    if (resultType !== 'complete') {
      return protocol(`The server answered tools/call with an unexpected resultType: ${JSON.stringify(resultType)}`);
    }
    return readCallToolResult(called.value);
  };
  return converse(context, call, options);
}
