import { describe, expect, it } from 'vitest';

import { rpcError, unauthorizedError } from '../../src/client/errors.js';

describe('unauthorizedError', () => {
  it('reads the challenge of the specification example', () => {
    const header = 'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource", scope="files:read"';

    expect(unauthorizedError(401, header)).toEqual({
      kind: 'unauthorized',
      message: 'The server requires credentials',
      status: 401,
      resourceMetadata: 'https://mcp.example.com/.well-known/oauth-protected-resource',
      scope: 'files:read',
    });
  });

  it('reads an insufficient scope challenge spread over several lines', () => {
    const header = [
      'Bearer error="insufficient_scope",',
      '       scope="files:read files:write",',
      '       resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource",',
      '       error_description="File write permission required for this operation"',
    ].join('\n');

    expect(unauthorizedError(403, header)).toEqual({
      kind: 'unauthorized',
      message: 'The server refused the credentials it was given',
      status: 403,
      resourceMetadata: 'https://mcp.example.com/.well-known/oauth-protected-resource',
      scope: 'files:read files:write',
      challenge: 'insufficient_scope',
    });
  });

  it.each([[null], [''], ['Bearer'], ['Basic realm="mcp"']])('has nothing to add when the header is %j', (header) => {
    expect(unauthorizedError(401, header)).toEqual({ kind: 'unauthorized', message: 'The server requires credentials', status: 401 });
  });

  it('reads parameters that are not quoted, in any case, with spaces around the equals sign', () => {
    expect(unauthorizedError(401, 'Bearer SCOPE=read, Error = invalid_token')).toMatchObject({ scope: 'read', challenge: 'invalid_token' });
  });

  it('does not take error_description, or a longer name, for another parameter', () => {
    const header = 'Bearer error_description="scope=admin", myscope="nope", realm="error=fake"';

    const error = unauthorizedError(401, header);

    expect(error).not.toHaveProperty('challenge');
    expect(error).not.toHaveProperty('scope');
  });

  it('keeps an empty quoted value', () => {
    expect(unauthorizedError(401, 'Bearer scope=""')).toMatchObject({ scope: '' });
  });
});

describe('rpcError', () => {
  it('passes the code, the message and the data on', () => {
    expect(rpcError({ code: -32602, message: 'Unknown tool: nope', data: { name: 'nope' } }, 200)).toEqual({
      kind: 'rpc',
      message: 'Unknown tool: nope',
      code: -32602,
      status: 200,
      data: { name: 'nope' },
    });
  });

  it('leaves data out when there is none', () => {
    expect(rpcError({ code: -32601, message: 'Method not found' }, 404)).toEqual({ kind: 'rpc', message: 'Method not found', code: -32601, status: 404 });
  });

  it('lists the versions a server supports when it refuses ours', () => {
    const error = { code: -32022, message: 'Unsupported protocol version', data: { supported: ['2025-11-25', '2025-06-18'], requested: '2026-07-28' } };

    expect(rpcError(error, 400)).toEqual({
      kind: 'version_unsupported',
      message: 'Unsupported protocol version',
      supported: ['2025-11-25', '2025-06-18'],
    });
  });

  it.each([
    ['no data', undefined],
    ['data that is not an object', 'nope'],
    ['no list', { requested: '2026-07-28' }],
    ['a list that is not an array', { supported: '2025-11-25' }],
  ])('lists nothing when the refusal has %s', (_label, data) => {
    expect(rpcError({ code: -32022, message: 'Unsupported protocol version', data }, 400)).toEqual({
      kind: 'version_unsupported',
      message: 'Unsupported protocol version',
      supported: [],
    });
  });

  it('keeps only the versions that are strings', () => {
    const error = { code: -32022, message: 'x', data: { supported: ['2025-11-25', 20250618, null, '2025-03-26'] } };

    expect(rpcError(error, 400)).toMatchObject({ supported: ['2025-11-25', '2025-03-26'] });
  });
});
