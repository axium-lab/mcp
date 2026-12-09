# Changelog

All notable changes to `@axium-lab/mcp` are documented in this file.

The format is based on [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html)
with pre-1.0 conventions: minor bumps signal BREAKING changes; patch bumps are safe.

## [Unreleased]

## [0.1.4] — 2026-12-09

### Fixed

- **Client**: with no `protocolVersion` given, a server that refuses `2026-07-28` as an
  unsupported version without saying which versions it speaks is now greeted with the handshake
  of `2025`, instead of the call ending in `version_unsupported`. A server that lists its
  versions and speaks none of this client's is still not greeted.

## [0.1.3] — 2026-12-09

### Added

- **Client**: `discover`, `listTools` and `callTool` take `sendInitialized` and `closeSession`.
  Both default to `true` and only count against a `2025` server; set to `false`, they leave out
  the `notifications/initialized` and the `DELETE` of that call. New type `DiscoverOptions`.

## [0.1.1] — 2026-12-09

### Changed

- **Package description**: says what the package is for, so it reads better on npm.
- **README**: an Installation section and an npm badge, in place of the "not published yet" note.

## [0.1.0] — 2026-12-08

### Added

- **Shared types** at the package root: `Tool`, `ToolAnnotations`, `CallToolResult`,
  `InputRequiredResult`, `ContentBlock` and its variants, `Implementation`, `Icon`,
  `ClientCapabilities`, `ServerCapabilities`, `JsonObject`.
- **Protocol versions**: `2026-07-28`, `2025-11-25`, `2025-06-18` and `2025-03-26`, on both
  halves, over Streamable HTTP. Exports `PROTOCOL_VERSIONS`, `LATEST_PROTOCOL_VERSION` and
  `ProtocolVersion` from `./client` and `./server`.
- **Client** (`@axium-lab/mcp/client`): `createClient` with `discover`, `listTools` and
  `callTool`. It keeps nothing between calls. Expected failures are returned as a `ClientResult`,
  never thrown.
- **Client transport**: timeout for the whole call (default 30 s), a byte cap counted after
  decompression (default 10 MiB), cancellation, JSON and SSE responses, manual redirects (307 and
  308, max 5) checked by `approveUrl`, and caller headers that are dropped when a redirect changes
  origin. Exports `DEFAULT_TIMEOUT_MS`, `DEFAULT_MAX_RESPONSE_BYTES`, `MAX_REDIRECTS`.
- **Client errors**: `ClientError` with a `kind` (`timeout`, `network`, `aborted`,
  `url_not_approved`, `headers_failed`, `too_large`, `unauthorized`, `http`, `protocol`,
  `version_unsupported`, `rpc`). `unauthorized` carries what the server's challenge says; `rpc`
  carries the HTTP status the error came with.
- **Client events**: `onEvent` is told about every HTTP request, with no header values or bodies.
- **Tools**: `listTools` follows every page (`maxPages`, default 20, `DEFAULT_MAX_PAGES`), leaves
  out malformed tools as `warnings`, and returns `ttlMs` and `cacheScope`. `callTool` repeats
  `x-mcp-header` parameters in `Mcp-Param-*` headers when given the `tool`.
- **Input requests**: `callTool` returns an `InputRequiredResult` untouched and takes
  `capabilities`, `inputResponses` and `requestState` for the next round (`2026-07-28` only).
- **2025 servers**: each call does the `initialize` handshake by itself and closes the session if
  the server opened one.
- **Version detection**: without `protocolVersion` the client tries `2026-07-28` and falls back to
  the `2025` handshake only when the server certainly ran nothing.
- **`toCallToolResult`**: maps any outcome of `callTool` to something to hand a model: fixed
  sentences that do not leak internal addresses, and the server's own message, cut to 2,000
  characters, for `rpc` errors.
- **Server** (`@axium-lab/mcp/server`): `createServer` with `parse`, which turns plain HTTP data
  into a message (`response`, `discover`, `list_tools`, `call_tool`) and never throws. Each message
  builds its own answer with `respond` and `error`, in the format of the client's version.
- **Server checks**: `Origin` through `allowOrigin` (403), POST only (405), the JSON-RPC envelope,
  the protocol version, the `2026-07-28` headers against the body (`MCP-Protocol-Version`,
  `Mcp-Method`, `Mcp-Name`) and the required `_meta` members. Notifications get a 202.
- **Server options**: `allowOrigin` and `protocolVersions`.
- **2025 clients**: served on the same endpoint as `2026-07-28` ones. `initialize` is handed over
  as a `discover` message and answered without a session; `ping` is answered by the server.
- **Both halves fit**: a `ToolList`, a `CallToolResult`, an `InputRequiredResult` and an `rpc`
  error from the client can be given to the server's `respond` and `error` as they are.
