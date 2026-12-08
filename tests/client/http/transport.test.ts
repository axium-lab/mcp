import { describe, expect, it } from 'vitest';

import { request as rpcRequest, notification } from '../../../src/protocol/jsonrpc.js';
import { Call } from '../../../src/client/http/transport.js';
import type { Exchange } from '../../../src/client/types/transport.js';
import type { ClientEvent } from '../../../src/client/types/events.js';
import type { ClientRequestOptions, McpClientOptions } from '../../../src/client/types/options.js';
import { hang, json, redirect, result, sse, stubFetch } from '../../helpers.js';

const URL_ = 'https://mcp.example.com/mcp';

const toolsList: Exchange = {
  httpMethod: 'POST',
  headers: { 'mcp-method': 'tools/list', 'mcp-protocol-version': '2026-07-28' },
  message: rpcRequest(1, 'tools/list'),
};

function call(options: Partial<McpClientOptions>, request?: ClientRequestOptions): Call {
  return new Call({ url: URL_, ...options }, 'trace-1', request);
}

/** A body that sends these pieces and is then left open, as a server that keeps streaming would. */
function openStream(pieces: string[], onCancel: () => void = () => {}): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) controller.enqueue(encoder.encode(piece));
    },
    cancel: onCancel,
  });
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

describe('Call.send — the request', () => {
  it('posts the message as JSON with the headers the protocol asks for', async () => {
    const { fetch, requests } = stubFetch([json(result(1, { tools: [] }))]);

    const sent = await call({ fetch }).send(toolsList);

    expect(sent).toMatchObject({ ok: true, status: 200, result: { tools: [] } });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      url: URL_,
      method: 'POST',
      body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        'mcp-method': 'tools/list',
        'mcp-protocol-version': '2026-07-28',
      },
    });
  });

  it('sends a request without a message with no body and no content type', async () => {
    const { fetch, requests } = stubFetch([new Response(null, { status: 200 })]);

    const sent = await call({ fetch }).send({ httpMethod: 'DELETE', headers: { 'mcp-session-id': 'abc' } });

    expect(sent).toMatchObject({ ok: true, status: 200 });
    expect(requests[0]?.method).toBe('DELETE');
    expect(requests[0]?.body).toBeUndefined();
    expect(requests[0]?.headers).not.toHaveProperty('content-type');
  });

  it('uses the platform fetch when none is given', async () => {
    const original = globalThis.fetch;
    const { fetch, requests } = stubFetch([json(result(1))]);
    globalThis.fetch = fetch;
    try {
      expect(await call({}).send(toolsList)).toMatchObject({ ok: true });
      expect(requests).toHaveLength(1);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('hands out a new JSON-RPC id each time, from 1', () => {
    const one = call({});

    expect([one.nextId(), one.nextId(), one.nextId()]).toEqual([1, 2, 3]);
    expect(call({}).nextId()).toBe(1);
  });
});

describe('Call.send — the caller headers', () => {
  it('adds what the headers function returns, lower-cased', async () => {
    const { fetch, requests } = stubFetch([json(result(1))]);

    await call({ fetch, headers: () => ({ Authorization: 'Bearer abc', 'X-Tenant': 'acme' }) }).send(toolsList);

    expect(requests[0]?.headers).toMatchObject({ authorization: 'Bearer abc', 'x-tenant': 'acme' });
  });

  it('awaits an asynchronous headers function', async () => {
    const { fetch, requests } = stubFetch([json(result(1))]);

    await call({ fetch, headers: async () => ({ authorization: 'Bearer late' }) }).send(toolsList);

    expect(requests[0]?.headers.authorization).toBe('Bearer late');
  });

  it('calls the headers function again for every exchange', async () => {
    const { fetch, requests } = stubFetch([json(result(1)), json(result(1))]);
    let token = 0;
    const one = call({ fetch, headers: () => ({ authorization: `Bearer ${++token}` }) });

    await one.send(toolsList);
    await one.send(toolsList);

    expect(requests.map((request) => request.headers.authorization)).toEqual(['Bearer 1', 'Bearer 2']);
  });

  it('does not let the caller replace what the protocol sets', async () => {
    const { fetch, requests } = stubFetch([json(result(1))]);
    const headers = () => ({
      Accept: 'text/html',
      'Content-Type': 'text/plain',
      'Content-Length': '1',
      'Mcp-Method': 'tools/call',
      'MCP-Protocol-Version': '1999-01-01',
      'Mcp-Session-Id': 'stolen',
      'mcp-param-region': 'eu',
    });

    await call({ fetch, headers }).send(toolsList);

    expect(requests[0]?.headers).toEqual({
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      'mcp-method': 'tools/list',
      'mcp-protocol-version': '2026-07-28',
    });
  });

  it.each([
    ['throws', () => { throw new Error('vault is sealed'); }, 'The headers function failed: vault is sealed'],
    ['rejects', () => Promise.reject(new Error('vault is sealed')), 'The headers function failed: vault is sealed'],
    ['returns nothing', () => undefined, 'The headers function did not return an object'],
    ['returns an array', () => [], 'The headers function did not return an object'],
    ['returns a value that is not a string', () => ({ authorization: 7 }), 'The headers function returned a "authorization" that is not a string'],
  ])('sends nothing when the headers function %s', async (_label, headers, message) => {
    const { fetch, requests } = stubFetch([]);

    const sent = await call({ fetch, headers: headers as never }).send(toolsList);

    expect(sent).toEqual({ ok: false, error: { kind: 'headers_failed', message } });
    expect(requests).toHaveLength(0);
  });

  it('refuses headers HTTP cannot carry, naming them without their values', async () => {
    const { fetch, requests } = stubFetch([]);

    const sent = await call({ fetch, headers: () => ({ authorization: 'Bearer secret\r\nx-evil: 1' }) }).send(toolsList);

    expect(sent).toEqual({
      ok: false,
      error: { kind: 'headers_failed', message: 'The headers function returned headers HTTP cannot carry: authorization' },
    });
    expect(requests).toHaveLength(0);
  });
});

describe('Call.send — the answer', () => {
  it('reads a JSON-RPC error into an rpc error', async () => {
    const { fetch } = stubFetch([json({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'Unknown tool' } })]);

    expect(await call({ fetch }).send(toolsList)).toEqual({ ok: false, error: { kind: 'rpc', message: 'Unknown tool', code: -32602, status: 200 } });
  });

  it('reads a JSON-RPC error sent with a failed status', async () => {
    const error = { code: -32022, message: 'Unsupported protocol version', data: { supported: ['2025-11-25'], requested: '2026-07-28' } };
    const { fetch } = stubFetch([json({ jsonrpc: '2.0', id: 1, error }, { status: 400 })]);

    expect(await call({ fetch }).send(toolsList)).toEqual({
      ok: false,
      error: { kind: 'version_unsupported', message: 'Unsupported protocol version', supported: ['2025-11-25'] },
    });
  });

  it('reads an error without an id, which is how a server answers what it could not read', async () => {
    const { fetch } = stubFetch([json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, { status: 400 })]);

    expect(await call({ fetch }).send(toolsList)).toMatchObject({ ok: false, error: { kind: 'rpc', code: -32700, status: 400 } });
  });

  it('gives back the response headers', async () => {
    const { fetch } = stubFetch([json(result(1), { headers: { 'mcp-session-id': 'abc' } })]);

    const sent = await call({ fetch }).send(toolsList);

    expect(sent.ok && sent.headers.get('mcp-session-id')).toBe('abc');
  });

  it('reads JSON whatever the content type says', async () => {
    const { fetch } = stubFetch([new Response(JSON.stringify(result(1, { a: 1 })), { headers: { 'content-type': 'text/plain' } })]);

    expect(await call({ fetch }).send(toolsList)).toMatchObject({ ok: true, result: { a: 1 } });
  });

  it.each([
    ['is not JSON', new Response('<html>hello</html>')],
    ['is empty', new Response(null, { status: 202 })],
    ['is JSON but not JSON-RPC', json({ tools: [] })],
    ['answers another request', json(result(2))],
    ['is a notification', json({ jsonrpc: '2.0', method: 'notifications/progress' })],
    ['is a batch', json([result(1)])],
  ])('calls it a protocol error when a successful answer %s', async (_label, response) => {
    const { fetch } = stubFetch([response]);

    expect(await call({ fetch }).send(toolsList)).toEqual({
      ok: false,
      error: { kind: 'protocol', message: 'The server did not answer the request with a JSON-RPC response' },
    });
  });

  it('reports a failed status that is not MCP as an http error, quoting the body', async () => {
    const { fetch } = stubFetch([new Response('upstream connect error', { status: 502, statusText: 'Bad Gateway' })]);

    expect(await call({ fetch }).send(toolsList)).toEqual({
      ok: false,
      error: { kind: 'http', message: 'HTTP 502 Bad Gateway upstream connect error', status: 502 },
    });
  });

  it('quotes only the start of a long body', async () => {
    const { fetch } = stubFetch([new Response('x'.repeat(5000), { status: 500 })]);

    const sent = await call({ fetch }).send(toolsList);

    expect(!sent.ok && sent.error.message).toBe(`HTTP 500 ${'x'.repeat(200)}…`);
  });

  it('does not take a result sent with a failed status for an answer', async () => {
    const { fetch } = stubFetch([json(result(1, { tools: [] }), { status: 500 })]);

    expect(await call({ fetch }).send(toolsList)).toMatchObject({ ok: false, error: { kind: 'http', status: 500 } });
  });

  it.each([
    [401, 'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource", scope="files:read"', { resourceMetadata: 'https://mcp.example.com/.well-known/oauth-protected-resource', scope: 'files:read' }],
    [403, 'Bearer error="insufficient_scope", scope="files:write"', { challenge: 'insufficient_scope', scope: 'files:write' }],
  ] as const)('reports a %i as unauthorized, with what the server asks for', async (status, challenge, expected) => {
    const { fetch } = stubFetch([new Response('nope', { status, headers: { 'www-authenticate': challenge } })]);

    expect(await call({ fetch }).send(toolsList)).toMatchObject({ ok: false, error: { kind: 'unauthorized', status, ...expected } });
  });

  it('leaves it to the caller to judge the status of what is not a request', async () => {
    const { fetch } = stubFetch([new Response(null, { status: 202 }), new Response('nope', { status: 405 })]);
    const one = call({ fetch });

    expect(await one.send({ httpMethod: 'POST', headers: {}, message: notification('notifications/initialized') })).toMatchObject({ ok: true, status: 202 });
    expect(await one.send({ httpMethod: 'DELETE', headers: {} })).toMatchObject({ ok: true, status: 405 });
  });

  it('still reports a 401 for what is not a request', async () => {
    const { fetch } = stubFetch([new Response(null, { status: 401 })]);

    const sent = await call({ fetch }).send({ httpMethod: 'POST', headers: {}, message: notification('notifications/initialized') });

    expect(sent).toMatchObject({ ok: false, error: { kind: 'unauthorized', status: 401 } });
  });
});

