import { ERROR_CODE, type JsonRpcErrorObject } from '../protocol/jsonrpc.js';
import { isRecord } from '../protocol/validate.js';
import type { ClientError } from './types/errors.js';

/**
 * Reads one parameter of a `WWW-Authenticate` challenge, quoted or not. Escaped quotes
 * inside a quoted value are not handled: URLs, scopes and error codes have none.
 */
function challengeParam(header: string, name: string): string | undefined {
  const match = new RegExp(`(?:^|[\\s,])${name}\\s*=\\s*(?:"([^"]*)"|([^\\s,"]+))`, 'i').exec(header);
  return match?.[1] ?? match?.[2];
}

/** A 401 or 403, with what the `WWW-Authenticate` header says is needed, if it says anything. */
export function unauthorizedError(status: 401 | 403, wwwAuthenticate: string | null): ClientError {
  const error: ClientError = {
    kind: 'unauthorized',
    message: status === 401 ? 'The server requires credentials' : 'The server refused the credentials it was given',
    status,
  };

  const header = wwwAuthenticate ?? '';
  const resourceMetadata = challengeParam(header, 'resource_metadata');
  const scope = challengeParam(header, 'scope');
  const challenge = challengeParam(header, 'error');
  if (resourceMetadata !== undefined) error.resourceMetadata = resourceMetadata;
  if (scope !== undefined) error.scope = scope;
  if (challenge !== undefined) error.challenge = challenge;
  return error;
}

/** The error a server sent back inside a JSON-RPC response, under the HTTP status `status`. */
export function rpcError(error: JsonRpcErrorObject, status: number): ClientError {
  if (error.code === ERROR_CODE.UNSUPPORTED_PROTOCOL_VERSION) {
    const listed = isRecord(error.data) && Array.isArray(error.data.supported) ? error.data.supported : [];
    const supported = listed.filter((version): version is string => typeof version === 'string');
    return { kind: 'version_unsupported', message: error.message, supported };
  }

  return error.data === undefined
    ? { kind: 'rpc', message: error.message, code: error.code, status }
    : { kind: 'rpc', message: error.message, code: error.code, status, data: error.data };
}
