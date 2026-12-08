import { describe, expect, it } from 'vitest';

import { toCallToolResult } from '../../src/client/to-call-tool-result.js';
import type { ClientError } from '../../src/client/types/errors.js';

const timing = { ms: 12 };
const failed = (error: ClientError) => toCallToolResult({ ok: false, error, timing });
const asError = (text: string) => ({ content: [{ type: 'text', text }], isError: true });

describe('toCallToolResult — a call that worked', () => {
  it('gives the result back untouched', () => {
    const value = { content: [{ type: 'text' as const, text: 'hello' }], structuredContent: { a: 1 } };

    expect(toCallToolResult({ ok: true, value, timing })).toBe(value);
  });

  it('gives back a tool that ran and failed as it is', () => {
    const value = { content: [{ type: 'text' as const, text: 'not found' }], isError: true };

    expect(toCallToolResult({ ok: true, value, timing })).toBe(value);
  });

  it('gives back a request for input as it is', () => {
    const value = { resultType: 'input_required' as const, requestState: 'opaque' };

    expect(toCallToolResult({ ok: true, value, timing })).toBe(value);
  });
});

describe('toCallToolResult — a call that did not', () => {
  it.each<[ClientError, string]>([
    [{ kind: 'timeout', message: 'No complete response after 30000 ms' }, 'The server did not respond in time.'],
    [{ kind: 'network', message: 'fetch failed: connect ECONNREFUSED 10.0.0.7:8443' }, 'The server could not be reached.'],
    [{ kind: 'aborted', message: 'The call was cancelled' }, 'The call was cancelled.'],
    [{ kind: 'url_not_approved', message: 'Destination not approved: http://169.254.169.254/' }, 'The destination is not allowed.'],
    [{ kind: 'headers_failed', message: 'The headers function failed: vault is sealed' }, 'The credentials for the server could not be obtained.'],
    [{ kind: 'too_large', message: 'Response exceeded 10485760 bytes', limit: 10485760 }, 'The server response was too large.'],
    [{ kind: 'unauthorized', message: 'The server requires credentials', status: 401, resourceMetadata: 'https://internal.example/.well-known/x' }, 'The server did not authorize the call.'],
    [{ kind: 'http', message: 'HTTP 502 Bad Gateway upstream 10.0.0.7 refused', status: 502 }, 'The server failed to handle the call.'],
    [{ kind: 'protocol', message: 'The server did not answer the request with a JSON-RPC response' }, 'The server returned an invalid response.'],
    [{ kind: 'version_unsupported', message: 'Unsupported protocol version', supported: ['2024-11-05'] }, 'The server does not speak a supported protocol version.'],
  ])('turns a $kind into a fixed sentence', (error, text) => {
    expect(failed(error)).toEqual(asError(text));
  });

  it('never repeats the message of an error that is not the server answering', () => {
    const secret = 'internal-host.corp:8443';
    const kinds = ['timeout', 'network', 'aborted', 'url_not_approved', 'headers_failed', 'protocol'] as const;

    for (const kind of kinds) {
      expect(JSON.stringify(failed({ kind, message: `something about ${secret}` }))).not.toContain(secret);
    }
  });

  it('passes on what the server itself answered', () => {
    expect(failed({ kind: 'rpc', message: 'Unknown tool: query_acounts', code: -32602, status: 200 })).toEqual(
      asError('The server returned an error: Unknown tool: query_acounts'),
    );
  });

  it('leaves the code and the data of a server error out', () => {
    const result = failed({ kind: 'rpc', message: 'Invalid params', code: -32602, status: 200, data: { stack: 'at /srv/app/tools.js:12' } });

    expect(JSON.stringify(result)).not.toMatch(/32602|stack|tools\.js/);
  });

  it('cuts a long server message short', () => {
    const result = failed({ kind: 'rpc', message: 'x'.repeat(5000), code: -32603, status: 200 });

    expect(result).toEqual(asError(`The server returned an error: ${'x'.repeat(2000)}…[truncated]`));
  });

  it('has a sentence for a server error without a message', () => {
    expect(failed({ kind: 'rpc', message: '  ', code: -32603, status: 200 })).toEqual(asError('The server returned an error.'));
  });
});
