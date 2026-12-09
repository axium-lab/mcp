// `@axium-lab/mcp/client`: talks to a remote MCP server.

export { createClient } from './client.js';
export { toCallToolResult } from './to-call-tool-result.js';

export { DEFAULT_MAX_RESPONSE_BYTES, DEFAULT_TIMEOUT_MS, MAX_REDIRECTS } from './http/transport.js';
export { DEFAULT_MAX_PAGES } from './versions/common.js';
export { LATEST_PROTOCOL_VERSION, PROTOCOL_VERSIONS } from '../protocol/versions.js';

export type { ProtocolVersion } from '../protocol/versions.js';
export type {
  CallToolOptions,
  DiscoverOptions,
  ListToolsOptions,
  McpClient,
  ServerDescription,
  ToolList,
  ToolWarning,
} from './types/client.js';
export type { ClientError, ClientErrorKind, ClientResult } from './types/errors.js';
export type { ClientEvent, HttpMethod } from './types/events.js';
export type { ClientRequestOptions, McpClientOptions } from './types/options.js';
