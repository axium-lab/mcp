import { describe, expect, it } from 'vitest';

import { BodyTooLarge, capped, isEventStream, readJson, readStream } from '../../../src/client/http/body.js';
import { request as rpcRequest } from '../../../src/protocol/jsonrpc.js';
import { result } from '../../helpers.js';

const request = rpcRequest(1, 'tools/list');

function body(response: Response, max = 1024 * 1024) {
  const hangUp = new AbortController();
  return { body: capped(response, max, hangUp), hangUp };
}

describe('capped', () => {
  it('hands the body over piece by piece and counts the bytes', async () => {
    const { body: read } = body(new Response('hello'));

    expect(new TextDecoder().decode(await read.next())).toBe('hello');
    expect(await read.next()).toBeUndefined();
    expect(read.bytes).toBe(5);
  });

  it('has nothing to read when there is no body', async () => {
    const { body: read } = body(new Response(null, { status: 204 }));

    expect(await read.next()).toBeUndefined();
    expect(read.bytes).toBe(0);
  });

  it('throws past the limit, and hangs up', async () => {
    const { body: read, hangUp } = body(new Response('x'.repeat(11)), 10);

    await expect(read.next()).rejects.toMatchObject({ limit: 10, message: 'Response exceeded 10 bytes' });
    await expect(body(new Response('x'.repeat(11)), 10).body.next()).rejects.toBeInstanceOf(BodyTooLarge);
    expect(hangUp.signal.aborted).toBe(true);
  });

  it('allows a body exactly at the limit', async () => {
    const { body: read, hangUp } = body(new Response('x'.repeat(10)), 10);

    expect((await read.next())?.byteLength).toBe(10);
    expect(hangUp.signal.aborted).toBe(false);
  });

  it('hangs up when cancelled', () => {
    const { body: read, hangUp } = body(new Response('hello'));

    read.cancel();

    expect(hangUp.signal.aborted).toBe(true);
  });
});

describe('isEventStream', () => {
  it.each(['text/event-stream', 'text/event-stream; charset=utf-8', 'TEXT/EVENT-STREAM'])('accepts %s', (contentType) => {
    expect(isEventStream(contentType)).toBe(true);
  });

  it.each(['application/json', 'text/plain', '', null])('refuses %j', (contentType) => {
    expect(isEventStream(contentType)).toBe(false);
  });
});

describe('readJson', () => {
  it('returns the response and the text it came from', async () => {
    const text = JSON.stringify(result(1, { tools: [] }));

    expect(await readJson(body(new Response(text)).body, request)).toEqual({ response: result(1, { tools: [] }), text });
  });

  it.each([
    ['is not JSON', '<html>'],
    ['answers another request', JSON.stringify(result(2))],
    ['is a notification', '{"jsonrpc":"2.0","method":"notifications/progress"}'],
    ['is empty', ''],
  ])('returns only the text when the body %s', async (_label, text) => {
    expect(await readJson(body(new Response(text)).body, request)).toEqual({ text });
  });

  it('takes an error without an id as the answer', async () => {
    const read = await readJson(body(new Response('{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}')).body, request);

    expect(read.response).toEqual({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' } });
  });
});

describe('readStream', () => {
  const stream = (text: string) => body(new Response(text, { headers: { 'content-type': 'text/event-stream' } }));

  it('returns the response and hangs up', async () => {
    const { body: read, hangUp } = stream(`data: {"jsonrpc":"2.0","method":"notifications/progress"}\n\ndata: ${JSON.stringify(result(1, { a: 1 }))}\n\n`);

    expect(await readStream(read, request)).toEqual(result(1, { a: 1 }));
    expect(hangUp.signal.aborted).toBe(true);
  });

  it('returns nothing when the stream ends without the response', async () => {
    const { body: read, hangUp } = stream(`data: ${JSON.stringify(result(2))}\n\nevent: other\ndata: ${JSON.stringify(result(1))}\n\n`);

    expect(await readStream(read, request)).toBeUndefined();
    expect(hangUp.signal.aborted).toBe(false);
  });
});
