import type { ClientCapabilities, ServerCapabilities } from '../types/capabilities.js';
import type { Implementation } from '../types/implementation.js';
import type { JsonObject } from '../types/json.js';
import type { CallToolResult, InputRequiredResult } from '../types/results.js';
import type { Tool } from '../types/tool.js';

// Hand-written checks that what arrived has the shape its type promises. Three rules hold
// for every object checked here:
//
// - A member sent as `null` counts as not sent. Servers that serialize every field do this
//   for the optional ones, and refusing them would refuse most of what is out there.
// - A member this package does not know is kept: the protocol grows, and a gateway has to
//   pass on what it does not understand.
// - A known member of the wrong type fails the whole value. Nothing is repaired.

export type Checked<T> = { ok: true; value: T } | { ok: false; reason: string };

/** A JSON object: not null, not an array. */
export function isRecord(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ------------------------------------------------------------------- tests --

type Test = (value: unknown) => boolean;

const isString: Test = (value) => typeof value === 'string';
const isNonEmptyString: Test = (value) => typeof value === 'string' && value !== '';
const isBoolean: Test = (value) => typeof value === 'boolean';
const isNumber: Test = (value) => typeof value === 'number' && Number.isFinite(value);
const isArray: Test = (value) => Array.isArray(value);

const oneOf =
  (...allowed: string[]): Test =>
  (value) =>
    typeof value === 'string' && allowed.includes(value);

const arrayOf =
  (test: Test): Test =>
  (value) =>
    Array.isArray(value) && value.every(test);

// ----------------------------------------------------------------- parsers --

/** `path` names the value in the reason: `tool.icons[0].src must be a string`. */
type Parser<T> = (value: unknown, path: string) => Checked<T>;

interface Field {
  key: string;
  test: Test;
  expected: string;
  required: boolean;
}

const required = (key: string, test: Test, expected: string): Field => ({ key, test, expected, required: true });
const optional = (key: string, test: Test, expected: string): Field => ({ key, test, expected, required: false });

function fail(reason: string): { ok: false; reason: string } {
  return { ok: false, reason };
}

/**
 * An object with these fields. `members` are the ones with a shape of their own: each is
 * parsed when present and replaced by what its parser returns.
 */
function object(fields: Field[], members: { [key: string]: Parser<unknown> } = {}): Parser<JsonObject> {
  return (value, path) => {
    if (!isRecord(value)) return fail(`${path} must be an object`);

    const result: JsonObject = {};
    for (const [key, member] of Object.entries(value)) {
      if (member !== null) result[key] = member;
    }

    for (const field of fields) {
      const member = result[field.key];
      if (member === undefined) {
        if (field.required) return fail(`${path}.${field.key} is required`);
      } else if (!field.test(member)) {
        return fail(`${path}.${field.key} must be ${field.expected}`);
      }
    }

    for (const [key, parse] of Object.entries(members)) {
      if (result[key] === undefined) continue;
      const parsed = parse(result[key], `${path}.${key}`);
      if (!parsed.ok) return parsed;
      result[key] = parsed.value;
    }

    return { ok: true, value: result };
  };
}

function listOf<T>(parse: Parser<T>): Parser<T[]> {
  return (value, path) => {
    if (!Array.isArray(value)) return fail(`${path} must be an array`);

    const items: T[] = [];
    for (const [index, item] of value.entries()) {
      const parsed = parse(item, `${path}[${index}]`);
      if (!parsed.ok) return parsed;
      items.push(parsed.value);
    }
    return { ok: true, value: items };
  };
}

function mapOf<T>(parse: Parser<T>): Parser<{ [key: string]: T }> {
  return (value, path) => {
    if (!isRecord(value)) return fail(`${path} must be an object`);

    const entries: { [key: string]: T } = {};
    for (const [key, item] of Object.entries(value)) {
      const parsed = parse(item, `${path}.${key}`);
      if (!parsed.ok) return parsed;
      entries[key] = parsed.value;
    }
    return { ok: true, value: entries };
  };
}

// ------------------------------------------------------------------ shapes --

const meta = optional('_meta', isRecord, 'an object');

const icon = object([
  required('src', isNonEmptyString, 'a non-empty string'),
  optional('mimeType', isString, 'a string'),
  optional('sizes', arrayOf(isString), 'an array of strings'),
  optional('theme', oneOf('light', 'dark'), '"light" or "dark"'),
]);

const implementation = object(
  [
    required('name', isNonEmptyString, 'a non-empty string'),
    required('version', isString, 'a string'),
    optional('title', isString, 'a string'),
    optional('description', isString, 'a string'),
    optional('websiteUrl', isString, 'a string'),
  ],
  { icons: listOf(icon) },
);

/** Deliberately not looked into: it is JSON Schema, and `null` means something there. */
const inputSchema: Parser<JsonObject> = (value, path) => {
  if (!isRecord(value)) return fail(`${path} must be an object`);
  if (value.type !== 'object') return fail(`${path}.type must be "object"`);
  return { ok: true, value };
};

const toolAnnotations = object([
  optional('title', isString, 'a string'),
  optional('readOnlyHint', isBoolean, 'a boolean'),
  optional('destructiveHint', isBoolean, 'a boolean'),
  optional('idempotentHint', isBoolean, 'a boolean'),
  optional('openWorldHint', isBoolean, 'a boolean'),
]);

const tool = object(
  [
    required('name', isNonEmptyString, 'a non-empty string'),
    required('inputSchema', isRecord, 'an object'),
    optional('title', isString, 'a string'),
    optional('description', isString, 'a string'),
    optional('outputSchema', isRecord, 'an object'),
    meta,
  ],
  { inputSchema, annotations: toolAnnotations, icons: listOf(icon) },
);

const annotations = object([
  optional('audience', arrayOf(oneOf('user', 'assistant')), 'an array of "user" and "assistant"'),
  optional('priority', isNumber, 'a number'),
  optional('lastModified', isString, 'a string'),
]);

const media = object(
  [required('data', isString, 'a string'), required('mimeType', isString, 'a string'), meta],
  { annotations },
);

const resourceContents: Parser<JsonObject> = (value, path) => {
  const parsed = object([
    required('uri', isString, 'a string'),
    optional('text', isString, 'a string'),
    optional('blob', isString, 'a string'),
    optional('mimeType', isString, 'a string'),
    meta,
  ])(value, path);
  if (!parsed.ok) return parsed;

  const { text, blob } = parsed.value;
  if ((text === undefined) === (blob === undefined)) return fail(`${path} must have either text or blob`);
  return parsed;
};

/** Keyed by the block's `type`. The list is closed: the protocol defines these five. */
const CONTENT_BLOCKS = new Map<unknown, Parser<JsonObject>>([
  ['text', object([required('text', isString, 'a string'), meta], { annotations })],
  ['image', media],
  ['audio', media],
  [
    'resource_link',
    object(
      [
        required('uri', isString, 'a string'),
        required('name', isString, 'a string'),
        optional('title', isString, 'a string'),
        optional('description', isString, 'a string'),
        optional('mimeType', isString, 'a string'),
        optional('size', isNumber, 'a number'),
        meta,
      ],
      { annotations, icons: listOf(icon) },
    ),
  ],
  ['resource', object([required('resource', isRecord, 'an object'), meta], { resource: resourceContents, annotations })],
]);

const contentBlock: Parser<JsonObject> = (value, path) => {
  if (!isRecord(value)) return fail(`${path} must be an object`);

  const parse = CONTENT_BLOCKS.get(value.type);
  if (parse === undefined) return fail(`${path}.type must be one of ${[...CONTENT_BLOCKS.keys()].join(', ')}`);
  return parse(value, path);
};

const callToolResult = object(
  [
    required('content', isArray, 'an array'),
    optional('resultType', oneOf('complete'), '"complete"'),
    optional('isError', isBoolean, 'a boolean'),
    meta,
  ],
  { content: listOf(contentBlock) },
);

const inputRequest = object([
  required('method', isNonEmptyString, 'a non-empty string'),
  optional('params', isRecord, 'an object'),
]);

const inputRequiredResult: Parser<JsonObject> = (value, path) => {
  const parsed = object(
    [
      required('resultType', oneOf('input_required'), '"input_required"'),
      optional('requestState', isString, 'a string'),
      meta,
    ],
    { inputRequests: mapOf(inputRequest) },
  )(value, path);
  if (!parsed.ok) return parsed;

  if (parsed.value.inputRequests === undefined && parsed.value.requestState === undefined) {
    return fail(`${path} must have inputRequests or requestState`);
  }
  return parsed;
};

/** Each capability is an object; what is inside one is the business of whoever uses it. */
const capabilities = (...names: string[]): Parser<JsonObject> =>
  object(names.map((name) => optional(name, isRecord, 'an object')));

const clientCapabilities = capabilities('elicitation', 'extensions', 'experimental', 'roots', 'sampling');

const serverCapabilities = capabilities(
  'tools',
  'prompts',
  'resources',
  'completions',
  'extensions',
  'experimental',
  'logging',
);

// ------------------------------------------------------------------ public --

/**
 * The parsers above return a plain object that has been checked against a type they cannot
 * name. This is the one place where it is given that name.
 */
function typed<T>(parse: Parser<JsonObject>, path: string): (value: unknown) => Checked<T> {
  return (value) => parse(value, path) as unknown as Checked<T>;
}

export const parseImplementation = typed<Implementation>(implementation, 'implementation');
export const parseTool = typed<Tool>(tool, 'tool');
export const parseCallToolResult = typed<CallToolResult>(callToolResult, 'result');
export const parseInputRequiredResult = typed<InputRequiredResult>(inputRequiredResult, 'result');
export const parseClientCapabilities = typed<ClientCapabilities>(clientCapabilities, 'capabilities');
export const parseServerCapabilities = typed<ServerCapabilities>(serverCapabilities, 'capabilities');
