import { describe, expect, it } from 'vitest';

import { createClient, toCallToolResult, type McpClientOptions } from '@axium-lab/mcp/client';

// The client against mcp-mock (https://github.com/axium-lab/mcp-mock), a server written
// separately and checked against the official schema and SDK. Run with `bun run test:compat`.
//
// It uses the public instance unless MCP_MOCK_URL points somewhere else, such as a local
// `docker run -p 3000:3000 ghcr.io/axium-lab/mcp-mock` at http://localhost:3000.

const BASE = (process.env.MCP_MOCK_URL ?? 'https://public.mcp-mock.com').replace(/\/$/, '');
const MODERN = `${BASE}/2026-07-28/mcp`;

const client = (options: Partial<McpClientOptions> = {}) => createClient({ url: MODERN, clientInfo: { name: 'axium-lab-mcp-compat', version: '0.0.0' }, ...options });

/**
 * mcp-mock takes its test controls from `_meta`, which the client does not let a caller
 * set. This `fetch` adds them to the request on its way out.
 */
function withMeta(extra: { [key: string]: unknown }): typeof fetch {
  return (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const message = JSON.parse(String(init.body));
    Object.assign(message.params._meta, extra);
    return fetch(input, { ...init, body: JSON.stringify(message) });
  }) as typeof fetch;
}

describe('mcp-mock, 2026-07-28 — discover', () => {
  it('describes the server', async () => {
    const described = await client().discover();

    expect(described).toMatchObject({
      ok: true,
      value: {
        protocolVersion: '2026-07-28',
        capabilities: { tools: {} },
        serverInfo: { name: 'mcp-mock' },
      },
    });
    expect(described.ok && described.value.supportedVersions).toContain('2026-07-28');
  });

  it('works on the endpoint that serves every version', async () => {
    expect(await client({ url: `${BASE}/mcp` }).discover()).toMatchObject({ ok: true, value: { protocolVersion: '2026-07-28' } });
  });

  it('reports an endpoint behind OAuth as unauthorized, with where its metadata is', async () => {
    const described = await client({ url: `${BASE}/protected/2026-07-28/mcp` }).discover();

    expect(described).toMatchObject({ ok: false, error: { kind: 'unauthorized', status: 401 } });
    expect(!described.ok && described.error.kind === 'unauthorized' && described.error.resourceMetadata).toMatch(/\/\.well-known\/oauth-protected-resource\//);
  });
});

describe('mcp-mock, 2026-07-28 — listTools', () => {
  it('lists every tool, with nothing left out', async () => {
    const listed = await client().listTools();

    expect(listed).toMatchObject({ ok: true, value: { warnings: [] } });
    if (!listed.ok) return;
    expect(listed.value.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(['echo', 'add', 'get_weather', 'simulate_work']));
    expect(listed.value.tools.every((tool) => tool.inputSchema.type === 'object')).toBe(true);
    expect(listed.value.ttlMs).toBeGreaterThanOrEqual(0);
    expect(['public', 'private']).toContain(listed.value.cacheScope);
  });
});

describe('mcp-mock, 2026-07-28 — callTool', () => {
  it('calls a tool and gets its result', async () => {
    expect(await client().callTool('echo', { text: 'hola' })).toMatchObject({
      ok: true,
      value: { resultType: 'complete', content: [{ type: 'text', text: 'Echo: hola' }] },
    });
  });

  it('gets structured content, the same on every call', async () => {
    const first = await client().callTool('get_weather', { city: 'Madrid' });
    const second = await client().callTool('get_weather', { city: 'Madrid' });

    expect(first).toMatchObject({ ok: true, value: { structuredContent: { city: 'Madrid' } } });
    expect(first.ok && second.ok && second.value).toEqual(first.ok && first.value);
  });

  it('gets binary content', async () => {
    const called = await client().callTool('color_swatch', { color: '#ff0000' });

    expect(called).toMatchObject({ ok: true });
    expect(called.ok && 'content' in called.value && called.value.content.some((block) => block.type === 'image')).toBe(true);
  });

  it('gets a tool that ran and failed as a result', async () => {
    const called = await client().callTool('get_weather', { city: 'Atlantis' });

    expect(called).toMatchObject({ ok: true, value: { isError: true } });
    expect(toCallToolResult(called)).toBe(called.ok && called.value);
  });

  it('gets arguments the tool refuses as a result too', async () => {
    expect(await client().callTool('add', { a: 'x' })).toMatchObject({ ok: true, value: { isError: true } });
  });

  it('gets an unknown tool as an error of the server', async () => {
    const called = await client().callTool('no_such_tool');

    expect(called).toMatchObject({ ok: false, error: { kind: 'rpc', code: -32602 } });
    expect(toCallToolResult(called)).toMatchObject({ isError: true, content: [{ type: 'text', text: expect.stringContaining('no_such_tool') }] });
  });

  it('gets an error the server answers with', async () => {
    const fetch = withMeta({ 'com.mcp-mock/error': { code: -32099, message: 'forced by the test', data: { why: 'compat' } } });

    expect(await client({ fetch }).callTool('echo', { text: 'a' })).toMatchObject({
      ok: false,
      error: { kind: 'rpc', code: -32099, message: 'forced by the test', data: { why: 'compat' } },
    });
  });

  it('reads a result that arrives on an event stream, after progress notifications', async () => {
    const fetch = withMeta({ progressToken: 'compat-1' });
    const contentTypes: (string | null)[] = [];
    const watching = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await fetch(input, init);
      contentTypes.push(response.headers.get('content-type'));
      return response;
    }) as typeof globalThis.fetch;

    const called = await client({ fetch: watching }).callTool('simulate_work', { steps: 3, step_ms: 10 });

    expect(contentTypes[0]).toMatch(/^text\/event-stream/);
    expect(called).toMatchObject({ ok: true, value: { structuredContent: { steps: 3, completed: true } } });
  });

  it('stops waiting when the caller cancels', async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);

    const started = performance.now();
    const called = await client().callTool('simulate_work', { steps: 20, step_ms: 500 }, { signal: controller.signal });

    expect(called).toMatchObject({ ok: false, error: { kind: 'aborted' } });
    expect(performance.now() - started).toBeLessThan(3_000);
  });

  it('times out on a tool that takes too long', async () => {
    expect(await client().callTool('simulate_work', { steps: 20, step_ms: 500 }, { timeoutMs: 200 })).toMatchObject({
      ok: false,
      error: { kind: 'timeout' },
    });
  });

  it('goes through a round of input the server asks for', async () => {
    const inputRequests = { confirm: { method: 'elicitation/create', params: { mode: 'form', message: 'Sure?', requestedSchema: { type: 'object', properties: {} } } } };
    const control = { 'com.mcp-mock/input-required': { inputRequests, requestState: 'compat-state' } };
    const capabilities = { elicitation: { form: {} } };
    const asking = client({ fetch: withMeta(control) });

    const first = await asking.callTool('echo', { text: 'a' }, { capabilities });

    expect(first).toMatchObject({ ok: true, value: { resultType: 'input_required', inputRequests, requestState: 'compat-state' } });
    if (!first.ok || first.value.resultType !== 'input_required') return;

    const inputResponses = { confirm: { action: 'accept', content: {} } };
    const second = await asking.callTool('echo', { text: 'a' }, { capabilities, inputResponses, requestState: first.value.requestState as string });

    expect(second).toMatchObject({ ok: true, value: { resultType: 'complete' } });
    expect(JSON.stringify(second)).toContain('accept');
  });
});
