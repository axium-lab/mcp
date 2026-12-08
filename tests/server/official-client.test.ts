import { Client, StreamableHTTPClientTransport, type VersionNegotiationMode } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';

import type { Tool } from '@axium-lab/mcp';
import type { McpServerOptions } from '@axium-lab/mcp/server';

import { type Consumer, type Recorded, serverFetch } from '../helpers.js';

// The official TypeScript SDK client talking to the server half of this package. It was
// written by someone else from the same specification, so what it accepts is the closest
// thing there is to a second opinion on what the server sends.

const SERVER = { name: 'gateway', version: '1.2.3' };
const ECHO: Tool = { name: 'echo', description: 'Says it back', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } };

/** A consumer that does a little of everything, and notes the version of each message. */
function consumer(): { consume: Consumer; seen: string[] } {
  const seen: string[] = [];
  const consume: Consumer = (message) => {
    seen.push(`${message.kind} ${message.protocolVersion}`);

    switch (message.kind) {
      case 'discover':
        return message.respond({ serverInfo: SERVER, instructions: 'Use with care.' });
      case 'list_tools':
        return message.cursor === undefined
          ? message.respond({ tools: [ECHO], nextCursor: 'second' })
          : message.respond({ tools: [{ ...ECHO, name: 'echo_again' }] });
      case 'call_tool':
        if (message.name === 'nope') return message.error({ code: -32602, message: 'Unknown tool: nope' });
        if (message.name === 'fail') return message.respond({ content: [{ type: 'text', text: 'boom' }], isError: true });
        return message.respond({ content: [{ type: 'text', text: `${message.name}: ${JSON.stringify(message.arguments)}` }] });
    }
  };
  return { consume, seen };
}

interface Connected {
  client: Client;
  seen: string[];
  requests: Recorded[];
}

async function connect(mode: VersionNegotiationMode, versions?: string[], serverOptions?: McpServerOptions): Promise<Connected> {
  const { consume, seen } = consumer();
  const { fetch, requests } = serverFetch(consume, serverOptions);

  const client = new Client(
    { name: 'official', version: '0.0.1' },
    { versionNegotiation: { mode }, ...(versions === undefined ? {} : { supportedProtocolVersions: versions }) },
  );
  await client.connect(new StreamableHTTPClientTransport(new URL('https://mcp.example/mcp'), { fetch }));
  return { client, seen, requests };
}

describe.each<[string, VersionNegotiationMode, string[] | undefined]>([
  ['2026-07-28', { pin: '2026-07-28' }, undefined],
  ['2025-11-25', 'legacy', ['2025-11-25']],
  ['2025-06-18', 'legacy', ['2025-06-18']],
  ['2025-03-26', 'legacy', ['2025-03-26']],
])('the official client — in %s', (version, mode, versions) => {
  it('connects and learns who the server is', async () => {
    const { client } = await connect(mode, versions);

    expect(client.getNegotiatedProtocolVersion()).toBe(version);
    expect(client.getServerVersion()).toMatchObject(SERVER);
    expect(client.getServerCapabilities()).toMatchObject({ tools: {} });
    expect(client.getInstructions()).toBe('Use with care.');
    await client.close();
  });

  it('lists the tools, following the cursors by itself', async () => {
    const { client } = await connect(mode, versions);

    const listed = await client.listTools();

    expect(listed.tools).toMatchObject([ECHO, { ...ECHO, name: 'echo_again' }]);
    await client.close();
  });

  it('runs a tool, in the version it connected in', async () => {
    const { client, seen } = await connect(mode, versions);

    const called = await client.callTool({ name: 'búsqueda 🔎', arguments: { q: 'ñ' } });

    expect(called.content).toEqual([{ type: 'text', text: 'búsqueda 🔎: {"q":"ñ"}' }]);
    expect(seen.at(-1)).toBe(`call_tool ${version}`);
    await client.close();
  });

  it('gets a tool that ran and failed as a result', async () => {
    const { client } = await connect(mode, versions);

    expect(await client.callTool({ name: 'fail' })).toMatchObject({ isError: true, content: [{ type: 'text', text: 'boom' }] });
    await client.close();
  });

  it('gets an error of the consumer as a protocol error with its code', async () => {
    const { client } = await connect(mode, versions);

    await expect(client.callTool({ name: 'nope' })).rejects.toMatchObject({ code: -32602 });
    await client.close();
  });
});

describe('the official client — finding out the version', () => {
  it('settles on 2026-07-28 with a server that speaks everything', async () => {
    const { client, seen } = await connect('auto');

    expect(client.getNegotiatedProtocolVersion()).toBe('2026-07-28');
    expect(seen).toEqual(['discover 2026-07-28']);
    await client.close();
  });

  it('falls back to the greeting with a server that speaks only 2025', async () => {
    const { client } = await connect('auto', undefined, { protocolVersions: ['2025-11-25', '2025-06-18'] });

    expect(client.getNegotiatedProtocolVersion()).toBe('2025-11-25');
    expect((await client.callTool({ name: 'echo', arguments: { text: 'hi' } })).content).toEqual([{ type: 'text', text: 'echo: {"text":"hi"}' }]);
    await client.close();
  });

  it('cannot connect in 2025 to a server that speaks only 2026-07-28', async () => {
    await expect(connect('legacy', undefined, { protocolVersions: ['2026-07-28'] })).rejects.toThrow();
  });
});

describe('the official client — a round of input', () => {
  it('answers the question the consumer asks and gets the result of the second round', async () => {
    const rounds: unknown[] = [];
    const question = { mode: 'form', message: 'Sure?', requestedSchema: { type: 'object', properties: { sure: { type: 'boolean' } } } };
    const { fetch } = serverFetch((message) => {
      if (message.kind === 'discover') return message.respond({ serverInfo: SERVER });
      if (message.kind !== 'call_tool') return message.error({ code: -32603, message: 'Unexpected' });

      rounds.push({ capabilities: message.capabilities, inputResponses: message.inputResponses, requestState: message.requestState });
      return message.inputResponses === undefined
        ? message.respond({ resultType: 'input_required', inputRequests: { confirm: { method: 'elicitation/create', params: question } }, requestState: 'round-1' })
        : message.respond({ content: [{ type: 'text', text: 'deleted' }] });
    });

    const client = new Client(
      { name: 'official', version: '0.0.1' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } }, capabilities: { elicitation: { form: {} } } },
    );
    client.setRequestHandler('elicitation/create', () => ({ action: 'accept', content: { sure: true } }));
    await client.connect(new StreamableHTTPClientTransport(new URL('https://mcp.example/mcp'), { fetch }));

    const called = await client.callTool({ name: 'delete' });

    expect(called.content).toEqual([{ type: 'text', text: 'deleted' }]);
    expect(rounds).toMatchObject([
      { capabilities: { elicitation: { form: {} } }, inputResponses: undefined, requestState: undefined },
      { inputResponses: { confirm: { action: 'accept', content: { sure: true } } }, requestState: 'round-1' },
    ]);
    await client.close();
  });
});
