import { describe, expect, it } from 'vitest';

import { createClient, type ClientEvent, type McpClientOptions, type ProtocolVersion } from '@axium-lab/mcp/client';

// The client against the endpoints of mcp-mock that speak one version of 2025 each. They
// open no session, so what is checked here is the handshake and the version agreed; closing
// a session is covered by the tests that use a stubbed fetch. Run with `bun run test:compat`.

const BASE = (process.env.MCP_MOCK_URL ?? 'https://public.mcp-mock.com').replace(/\/$/, '');
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'] as const satisfies readonly ProtocolVersion[];

const client = (path: string, options: Partial<McpClientOptions> = {}) =>
  createClient({ url: `${BASE}${path}`, clientInfo: { name: 'axium-lab-mcp-compat', version: '0.0.0' }, ...options });

/** The MCP methods of the requests a client makes, in order. */
function watch(): { methods: string[]; onEvent: (event: ClientEvent) => void } {
  const methods: string[] = [];
  return { methods, onEvent: (event) => void (event.type === 'request' && methods.push(event.method ?? event.httpMethod)) };
}

describe.each(VERSIONS)('mcp-mock, %s — told the version', (version) => {
  const told = (options: Partial<McpClientOptions> = {}) => client(`/${version}/mcp`, { protocolVersion: version, ...options });

  it('describes the server from the handshake', async () => {
    const { methods, onEvent } = watch();

    const described = await told({ onEvent }).discover();

    expect(described).toMatchObject({
      ok: true,
      value: { protocolVersion: version, supportedVersions: [version], capabilities: { tools: {} }, serverInfo: { name: 'mcp-mock' } },
    });
    expect(methods).toEqual(['initialize', 'notifications/initialized']);
  });

  it('lists every tool, with nothing left out', async () => {
    const listed = await told().listTools();

    expect(listed).toMatchObject({ ok: true, value: { warnings: [] } });
    expect(listed.ok && listed.value.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(['echo', 'add', 'get_weather', 'simulate_work']));
  });

  it('calls a tool after greeting the server', async () => {
    const { methods, onEvent } = watch();

    const called = await told({ onEvent }).callTool('echo', { text: 'hola' });

    expect(called).toMatchObject({ ok: true, value: { resultType: 'complete', content: [{ type: 'text', text: 'Echo: hola' }] } });
    expect(methods).toEqual(['initialize', 'notifications/initialized', 'tools/call']);
  });

  it('gets a tool that ran and failed as a result', async () => {
    expect(await told().callTool('get_weather', { city: 'Atlantis' })).toMatchObject({ ok: true, value: { isError: true } });
  });

  it('gets an unknown tool as an error of the server', async () => {
    expect(await told().callTool('no_such_tool')).toMatchObject({ ok: false, error: { kind: 'rpc' } });
  });

  it('times out on a tool that takes too long', async () => {
    expect(await told().callTool('simulate_work', { steps: 20, step_ms: 500 }, { timeoutMs: 300 })).toMatchObject({
      ok: false,
      error: { kind: 'timeout' },
    });
  });
});

describe.each(VERSIONS)('mcp-mock, %s — not told the version', (version) => {
  it('finds it out', async () => {
    const { methods, onEvent } = watch();

    const described = await client(`/${version}/mcp`, { onEvent }).discover();

    expect(described).toMatchObject({ ok: true, value: { protocolVersion: version } });
    expect(methods).toEqual(['server/discover', 'initialize', 'notifications/initialized']);
  });

  it('calls a tool all the same, running it once', async () => {
    const { methods, onEvent } = watch();

    const called = await client(`/${version}/mcp`, { onEvent }).callTool('echo', { text: 'hola' });

    expect(called).toMatchObject({ ok: true, value: { content: [{ type: 'text', text: 'Echo: hola' }] } });
    expect(methods).toEqual(['tools/call', 'initialize', 'notifications/initialized', 'tools/call']);
  });
});

describe('mcp-mock, 2025 — the version agreed', () => {
  it('speaks the older version a server chooses over the one asked for', async () => {
    const described = await client('/2025-03-26/mcp', { protocolVersion: '2025-11-25' }).discover();

    expect(described).toMatchObject({ ok: true, value: { protocolVersion: '2025-03-26' } });
  });

  it('reports an endpoint behind OAuth as unauthorized, without trying another way', async () => {
    const { methods, onEvent } = watch();

    const described = await client('/protected/2025-11-25/mcp', { onEvent }).discover();

    expect(described).toMatchObject({ ok: false, error: { kind: 'unauthorized', status: 401 } });
    expect(methods).toEqual(['server/discover']);
  });

  it('cannot talk to the transport that came before these versions', async () => {
    expect(await client('/sse').discover()).toMatchObject({ ok: false, error: { kind: 'http', status: 404 } });
  });
});
