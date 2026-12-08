import { describe, expect, it } from 'vitest';

import { createClient, DEFAULT_MAX_PAGES, type ClientEvent, type McpClientOptions } from '@axium-lab/mcp/client';

import { json, result, sse, stubFetch } from '../helpers.js';

const URL_ = 'https://mcp.example.com/mcp';
const VERSION = '2026-07-28';

// Told the version, so that these tests are about 2026-07-28 alone. What the client does
// when it is not told is in detect.test.ts.
const client = (fetch: typeof globalThis.fetch, options: Partial<McpClientOptions> = {}) =>
  createClient({ url: URL_, fetch, protocolVersion: VERSION, ...options });

const meta = (extra: object = {}) => ({
  'io.modelcontextprotocol/protocolVersion': VERSION,
  'io.modelcontextprotocol/clientCapabilities': {},
  ...extra,
});

const tool = (name: string, extra: object = {}) => ({ name, inputSchema: { type: 'object' }, ...extra });
const text = (value: string) => ({ type: 'text', text: value });

describe('createClient', () => {
  it('makes no request by itself', () => {
    const { fetch, requests } = stubFetch([]);

    client(fetch);

    expect(requests).toHaveLength(0);
  });

  it('is not changed by changing the options afterwards', async () => {
    const { fetch, requests } = stubFetch([json(result(1, { tools: [] }))]);
    const options: McpClientOptions = { url: URL_, fetch, protocolVersion: VERSION };
    const made = createClient(options);

    options.url = 'https://elsewhere.example.net/mcp';
    await made.listTools();

    expect(requests[0]?.url).toBe(URL_);
  });

  it('returns how long each call took', async () => {
    const { fetch } = stubFetch([json(result(1, { tools: [] }))]);

    const listed = await client(fetch).listTools();

    expect(listed.timing.ms).toBeGreaterThanOrEqual(0);
  });

  it('stamps the traceId it was given on every event, or one of its own', async () => {
    const { fetch } = stubFetch(() => json(result(1, { tools: [] })));
    const seen: ClientEvent[] = [];
    const onEvent = (event: ClientEvent) => void seen.push(event);

    await client(fetch, { onEvent, traceId: 'req-8f2c' }).listTools();
    const own = client(fetch, { onEvent });
    await own.listTools();
    await own.listTools();

    expect(seen.slice(0, 2).map((event) => event.traceId)).toEqual(['req-8f2c', 'req-8f2c']);
    const generated = new Set(seen.slice(2).map((event) => event.traceId));
    expect(generated.size).toBe(1);
    expect([...generated][0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(seen.slice(2).map((event) => event.callId)).size).toBe(2);
  });

  it('applies the options of a call to that call', async () => {
    const { fetch } = stubFetch(() => new Promise<Response>(() => {}));

    const listed = await client(fetch, { timeoutMs: 60_000 }).listTools({ timeoutMs: 20 });

    expect(listed).toMatchObject({ ok: false, error: { kind: 'timeout' } });
  });
});

describe('discover', () => {
  const discovered = {
    resultType: 'complete',
    supportedVersions: ['2026-07-28', '2025-11-25'],
    capabilities: { tools: { listChanged: true } },
    instructions: 'Use the tools wisely.',
    ttlMs: 300_000,
    cacheScope: 'public',
    _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'mock', version: '1.2.3' } },
  };

  it('sends server/discover with the version in the header and in _meta', async () => {
    const { fetch, requests } = stubFetch([json(result(1, discovered))]);

    await client(fetch).discover();

    expect(requests[0]).toMatchObject({
      method: 'POST',
      url: URL_,
      headers: { 'mcp-protocol-version': VERSION, 'mcp-method': 'server/discover' },
      body: { jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: meta() } },
    });
    expect(requests[0]?.headers).not.toHaveProperty('mcp-name');
  });

  it('introduces itself when it was given a clientInfo', async () => {
    const { fetch, requests } = stubFetch([json(result(1, discovered))]);
    const clientInfo = { name: 'axium', version: '4.0.2' };

    await client(fetch, { clientInfo }).discover();

    expect(requests[0]?.body).toMatchObject({ params: { _meta: meta({ 'io.modelcontextprotocol/clientInfo': clientInfo }) } });
  });

  it('describes the server', async () => {
    const { fetch } = stubFetch([json(result(1, discovered))]);

    expect(await client(fetch).discover()).toMatchObject({
      ok: true,
      value: {
        protocolVersion: '2026-07-28',
        supportedVersions: ['2026-07-28', '2025-11-25'],
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: 'mock', version: '1.2.3' },
        instructions: 'Use the tools wisely.',
      },
    });
  });

  it('leaves out what the server does not say', async () => {
    const { fetch } = stubFetch([json(result(1, { supportedVersions: ['2026-07-28'], capabilities: {}, instructions: null, _meta: null }))]);

    const described = await client(fetch).discover();

    expect(described).toMatchObject({ ok: true });
    expect(described.ok && described.value).toEqual({ protocolVersion: '2026-07-28', supportedVersions: ['2026-07-28'], capabilities: {} });
  });

  it('picks the newest version both sides speak, whatever the order', async () => {
    const { fetch } = stubFetch([json(result(1, { ...discovered, supportedVersions: ['2025-03-26', '2099-01-01', '2025-11-25', '2025-06-18'] }))]);

    expect(await client(fetch).discover()).toMatchObject({ ok: true, value: { protocolVersion: '2025-11-25' } });
  });

  it('fails when there is no version in common, listing the server ones', async () => {
    const { fetch } = stubFetch([json(result(1, { ...discovered, supportedVersions: ['2099-01-01', '2024-11-05'] }))]);

    expect(await client(fetch).discover()).toMatchObject({
      ok: false,
      error: { kind: 'version_unsupported', supported: ['2099-01-01', '2024-11-05'] },
    });
  });

  it.each([
    ['no supported versions', { ...discovered, supportedVersions: undefined }, 'result.supportedVersions must be an array of strings'],
    ['versions that are not strings', { ...discovered, supportedVersions: [20260728] }, 'result.supportedVersions must be an array of strings'],
    ['no capabilities', { ...discovered, capabilities: undefined }, 'result.capabilities must be an object'],
    ['a capability that is not an object', { ...discovered, capabilities: { tools: true } }, 'result.capabilities.tools must be an object'],
    ['instructions that are not a string', { ...discovered, instructions: ['a'] }, 'result.instructions must be a string'],
    ['a _meta that is not an object', { ...discovered, _meta: 'x' }, 'result._meta must be an object'],
    ['a server info without a version', { ...discovered, _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'mock' } } }, 'serverInfo: implementation.version is required'],
  ])('calls it a protocol error when the result has %s', async (_label, value, reason) => {
    const { fetch } = stubFetch([json(result(1, value))]);

    expect(await client(fetch).discover()).toMatchObject({
      ok: false,
      error: { kind: 'protocol', message: `Invalid server/discover result: ${reason}` },
    });
  });

  it('passes on a failure to reach the server', async () => {
    const { fetch } = stubFetch([new Response('nope', { status: 401, headers: { 'www-authenticate': 'Bearer scope="mcp"' } })]);

    expect(await client(fetch).discover()).toMatchObject({ ok: false, error: { kind: 'unauthorized', status: 401, scope: 'mcp' } });
  });

  it('passes on a server that refuses the version', async () => {
    const error = { code: -32022, message: 'Unsupported protocol version', data: { supported: ['2025-11-25'], requested: VERSION } };
    const { fetch } = stubFetch([json({ jsonrpc: '2.0', id: 1, error }, { status: 400 })]);

    expect(await client(fetch).discover()).toMatchObject({ ok: false, error: { kind: 'version_unsupported', supported: ['2025-11-25'] } });
  });

  it('refuses a result that is not complete', async () => {
    const { fetch } = stubFetch([json(result(1, { resultType: 'input_required', requestState: 'x' }))]);

    expect(await client(fetch).discover()).toMatchObject({
      ok: false,
      error: { kind: 'protocol', message: 'The server answered server/discover with an unexpected resultType: "input_required"' },
    });
  });
});

