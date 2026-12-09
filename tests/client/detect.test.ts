import { describe, expect, it } from 'vitest';

import { createClient, type ClientEvent, type McpClientOptions } from '@axium-lab/mcp/client';

import { json, result, stubFetch, type Recorded } from '../helpers.js';

// The client not told which version its server speaks: it asks the way of 2026-07-28
// first, and falls back to the handshake of 2025 only when the server shows it did not
// understand.

const URL_ = 'https://mcp.example.com/mcp';

const client = (fetch: typeof globalThis.fetch, options: Partial<McpClientOptions> = {}) => createClient({ url: URL_, fetch, ...options });

/** A JSON-RPC error. The first request of a call has id 1; the handshake that follows it, 2. */
const rpcFailure = (code: number, message: string, status = 200, data?: unknown, id = 1) =>
  json({ jsonrpc: '2.0', id, error: data === undefined ? { code, message } : { code, message, data } }, { status });

const greeting = (protocolVersion: string) => ({ protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'legacy-server', version: '2.0.0' } });
const accepted = () => new Response(null, { status: 202 });
const text = (value: string) => ({ type: 'text', text: value });

const methods = (requests: Recorded[]) => requests.map((request) => (request.body as { method?: string } | undefined)?.method ?? request.method);

/** A server of 2025 without sessions: it refuses the first request with `refusal`, then converses. */
const legacyServer = (refusal: Response, version: string, ...answers: Response[]) => [refusal, json(result(2, greeting(version))), accepted(), ...answers];

describe('no version given — a server of 2026-07-28', () => {
  it('needs one request, and no handshake', async () => {
    const { fetch, requests } = stubFetch([json(result(1, { supportedVersions: ['2026-07-28'], capabilities: {} }))]);

    expect(await client(fetch).discover()).toMatchObject({ ok: true, value: { protocolVersion: '2026-07-28' } });
    expect(methods(requests)).toEqual(['server/discover']);
  });

  it.each([
    ['an unknown tool', rpcFailure(-32602, 'Unknown tool: nope')],
    ['an internal error', rpcFailure(-32603, 'boom')],
    ['an error of its own under a 200', rpcFailure(-32000, 'Rate limited')],
    ['an error of its own under a 500', rpcFailure(-32000, 'Upstream is down', 500)],
    ['a missing capability', rpcFailure(-32021, 'Missing required client capability', 400)],
    ['a header mismatch', rpcFailure(-32020, 'Header mismatch', 400)],
  ])('does not ask again when the server answers with %s, so a tool cannot run twice', async (_label, response) => {
    const { fetch, requests } = stubFetch([response]);

    expect(await client(fetch).callTool('transfer_money', { amount: 100 })).toMatchObject({ ok: false, error: { kind: 'rpc' } });
    expect(requests).toHaveLength(1);
  });

  it.each([
    ['unauthorized', new Response(null, { status: 401 })],
    ['forbidden', new Response(null, { status: 403 })],
    ['a server error', new Response('boom', { status: 500 })],
    ['a gateway error', new Response('bad gateway', { status: 502 })],
    ['a result that is not valid', json(result(1, { content: 'nope' }))],
  ])('does not ask again when the answer is %s', async (_label, response) => {
    const { fetch, requests } = stubFetch([response]);

    expect(await client(fetch).callTool('echo')).toMatchObject({ ok: false });
    expect(requests).toHaveLength(1);
  });

  it('does not ask again when the server cannot be reached', async () => {
    const { fetch, requests } = stubFetch(() => { throw new TypeError('fetch failed'); });

    expect(await client(fetch).listTools()).toMatchObject({ ok: false, error: { kind: 'network' } });
    expect(requests).toHaveLength(1);
  });
});