describe('Call.send — an event stream', () => {
  const progress = { jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: 1, progress: 50 } };

  it('skips the notifications and returns the response', async () => {
    const { fetch } = stubFetch([sse(progress, progress, result(1, { content: [] }))]);

    expect(await call({ fetch }).send(toolsList)).toMatchObject({ ok: true, result: { content: [] } });
  });

  it('skips responses to other requests, requests from the server and what is not JSON', async () => {
    const ping = { jsonrpc: '2.0', id: 99, method: 'ping' };
    const text = `data: not json\n\ndata: ${JSON.stringify(result(7))}\n\ndata: ${JSON.stringify(ping)}\n\nevent: other\ndata: ${JSON.stringify(result(1, { wrong: true }))}\n\ndata: ${JSON.stringify(result(1, { right: true }))}\n\n`;
    const { fetch } = stubFetch([new Response(text, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } })]);

    expect(await call({ fetch }).send(toolsList)).toMatchObject({ ok: true, result: { right: true } });
  });

  it('reads an error sent on the stream', async () => {
    const { fetch } = stubFetch([sse(progress, { jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'boom' } })]);

    expect(await call({ fetch }).send(toolsList)).toEqual({ ok: false, error: { kind: 'rpc', message: 'boom', code: -32603, status: 200 } });
  });

  it('stops at the response and closes a stream the server keeps open', async () => {
    let cancelled = false;
    const stream = openStream([`data: ${JSON.stringify(result(1, { done: true }))}\n\n`], () => { cancelled = true; });
    const { fetch } = stubFetch([stream]);

    expect(await call({ fetch }).send(toolsList)).toMatchObject({ ok: true, result: { done: true } });
    expect(cancelled).toBe(true);
  });

  it('reads a response split across pieces, in the middle of a character too', async () => {
    const bytes = new TextEncoder().encode(`data: ${JSON.stringify(result(1, { text: '世界 🚀' }))}\n\n`);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    });
    const { fetch } = stubFetch([new Response(body, { headers: { 'content-type': 'text/event-stream' } })]);

    expect(await call({ fetch }).send(toolsList)).toMatchObject({ ok: true, result: { text: '世界 🚀' } });
  });

  it('calls it a protocol error when the stream ends without the response', async () => {
    const { fetch } = stubFetch([sse(progress)]);

    expect(await call({ fetch }).send(toolsList)).toMatchObject({ ok: false, error: { kind: 'protocol' } });
  });

  it('does not take an event the stream left unfinished for the response', async () => {
    const { fetch } = stubFetch([new Response(`data: ${JSON.stringify(result(1))}\n`, { headers: { 'content-type': 'text/event-stream' } })]);

    expect(await call({ fetch }).send(toolsList)).toMatchObject({ ok: false, error: { kind: 'protocol' } });
  });
});

