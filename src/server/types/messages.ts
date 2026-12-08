import type { ProtocolVersion } from '../../protocol/versions.js';
import type { ClientCapabilities } from '../../types/capabilities.js';
import type { Implementation } from '../../types/implementation.js';
import type { JsonObject } from '../../types/json.js';
import type { CallToolResult, InputRequiredResult, InputResponses } from '../../types/results.js';
import type { Tool } from '../../types/tool.js';
import type { WireResponse } from './wire.js';

/**
 * What `parse` makes of an HTTP request. `kind` says what the client wants; every kind but
 * `response` waits for the consumer to answer with `respond` or `error`.
 */
export type ServerMessage = ResponseMessage | DiscoverMessage | ListToolsMessage | CallToolMessage;

/**
 * Nothing for the consumer to decide: the server already knows the answer. A malformed
 * request, a version it does not speak, an origin it does not allow.
 */
export interface ResponseMessage {
  kind: 'response';
  response: WireResponse;
}

/** What every message that waits for an answer says about the client that sent it. */
interface RequestMessage {
  /** The version the client speaks. The answer is built for it. */
  protocolVersion: ProtocolVersion;
  /** What the client can do, such as answer a question. Empty when it declares nothing. */
  capabilities: ClientCapabilities;
  /** Absent when the client does not introduce itself. Self-reported: for logs, not for decisions. */
  clientInfo?: Implementation;
  /** Answers with an error instead: the tool does not exist, the upstream refused. */
  error(error: ServerError): WireResponse;
}

/** The client asks who the server is and what it offers. */
export interface DiscoverMessage extends RequestMessage {
  kind: 'discover';
  respond(reply: DiscoverReply): WireResponse;
}

/** The client asks for the tools, or for one more page of them. */
export interface ListToolsMessage extends RequestMessage {
  kind: 'list_tools';
  /** The `nextCursor` of the page before this one. Absent for the first page. */
  cursor?: string;
  respond(reply: ListToolsReply): WireResponse;
}

/** The client asks to run a tool. */
export interface CallToolMessage extends RequestMessage {
  kind: 'call_tool';
  /** The tool's name. Not checked against anything: the server does not know the tools. */
  name: string;
  /** Empty when the client sent none. Not checked against the tool's `inputSchema`. */
  arguments: JsonObject;
  /** The client's answers to the `inputRequests` of an earlier `InputRequiredResult`. */
  inputResponses?: InputResponses;
  /** The `requestState` of that earlier result, exactly as the client received it. */
  requestState?: string;
  /** A tool that ran and failed is a result too, with `isError`; `error` is for a call that could not be made. */
  respond(result: CallToolResult | InputRequiredResult): WireResponse;
}

/** For how long, and for whom, a client may reuse an answer. */
export interface CacheHints {
  /** In milliseconds. Default 0: do not reuse it. */
  ttlMs?: number;
  /** `public`: the same for everyone. `private`: only for the credentials it was asked with. Default `private`. */
  cacheScope?: 'public' | 'private';
}

/** The answer to `discover`. The versions and the capabilities are filled in by the server. */
export interface DiscoverReply extends CacheHints {
  /** The name and version the server introduces itself with. */
  serverInfo: Implementation;
  /** How the server should be used. Written for a model. */
  instructions?: string;
}

/** The answer to `list_tools`. */
export interface ListToolsReply extends CacheHints {
  tools: Tool[];
  /** Present when there are more tools: the client sends it back to ask for the next page. */
  nextCursor?: string;
}

/** A JSON-RPC error. An `rpc` error from `@axium-lab/mcp/client` fits as it is. */
export interface ServerError {
  code: number;
  message: string;
  data?: unknown;
}
