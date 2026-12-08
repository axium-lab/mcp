import { describe, expect, it } from 'vitest';

import {
  isRecord,
  parseCallToolResult,
  parseClientCapabilities,
  parseImplementation,
  parseInputRequiredResult,
  parseServerCapabilities,
  parseTool,
} from '../../src/protocol/validate.js';

const refused = (reason: string) => ({ ok: false, reason });

describe('isRecord', () => {
  it.each([[{}], [{ a: 1 }]])('accepts %j', (value) => {
    expect(isRecord(value)).toBe(true);
  });

  it.each([[null], [[]], ['text'], [1], [undefined]])('refuses %j', (value) => {
    expect(isRecord(value)).toBe(false);
  });
});

describe('parseTool', () => {
  const minimal = { name: 'echo', inputSchema: { type: 'object' } };

  it('accepts a tool with only a name and an object schema', () => {
    expect(parseTool(minimal)).toEqual({ ok: true, value: minimal });
  });

  it('accepts every known member', () => {
    const full = {
      ...minimal,
      title: 'Echo',
      description: 'Says it back',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      outputSchema: { type: 'object' },
      annotations: { title: 'Echo', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      icons: [{ src: 'https://example.com/icon.svg', mimeType: 'image/svg+xml', sizes: ['any'], theme: 'dark' }],
      _meta: { 'com.example/owner': 'team-a' },
    };

    expect(parseTool(full)).toEqual({ ok: true, value: full });
  });

  it('treats a null member as not sent', () => {
    const sloppy = { ...minimal, title: null, description: null, outputSchema: null, annotations: null, icons: null, _meta: null };

    expect(parseTool(sloppy)).toEqual({ ok: true, value: minimal });
  });

  it('treats a null inside annotations and icons as not sent', () => {
    const sloppy = {
      ...minimal,
      annotations: { title: null, readOnlyHint: true },
      icons: [{ src: 'https://example.com/icon.png', theme: null }],
    };

    expect(parseTool(sloppy)).toEqual({
      ok: true,
      value: { ...minimal, annotations: { readOnlyHint: true }, icons: [{ src: 'https://example.com/icon.png' }] },
    });
  });

  it('keeps members it does not know', () => {
    const future = { ...minimal, execution: { taskSupport: 'optional' } };

    expect(parseTool(future)).toEqual({ ok: true, value: future });
  });

  it('leaves the input schema untouched, nulls included', () => {
    const inputSchema = { type: 'object', properties: { limit: { type: 'integer', default: null } } };

    expect(parseTool({ name: 'list', inputSchema })).toEqual({ ok: true, value: { name: 'list', inputSchema } });
  });

  it('does not change what it was given', () => {
    const given = { ...minimal, title: null };

    parseTool(given);

    expect(given).toEqual({ ...minimal, title: null });
  });

  it.each([
    ['a non-object', 'echo', 'tool must be an object'],
    ['an array', [minimal], 'tool must be an object'],
    ['no name', { inputSchema: { type: 'object' } }, 'tool.name is required'],
    ['a null name', { ...minimal, name: null }, 'tool.name is required'],
    ['an empty name', { ...minimal, name: '' }, 'tool.name must be a non-empty string'],
    ['no input schema', { name: 'echo' }, 'tool.inputSchema is required'],
    ['an input schema that is not an object', { name: 'echo', inputSchema: 'object' }, 'tool.inputSchema must be an object'],
    ['an input schema of another type', { name: 'echo', inputSchema: { type: 'string' } }, 'tool.inputSchema.type must be "object"'],
    ['an input schema without a type', { name: 'echo', inputSchema: {} }, 'tool.inputSchema.type must be "object"'],
    ['a non-string description', { ...minimal, description: 7 }, 'tool.description must be a string'],
    ['a non-object output schema', { ...minimal, outputSchema: [] }, 'tool.outputSchema must be an object'],
    ['annotations that are not an object', { ...minimal, annotations: true }, 'tool.annotations must be an object'],
    ['a hint that is not a boolean', { ...minimal, annotations: { readOnlyHint: 'yes' } }, 'tool.annotations.readOnlyHint must be a boolean'],
    ['icons that are not an array', { ...minimal, icons: {} }, 'tool.icons must be an array'],
    ['an icon without a source', { ...minimal, icons: [{ src: 'a' }, {}] }, 'tool.icons[1].src is required'],
    ['an icon with an unknown theme', { ...minimal, icons: [{ src: 'a', theme: 'sepia' }] }, 'tool.icons[0].theme must be "light" or "dark"'],
    ['an icon with sizes that are not strings', { ...minimal, icons: [{ src: 'a', sizes: [48] }] }, 'tool.icons[0].sizes must be an array of strings'],
  ])('refuses %s', (_label, value, reason) => {
    expect(parseTool(value)).toEqual(refused(reason));
  });
});

describe('parseCallToolResult', () => {
  it('accepts the bare minimum', () => {
    expect(parseCallToolResult({ content: [] })).toEqual({ ok: true, value: { content: [] } });
  });

  it('accepts every kind of content block', () => {
    const result = {
      resultType: 'complete',
      isError: false,
      structuredContent: { total: 2 },
      content: [
        { type: 'text', text: 'hello', annotations: { audience: ['user'], priority: 0.5, lastModified: '2026-01-01T00:00:00Z' } },
        { type: 'image', data: 'aGk=', mimeType: 'image/png' },
        { type: 'audio', data: 'aGk=', mimeType: 'audio/wav' },
        { type: 'resource_link', uri: 'file:///a.txt', name: 'a.txt', size: 12, icons: [{ src: 'https://example.com/i.png' }] },
        { type: 'resource', resource: { uri: 'file:///a.txt', text: 'hi', mimeType: 'text/plain' } },
        { type: 'resource', resource: { uri: 'file:///a.bin', blob: 'aGk=' } },
      ],
      _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'mock', version: '1.0.0' } },
    };

    expect(parseCallToolResult(result)).toEqual({ ok: true, value: result });
  });

  it('treats a null member as not sent, inside blocks too', () => {
    const sloppy = {
      content: [{ type: 'text', text: 'hello', annotations: null, _meta: null }],
      isError: null,
      structuredContent: null,
      _meta: null,
    };

    expect(parseCallToolResult(sloppy)).toEqual({ ok: true, value: { content: [{ type: 'text', text: 'hello' }] } });
  });

  it('accepts a tool that ran and failed', () => {
    const result = { content: [{ type: 'text', text: 'not found' }], isError: true };

    expect(parseCallToolResult(result)).toEqual({ ok: true, value: result });
  });

  it('does not look into structuredContent', () => {
    const result = { content: [], structuredContent: [1, 'two', { three: null }] };

    expect(parseCallToolResult(result)).toEqual({ ok: true, value: result });
  });

  it.each([
    ['a non-object', [], 'result must be an object'],
    ['no content', {}, 'result.content is required'],
    ['content that is not an array', { content: 'hello' }, 'result.content must be an array'],
    ['another result type', { content: [], resultType: 'task' }, 'result.resultType must be "complete"'],
    ['isError that is not a boolean', { content: [], isError: 'no' }, 'result.isError must be a boolean'],
    ['a block that is not an object', { content: ['hello'] }, 'result.content[0] must be an object'],
    ['a block of an unknown type', { content: [{ type: 'video' }] }, 'result.content[0].type must be one of text, image, audio, resource_link, resource'],
    ['a block without a type', { content: [{ text: 'hello' }] }, 'result.content[0].type must be one of text, image, audio, resource_link, resource'],
    ['a text block without text', { content: [{ type: 'text', text: 'a' }, { type: 'text' }] }, 'result.content[1].text is required'],
    ['an image without a MIME type', { content: [{ type: 'image', data: 'aGk=' }] }, 'result.content[0].mimeType is required'],
    ['a resource link without a name', { content: [{ type: 'resource_link', uri: 'file:///a' }] }, 'result.content[0].name is required'],
    ['an embedded resource without one', { content: [{ type: 'resource' }] }, 'result.content[0].resource is required'],
    ['a resource with neither text nor blob', { content: [{ type: 'resource', resource: { uri: 'file:///a' } }] }, 'result.content[0].resource must have either text or blob'],
    ['a resource with both text and blob', { content: [{ type: 'resource', resource: { uri: 'file:///a', text: 'a', blob: 'YQ==' } }] }, 'result.content[0].resource must have either text or blob'],
    ['an unknown audience', { content: [{ type: 'text', text: 'a', annotations: { audience: ['system'] } }] }, 'result.content[0].annotations.audience must be an array of "user" and "assistant"'],
  ])('refuses %s', (_label, value, reason) => {
    expect(parseCallToolResult(value)).toEqual(refused(reason));
  });
});

