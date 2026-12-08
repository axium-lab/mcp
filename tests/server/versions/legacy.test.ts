import { describe, expect, it } from 'vitest';

import type { JsonObject } from '@axium-lab/mcp';
import { createServer, type DiscoverMessage, type McpServerOptions, type ServerMessage, type WireRequest, type WireResponse } from '@axium-lab/mcp/server';

const CLIENT = { name: 'old-client', version: '1.0.0' };

/** Parses a request the way a client of 2025 sends it: nothing in `_meta`, the version at most in a header. */
function send(method: string, params?: JsonObject, changes: { headers?: WireRequest['headers']; options?: McpServerOptions } = {}): ServerMessage {
  const body = params === undefined ? { jsonrpc: '2.0', id: 7, method } : { jsonrpc: '2.0', id: 7, method, params };
  return createServer(changes.options).parse({ method: 'POST', headers: changes.headers ?? {}, body });
}

function initialize(params: JsonObject = {}, options?: McpServerOptions): ServerMessage {
  const greeting = { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: CLIENT, ...params };
  return send('initialize', greeting, options === undefined ? {} : { options });
}

function greeted(params?: JsonObject, options?: McpServerOptions): DiscoverMessage {
  const message = initialize(params, options);
  if (message.kind !== 'discover') throw new Error(`Expected discover, got ${JSON.stringify(message)}`);
  return message;
}

function json(status: number, body: JsonObject): ServerMessage {
  return { kind: 'response', response: { status, headers: { 'content-type': 'application/json' }, body: { jsonrpc: '2.0', id: 7, ...body } } };
}

const result = (value: JsonObject): WireResponse => ({
  status: 200,
  headers: { 'content-type': 'application/json' },
  body: { jsonrpc: '2.0', id: 7, result: value },
});

describe('initialize — the request', () => {
  it('is handed over as a discover message, with who the client is', () => {
    const capabilities = { roots: { listChanged: true }, sampling: {} };

    expect(greeted({ capabilities })).toMatchObject({ kind: 'discover', protocolVersion: '2025-11-25', capabilities, clientInfo: CLIENT });
  });

  it.each(['2025-11-25', '2025-06-18', '2025-03-26'])('agrees to %s when the client asks for it', (protocolVersion) => {
    expect(greeted({ protocolVersion }).protocolVersion).toBe(protocolVersion);
  });

  it.each(['2024-11-05', '2026-07-28', 'nonsense'])('offers the newest version of 2025 when the client asks for %s', (protocolVersion) => {
    expect(greeted({ protocolVersion }).protocolVersion).toBe('2025-11-25');
  });

  it('offers the newest version of 2025 it was told to speak', () => {
    const options: McpServerOptions = { protocolVersions: ['2026-07-28', '2025-06-18', '2025-03-26'] };

    expect(greeted({ protocolVersion: '2025-11-25' }, options).protocolVersion).toBe('2025-06-18');
  });

  it('names the versions it speaks when none of them is of 2025', () => {
    const message = initialize({}, { protocolVersions: ['2026-07-28'] });
    const data = { supported: ['2026-07-28'], requested: '2025-11-25' };

    expect(message).toEqual(json(400, { error: { code: -32022, message: 'Unsupported protocol version', data } }));
  });

  it.each([
    ['no version', { protocolVersion: null }, 'params.protocolVersion is required and must be a string'],
    ['a version that is not a string', { protocolVersion: 20251125 }, 'params.protocolVersion is required and must be a string'],
    ['no capabilities', { capabilities: null }, 'Invalid client capabilities: capabilities must be an object'],
    ['a capability of the wrong type', { capabilities: { roots: true } }, 'Invalid client capabilities: capabilities.roots must be an object'],
    ['no client info', { clientInfo: null }, 'Invalid client info: implementation must be an object'],
    ['a client info without a name', { clientInfo: { version: '1' } }, 'Invalid client info: implementation.name is required'],
  ])('refuses a greeting with %s', (_, params, message) => {
    expect(initialize(params)).toEqual(json(200, { error: { code: -32602, message } }));
  });

  it('is told apart from a request of 2026-07-28 by having no version in _meta', () => {
    expect(send('server/discover', {})).toEqual(json(200, { error: { code: -32601, message: 'Method not found' } }));
  });
});

