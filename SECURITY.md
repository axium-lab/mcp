# Security policy

## Reporting a vulnerability

**Do not open a public issue.** Report it privately through GitHub:
[Report a vulnerability](https://github.com/axium-lab/mcp/security/advisories/new).

Please include the affected version, a description of the problem and, if you can,
the steps or code to reproduce it. We will acknowledge the report, keep you
informed while we work on a fix, and credit you in the advisory unless you would
rather stay anonymous.

## Supported versions

Only the latest released minor version receives security fixes.

| Version | Supported |
|---|---|
| 0.1.x | yes |

## Scope

The client sends its caller's credentials to remote MCP servers, and the server
side parses requests from untrusted MCP clients, so the areas we care most about
are:

- credentials leaking into errors, events or anything else the package returns;
- credentials being sent to an origin other than the configured one, for example
  after a redirect;
- requests reaching a URL the caller's `approveUrl` did not approve;
- a remote server making the client use unbounded memory or time;
- a malformed request making the server side throw, or accept what the protocol
  says it must reject.

Vulnerabilities in a remote MCP server itself are out of scope; report those to
whoever runs it.
