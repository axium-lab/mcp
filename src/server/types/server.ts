import type { ProtocolVersion } from '../../protocol/versions.js';
import type { ServerMessage } from './messages.js';
import type { WireRequest } from './wire.js';

/**
 * What `createServer` returns. It is configuration and nothing else: it remembers nothing
 * between requests, so it can be created once or on every request.
 */
export interface McpServer {
  /**
   * Reads one HTTP request. It never throws and never waits: whatever the request is, the
   * message says what to do with it.
   */
  parse(request: WireRequest): ServerMessage;
}

/** What `createServer` takes. Nothing is required. */
export interface McpServerOptions {
  /**
   * Says whether a browser page from this origin may talk to the server. Called only when
   * the request has an `Origin` header. Default: none may.
   */
  allowOrigin?: (origin: string) => boolean;
  /** The protocol versions to speak. Default: all of `PROTOCOL_VERSIONS`. */
  protocolVersions?: readonly ProtocolVersion[];
}
