import type { JsonObject } from './json.js';

/** What a client can do. Sent with every request; a server must not ask for anything else. */
export interface ClientCapabilities {
  /** The client can ask its user a question on the server's behalf. */
  elicitation?: { form?: JsonObject; url?: JsonObject };
  /** Keyed by extension name, such as `io.modelcontextprotocol/tasks`. */
  extensions?: { [name: string]: JsonObject };
  experimental?: { [name: string]: JsonObject };
  /** @deprecated since 2026-07-28. */
  roots?: { listChanged?: boolean };
  /** @deprecated since 2026-07-28. */
  sampling?: { context?: JsonObject; tools?: JsonObject };
}

/** What a server offers. */
export interface ServerCapabilities {
  tools?: { listChanged?: boolean };
  prompts?: { listChanged?: boolean };
  resources?: { subscribe?: boolean; listChanged?: boolean };
  completions?: JsonObject;
  /** Keyed by extension name, such as `io.modelcontextprotocol/tasks`. */
  extensions?: { [name: string]: JsonObject };
  experimental?: { [name: string]: JsonObject };
  /** @deprecated since 2026-07-28. */
  logging?: JsonObject;
}
