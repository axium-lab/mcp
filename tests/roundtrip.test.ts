import { describe, expect, it } from 'vitest';

import type { Tool } from '@axium-lab/mcp';
import { createClient, type McpClient, type McpClientOptions } from '@axium-lab/mcp/client';
import { createServer, type ServerMessage, type WireResponse } from '@axium-lab/mcp/server';

import { stubFetch } from './helpers.js';

// The two halves of the package talking to each other, with no network in between: the
// client's `fetch` hands each request to the server's `parse`. Neither side is given a
// request or a response written by hand, so each one checks the other.

/** What a consumer of the server writes: the answer to each message. */
type Handler = (message: Exclude<ServerMessage, { kind: 'response' }>) => WireResponse | Promise<WireResponse>;

/**
 * A client whose requests are answered by a server that leaves its messages to `handler`.
 * Unless `options` says otherwise, the client is told the version, so it does not have to find out.
 */
function connect(handler: Handler, options: Partial<McpClientOptions> = { protocolVersion: '2026-07-28' }): McpClient {
  const server = createServer();

  const { fetch } = stubFetch(async ({ method, headers, body }) => {
    const message = server.parse({ method, headers, body });
    const response = message.kind === 'response' ? message.response : await handler(message);

    const text = response.body === undefined ? null : JSON.stringify(response.body);
    return new Response(text, { status: response.status, headers: response.headers });
  });

  return createClient({ url: 'https://mcp.example/mcp', fetch, ...options });
}

const unexpected: Handler = (message) => message.error({ code: -32603, message: `Unexpected ${message.kind}` });

const ECHO: Tool = { name: 'echo', description: 'Says it back', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } };

describe('client and server — discover', () => {
  it('tells the client who the server is', async () => {
    const serverInfo = { name: 'gateway', version: '1.2.3' };
    const client = connect((message) => {
      return message.kind === 'discover' ? message.respond({ serverInfo, instructions: 'Use with care.' }) : unexpected(message);
    });

    expect(await client.discover()).toMatchObject({
      ok: true,
      value: {
        protocolVersion: '2026-07-28',
        supportedVersions: ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'],
        capabilities: { tools: {} },
        serverInfo,
        instructions: 'Use with care.',
      },
    });
  });

  it('works when the client has to find out the version', async () => {
    const client = connect(
      (message) => (message.kind === 'discover' ? message.respond({ serverInfo: { name: 'gateway', version: '1' } }) : unexpected(message)),
      {},
    );

    expect(await client.discover()).toMatchObject({ ok: true, value: { protocolVersion: '2026-07-28' } });
  });

  it('tells the server who the client is', async () => {
    const clientInfo = { name: 'roundtrip', version: '0.0.1' };
    let seen: unknown;
    const client = connect(
      (message) => {
        seen = message.clientInfo;
        return message.kind === 'discover' ? message.respond({ serverInfo: { name: 'gateway', version: '1' } }) : unexpected(message);
      },
      { protocolVersion: '2026-07-28', clientInfo },
    );
    await client.discover();

    expect(seen).toEqual(clientInfo);
  });
});

describe('client and server — listTools', () => {
  it('gives the client the tools and the cache hints', async () => {
    const client = connect((message) => {
      return message.kind === 'list_tools' ? message.respond({ tools: [ECHO], ttlMs: 60_000, cacheScope: 'public' }) : unexpected(message);
    });

    expect(await client.listTools()).toMatchObject({
      ok: true,
      value: { tools: [ECHO], warnings: [], ttlMs: 60_000, cacheScope: 'public' },
    });
  });

  it('pages through the tools with the cursors the consumer hands out', async () => {
    const pages: { [cursor: string]: { tools: Tool[]; nextCursor?: string } } = {
      first: { tools: [ECHO], nextCursor: 'second' },
      second: { tools: [{ ...ECHO, name: 'echo_again' }] },
    };
    const client = connect((message) => {
      return message.kind === 'list_tools' ? message.respond(pages[message.cursor ?? 'first'] ?? { tools: [] }) : unexpected(message);
    });
    const listed = await client.listTools();

    expect(listed.ok && listed.value.tools.map((tool) => tool.name)).toEqual(['echo', 'echo_again']);
  });
});