describe('Call.send — the size limit', () => {
  const big = (bytes: number) => json(result(1, { text: 'x'.repeat(bytes) }));

  it('accepts a body exactly at the limit and refuses one byte more', async () => {
    const exact = JSON.stringify(result(1, { t: '' })).length;
    const at = stubFetch([new Response(JSON.stringify(result(1, { t: 'x'.repeat(1000 - exact) })))]);
    const over = stubFetch([new Response(JSON.stringify(result(1, { t: 'x'.repeat(1001 - exact) })))]);

    expect(await call({ fetch: at.fetch, maxResponseBytes: 1000 }).send(toolsList)).toMatchObject({ ok: true });
    expect(await call({ fetch: over.fetch, maxResponseBytes: 1000 }).send(toolsList)).toEqual({
      ok: false,
      error: { kind: 'too_large', message: 'Response exceeded 1000 bytes', limit: 1000 },
    });
  });

  it('refuses on content-length alone, without reading', async () => {
    let read = false;
    const body = new ReadableStream<Uint8Array>({ pull() { read = true; } }, { highWaterMark: 0 });
    const { fetch } = stubFetch([new Response(body, { headers: { 'content-length': '5000' } })]);

    expect(await call({ fetch, maxResponseBytes: 1000 }).send(toolsList)).toMatchObject({ ok: false, error: { kind: 'too_large' } });
    expect(read).toBe(false);
  });

  it('applies to an event stream too, and closes it', async () => {
    let cancelled = false;
    const noise = `: ${'x'.repeat(600)}\n`;
    const { fetch } = stubFetch([openStream([noise, noise, noise], () => { cancelled = true; })]);

    expect(await call({ fetch, maxResponseBytes: 1000 }).send(toolsList)).toMatchObject({ ok: false, error: { kind: 'too_large', limit: 1000 } });
    expect(cancelled).toBe(true);
  });

  it('applies to the body of a failed status', async () => {
    const { fetch } = stubFetch([new Response('x'.repeat(5000), { status: 500 })]);

    expect(await call({ fetch, maxResponseBytes: 1000 }).send(toolsList)).toMatchObject({ ok: false, error: { kind: 'too_large' } });
  });

  it('defaults to 10 MiB, and ignores a limit that is not a positive number', async () => {
    const { fetch } = stubFetch(() => big(1024 * 1024));

    expect(await call({ fetch }).send(toolsList)).toMatchObject({ ok: true });
    expect(await call({ fetch, maxResponseBytes: 0 }).send(toolsList)).toMatchObject({ ok: true });
    expect(await call({ fetch, maxResponseBytes: Number.NaN }).send(toolsList)).toMatchObject({ ok: true });
  });
});

