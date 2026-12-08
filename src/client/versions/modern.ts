import { encodeHeaderValue, HEADER, nameSource, paramHeaderValues, readParamHeaders } from '../../protocol/headers.js';
import { request } from '../../protocol/jsonrpc.js';
import { type Checked, isRecord, parseTool } from '../../protocol/validate.js';
import { PROTOCOL_VERSIONS } from '../../protocol/versions.js';
import type { ClientCapabilities } from '../../types/capabilities.js';
import type { JsonObject } from '../../types/json.js';
import type { CallToolResult, InputRequiredResult } from '../../types/results.js';
import type { Tool } from '../../types/tool.js';
import type { CallToolOptions, ListToolsOptions, ServerDescription, ToolList } from '../types/client.js';
import type { Context, Exchange, Outcome } from '../types/transport.js';
import { collectTools, protocol, readCallToolResult, readServer } from './common.js';

// How a server is talked to since 2026-07-28: no handshake and no session. Every request
// stands alone and says, in `_meta`, which version it speaks and what the client can do.

const META = {
  PROTOCOL_VERSION: 'io.modelcontextprotocol/protocolVersion',
  CLIENT_CAPABILITIES: 'io.modelcontextprotocol/clientCapabilities',
  CLIENT_INFO: 'io.modelcontextprotocol/clientInfo',
  SERVER_INFO: 'io.modelcontextprotocol/serverInfo',
} as const;

// -------------------------------------------------------------- one request --

/** Builds the request for `method` and the headers that repeat parts of it. */
function exchange(
  context: Context,
  method: string,
  params: JsonObject,
  capabilities: ClientCapabilities = {},
  headers: { [name: string]: string } = {},
): Exchange {
  const { call, options, version } = context;
  const meta: JsonObject = { [META.PROTOCOL_VERSION]: version, [META.CLIENT_CAPABILITIES]: capabilities };
  if (options.clientInfo !== undefined) meta[META.CLIENT_INFO] = options.clientInfo;

  const all: { [name: string]: string } = { ...headers, [HEADER.PROTOCOL_VERSION]: version, [HEADER.METHOD]: method };
  const source = nameSource(method);
  const name = source === undefined ? undefined : params[source];
  if (typeof name === 'string') all[HEADER.NAME] = encodeHeaderValue(name);

  return { httpMethod: 'POST', headers: all, message: request(call.nextId(), method, { ...params, _meta: meta }) };
}

/** Sends a request and returns its result, once it is one that says the request is over. */
async function ask(context: Context, method: string, sending: Exchange, allowInput = false): Promise<Outcome<JsonObject>> {
  const sent = await context.call.send(sending);
  if (!sent.ok) return sent;

  // `send` only succeeds on a request with a result; the fallback is for the compiler.
  const result = sent.result ?? {};
  // A server older than this version of the protocol leaves `resultType` out.
  const resultType = result.resultType ?? 'complete';
  if (resultType === 'complete' || (allowInput && resultType === 'input_required')) return { ok: true, value: result };
  return protocol(`The server answered ${method} with an unexpected resultType: ${JSON.stringify(resultType)}`);
}

// ----------------------------------------------------------------- discover --

export async function discover(context: Context): Promise<Outcome<ServerDescription>> {
  const asked = await ask(context, 'server/discover', exchange(context, 'server/discover', {}));
  if (!asked.ok) return asked;
  const result = asked.value;

  const invalid = (reason: string): Outcome<never> => protocol(`Invalid server/discover result: ${reason}`);

  const listed = result.supportedVersions;
  if (!Array.isArray(listed) || !listed.every((version) => typeof version === 'string')) {
    return invalid('result.supportedVersions must be an array of strings');
  }
  const supportedVersions: string[] = listed;

  const meta = result._meta ?? undefined;
  if (meta !== undefined && !isRecord(meta)) return invalid('result._meta must be an object');
  const server = readServer(result, meta?.[META.SERVER_INFO], 'server/discover');
  if (!server.ok) return server;

  // Newest first, so this is the newest one both sides speak.
  const protocolVersion = PROTOCOL_VERSIONS.find((version) => supportedVersions.includes(version));
  if (protocolVersion === undefined) {
    return {
      ok: false,
      error: { kind: 'version_unsupported', message: 'The server speaks no protocol version this client does', supported: supportedVersions },
    };
  }

  return { ok: true, value: { protocolVersion, supportedVersions, ...server.value } };
}

// --------------------------------------------------------------- tools/list --

/** A tool as the server sent it, checked twice: its shape, and its `x-mcp-header` marks. */
function checkTool(value: unknown): Checked<Tool> {
  const tool = parseTool(value);
  if (!tool.ok) return tool;

  const headers = readParamHeaders(tool.value.inputSchema);
  return headers.ok ? tool : { ok: false, reason: `tool.${headers.reason}` };
}

export function listTools(context: Context, options?: ListToolsOptions): Promise<Outcome<ToolList>> {
  const page = (cursor: string | undefined): Promise<Outcome<JsonObject>> =>
    ask(context, 'tools/list', exchange(context, 'tools/list', cursor === undefined ? {} : { cursor }));

  return collectTools(page, checkTool, options);
}

// --------------------------------------------------------------- tools/call --

export async function callTool(
  context: Context,
  name: string,
  args: JsonObject | undefined,
  options: CallToolOptions = {},
): Promise<Outcome<CallToolResult | InputRequiredResult>> {
  // The parameters the tool wants repeated in headers. Without the tool there is no way to know.
  let paramHeaders: { [name: string]: string } = {};
  if (options.tool !== undefined) {
    const marked = isRecord(options.tool.inputSchema) ? readParamHeaders(options.tool.inputSchema) : { ok: false as const, reason: 'inputSchema must be an object' };
    if (!marked.ok) return protocol(`Invalid tool definition: ${marked.reason}`);
    paramHeaders = paramHeaderValues(marked.value, args ?? {});
  }

  const params: JsonObject = { name };
  if (args !== undefined) params.arguments = args;
  if (options.inputResponses !== undefined) params.inputResponses = options.inputResponses;
  if (options.requestState !== undefined) params.requestState = options.requestState;

  const sending = exchange(context, 'tools/call', params, options.capabilities, paramHeaders);
  sending.tool = name;

  const asked = await ask(context, 'tools/call', sending, true);
  return asked.ok ? readCallToolResult(asked.value) : asked;
}
