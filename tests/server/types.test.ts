import type { IncomingHttpHeaders } from 'node:http';

import { describe, expectTypeOf, it } from 'vitest';

import type { CallToolResult, InputRequiredResult } from '@axium-lab/mcp';
import type { CallToolOptions, ClientError, ToolList } from '@axium-lab/mcp/client';
import type {
  CallToolMessage,
  DiscoverMessage,
  ListToolsMessage,
  ListToolsReply,
  ResponseMessage,
  ServerError,
  ServerMessage,
  WireRequest,
} from '@axium-lab/mcp/server';

// Checked by `bun run typecheck`: these assertions are compile-time only.

describe('ServerMessage', () => {
  it('narrows on kind', () => {
    const message = {} as ServerMessage;

    if (message.kind === 'response') expectTypeOf(message).toEqualTypeOf<ResponseMessage>();
    if (message.kind === 'discover') expectTypeOf(message).toEqualTypeOf<DiscoverMessage>();
    if (message.kind === 'list_tools') expectTypeOf(message).toEqualTypeOf<ListToolsMessage>();
    if (message.kind === 'call_tool') expectTypeOf(message).toEqualTypeOf<CallToolMessage>();
  });
});

describe('WireRequest', () => {
  it('takes the headers Node hands over', () => {
    expectTypeOf<IncomingHttpHeaders>().toExtend<WireRequest['headers']>();
  });
});

describe('what the client returns — handed to the server', () => {
  it('a tool list answers list_tools', () => {
    expectTypeOf<ToolList>().toExtend<ListToolsReply>();
  });

  it('a tool call outcome answers call_tool', () => {
    expectTypeOf<CallToolMessage['respond']>().parameter(0).toEqualTypeOf<CallToolResult | InputRequiredResult>();
  });

  it('an rpc error answers any message', () => {
    expectTypeOf<Extract<ClientError, { kind: 'rpc' }>>().toExtend<ServerError>();
  });
});

describe('what the server hands over — given to the client', () => {
  it('a call_tool message carries the options to pass the call on, absent ones included', () => {
    const message = {} as CallToolMessage;
    const { capabilities, inputResponses, requestState } = message;

    expectTypeOf({ capabilities, inputResponses, requestState }).toExtend<CallToolOptions>();
  });
});
