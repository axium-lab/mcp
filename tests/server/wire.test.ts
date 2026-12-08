import { describe, expect, it } from 'vitest';

import { failure } from '../../src/protocol/jsonrpc.js';
import { emptyResponse, headerValues, jsonResponse, singleHeader } from '../../src/server/wire.js';

describe('headerValues', () => {
  it('returns nothing for a header that is absent', () => {
    expect(headerValues({ accept: 'application/json' }, 'origin')).toEqual([]);
  });

  it('returns nothing for a header that is undefined', () => {
    expect(headerValues({ origin: undefined }, 'origin')).toEqual([]);
  });

  it('finds a header whatever the case of its name', () => {
    expect(headerValues({ 'MCP-Protocol-Version': '2026-07-28' }, 'mcp-protocol-version')).toEqual(['2026-07-28']);
  });

  it('returns every value of a header that arrived as an array', () => {
    expect(headerValues({ origin: ['https://a.example', 'https://b.example'] }, 'origin')).toEqual([
      'https://a.example',
      'https://b.example',
    ]);
  });

  it('returns every value of a header that is there twice in two cases', () => {
    expect(headerValues({ origin: 'https://a.example', Origin: 'https://b.example' }, 'origin')).toEqual([
      'https://a.example',
      'https://b.example',
    ]);
  });

  it('does not take a header for another whose name it starts', () => {
    expect(headerValues({ 'mcp-method-extra': 'tools/call' }, 'mcp-method')).toEqual([]);
  });
});

describe('singleHeader', () => {
  it('returns the value of a header that is there once', () => {
    expect(singleHeader({ 'Mcp-Method': 'tools/list' }, 'mcp-method')).toBe('tools/list');
  });

  it('returns undefined for a header that is absent', () => {
    expect(singleHeader({}, 'mcp-method')).toBeUndefined();
  });

  it('returns undefined for a header that is there twice', () => {
    expect(singleHeader({ 'mcp-method': ['tools/list', 'tools/call'] }, 'mcp-method')).toBeUndefined();
  });
});

describe('jsonResponse', () => {
  it('carries the message as the body and says it is JSON', () => {
    expect(jsonResponse(400, failure(7, -32600, 'Invalid request'))).toEqual({
      status: 400,
      headers: { 'content-type': 'application/json' },
      body: { jsonrpc: '2.0', id: 7, error: { code: -32600, message: 'Invalid request' } },
    });
  });
});

describe('emptyResponse', () => {
  it('has no body and no headers', () => {
    expect(emptyResponse(202)).toEqual({ status: 202, headers: {} });
  });

  it('carries the headers it is given', () => {
    expect(emptyResponse(405, { allow: 'POST' })).toEqual({ status: 405, headers: { allow: 'POST' } });
  });
});
