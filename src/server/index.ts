// `@axium-lab/mcp/server`: answers MCP clients.

export { createServer } from './server.js';

export { LATEST_PROTOCOL_VERSION, PROTOCOL_VERSIONS } from '../protocol/versions.js';

export type { ProtocolVersion } from '../protocol/versions.js';
export type {
  CacheHints,
  CallToolMessage,
  DiscoverMessage,
  DiscoverReply,
  ListToolsMessage,
  ListToolsReply,
  ResponseMessage,
  ServerError,
  ServerMessage,
} from './types/messages.js';
export type { McpServer, McpServerOptions } from './types/server.js';
export type { WireRequest, WireResponse } from './types/wire.js';
