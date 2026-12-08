/** The protocol versions this package speaks, newest first. */
export const PROTOCOL_VERSIONS = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'] as const;

export type ProtocolVersion = (typeof PROTOCOL_VERSIONS)[number];

export const LATEST_PROTOCOL_VERSION: ProtocolVersion = PROTOCOL_VERSIONS[0];

export function isProtocolVersion(value: unknown): value is ProtocolVersion {
  return PROTOCOL_VERSIONS.some((version) => version === value);
}

/**
 * The two ways a version works on the wire.
 *
 * - `modern`: every request stands alone and carries its own version and capabilities.
 * - `legacy`: an `initialize` handshake comes first, and the server may open a session.
 */
export type ProtocolEra = 'modern' | 'legacy';

/** The first version without a handshake. Versions are dates, so they compare as strings. */
const FIRST_MODERN_VERSION = '2026-07-28';

export function eraOf(version: ProtocolVersion): ProtocolEra {
  return version >= FIRST_MODERN_VERSION ? 'modern' : 'legacy';
}
