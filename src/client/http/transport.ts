import { HEADER } from '../../protocol/headers.js';
import type { JsonRpcResponse } from '../../protocol/jsonrpc.js';
import { isRecord } from '../../protocol/validate.js';
import { BodyTooLarge, type CappedBody, capped, isEventStream, readJson, readStream } from './body.js';
import { rpcError, unauthorizedError } from '../errors.js';
import type { ClientError, ClientResult } from '../types/errors.js';
import type { ClientEvent } from '../types/events.js';
import type { ClientRequestOptions, McpClientOptions } from '../types/options.js';
import type { Exchange, Sent } from '../types/transport.js';

export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
export const MAX_REDIRECTS = 5;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** How much of an unexpected answer is quoted in the error message. */
const ERROR_BODY_MAX_CHARS = 200;

/** A failure that leaves no whole HTTP answer behind. Thrown and caught inside this file. */
class Stop extends Error {
  readonly error: ClientError;

  constructor(error: ClientError) {
    super(error.message);
    this.error = error;
  }
}

/** One HTTP request, as events describe it. A redirect followed is another hop. */
interface Hop {
  exchange: Exchange;
  seq: number;
  index: number;
  url: string;
  started: number;
}

/**
 * One call to a client method. It can take several HTTP requests, one after another, and
 * they share what is here: the time limit, the caller's signal, and the numbering of events
 * and JSON-RPC ids.
 *
 * Redirects are followed by hand, so every hop goes through `approveUrl`. Meant for servers:
 * a browser hides manual redirects, and there a redirect is reported instead of followed.
 */
export class Call {
  private readonly options: McpClientOptions;
  private readonly request: ClientRequestOptions;
  private readonly traceId: string;
  private readonly callId = crypto.randomUUID();
  private readonly started = performance.now();
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly timeout: AbortSignal;
  private readonly signal: AbortSignal;
  private seq = 0;
  private lastId = 0;
  /** The request in flight, so that a failure can be reported against it. */
  private hop: Hop | undefined;

  constructor(options: McpClientOptions, traceId: string, request: ClientRequestOptions = {}) {
    this.options = options;
    this.request = request;
    this.traceId = traceId;
    this.timeoutMs = positive(request.timeoutMs) ?? positive(options.timeoutMs) ?? DEFAULT_TIMEOUT_MS;
    this.maxBytes = positive(options.maxResponseBytes) ?? DEFAULT_MAX_RESPONSE_BYTES;
    this.timeout = AbortSignal.timeout(this.timeoutMs);
    this.signal = request.signal ? AbortSignal.any([this.timeout, request.signal]) : this.timeout;
  }

  // ---------------------------------------------------------------- the call --

  /** A JSON-RPC id not used before in this call. */
  nextId(): number {
    this.lastId += 1;
    return this.lastId;
  }

  done<T>(value: T): ClientResult<T> {
    return { ok: true, value, timing: { ms: elapsed(this.started) } };
  }

  fail(error: ClientError): ClientResult<never> {
    return { ok: false, error, timing: { ms: elapsed(this.started) } };
  }

  // ----------------------------------------------------------------- sending --

  /** Makes the request, follows its redirects and reads the answer. Never throws. */
  async send(exchange: Exchange): Promise<Sent> {
    try {
      return await this.run(exchange);
    } catch (thrown) {
      const error = this.classify(thrown);
      const hop = this.hop;
      if (hop) this.emit(hop, { type: 'error', error: error.kind, ms: elapsed(hop.started) });
      return { ok: false, error };
    }
  }

