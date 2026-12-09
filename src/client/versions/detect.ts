import { ERROR_CODE } from '../../protocol/jsonrpc.js';
import { LATEST_PROTOCOL_VERSION, type ProtocolVersion } from '../../protocol/versions.js';
import type { ClientError } from '../types/errors.js';
import type { Context, Operation, Outcome } from '../types/transport.js';
import { LEGACY_VERSIONS } from './legacy.js';

// Finding out which way a server has to be talked to, when the caller did not say.

/**
 * Runs `operation` without a version to go by: the newest way first and, only if the
 * server shows it did not understand, the handshake of 2025. `context` builds what an
 * attempt needs for the version it is made in.
 *
 * It costs a request that a `protocolVersion` would save, on every call.
 */
export async function detect<T>(operation: Operation<T>, context: (version: ProtocolVersion) => Context): Promise<Outcome<T>> {
  const first = await operation.modern(context(LATEST_PROTOCOL_VERSION));
  if (first.ok) return first;

  const version = legacyVersionAfter(first.error);
  if (version === undefined) return first;

  const second = await operation.legacy(context(version));
  // Refused both ways for not being understood: the first refusal is the one that says why.
  return !second.ok && notUnderstood(second.error) ? first : second;
}

/** What SDKs of 2025 answer, under a 400, to a request made before the handshake. */
const GENERIC_SERVER_ERROR = -32000;

/**
 * The server did not take the request for one it could act on. It matters that this is
 * certain: the request is about to be made again another way, and a tool must not run twice.
 * So an error that could come from the tool itself, however it looks, does not count.
 */
function notUnderstood(error: ClientError): boolean {
  if (error.kind === 'http') return error.status === 400 || error.status === 404 || error.status === 405;
  if (error.kind !== 'rpc') return false;

  return (
    error.code === ERROR_CODE.METHOD_NOT_FOUND ||
    error.code === ERROR_CODE.INVALID_REQUEST ||
    (error.code === GENERIC_SERVER_ERROR && error.status === 400)
  );
}

/**
 * After the newest way of talking failed with `error`: the version of 2025 to greet the
 * server in, or undefined when greeting it would be pointless.
 */
function legacyVersionAfter(error: ClientError): ProtocolVersion | undefined {
  // The server said which versions it speaks: the newest of them this client speaks too.
  if (error.kind === 'version_unsupported' && error.supported.length > 0) {
    return LEGACY_VERSIONS.find((version) => error.supported.includes(version));
  }
  // It said nothing useful. Ask for the newest; the handshake lets it choose an older one.
  return error.kind === 'version_unsupported' || notUnderstood(error) ? LEGACY_VERSIONS[0] : undefined;
}
