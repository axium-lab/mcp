import { HEADER } from '../../protocol/headers.js';
import { ERROR_CODE, failure, type JsonRpcRequest } from '../../protocol/jsonrpc.js';
import { META } from '../../protocol/meta.js';
import { isRecord, parseClientCapabilities, parseImplementation } from '../../protocol/validate.js';
import type { ProtocolVersion } from '../../protocol/versions.js';
import type { Read, Sender } from '../types/read.js';
import type { WireRequest } from '../types/wire.js';
import { jsonResponse, singleHeader } from '../wire.js';

// How a client talks since 2026-07-28: no handshake and no session. Every request stands
// alone and says, in `_meta`, which version it speaks and what the client can do. It also
// repeats parts of itself in HTTP headers, and the two have to agree.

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

  const protocolVersion = supported.find((version) => version === requested);
  if (protocolVersion === undefined) {
    return refuse(ERROR_CODE.UNSUPPORTED_PROTOCOL_VERSION, 'Unsupported protocol version', { supported, requested });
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
