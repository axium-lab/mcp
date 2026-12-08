import type { ProtocolVersion } from '../../protocol/versions.js';
import type { Implementation } from '../../types/implementation.js';
import type { ClientEvent } from './events.js';

/** What `createClient` takes. Only `url` is required. */
export interface McpClientOptions {
  /** The server's MCP endpoint. `http:` or `https:`. */
  url: string;
  /**
   * The protocol version the server speaks, as `discover()` reported it. Without it the
   * client finds out again on every call, which costs a request.
   */
  protocolVersion?: ProtocolVersion;
  /**
   * Extra headers for every request, usually `authorization`. Called before each request,
   * so a renewed token is picked up without creating another client. It cannot replace the
   * headers the protocol sets, and what it returns is not sent to another origin.
   */
  headers?: () => { [name: string]: string } | Promise<{ [name: string]: string }>;
  /** The name and version the client introduces itself with. */
  clientInfo?: Implementation;
  /** For one call to a client method, every request of it included. Default 30 s. */
  timeoutMs?: number;
  /** For one response, counted after decompression. Default 10 MiB. */
  maxResponseBytes?: number;
  /** Called before connecting to the URL and to every redirect. `false` or a throw stops the call. */
  approveUrl?: (url: URL) => boolean | Promise<boolean>;
  /** Replaces the platform `fetch`. */
  fetch?: typeof fetch;
  /** Told about every HTTP request, for logs and traces. What it throws is ignored. */
  onEvent?: (event: ClientEvent) => void;
  /** Stamped on every event. For logs only: it is not sent to the server. Default: a random UUID. */
  traceId?: string;
}

/** What every client method takes as its last argument. */
export interface ClientRequestOptions {
  /** Cancels the call. */
  signal?: AbortSignal;
  /** Replaces the client's `timeoutMs` for this call. */
  timeoutMs?: number;
}
