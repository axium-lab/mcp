import { LATEST_PROTOCOL_VERSION } from '../protocol/versions.js';
import { Call } from './http/transport.js';
import type { McpClient } from './types/client.js';
import type { ClientResult } from './types/errors.js';
import type { ClientRequestOptions, McpClientOptions } from './types/options.js';
import type { Context, Outcome } from './types/transport.js';
import * as modern from './versions/modern.js';

/**
 * A client for one MCP server. It is configuration and nothing else: no connection is
 * opened here, and nothing is remembered between calls, so creating one is free and it
 * works the same on every instance of a service.
 *
 * Its methods never throw for a failure that can be expected: they resolve to
 * `{ ok: false, error }`.
 */
export function createClient(options: McpClientOptions): McpClient {
  // A copy: changing the object given afterwards does not change the client.
  const settings: McpClientOptions = { ...options };
  const traceId = options.traceId ?? crypto.randomUUID();

  /** Runs one operation as one call: a time limit, a callId, and a result with its timing. */
  async function run<T>(request: ClientRequestOptions | undefined, operation: (context: Context) => Promise<Outcome<T>>): Promise<ClientResult<T>> {
    const call = new Call(settings, traceId, request);
    const outcome = await operation({ call, options: settings, version: LATEST_PROTOCOL_VERSION });
    return outcome.ok ? call.done(outcome.value) : call.fail(outcome.error);
  }

  return {
    discover: (request) => run(request, (context) => modern.discover(context)),
    listTools: (request) => run(request, (context) => modern.listTools(context, request)),
    callTool: (name, args, request) => run(request, (context) => modern.callTool(context, name, args, request)),
  };
}
