import { configDefaults, defineConfig } from 'vitest/config';

/**
 * `tests/compat` talks to other MCP implementations, some of them over the network, so it
 * never runs with `test`: a suite that fails without a network says nothing about the code.
 * `bun run test:compat` runs it.
 */
const compat = process.env.MCP_COMPAT === '1';

const source = (path: string): string => new URL(path, import.meta.url).pathname;

export default defineConfig({
  // Tests import the published specifiers but exercise the working tree, not a stale dist/.
  // Mirrors `paths` in tsconfig.json. The subpaths come first: the first match wins, and
  // the bare package name is a prefix of them.
  resolve: {
    alias: [
      { find: '@axium-lab/mcp/client', replacement: source('./src/client/index.ts') },
      { find: '@axium-lab/mcp/server', replacement: source('./src/server/index.ts') },
      { find: '@axium-lab/mcp', replacement: source('./src/index.ts') },
    ],
  },
  test: {
    include: compat ? ['tests/compat/**/*.test.ts'] : ['tests/**/*.test.ts'],
    exclude: compat ? configDefaults.exclude : [...configDefaults.exclude, 'tests/compat/**'],
  },
});
