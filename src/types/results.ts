import type { ContentBlock } from './content.js';
import type { JsonObject } from './json.js';

/**
 * What a tool returned.
 *
 * A tool that ran and failed is still a result: `isError` is true and `content` explains
 * the failure to the model.
 */
export interface CallToolResult {
  /** Absent means `'complete'`: servers older than 2026-07-28 do not send it. */
  resultType?: 'complete';
  content: ContentBlock[];
  /** Matches the tool's `outputSchema` when it declares one. */
  structuredContent?: unknown;
  /** Default: false. */
  isError?: boolean;
  _meta?: JsonObject;
}

/**
 * Something the server needs from the user before it can go on: `elicitation/create`,
 * `sampling/createMessage` or `roots/list`. This package carries it and never answers it,
 * so `params` is not typed further.
 */
export interface InputRequest {
  method: string;
  params?: JsonObject;
}

/** Keyed by a name the server chooses; the answers come back under the same keys. */
export type InputRequests = { [key: string]: InputRequest };

/** The answer to one `InputRequest`. Carried, never read. */
export type InputResponse = JsonObject;

export type InputResponses = { [key: string]: InputResponse };

/**
 * The server cannot finish the call yet. Answer `inputRequests`, then call the tool again
 * with the answers and with `requestState` exactly as received.
 *
 * At least one of `inputRequests` and `requestState` is present.
 */
export interface InputRequiredResult {
  resultType: 'input_required';
  inputRequests?: InputRequests;
  /** Opaque. Send it back untouched; leave it out if the server did not send one. */
  requestState?: string;
  _meta?: JsonObject;
}
