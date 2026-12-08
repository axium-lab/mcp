import { describe, expect, it } from 'vitest';

describe('package entry points', () => {
  it.each(['@axium-lab/mcp', '@axium-lab/mcp/client', '@axium-lab/mcp/server'])('%s resolves', async (specifier) => {
    await expect(import(specifier)).resolves.toBeTypeOf('object');
  });
});
