import { describe, expect, it } from 'vitest';

import type { JsonObject } from '@axium-lab/mcp';
import type { ClientError, ToolList } from '@axium-lab/mcp/client';
import {
  type CallToolMessage,
  createServer,
  type DiscoverMessage,
  type ListToolsMessage,
  type McpServerOptions,
  type ServerMessage,
  type WireRequest,
  type WireResponse,
} from '@axium-lab/mcp/server';

/** One the server answers on its own whatever the version: it serves no resources. */
const REQUEST = { jsonrpc: '2.0', id: 1, method: 'resources/list' };

/** What the server answers on its own. Fails the test if it hands the request over instead. */
function answerTo(request: Partial<WireRequest>, options?: McpServerOptions): WireResponse {
  const message = createServer(options).parse({ method: 'POST', headers: {}, body: REQUEST, ...request });
  if (message.kind !== 'response') throw new Error(`Expected a response, got ${message.kind}`);
  return message.response;
}

function refusal(status: number, code: number, message: string, id?: number | string): WireResponse {
  const error = { code, message };
  return {
    status,
    headers: { 'content-type': 'application/json' },
    body: id === undefined ? { jsonrpc: '2.0', error } : { jsonrpc: '2.0', id, error },
  };
}

describe('parse — origin', () => {
  const forbidden = refusal(403, -32600, 'Origin not allowed');
  const allowExample: McpServerOptions = { allowOrigin: (origin) => origin === 'https://app.example' };

  it('lets a request without an origin through', () => {
    expect(answerTo({}).status).not.toBe(403);
  });

  it('refuses any origin when allowOrigin is not set', () => {
    expect(answerTo({ headers: { origin: 'https://app.example' } })).toEqual(forbidden);
  });

  it('lets through an origin that allowOrigin accepts', () => {
    expect(answerTo({ headers: { origin: 'https://app.example' } }, allowExample).status).not.toBe(403);
  });

  it('refuses an origin that allowOrigin rejects', () => {
    expect(answerTo({ headers: { origin: 'https://evil.example' } }, allowExample)).toEqual(forbidden);
  });

  it('finds the header whatever the case of its name', () => {
    expect(answerTo({ headers: { Origin: 'https://evil.example' } }, allowExample)).toEqual(forbidden);
  });

  it('refuses a request with two origins, even when both are allowed', () => {
    const headers = { origin: ['https://app.example', 'https://app.example'] };

    expect(answerTo({ headers }, allowExample)).toEqual(forbidden);
  });

  it('refuses when allowOrigin throws', () => {
    const options: McpServerOptions = {
      allowOrigin: () => {
        throw new Error('database down');
      },
    };

    expect(answerTo({ headers: { origin: 'https://app.example' } }, options)).toEqual(forbidden);
  });

  it('refuses when allowOrigin returns something that is not true', () => {
    const options = { allowOrigin: () => 'yes' } as unknown as McpServerOptions;

    expect(answerTo({ headers: { origin: 'https://app.example' } }, options)).toEqual(forbidden);
  });

  it('checks the origin before the HTTP method', () => {
    expect(answerTo({ method: 'GET', headers: { origin: 'https://evil.example' } }, allowExample)).toEqual(forbidden);
  });

  it('does not call allowOrigin when there is no origin', () => {
    let calls = 0;
    answerTo({}, { allowOrigin: () => ++calls > 0 });

    expect(calls).toBe(0);
  });
});

describe('parse — HTTP method', () => {
  it.each(['GET', 'DELETE', 'PUT', 'OPTIONS'])('answers %s with a 405 that names POST', (method) => {
    expect(answerTo({ method })).toEqual({ status: 405, headers: { allow: 'POST' } });
  });

  it('takes the method in any case', () => {
    expect(answerTo({ method: 'post' }).status).not.toBe(405);
  });
});

