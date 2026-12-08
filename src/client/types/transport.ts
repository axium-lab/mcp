import type { JsonRpcNotification, JsonRpcRequest } from '../../protocol/jsonrpc.js';
import type { JsonObject } from '../../types/json.js';
import type { ClientError } from './errors.js';
import type { HttpMethod } from './events.js';

// Internal: these describe what the client's own files hand each other, and are not
// exported from the package.

/** One HTTP request the client wants made. */
export interface Exchange {
  httpMethod: HttpMethod;
  /** The headers the protocol asks for, lower-case. They win over the caller's. */
  headers: { [name: string]: string };
  /** Absent when the request has no body: closing a session. */
  message?: JsonRpcRequest | JsonRpcNotification;
  /** The tool being called. For events only. */
  tool?: string;
}

/**
 * How an exchange ended. `result` is there when a request was answered; a notification or
 * a bare DELETE has only a status, and it is up to the caller to judge it.
 */
export type Sent =
  | { ok: true; status: number; headers: Headers; result?: JsonObject }
  | { ok: false; error: ClientError };
