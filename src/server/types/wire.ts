import type { JsonObject } from '../../types/json.js';

/**
 * An HTTP request as the server reads it. Plain data, so that it can be filled from Express,
 * from a standard `Request` or from a serverless event alike.
 */
export interface WireRequest {
  /** The HTTP method. Any case. */
  method: string;
  /**
   * The request headers. Names in any case. The shape is the one Node hands over, where a
   * repeated header arrives as an array.
   */
  headers: { [name: string]: string | string[] | undefined };
  /** The body, already read and parsed as JSON. */
  body: unknown;
}

/** An HTTP response for the consumer to send exactly as it is. */
export interface WireResponse {
  status: number;
  /** Names in lower case. */
  headers: { [name: string]: string };
  /** A JSON-RPC response, to send as JSON. Absent when the response has no body. */
  body?: JsonObject;
}