describe('parse — envelope', () => {
  it.each([
    ['a body that was never parsed', undefined, 'not a JSON object'],
    ['a string', '{"jsonrpc":"2.0"}', 'not a JSON object'],
    ['a batch', [REQUEST], 'batches are not supported'],
    ['another JSON-RPC version', { ...REQUEST, jsonrpc: '1.0' }, '"jsonrpc" must be "2.0"'],
    ['an id that is not a string or an integer', { ...REQUEST, id: 1.5 }, '"id" must be a string or an integer'],
    ['params that are not an object', { ...REQUEST, params: [] }, '"params" must be an object'],
  ])('refuses %s', (_, body, reason) => {
    expect(answerTo({ body })).toEqual(refusal(400, -32600, `Invalid request: ${reason}`));
  });

  it('accepts a notification with a 202 and no body', () => {
    const body = { jsonrpc: '2.0', method: 'notifications/initialized' };

    expect(answerTo({ body })).toEqual({ status: 202, headers: {} });
  });

  it('refuses a response, since it never asks the client anything', () => {
    const body = { jsonrpc: '2.0', id: 1, result: {} };

    expect(answerTo({ body })).toEqual(refusal(400, -32600, 'Invalid request: this server sends no requests to answer'));
  });
});

describe('parse — requests', () => {
  const headers = { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'resources/list' };
  const _meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
  const body = { jsonrpc: '2.0', id: 'abc', method: 'resources/list', params: { _meta } };

  it('answers a method it does not know with a 404 under the id of the request', () => {
    expect(answerTo({ headers, body })).toEqual(refusal(404, -32601, 'Method not found', 'abc'));
  });

  it('refuses a request without the protocol headers before looking at its method', () => {
    expect(answerTo({ body })).toEqual(refusal(400, -32020, 'The MCP-Protocol-Version header is required, once', 'abc'));
  });

  it('refuses a request whose body lacks what every request must carry', () => {
    const bare = { jsonrpc: '2.0', id: 'abc', method: 'resources/list' };

    expect(answerTo({ headers, body: bare })).toEqual(refusal(400, -32602, 'params._meta is required and must be an object', 'abc'));
  });
});

describe('parse — protocol versions', () => {
  function supportedBy(options?: McpServerOptions): unknown {
    const body = { ...REQUEST, params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '1900-01-01' } } };
    const response = answerTo({ headers: { 'mcp-protocol-version': '1900-01-01' }, body }, options);
    return (response.body?.error as { data: unknown }).data;
  }

  it('speaks every version by default, newest first', () => {
    expect(supportedBy()).toEqual({ supported: ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'], requested: '1900-01-01' });
  });

  it('speaks the versions in protocolVersions, newest first whatever their order', () => {
    const options: McpServerOptions = { protocolVersions: ['2025-06-18', '2026-07-28'] };

    expect(supportedBy(options)).toEqual({ supported: ['2026-07-28', '2025-06-18'], requested: '1900-01-01' });
  });

  it('speaks no version when protocolVersions is empty', () => {
    expect(supportedBy({ protocolVersions: [] })).toEqual({ supported: [], requested: '1900-01-01' });
  });

  it('ignores a version in protocolVersions that it does not know', () => {
    const options = { protocolVersions: ['2026-07-28', '2030-01-01'] } as unknown as McpServerOptions;

    expect(supportedBy(options)).toEqual({ supported: ['2026-07-28'], requested: '1900-01-01' });
  });
});

// ------------------------------------------------------------ the three kinds --

const META = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };

/** Parses a well-formed 2026-07-28 request, with the headers that go with its body. */
function send(method: string, params: JsonObject = {}, changes: { headers?: WireRequest['headers']; meta?: JsonObject } = {}): ServerMessage {
  const headers: WireRequest['headers'] = { 'mcp-protocol-version': '2026-07-28', 'mcp-method': method };
  if (typeof params.name === 'string') headers['mcp-name'] = params.name;
  const body = { jsonrpc: '2.0', id: 7, method, params: { ...params, _meta: { ...META, ...changes.meta } } };

  return createServer().parse({ method: 'POST', headers: { ...headers, ...changes.headers }, body });
}

function expectKind<K extends ServerMessage['kind']>(message: ServerMessage, kind: K): Extract<ServerMessage, { kind: K }> {
  if (message.kind !== kind) throw new Error(`Expected ${kind}, got ${JSON.stringify(message)}`);
  return message as Extract<ServerMessage, { kind: K }>;
}

