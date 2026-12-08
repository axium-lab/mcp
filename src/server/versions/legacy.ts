import { HEADER } from '../../protocol/headers.js';
import { ERROR_CODE, failure, type JsonRpcRequest, type RequestId, success } from '../../protocol/jsonrpc.js';
import { parseClientCapabilities, parseImplementation } from '../../protocol/validate.js';
import { eraOf, type ProtocolVersion } from '../../protocol/versions.js';
import type { JsonObject } from '../../types/json.js';
import type { CallToolResult, InputRequiredResult } from '../../types/results.js';
import type {
  CallToolMessage,
  DiscoverMessage,
  DiscoverReply,
  ListToolsMessage,
  ListToolsReply,
  ServerError,
} from '../types/messages.js';
import type { Read, Sender } from '../types/read.js';
import type { WireRequest, WireResponse } from '../types/wire.js';
import { headerValues, jsonResponse } from '../wire.js';
import { readCursor, readToolCall } from './common.js';

// How a client talks in the versions of 2025: an `initialize` handshake first, in which the
// version is agreed, and then its requests.
//
// The server keeps nothing between requests, so the handshake leaves nothing behind: no
// session is opened, and a later request is not checked for having been greeted first.
//
// In these versions a JSON-RPC error has no HTTP status of its own: it travels under a 200.

/** Reads a request down to the message the consumer answers, or answers it. */
export function readRequest(
  supported: readonly ProtocolVersion[],
  headers: WireRequest['headers'],
  message: JsonRpcRequest,
): Read<DiscoverMessage | ListToolsMessage | CallToolMessage> {
  const { id, method } = message;
  const params = message.params ?? {};

  // A client may ask whether the server is there at any time, even before greeting it.
  if (method === 'ping') return { ok: false, response: jsonResponse(200, success(id, {})) };
  if (method === 'initialize') return readInitialize(id, params, supported);

  const read = method === 'tools/list' ? readListTools : method === 'tools/call' ? readCallTool : undefined;
  if (read === undefined) return refuse(id, ERROR_CODE.METHOD_NOT_FOUND, 'Method not found');

  const version = readVersion(id, headers, supported);
  if (!version.ok) return version;

  // Whatever the client said it could do, it said it in a greeting nobody remembers.
  return read(id, params, { protocolVersion: version.value, capabilities: {}, error: (error) => errorResponse(id, error) });
}

/** What every message has: who sent the request, and how to answer it with an error. */
type Base = Sender & Pick<DiscoverMessage, 'error'>;

function refuse(id: RequestId, code: number, text: string): Read<never> {
  return { ok: false, response: jsonResponse(200, failure(id, code, text)) };
}

/** The first version to name itself in a header. A request without one is taken to come from before it. */
const VERSION_WITHOUT_HEADER = '2025-03-26';

/**
 * The version a request after the greeting is made in. One this server does not speak is
 * refused under a 400, the one status these versions set for anything.
 */
function readVersion(id: RequestId, headers: WireRequest['headers'], supported: readonly ProtocolVersion[]): Read<ProtocolVersion> {
  const named = headerValues(headers, HEADER.PROTOCOL_VERSION);
  const requested = named.length === 0 ? VERSION_WITHOUT_HEADER : named.length === 1 ? named[0] : undefined;

  const version = supported.find((candidate) => candidate === requested && eraOf(candidate) === 'legacy');
  if (version !== undefined) return { ok: true, value: version };

  const data = named.length === 1 ? { supported: [...supported], requested } : { supported: [...supported] };
  return { ok: false, response: jsonResponse(400, failure(id, ERROR_CODE.INVALID_REQUEST, 'Unsupported protocol version', data)) };
}

// ------------------------------------------------------------------- tools --

function readListTools(id: RequestId, params: JsonObject, base: Base): Read<ListToolsMessage> {
  const cursor = readCursor(params);
  if (!cursor.ok) return refuse(id, ERROR_CODE.INVALID_PARAMS, cursor.reason);

  const message: ListToolsMessage = { kind: 'list_tools', ...base, respond: (reply) => listToolsResponse(id, reply) };
  if (cursor.value !== undefined) message.cursor = cursor.value;
  return { ok: true, value: message };
}

