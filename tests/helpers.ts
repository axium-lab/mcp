import { createServer, type McpServerOptions, type ServerMessage, type WireResponse } from '@axium-lab/mcp/server';

/** What a stubbed `fetch` was asked for. */
export interface Recorded {
  url: string;
  method: string;
  /** Lower-case names. */
  headers: { [name: string]: string };
  body: unknown;
  signal: AbortSignal | undefined;
}

type Handler = (request: Recorded) => Response | Promise<Response>;

/**
 * A `fetch` that never touches the network. It records each request and answers with what
 * `handler` returns, or with each of `handler` in turn when it is a list.
 */
type Fetch = typeof fetch;

export function stubFetch(handler: Handler | Response[]): { fetch: Fetch; requests: Recorded[] } {
  const requests: Recorded[] = [];
  const queue = Array.isArray(handler) ? [...handler] : undefined;

  const stub = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const request: Recorded = {
      url: String(input),
      method: init.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init.headers)),
      body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
      signal: init.signal ?? undefined,
    };
    requests.push(request);
    request.signal?.throwIfAborted();

    if (queue) {
      const next = queue.shift();
      if (!next) throw new Error(`Unexpected request #${requests.length} to ${request.url}`);
      return next;
    }
    return (handler as Handler)(request);
  }) as Fetch;

  return { fetch: stub, requests };
}

export function json(value: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(value), {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers as { [name: string]: string } | undefined) },
  });
}

export function redirect(status: number, location: string): Response {
  return new Response(null, { status, headers: { location } });
}

/** An event stream made of these messages, sent in one piece and then closed. */
export function sse(...messages: unknown[]): Response {
  const text = messages.map((message) => `data: ${JSON.stringify(message)}\n\n`).join('');
  return new Response(text, { headers: { 'content-type': 'text/event-stream' } });
}

/** An answer that never comes: it rejects when the request is aborted, like a real `fetch`. */
export function hang(request: Recorded): Promise<Response> {
  return new Promise((_resolve, reject) => {
    request.signal?.addEventListener('abort', () => reject(request.signal?.reason), { once: true });
  });
}

export const result = (id: number, value: object = {}) => ({ jsonrpc: '2.0', id, result: value });

/** What a consumer of the server writes: the answer to each message. */
export type Consumer = (message: Exclude<ServerMessage, { kind: 'response' }>) => WireResponse | Promise<WireResponse>;

/**
 * A `fetch` that hands each request to a server, which leaves its messages to `consumer`.
 * It joins a client to the server half of this package with no network in between.
 */
export function serverFetch(consumer: Consumer, options?: McpServerOptions): { fetch: Fetch; requests: Recorded[] } {
  const server = createServer(options);

  return stubFetch(async ({ method, headers, body }) => {
    const message = server.parse({ method, headers, body });
    const response = message.kind === 'response' ? message.response : await consumer(message);

    const text = response.body === undefined ? null : JSON.stringify(response.body);
    return new Response(text, { status: response.status, headers: response.headers });
  });
}