describe('initialize — the answer', () => {
  const serverInfo = { name: 'gateway', version: '1.2.3' };

  it('answers with the version agreed, the tools capability and the identity given', () => {
    expect(greeted({ protocolVersion: '2025-06-18' }).respond({ serverInfo })).toEqual(
      result({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo }),
    );
  });

  it('opens no session', () => {
    expect(greeted().respond({ serverInfo }).headers).toEqual({ 'content-type': 'application/json' });
  });

  it('carries the instructions given, and leaves out the cache hints', () => {
    const response = greeted().respond({ serverInfo, instructions: 'Use with care.', ttlMs: 60_000, cacheScope: 'public' });

    expect(response).toEqual(
      result({ protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo, instructions: 'Use with care.' }),
    );
  });

  it('answers with an error under a 200', () => {
    expect(greeted().error({ code: -32603, message: 'Upstream failed', data: { retry: true } })).toEqual({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: { jsonrpc: '2.0', id: 7, error: { code: -32603, message: 'Upstream failed', data: { retry: true } } },
    });
  });
});

describe('courtesy messages of 2025', () => {
  it('answers a ping with an empty result', () => {
    expect(send('ping')).toEqual(json(200, { result: {} }));
  });

  it('answers a ping in any version, since it may come before the greeting', () => {
    expect(send('ping', undefined, { headers: { 'mcp-protocol-version': '2025-06-18' } })).toEqual(json(200, { result: {} }));
  });

  it('accepts the notification that ends the greeting', () => {
    const message = createServer().parse({ method: 'POST', headers: {}, body: { jsonrpc: '2.0', method: 'notifications/initialized' } });

    expect(message).toEqual({ kind: 'response', response: { status: 202, headers: {} } });
  });

  it('answers a method it does not know with an error under a 200', () => {
    expect(send('logging/setLevel', { level: 'info' })).toEqual(json(200, { error: { code: -32601, message: 'Method not found' } }));
  });
});

// ------------------------------------------------------------------- tools --

function expectKind<K extends ServerMessage['kind']>(message: ServerMessage, kind: K): Extract<ServerMessage, { kind: K }> {
  if (message.kind !== kind) throw new Error(`Expected ${kind}, got ${JSON.stringify(message)}`);
  return message as Extract<ServerMessage, { kind: K }>;
}

const versionHeader = (version: string): { headers: WireRequest['headers'] } => ({ headers: { 'mcp-protocol-version': version } });

