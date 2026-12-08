import { describe, expect, it } from 'vitest';

import {
  decodeHeaderValue,
  encodeHeaderValue,
  nameSource,
  paramHeaderValues,
  readParamHeaders,
} from '../../src/protocol/headers.js';

const refused = (reason: string) => ({ ok: false, reason });

describe('nameSource', () => {
  it.each([
    ['tools/call', 'name'],
    ['prompts/get', 'name'],
    ['resources/read', 'uri'],
  ])('%s mirrors params.%s', (method, member) => {
    expect(nameSource(method)).toBe(member);
  });

  it.each(['tools/list', 'server/discover', 'initialize', 'TOOLS/CALL'])('%s needs no Mcp-Name', (method) => {
    expect(nameSource(method)).toBeUndefined();
  });
});

describe('encodeHeaderValue', () => {
  // The examples the specification gives, one by one.
  it.each([
    ['plain ASCII', 'us-west1', 'us-west1'],
    ['non-ASCII text', 'Hello, 世界', '=?base64?SGVsbG8sIOS4lueVjA==?='],
    ['leading and trailing spaces', ' padded ', '=?base64?IHBhZGRlZCA=?='],
    ['a newline', 'line1\nline2', '=?base64?bGluZTEKbGluZTI=?='],
    ['a value that looks encoded', '=?base64?literal?=', '=?base64?PT9iYXNlNjQ/bGl0ZXJhbD89?='],
  ])('handles %s', (_label, value, header) => {
    expect(encodeHeaderValue(value)).toBe(header);
  });

  it.each([
    ['inner spaces', 'Seattle, WA'],
    ['a URI', 'file:///projects/myapp/config.json'],
    ['an inner tab', 'a\tb'],
    ['an empty string', ''],
    ['half a wrapper', '=?base64?abc'],
  ])('leaves %s as it is', (_label, value) => {
    expect(encodeHeaderValue(value)).toBe(value);
  });

  it.each([
    ['a carriage return', 'a\rb'],
    ['a NUL', 'a\u0000b'],
    ['a DEL', 'a\u007fb'],
    ['a trailing tab', 'a\t'],
    ['an accent', 'café'],
    ['an emoji', '🚀'],
  ])('encodes %s', (_label, value) => {
    expect(encodeHeaderValue(value)).toMatch(/^=\?base64\?[A-Za-z0-9+/]+=*\?=$/);
  });
});

describe('decodeHeaderValue', () => {
  it.each(['us-west1', 'Hello, 世界', ' padded ', 'line1\nline2', '=?base64?literal?=', '', '🚀', 'a\u0000b'])(
    'reverses encodeHeaderValue for %j',
    (value) => {
      expect(decodeHeaderValue(encodeHeaderValue(value))).toEqual({ ok: true, value });
    },
  );

  it('accepts Base64 without padding', () => {
    expect(decodeHeaderValue('=?base64?SGVsbG8sIOS4lueVjA?=')).toEqual({ ok: true, value: 'Hello, 世界' });
  });

  it('reads an empty wrapper as an empty string', () => {
    expect(decodeHeaderValue('=?base64??=')).toEqual({ ok: true, value: '' });
  });

  it.each([
    ['an upper-case wrapper', '=?BASE64?aGk=?='],
    ['a wrapper with no end', '=?base64?aGk='],
    ['a wrapper too short to hold anything', '=?base64?='],
  ])('takes %s as plain text', (_label, value) => {
    expect(decodeHeaderValue(value)).toEqual({ ok: true, value });
  });

  it.each([
    ['a character outside ASCII', 'café', 'contains invalid characters'],
    ['a control character', 'a\nb', 'contains invalid characters'],
    ['a payload that is not Base64', '=?base64?not base64!?=', 'is not valid Base64'],
    ['URL-safe Base64', '=?base64?PT9iYXNlNjQ_bGl0ZXJhbD89?=', 'is not valid Base64'],
    ['a payload of impossible length', '=?base64?a?=', 'is not valid Base64 of UTF-8 text'],
    ['bytes that are not UTF-8', '=?base64?/w==?=', 'is not valid Base64 of UTF-8 text'],
  ])('refuses %s', (_label, value, reason) => {
    expect(decodeHeaderValue(value)).toEqual(refused(reason));
  });
});

