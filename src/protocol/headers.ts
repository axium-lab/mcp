import type { JsonObject } from '../types/json.js';
import { type Checked, isRecord } from './validate.js';

// Since 2026-07-28 a request repeats parts of its body in HTTP headers, so that whatever
// sits in front of the server can route on them without reading the body. Header names are
// lower-case here: HTTP does not care, and it is how the platform hands them over.

export const HEADER = {
  PROTOCOL_VERSION: 'mcp-protocol-version',
  /** The JSON-RPC method. On every request. */
  METHOD: 'mcp-method',
  /** The tool, prompt or resource the request is about. */
  NAME: 'mcp-name',
  /** Versions before 2026-07-28 only. */
  SESSION_ID: 'mcp-session-id',
} as const;

/** Followed by the name a tool gives one of its parameters with `x-mcp-header`. */
export const PARAM_HEADER_PREFIX = 'mcp-param-';

/** The member of `params` that `Mcp-Name` repeats, for the methods that need the header. */
export function nameSource(method: string): 'name' | 'uri' | undefined {
  if (method === 'tools/call' || method === 'prompts/get') return 'name';
  if (method === 'resources/read') return 'uri';
  return undefined;
}

// ---------------------------------------------------------- value encoding --

const SENTINEL_PREFIX = '=?base64?';
const SENTINEL_SUFFIX = '?=';

/** What HTTP allows in a header value: visible ASCII, space and tab. */
const HEADER_SAFE = /^[\t\x20-\x7e]*$/;
const EDGE_WHITESPACE = /^[\t ]|[\t ]$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * Makes any string safe to send as an `Mcp-Name` or `Mcp-Param-*` value. A value HTTP can
 * carry as it is stays as it is; anything else goes as `=?base64?…?=` over its UTF-8 bytes.
 * So does a plain value that looks like that wrapper, to keep the two apart.
 */
export function encodeHeaderValue(value: string): string {
  const looksEncoded = value.startsWith(SENTINEL_PREFIX) && value.endsWith(SENTINEL_SUFFIX);
  if (HEADER_SAFE.test(value) && !EDGE_WHITESPACE.test(value) && !looksEncoded) return value;

  let binary = '';
  for (const byte of new TextEncoder().encode(value)) binary += String.fromCharCode(byte);
  return `${SENTINEL_PREFIX}${btoa(binary)}${SENTINEL_SUFFIX}`;
}

