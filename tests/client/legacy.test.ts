import { describe, expect, it } from 'vitest';

import { createClient, type ClientEvent, type McpClientOptions, type ProtocolVersion } from '@axium-lab/mcp/client';

import { json, result, sse, stubFetch, type Recorded } from '../helpers.js';

// The client told that its server speaks one of the versions of 2025: every call is a
// handshake, the request, and a session closed if one was opened.

const URL_ = 'https://mcp.example.com/mcp';

const client = (fetch: typeof globalThis.fetch, protocolVersion: ProtocolVersion = '2025-11-25', options: Partial<McpClientOptions> = {}) =>
  createClient({ url: URL_, fetch, protocolVersion, ...options });

const greeting = (protocolVersion: string, extra: object = {}) => ({
  protocolVersion,
  capabilities: { tools: { listChanged: true } },
  serverInfo: { name: 'legacy-server', version: '2.0.0' },
  ...extra,
});

const accepted = () => new Response(null, { status: 202 });
const tool = (name: string, extra: object = {}) => ({ name, inputSchema: { type: 'object' }, ...extra });
const text = (value: string) => ({ type: 'text', text: value });

/** The handshake of a server that opens no session, then `answers`. */
const conversation = (version: string, ...answers: Response[]) => [json(result(1, greeting(version))), accepted(), ...answers];

/** The same with a session: its id comes with the handshake, and a DELETE closes it. */
const session = (version: string, ...answers: Response[]) => [
  json(result(1, greeting(version)), { headers: { 'mcp-session-id': 'session-abc' } }),
  accepted(),
  ...answers,
  new Response(null, { status: 200 }),
];

const methods = (requests: Recorded[]) => requests.map((request) => (request.body as { method?: string } | undefined)?.method ?? request.method);