describe('Call.send — redirects', () => {
  it.each([307, 308])('follows a %i with the same method, body and headers', async (status) => {
    const { fetch, requests } = stubFetch([redirect(status, '/v2/mcp'), json(result(1, { moved: true }))]);

    const sent = await call({ fetch, headers: () => ({ authorization: 'Bearer abc' }) }).send(toolsList);

    expect(sent).toMatchObject({ ok: true, result: { moved: true } });
    expect(requests.map((request) => request.url)).toEqual([URL_, 'https://mcp.example.com/v2/mcp']);
    expect(requests[1]).toMatchObject({ method: 'POST', body: requests[0]?.body, headers: requests[0]?.headers });
  });

  it.each([301, 302, 303])('does not follow a %i, which would not keep the method', async (status) => {
    const { fetch, requests } = stubFetch([redirect(status, 'https://mcp.example.com/v2/mcp')]);

    expect(await call({ fetch }).send(toolsList)).toEqual({
      ok: false,
      error: { kind: 'http', message: `HTTP ${status} redirect, which does not keep the request method: ${URL_}`, status },
    });
    expect(requests).toHaveLength(1);
  });

  it('gives up after five redirects', async () => {
    const { fetch, requests } = stubFetch(() => redirect(307, '/again'));

    expect(await call({ fetch }).send(toolsList)).toEqual({ ok: false, error: { kind: 'http', message: 'More than 5 redirects', status: 307 } });
    expect(requests).toHaveLength(6);
  });

  it('drops the caller headers and the session for good once a redirect leaves the origin', async () => {
    const { fetch, requests } = stubFetch([
      redirect(307, 'https://elsewhere.example.net/mcp'),
      redirect(307, 'https://mcp.example.com/back'),
      json(result(1)),
    ]);
    const exchange: Exchange = { ...toolsList, headers: { ...toolsList.headers, 'mcp-session-id': 'abc' } };

    await call({ fetch, headers: () => ({ authorization: 'Bearer abc', 'x-api-key': 'k' }) }).send(exchange);

    expect(requests[0]?.headers).toMatchObject({ authorization: 'Bearer abc', 'x-api-key': 'k', 'mcp-session-id': 'abc' });
    for (const request of requests.slice(1)) {
      expect(request.headers).toEqual({
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        'mcp-method': 'tools/list',
        'mcp-protocol-version': '2026-07-28',
      });
    }
  });

  it.each([
    ['another host', 'https://other.example.com/mcp'],
    ['another scheme', 'http://mcp.example.com/mcp'],
    ['another port', 'https://mcp.example.com:8443/mcp'],
  ])('counts %s as leaving the origin', async (_label, location) => {
    const { fetch, requests } = stubFetch([redirect(308, location), json(result(1))]);

    await call({ fetch, headers: () => ({ authorization: 'Bearer abc' }) }).send(toolsList);

    expect(requests[1]?.headers).not.toHaveProperty('authorization');
  });

  it('reads a status that looks like a redirect but has no location as the answer', async () => {
    const { fetch } = stubFetch([new Response('moved', { status: 307 })]);

    expect(await call({ fetch }).send(toolsList)).toMatchObject({ ok: false, error: { kind: 'http', status: 307 } });
  });

  it('reports a redirect it cannot check instead of following it blindly', async () => {
    const opaque = Object.defineProperty(new Response(null), 'type', { value: 'opaqueredirect' });
    const { fetch } = stubFetch([opaque]);

    expect(await call({ fetch }).send(toolsList)).toMatchObject({ ok: false, error: { kind: 'network' } });
  });

  it('asks fetch not to follow redirects by itself', async () => {
    let mode: string | undefined;
    const fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      mode = init?.redirect;
      return json(result(1));
    }) as typeof globalThis.fetch;

    await call({ fetch }).send(toolsList);

    expect(mode).toBe('manual');
  });
});