describe('readParamHeaders', () => {
  it('finds nothing in a schema without annotations', () => {
    const schema = { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] };

    expect(readParamHeaders(schema)).toEqual({ ok: true, value: [] });
  });

  it('reads the example in the specification', () => {
    const schema = {
      type: 'object',
      properties: {
        region: { type: 'string', description: 'The region to execute the query in', 'x-mcp-header': 'Region' },
        query: { type: 'string', description: 'The SQL query to execute' },
      },
      required: ['region', 'query'],
    };

    expect(readParamHeaders(schema)).toEqual({ ok: true, value: [{ header: 'mcp-param-region', path: ['region'] }] });
  });

  it('follows nested objects, and accepts integers and booleans', () => {
    const schema = {
      type: 'object',
      properties: {
        target: {
          type: 'object',
          properties: {
            tenant: { type: 'integer', 'x-mcp-header': 'Tenant-Id' },
            dryRun: { type: 'boolean', 'x-mcp-header': 'Dry-Run' },
          },
        },
      },
    };

    expect(readParamHeaders(schema)).toEqual({
      ok: true,
      value: [
        { header: 'mcp-param-tenant-id', path: ['target', 'tenant'] },
        { header: 'mcp-param-dry-run', path: ['target', 'dryRun'] },
      ],
    });
  });

  it('does not mistake a property named x-mcp-header for an annotation', () => {
    const schema = { type: 'object', properties: { 'x-mcp-header': { type: 'string' } } };

    expect(readParamHeaders(schema)).toEqual({ ok: true, value: [] });
  });

  it('ignores an annotation inside data, and a null one', () => {
    const schema = {
      type: 'object',
      properties: {
        options: { type: 'object', default: { 'x-mcp-header': 'Nope' }, examples: [{ 'x-mcp-header': 'Nope' }] },
        region: { type: 'string', 'x-mcp-header': null },
      },
    };

    expect(readParamHeaders(schema)).toEqual({ ok: true, value: [] });
  });

  const annotated = { type: 'string', 'x-mcp-header': 'Region' };
  const unreachable = (where: string) => `${where} has x-mcp-header but is not a property reached through "properties" alone`;

  it.each([
    ['the root', { type: 'object', 'x-mcp-header': 'Region' }, unreachable('inputSchema')],
    ['array items', { type: 'object', properties: { list: { type: 'array', items: annotated } } }, unreachable('inputSchema.properties.list.items')],
    ['a property under array items', { type: 'object', properties: { list: { type: 'array', items: { type: 'object', properties: { region: annotated } } } } }, unreachable('inputSchema.properties.list.items.properties.region')],
    ['oneOf', { type: 'object', oneOf: [{ properties: { region: annotated } }] }, unreachable('inputSchema.oneOf.properties.region')],
    ['allOf', { type: 'object', allOf: [{ properties: { region: annotated } }] }, unreachable('inputSchema.allOf.properties.region')],
    ['not', { type: 'object', not: annotated }, unreachable('inputSchema.not')],
    ['if', { type: 'object', if: { properties: { region: annotated } } }, unreachable('inputSchema.if.properties.region')],
    ['$defs', { type: 'object', $defs: { region: annotated } }, unreachable('inputSchema.$defs.region')],
    ['additionalProperties', { type: 'object', additionalProperties: annotated }, unreachable('inputSchema.additionalProperties')],
    ['patternProperties', { type: 'object', patternProperties: { '^r': annotated } }, unreachable('inputSchema.patternProperties.^r')],
  ])('refuses an annotation under %s', (_label, schema, reason) => {
    expect(readParamHeaders(schema)).toEqual(refused(reason));
  });

  const property = (schema: object) => ({ type: 'object', properties: { p: schema } });

  it.each([
    ['an empty name', property({ type: 'string', 'x-mcp-header': '' }), 'inputSchema.properties.p.x-mcp-header must be a valid header name'],
    ['a name with a space', property({ type: 'string', 'x-mcp-header': 'My Region' }), 'inputSchema.properties.p.x-mcp-header must be a valid header name'],
    ['a name with a line break', property({ type: 'string', 'x-mcp-header': 'Region\r\nX-Evil: 1' }), 'inputSchema.properties.p.x-mcp-header must be a valid header name'],
    ['a name with a colon', property({ type: 'string', 'x-mcp-header': 'Region:' }), 'inputSchema.properties.p.x-mcp-header must be a valid header name'],
    ['a name outside ASCII', property({ type: 'string', 'x-mcp-header': 'Región' }), 'inputSchema.properties.p.x-mcp-header must be a valid header name'],
    ['a name that is not a string', property({ type: 'string', 'x-mcp-header': true }), 'inputSchema.properties.p.x-mcp-header must be a valid header name'],
    ['a parameter of type number', property({ type: 'number', 'x-mcp-header': 'Amount' }), 'inputSchema.properties.p.type must be string, integer or boolean to use x-mcp-header'],
    ['a parameter of type object', property({ type: 'object', 'x-mcp-header': 'Target' }), 'inputSchema.properties.p.type must be string, integer or boolean to use x-mcp-header'],
    ['a parameter with several types', property({ type: ['string', 'null'], 'x-mcp-header': 'Region' }), 'inputSchema.properties.p.type must be string, integer or boolean to use x-mcp-header'],
    ['a parameter without a type', property({ 'x-mcp-header': 'Region' }), 'inputSchema.properties.p.type must be string, integer or boolean to use x-mcp-header'],
  ])('refuses %s', (_label, schema, reason) => {
    expect(readParamHeaders(schema)).toEqual(refused(reason));
  });

  it('refuses the same name twice, whatever the case', () => {
    const schema = {
      type: 'object',
      properties: { a: { type: 'string', 'x-mcp-header': 'Region' }, b: { type: 'string', 'x-mcp-header': 'REGION' } },
    };

    expect(readParamHeaders(schema)).toEqual(refused('inputSchema.properties.b.x-mcp-header repeats "REGION"'));
  });

  it('stays fast with a very large number of annotated properties', () => {
    const properties: { [name: string]: unknown } = {};
    for (let index = 0; index < 200_000; index++) properties[`p${index}`] = { type: 'string', 'x-mcp-header': `H${index}` };

    const started = performance.now();
    const read = readParamHeaders({ type: 'object', properties });

    // Comparing every name with every other one takes over a minute here.
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(read).toMatchObject({ ok: true });
  });

  it('refuses a schema nested too deeply instead of overflowing the stack', () => {
    let schema: { [key: string]: unknown } = { type: 'string' };
    for (let level = 0; level < 100_000; level++) schema = { type: 'object', properties: { p: schema } };

    expect(readParamHeaders(schema)).toMatchObject({ ok: false, reason: expect.stringMatching(/ is nested too deeply$/) });
  });
});

