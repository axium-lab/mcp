import type { ProtocolVersion } from '../../protocol/versions.js';
import type { ClientCapabilities, ServerCapabilities } from '../../types/capabilities.js';
import type { Implementation } from '../../types/implementation.js';
import type { JsonObject } from '../../types/json.js';
import type { CallToolResult, InputRequiredResult, InputResponses } from '../../types/results.js';
import type { Tool } from '../../types/tool.js';
import type { ClientResult } from './errors.js';
import type { ClientRequestOptions } from './options.js';

/**
 * What `createClient` returns. It is configuration and nothing else: it holds no connection
 * and remembers nothing between calls, so it can be created once or on every request.
 */
export interface McpClient {
  /** Asks the server who it is and what it offers. The natural connection test. */
  discover(options?: DiscoverOptions): Promise<ClientResult<ServerDescription>>;
  /** Every tool the server lists, across all its pages. */
  listTools(options?: ListToolsOptions): Promise<ClientResult<ToolList>>;
  /**
   * Runs a tool. A tool that ran and failed is still `ok: true`, with `isError` set in the
   * value; `ok: false` means the server could not be talked to.
   */
  callTool(name: string, args?: JsonObject, options?: CallToolOptions): Promise<ClientResult<CallToolResult | InputRequiredResult>>;
}

/** What `discover` learns about a server. */
export interface ServerDescription {
  /**
   * The newest protocol version the server and this package both speak. Keep it and pass it
   * to `createClient` as `protocolVersion`.
   */
  protocolVersion: ProtocolVersion;
  /** Every version the server says it speaks, as it said it. Some may be unknown to this package. */
  supportedVersions: string[];
  capabilities: ServerCapabilities;
  /** Absent when the server does not introduce itself. */
  serverInfo?: Implementation;
  /** How the server says it should be used. Written for a model. */
  instructions?: string;
}

export interface DiscoverOptions extends ClientRequestOptions {
  /**
   * For a server of 2025 only. `false` leaves out the `notifications/initialized` that ends
   * the handshake: the protocol asks for it, but `discover` asks the server nothing after it.
   * Default true.
   */
  sendInitialized?: boolean;
  /**
   * For a server of 2025 only. `false` leaves the session, if the server opened one, for
   * the server to expire, instead of closing it with a `DELETE`. Default true.
   */
  closeSession?: boolean;
}

export interface ListToolsOptions extends ClientRequestOptions {
  /** A server that keeps handing out pages past this many is taken for broken. Default 20. */
  maxPages?: number;
  /**
   * For a server of 2025 only. `false` leaves out the `notifications/initialized` that ends
   * the handshake. The protocol asks for it, and a server may refuse the request that
   * follows without it. Default true.
   */
  sendInitialized?: boolean;
  /**
   * For a server of 2025 only. `false` leaves the session, if the server opened one, for
   * the server to expire, instead of closing it with a `DELETE`. Default true.
   */
  closeSession?: boolean;
}

/** What `listTools` returns. */
export interface ToolList {
  /** The tools that are well formed, in the order the server listed them. */
  tools: Tool[];
  /** One for each tool left out. The list itself is complete: a page that fails, fails the call. */
  warnings: ToolWarning[];
  /** For how long the server says this list can be reused, in milliseconds. Absent if it does not say. */
  ttlMs?: number;
  /** `public`: the same for everyone. `private`: only for the credentials it was fetched with. */
  cacheScope?: 'public' | 'private';
}

/** A tool the server listed and the client left out. */
export interface ToolWarning {
  /** The tool's name, when it had one that could be read. */
  tool?: string;
  /** Why it was left out. For logs. */
  message: string;
}

export interface CallToolOptions extends ClientRequestOptions {
  /**
   * What whoever is behind this call can do, such as answer a question. A server only asks
   * for input when this says it can be given. Default: nothing.
   */
  capabilities?: ClientCapabilities;
  /**
   * The answers to the `inputRequests` of an earlier `InputRequiredResult`, under the same keys.
   * It takes `undefined`, as `requestState` does, so that what a `call_tool` message of the
   * server carries can be passed on as it is.
   */
  inputResponses?: InputResponses | undefined;
  /** The `requestState` of that earlier result, exactly as received. */
  requestState?: string | undefined;
  /**
   * The tool being called, as `listTools` returned it. Needed only when the tool marks
   * parameters with `x-mcp-header`: the client has to repeat those in HTTP headers, and it
   * keeps no copy of the tool to look them up in.
   */
  tool?: Pick<Tool, 'inputSchema'>;
  /**
   * For a server of 2025 only. `false` leaves out the `notifications/initialized` that ends
   * the handshake. The protocol asks for it, and a server may refuse the request that
   * follows without it. Default true.
   */
  sendInitialized?: boolean;
  /**
   * For a server of 2025 only. `false` leaves the session, if the server opened one, for
   * the server to expire, instead of closing it with a `DELETE`. Default true.
   */
  closeSession?: boolean;
}