describe('Call.send — approveUrl', () => {
  it('asks before the first request and before every redirect', async () => {
    const { fetch } = stubFetch([redirect(307, 'https://b.example.com/mcp'), redirect(308, '/final'), json(result(1))]);
    const asked: string[] = [];

    await call({ fetch, approveUrl: (url) => { asked.push(url.href); return true; } }).send(toolsList);

    expect(asked).toEqual([URL_, 'https://b.example.com/mcp', 'https://b.example.com/final']);
  });

  it.each([
    ['returns false', () => false, `Destination not approved: ${URL_}`],
    ['resolves to false', async () => false, `Destination not approved: ${URL_}`],
    ['returns something that is not true', () => 'yes' as never, `Destination not approved: ${URL_}`],
    ['throws', () => { throw new Error('dns down'); }, `Destination check failed for ${URL_}: dns down`],
    ['rejects', () => Promise.reject(new Error('dns down')), `Destination check failed for ${URL_}: dns down`],
  ])('sends nothing when it %s', async (_label, approveUrl, message) => {
    const { fetch, requests } = stubFetch([]);

    expect(await call({ fetch, approveUrl }).send(toolsList)).toEqual({ ok: false, error: { kind: 'url_not_approved', message } });
    expect(requests).toHaveLength(0);
  });

  it('stops at a redirect it does not approve', async () => {
    const { fetch, requests } = stubFetch([redirect(307, 'http://169.254.169.254/latest/meta-data')]);

    const sent = await call({ fetch, approveUrl: (url) => url.hostname === 'mcp.example.com' }).send(toolsList);

    expect(sent).toMatchObject({ ok: false, error: { kind: 'url_not_approved', message: 'Destination not approved: http://169.254.169.254/latest/meta-data' } });
    expect(requests).toHaveLength(1);
  });

  it('cannot be used to change where the request goes', async () => {
    const { fetch, requests } = stubFetch([json(result(1))]);

    await call({ fetch, approveUrl: (url) => { url.hostname = 'evil.example.net'; return true; } }).send(toolsList);

    expect(requests[0]?.url).toBe(URL_);
  });

  it.each([
    ['not a URL', 'mcp.example.com/mcp', 'Invalid URL: mcp.example.com/mcp'],
    ['empty', '', 'Invalid URL: '],
    ['a file', 'file:///etc/passwd', 'Unsupported URL scheme: file:///etc/passwd'],
    ['a script', 'javascript:alert(1)', 'Unsupported URL scheme: javascript:alert(1)'],
  ])('refuses a URL that is %s', async (_label, url, message) => {
    const { fetch, requests } = stubFetch([]);

    expect(await call({ fetch, url }).send(toolsList)).toEqual({ ok: false, error: { kind: 'url_not_approved', message } });
    expect(requests).toHaveLength(0);
  });

  it('refuses a redirect to a scheme that is not HTTP', async () => {
    const { fetch, requests } = stubFetch([redirect(307, 'file:///etc/passwd')]);

    expect(await call({ fetch }).send(toolsList)).toMatchObject({ ok: false, error: { kind: 'url_not_approved', message: 'Unsupported URL scheme: file:///etc/passwd' } });
    expect(requests).toHaveLength(1);
  });
});