function readCallTool(id: RequestId, params: JsonObject, base: Base): Read<CallToolMessage> {
  const call = readToolCall(params);
  if (!call.ok) return refuse(id, ERROR_CODE.INVALID_PARAMS, call.reason);

  return { ok: true, value: { kind: 'call_tool', ...base, ...call.value, respond: (result) => callToolResponse(id, result) } };
}

// --------------------------------------------------------------- initialize --

/** The greeting asks what `server/discover` asks, so it is handed over as the same message. */
function readInitialize(id: RequestId, params: JsonObject, supported: readonly ProtocolVersion[]): Read<DiscoverMessage> {
  const invalid = (text: string): Read<never> => refuse(id, ERROR_CODE.INVALID_PARAMS, text);

  const requested = params.protocolVersion ?? undefined;
  if (typeof requested !== 'string') return invalid('params.protocolVersion is required and must be a string');

  const legacy = supported.filter((version) => eraOf(version) === 'legacy');
  const newest = legacy[0];
  if (newest === undefined) {
    // A client of 2025 cannot move to a newer version. Naming them is all that can be done for it.
    const data = { supported: [...supported], requested };
    return { ok: false, response: jsonResponse(400, failure(id, ERROR_CODE.UNSUPPORTED_PROTOCOL_VERSION, 'Unsupported protocol version', data)) };
  }
  // The version the client asks for or, failing that, the newest one: the client decides whether it will do.
  const protocolVersion = legacy.find((version) => version === requested) ?? newest;

  const capabilities = parseClientCapabilities(params.capabilities ?? undefined);
  if (!capabilities.ok) return invalid(`Invalid client capabilities: ${capabilities.reason}`);

  const clientInfo = parseImplementation(params.clientInfo ?? undefined);
  if (!clientInfo.ok) return invalid(`Invalid client info: ${clientInfo.reason}`);

  return {
    ok: true,
    value: {
      kind: 'discover',
      protocolVersion,
      capabilities: capabilities.value,
      clientInfo: clientInfo.value,
      respond: (reply) => initializeResponse(id, protocolVersion, reply),
      error: (error) => errorResponse(id, error),
    },
  };
}

// --------------------------------------------------------------- responses --

/** No session is named, and the cache hints have nowhere to go in these versions. */
function initializeResponse(id: RequestId, protocolVersion: ProtocolVersion, reply: DiscoverReply): WireResponse {
  const result: JsonObject = { protocolVersion, capabilities: { tools: {} }, serverInfo: reply.serverInfo };
  if (reply.instructions !== undefined) result.instructions = reply.instructions;
  return jsonResponse(200, success(id, result));
}

/** The cache hints have nowhere to go here either. */
function listToolsResponse(id: RequestId, reply: ListToolsReply): WireResponse {
  const result: JsonObject = { tools: reply.tools };
  if (reply.nextCursor !== undefined) result.nextCursor = reply.nextCursor;
  return jsonResponse(200, success(id, result));
}

/**
 * Sent whole, but for `resultType`, which these versions do not have. Content a version does
 * not know, such as a `resource_link` in 2025-03-26, is sent as it is.
 */
function callToolResponse(id: RequestId, result: CallToolResult | InputRequiredResult): WireResponse {
  if (result.resultType === 'input_required') {
    // The client was said to be able to answer nothing, so this is the tool's mistake.
    return errorResponse(id, { code: ERROR_CODE.INTERNAL_ERROR, message: 'The tool asked for input, which this protocol version cannot carry' });
  }

  const { resultType: _, ...rest } = result;
  return jsonResponse(200, success(id, rest));
}

function errorResponse(id: RequestId, error: ServerError): WireResponse {
  return jsonResponse(200, failure(id, error.code, error.message, error.data));
}