  private async run(exchange: Exchange): Promise<Sent> {
    this.hop = undefined;
    const body = exchange.message === undefined ? undefined : JSON.stringify(exchange.message);
    let callerHeaders: { [name: string]: string } = {};
    let sameOrigin = true;
    let url: URL | undefined;

    for (let index = 0; ; index++) {
      this.seq += 1;
      const hop: Hop = { exchange, seq: this.seq, index, url: url?.href ?? this.options.url, started: performance.now() };
      this.hop = hop;
      this.emit(hop, { type: 'request' });

      this.signal.throwIfAborted();
      if (url === undefined) {
        url = parseUrl(this.options.url);
        requireHttp(url);
        callerHeaders = await this.callerHeaders();
      } else {
        // A redirect can point anywhere; `fetch` would follow some of these.
        requireHttp(url);
      }
      await this.approve(url);

      // Once a redirect leaves the origin, what identifies the caller stays behind for good.
      const headers: { [name: string]: string } = sameOrigin ? { ...callerHeaders, ...exchange.headers } : { ...exchange.headers };
      if (!sameOrigin) delete headers[HEADER.SESSION_ID];
      headers.accept = 'application/json, text/event-stream';
      if (body !== undefined) headers['content-type'] = 'application/json';

      // Each request gets a controller of its own, to stop reading its answer and close its
      // connection without ending the call.
      const hangUp = new AbortController();
      const signal = AbortSignal.any([this.signal, hangUp.signal]);
      const init: RequestInit = { method: exchange.httpMethod, headers, signal, redirect: 'manual' };
      if (body !== undefined) init.body = body;
      // Guarded like everything else that is awaited: the time limit must hold even with a
      // `fetch` that pays no attention to the signal it is given.
      const response = await this.guard((this.options.fetch ?? fetch)(url.href, init));

      if (response.type === 'opaqueredirect') {
        throw new Stop({ kind: 'network', message: 'This runtime hides redirects, so they cannot be checked and followed' });
      }

      const location = response.headers.get('location');
      if (!REDIRECT_STATUSES.has(response.status) || location === null) {
        return await this.read(hop, response, hangUp);
      }

      void response.body?.cancel().catch(() => {});
      this.emit(hop, { type: 'response', status: response.status, ms: elapsed(hop.started), bytes: 0 });

      const refused = (message: string): Sent => ({ ok: false, error: { kind: 'http', message, status: response.status } });
      // Any other redirect would have the request repeated as a GET, which is not MCP.
      if (response.status !== 307 && response.status !== 308) {
        return refused(`HTTP ${response.status} redirect, which does not keep the request method: ${url.href}`);
      }
      if (index === MAX_REDIRECTS) return refused(`More than ${MAX_REDIRECTS} redirects`);

      let next: URL;
      try {
        next = new URL(location, url);
      } catch {
        return refused(`Invalid redirect location: ${location}`);
      }
      if (next.origin !== url.origin) sameOrigin = false;
      url = next;
    }
  }

  /** What the caller's `headers` function gives, lower-cased and without what it may not set. */
  private async callerHeaders(): Promise<{ [name: string]: string }> {
    const provide = this.options.headers;
    if (!provide) return {};

    const failed = (why: string): Stop => new Stop({ kind: 'headers_failed', message: `The headers function ${why}` });

    let given: unknown;
    try {
      given = await this.guard(Promise.resolve().then(provide));
    } catch (thrown) {
      if (this.signal.aborted) throw thrown;
      throw failed(`failed: ${describeError(thrown)}`);
    }
    if (!isRecord(given)) throw failed('did not return an object');

    const headers: { [name: string]: string } = {};
    for (const [name, value] of Object.entries(given)) {
      const lower = name.toLowerCase();
      if (lower === 'accept' || lower === 'content-type' || lower === 'content-length' || lower.startsWith('mcp-')) continue;
      if (typeof value !== 'string') throw failed(`returned a "${name}" that is not a string`);
      headers[lower] = value;
    }

    // The names only: a value can be a secret.
    try {
      new Headers(headers);
    } catch {
      throw failed(`returned headers HTTP cannot carry: ${Object.keys(headers).join(', ')}`);
    }
    return headers;
  }

  /** Fails closed: an approver that throws has not approved anything. */
  private async approve(url: URL): Promise<void> {
    const approveUrl = this.options.approveUrl;
    if (!approveUrl) return;

    let approved: boolean;
    try {
      // A copy: the approver gets nothing it could change under this call.
      approved = await this.guard(Promise.resolve().then(() => approveUrl(new URL(url.href))));
    } catch (thrown) {
      if (this.signal.aborted) throw thrown;
      throw new Stop({ kind: 'url_not_approved', message: `Destination check failed for ${url.href}: ${describeError(thrown)}` });
    }
    if (approved !== true) throw new Stop({ kind: 'url_not_approved', message: `Destination not approved: ${url.href}` });
  }

