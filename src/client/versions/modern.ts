import { encodeHeaderValue, HEADER, nameSource, paramHeaderValues, readParamHeaders } from '../../protocol/headers.js';
import { request } from '../../protocol/jsonrpc.js';
import {
  type Checked,
  isRecord,
  parseCallToolResult,
  parseImplementation,
  parseInputRequiredResult,
  parseServerCapabilities,
  parseTool,
} from '../../protocol/validate.js';
import { PROTOCOL_VERSIONS } from '../../protocol/versions.js';
import type { ClientCapabilities } from '../../types/capabilities.js';
import type { JsonObject } from '../../types/json.js';
import type { CallToolResult, InputRequiredResult } from '../../types/results.js';
import type { Tool } from '../../types/tool.js';
import type { CallToolOptions, ListToolsOptions, ServerDescription, ToolList, ToolWarning } from '../types/client.js';
import type { Context, Exchange, Outcome } from '../types/transport.js';

// How a server is talked to since 2026-07-28: no handshake and no session. Every request
// stands alone and says, in `_meta`, which version it speaks and what the client can do.

export const DEFAULT_MAX_PAGES = 20;

const META = {
  PROTOCOL_VERSION: 'io.modelcontextprotocol/protocolVersion',
  CLIENT_CAPABILITIES: 'io.modelcontextprotocol/clientCapabilities',
  CLIENT_INFO: 'io.modelcontextprotocol/clientInfo',
  SERVER_INFO: 'io.modelcontextprotocol/serverInfo',
} as const;

const protocol = (message: string): { ok: false; error: { kind: 'protocol'; message: string } } => ({
  ok: false,
  error: { kind: 'protocol', message },
});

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

  // `send` only succeeds on a request with a result; the check is for the compiler.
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

  const capabilities = parseServerCapabilities(result.capabilities ?? undefined);
  if (!capabilities.ok) return invalid(`result.${capabilities.reason}`);

  const instructions = result.instructions ?? undefined;
  if (instructions !== undefined && typeof instructions !== 'string') return invalid('result.instructions must be a string');

  const meta = result._meta ?? undefined;
  if (meta !== undefined && !isRecord(meta)) return invalid('result._meta must be an object');
  const info = meta?.[META.SERVER_INFO] ?? undefined;
  const serverInfo = info === undefined ? undefined : parseImplementation(info);
  if (serverInfo !== undefined && !serverInfo.ok) return invalid(`result._meta serverInfo: ${serverInfo.reason}`);

  // Newest first, so this is the newest one both sides speak.
  const protocolVersion = PROTOCOL_VERSIONS.find((version) => supportedVersions.includes(version));
  if (protocolVersion === undefined) {
    return {
      ok: false,
      error: { kind: 'version_unsupported', message: 'The server speaks no protocol version this client does', supported: supportedVersions },
    };
  }

  const description: ServerDescription = { protocolVersion, supportedVersions, capabilities: capabilities.value };
  if (serverInfo !== undefined) description.serverInfo = serverInfo.value;
  if (instructions !== undefined) description.instructions = instructions;
  return { ok: true, value: description };
}

// --------------------------------------------------------------- tools/list --

/** A tool as the server sent it, checked twice: its shape, and its `x-mcp-header` marks. */
function checkTool(value: unknown): Checked<Tool> {
  const tool = parseTool(value);
  if (!tool.ok) return tool;

  const headers = readParamHeaders(tool.value.inputSchema);
  return headers.ok ? tool : { ok: false, reason: `tool.${headers.reason}` };
}

/**
 * Walks every page. All or nothing: a page that fails, fails the list, because a partial one
 * would look like the missing tools had been removed. A tool that is wrong on its own is
 * another matter: it is left out and reported, and the rest stand.
 */
export async function listTools(context: Context, options: ListToolsOptions = {}): Promise<Outcome<ToolList>> {
  const maxPages = Number.isInteger(options.maxPages) && (options.maxPages as number) > 0 ? (options.maxPages as number) : DEFAULT_MAX_PAGES;
  const tools: Tool[] = [];
  const warnings: ToolWarning[] = [];
  const names = new Set<string>();
  let ttlMs: number | undefined;
  let cacheScope: 'public' | 'private' | undefined;
  let cursor: string | undefined;

  for (let page = 1; ; page++) {
    const asked = await ask(context, 'tools/list', exchange(context, 'tools/list', cursor === undefined ? {} : { cursor }));
    if (!asked.ok) return asked;
    const result = asked.value;

    if (!Array.isArray(result.tools)) return protocol('Invalid tools/list result: result.tools must be an array');

    for (const item of result.tools) {
      const name = isRecord(item) && typeof item.name === 'string' ? item.name : undefined;
      const tool = checkTool(item);

      let problem: string | undefined;
      if (!tool.ok) problem = tool.reason;
      else if (names.has(tool.value.name)) problem = 'tool.name is listed more than once';

      if (tool.ok && problem === undefined) {
        names.add(tool.value.name);
        tools.push(tool.value);
      } else {
        warnings.push(name === undefined ? { message: problem as string } : { tool: name, message: problem as string });
      }
    }

    // Hints. A page without one, or with one that makes no sense, simply does not count:
    // the list is good for as long as its shortest-lived page, and private if any page is.
    if (typeof result.ttlMs === 'number' && Number.isFinite(result.ttlMs) && result.ttlMs >= 0) {
      ttlMs = ttlMs === undefined ? result.ttlMs : Math.min(ttlMs, result.ttlMs);
    }
    if (result.cacheScope === 'private' || (result.cacheScope === 'public' && cacheScope === undefined)) {
      cacheScope = result.cacheScope;
    }

    const next = result.nextCursor ?? undefined;
    if (next !== undefined && typeof next !== 'string') return protocol('Invalid tools/list result: result.nextCursor must be a string');
    if (next === undefined || next === '') break;
    if (page === maxPages) return protocol(`The server listed more than ${maxPages} pages of tools`);
    cursor = next;
  }

  const list: ToolList = { tools, warnings };
  if (ttlMs !== undefined) list.ttlMs = ttlMs;
  if (cacheScope !== undefined) list.cacheScope = cacheScope;
  return { ok: true, value: list };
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
  if (!asked.ok) return asked;

  if (asked.value.resultType === 'input_required') {
    const input = parseInputRequiredResult(asked.value);
    return input.ok ? input : protocol(`Invalid tools/call result: ${input.reason}`);
  }

  const result = parseCallToolResult(asked.value);
  if (!result.ok) return protocol(`Invalid tools/call result: ${result.reason}`);
  // Always there for the caller, whether or not the server sent it.
  return { ok: true, value: { ...result.value, resultType: 'complete' } };
}