describe('parseInputRequiredResult', () => {
  it('accepts requests and state together', () => {
    const result = {
      resultType: 'input_required',
      inputRequests: { confirm: { method: 'elicitation/create', params: { mode: 'form', message: 'Sure?' } } },
      requestState: 'opaque',
    };

    expect(parseInputRequiredResult(result)).toEqual({ ok: true, value: result });
  });

  it('accepts state alone, and requests alone', () => {
    expect(parseInputRequiredResult({ resultType: 'input_required', requestState: 'opaque' })).toMatchObject({ ok: true });
    expect(parseInputRequiredResult({ resultType: 'input_required', inputRequests: { a: { method: 'roots/list' } } })).toMatchObject({ ok: true });
  });

  it('does not look into the params of a request', () => {
    const result = { resultType: 'input_required', inputRequests: { a: { method: 'elicitation/create', params: { anything: null } } } };

    expect(parseInputRequiredResult(result)).toEqual({ ok: true, value: result });
  });

  it.each([
    ['no result type', { requestState: 'opaque' }, 'result.resultType is required'],
    ['another result type', { resultType: 'complete', requestState: 'opaque' }, 'result.resultType must be "input_required"'],
    ['neither requests nor state', { resultType: 'input_required' }, 'result must have inputRequests or requestState'],
    ['null requests and no state', { resultType: 'input_required', inputRequests: null }, 'result must have inputRequests or requestState'],
    ['state that is not a string', { resultType: 'input_required', requestState: 7 }, 'result.requestState must be a string'],
    ['requests that are not an object', { resultType: 'input_required', inputRequests: [] }, 'result.inputRequests must be an object'],
    ['a request without a method', { resultType: 'input_required', inputRequests: { a: {} } }, 'result.inputRequests.a.method is required'],
    ['a request whose params are not an object', { resultType: 'input_required', inputRequests: { a: { method: 'roots/list', params: [] } } }, 'result.inputRequests.a.params must be an object'],
  ])('refuses %s', (_label, value, reason) => {
    expect(parseInputRequiredResult(value)).toEqual(refused(reason));
  });
});