describe('requests of 2025 — protocol version', () => {
  it.each(['2025-11-25', '2025-06-18', '2025-03-26'])('takes the version %s from the header', (version) => {
    expect(send('tools/list', undefined, versionHeader(version))).toMatchObject({ kind: 'list_tools', protocolVersion: version });
  });

  it('takes a request without the header for 2025-03-26, which had none', () => {
    expect(send('tools/list')).toMatchObject({ kind: 'list_tools', protocolVersion: '2025-03-26' });
  });

  it('refuses a version it does not speak under a 400, naming the ones it does', () => {
    const data = { supported: ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'], requested: '2024-11-05' };

    expect(send('tools/list', undefined, versionHeader('2024-11-05'))).toEqual(
      json(400, { error: { code: -32600, message: 'Unsupported protocol version', data } }),
    );
  });

  it('refuses a request without the header when it does not speak 2025-03-26', () => {
    const message = send('tools/list', undefined, { options: { protocolVersions: ['2025-11-25'] } });

    expect(message).toEqual(json(400, { error: { code: -32600, message: 'Unsupported protocol version', data: { supported: ['2025-11-25'] } } }));
  });

  it('refuses a request with the header twice', () => {
    const message = send('tools/list', undefined, { headers: { 'mcp-protocol-version': ['2025-11-25', '2025-11-25'] } });

    expect(message).toMatchObject({ kind: 'response', response: { status: 400 } });
  });

  it('says the client can do nothing and is nobody, since the greeting is not remembered', () => {
    const message = expectKind(send('tools/list'), 'list_tools');

    expect(message.capabilities).toEqual({});
    expect(message).not.toHaveProperty('clientInfo');
  });

  it('ignores the session a client names', () => {
    expect(send('tools/list', undefined, { headers: { 'mcp-session-id': 'abc' } })).toMatchObject({ kind: 'list_tools' });
  });
});

describe('tools/list of 2025', () => {
  const tools = [{ name: 'echo', inputSchema: { type: 'object' as const } }];
  const listTools = (params?: JsonObject) => expectKind(send('tools/list', params, versionHeader('2025-11-25')), 'list_tools');

  it('answers with the tools alone: these versions have no cache hints and no resultType', () => {
    expect(listTools().respond({ tools, ttlMs: 60_000, cacheScope: 'public' })).toEqual(result({ tools }));
  });

  it('hands over the cursor and carries the next one', () => {
    const message = listTools({ cursor: 'page-2' });

    expect(message.cursor).toBe('page-2');
    expect(message.respond({ tools, nextCursor: 'page-3' })).toEqual(result({ tools, nextCursor: 'page-3' }));
  });

  it('refuses a cursor that is not a string, under a 200', () => {
    expect(send('tools/list', { cursor: 2 })).toEqual(json(200, { error: { code: -32602, message: 'params.cursor must be a string' } }));
  });
});

describe('tools/call of 2025', () => {
  const content = [{ type: 'text' as const, text: 'hi' }];
  const callTool = (params: JsonObject = { name: 'echo' }, version = '2025-11-25') => expectKind(send('tools/call', params, versionHeader(version)), 'call_tool');

  it('hands over the name and the arguments, with no header to repeat the name', () => {
    expect(callTool({ name: 'búsqueda', arguments: { q: 'ñ' } })).toMatchObject({ name: 'búsqueda', arguments: { q: 'ñ' } });
  });

  it('hands over no arguments when the client sends none', () => {
    expect(callTool().arguments).toEqual({});
  });

  it('never hands over answers or state, even if the client sends them', () => {
    const message = callTool({ name: 'echo', inputResponses: { ask: {} }, requestState: 'opaque' });

    expect(message).not.toHaveProperty('inputResponses');
    expect(message).not.toHaveProperty('requestState');
  });

  it.each([
    ['no name', {}, 'params.name is required and must be a non-empty string'],
    ['arguments that are not an object', { name: 'echo', arguments: 'hi' }, 'params.arguments must be an object'],
  ])('refuses %s, under a 200', (_, params, message) => {
    expect(send('tools/call', params)).toEqual(json(200, { error: { code: -32602, message } }));
  });

  it('answers with the result, without the resultType these versions do not have', () => {
    expect(callTool().respond({ resultType: 'complete', content, isError: true })).toEqual(result({ content, isError: true }));
  });

  it('sends content the version does not know as it is', () => {
    const link = { type: 'resource_link' as const, uri: 'file:///a.txt', name: 'a.txt' };
    const response = callTool({ name: 'echo' }, '2025-03-26').respond({ content: [link], structuredContent: { ok: true } });

    expect(response).toEqual(result({ content: [link], structuredContent: { ok: true } }));
  });

  it('answers a request for input with an error, since these versions cannot carry one', () => {
    const response = callTool().respond({ resultType: 'input_required', inputRequests: { ask: { method: 'elicitation/create' } } });

    expect(response).toEqual({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: { jsonrpc: '2.0', id: 7, error: { code: -32603, message: 'The tool asked for input, which this protocol version cannot carry' } },
    });
  });

  it('answers with an error of the consumer under a 200, whatever its code', () => {
    expect(callTool().error({ code: -32021, message: 'Elicitation needed' }).status).toBe(200);
  });
});