/** The reverse of `encodeHeaderValue`. The reason reads after the header's name. */
export function decodeHeaderValue(value: string): Checked<string> {
  if (!HEADER_SAFE.test(value)) return { ok: false, reason: 'contains invalid characters' };

  const encoded =
    value.length >= SENTINEL_PREFIX.length + SENTINEL_SUFFIX.length &&
    value.startsWith(SENTINEL_PREFIX) &&
    value.endsWith(SENTINEL_SUFFIX);
  if (!encoded) return { ok: true, value };

  const payload = value.slice(SENTINEL_PREFIX.length, -SENTINEL_SUFFIX.length);
  if (!BASE64.test(payload)) return { ok: false, reason: 'is not valid Base64' };

  try {
    const bytes = Uint8Array.from(atob(payload), (char) => char.charCodeAt(0));
    return { ok: true, value: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    // `atob` on a payload of impossible length, or bytes that are not UTF-8.
    return { ok: false, reason: 'is not valid Base64 of UTF-8 text' };
  }
}

// ------------------------------------------------------- parameter headers --

/** A tool parameter the client must repeat in a header. */
export interface ParamHeader {
  /** Complete and lower-case: `mcp-param-region`. */
  header: string;
  /** Where the value is in the arguments: the chain of property names leading to it. */
  path: string[];
}

const ANNOTATION = 'x-mcp-header';

/** RFC 9110 `token`: what a header name may be made of. */
const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

const MIRRORED_TYPES: unknown[] = ['string', 'integer', 'boolean'];

/** Keywords whose value is a map from a name to a schema: its keys are not keywords. */
const SCHEMA_MAPS = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas']);

/** Keywords whose value is data, not schema: an `x-mcp-header` in there means nothing. */
const DATA = new Set(['default', 'const', 'enum', 'examples']);

/** A schema comes from the server and is walked recursively; this keeps the walk finite. */
const MAX_DEPTH = 64;

/**
 * Finds the parameters a tool marks with `x-mcp-header`, or says why the tool breaks the
 * rules for it. A client must leave such a tool out of what `tools/list` returns.
 *
 * The annotation is only allowed on a property reached through `properties` alone, from
 * the root: not under `items`, `oneOf`, `$defs` or anything else.
 */
export function readParamHeaders(inputSchema: JsonObject): Checked<ParamHeader[]> {
  const found = new Map<string, ParamHeader>();
  const reason = scan(inputSchema, [], 'inputSchema', 0, found);
  return reason === undefined ? { ok: true, value: [...found.values()] } : { ok: false, reason };
}

/**
 * Returns why the schema is invalid, or undefined. `path` is the chain of property names
 * down to `schema`, or undefined once the walk has left the allowed route.
 *
 * `found` is keyed by header name so that spotting a repeated one stays cheap: a server
 * can send a schema with hundreds of thousands of annotated properties.
 */
function scan(
  schema: unknown,
  path: string[] | undefined,
  where: string,
  depth: number,
  found: Map<string, ParamHeader>,
): string | undefined {
  if (!isRecord(schema)) return undefined;
  if (depth > MAX_DEPTH) return `${where} is nested too deeply`;

  const name = schema[ANNOTATION];
  if (name !== undefined && name !== null) {
    if (path === undefined || path.length === 0) {
      return `${where} has ${ANNOTATION} but is not a property reached through "properties" alone`;
    }
    if (typeof name !== 'string' || !TOKEN.test(name)) return `${where}.${ANNOTATION} must be a valid header name`;
    if (!MIRRORED_TYPES.includes(schema.type)) return `${where}.type must be string, integer or boolean to use ${ANNOTATION}`;

    const header = PARAM_HEADER_PREFIX + name.toLowerCase();
    if (found.has(header)) return `${where}.${ANNOTATION} repeats "${name}"`;
    found.set(header, { header, path });
  }

  for (const [key, value] of Object.entries(schema)) {
    if (DATA.has(key)) continue;

    if (SCHEMA_MAPS.has(key) && isRecord(value)) {
      for (const [property, child] of Object.entries(value)) {
        const childPath = key === 'properties' && path !== undefined ? [...path, property] : undefined;
        const reason = scan(child, childPath, `${where}.${key}.${property}`, depth + 1, found);
        if (reason !== undefined) return reason;
      }
      continue;
    }

    const children = Array.isArray(value) ? value : [value];
    for (const child of children) {
      const reason = scan(child, undefined, `${where}.${key}`, depth + 1, found);
      if (reason !== undefined) return reason;
    }
  }

  return undefined;
}

/**
 * The `Mcp-Param-*` headers for one call. A parameter that is absent or null gets no
 * header. Neither does a value that cannot be one: an object, a fraction, an integer too
 * big to be exact. The arguments are wrong in that case, and the server will say so.
 */
export function paramHeaderValues(headers: ParamHeader[], args: JsonObject): { [header: string]: string } {
  const values: { [header: string]: string } = {};

  for (const { header, path } of headers) {
    let value: unknown = args;
    for (const key of path) {
      value = isRecord(value) && Object.hasOwn(value, key) ? value[key] : undefined;
    }

    if (typeof value === 'string') values[header] = encodeHeaderValue(value);
    else if (typeof value === 'boolean') values[header] = String(value);
    else if (typeof value === 'number' && Number.isSafeInteger(value)) values[header] = String(value);
  }

  return values;
}
