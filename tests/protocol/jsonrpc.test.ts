import { describe, expect, it } from 'vitest';

import { ERROR_CODE, failure, notification, readMessage, request, success } from '../../src/protocol/jsonrpc.js';

describe('builders', () => {
  it('leave params out when there are none', () => {
    expect(request(1, 'tools/list')).toEqual({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(notification('notifications/initialized')).toEqual({ jsonrpc: '2.0', method: 'notifications/initialized' });
  });

  it('keep params when given', () => {
    expect(request('a', 'tools/call', { name: 'echo' })).toEqual({
      jsonrpc: '2.0',
      id: 'a',
      method: 'tools/call',
      params: { name: 'echo' },
    });
  });

  it('build a success', () => {
    expect(success(1, { tools: [] })).toEqual({ jsonrpc: '2.0', id: 1, result: { tools: [] } });
  });

  it('build a failure, with or without an id and data', () => {
    expect(failure(1, ERROR_CODE.METHOD_NOT_FOUND, 'Method not found')).toEqual({
      jsonrpc: '2.0',
      id: 1,
      error: { code: -32601, message: 'Method not found' },
    });
    expect(failure(undefined, ERROR_CODE.PARSE_ERROR, 'Parse error', { at: 3 })).toEqual({
      jsonrpc: '2.0',
      error: { code: -32700, message: 'Parse error', data: { at: 3 } },
    });
  });
});

describe('readMessage — requests and notifications', () => {
  it('reads a request', () => {
    expect(readMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { cursor: 'x' } })).toEqual({
      ok: true,
      kind: 'request',
      message: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { cursor: 'x' } },
    });
  });

  it('accepts a string id', () => {
    expect(readMessage({ jsonrpc: '2.0', id: 'abc', method: 'ping' })).toMatchObject({ ok: true, kind: 'request' });
  });

  it('reads a message without an id as a notification', () => {
    expect(readMessage({ jsonrpc: '2.0', method: 'notifications/initialized' })).toEqual({
      ok: true,
      kind: 'notification',
      message: { jsonrpc: '2.0', method: 'notifications/initialized' },
    });
  });

  it('drops members that are not part of the envelope', () => {
    const read = readMessage({ jsonrpc: '2.0', id: 1, method: 'ping', extra: true });

    expect(read).toEqual({ ok: true, kind: 'request', message: { jsonrpc: '2.0', id: 1, method: 'ping' } });
  });

  it.each([
    ['a null id', { jsonrpc: '2.0', id: null, method: 'ping' }, '"id" must be a string or an integer'],
    ['a fractional id', { jsonrpc: '2.0', id: 1.5, method: 'ping' }, '"id" must be a string or an integer'],
    ['an empty method', { jsonrpc: '2.0', id: 1, method: '' }, '"method" must be a non-empty string'],
    ['a non-string method', { jsonrpc: '2.0', id: 1, method: 7 }, '"method" must be a non-empty string'],
    ['array params', { jsonrpc: '2.0', id: 1, method: 'ping', params: [] }, '"params" must be an object'],
    ['null params', { jsonrpc: '2.0', id: 1, method: 'ping', params: null }, '"params" must be an object'],
  ])('refuses %s', (_label, value, reason) => {
    expect(readMessage(value)).toEqual({ ok: false, reason });
  });
});

describe('readMessage — responses', () => {
  it('reads a success', () => {
    expect(readMessage({ jsonrpc: '2.0', id: 1, result: { tools: [] } })).toEqual({
      ok: true,
      kind: 'response',
      message: { jsonrpc: '2.0', id: 1, result: { tools: [] } },
    });
  });

  it('reads a failure', () => {
    const error = { code: -32022, message: 'Unsupported protocol version', data: { supported: ['2025-06-18'] } };

    expect(readMessage({ jsonrpc: '2.0', id: 1, error })).toEqual({
      ok: true,
      kind: 'response',
      message: { jsonrpc: '2.0', id: 1, error },
    });
  });

  it.each([[undefined], [null]])('reads a failure whose id is %j as one without an id', (id) => {
    const value = { jsonrpc: '2.0', id, error: { code: -32700, message: 'Parse error' } };

    expect(readMessage(value)).toEqual({
      ok: true,
      kind: 'response',
      message: { jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' } },
    });
  });

  it.each([
    ['both result and error', { jsonrpc: '2.0', id: 1, result: {}, error: { code: 1, message: 'x' } }, 'a response has "result" or "error", not both'],
    ['a success without an id', { jsonrpc: '2.0', result: {} }, '"id" must be a string or an integer'],
    ['a non-object result', { jsonrpc: '2.0', id: 1, result: 'ok' }, '"result" must be an object'],
    ['a null result', { jsonrpc: '2.0', id: 1, result: null }, '"result" must be an object'],
    ['a non-object error', { jsonrpc: '2.0', id: 1, error: 'boom' }, '"error" must be an object'],
    ['a non-integer error code', { jsonrpc: '2.0', id: 1, error: { code: '1', message: 'x' } }, '"error.code" must be an integer'],
    ['an error without a message', { jsonrpc: '2.0', id: 1, error: { code: 1 } }, '"error.message" must be a string'],
  ])('refuses %s', (_label, value, reason) => {
    expect(readMessage(value)).toEqual({ ok: false, reason });
  });
});

describe('readMessage — anything else', () => {
  it.each([
    ['a batch', [{ jsonrpc: '2.0', id: 1, method: 'ping' }], 'batches are not supported'],
    ['a string', 'ping', 'not a JSON object'],
    ['null', null, 'not a JSON object'],
    ['a missing jsonrpc', { id: 1, method: 'ping' }, '"jsonrpc" must be "2.0"'],
    ['another jsonrpc version', { jsonrpc: '1.0', id: 1, method: 'ping' }, '"jsonrpc" must be "2.0"'],
    ['an envelope with nothing in it', { jsonrpc: '2.0', id: 1 }, 'neither a request, a notification nor a response'],
  ])('refuses %s', (_label, value, reason) => {
    expect(readMessage(value)).toEqual({ ok: false, reason });
  });
});
