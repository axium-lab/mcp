import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { type AddressInfo, createServer as createTcpServer } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { request as rpcRequest } from '../../../src/protocol/jsonrpc.js';
import { Call } from '../../../src/client/http/transport.js';
import type { Exchange } from '../../../src/client/types/transport.js';
import { result } from '../../helpers.js';

// The same transport against the real `fetch` and real sockets, for what a stub cannot show:
// decompression, redirects between two origins, and what the server sees when a call stops.

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

const routes = new Map<string, Handler>();
let main: Server;
let other: Server;
let mainUrl: string;
let otherUrl: string;

function listen(server: Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
  });
}

beforeAll(async () => {
  const handle: Handler = (request, response) => {
    const route = routes.get(request.url ?? '');
    if (route) route(request, response);
    else response.writeHead(404).end();
  };
  main = createServer(handle);
  other = createServer(handle);
  mainUrl = await listen(main);
  otherUrl = await listen(other);
});

afterAll(() => {
  main.closeAllConnections();
  other.closeAllConnections();
  main.close();
  other.close();
});

/**
 * A server on a bare socket that opens an event stream and then does what `stream` says.
 * `closed` resolves when the client hangs up. A socket shows that on every runtime; the
 * `close` event of an HTTP response does not.
 */
async function rawServer(stream: (answer: { write(text: string): void }) => void): Promise<{ url: string; closed: Promise<void> }> {
  let hungUp!: () => void;
  const closed = new Promise<void>((resolve) => (hungUp = resolve));

  const server = createTcpServer((socket) => {
    socket.on('error', () => {});
    socket.on('close', () => {
      hungUp();
      server.close();
    });
    socket.once('data', () => {
      socket.write('HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\n');
      stream({ write: (text) => void (socket.writable && socket.write(`${Buffer.byteLength(text).toString(16)}\r\n${text}\r\n`)) });
    });
  });

  const url = await new Promise<string>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`));
  });
  return { url, closed };
}

const toolsList: Exchange = { httpMethod: 'POST', headers: { 'mcp-method': 'tools/list' }, message: rpcRequest(1, 'tools/list') };

const sendJson = (response: ServerResponse, value: unknown, headers: { [name: string]: string } = {}): void => {
  response.writeHead(200, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(value));
};

describe('Call.send — real fetch', () => {
  it('posts the message and reads the answer', async () => {
    let seen: { method: string | undefined; contentType: string | undefined; body: string } | undefined;
    routes.set('/echo', (request, response) => {
      let body = '';
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => {
        seen = { method: request.method, contentType: request.headers['content-type'], body };
        sendJson(response, result(1, { tools: [] }));
      });
    });

    const sent = await new Call({ url: `${mainUrl}/echo` }, 'trace').send(toolsList);

    expect(sent).toMatchObject({ ok: true, status: 200, result: { tools: [] } });
    expect(seen).toEqual({ method: 'POST', contentType: 'application/json', body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' });
  });

  it('counts the size limit after decompression', async () => {
    const body = JSON.stringify(result(1, { text: 'x'.repeat(50_000) }));
    const compressed = gzipSync(body);
    routes.set('/gzip', (_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' }).end(compressed);
    });

    expect(compressed.byteLength).toBeLessThan(1000);
    expect(await new Call({ url: `${mainUrl}/gzip`, maxResponseBytes: 1000 }, 'trace').send(toolsList)).toMatchObject({
      ok: false,
      error: { kind: 'too_large', limit: 1000 },
    });
    expect(await new Call({ url: `${mainUrl}/gzip` }, 'trace').send(toolsList)).toMatchObject({ ok: true });
  });

  it('reports the bytes read after decompression in the event', async () => {
    const body = JSON.stringify(result(1, { text: 'x'.repeat(50_000) }));
    const bytes: number[] = [];

    await new Call({ url: `${mainUrl}/gzip`, onEvent: (event) => void (event.type === 'response' && bytes.push(event.bytes)) }, 'trace').send(toolsList);

    expect(bytes).toEqual([body.length]);
  });

  it('follows a redirect to another origin without the caller headers', async () => {
    const seen: { [name: string]: string | string[] | undefined }[] = [];
    routes.set('/moved', (request, response) => {
      seen.push(request.headers);
      response.writeHead(307, { location: `${otherUrl}/landed` }).end();
    });
    routes.set('/landed', (request, response) => {
      seen.push(request.headers);
      request.resume().on('end', () => sendJson(response, result(1, { landed: true })));
    });

    const sent = await new Call({ url: `${mainUrl}/moved`, headers: () => ({ authorization: 'Bearer abc' }) }, 'trace').send(toolsList);

    expect(sent).toMatchObject({ ok: true, result: { landed: true } });
    expect(seen[0]?.authorization).toBe('Bearer abc');
    expect(seen[1]?.authorization).toBeUndefined();
    expect(seen[1]?.['mcp-method']).toBe('tools/list');
  });

  it('reads an event stream as it arrives and hangs up at the response', async () => {
    const server = await rawServer((answer) => {
      answer.write(': keep-alive\n\n');
      answer.write('data: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progress":1}}\n\n');
      setTimeout(() => answer.write(`data: ${JSON.stringify(result(1, { streamed: true }))}\n\n`), 20);
      // Never ended: the client has to be the one to close it.
    });

    const sent = await new Call({ url: server.url }, 'trace').send(toolsList);

    expect(sent).toMatchObject({ ok: true, result: { streamed: true } });
    await expect(server.closed).resolves.toBeUndefined();
  });

  it('times out on a server that accepts and never answers, and hangs up', async () => {
    const server = await rawServer(() => {});

    const started = performance.now();
    const sent = await new Call({ url: server.url, timeoutMs: 100 }, 'trace').send(toolsList);

    expect(sent).toMatchObject({ ok: false, error: { kind: 'timeout' } });
    expect(performance.now() - started).toBeLessThan(2_000);
    await expect(server.closed).resolves.toBeUndefined();
  });

  it('hangs up when the caller cancels in the middle of a stream', async () => {
    const server = await rawServer((answer) => answer.write(': working\n\n'));
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);

    const sent = await new Call({ url: server.url }, 'trace', { signal: controller.signal }).send(toolsList);

    expect(sent).toMatchObject({ ok: false, error: { kind: 'aborted' } });
    await expect(server.closed).resolves.toBeUndefined();
  });

  it('hangs up when the answer goes over the size limit', async () => {
    const server = await rawServer((answer) => {
      const timer = setInterval(() => answer.write(`: ${'x'.repeat(500)}\n\n`), 5);
      server.closed.then(() => clearInterval(timer));
    });

    const sent = await new Call({ url: server.url, maxResponseBytes: 2000 }, 'trace').send(toolsList);

    expect(sent).toMatchObject({ ok: false, error: { kind: 'too_large' } });
    await expect(server.closed).resolves.toBeUndefined();
  });

  it('reports a port nobody listens on as a network error', async () => {
    const sent = await new Call({ url: 'http://127.0.0.1:1/mcp' }, 'trace').send(toolsList);

    expect(sent).toMatchObject({ ok: false, error: { kind: 'network' } });
  });

  it('reports a connection the server drops as a network error', async () => {
    routes.set('/drop', (request) => void request.socket.destroy());

    expect(await new Call({ url: `${mainUrl}/drop` }, 'trace').send(toolsList)).toMatchObject({ ok: false, error: { kind: 'network' } });
  });
});