describe('Call.send — time limit and cancellation', () => {
  it('times out when no answer comes', async () => {
    const { fetch } = stubFetch(hang);

    expect(await call({ fetch, timeoutMs: 20 }).send(toolsList)).toEqual({
      ok: false,
      error: { kind: 'timeout', message: 'No complete response after 20 ms' },
    });
  });

  it('lets a call set its own time limit', async () => {
    const { fetch } = stubFetch(hang);

    expect(await call({ fetch, timeoutMs: 60_000 }, { timeoutMs: 20 }).send(toolsList)).toMatchObject({ ok: false, error: { kind: 'timeout' } });
  });

  it('times out even when fetch ignores the signal', async () => {
    const { fetch } = stubFetch(() => new Promise<Response>(() => {}));

    expect(await call({ fetch, timeoutMs: 20 }).send(toolsList)).toMatchObject({ ok: false, error: { kind: 'timeout' } });
  });

  it('times out even when the body ignores the signal', async () => {
    const { fetch } = stubFetch(() => new Response(new ReadableStream<Uint8Array>({ start() {} })));

    expect(await call({ fetch, timeoutMs: 20 }).send(toolsList)).toMatchObject({ ok: false, error: { kind: 'timeout' } });
  });

  it('times out in the middle of a body', async () => {
    const { fetch } = stubFetch((request) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"jsonrpc":'));
          request.signal?.addEventListener('abort', () => controller.error(request.signal?.reason));
        },
      });
      return new Response(body);
    });

    expect(await call({ fetch, timeoutMs: 20 }).send(toolsList)).toMatchObject({ ok: false, error: { kind: 'timeout' } });
  });

  it('shares the time limit between the exchanges of a call', async () => {
    const { fetch } = stubFetch(async (request) => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      request.signal?.throwIfAborted();
      return json(result(1));
    });
    const one = call({ fetch, timeoutMs: 50 });

    expect(await one.send(toolsList)).toMatchObject({ ok: true });
    expect(await one.send(toolsList)).toMatchObject({ ok: false, error: { kind: 'timeout' } });
  });

  it.each([
    ['a headers function', { headers: () => new Promise<never>(() => {}) }],
    ['an approveUrl', { approveUrl: () => new Promise<never>(() => {}) }],
  ])('times out on %s that never returns', async (_label, options) => {
    const { fetch, requests } = stubFetch([]);

    expect(await call({ fetch, timeoutMs: 20, ...options }).send(toolsList)).toMatchObject({ ok: false, error: { kind: 'timeout' } });
    expect(requests).toHaveLength(0);
  });

  it('is cancelled by the caller signal', async () => {
    const { fetch } = stubFetch(hang);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 10);

    expect(await call({ fetch }, { signal: controller.signal }).send(toolsList)).toEqual({
      ok: false,
      error: { kind: 'aborted', message: 'The call was cancelled' },
    });
  });

  it('sends nothing when the signal is already aborted', async () => {
    const { fetch, requests } = stubFetch([]);

    expect(await call({ fetch }, { signal: AbortSignal.abort() }).send(toolsList)).toMatchObject({ ok: false, error: { kind: 'aborted' } });
    expect(requests).toHaveLength(0);
  });

  it('reports a failure of fetch as a network error, with its cause', async () => {
    const { fetch } = stubFetch(() => { throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED 127.0.0.1:1') }); });

    expect(await call({ fetch }).send(toolsList)).toEqual({
      ok: false,
      error: { kind: 'network', message: 'fetch failed: connect ECONNREFUSED 127.0.0.1:1' },
    });
  });

  it('ignores a time limit that is not a positive number', async () => {
    const { fetch } = stubFetch(() => json(result(1)));

    for (const timeoutMs of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(await call({ fetch, timeoutMs }).send(toolsList)).toMatchObject({ ok: true });
    }
  });
});

