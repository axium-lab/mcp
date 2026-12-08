/**
 * The members of `_meta` the protocol defines since 2026-07-28. The first three travel in
 * every request, the last one in results.
 */
export const META = {
  PROTOCOL_VERSION: 'io.modelcontextprotocol/protocolVersion',
  CLIENT_CAPABILITIES: 'io.modelcontextprotocol/clientCapabilities',
  CLIENT_INFO: 'io.modelcontextprotocol/clientInfo',
  SERVER_INFO: 'io.modelcontextprotocol/serverInfo',
} as const;