const discover = (): DiscoverMessage => expectKind(send('server/discover'), 'discover');
const listTools = (params?: JsonObject): ListToolsMessage => expectKind(send('tools/list', params), 'list_tools');
const callTool = (params: JsonObject = { name: 'echo' }): CallToolMessage => expectKind(send('tools/call', params), 'call_tool');

function result(value: JsonObject): WireResponse {
  return { status: 200, headers: { 'content-type': 'application/json' }, body: { jsonrpc: '2.0', id: 7, result: value } };
}

describe('parse — who the client is', () => {
  it('says the version and the capabilities of the client', () => {
    const message = expectKind(send('tools/list', {}, { meta: { 'io.modelcontextprotocol/clientCapabilities': { elicitation: {} } } }), 'list_tools');

    expect(message.protocolVersion).toBe('2026-07-28');
    expect(message.capabilities).toEqual({ elicitation: {} });
    expect(message.clientInfo).toBeUndefined();
  });

  it('says who the client is when it introduces itself', () => {
    const clientInfo = { name: 'claude', version: '1.0.0' };

    expect(send('server/discover', {}, { meta: { 'io.modelcontextprotocol/clientInfo': clientInfo } })).toMatchObject({ clientInfo });
  });
});

describe('discover', () => {
  const serverInfo = { name: 'gateway', version: '1.2.3' };

  it('answers with the versions, the tools capability and the identity given', () => {
    expect(discover().respond({ serverInfo })).toEqual(
      result({
        resultType: 'complete',
        supportedVersions: ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'],
        capabilities: { tools: {} },
        ttlMs: 0,
        cacheScope: 'private',
        _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo },
      }),
    );
  });

  it('carries the instructions and the cache hints given', () => {
    const response = discover().respond({ serverInfo, instructions: 'Use with care.', ttlMs: 60_000, cacheScope: 'public' });

    expect(response.body?.result).toMatchObject({ instructions: 'Use with care.', ttlMs: 60_000, cacheScope: 'public' });
  });

  it('gives every response its own list of versions', () => {
    const first = discover().respond({ serverInfo }).body?.result as { supportedVersions: string[] };
    first.supportedVersions.push('tampered');

    expect(discover().respond({ serverInfo }).body?.result).toMatchObject({
      supportedVersions: ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'],
    });
  });
});

describe('list_tools', () => {
  const tools = [{ name: 'echo', inputSchema: { type: 'object' as const } }];

  it('answers with the tools and the cache hints by default', () => {
    expect(listTools().respond({ tools })).toEqual(result({ resultType: 'complete', tools, ttlMs: 0, cacheScope: 'private' }));
  });

  it('has no cursor on the first page', () => {
    expect(listTools()).not.toHaveProperty('cursor');
  });

  it('hands over the cursor the client sends', () => {
    expect(listTools({ cursor: 'page-2' }).cursor).toBe('page-2');
  });

  it('refuses a cursor that is not a string', () => {
    expect(send('tools/list', { cursor: 2 })).toEqual({
      kind: 'response',
      response: refusal(400, -32602, 'params.cursor must be a string', 7),
    });
  });

  it('carries the next cursor given', () => {
    expect(listTools().respond({ tools, nextCursor: 'page-2' }).body?.result).toMatchObject({ nextCursor: 'page-2' });
  });

  it('answers with what the client returned, without its warnings', () => {
    const list: ToolList = { tools, warnings: [{ tool: 'broken', message: 'left out' }], ttlMs: 5_000, cacheScope: 'public' };

    expect(listTools().respond(list)).toEqual(result({ resultType: 'complete', tools, ttlMs: 5_000, cacheScope: 'public' }));
  });
});

