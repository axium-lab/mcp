import { eraOf, isProtocolVersion, PROTOCOL_VERSIONS, type ProtocolVersion } from '../protocol/versions.js';
import { Call } from './http/transport.js';
import type { McpClient } from './types/client.js';
import type { ClientResult } from './types/errors.js';
import type { ClientRequestOptions, McpClientOptions } from './types/options.js';
import type { Context, Operation, Outcome } from './types/transport.js';
import { detect } from './versions/detect.js';
import * as legacy from './versions/legacy.js';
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
  async function run<T>(request: ClientRequestOptions | undefined, operation: Operation<T>): Promise<ClientResult<T>> {
    const call = new Call(settings, traceId, request);
    const outcome = await dispatch(call, operation);
    return outcome.ok ? call.done(outcome.value) : call.fail(outcome.error);
  }

  /** Sends the operation to the implementation for the server's protocol version. */
  async function dispatch<T>(call: Call, operation: Operation<T>): Promise<Outcome<T>> {
    const pinned: unknown = settings.protocolVersion;
    const context = (version: ProtocolVersion): Context => ({ call, options: settings, version });

    if (pinned === undefined) return detect(operation, context);
    if (!isProtocolVersion(pinned)) {
      return {
        ok: false,
        error: {
          kind: 'version_unsupported',
          message: `This client does not speak protocol version ${JSON.stringify(pinned)}`,
          supported: [...PROTOCOL_VERSIONS],
        },
      };
    }
    return eraOf(pinned) === 'modern' ? operation.modern(context(pinned)) : operation.legacy(context(pinned));
  }

  return {
    discover: (request) => run(request, { modern: modern.discover, legacy: (context) => legacy.discover(context, request) }),
    listTools: (request) =>
      run(request, {
        modern: (context) => modern.listTools(context, request),
        legacy: (context) => legacy.listTools(context, request),
      }),
    callTool: (name, args, request) =>
      run(request, {
        modern: (context) => modern.callTool(context, name, args, request),
        legacy: (context) => legacy.callTool(context, name, args, request),
      }),
  };
}
