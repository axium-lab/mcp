import { type Checked, isRecord } from '../../protocol/validate.js';
import type { JsonObject } from '../../types/json.js';

// What both families of versions share when reading a request: the parameters of
// `tools/list` and `tools/call` that have been the same since 2025-03-26.

/** The page of tools asked for: undefined for the first one. */
export function readCursor(params: JsonObject): Checked<string | undefined> {
  const cursor = params.cursor ?? undefined;
  if (cursor !== undefined && typeof cursor !== 'string') return { ok: false, reason: 'params.cursor must be a string' };
  return { ok: true, value: cursor };
}

/** The tool to run and its arguments, which are empty when the client sent none. */
export function readToolCall(params: JsonObject): Checked<{ name: string; arguments: JsonObject }> {
  const name = params.name ?? undefined;
  if (typeof name !== 'string' || name === '') return { ok: false, reason: 'params.name is required and must be a non-empty string' };

  const args = params.arguments ?? {};
  if (!isRecord(args)) return { ok: false, reason: 'params.arguments must be an object' };

  return { ok: true, value: { name, arguments: args } };
}
