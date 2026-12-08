import { ERROR_CODE, failure, readMessage, type RequestId } from '../protocol/jsonrpc.js';
import type { ResponseMessage, ServerMessage } from './types/messages.js';
import type { McpServer, McpServerOptions } from './types/server.js';
import type { WireRequest, WireResponse } from './types/wire.js';
import { emptyResponse, headerValues, jsonResponse } from './wire.js';

export function createServer(options: McpServerOptions = {}): McpServer {
  return { parse: (request) => parse(options, request) };
}

function parse(options: McpServerOptions, request: WireRequest): ServerMessage {
  // Before anything else: a page that may not talk to the server learns nothing from it.
  const origins = headerValues(request.headers, 'origin');
  if (origins.length > 0 && !isAllowed(options, origins)) {
    return refuse(403, ERROR_CODE.INVALID_REQUEST, 'Origin not allowed');
  }

  // GET opened a stream and DELETE closed a session before 2026-07-28. There is neither here.
  if (request.method.toUpperCase() !== 'POST') return answer(emptyResponse(405, { allow: 'POST' }));

  const read = readMessage(request.body);
  if (!read.ok) return refuse(400, ERROR_CODE.INVALID_REQUEST, `Invalid request: ${read.reason}`);

  switch (read.kind) {
    case 'notification':
      // Nothing a client notifies changes anything here, so all of them are welcome.
      return answer(emptyResponse(202));
    case 'response':
      // The server never asks the client anything, so there is nothing to answer.
      return refuse(400, ERROR_CODE.INVALID_REQUEST, 'Invalid request: this server sends no requests to answer');
    case 'request':
      return refuse(404, ERROR_CODE.METHOD_NOT_FOUND, 'Method not found', read.message.id);
  }
}

/** A request that names two origins is not trusted, and neither is one `allowOrigin` chokes on. */
function isAllowed(options: McpServerOptions, origins: string[]): boolean {
  const [origin] = origins;
  if (origin === undefined || origins.length > 1 || options.allowOrigin === undefined) return false;

  try {
    return options.allowOrigin(origin) === true;
  } catch {
    return false;
  }
}

function answer(response: WireResponse): ResponseMessage {
  return { kind: 'response', response };
}

function refuse(status: number, code: number, message: string, id?: RequestId): ResponseMessage {
  return answer(jsonResponse(status, failure(id, code, message)));
}