describe('Call — results', () => {
  it('wraps a value or an error with how long the call has taken', async () => {
    const one = call({});
    await new Promise((resolve) => setTimeout(resolve, 15));

    const done = one.done({ tools: [] });
    const failed = one.fail({ kind: 'protocol', message: 'nope' });

    expect(done).toMatchObject({ ok: true, value: { tools: [] } });
    expect(failed).toMatchObject({ ok: false, error: { kind: 'protocol', message: 'nope' } });
    expect(done.timing.ms).toBeGreaterThanOrEqual(10);
    expect(failed.timing.ms).toBeGreaterThanOrEqual(done.timing.ms);
  });
});

describe('Call.send — events', () => {
  function listen() {
    const events: ClientEvent[] = [];
    return { events, onEvent: (event: ClientEvent) => void events.push(event) };
  }

  const timeless = (events: ClientEvent[]) => events.map((event) => ('ms' in event ? { ...event, ms: 0 } : event));

  it('tells of the request and of the answer', async () => {
    const body = JSON.stringify(result(1, { tools: [] }));
    const { fetch } = stubFetch([new Response(body)]);
    const { events, onEvent } = listen();

    await call({ fetch, onEvent }).send(toolsList);

    const base = { traceId: 'trace-1', callId: events[0]?.callId, seq: 1, httpMethod: 'POST', method: 'tools/list', url: URL_, hop: 0 };
    expect(timeless(events)).toEqual([
      { ...base, type: 'request' },
      { ...base, type: 'response', status: 200, ms: 0, bytes: body.length },
    ]);
    expect(events[0]?.callId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('names the tool, and leaves the method out when there is no message', async () => {
    const { fetch } = stubFetch([json(result(1)), new Response(null)]);
    const { events, onEvent } = listen();
    const one = call({ fetch, onEvent });

    await one.send({ httpMethod: 'POST', headers: {}, message: rpcRequest(1, 'tools/call', { name: 'echo' }), tool: 'echo' });
    await one.send({ httpMethod: 'DELETE', headers: {} });

    expect(events[0]).toMatchObject({ method: 'tools/call', tool: 'echo' });
    expect(events[2]).toMatchObject({ httpMethod: 'DELETE', seq: 2 });
    expect(events[2]).not.toHaveProperty('method');
    expect(events[2]).not.toHaveProperty('tool');
  });

  it('numbers every hop of a redirect, and shares one callId across a call', async () => {
    const { fetch } = stubFetch([redirect(307, 'https://b.example.com/mcp'), json(result(1)), json(result(2))]);
    const { events, onEvent } = listen();
    const one = call({ fetch, onEvent });

    await one.send(toolsList);
    await one.send({ ...toolsList, message: rpcRequest(2, 'tools/list') });

    expect(events.map((event) => [event.type, event.seq, event.hop, event.url, 'status' in event ? event.status : undefined])).toEqual([
      ['request', 1, 0, URL_, undefined],
      ['response', 1, 0, URL_, 307],
      ['request', 2, 1, 'https://b.example.com/mcp', undefined],
      ['response', 2, 1, 'https://b.example.com/mcp', 200],
      ['request', 3, 0, URL_, undefined],
      ['response', 3, 0, URL_, 200],
    ]);
    expect(new Set(events.map((event) => event.callId)).size).toBe(1);
  });

  it('gives each call its own callId and the client traceId', async () => {
    const { fetch } = stubFetch(() => json(result(1)));
    const { events, onEvent } = listen();

    await call({ fetch, onEvent }).send(toolsList);
    await call({ fetch, onEvent }).send(toolsList);

    expect(events[0]?.callId).not.toBe(events[2]?.callId);
    expect(events.every((event) => event.traceId === 'trace-1')).toBe(true);
  });

  it('counts a failed status and a JSON-RPC error as responses', async () => {
    const { fetch } = stubFetch([new Response('nope', { status: 500 }), new Response(null, { status: 401 }), json({ jsonrpc: '2.0', id: 1, error: { code: 1, message: 'x' } })]);
    const { events, onEvent } = listen();
    const one = call({ fetch, onEvent });

    for (let count = 0; count < 3; count++) await one.send(toolsList);

    expect(events.filter((event) => event.type === 'response').map((event) => event.status)).toEqual([500, 401, 200]);
    expect(events.some((event) => event.type === 'error')).toBe(false);
  });

  it.each([
    ['timeout', { timeoutMs: 20 }, undefined, hang],
    ['network', {}, undefined, () => { throw new TypeError('fetch failed'); }],
    ['too_large', { maxResponseBytes: 10 }, undefined, () => new Response('x'.repeat(100))],
    ['url_not_approved', { approveUrl: () => false }, undefined, hang],
    ['headers_failed', { headers: () => { throw new Error('no'); } }, undefined, hang],
    ['aborted', {}, { signal: AbortSignal.abort() }, hang],
  ] as const)('tells of a %s as an error, after the request', async (kind, options, request, handler) => {
    const { fetch } = stubFetch(handler);
    const { events, onEvent } = listen();

    await call({ fetch, onEvent, ...options }, request).send(toolsList);

    expect(events.map((event) => event.type)).toEqual(['request', 'error']);
    expect(events[1]).toMatchObject({ type: 'error', error: kind, seq: 1, hop: 0, url: URL_ });
  });

  it('never puts a header value or a body in an event', async () => {
    const { fetch } = stubFetch([redirect(307, '/v2'), json(result(1, { secret: 'in-the-body' }))]);
    const { events, onEvent } = listen();

    await call({ fetch, onEvent, headers: () => ({ authorization: 'Bearer in-the-header' }) }).send(toolsList);

    expect(JSON.stringify(events)).not.toMatch(/in-the-header|in-the-body|authorization/);
  });

  it('is not disturbed by a listener that throws', async () => {
    const { fetch } = stubFetch([json(result(1))]);

    const sent = await call({ fetch, onEvent: () => { throw new Error('logger is down'); } }).send(toolsList);

    expect(sent).toMatchObject({ ok: true });
  });
});
