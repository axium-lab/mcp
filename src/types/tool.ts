import type { Icon } from './implementation.js';
import type { JsonObject } from './json.js';

/**
 * What a server says about how a tool behaves. These are hints, not guarantees: do not
 * base a security decision on them unless you trust the server.
 */
export interface ToolAnnotations {
  title?: string;
  /** The tool does not change anything. Default: false. */
  readOnlyHint?: boolean;
  /** The tool may delete or overwrite. Default: true. */
  destructiveHint?: boolean;
  /** Calling it again with the same arguments changes nothing more. Default: false. */
  idempotentHint?: boolean;
  /** The tool reaches outside the server's own data. Default: true. */
  openWorldHint?: boolean;
}

/** A tool as a server lists it. */
export interface Tool {
  name: string;
  /** Display name; `annotations.title`, then `name`, are the fallbacks. */
  title?: string;
  description?: string;
  /** JSON Schema of the arguments. Always an object schema. */
  inputSchema: { type: 'object'; [key: string]: unknown };
  /** JSON Schema of `structuredContent` in the result. */
  outputSchema?: JsonObject;
  annotations?: ToolAnnotations;
  icons?: Icon[];
  _meta?: JsonObject;
}
