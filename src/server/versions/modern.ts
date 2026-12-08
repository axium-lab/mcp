import { decodeHeaderValue, HEADER } from '../../protocol/headers.js';
import { ERROR_CODE, failure, type JsonRpcRequest, type RequestId, success } from '../../protocol/jsonrpc.js';
import { META } from '../../protocol/meta.js';
import { isRecord, parseClientCapabilities, parseImplementation } from '../../protocol/validate.js';
import { eraOf, type ProtocolVersion } from '../../protocol/versions.js';
import type { JsonObject } from '../../types/json.js';
import type { CallToolResult, InputRequiredResult, InputResponses } from '../../types/results.js';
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
import { jsonResponse, singleHeader } from '../wire.js';

// How a client talks since 2026-07-28: no handshake and no session. Every request stands
// alone and says, in `_meta`, which version it speaks and what the client can do. It also
// repeats parts of itself in HTTP headers, and the two have to agree.

// ----------------------------------------------------------------- request --

/** Reads a request down to the message the consumer answers, or refuses it. */
export function readRequest(
  supported: readonly ProtocolVersion[],
  headers: WireRequest['headers'],
  message: JsonRpcRequest,
): Read<DiscoverMessage | ListToolsMessage | CallToolMessage> {
  const sender = readSender(supported, headers, message);
  if (!sender.ok) return sender;

  const { id, method } = message;
  const params = message.params ?? {};
  const base = { ...sender.value, error: (error: ServerError) => errorResponse(id, error) };

  switch (method) {
    case 'server/discover':
      return { ok: true, value: { kind: 'discover', ...base, respond: (reply) => discoverResponse(id, supported, reply) } };
    case 'tools/list':
      return readListTools(id, params, base);
    case 'tools/call':
      return readCallTool(id, params, headers, base);
    default:
      return { ok: false, response: jsonResponse(404, failure(id, ERROR_CODE.METHOD_NOT_FOUND, 'Method not found')) };
  }
}

/** What every message has: who sent the request, and how to answer it with an error. */
type Base = Sender & Pick<DiscoverMessage, 'error'>;

function refuse(id: RequestId, code: number, text: string): Read<never> {
  return { ok: false, response: jsonResponse(400, failure(id, code, text)) };
}

function readListTools(id: RequestId, params: JsonObject, base: Base): Read<ListToolsMessage> {
  const cursor = params.cursor ?? undefined;
  if (cursor !== undefined && typeof cursor !== 'string') return refuse(id, ERROR_CODE.INVALID_PARAMS, 'params.cursor must be a string');

  const message: ListToolsMessage = { kind: 'list_tools', ...base, respond: (reply) => listToolsResponse(id, reply) };
  if (cursor !== undefined) message.cursor = cursor;
  return { ok: true, value: message };
}

function readCallTool(id: RequestId, params: JsonObject, headers: WireRequest['headers'], base: Base): Read<CallToolMessage> {
  const invalid = (text: string): Read<never> => refuse(id, ERROR_CODE.INVALID_PARAMS, text);

  const name = params.name ?? undefined;
  if (typeof name !== 'string' || name === '') return invalid('params.name is required and must be a non-empty string');

  // The header may carry the name as Base64, when it has characters HTTP cannot.
  const repeated = singleHeader(headers, HEADER.NAME);
  const decoded = repeated === undefined ? undefined : decodeHeaderValue(repeated);
  if (decoded === undefined || !decoded.ok || decoded.value !== name) {
    return refuse(id, ERROR_CODE.HEADER_MISMATCH, 'The Mcp-Name header is required, once, and must be params.name');
  }

  const args = params.arguments ?? {};
  if (!isRecord(args)) return invalid('params.arguments must be an object');

  const inputResponses = params.inputResponses ?? undefined;
  if (inputResponses !== undefined && !isInputResponses(inputResponses)) {
    return invalid('params.inputResponses must be an object of objects');
  }

  const requestState = params.requestState ?? undefined;
  if (requestState !== undefined && typeof requestState !== 'string') return invalid('params.requestState must be a string');

  const message: CallToolMessage = {
    kind: 'call_tool',
    ...base,
    name,
    arguments: args,
    respond: (result) => callToolResponse(id, result),
  };
  if (inputResponses !== undefined) message.inputResponses = inputResponses;
  if (requestState !== undefined) message.requestState = requestState;
  return { ok: true, value: message };
}

function isInputResponses(value: unknown): value is InputResponses {
  return isRecord(value) && Object.values(value).every(isRecord);
}

// ------------------------------------------------------------------ sender --

/**
 * Checks what every request must carry, whatever its method, and reads who sent it.
 *
 * The headers go first: they are what tells a request in a version this server does not
 * speak, whose body cannot be expected to look like anything known.
 */