describe('a server of 2025 — the handshake', () => {
  it('greets the server before anything else, then tells it the handshake is over', async () => {
    const { fetch, requests } = stubFetch(conversation('2025-11-25', json(result(2, { tools: [] }))));

    await client(fetch, '2025-11-25', { clientInfo: { name: 'axium', version: '4.0.2' } }).listTools();

    expect(methods(requests)).toEqual(['initialize', 'notifications/initialized', 'tools/list']);
    expect(requests[0]?.body).toEqual({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'axium', version: '4.0.2' } },
    });
    expect(requests[1]?.body).toEqual({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(requests[2]?.body).toEqual({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  });

  it('introduces itself with a name of its own when it was given none', async () => {
    const { fetch, requests } = stubFetch(conversation('2025-11-25', json(result(2, { tools: [] }))));

    await client(fetch).listTools();

    expect(requests[0]?.body).toMatchObject({ params: { clientInfo: { name: '@axium-lab/mcp', version: '0.0.0' } } });
  });

  it('asks for the version it was told the server speaks', async () => {
    const { fetch, requests } = stubFetch(conversation('2025-06-18', json(result(2, { tools: [] }))));

    await client(fetch, '2025-06-18').listTools();

    expect(requests[0]?.body).toMatchObject({ params: { protocolVersion: '2025-06-18' } });
  });

  it('sends none of the headers that came with 2026-07-28', async () => {
    const { fetch, requests } = stubFetch(conversation('2025-11-25', json(result(2, { content: [] }))));

    await client(fetch).callTool('echo', { text: 'a' });

    for (const request of requests) {
      expect(request.headers).not.toHaveProperty('mcp-method');
      expect(request.headers).not.toHaveProperty('mcp-name');
    }
  });

  it.each([
    ['2025-11-25', '2025-11-25'],
    ['2025-06-18', '2025-06-18'],
    ['2025-03-26', undefined],
  ] as const)('after a handshake in %s, names the version in a header: %s', async (version, header) => {
    const { fetch, requests } = stubFetch(conversation(version, json(result(2, { tools: [] }))));

    await client(fetch, version).listTools();

    expect(requests[0]?.headers['mcp-protocol-version']).toBeUndefined();
    expect(requests[1]?.headers['mcp-protocol-version']).toBe(header);
    expect(requests[2]?.headers['mcp-protocol-version']).toBe(header);
  });

  it('speaks the version the server chooses, when it is another one of 2025', async () => {
    const { fetch, requests } = stubFetch(conversation('2025-03-26', json(result(2, { tools: [] }))));

    const listed = await client(fetch, '2025-11-25').listTools();

    expect(listed).toMatchObject({ ok: true });
    expect(requests[2]?.headers['mcp-protocol-version']).toBeUndefined();
  });

  it.each([['2024-11-05'], ['2026-07-28'], ['2099-01-01']])('stops when the server chooses %s', async (version) => {
    const { fetch, requests } = stubFetch([json(result(1, greeting(version)))]);

    expect(await client(fetch).listTools()).toMatchObject({ ok: false, error: { kind: 'version_unsupported', supported: [version] } });
    expect(requests).toHaveLength(1);
  });

  it('stops when the server names no version at all', async () => {
    const { fetch } = stubFetch([json(result(1, { capabilities: {} }))]);

    expect(await client(fetch).listTools()).toMatchObject({ ok: false, error: { kind: 'version_unsupported', supported: [] } });
  });

  it('passes on a handshake the server refuses', async () => {
    const { fetch, requests } = stubFetch([new Response(null, { status: 401, headers: { 'www-authenticate': 'Bearer scope="mcp"' } })]);

    expect(await client(fetch).callTool('echo')).toMatchObject({ ok: false, error: { kind: 'unauthorized', scope: 'mcp' } });
    expect(requests).toHaveLength(1);
  });

  it('stops when the server does not accept the end of the handshake', async () => {
    const { fetch, requests } = stubFetch([json(result(1, greeting('2025-11-25'))), new Response('nope', { status: 500 })]);

    expect(await client(fetch).listTools()).toEqual({
      ok: false,
      error: { kind: 'http', message: 'The server answered notifications/initialized with HTTP 500', status: 500 },
      timing: expect.anything(),
    });
    expect(requests).toHaveLength(2);
  });

  it('reads a handshake answered on an event stream', async () => {
    const { fetch } = stubFetch([sse(result(1, greeting('2025-11-25'))), accepted(), sse(result(2, { tools: [tool('echo')] }))]);

    expect(await client(fetch).listTools()).toMatchObject({ ok: true, value: { tools: [tool('echo')] } });
  });
});

describe('a server of 2025 — sessions', () => {
  it('names the session in every request after the handshake, and closes it at the end', async () => {
    const { fetch, requests } = stubFetch(session('2025-11-25', json(result(2, { content: [text('ok')] }))));

    const called = await client(fetch).callTool('echo', { text: 'a' });

    expect(called).toMatchObject({ ok: true });
    expect(methods(requests)).toEqual(['initialize', 'notifications/initialized', 'tools/call', 'DELETE']);
    expect(requests.map((request) => request.headers['mcp-session-id'])).toEqual([undefined, 'session-abc', 'session-abc', 'session-abc']);
    expect(requests[3]).toMatchObject({ method: 'DELETE', url: URL_, body: undefined });
    expect(requests[3]?.headers['mcp-protocol-version']).toBe('2025-11-25');
  });

  it('closes nothing when the server opened no session', async () => {
    const { fetch, requests } = stubFetch(conversation('2025-11-25', json(result(2, { content: [] }))));

    await client(fetch).callTool('echo');

    expect(methods(requests)).toEqual(['initialize', 'notifications/initialized', 'tools/call']);
  });

  it('closes the session when the request fails too', async () => {
    const { fetch, requests } = stubFetch(session('2025-11-25', json({ jsonrpc: '2.0', id: 2, error: { code: -32602, message: 'Unknown tool' } })));

    expect(await client(fetch).callTool('nope')).toMatchObject({ ok: false, error: { kind: 'rpc', code: -32602 } });
    expect(methods(requests).at(-1)).toBe('DELETE');
  });

  it('closes the session when the handshake cannot be finished', async () => {
    const { fetch, requests } = stubFetch([
      json(result(1, greeting('2025-11-25')), { headers: { 'mcp-session-id': 'session-abc' } }),
      new Response('nope', { status: 500 }),
      new Response(null, { status: 200 }),
    ]);

    expect(await client(fetch).listTools()).toMatchObject({ ok: false, error: { kind: 'http', status: 500 } });
    expect(methods(requests)).toEqual(['initialize', 'notifications/initialized', 'DELETE']);
  });

  it.each([[405], [404], [500]])('does not mind a server that answers the closing with %i', async (status) => {
    const answers = session('2025-11-25', json(result(2, { content: [text('ok')] })));
    answers[answers.length - 1] = new Response(null, { status });
    const { fetch } = stubFetch(answers);

    expect(await client(fetch).callTool('echo')).toMatchObject({ ok: true, value: { content: [text('ok')] } });
  });

  it('does not mind a closing that fails outright', async () => {
    const answers = session('2025-11-25', json(result(2, { content: [text('ok')] }))).slice(0, -1);
    const { fetch } = stubFetch(answers);

    expect(await client(fetch).callTool('echo')).toMatchObject({ ok: true });
  });

  it('opens a new session for every call, and shares none', async () => {
    let opened = 0;
    const { fetch, requests } = stubFetch((request) => {
      const body = request.body as { id?: number; method?: string } | undefined;
      if (body?.method === 'initialize') return json(result(1, greeting('2025-11-25')), { headers: { 'mcp-session-id': `session-${++opened}` } });
      if (body?.method === 'tools/call') return json(result(body.id as number, { content: [] }));
      return accepted();
    });
    const one = client(fetch);

    await Promise.all([one.callTool('a'), one.callTool('b')]);

    const used = requests.filter((request) => (request.body as { method?: string } | undefined)?.method === 'tools/call').map((request) => request.headers['mcp-session-id']);
    expect(new Set(used)).toEqual(new Set(['session-1', 'session-2']));
  });

  it('tells of every request of the conversation under one callId', async () => {
    const { fetch } = stubFetch(session('2025-11-25', json(result(2, { content: [] }))));
    const seen: ClientEvent[] = [];

    await client(fetch, '2025-11-25', { onEvent: (event) => void seen.push(event) }).callTool('echo');

    expect(seen.filter((event) => event.type === 'response').map((event) => [event.seq, event.httpMethod, event.method, event.tool, event.status])).toEqual([
      [1, 'POST', 'initialize', undefined, 200],
      [2, 'POST', 'notifications/initialized', undefined, 202],
      [3, 'POST', 'tools/call', 'echo', 200],
      [4, 'DELETE', undefined, undefined, 200],
    ]);
    expect(new Set(seen.map((event) => event.callId)).size).toBe(1);
  });

  it('counts the whole conversation against the time limit', async () => {
    const { fetch } = stubFetch(async (request) => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      request.signal?.throwIfAborted();
      const body = request.body as { id?: number; method?: string } | undefined;
      if (body?.method === 'initialize') return json(result(1, greeting('2025-11-25')));
      return body?.id === undefined ? accepted() : json(result(body.id, { tools: [] }));
    });

    expect(await client(fetch, '2025-11-25', { timeoutMs: 70 }).listTools()).toMatchObject({ ok: false, error: { kind: 'timeout' } });
  });
});

describe('a server of 2025 — discover', () => {
  it('describes the server from what the handshake says', async () => {
    const { fetch, requests } = stubFetch([json(result(1, greeting('2025-06-18', { instructions: 'Be gentle.' }))), accepted()]);

    const described = await client(fetch, '2025-11-25').discover();

    expect(described.ok && described.value).toEqual({
      protocolVersion: '2025-06-18',
      supportedVersions: ['2025-06-18'],
      capabilities: { tools: { listChanged: true } },
      serverInfo: { name: 'legacy-server', version: '2.0.0' },
      instructions: 'Be gentle.',
    });
    expect(methods(requests)).toEqual(['initialize', 'notifications/initialized']);
  });

  it('closes the session a discover opens', async () => {
    const { fetch, requests } = stubFetch(session('2025-11-25'));

    expect(await client(fetch).discover()).toMatchObject({ ok: true });
    expect(methods(requests)).toEqual(['initialize', 'notifications/initialized', 'DELETE']);
  });

  it('leaves out the end of the handshake when told to, and still closes the session', async () => {
    const { fetch, requests } = stubFetch([json(result(1, greeting('2025-11-25')), { headers: { 'mcp-session-id': 'session-abc' } }), new Response(null, { status: 200 })]);

    expect(await client(fetch).discover({ sendInitialized: false })).toMatchObject({ ok: true, value: { protocolVersion: '2025-11-25' } });
    expect(methods(requests)).toEqual(['initialize', 'DELETE']);
    expect(requests[1]?.headers['mcp-session-id']).toBe('session-abc');
  });

  it('leaves the session open when told to', async () => {
    const { fetch, requests } = stubFetch([json(result(1, greeting('2025-11-25')), { headers: { 'mcp-session-id': 'session-abc' } }), accepted()]);

    expect(await client(fetch).discover({ closeSession: false })).toMatchObject({ ok: true });
    expect(methods(requests)).toEqual(['initialize', 'notifications/initialized']);
  });

  it('makes one request when told to leave out both', async () => {
    const { fetch, requests } = stubFetch([json(result(1, greeting('2025-11-25')), { headers: { 'mcp-session-id': 'session-abc' } })]);

    expect(await client(fetch).discover({ sendInitialized: false, closeSession: false })).toMatchObject({ ok: true });
    expect(methods(requests)).toEqual(['initialize']);
  });

  it('still closes the session of an unfinished handshake when told to leave sessions open', async () => {
    const { fetch, requests } = stubFetch([
      json(result(1, greeting('2025-11-25')), { headers: { 'mcp-session-id': 'session-abc' } }),
      new Response('nope', { status: 500 }),
      new Response(null, { status: 200 }),
    ]);

    expect(await client(fetch).discover({ closeSession: false })).toMatchObject({ ok: false, error: { kind: 'http', status: 500 } });
    expect(methods(requests)).toEqual(['initialize', 'notifications/initialized', 'DELETE']);
  });

  it('does without the server info when the server gives none', async () => {
    const { fetch } = stubFetch([json(result(1, { protocolVersion: '2025-11-25', capabilities: {}, serverInfo: null })), accepted()]);

    const described = await client(fetch).discover();

    expect(described.ok && described.value).toEqual({ protocolVersion: '2025-11-25', supportedVersions: ['2025-11-25'], capabilities: {} });
  });

  it.each([
    ['no capabilities', { protocolVersion: '2025-11-25' }, 'Invalid initialize result: result.capabilities must be an object'],
    ['a server info without a version', greeting('2025-11-25', { serverInfo: { name: 'x' } }), 'Invalid initialize result: serverInfo: implementation.version is required'],
    ['instructions that are not a string', greeting('2025-11-25', { instructions: 7 }), 'Invalid initialize result: result.instructions must be a string'],
  ])('calls it a protocol error when the handshake has %s', async (_label, value, message) => {
    const { fetch } = stubFetch([json(result(1, value)), accepted()]);

    expect(await client(fetch).discover()).toMatchObject({ ok: false, error: { kind: 'protocol', message } });
  });
});

describe('a server of 2025 — listTools', () => {
  it('follows the cursor inside one conversation', async () => {
    const { fetch, requests } = stubFetch(
      session('2025-11-25', json(result(2, { tools: [tool('a')], nextCursor: 'p2' })), json(result(3, { tools: [tool('b')] }))),
    );

    const listed = await client(fetch).listTools();

    expect(listed.ok && listed.value).toEqual({ tools: [tool('a'), tool('b')], warnings: [] });
    expect(methods(requests)).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/list', 'DELETE']);
    expect(requests[2]?.body).toEqual({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(requests[3]?.body).toEqual({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: { cursor: 'p2' } });
  });

  it('leaves a malformed tool out and says why', async () => {
    const { fetch } = stubFetch(conversation('2025-11-25', json(result(2, { tools: [tool('good'), { name: 'bad' }, tool('good')] }))));

    expect(await client(fetch).listTools()).toMatchObject({
      ok: true,
      value: {
        tools: [tool('good')],
        warnings: [
          { tool: 'bad', message: 'tool.inputSchema is required' },
          { tool: 'good', message: 'tool.name is listed more than once' },
        ],
      },
    });
  });

  it('does not judge x-mcp-header, which these versions do not have', async () => {
    const marked = tool('pay', { inputSchema: { type: 'object', properties: { amount: { type: 'number', 'x-mcp-header': 'Amount' } } } });
    const { fetch } = stubFetch(conversation('2025-11-25', json(result(2, { tools: [marked] }))));

    expect(await client(fetch).listTools()).toMatchObject({ ok: true, value: { tools: [marked], warnings: [] } });
  });

  it('leaves out the end of the handshake and the closing of the session when told to', async () => {
    const opened = () => json(result(1, greeting('2025-11-25')), { headers: { 'mcp-session-id': 'session-abc' } });
    const listed = () => json(result(2, { tools: [tool('echo')] }));

    const unfinished = stubFetch([opened(), listed(), new Response(null, { status: 200 })]);
    expect(await client(unfinished.fetch).listTools({ sendInitialized: false })).toMatchObject({ ok: true, value: { tools: [tool('echo')] } });
    expect(methods(unfinished.requests)).toEqual(['initialize', 'tools/list', 'DELETE']);
    expect(unfinished.requests[1]?.headers['mcp-session-id']).toBe('session-abc');

    const unclosed = stubFetch([opened(), accepted(), listed()]);
    expect(await client(unclosed.fetch).listTools({ closeSession: false })).toMatchObject({ ok: true });
    expect(methods(unclosed.requests)).toEqual(['initialize', 'notifications/initialized', 'tools/list']);

    const neither = stubFetch([opened(), listed()]);
    expect(await client(neither.fetch).listTools({ sendInitialized: false, closeSession: false })).toMatchObject({ ok: true });
    expect(methods(neither.requests)).toEqual(['initialize', 'tools/list']);
  });

  it('closes the session when a page fails', async () => {
    const { fetch, requests } = stubFetch(session('2025-11-25', json(result(2, { tools: [], nextCursor: 'p2' })), new Response('boom', { status: 500 })));

    expect(await client(fetch).listTools()).toMatchObject({ ok: false, error: { kind: 'http', status: 500 } });
    expect(methods(requests).at(-1)).toBe('DELETE');
  });
});

describe('a server of 2025 — callTool', () => {
  it('sends the name and the arguments, and returns the result with resultType set', async () => {
    const { fetch, requests } = stubFetch(conversation('2025-11-25', json(result(2, { content: [text('hello')], structuredContent: { a: 1 }, isError: false }))));

    const called = await client(fetch).callTool('echo', { text: 'hello' });

    expect(requests[2]?.body).toEqual({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'echo', arguments: { text: 'hello' } } });
    expect(called.ok && called.value).toEqual({ resultType: 'complete', content: [text('hello')], structuredContent: { a: 1 }, isError: false });
  });

  it('leaves arguments out when there are none', async () => {
    const { fetch, requests } = stubFetch(conversation('2025-11-25', json(result(2, { content: [] }))));

    await client(fetch).callTool('ping');

    expect(requests[2]?.body).toEqual({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'ping' } });
  });

  it('declares no capabilities and sends no answers, whatever the call was given', async () => {
    const { fetch, requests } = stubFetch(conversation('2025-11-25', json(result(2, { content: [] }))));
    const marked = { inputSchema: { type: 'object' as const, properties: { region: { type: 'string', 'x-mcp-header': 'Region' } } } };

    await client(fetch).callTool('echo', { region: 'eu' }, { capabilities: { elicitation: { form: {} } }, inputResponses: { a: { action: 'accept' } }, requestState: 'state', tool: marked });

    expect(requests[0]?.body).toMatchObject({ params: { capabilities: {} } });
    expect(requests[2]?.body).toEqual({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'echo', arguments: { region: 'eu' } } });
    expect(requests[2]?.headers).not.toHaveProperty('mcp-param-region');
  });

  it('leaves out the end of the handshake and the closing of the session when told to', async () => {
    const opened = () => json(result(1, greeting('2025-11-25')), { headers: { 'mcp-session-id': 'session-abc' } });
    const called = () => json(result(2, { content: [text('a')] }));

    const unfinished = stubFetch([opened(), called(), new Response(null, { status: 200 })]);
    expect(await client(unfinished.fetch).callTool('echo', { text: 'a' }, { sendInitialized: false })).toMatchObject({ ok: true, value: { content: [text('a')] } });
    expect(methods(unfinished.requests)).toEqual(['initialize', 'tools/call', 'DELETE']);
    expect(unfinished.requests[1]?.headers['mcp-session-id']).toBe('session-abc');

    const unclosed = stubFetch([opened(), accepted(), called()]);
    expect(await client(unclosed.fetch).callTool('echo', { text: 'a' }, { closeSession: false })).toMatchObject({ ok: true });
    expect(methods(unclosed.requests)).toEqual(['initialize', 'notifications/initialized', 'tools/call']);

    const neither = stubFetch([opened(), called()]);
    expect(await client(neither.fetch).callTool('echo', { text: 'a' }, { sendInitialized: false, closeSession: false })).toMatchObject({ ok: true });
    expect(methods(neither.requests)).toEqual(['initialize', 'tools/call']);
  });

  it('passes on the refusal of a server that wanted the handshake finished, and does not try again', async () => {
    const { fetch, requests } = stubFetch([
      json(result(1, greeting('2025-11-25'))),
      json({ jsonrpc: '2.0', id: 2, error: { code: -32602, message: 'Received request before initialization was complete' } }),
    ]);

    expect(await client(fetch).callTool('echo', { text: 'a' }, { sendInitialized: false })).toMatchObject({
      ok: false,
      error: { kind: 'rpc', code: -32602, message: 'Received request before initialization was complete' },
    });
    expect(methods(requests)).toEqual(['initialize', 'tools/call']);
  });

  it('returns a tool that ran and failed as a result', async () => {
    const { fetch } = stubFetch(conversation('2025-11-25', json(result(2, { content: [text('not found')], isError: true }))));

    expect(await client(fetch).callTool('get_user')).toMatchObject({ ok: true, value: { isError: true } });
  });

  it('reads a result that arrives on an event stream, past what the server asks in between', async () => {
    const ping = { jsonrpc: '2.0', id: 'server-1', method: 'ping' };
    const progress = { jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: 1, progress: 1 } };
    const { fetch } = stubFetch(conversation('2025-11-25', sse(ping, progress, result(2, { content: [text('done')] }))));

    expect(await client(fetch).callTool('slow')).toMatchObject({ ok: true, value: { content: [text('done')] } });
  });

  it('refuses a result that claims to need input, which these versions cannot say', async () => {
    const { fetch } = stubFetch(conversation('2025-11-25', json(result(2, { resultType: 'input_required', requestState: 'x' }))));

    expect(await client(fetch).callTool('echo')).toMatchObject({
      ok: false,
      error: { kind: 'protocol', message: 'The server answered tools/call with an unexpected resultType: "input_required"' },
    });
  });

  it('calls a malformed result a protocol error', async () => {
    const { fetch } = stubFetch(conversation('2025-11-25', json(result(2, { content: 'hello' }))));

    expect(await client(fetch).callTool('echo')).toMatchObject({
      ok: false,
      error: { kind: 'protocol', message: 'Invalid tools/call result: result.content must be an array' },
    });
  });
});

describe('createClient — the version it is told', () => {
  it('speaks 2026-07-28 when told so, with no handshake', async () => {
    const { fetch, requests } = stubFetch([json(result(1, { tools: [] }))]);

    await client(fetch, '2026-07-28').listTools();

    expect(methods(requests)).toEqual(['tools/list']);
    expect(requests[0]?.headers['mcp-protocol-version']).toBe('2026-07-28');
  });

  it.each([['2024-11-05'], ['latest'], [''], [20250326]])('sends nothing when told a version it does not speak: %j', async (version) => {
    const { fetch, requests } = stubFetch([]);

    const listed = await client(fetch, version as never).listTools();

    expect(listed).toMatchObject({
      ok: false,
      error: { kind: 'version_unsupported', supported: ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'] },
    });
    expect(requests).toHaveLength(0);
  });
});
