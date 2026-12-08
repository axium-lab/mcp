import type { JsonObject } from '../types/json.js';
import { isRecord } from './validate.js';

/** MCP narrows JSON-RPC here: an id is a string or an integer, never null. */
export type RequestId = string | number;

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: RequestId;
  method: string;
  params?: JsonObject;
}

/** A request without an id: the receiver must not answer it. */
export interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: JsonObject;
}

export interface JsonRpcSuccess {
  jsonrpc: '2.0';
  id: RequestId;
  result: JsonObject;
}

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcFailure {
  jsonrpc: '2.0';
  /** Absent when the request was too broken to read its id. */
  id?: RequestId;
  error: JsonRpcErrorObject;
}

export type JsonRpcResponse = JsonRpcSuccess | JsonRpcFailure;

export const ERROR_CODE = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  /** An `Mcp-*` header disagrees with the body, or a required one is missing. */
  HEADER_MISMATCH: -32020,
  /** The request needs a capability the client did not declare. */
  MISSING_REQUIRED_CLIENT_CAPABILITY: -32021,
  UNSUPPORTED_PROTOCOL_VERSION: -32022,
} as const;

export function request(id: RequestId, method: string, params?: JsonObject): JsonRpcRequest {
  return params === undefined ? { jsonrpc: '2.0', id, method } : { jsonrpc: '2.0', id, method, params };
}

export function notification(method: string, params?: JsonObject): JsonRpcNotification {
  return params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params };
}

export function success(id: RequestId, result: JsonObject): JsonRpcSuccess {
  return { jsonrpc: '2.0', id, result };
}

export function failure(id: RequestId | undefined, code: number, message: string, data?: unknown): JsonRpcFailure {
  const error: JsonRpcErrorObject = data === undefined ? { code, message } : { code, message, data };
  return id === undefined ? { jsonrpc: '2.0', error } : { jsonrpc: '2.0', id, error };
}

export type ReadMessage =
  | { ok: true; kind: 'request'; message: JsonRpcRequest }
  | { ok: true; kind: 'notification'; message: JsonRpcNotification }
  | { ok: true; kind: 'response'; message: JsonRpcResponse }
  | { ok: false; reason: string };

/**
 * Tells what an already-parsed JSON value is, and checks its envelope. It does not look
 * inside `params` or `result`: that depends on the method.
 *
 * An array is refused. JSON-RPC batches only ever existed in 2025-03-26 and were removed
 * in the next version, so this package does not speak them.
 */
export function readMessage(value: unknown): ReadMessage {
  if (Array.isArray(value)) return invalid('batches are not supported');
  if (!isRecord(value)) return invalid('not a JSON object');
  if (value.jsonrpc !== '2.0') return invalid('"jsonrpc" must be "2.0"');

  if ('method' in value) return readCall(value);
  if ('result' in value || 'error' in value) return readResponse(value);
  return invalid('neither a request, a notification nor a response');
}

function readCall(value: JsonObject): ReadMessage {
  const { id, method, params } = value;

  if (typeof method !== 'string' || method === '') return invalid('"method" must be a non-empty string');
  if (params !== undefined && !isRecord(params)) return invalid('"params" must be an object');

  if (id === undefined) {
    return { ok: true, kind: 'notification', message: notification(method, params) };
  }
  if (!isRequestId(id)) return invalid('"id" must be a string or an integer');
  return { ok: true, kind: 'request', message: request(id, method, params) };
}

function readResponse(value: JsonObject): ReadMessage {
  const { id, result, error } = value;

  if (result !== undefined && error !== undefined) return invalid('a response has "result" or "error", not both');

  if (error !== undefined) {
    // `null` is what plain JSON-RPC sends when it could not read the id.
    if (id !== undefined && id !== null && !isRequestId(id)) return invalid('"id" must be a string or an integer');
    if (!isRecord(error)) return invalid('"error" must be an object');
    if (typeof error.code !== 'number' || !Number.isInteger(error.code)) return invalid('"error.code" must be an integer');
    if (typeof error.message !== 'string') return invalid('"error.message" must be a string');
    return { ok: true, kind: 'response', message: failure(id ?? undefined, error.code, error.message, error.data) };
  }

  if (!isRequestId(id)) return invalid('"id" must be a string or an integer');
  if (!isRecord(result)) return invalid('"result" must be an object');
  return { ok: true, kind: 'response', message: success(id, result) };
}

function isRequestId(value: unknown): value is RequestId {
  return typeof value === 'string' || (typeof value === 'number' && Number.isInteger(value));
}

function invalid(reason: string): ReadMessage {
  return { ok: false, reason };
}
