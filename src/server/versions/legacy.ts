import { ERROR_CODE, failure, type JsonRpcRequest, type RequestId, success } from '../../protocol/jsonrpc.js';
import { parseClientCapabilities, parseImplementation } from '../../protocol/validate.js';
import { eraOf, type ProtocolVersion } from '../../protocol/versions.js';
import type { JsonObject } from '../../types/json.js';
import type { CallToolMessage, DiscoverMessage, DiscoverReply, ListToolsMessage, ServerError } from '../types/messages.js';
import type { Read } from '../types/read.js';
import type { WireRequest, WireResponse } from '../types/wire.js';
import { jsonResponse } from '../wire.js';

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
  _headers: WireRequest['headers'],
  message: JsonRpcRequest,
): Read<DiscoverMessage | ListToolsMessage | CallToolMessage> {
  const { id, method } = message;
  const params = message.params ?? {};

  switch (method) {
    case 'ping':
      // A client may ask whether the server is there at any time, even before greeting it.
      return { ok: false, response: jsonResponse(200, success(id, {})) };
    case 'initialize':
      return readInitialize(id, params, supported);
    default:
      return refuse(id, ERROR_CODE.METHOD_NOT_FOUND, 'Method not found');
  }
}

function refuse(id: RequestId, code: number, text: string): Read<never> {
  return { ok: false, response: jsonResponse(200, failure(id, code, text)) };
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

function errorResponse(id: RequestId, error: ServerError): WireResponse {
  return jsonResponse(200, failure(id, error.code, error.message, error.data));
}