  /** Lets the time limit and the caller's signal cut short work that does not take a signal. */
  private guard<T>(work: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => reject(this.signal.reason);
      if (this.signal.aborted) return onAbort();
      this.signal.addEventListener('abort', onAbort, { once: true });
      work.then(resolve, reject).finally(() => this.signal.removeEventListener('abort', onAbort));
    });
  }

  /** Which signal fired says what happened; the error text differs in every runtime. */
  private classify(thrown: unknown): ClientError {
    if (thrown instanceof Stop) return thrown.error;
    if (thrown instanceof BodyTooLarge) return { kind: 'too_large', message: thrown.message, limit: thrown.limit };
    if (this.request.signal?.aborted) return { kind: 'aborted', message: 'The call was cancelled' };
    if (this.timeout.aborted) return { kind: 'timeout', message: `No complete response after ${this.timeoutMs} ms` };
    return { kind: 'network', message: describeError(thrown) };
  }

  // ----------------------------------------------------------------- reading --

  /** Reads the answer that is not a redirect, in two steps: get it, then judge it. */
  private async read(hop: Hop, response: Response, hangUp: AbortController): Promise<Sent> {
    const { status, headers } = response;
    const unguarded = capped(response, this.maxBytes, hangUp);
    const body: CappedBody = {
      get bytes() {
        return unguarded.bytes;
      },
      cancel: unguarded.cancel,
      next: () => this.guard(unguarded.next()),
    };
    const answered = (bytes: number): void => this.emit(hop, { type: 'response', status, ms: elapsed(hop.started), bytes });

    if (status === 401 || status === 403) {
      body.cancel();
      answered(0);
      return { ok: false, error: unauthorizedError(status, headers.get('www-authenticate')) };
    }

    // Nothing to wait for: a notification and a DELETE are not answered with a message.
    const request = hop.exchange.message;
    if (request === undefined || !('id' in request)) {
      body.cancel();
      answered(0);
      return { ok: true, status, headers };
    }

    const ok = status >= 200 && status < 300;
    const read =
      ok && isEventStream(headers.get('content-type')) ? { response: await readStream(body, request), text: '' } : await readJson(body, request);
    answered(body.bytes);

    return judge(response, ok, read.response, read.text);
  }

  // ------------------------------------------------------------------ events --

  /** A listener that throws must not break the call it is watching. */
  private emit(hop: Hop, what: EventDetails): void {
    const { exchange } = hop;
    const event = {
      traceId: this.traceId,
      callId: this.callId,
      seq: hop.seq,
      httpMethod: exchange.httpMethod,
      ...(exchange.message === undefined ? {} : { method: exchange.message.method }),
      ...(exchange.tool === undefined ? {} : { tool: exchange.tool }),
      url: hop.url,
      hop: hop.index,
      ...what,
    };

    try {
      this.options.onEvent?.(event);
    } catch {
      // Ignored on purpose.
    }
  }
}

/** What tells one kind of event from another; the rest is the same for a whole hop. */
type EventDetails =
  | Pick<Extract<ClientEvent, { type: 'request' }>, 'type'>
  | Pick<Extract<ClientEvent, { type: 'response' }>, 'type' | 'status' | 'ms' | 'bytes'>
  | Pick<Extract<ClientEvent, { type: 'error' }>, 'type' | 'error' | 'ms'>;

/**
 * Turns what a request was answered with into its outcome.
 *
 * - A JSON-RPC response is the answer, whatever the status; except a result under a failed
 *   status, which no server that speaks the protocol sends.
 * - Without one, a successful status is a server that does not speak the protocol, and a
 *   failed status is plain HTTP failing, reported with the start of what it said.
 */
function judge(response: Response, ok: boolean, answer: JsonRpcResponse | undefined, text: string): Sent {
  const { status, headers } = response;

  if (answer !== undefined && 'error' in answer) return { ok: false, error: rpcError(answer.error, status) };
  if (answer !== undefined && ok) return { ok: true, status, headers, result: answer.result };
  if (ok) {
    return { ok: false, error: { kind: 'protocol', message: 'The server did not answer the request with a JSON-RPC response' } };
  }

  const quoted = text.length > ERROR_BODY_MAX_CHARS ? `${text.slice(0, ERROR_BODY_MAX_CHARS)}…` : text;
  const message = [`HTTP ${status}`, response.statusText, quoted.trim()].filter((part) => part !== '').join(' ');
  return { ok: false, error: { kind: 'http', message, status } };
}

function positive(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined;
}

function elapsed(since: number): number {
  return Math.round(performance.now() - since);
}

function parseUrl(text: string): URL {
  try {
    return new URL(text);
  } catch {
    throw new Stop({ kind: 'url_not_approved', message: `Invalid URL: ${text}` });
  }
}

function requireHttp(url: URL): void {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Stop({ kind: 'url_not_approved', message: `Unsupported URL scheme: ${url.href}` });
  }
}

/** Node puts the useful part (`ECONNREFUSED`) in `cause`. */
function describeError(thrown: unknown): string {
  if (!(thrown instanceof Error)) return String(thrown);
  return thrown.cause instanceof Error ? `${thrown.message}: ${thrown.cause.message}` : thrown.message;
}