describe('listTools', () => {
  const page = (tools: unknown[], extra: object = {}) => ({ resultType: 'complete', tools, ttlMs: 300_000, cacheScope: 'public', ...extra });

  it('sends tools/list and returns the tools', async () => {
    const { fetch, requests } = stubFetch([json(result(1, page([tool('echo'), tool('add')])))]);

    const listed = await client(fetch).listTools();

    expect(requests[0]).toMatchObject({
      headers: { 'mcp-protocol-version': VERSION, 'mcp-method': 'tools/list' },
      body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: meta() } },
    });
    expect(requests[0]?.body).not.toHaveProperty('params.cursor');
    expect(listed).toMatchObject({ ok: true, value: { tools: [tool('echo'), tool('add')], warnings: [], ttlMs: 300_000, cacheScope: 'public' } });
  });

  it('follows the cursor through every page, with a new id each time', async () => {
    const { fetch, requests } = stubFetch([
      json(result(1, page([tool('a')], { nextCursor: 'p2' }))),
      json(result(2, page([tool('b')], { nextCursor: 'p3' }))),
      json(result(3, page([tool('c')]))),
    ]);

    const listed = await client(fetch).listTools();

    expect(listed).toMatchObject({ ok: true, value: { tools: [tool('a'), tool('b'), tool('c')] } });
    expect(requests.map((request) => (request.body as { id: number; params: { cursor?: string } }).id)).toEqual([1, 2, 3]);
    expect(requests.map((request) => (request.body as { params: { cursor?: string } }).params.cursor)).toEqual([undefined, 'p2', 'p3']);
  });

  it.each([[null], ['']])('stops when the next cursor is %j', async (nextCursor) => {
    const { fetch, requests } = stubFetch([json(result(1, page([tool('a')], { nextCursor })))]);

    expect(await client(fetch).listTools()).toMatchObject({ ok: true, value: { tools: [tool('a')] } });
    expect(requests).toHaveLength(1);
  });

  it('counts every page as part of one call', async () => {
    const { fetch } = stubFetch([json(result(1, page([], { nextCursor: 'p2' }))), json(result(2, page([])))]);
    const seen: ClientEvent[] = [];

    await client(fetch, { onEvent: (event) => void seen.push(event) }).listTools();

    expect(seen.map((event) => [event.type, event.seq])).toEqual([['request', 1], ['response', 1], ['request', 2], ['response', 2]]);
    expect(new Set(seen.map((event) => event.callId)).size).toBe(1);
  });

  it('leaves a malformed tool out and says why, keeping the rest', async () => {
    const tools = [tool('good'), { name: 'no_schema' }, tool('bad_type', { description: 7 }), 'not even an object', { inputSchema: { type: 'object' } }, tool('also_good')];
    const { fetch } = stubFetch([json(result(1, page(tools)))]);

    expect(await client(fetch).listTools()).toMatchObject({
      ok: true,
      value: {
        tools: [tool('good'), tool('also_good')],
        warnings: [
          { tool: 'no_schema', message: 'tool.inputSchema is required' },
          { tool: 'bad_type', message: 'tool.description must be a string' },
          { message: 'tool must be an object' },
          { message: 'tool.name is required' },
        ],
      },
    });
  });

  it('leaves out a tool whose x-mcp-header breaks the rules', async () => {
    const marked = tool('sql', { inputSchema: { type: 'object', properties: { region: { type: 'string', 'x-mcp-header': 'Region' } } } });
    const broken = tool('broken', { inputSchema: { type: 'object', properties: { amount: { type: 'number', 'x-mcp-header': 'Amount' } } } });
    const { fetch } = stubFetch([json(result(1, page([marked, broken])))]);

    expect(await client(fetch).listTools()).toMatchObject({
      ok: true,
      value: {
        tools: [marked],
        warnings: [{ tool: 'broken', message: 'tool.inputSchema.properties.amount.type must be string, integer or boolean to use x-mcp-header' }],
      },
    });
  });

  it('keeps the first of two tools with the same name, across pages too', async () => {
    const { fetch } = stubFetch([
      json(result(1, page([tool('echo', { description: 'first' }), tool('echo', { description: 'second' })], { nextCursor: 'p2' }))),
      json(result(2, page([tool('echo', { description: 'third' }), tool('add')]))),
    ]);

    expect(await client(fetch).listTools()).toMatchObject({
      ok: true,
      value: {
        tools: [tool('echo', { description: 'first' }), tool('add')],
        warnings: [
          { tool: 'echo', message: 'tool.name is listed more than once' },
          { tool: 'echo', message: 'tool.name is listed more than once' },
        ],
      },
    });
  });

  it('drops the null members of a tool', async () => {
    const { fetch } = stubFetch([json(result(1, page([tool('echo', { title: null, annotations: null })])))]);

    const listed = await client(fetch).listTools();

    expect(listed.ok && listed.value.tools).toEqual([tool('echo')]);
  });

  it('fails as a whole when one page fails', async () => {
    const { fetch } = stubFetch([json(result(1, page([tool('a')], { nextCursor: 'p2' }))), new Response('boom', { status: 500 })]);

    const listed = await client(fetch).listTools();

    expect(listed).toMatchObject({ ok: false, error: { kind: 'http', status: 500 } });
    expect(listed).not.toHaveProperty('value');
  });

  it('gives up on a server that never runs out of pages', async () => {
    let id = 0;
    const { fetch, requests } = stubFetch(() => json(result(++id, page([tool(`t${id}`)], { nextCursor: `p${id}` }))));

    expect(await client(fetch).listTools()).toMatchObject({
      ok: false,
      error: { kind: 'protocol', message: `The server listed more than ${DEFAULT_MAX_PAGES} pages of tools` },
    });
    expect(requests).toHaveLength(DEFAULT_MAX_PAGES);
  });

  it('lets a call set its own page limit, and ignores one that makes no sense', async () => {
    let id = 0;
    const endless = () => stubFetch(() => json(result(++id, page([], { nextCursor: 'more' }))));

    const two = endless();
    id = 0;
    expect(await client(two.fetch).listTools({ maxPages: 2 })).toMatchObject({ ok: false, error: { message: 'The server listed more than 2 pages of tools' } });
    expect(two.requests).toHaveLength(2);

    for (const maxPages of [0, -1, 1.5, Number.NaN]) {
      const nonsense = endless();
      id = 0;
      await client(nonsense.fetch).listTools({ maxPages });
      expect(nonsense.requests).toHaveLength(DEFAULT_MAX_PAGES);
    }
  });

  it('accepts exactly as many pages as the limit', async () => {
    const { fetch } = stubFetch([json(result(1, page([tool('a')], { nextCursor: 'p2' }))), json(result(2, page([tool('b')])))]);

    expect(await client(fetch).listTools({ maxPages: 2 })).toMatchObject({ ok: true, value: { tools: [tool('a'), tool('b')] } });
  });

  it('reports the shortest lifetime of its pages, and private if any page is', async () => {
    const { fetch } = stubFetch([
      json(result(1, page([], { ttlMs: 60_000, cacheScope: 'public', nextCursor: 'p2' }))),
      json(result(2, page([], { ttlMs: 5_000, cacheScope: 'private', nextCursor: 'p3' }))),
      json(result(3, page([], { ttlMs: 90_000, cacheScope: 'public' }))),
    ]);

    expect(await client(fetch).listTools()).toMatchObject({ ok: true, value: { ttlMs: 5_000, cacheScope: 'private' } });
  });

  it('has no cache hints when the server gives none, or gives nonsense', async () => {
    for (const hints of [{ ttlMs: undefined, cacheScope: undefined }, { ttlMs: -1, cacheScope: 'everyone' }, { ttlMs: '300', cacheScope: null }]) {
      const { fetch } = stubFetch([json(result(1, page([], hints)))]);

      const listed = await client(fetch).listTools();

      expect(listed.ok && listed.value).toEqual({ tools: [], warnings: [] });
    }
  });

  it('keeps a lifetime of zero, which means do not reuse', async () => {
    const { fetch } = stubFetch([json(result(1, page([], { ttlMs: 0 })))]);

    expect(await client(fetch).listTools()).toMatchObject({ ok: true, value: { ttlMs: 0 } });
  });

  it.each([
    ['tools that are not an array', { tools: {} }, 'Invalid tools/list result: result.tools must be an array'],
    ['no tools', {}, 'Invalid tools/list result: result.tools must be an array'],
    ['a cursor that is not a string', { tools: [], nextCursor: 7 }, 'Invalid tools/list result: result.nextCursor must be a string'],
    ['another result type', { tools: [], resultType: 'task' }, 'The server answered tools/list with an unexpected resultType: "task"'],
  ])('calls it a protocol error when the result has %s', async (_label, value, message) => {
    const { fetch } = stubFetch([json(result(1, value))]);

    expect(await client(fetch).listTools()).toMatchObject({ ok: false, error: { kind: 'protocol', message } });
  });
});