export function readSender(
  supported: readonly ProtocolVersion[],
  headers: WireRequest['headers'],
  message: JsonRpcRequest,
): Read<Sender> {
  const refuse = (code: number, text: string, data?: unknown): Read<never> => {
    return { ok: false, response: jsonResponse(400, failure(message.id, code, text, data)) };
  };

  const requested = singleHeader(headers, HEADER.PROTOCOL_VERSION);
  if (requested === undefined) return refuse(ERROR_CODE.HEADER_MISMATCH, 'The MCP-Protocol-Version header is required, once');

  // A version of 2025 the server speaks is still not one a request like this can be made in.
  const protocolVersion = supported.find((version) => version === requested && eraOf(version) === 'modern');
  if (protocolVersion === undefined) {
    return refuse(ERROR_CODE.UNSUPPORTED_PROTOCOL_VERSION, 'Unsupported protocol version', { supported: [...supported], requested });
  }

  if (singleHeader(headers, HEADER.METHOD) !== message.method) {
    return refuse(ERROR_CODE.HEADER_MISMATCH, 'The Mcp-Method header is required, once, and must be the method of the request');
  }

  const meta = message.params?._meta ?? undefined;
  if (!isRecord(meta)) return refuse(ERROR_CODE.INVALID_PARAMS, 'params._meta is required and must be an object');

  const declared = meta[META.PROTOCOL_VERSION] ?? undefined;
  if (declared === undefined) return refuse(ERROR_CODE.INVALID_PARAMS, `params._meta["${META.PROTOCOL_VERSION}"] is required`);
  if (declared !== requested) {
    return refuse(ERROR_CODE.HEADER_MISMATCH, `The MCP-Protocol-Version header must be params._meta["${META.PROTOCOL_VERSION}"]`);
  }

  const declaredCapabilities = meta[META.CLIENT_CAPABILITIES] ?? undefined;
  if (declaredCapabilities === undefined) {
    return refuse(ERROR_CODE.INVALID_PARAMS, `params._meta["${META.CLIENT_CAPABILITIES}"] is required`);
  }
  const capabilities = parseClientCapabilities(declaredCapabilities);
  if (!capabilities.ok) return refuse(ERROR_CODE.INVALID_PARAMS, `Invalid client capabilities: ${capabilities.reason}`);

  const sender: Sender = { protocolVersion, capabilities: capabilities.value };

  const declaredInfo = meta[META.CLIENT_INFO] ?? undefined;
  if (declaredInfo !== undefined) {
    const clientInfo = parseImplementation(declaredInfo);
    if (!clientInfo.ok) return refuse(ERROR_CODE.INVALID_PARAMS, `Invalid client info: ${clientInfo.reason}`);
    sender.clientInfo = clientInfo.value;
  }

  return { ok: true, value: sender };
}

// --------------------------------------------------------------- responses --

function resultResponse(id: RequestId, result: JsonObject): WireResponse {
  return jsonResponse(200, success(id, result));
}

/** Only tools are served, so that is all the server says it offers. */
function discoverResponse(id: RequestId, supported: readonly ProtocolVersion[], reply: DiscoverReply): WireResponse {
  const result: JsonObject = {
    resultType: 'complete',
    supportedVersions: [...supported],
    capabilities: { tools: {} },
    ttlMs: reply.ttlMs ?? 0,
    cacheScope: reply.cacheScope ?? 'private',
    _meta: { [META.SERVER_INFO]: reply.serverInfo },
  };
  if (reply.instructions !== undefined) result.instructions = reply.instructions;
  return resultResponse(id, result);
}

/** Built member by member: the reply may be a whole `ToolList` from the client, with more in it. */
function listToolsResponse(id: RequestId, reply: ListToolsReply): WireResponse {
  const result: JsonObject = {
    resultType: 'complete',
    tools: reply.tools,
    ttlMs: reply.ttlMs ?? 0,
    cacheScope: reply.cacheScope ?? 'private',
  };
  if (reply.nextCursor !== undefined) result.nextCursor = reply.nextCursor;
  return resultResponse(id, result);
}

/** Sent whole, with whatever else it carries. A result from a 2025 server has no `resultType`. */
function callToolResponse(id: RequestId, result: CallToolResult | InputRequiredResult): WireResponse {
  return resultResponse(id, { ...result, resultType: result.resultType ?? 'complete' });
}

/**
 * An error the consumer decides on travels under a 200, as the official SDK sends them:
 * the request was fine. The one exception has its status set by the specification.
 */
function errorResponse(id: RequestId, error: ServerError): WireResponse {
  const status = error.code === ERROR_CODE.MISSING_REQUIRED_CLIENT_CAPABILITY ? 400 : 200;
  return jsonResponse(status, failure(id, error.code, error.message, error.data));
}