describe('paramHeaderValues', () => {
  const region = { header: 'mcp-param-region', path: ['region'] };

  it('builds the header in the specification example', () => {
    const args = { region: 'us-west1', query: 'SELECT * FROM users' };

    expect(paramHeaderValues([region], args)).toEqual({ 'mcp-param-region': 'us-west1' });
  });

  it('converts integers and booleans, and reads nested values', () => {
    const headers = [
      { header: 'mcp-param-tenant-id', path: ['target', 'tenant'] },
      { header: 'mcp-param-dry-run', path: ['target', 'dryRun'] },
      { header: 'mcp-param-offset', path: ['offset'] },
    ];

    expect(paramHeaderValues(headers, { target: { tenant: 42, dryRun: false }, offset: -7 })).toEqual({
      'mcp-param-tenant-id': '42',
      'mcp-param-dry-run': 'false',
      'mcp-param-offset': '-7',
    });
  });

  it('encodes a value HTTP cannot carry as it is', () => {
    expect(paramHeaderValues([region], { region: 'Hello, 世界' })).toEqual({
      'mcp-param-region': '=?base64?SGVsbG8sIOS4lueVjA==?=',
    });
  });

  it('sends an empty string as an empty header', () => {
    expect(paramHeaderValues([region], { region: '' })).toEqual({ 'mcp-param-region': '' });
  });

  it.each([
    ['absent', {}],
    ['null', { region: null }],
    ['an object', { region: { name: 'us-west1' } }],
    ['an array', { region: ['us-west1'] }],
    ['a fraction', { region: 1.5 }],
    ['an integer too big to be exact', { region: 2 ** 53 }],
    ['not a number', { region: Number.NaN }],
  ])('sends no header when the value is %s', (_label, args) => {
    expect(paramHeaderValues([region], args)).toEqual({});
  });

  it('sends no header when the path runs into something that is not an object', () => {
    const nested = { header: 'mcp-param-tenant-id', path: ['target', 'tenant'] };

    expect(paramHeaderValues([nested], { target: 'acme' })).toEqual({});
    expect(paramHeaderValues([nested], {})).toEqual({});
  });

  it('reads only what the arguments themselves hold', () => {
    const inherited = [
      { header: 'mcp-param-a', path: ['constructor', 'name'] },
      { header: 'mcp-param-b', path: ['__proto__', 'polluted'] },
    ];

    expect(paramHeaderValues(inherited, {})).toEqual({});
  });
});
