import type { JsonRpcResponse } from '../protocol/jsonrpc.js';
import type { WireRequest, WireResponse } from './types/wire.js';

/**
 * Every value a header arrived with: none when it is absent, several when it was repeated.
 * `name` is lower-case. The whole set is walked once, because nothing promises that the
 * names in it are lower-case too, or that the same name is not there twice in two cases.
 */
export function headerValues(headers: WireRequest['headers'], name: string): string[] {
  const values: string[] = [];

  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined || key.toLowerCase() !== name) continue;
    if (typeof value === 'string') values.push(value);
    else values.push(...value);
  }

  return values;
}

/** The value of a header that must be there exactly once, or undefined when it is not. */
export function singleHeader(headers: WireRequest['headers'], name: string): string | undefined {
  const values = headerValues(headers, name);
  return values.length === 1 ? values[0] : undefined;
}

export function jsonResponse(status: number, body: JsonRpcResponse): WireResponse {
  return { status, headers: { 'content-type': 'application/json' }, body: { ...body } };
}

export function emptyResponse(status: number, headers: { [name: string]: string } = {}): WireResponse {
  return { status, headers };
}
