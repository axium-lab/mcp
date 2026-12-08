import type { ProtocolVersion } from '../../protocol/versions.js';
import type { ClientCapabilities } from '../../types/capabilities.js';
import type { Implementation } from '../../types/implementation.js';
import type { WireResponse } from './wire.js';

// Internal: not exported by `@axium-lab/mcp/server`.

/** What reading part of a request gives: the part, or the response the request gets instead. */
export type Read<T> = { ok: true; value: T } | { ok: false; response: WireResponse };

/** What a request says about the client that sent it. */
export interface Sender {
  protocolVersion: ProtocolVersion;
  capabilities: ClientCapabilities;
  clientInfo?: Implementation;
}
