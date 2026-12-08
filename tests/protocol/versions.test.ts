import { describe, expect, it } from 'vitest';

import { eraOf, isProtocolVersion, LATEST_PROTOCOL_VERSION, PROTOCOL_VERSIONS } from '../../src/protocol/versions.js';

describe('PROTOCOL_VERSIONS', () => {
  it('lists the newest version first', () => {
    expect([...PROTOCOL_VERSIONS]).toEqual([...PROTOCOL_VERSIONS].sort().reverse());
    expect(LATEST_PROTOCOL_VERSION).toBe('2026-07-28');
  });
});

describe('isProtocolVersion', () => {
  it.each(PROTOCOL_VERSIONS)('accepts %s', (version) => {
    expect(isProtocolVersion(version)).toBe(true);
  });

  it.each(['2024-11-05', '2027-01-01', '', 'latest', 20260728, null, undefined])('refuses %j', (value) => {
    expect(isProtocolVersion(value)).toBe(false);
  });
});

describe('eraOf', () => {
  it('treats 2026-07-28 as modern', () => {
    expect(eraOf('2026-07-28')).toBe('modern');
  });

  it.each(['2025-11-25', '2025-06-18', '2025-03-26'] as const)('treats %s as legacy', (version) => {
    expect(eraOf(version)).toBe('legacy');
  });
});
