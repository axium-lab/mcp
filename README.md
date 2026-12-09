# @axium-lab/mcp

[![npm](https://img.shields.io/npm/v/@axium-lab/mcp)](https://www.npmjs.com/package/@axium-lab/mcp)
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
    <li><a href="#installation"> ➤ Installation</a></li>
    <li><a href="#entry-points"> ➤ Entry Points</a></li>
    <li><a href="#protocol-versions"> ➤ Protocol Versions</a></li>
    <li><a href="#client"> ➤ Client</a></li>
    <li><a href="#server"> ➤ Server</a></li>
    <li><a href="#gateway"> ➤ A Gateway: Both Halves Together</a></li>
    <li><a href="#types"> ➤ Types</a></li>
    <li><a href="#roadmap"> ➤ Roadmap</a></li>
    <li><a href="#development"> ➤ Development</a></li>
    <li><a href="#releasing"> ➤ Releasing</a></li>
    <li><a href="#license"> ➤ License</a></li>
  </ol>
</details>

![-----------------------------------------------------](.github/assets/rainbow.png)

<!-- ABOUT THE PROJECT -->
<h2 id="about-the-project"> :pencil: About The Project</h2>

<p align="justify">
  Built for gateways and anything else that sits between MCP clients and MCP servers. Neither side
  keeps anything between requests, so it runs the same on one long-lived process, on many instances
  or on serverless.
</p>

<p align="justify">
  Isomorphic (Node, Bun, Deno, edge, browser) with no runtime dependencies.
</p>

```
MCP client (Claude…) ──▶ ./server ──▶ YOUR CODE ──▶ ./client ──▶ MCP server (Salesforce…)
```

<p align="justify">
  It is a library, not a framework: it opens no port, registers no handlers and knows nothing about
  authentication, permissions or which tools you expose. It reads and writes MCP; what happens in
  between is yours.
</p>

![-----------------------------------------------------](.github/assets/rainbow.png)

<!-- INSTALLATION -->
<h2 id="installation"> :inbox_tray: Installation</h2>

Available on [npm](https://www.npmjs.com/package/@axium-lab/mcp):

```bash
npm i @axium-lab/mcp
```

Node 22 or later. It has no dependencies to install with it.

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

Both halves speak all four. `2026-07-28` has no handshake and no session: every request stands
alone. The three `2025` versions start with an `initialize` handshake, which this package does on
its own on the client side and answers without opening a session on the server side.

Only tools are covered. Prompts, resources, server-to-client notifications and the `stdio`
transport are not.

![-----------------------------------------------------](.github/assets/rainbow.png)

<!-- CLIENT -->
<h2 id="client"> :telephone_receiver: Client</h2>

```ts
import { createClient, toCallToolResult } from '@axium-lab/mcp/client';

const client = createClient({
  url: 'https://mcp.example.com/mcp',
  headers: () => ({ authorization: `Bearer ${token}` }),
});

const server = await client.discover();
const tools = await client.listTools();
const called = await client.callTool('create_issue', { summary: 'Printer on fire' });
```

`createClient` is configuration and nothing else: it holds no connection and remembers nothing
between calls, so it can be created once or on every request.

### Methods

| Method | Resolves to | What it does |
|---|---|---|
| `discover(options?)` | `ServerDescription` | Who the server is, what it offers and which version to talk to it in |
| `listTools(options?)` | `ToolList` | Every tool, across all the server's pages |
| `callTool(name, args?, options?)` | `CallToolResult \| InputRequiredResult` | Runs a tool |

Every method resolves to a `ClientResult` and never throws for a failure it can expect:

```ts
if (called.ok) {
  called.value;      // the result
} else {
  called.error.kind; // 'timeout', 'unauthorized', 'rpc'…
}
called.timing.ms;
```

A tool that ran and failed is still `ok: true`, with `isError` set in the value. `ok: false` means
the server could not be talked to.

`listTools` leaves out any tool that is malformed and reports it in `warnings`; a page that fails,
fails the whole call. It also returns the server's `ttlMs` and `cacheScope` when it gives them.

### Options

| Option | Default | What it is |
|---|---|---|
| `url` | required | The server's MCP endpoint, `http:` or `https:` |
| `protocolVersion` | found out on every call | The version the server speaks, as `discover()` reported it |
| `headers` | none | A function called before each request, usually for `authorization` |
| `clientInfo` | none | The name and version the client introduces itself with |
| `timeoutMs` | 30 s | For one call to a method, every request of it included |
| `maxResponseBytes` | 10 MiB | For one response, counted after decompression |
| `approveUrl` | none | Called before connecting to the URL and to every redirect |
| `fetch` | the platform's | Replaces `fetch` |
| `onEvent` | none | Told about every HTTP request, for logs and traces |
| `traceId` | a random UUID | Stamped on every event; not sent to the server |

Every method also takes `signal` and `timeoutMs` for that call. `listTools` takes `maxPages`
(default 20). `callTool` takes `capabilities`, `inputResponses`, `requestState` and `tool`.

Each of the three also takes two options that only count against a `2025` server and default to
`true`:

| Option | Set to `false` | Works with |
|---|---|---|
| `sendInitialized` | Leaves out the `notifications/initialized` that ends the handshake | `discover`: any server. `listTools` and `callTool`: only a server that does not insist on it |
| `closeSession` | Leaves the session, if the server opened one, for the server to expire, instead of closing it with a `DELETE` | Any server |

The protocol asks for both, so leaving them out is the caller's call. A server that refuses a
request for arriving before `notifications/initialized` fails that call with the server's error;
the client does not try again. With both set to `false`, `discover` is one request and the other
two are `initialize` and the request itself.

### Finding out the version

Store `protocolVersion` from `discover()` and pass it to `createClient`. Without it the client
tries `2026-07-28` first and falls back to the `2025` handshake only when the server shows it did
not understand the request, never when the tool may already have run. That works, and costs a
request on every call.

### When the server needs input

Since `2026-07-28` a server can stop a call to ask the user something. The client carries the
question out and the answer back; it does not answer it:

```ts
const capabilities = { elicitation: {} };
const first = await client.callTool('delete_file', { path }, { capabilities });

if (first.ok && first.value.resultType === 'input_required') {
  const { inputRequests, requestState } = first.value;
  const inputResponses = await askTheUser(inputRequests);

  await client.callTool('delete_file', { path }, { capabilities, inputResponses, requestState });
}
```

A server only asks when `capabilities` says the answer can be given. Against a `2025` server
nothing is declared, so it never asks.

### Errors

| `error.kind` | What happened | Also carries |
|---|---|---|
| `timeout` | No complete answer within `timeoutMs` | |
| `network` | The server could not be reached, or the connection broke | |
| `aborted` | The caller's `signal` cancelled the call | |
| `url_not_approved` | `approveUrl` refused the URL or a redirect | |
| `headers_failed` | The `headers` function threw or returned something else | |
| `too_large` | The answer is bigger than `maxResponseBytes` | `limit` |
| `unauthorized` | The server answered 401 or 403 | `status`, `resourceMetadata`, `scope`, `challenge` |
| `http` | Any other HTTP status that is not an MCP answer | `status` |
| `protocol` | The server answered something that is not valid MCP | |
| `version_unsupported` | The server does not speak the version it was asked in | `supported` |
| `rpc` | The server answered with an error of its own | `code`, `status`, `data` |

`error.message` is for logs: it can name hosts and quote the server. To hand a model something
whatever happened, use `toCallToolResult`:

```ts
return toCallToolResult(await client.callTool(name, args));
```

A call that worked gives its value back untouched. One that did not becomes a `CallToolResult`
with `isError` and a fixed sentence per kind of failure. Only `rpc` quotes the server's own
message, cut to 2,000 characters, because the model needs it to correct itself.

### What it protects against

| The risk | What the client does |
|---|---|
| A redirect sends the request to an internal address | Redirects are followed by hand, 307 and 308 only, at most 5; `approveUrl` sees every hop |
| Your credentials follow a redirect to another site | Your headers and the session are dropped for good once the origin changes |
| A huge or endless answer, or a zip bomb | Byte cap counted after decompression; the request is aborted as soon as it crosses it |
| A server that keeps handing out pages of tools | `maxPages` |
| A tool runs twice while finding out the version | The fallback only happens when the server certainly ran nothing |
| The model reads internal hostnames in an error | `toCallToolResult` gives it a fixed sentence |

### Events

`onEvent` receives one `request` event before each HTTP request and a `response` or an `error`
after it, with `traceId`, `callId`, `seq`, the MCP `method`, the `tool`, the `url`, the status, the
bytes and the milliseconds. Events never carry header values or bodies.

![-----------------------------------------------------](.github/assets/rainbow.png)

<!-- SERVER -->
<h2 id="server"> :satellite_antenna: Server</h2>

```ts
import { createServer } from '@axium-lab/mcp/server';

// Once. Configuration only.
const mcp = createServer({ allowOrigin: (origin) => allowed.has(origin) });

// On every request, after your own authentication. Here with Express:
app.all('/mcp', async (req, res) => {
  const msg = mcp.parse({ method: req.method, headers: req.headers, body: req.body });

  const response = await answer(msg);
  res.status(response.status).set(response.headers);
  return response.body === undefined ? res.end() : res.json(response.body);
});

async function answer(msg) {
  switch (msg.kind) {
    case 'response':   return msg.response; // nothing for you to decide
    case 'discover':   return msg.respond({ serverInfo: { name: 'acme', version: '1.0.0' } });
    case 'list_tools': return msg.respond({ tools: await loadTools() });
    case 'call_tool':  return msg.respond(await run(msg.name, msg.arguments));
  }
}
```

`parse` takes plain data (the HTTP method, the headers and the body **already parsed as JSON**) and
returns a message. It never throws and never waits. `msg.respond(…)` and `msg.error(…)` return the
HTTP response to send, in the format of the version the client speaks.

### Messages

| `msg.kind` | The client wants | It carries | `respond` takes |
|---|---|---|---|
| `response` | something the server answers alone | `response` | |
| `discover` | to know who the server is | | `{ serverInfo, instructions?, ttlMs?, cacheScope? }` |
| `list_tools` | the tools, or one more page | `cursor?` | `{ tools, nextCursor?, ttlMs?, cacheScope? }` |
| `call_tool` | to run a tool | `name`, `arguments`, `inputResponses?`, `requestState?` | a `CallToolResult` or an `InputRequiredResult` |

Every message but `response` also carries `protocolVersion`, the client's `capabilities`, its
`clientInfo` when it introduces itself, and `error({ code, message, data? })`:

```ts
if (!tool) return msg.error({ code: -32602, message: `Unknown tool: ${msg.name}` });
```

A tool that ran and failed is a result too: `respond({ content, isError: true })`. `error` is for a
call that could not be made.

`ttlMs` and `cacheScope` say for how long, and for whom, the client may reuse the answer. They
default to `0` and `'private'`: do not reuse it, do not share it.

### What it answers on its own

All of this arrives as `kind: 'response'`, ready to send:

| The request | The answer |
|---|---|
| An `Origin` that `allowOrigin` does not accept | 403 |
| GET, DELETE or anything that is not POST | 405 |
| A body that is not one JSON-RPC message, or a batch | 400 |
| A notification | 202 |
| A protocol version it does not speak | 400, naming the ones it does |
| Headers that disagree with the body, or a required one missing (`2026-07-28`) | 400 |
| `_meta` without the version or the client capabilities (`2026-07-28`) | 400 |
| Parameters of the wrong type | an invalid-params error |
| A method that is not about tools | a method-not-found error |
| `ping` (`2025`) | an empty result |

### Options

| Option | Default | What it is |
|---|---|---|
| `allowOrigin` | no origin is allowed | Says whether a browser page from this origin may talk to the server |
| `protocolVersions` | all four | The protocol versions to speak |

A request without an `Origin` header does not come from a browser page and is let through. One
with an `Origin` is refused unless `allowOrigin` returns `true` for it.

### Clients of 2025

Both kinds of client are served on the same endpoint. Since nothing is remembered, each request is
told apart by how it opens: one whose header names `2026-07-28`, or whose body carries a version in
`_meta`, is a `2026-07-28` request; anything else, `initialize` included, comes from a `2025`
client.

- **The handshake arrives as a `discover` message.** `initialize` asks what `server/discover`
  asks, so your code answers both the same way. No session is opened.
- **`capabilities` is empty on `list_tools` and `call_tool`.** The client declared them in a
  handshake nobody remembers. So there is no asking for input: an `InputRequiredResult` given to
  `respond` becomes an error.
- **A result is sent as it is.** Content the client's version does not know, such as a
  `resource_link` in `2025-03-26`, is not removed or converted.
- **A request is not checked for having been greeted first.**

### What is left to you

- **Authentication.** Check the credentials before calling `parse`.
- **Reading the body.** `parse` takes it parsed; a body that is not JSON is yours to refuse.
- **Which tools exist.** The server does not know them: an unknown tool is `msg.error(…)`.
- **The arguments.** They are not checked against the tool's `inputSchema`.
- **`Mcp-Param-*` headers.** Checking them against the body needs the tool's schema, which `parse`
  does not have.

![-----------------------------------------------------](.github/assets/rainbow.png)

<!-- GATEWAY -->
<h2 id="gateway"> :twisted_rightwards_arrows: A Gateway: Both Halves Together</h2>

What the client returns fits what the server takes, so passing a call on is a few lines:

```ts
const upstream = createClient({ url, protocolVersion, headers });

switch (msg.kind) {
  case 'response':
    return msg.response;

  case 'discover':
    return msg.respond({ serverInfo: { name: 'my-gateway', version: '1.0.0' } });

  case 'list_tools': {
    const listed = await upstream.listTools();
    return listed.ok ? msg.respond(listed.value) : msg.error({ code: -32603, message: 'Upstream failed' });
  }

  case 'call_tool': {
    const called = await upstream.callTool(msg.name, msg.arguments, {
      capabilities: msg.capabilities,
      inputResponses: msg.inputResponses,
      requestState: msg.requestState,
    });
    if (!called.ok && called.error.kind === 'rpc') return msg.error(called.error);
    return msg.respond(toCallToolResult(called));
  }
}
```

- **The versions on each side are independent.** A `2025-03-26` client can be served from a
  `2026-07-28` upstream, and the other way round.
- **Passing `msg.capabilities` on** is what lets the upstream ask the user for input only when the
  client at the other end can answer.
- **An `rpc` error is passed on with its code**; `msg.error` copies `code`, `message` and `data`
  and nothing else. Any other failure becomes a tool result with a fixed sentence.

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

<!-- ROADMAP -->
<h2 id="roadmap"> :world_map: Roadmap</h2>

**Fewer requests per call to a `2025` server.**

The client keeps nothing between calls. Protocol versions before `2026-07-28` start with an
`initialize` handshake, so today every call to one of those servers is a whole conversation:

| The server | Requests per call today |
|---|---|
| speaks `2026-07-28` | 1 |
| speaks a `2025` version and opens no session | 3: `initialize`, `notifications/initialized`, the call |
| speaks a `2025` version and opens a session | 4: the same, plus a `DELETE` to close it |

The plan is to send the call first and greet only when the server asks for it:

- A `2025` server that opens no session cannot tell whether it was greeted, and answers the call
  on its own. That makes it **1 request**.
- A server that does use sessions refuses the call, and the client falls back to the handshake.
- `discover()` will report whether the server opens a session, so the caller can store it next to
  `protocolVersion` and the client can skip the attempt that would be refused.

The server half already answers a `2025` call that was not greeted first.

This steps outside the `2025` specifications, which say a client must initialize first, so it will
be documented as a deliberate trade-off when it lands.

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