describe('no version given — a server of 2025', () => {
  it.each([
    ['method not found', rpcFailure(-32601, 'Method not found')],
    ['method not found, under a 404', rpcFailure(-32601, 'Method not found', 404)],
    ['invalid request', rpcFailure(-32600, 'Bad Request: Missing session ID', 400)],
    ['a generic error under a 400', rpcFailure(-32000, 'Bad Request: Server not initialized', 400)],
    ['a bare 400', new Response('Bad Request', { status: 400 })],
    ['a bare 404', new Response('Not Found', { status: 404 })],
    ['a bare 405', new Response('Method Not Allowed', { status: 405 })],
  ])('greets the server after %s', async (_label, refusal) => {
    const { fetch, requests } = stubFetch(legacyServer(refusal, '2025-11-25', json(result(3, { content: [text('ok')] }))));

    expect(await client(fetch).callTool('echo', { text: 'a' })).toMatchObject({ ok: true, value: { content: [text('ok')] } });
    expect(methods(requests)).toEqual(['tools/call', 'initialize', 'notifications/initialized', 'tools/call']);
    expect(requests[1]?.body).toMatchObject({ params: { protocolVersion: '2025-11-25' } });
  });

  it('reports the version the handshake agrees, for the caller to keep', async () => {
    const { fetch, requests } = stubFetch(legacyServer(rpcFailure(-32601, 'Method not found'), '2025-06-18'));

    const described = await client(fetch).discover();

    expect(described).toMatchObject({ ok: true, value: { protocolVersion: '2025-06-18', supportedVersions: ['2025-06-18'], serverInfo: { name: 'legacy-server' } } });
    expect(methods(requests)).toEqual(['server/discover', 'initialize', 'notifications/initialized']);
  });

  it('asks for the newest version the server says it speaks', async () => {
    const refusal = rpcFailure(-32022, 'Unsupported protocol version', 400, { supported: ['2024-11-05', '2025-03-26', '2025-06-18'], requested: '2026-07-28' });
    const { fetch, requests } = stubFetch(legacyServer(refusal, '2025-06-18', json(result(3, { tools: [] }))));

    expect(await client(fetch).listTools()).toMatchObject({ ok: true });
    expect(requests[1]?.body).toMatchObject({ method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  });

  it.each([
    ['without saying which it speaks', undefined],
    ['with an empty list', { supported: [], requested: '2026-07-28' }],
  ])('asks for the newest version of 2025 when the server refuses the version %s', async (_label, data) => {
    const refusal = rpcFailure(-32022, 'Unsupported protocol version', 400, data);
    const { fetch, requests } = stubFetch(legacyServer(refusal, '2025-06-18', json(result(3, { tools: [] }))));

    expect(await client(fetch).listTools()).toMatchObject({ ok: true });
    expect(methods(requests)).toEqual(['tools/list', 'initialize', 'notifications/initialized', 'tools/list']);
    expect(requests[1]?.body).toMatchObject({ params: { protocolVersion: '2025-11-25' } });
  });

  it('does not greet a server that speaks nothing this client does', async () => {
    const refusal = rpcFailure(-32022, 'Unsupported protocol version', 400, { supported: ['2024-11-05'], requested: '2026-07-28' });
    const { fetch, requests } = stubFetch([refusal]);

    expect(await client(fetch).listTools()).toMatchObject({ ok: false, error: { kind: 'version_unsupported', supported: ['2024-11-05'] } });
    expect(requests).toHaveLength(1);
  });

  it('keeps one callId and one numbering across both attempts', async () => {
    const { fetch } = stubFetch(legacyServer(rpcFailure(-32601, 'Method not found'), '2025-11-25', json(result(3, { tools: [] }))));
    const seen: ClientEvent[] = [];

    await client(fetch, { onEvent: (event) => void seen.push(event) }).listTools();

    expect(seen.filter((event) => event.type === 'response').map((event) => [event.seq, event.method])).toEqual([
      [1, 'tools/list'],
      [2, 'initialize'],
      [3, 'notifications/initialized'],
      [4, 'tools/list'],
    ]);
    expect(new Set(seen.map((event) => event.callId)).size).toBe(1);
  });

  it('counts both attempts against the time limit', async () => {
    const { fetch } = stubFetch(async (request) => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      request.signal?.throwIfAborted();
      const body = request.body as { id?: number; method?: string } | undefined;
      if (body?.method === 'initialize') return json(result(body.id as number, greeting('2025-11-25')));
      if (body?.method === 'notifications/initialized') return accepted();
      return rpcFailure(-32601, 'Method not found');
    });

    expect(await client(fetch, { timeoutMs: 70 }).listTools()).toMatchObject({ ok: false, error: { kind: 'timeout' } });
  });
});

describe('no version given — a server that is neither', () => {
  it('reports the first refusal when the handshake is not understood either', async () => {
    const { fetch, requests } = stubFetch([new Response('Not Found', { status: 404 }), new Response('Not Found', { status: 404 })]);

    expect(await client(fetch).discover()).toMatchObject({ ok: false, error: { kind: 'http', status: 404 } });
    expect(methods(requests)).toEqual(['server/discover', 'initialize']);
  });

  it('reports the refusal of the first way, which says more', async () => {
    const { fetch } = stubFetch([rpcFailure(-32601, 'Method not found: server/discover'), rpcFailure(-32601, 'Method not found: initialize', 200, undefined, 2)]);

    expect(await client(fetch).discover()).toMatchObject({ ok: false, error: { kind: 'rpc', message: 'Method not found: server/discover' } });
  });

  it('reports what went wrong in the handshake when it is something else', async () => {
    const { fetch } = stubFetch([new Response('Bad Request', { status: 400 }), new Response(null, { status: 401, headers: { 'www-authenticate': 'Bearer scope="mcp"' } })]);

    expect(await client(fetch).discover()).toMatchObject({ ok: false, error: { kind: 'unauthorized', scope: 'mcp' } });
  });

  it('reports a server that chooses a version this client does not speak', async () => {
    const { fetch } = stubFetch([rpcFailure(-32601, 'Method not found'), json(result(2, greeting('2024-11-05')))]);

    expect(await client(fetch).discover()).toMatchObject({ ok: false, error: { kind: 'version_unsupported', supported: ['2024-11-05'] } });
  });
});