describe('client and server — callTool', () => {
  const echo: Handler = (message) => {
    if (message.kind !== 'call_tool') return unexpected(message);
    return message.respond({ content: [{ type: 'text', text: `${message.name}: ${JSON.stringify(message.arguments)}` }] });
  };

  it('runs a tool with its arguments and brings back the result', async () => {
    const called = await connect(echo).callTool('echo', { text: 'hola' });

    expect(called).toMatchObject({
      ok: true,
      value: { resultType: 'complete', content: [{ type: 'text', text: 'echo: {"text":"hola"}' }] },
    });
  });

  it('runs a tool without arguments', async () => {
    const called = await connect(echo).callTool('echo');

    expect(called).toMatchObject({ ok: true, value: { content: [{ type: 'text', text: 'echo: {}' }] } });
  });

  it('runs a tool whose name HTTP cannot carry as it is', async () => {
    const called = await connect(echo).callTool('búsqueda 🔎', { q: 'ñ' });

    expect(called).toMatchObject({ ok: true, value: { content: [{ type: 'text', text: 'búsqueda 🔎: {"q":"ñ"}' }] } });
  });

  it('brings back a tool that ran and failed as a result', async () => {
    const client = connect((message) => {
      return message.kind === 'call_tool' ? message.respond({ content: [{ type: 'text', text: 'boom' }], isError: true }) : unexpected(message);
    });

    expect(await client.callTool('echo')).toMatchObject({ ok: true, value: { isError: true } });
  });

  it('brings back an error of the consumer as an rpc error', async () => {
    const client = connect((message) => message.error({ code: -32602, message: 'Unknown tool: nope', data: { known: ['echo'] } }));

    expect(await client.callTool('nope')).toMatchObject({
      ok: false,
      error: { kind: 'rpc', code: -32602, message: 'Unknown tool: nope', status: 200, data: { known: ['echo'] } },
    });
  });

  it('goes through a round of input: the question out, the answer and the state back', async () => {
    const question = { method: 'elicitation/create', params: { message: 'Sure?' } };
    const client = connect((message) => {
      if (message.kind !== 'call_tool') return unexpected(message);

      if (message.inputResponses === undefined) {
        const canAsk = message.capabilities.elicitation !== undefined;
        return canAsk
          ? message.respond({ resultType: 'input_required', inputRequests: { confirm: question }, requestState: 'round-1' })
          : message.error({ code: -32021, message: 'Elicitation needed', data: { requiredCapabilities: { elicitation: {} } } });
      }
      return message.respond({ content: [{ type: 'text', text: JSON.stringify([message.inputResponses, message.requestState]) }] });
    });
    const capabilities = { elicitation: {} };

    const first = await client.callTool('delete', {}, { capabilities });
    expect(first).toMatchObject({
      ok: true,
      value: { resultType: 'input_required', inputRequests: { confirm: question }, requestState: 'round-1' },
    });

    const inputResponses = { confirm: { action: 'accept' } };
    const second = await client.callTool('delete', {}, { capabilities, inputResponses, requestState: 'round-1' });
    expect(second).toMatchObject({
      ok: true,
      value: { content: [{ type: 'text', text: '[{"confirm":{"action":"accept"}},"round-1"]' }] },
    });

    // Without the capability the server may not ask, and says what it would need.
    expect(await client.callTool('delete')).toMatchObject({ ok: false, error: { kind: 'rpc', code: -32021, status: 400 } });
  });
});

describe('client and server — a gateway', () => {
  // client ──▶ gateway (server half) ──▶ upstream (client half) ──▶ the real server
  function gateway(real: Handler): McpClient {
    const upstream = connect(real);

    return connect(async (message) => {
      if (message.kind !== 'call_tool') return unexpected(message);

      const called = await upstream.callTool(message.name, message.arguments, { capabilities: message.capabilities });
      if (called.ok) return message.respond(called.value);
      return called.error.kind === 'rpc' ? message.error(called.error) : unexpected(message);
    });
  }

  it('hands on what the upstream returned, as the client returned it', async () => {
    const result = { content: [{ type: 'text' as const, text: 'done' }], structuredContent: { rows: 3 }, _meta: { 'com.example/trace': 'abc' } };
    const client = gateway((message) => (message.kind === 'call_tool' ? message.respond(result) : unexpected(message)));

    expect(await client.callTool('query', { table: 'users' })).toMatchObject({ ok: true, value: { resultType: 'complete', ...result } });
  });

  it('hands on an error of the upstream', async () => {
    const client = gateway((message) => message.error({ code: -32000, message: 'Rate limited', data: { after: 3 } }));

    expect(await client.callTool('query')).toMatchObject({
      ok: false,
      error: { kind: 'rpc', code: -32000, message: 'Rate limited', data: { after: 3 } },
    });
  });
});
