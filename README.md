# @axium-lab/mcp

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Dependencies](https://img.shields.io/badge/dependencies-0-e5534b)](package.json)

**Stateless building blocks for both sides of the Model Context Protocol: call a remote MCP
server, and answer MCP clients.**

<!-- TABLE OF CONTENTS -->
<h2 id="table-of-contents"> :book: Table of Contents</h2>

<details open="open">
  <summary>Table of Contents</summary>
  <ol>
    <li><a href="#about-the-project"> ➤ About The Project</a></li>
    <li><a href="#entry-points"> ➤ Entry Points</a></li>
    <li><a href="#protocol-versions"> ➤ Protocol Versions</a></li>
    <li><a href="#types"> ➤ Types</a></li>
    <li><a href="#development"> ➤ Development</a></li>
    <li><a href="#releasing"> ➤ Releasing</a></li>
    <li><a href="#license"> ➤ License</a></li>
  </ol>
</details>

![-----------------------------------------------------](.github/assets/rainbow.png)

<!-- ABOUT THE PROJECT -->
<h2 id="about-the-project"> :pencil: About The Project</h2>

> **Work in progress.** Nothing is published yet. The shared types are in place; the client and the
> server are not written.

<p align="justify">
  Built for gateways and anything else that sits between MCP clients and MCP servers. Neither side
  keeps anything between requests, so it runs the same on one long-lived process, on many instances
  or on serverless.
</p>

<p align="justify">
  Isomorphic (Node, Bun, Deno, edge, browser) with no runtime dependencies.
</p>

![-----------------------------------------------------](.github/assets/rainbow.png)

<!-- ENTRY POINTS -->
<h2 id="entry-points"> :package: Entry Points</h2>

| Import | What it is |
|---|---|
| `@axium-lab/mcp` | The MCP types shared by the client and the server |
| `@axium-lab/mcp/client` | Talks to a remote MCP server over Streamable HTTP |
| `@axium-lab/mcp/server` | Parses a request from an MCP client and builds the response |

![-----------------------------------------------------](.github/assets/rainbow.png)

<!-- PROTOCOL VERSIONS -->
<h2 id="protocol-versions"> :satellite: Protocol Versions</h2>

| Version | Supported |
|---|---|
| `2026-07-28` | yes |
| `2025-11-25` | yes |
| `2025-06-18` | yes |
| `2025-03-26` | yes |
| `2024-11-05` | no: it uses the older HTTP+SSE transport |

![-----------------------------------------------------](.github/assets/rainbow.png)

<!-- TYPES -->
<h2 id="types"> :label: Types</h2>

```ts
import type { Tool, CallToolResult, InputRequiredResult } from '@axium-lab/mcp';
```

The root entry exports types only, so importing it adds no code to a bundle. Names and fields follow
the official MCP schema.

| Group | Types |
|---|---|
| Identity | `Implementation`, `Icon` |
| Tools | `Tool`, `ToolAnnotations` |
| Content | `ContentBlock`: `TextContent`, `ImageContent`, `AudioContent`, `ResourceLink`, `EmbeddedResource`. Also `TextResourceContents`, `BlobResourceContents`, `Annotations` |
| Results | `CallToolResult`, `InputRequiredResult`, `InputRequest`, `InputRequests`, `InputResponse`, `InputResponses` |
| Capabilities | `ClientCapabilities`, `ServerCapabilities` |
| Helpers | `JsonObject` |

A few things worth knowing:

- **One set of types covers every supported protocol version.** Fields that only newer versions
  have (`title`, `outputSchema`, `icons`, `structuredContent`…) are optional, so a tool listed by a
  `2025-03-26` server fits the same `Tool`.
- **`resultType` tells the two results apart.** It is `'input_required'` on an
  `InputRequiredResult`, and `'complete'` or absent on a `CallToolResult`: servers older than
  `2026-07-28` do not send it, and the protocol says a missing one means complete.
- **A plain `{ content, isError }` is a valid `CallToolResult`**, so the result of
  [`@axium-lab/http-tools`](https://github.com/axium-lab/http-tools) can be used as one unchanged.
- **Input requests and responses are carried, never read.** `InputRequest` is `{ method, params? }`
  and `InputResponse` is any JSON object: this package passes them between the two sides and does
  not answer them.
- **Deprecated capabilities are still typed** (`roots`, `sampling`, `logging`, marked
  `@deprecated`), because older clients and servers still send them.

![-----------------------------------------------------](.github/assets/rainbow.png)

<!-- DEVELOPMENT -->
<h2 id="development"> :hammer_and_wrench: Development</h2>

```bash
bun install
bun run typecheck
bun run test          # Node
bun run test:bun      # the same suite on the Bun runtime
bun run test:compat   # against other MCP implementations (may need internet)
bun run build
```

![-----------------------------------------------------](.github/assets/rainbow.png)

<!-- RELEASING -->
<h2 id="releasing"> :rocket: Releasing</h2>

1. Bump `version` in `package.json`.
2. Move the `[Unreleased]` entries in `CHANGELOG.md` to a new `## [X.Y.Z] — YYYY-MM-DD` section.
3. Commit on `main` and leave the working tree clean.
4. Check you are logged in to npm (`npm whoami`).
5. Run `./scripts/release.sh` (`--dry-run` first to see what it would do).

The script checks the tree, tag and registry, runs typecheck, both test suites and a clean build,
then tags `vX.Y.Z`, pushes, and publishes last — a tag can be deleted, a published version cannot.

![-----------------------------------------------------](.github/assets/rainbow.png)

<!-- LICENSE -->
<h2 id="license"> :scroll: License</h2>

[MIT](LICENSE) © Axium Lab
