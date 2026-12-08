import {
  type Checked,
  isRecord,
  parseCallToolResult,
  parseImplementation,
  parseInputRequiredResult,
  parseServerCapabilities,
} from '../../protocol/validate.js';
import type { JsonObject } from '../../types/json.js';
import type { CallToolResult, InputRequiredResult } from '../../types/results.js';
import type { Tool } from '../../types/tool.js';
import type { ListToolsOptions, ServerDescription, ToolList, ToolWarning } from '../types/client.js';
import type { Outcome } from '../types/transport.js';

// What reading a server's answers has in common whatever version it speaks. How the
// requests are made is what differs, and that is in the files next to this one.

export const DEFAULT_MAX_PAGES = 20;

export function protocol(message: string): { ok: false; error: { kind: 'protocol'; message: string } } {
  return { ok: false, error: { kind: 'protocol', message } };
}

/**
 * What a server says about itself, apart from versions. `info` is where this version of
 * the protocol puts the server's name: it is not in the same place in all of them.
 */
export function readServer(
  result: JsonObject,
  info: unknown,
  method: string,
): Outcome<Pick<ServerDescription, 'capabilities' | 'serverInfo' | 'instructions'>> {
  const invalid = (reason: string): Outcome<never> => protocol(`Invalid ${method} result: ${reason}`);

  const capabilities = parseServerCapabilities(result.capabilities ?? undefined);
  if (!capabilities.ok) return invalid(`result.${capabilities.reason}`);

  const instructions = result.instructions ?? undefined;
  if (instructions !== undefined && typeof instructions !== 'string') return invalid('result.instructions must be a string');

  const serverInfo = info === undefined || info === null ? undefined : parseImplementation(info);
  if (serverInfo !== undefined && !serverInfo.ok) return invalid(`serverInfo: ${serverInfo.reason}`);

  const server: Pick<ServerDescription, 'capabilities' | 'serverInfo' | 'instructions'> = { capabilities: capabilities.value };
  if (serverInfo !== undefined) server.serverInfo = serverInfo.value;
  if (instructions !== undefined) server.instructions = instructions;
  return { ok: true, value: server };
}

/**
 * Walks every page of tools. `page` asks for one, given the cursor of the one before.
 *
 * All or nothing: a page that fails, fails the list, because a partial one would look like
 * the missing tools had been removed. A tool that is wrong on its own is another matter: it
 * is left out and reported, and the rest stand.
 */
export async function collectTools(
  page: (cursor: string | undefined) => Promise<Outcome<JsonObject>>,
  check: (value: unknown) => Checked<Tool>,
  options: ListToolsOptions = {},
): Promise<Outcome<ToolList>> {
  const asked = options.maxPages;
  const maxPages = asked !== undefined && Number.isInteger(asked) && asked > 0 ? asked : DEFAULT_MAX_PAGES;
  const tools: Tool[] = [];
  const warnings: ToolWarning[] = [];
  const names = new Set<string>();
  let ttlMs: number | undefined;
  let cacheScope: 'public' | 'private' | undefined;
  let cursor: string | undefined;

  for (let count = 1; ; count++) {
    const fetched = await page(cursor);
    if (!fetched.ok) return fetched;
    const result = fetched.value;

    if (!Array.isArray(result.tools)) return protocol('Invalid tools/list result: result.tools must be an array');

    for (const item of result.tools) {
      const tool = check(item);
      const problem = !tool.ok ? tool.reason : names.has(tool.value.name) ? 'tool.name is listed more than once' : undefined;

      if (tool.ok && problem === undefined) {
        names.add(tool.value.name);
        tools.push(tool.value);
      } else {
        const name = isRecord(item) && typeof item.name === 'string' ? item.name : undefined;
        warnings.push(name === undefined ? { message: problem as string } : { tool: name, message: problem as string });
      }
    }

    // Hints. A page without one, or with one that makes no sense, simply does not count:
    // the list is good for as long as its shortest-lived page, and private if any page is.
    if (typeof result.ttlMs === 'number' && Number.isFinite(result.ttlMs) && result.ttlMs >= 0) {
      ttlMs = ttlMs === undefined ? result.ttlMs : Math.min(ttlMs, result.ttlMs);
    }
    if (result.cacheScope === 'private' || (result.cacheScope === 'public' && cacheScope === undefined)) {
      cacheScope = result.cacheScope;
    }

    const next = result.nextCursor ?? undefined;
    if (next !== undefined && typeof next !== 'string') return protocol('Invalid tools/list result: result.nextCursor must be a string');
    if (next === undefined || next === '') break;
    if (count === maxPages) return protocol(`The server listed more than ${maxPages} pages of tools`);
    cursor = next;
  }

  const list: ToolList = { tools, warnings };
  if (ttlMs !== undefined) list.ttlMs = ttlMs;
  if (cacheScope !== undefined) list.cacheScope = cacheScope;
  return { ok: true, value: list };
}

/** The result of a `tools/call`. `resultType` is always set, whether or not the server sent it. */
export function readCallToolResult(result: JsonObject): Outcome<CallToolResult | InputRequiredResult> {
  if (result.resultType === 'input_required') {
    const input = parseInputRequiredResult(result);
    return input.ok ? input : protocol(`Invalid tools/call result: ${input.reason}`);
  }

  const parsed = parseCallToolResult(result);
  if (!parsed.ok) return protocol(`Invalid tools/call result: ${parsed.reason}`);
  return { ok: true, value: { ...parsed.value, resultType: 'complete' } };
}
