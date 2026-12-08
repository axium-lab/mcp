import { describe, expect, it } from 'vitest';

import { createServer, type McpServerOptions, type WireRequest, type WireResponse } from '@axium-lab/mcp/server';

const REQUEST = { jsonrpc: '2.0', id: 1, method: 'tools/list' };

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

describe('parse — methods', () => {
  it('answers a method it does not know with a 404 under the id of the request', () => {
    const body = { jsonrpc: '2.0', id: 'abc', method: 'resources/list' };

    expect(answerTo({ body })).toEqual(refusal(404, -32601, 'Method not found', 'abc'));
  });
});