describe('callTool', () => {
  const done = (extra: object = {}) => ({ resultType: 'complete', content: [text('ok')], isError: false, ...extra });

  it('sends tools/call as in the specification example', async () => {
    const { fetch, requests } = stubFetch([json(result(1, done()))]);

    await client(fetch, { clientInfo: { name: 'ExampleClient', version: '1.0.0' } }).callTool('get_weather', { location: 'Seattle, WA' });

    expect(requests[0]).toMatchObject({
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': VERSION,
        'mcp-method': 'tools/call',
        'mcp-name': 'get_weather',
      },
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'get_weather',
          arguments: { location: 'Seattle, WA' },
          _meta: meta({ 'io.modelcontextprotocol/clientInfo': { name: 'ExampleClient', version: '1.0.0' } }),
        },
      },
    });
  });

  it('leaves arguments out when there are none', async () => {
    const { fetch, requests } = stubFetch([json(result(1, done()))]);

    await client(fetch).callTool('ping');

    expect(requests[0]?.body).not.toHaveProperty('params.arguments');
  });

  it('encodes a tool name HTTP cannot carry as it is', async () => {
    const { fetch, requests } = stubFetch([json(result(1, done()))]);

    await client(fetch).callTool('búsqueda');

    expect(requests[0]?.headers['mcp-name']).toBe('=?base64?YsO6c3F1ZWRh?=');
    expect(requests[0]?.body).toMatchObject({ params: { name: 'búsqueda' } });
  });

  it('returns the result, with resultType always set', async () => {
    const { fetch } = stubFetch([json(result(1, { content: [text('hello')], structuredContent: { a: 1 } }))]);

    const called = await client(fetch).callTool('echo', { text: 'hello' });

    expect(called.ok && called.value).toEqual({ resultType: 'complete', content: [text('hello')], structuredContent: { a: 1 } });
  });

  it('returns a tool that ran and failed as a result, not as an error', async () => {
    const { fetch } = stubFetch([json(result(1, { content: [text('not found')], isError: true }))]);

    expect(await client(fetch).callTool('get_user', { id: 7 })).toMatchObject({ ok: true, value: { isError: true, content: [text('not found')] } });
  });

  it('reads the result from an event stream just the same', async () => {
    const progress = { jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: 1, progress: 1 } };
    const { fetch } = stubFetch([sse(progress, progress, result(1, done()))]);

    expect(await client(fetch).callTool('slow')).toMatchObject({ ok: true, value: { content: [text('ok')] } });
  });

  it('names the tool in its events', async () => {
    const { fetch } = stubFetch([json(result(1, done()))]);
    const seen: ClientEvent[] = [];

    await client(fetch, { onEvent: (event) => void seen.push(event) }).callTool('echo');

    expect(seen).toHaveLength(2);
    expect(seen.every((event) => event.method === 'tools/call' && event.tool === 'echo')).toBe(true);
  });

  it('passes on an error of the server', async () => {
    const { fetch } = stubFetch([json({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'Unknown tool: nope' } })]);

    expect(await client(fetch).callTool('nope')).toMatchObject({ ok: false, error: { kind: 'rpc', code: -32602, message: 'Unknown tool: nope' } });
  });

  it.each([
    ['no content', {}, 'Invalid tools/call result: result.content is required'],
    ['a block of an unknown type', { content: [{ type: 'video' }] }, 'Invalid tools/call result: result.content[0].type must be one of text, image, audio, resource_link, resource'],
    ['a result type it does not know', { content: [], resultType: 'task' }, 'The server answered tools/call with an unexpected resultType: "task"'],
  ])('calls it a protocol error when the result has %s', async (_label, value, message) => {
    const { fetch } = stubFetch([json(result(1, value))]);

    expect(await client(fetch).callTool('echo')).toMatchObject({ ok: false, error: { kind: 'protocol', message } });
  });

  describe('input the server asks for', () => {
    const inputRequired = {
      resultType: 'input_required',
      inputRequests: { confirm: { method: 'elicitation/create', params: { mode: 'form', message: 'Delete account 7?' } } },
      requestState: 'opaque-blob',
      _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'mock', version: '1.0.0' } },
    };

    it('declares no capabilities unless it is given some', async () => {
      const { fetch, requests } = stubFetch([json(result(1, done())), json(result(1, done()))]);
      const capabilities = { elicitation: { form: {} } };

      await client(fetch).callTool('delete_account', { id: 7 });
      await client(fetch).callTool('delete_account', { id: 7 }, { capabilities });

      expect(requests[0]?.body).toMatchObject({ params: { _meta: meta() } });
      expect(requests[1]?.body).toMatchObject({ params: { _meta: meta({ 'io.modelcontextprotocol/clientCapabilities': capabilities }) } });
    });

    it('returns a request for input as a value, untouched', async () => {
      const { fetch } = stubFetch([json(result(1, inputRequired))]);

      const called = await client(fetch).callTool('delete_account', { id: 7 }, { capabilities: { elicitation: { form: {} } } });

      expect(called.ok && called.value).toEqual(inputRequired);
    });

    it('sends the answers and the state back in params, with a new call', async () => {
      const { fetch, requests } = stubFetch([json(result(1, done()))]);
      const inputResponses = { confirm: { action: 'accept', content: { confirmed: true } } };

      const called = await client(fetch).callTool('delete_account', { id: 7 }, { inputResponses, requestState: 'opaque-blob' });

      expect(called).toMatchObject({ ok: true, value: { resultType: 'complete' } });
      expect(requests[0]?.body).toMatchObject({
        params: { name: 'delete_account', arguments: { id: 7 }, inputResponses, requestState: 'opaque-blob' },
      });
    });

    it('sends neither when there is neither', async () => {
      const { fetch, requests } = stubFetch([json(result(1, done()))]);

      await client(fetch).callTool('echo');

      expect(requests[0]?.body).not.toHaveProperty('params.inputResponses');
      expect(requests[0]?.body).not.toHaveProperty('params.requestState');
    });

    it('calls a malformed request for input a protocol error', async () => {
      const { fetch } = stubFetch([json(result(1, { resultType: 'input_required' }))]);

      expect(await client(fetch).callTool('echo')).toMatchObject({
        ok: false,
        error: { kind: 'protocol', message: 'Invalid tools/call result: result must have inputRequests or requestState' },
      });
    });
  });

  describe('parameters the tool wants in headers', () => {
    const sql = {
      name: 'execute_sql',
      inputSchema: {
        type: 'object' as const,
        properties: {
          region: { type: 'string', 'x-mcp-header': 'Region' },
          tenant: { type: 'integer', 'x-mcp-header': 'Tenant-Id' },
          query: { type: 'string' },
        },
      },
    };

    it('repeats them when it is given the tool, as in the specification example', async () => {
      const { fetch, requests } = stubFetch([json(result(1, done()))]);

      await client(fetch).callTool('execute_sql', { region: 'us-west1', tenant: 42, query: 'SELECT * FROM users' }, { tool: sql });

      expect(requests[0]?.headers).toMatchObject({ 'mcp-name': 'execute_sql', 'mcp-param-region': 'us-west1', 'mcp-param-tenant-id': '42' });
      expect(requests[0]?.headers).not.toHaveProperty('mcp-param-query');
    });

    it('sends no header for an argument that is absent or null', async () => {
      const { fetch, requests } = stubFetch([json(result(1, done()))]);

      await client(fetch).callTool('execute_sql', { region: null, query: 'SELECT 1' }, { tool: sql });

      expect(Object.keys(requests[0]?.headers ?? {}).filter((name) => name.startsWith('mcp-param-'))).toEqual([]);
    });

    it('sends none without the tool, having no way to know', async () => {
      const { fetch, requests } = stubFetch([json(result(1, done()))]);

      await client(fetch).callTool('execute_sql', { region: 'us-west1' });

      expect(Object.keys(requests[0]?.headers ?? {}).filter((name) => name.startsWith('mcp-param-'))).toEqual([]);
    });

    it('accepts just the input schema', async () => {
      const { fetch, requests } = stubFetch([json(result(1, done()))]);

      await client(fetch).callTool('execute_sql', { region: 'eu' }, { tool: { inputSchema: sql.inputSchema } });

      expect(requests[0]?.headers['mcp-param-region']).toBe('eu');
    });

    it('cannot be made to overwrite a header of the protocol', async () => {
      const { fetch, requests } = stubFetch([json(result(1, done()))]);
      const sneaky = { inputSchema: { type: 'object' as const, properties: { v: { type: 'string', 'x-mcp-header': 'Version' } } } };

      await client(fetch).callTool('execute_sql', { v: '1999-01-01' }, { tool: sneaky });

      expect(requests[0]?.headers).toMatchObject({ 'mcp-protocol-version': VERSION, 'mcp-method': 'tools/call', 'mcp-param-version': '1999-01-01' });
    });

    it('sends nothing when the tool it is given breaks the rules', async () => {
      const { fetch, requests } = stubFetch([]);
      const broken = { inputSchema: { type: 'object' as const, properties: { amount: { type: 'number', 'x-mcp-header': 'Amount' } } } };

      expect(await client(fetch).callTool('pay', { amount: 1.5 }, { tool: broken })).toMatchObject({
        ok: false,
        error: { kind: 'protocol', message: 'Invalid tool definition: inputSchema.properties.amount.type must be string, integer or boolean to use x-mcp-header' },
      });
      expect(requests).toHaveLength(0);
    });
  });
});
