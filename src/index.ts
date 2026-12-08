// `@axium-lab/mcp`: the MCP types shared by the client and the server.
//
// Types only: importing this entry adds nothing to a bundle.

export type { JsonObject } from './types/json.js';

export type { Icon, Implementation } from './types/implementation.js';

export type {
  Annotations,
  AudioContent,
  BlobResourceContents,
  ContentBlock,
  EmbeddedResource,
  ImageContent,
  ResourceLink,
  TextContent,
  TextResourceContents,
} from './types/content.js';

export type { Tool, ToolAnnotations } from './types/tool.js';

export type {
  CallToolResult,
  InputRequest,
  InputRequests,
  InputRequiredResult,
  InputResponse,
  InputResponses,
} from './types/results.js';

export type { ClientCapabilities, ServerCapabilities } from './types/capabilities.js';
