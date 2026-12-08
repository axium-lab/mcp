import type { CallToolResult, InputRequiredResult } from '../types/results.js';
import type { ClientError, ClientErrorKind, ClientResult } from './types/errors.js';

/** How much of a server's own error message is passed on. */
const ERROR_MESSAGE_MAX_CHARS = 2_000;

/**
 * What the model is told when a call got no result. Fixed sentences: an error's `message`
 * can name hosts and internal addresses, and this text reaches the model and, through it,
 * whoever is talking to it.
 */
const FAILURE_TEXT: { [kind in Exclude<ClientErrorKind, 'rpc'>]: string } = {
  timeout: 'The server did not respond in time.',
  network: 'The server could not be reached.',
  aborted: 'The call was cancelled.',
  url_not_approved: 'The destination is not allowed.',
  headers_failed: 'The credentials for the server could not be obtained.',
  too_large: 'The server response was too large.',
  unauthorized: 'The server did not authorize the call.',
  http: 'The server failed to handle the call.',
  protocol: 'The server returned an invalid response.',
  version_unsupported: 'The server does not speak a supported protocol version.',
};

/**
 * Something to hand the model whatever happened. A call that worked gives its value back
 * untouched, an `InputRequiredResult` included. One that did not becomes a tool result
 * marked as an error.
 */
export function toCallToolResult(result: ClientResult<CallToolResult | InputRequiredResult>): CallToolResult | InputRequiredResult {
  if (result.ok) return result.value;
  return { content: [{ type: 'text', text: failureText(result.error) }], isError: true };
}

function failureText(error: ClientError): string {
  if (error.kind !== 'rpc') return FAILURE_TEXT[error.kind];

  // The one case that quotes the server: this is its own answer to the call (an unknown
  // tool, an argument it does not accept), and the model needs it to correct itself.
  const message = error.message.trim();
  if (message === '') return 'The server returned an error.';
  const quoted = message.length > ERROR_MESSAGE_MAX_CHARS ? `${message.slice(0, ERROR_MESSAGE_MAX_CHARS)}…[truncated]` : message;
  return `The server returned an error: ${quoted}`;
}
