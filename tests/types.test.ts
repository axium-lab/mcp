import { describe, expectTypeOf, it } from 'vitest';

import type { CallToolResult, ContentBlock, InputRequiredResult, Tool } from '@axium-lab/mcp';

// Checked by `bun run typecheck`: these assertions are compile-time only.

describe('CallToolResult', () => {
  it('accepts the narrower result @axium-lab/http-tools returns', () => {
    interface HttpToolsCallToolResult {
      content: { type: 'text'; text: string }[];
      isError: boolean;
    }

    expectTypeOf<HttpToolsCallToolResult>().toExtend<CallToolResult>();
  });

  it('is told apart from InputRequiredResult by resultType', () => {
    const outcome = {} as CallToolResult | InputRequiredResult;

    if (outcome.resultType === 'input_required') {
      expectTypeOf(outcome).toEqualTypeOf<InputRequiredResult>();
    } else {
      expectTypeOf(outcome).toEqualTypeOf<CallToolResult>();
    }
  });
});

describe('ContentBlock', () => {
  it('narrows on type', () => {
    const block = {} as ContentBlock;

    if (block.type === 'text') expectTypeOf(block.text).toBeString();
    if (block.type === 'resource') expectTypeOf(block.resource.uri).toBeString();
  });
});

describe('Tool', () => {
  it('needs only a name and an object schema', () => {
    expectTypeOf<{ name: string; inputSchema: { type: 'object' } }>().toExtend<Tool>();
  });
});
