import { describe, expect, it } from 'vitest';

import { request } from '../../../src/protocol/jsonrpc.js';
import type { JsonObject } from '../../../src/index.js';
import type { WireRequest, WireResponse } from '../../../src/server/types/wire.js';
import { readSender } from '../../../src/server/versions/modern.js';

const VERSION = 'io.modelcontextprotocol/protocolVersion';
const CAPABILITIES = 'io.modelcontextprotocol/clientCapabilities';
const INFO = 'io.modelcontextprotocol/clientInfo';

const HEADERS = { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/list' };
const META = { [VERSION]: '2026-07-28', [CAPABILITIES]: {} };

/** Reads a `tools/list` request that is valid except for what the test changes. */
function read(changes: { headers?: WireRequest['headers']; meta?: unknown; params?: JsonObject } = {}) {
  const params = changes.params ?? { _meta: 'meta' in changes ? changes.meta : META };
  return readSender(['2026-07-28'], { ...HEADERS, ...changes.headers }, request(1, 'tools/list', params));
}

function refusal(code: number, message: string, data?: unknown): { ok: false; response: WireResponse } {
  const error = data === undefined ? { code, message } : { code, message, data };
  return {
    ok: false,
    response: { status: 400, headers: { 'content-type': 'application/json' }, body: { jsonrpc: '2.0', id: 1, error } },
  };
}

describe('readSender — a valid request', () => {
  it('gives the version and the capabilities', () => {
    expect(read()).toEqual({ ok: true, value: { protocolVersion: '2026-07-28', capabilities: {} } });
  });

  it('gives the capabilities the client declares', () => {
    const capabilities = { elicitation: { form: {} }, extensions: { 'com.example/x': {} } };

    expect(read({ meta: { ...META, [CAPABILITIES]: capabilities } })).toEqual({
      ok: true,
      value: { protocolVersion: '2026-07-28', capabilities },
    });
  });

  it('gives the client info when there is one', () => {
    const clientInfo = { name: 'claude', version: '1.0.0', title: 'Claude' };

    expect(read({ meta: { ...META, [INFO]: clientInfo } })).toEqual({
      ok: true,
      value: { protocolVersion: '2026-07-28', capabilities: {}, clientInfo },
    });
  });

  it('takes a client info sent as null for one not sent', () => {
    expect(read({ meta: { ...META, [INFO]: null } })).toEqual({
      ok: true,
      value: { protocolVersion: '2026-07-28', capabilities: {} },
    });
  });

  it('finds the headers whatever the case of their names', () => {
    const headers = { 'mcp-protocol-version': undefined, 'mcp-method': undefined, 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/list' };

    expect(read({ headers }).ok).toBe(true);
  });
});

describe('readSender — protocol version', () => {
  const required = refusal(-32020, 'The MCP-Protocol-Version header is required, once');

  it('refuses a request without the header', () => {
    expect(read({ headers: { 'mcp-protocol-version': undefined } })).toEqual(required);
  });

  it('refuses a request with the header twice', () => {
    expect(read({ headers: { 'mcp-protocol-version': ['2026-07-28', '2026-07-28'] } })).toEqual(required);
  });

  it.each(['2025-11-25', '1900-01-01', ''])('refuses the version %j and names the ones it speaks', (requested) => {
    const data = { supported: ['2026-07-28'], requested };

    expect(read({ headers: { 'mcp-protocol-version': requested } })).toEqual(refusal(-32022, 'Unsupported protocol version', data));
  });

  it('refuses a version of 2025 the server speaks, and names it among the supported', () => {
    const outcome = readSender(['2026-07-28', '2025-11-25'], { ...HEADERS, 'mcp-protocol-version': '2025-11-25' }, request(1, 'tools/list', { _meta: META }));
    const data = { supported: ['2026-07-28', '2025-11-25'], requested: '2025-11-25' };

    expect(outcome).toEqual(refusal(-32022, 'Unsupported protocol version', data));
  });

  it('refuses an unsupported version before looking at the body', () => {
    const outcome = read({ headers: { 'mcp-protocol-version': '2025-11-25' }, params: {} });

    expect(outcome).toEqual(refusal(-32022, 'Unsupported protocol version', { supported: ['2026-07-28'], requested: '2025-11-25' }));
  });

  it.each([
    ['absent', { [CAPABILITIES]: {} }],
    ['null', { ...META, [VERSION]: null }],
  ])('refuses a body where the version is %s', (_, meta) => {
    expect(read({ meta })).toEqual(refusal(-32602, `params._meta["${VERSION}"] is required`));
  });

  it.each([
    ['another version', '2025-11-25'],
    ['not a string', 20260728],
  ])('refuses a body where the version is %s', (_, version) => {
    const message = `The MCP-Protocol-Version header must be params._meta["${VERSION}"]`;

    expect(read({ meta: { ...META, [VERSION]: version } })).toEqual(refusal(-32020, message));
  });
});

describe('readSender — method header', () => {
  const mismatch = refusal(-32020, 'The Mcp-Method header is required, once, and must be the method of the request');

  it.each([
    ['is absent', undefined],
    ['names another method', 'tools/call'],
    ['differs in case', 'Tools/List'],
    ['is there twice', ['tools/list', 'tools/list']],
  ])('refuses a request where it %s', (_, value) => {
    expect(read({ headers: { 'mcp-method': value } })).toEqual(mismatch);
  });
});

describe('readSender — _meta', () => {
  it.each([
    ['no params', undefined],
    ['no _meta', {}],
    ['a null _meta', { _meta: null }],
    ['a _meta that is not an object', { _meta: [] }],
  ])('refuses a request with %s', (_, params) => {
    const outcome = readSender(['2026-07-28'], HEADERS, request(1, 'tools/list', params));

    expect(outcome).toEqual(refusal(-32602, 'params._meta is required and must be an object'));
  });

  it.each([
    ['absent', { [VERSION]: '2026-07-28' }],
    ['null', { ...META, [CAPABILITIES]: null }],
  ])('refuses a request where the capabilities are %s', (_, meta) => {
    expect(read({ meta })).toEqual(refusal(-32602, `params._meta["${CAPABILITIES}"] is required`));
  });

  it('refuses capabilities that are not an object', () => {
    const outcome = read({ meta: { ...META, [CAPABILITIES]: 'all' } });

    expect(outcome).toEqual(refusal(-32602, 'Invalid client capabilities: capabilities must be an object'));
  });

  it('refuses a capability of the wrong type', () => {
    const outcome = read({ meta: { ...META, [CAPABILITIES]: { elicitation: true } } });

    expect(outcome).toEqual(refusal(-32602, 'Invalid client capabilities: capabilities.elicitation must be an object'));
  });

  it('refuses a client info without a name', () => {
    const outcome = read({ meta: { ...META, [INFO]: { version: '1.0.0' } } });

    expect(outcome).toEqual(refusal(-32602, 'Invalid client info: implementation.name is required'));
  });
});
