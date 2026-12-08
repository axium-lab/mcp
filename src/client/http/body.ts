import { type JsonRpcRequest, type JsonRpcResponse, readMessage } from '../../protocol/jsonrpc.js';
import { SseParser } from '../../protocol/sse.js';

// Reading what a server answered: within a size limit, and as one JSON document or as an
// event stream. Nothing here knows about calls, redirects or events.

/** Thrown when an answer crosses the size limit. Whoever reads the body catches it. */
export class BodyTooLarge extends Error {
  readonly limit: number;

  constructor(limit: number) {
    super(`Response exceeded ${limit} bytes`);
    this.limit = limit;
  }
}

/** A response body that refuses to hand over more than a number of bytes. */
export interface CappedBody {
  /** Read so far, after decompression. */
  readonly bytes: number;
  /** The next piece, or undefined at the end. Throws `BodyTooLarge` past the limit. */
  next(): Promise<Uint8Array | undefined>;
  /** Stops reading and closes the connection. */
  cancel(): void;
}

/**
 * Reads the body as a stream and stops as soon as it crosses `max`, so a huge or endless
 * answer never costs more than that. `content-length` counts compressed bytes, so it only
 * allows an early exit.
 *
 * `hangUp` aborts the request this response belongs to. Aborting is the only way to close
 * the connection that every runtime honours: cancelling the reader alone leaves it open on
 * some.
 */
export function capped(response: Response, max: number, hangUp: AbortController): CappedBody {
  const reader = response.body?.getReader();
  let bytes = 0;

  const cancel = (): void => {
    // Not awaited: a stalled server must not hold the answer up.
    void reader?.cancel().catch(() => {});
    hangUp.abort();
  };

  return {
    get bytes() {
      return bytes;
    },
    cancel,
    async next() {
      if (!reader) return undefined;
      if (bytes === 0 && Number(response.headers.get('content-length')) > max) {
        cancel();
        throw new BodyTooLarge(max);
      }

      const { done, value } = await reader.read();
      if (done) return undefined;
      bytes += value.byteLength;
      if (bytes > max) {
        cancel();
        throw new BodyTooLarge(max);
      }
      return value;
    },
  };
}

export function isEventStream(contentType: string | null): boolean {
  return (contentType ?? '').toLowerCase().startsWith('text/event-stream');
}

/**
 * A body that is one JSON document. `response` is the answer to `request` when the body
 * holds one. `text` is the whole body either way, for an error message.
 */
export async function readJson(body: CappedBody, request: JsonRpcRequest): Promise<{ response?: JsonRpcResponse; text: string }> {
  const decoder = new TextDecoder();
  let text = '';
  for (let piece = await body.next(); piece !== undefined; piece = await body.next()) {
    text += decoder.decode(piece, { stream: true });
  }
  text += decoder.decode();

  const response = responseIn(text, request);
  return response === undefined ? { text } : { response, text };
}

/**
 * A body that is an event stream: notifications may come first, the response last. Stops
 * reading at the response and closes the stream, which is also how a request is cancelled.
 * Returns undefined when the stream ends without it.
 */
export async function readStream(body: CappedBody, request: JsonRpcRequest): Promise<JsonRpcResponse | undefined> {
  const decoder = new TextDecoder();
  const parser = new SseParser();

  for (let piece = await body.next(); piece !== undefined; piece = await body.next()) {
    for (const event of parser.feed(decoder.decode(piece, { stream: true }))) {
      if (event.event !== 'message') continue;

      const response = responseIn(event.data, request);
      if (response !== undefined) {
        body.cancel();
        return response;
      }
    }
  }
  return undefined;
}

/**
 * The JSON-RPC response to `request` that `text` holds, if that is what it is. Notifications,
 * requests and answers to other requests are not. A response without an id is: it is the
 * server failing to read ours, and there is only one request per exchange.
 */
function responseIn(text: string, request: JsonRpcRequest): JsonRpcResponse | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }

  const read = readMessage(value);
  if (!read.ok || read.kind !== 'response') return undefined;
  return read.message.id === undefined || read.message.id === request.id ? read.message : undefined;
}