describe('parseImplementation', () => {
  it('accepts a name and a version', () => {
    const value = { name: 'mock', version: '1.0.0' };

    expect(parseImplementation(value)).toEqual({ ok: true, value });
  });

  it('accepts every known member and drops the null ones', () => {
    const value = { name: 'mock', version: '1.0.0', title: 'Mock', description: null, websiteUrl: 'https://example.com', icons: [{ src: 'a' }] };

    expect(parseImplementation(value)).toEqual({
      ok: true,
      value: { name: 'mock', version: '1.0.0', title: 'Mock', websiteUrl: 'https://example.com', icons: [{ src: 'a' }] },
    });
  });

  it.each([
    ['a non-object', 'mock', 'implementation must be an object'],
    ['no name', { version: '1.0.0' }, 'implementation.name is required'],
    ['no version', { name: 'mock' }, 'implementation.version is required'],
    ['a numeric version', { name: 'mock', version: 1 }, 'implementation.version must be a string'],
  ])('refuses %s', (_label, value, reason) => {
    expect(parseImplementation(value)).toEqual(refused(reason));
  });
});

describe('parseClientCapabilities and parseServerCapabilities', () => {
  it('accept an empty object', () => {
    expect(parseClientCapabilities({})).toEqual({ ok: true, value: {} });
    expect(parseServerCapabilities({})).toEqual({ ok: true, value: {} });
  });

  it('keep what is inside each capability, and capabilities they do not know', () => {
    const client = { elicitation: { form: {} }, extensions: { 'io.modelcontextprotocol/tasks': {} }, future: true };
    const server = { tools: { listChanged: true }, resources: { subscribe: true }, future: true };

    expect(parseClientCapabilities(client)).toEqual({ ok: true, value: client });
    expect(parseServerCapabilities(server)).toEqual({ ok: true, value: server });
  });

  it('treat a null capability as not declared', () => {
    expect(parseServerCapabilities({ tools: {}, prompts: null })).toEqual({ ok: true, value: { tools: {} } });
  });

  it('refuse a known capability that is not an object', () => {
    expect(parseClientCapabilities({ elicitation: true })).toEqual(refused('capabilities.elicitation must be an object'));
    expect(parseServerCapabilities({ tools: [] })).toEqual(refused('capabilities.tools must be an object'));
    expect(parseServerCapabilities('tools')).toEqual(refused('capabilities must be an object'));
  });
});
