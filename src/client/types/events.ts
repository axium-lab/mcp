import type { ClientErrorKind } from './errors.js';

/**
 * The same list as `@axium-lab/http-tools`. The client only sends POST, and DELETE to close
 * a session; the rest are here so that a new kind of request needs no change to this type.
 */
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'QUERY';

/** What every event says about the HTTP request it belongs to. */
interface EventBase {
  /** The same in every event of one client: the `traceId` it was created with. */
  traceId: string;
  /** The same in every event of one call to a client method. */
  callId: string;
  /** Numbers the HTTP requests of the call from 1, and pairs a `request` with what follows it. */
  seq: number;
  httpMethod: HttpMethod;
  /** The MCP method, as it travels. Absent when the request carries none: closing a session is a bare DELETE. */
  method?: string;
  /** Only when `method` is `tools/call`. */
  tool?: string;
  url: string;
  /** 0 for the request as made; 1, 2… for each redirect followed. */
  hop: number;
}

/**
 * One for each HTTP request the client makes, for logs and traces. A call to a client
 * method can take several: a handshake before it, a redirect in the middle.
 *
 * Events never carry header values or bodies, and nothing in them is sent to the server.
 */
export type ClientEvent =
  /** The request is about to be sent. */
  | (EventBase & { type: 'request' })
  /** The answer arrived whole. Any HTTP status counts: a 500 is still a response. */
  | (EventBase & { type: 'response'; status: number; ms: number; bytes: number })
  /** There was no whole answer. `error` is the `kind` of the `ClientError` the call ends with. */
  | (EventBase & { type: 'error'; error: ClientErrorKind; ms: number });