describe('call_tool — the request', () => {
  const refused = (response: WireResponse): ServerMessage => ({ kind: 'response', response });

  it('hands over the name and the arguments', () => {
    expect(callTool({ name: 'echo', arguments: { text: 'hi', unknown: null } })).toMatchObject({
      name: 'echo',
      arguments: { text: 'hi', unknown: null },
    });
  });

  it.each([['absent', {}], ['null', { arguments: null }]])('hands over no arguments when they are %s', (_, params) => {
    expect(callTool({ name: 'echo', ...params }).arguments).toEqual({});
  });

  it('hands over the answers and the state of an earlier round', () => {
    const inputResponses = { ask: { action: 'accept', content: { ok: true } } };

    expect(callTool({ name: 'echo', inputResponses, requestState: 'opaque' })).toMatchObject({ inputResponses, requestState: 'opaque' });
  });

  it('has neither when the client sends none', () => {
    const message = callTool();

    expect(message).not.toHaveProperty('inputResponses');
    expect(message).not.toHaveProperty('requestState');
  });

  it.each([
    ['no name', {}],
    ['an empty name', { name: '' }],
    ['a name that is not a string', { name: 7 }],
  ])('refuses %s', (_, params) => {
    const message = send('tools/call', params, { headers: { 'mcp-name': 'echo' } });

    expect(message).toEqual(refused(refusal(400, -32602, 'params.name is required and must be a non-empty string', 7)));
  });

  it.each([
    ['arguments that are not an object', { arguments: [] }, 'params.arguments must be an object'],
    ['answers that are not an object', { inputResponses: 'yes' }, 'params.inputResponses must be an object of objects'],
    ['an answer that is not an object', { inputResponses: { ask: 'yes' } }, 'params.inputResponses must be an object of objects'],
    ['a state that is not a string', { requestState: {} }, 'params.requestState must be a string'],
  ])('refuses %s', (_, params, message) => {
    expect(send('tools/call', { name: 'echo', ...params })).toEqual(refused(refusal(400, -32602, message, 7)));
  });

  it.each([
    ['absent', undefined],
    ['another name', 'delete_file'],
    ['there twice', ['echo', 'echo']],
    ['broken Base64', '=?base64?!!!?='],
  ])('refuses a request where the Mcp-Name header is %s', (_, value) => {
    const message = send('tools/call', { name: 'echo' }, { headers: { 'mcp-name': value } });

    expect(message).toEqual(refused(refusal(400, -32020, 'The Mcp-Name header is required, once, and must be params.name', 7)));
  });

  it('reads a name the header carries as Base64', () => {
    const header = `=?base64?${Buffer.from('búsqueda').toString('base64')}?=`;

    expect(send('tools/call', { name: 'búsqueda' }, { headers: { 'mcp-name': header } })).toMatchObject({ kind: 'call_tool', name: 'búsqueda' });
  });
});

describe('call_tool — the answer', () => {
  const content = [{ type: 'text' as const, text: 'hi' }];

  it('answers with the result, marked complete', () => {
    expect(callTool().respond({ content })).toEqual(result({ resultType: 'complete', content }));
  });

  it('keeps everything else the result carries', () => {
    const response = callTool().respond({ content, isError: true, structuredContent: { ok: false }, _meta: { 'com.example/x': 1 } });

    expect(response).toEqual(
      result({ resultType: 'complete', content, isError: true, structuredContent: { ok: false }, _meta: { 'com.example/x': 1 } }),
    );
  });

  it('answers with a request for input as it is', () => {
    const needed = { resultType: 'input_required' as const, inputRequests: { ask: { method: 'elicitation/create' } }, requestState: 'opaque' };

    expect(callTool().respond(needed)).toEqual(result(needed));
  });
});

describe('error', () => {
  it('answers with the error under a 200 and the id of the request', () => {
    expect(callTool().error({ code: -32602, message: 'Unknown tool: echo' })).toEqual({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: { jsonrpc: '2.0', id: 7, error: { code: -32602, message: 'Unknown tool: echo' } },
    });
  });

  it('carries the data given', () => {
    expect(listTools().error({ code: -32603, message: 'Upstream failed', data: { retry: true } }).body?.error).toEqual({
      code: -32603,
      message: 'Upstream failed',
      data: { retry: true },
    });
  });

  it('answers a missing client capability under a 400', () => {
    const error = { code: -32021, message: 'Elicitation needed', data: { requiredCapabilities: { elicitation: {} } } };

    expect(callTool().error(error).status).toBe(400);
  });

  it('answers with an rpc error from the client, and nothing of it but the error', () => {
    const upstream: ClientError = { kind: 'rpc', message: 'Rate limited', code: -32000, status: 429, data: { after: 3 } };

    expect(discover().error(upstream).body?.error).toEqual({ code: -32000, message: 'Rate limited', data: { after: 3 } });
  });
});
