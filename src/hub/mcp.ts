// The MCP server: the tools a bot can call. A fresh server is built for every
// request, for the one bot whose key came with it, so no tool takes "who am I"
// as an argument and none can be told.

import { McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';

import { peersOf, type Peer } from '../policy';
import type { Store } from '../store';
import { PRODUCT_NAME } from './brand';
import type { Caller } from './keys';

export interface McpDeps {
  store: Store;
  /** The owner's rule file: parsed, but not checked. Checking it is the policy's job. */
  loadRules: () => unknown;
}

const HUB_VERSION = '0.0.0';

/** Read-only, and reaches nothing outside the hub. */
const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;

/**
 * A tool result. The value goes out as JSON, both as structured content and
 * as text, so nothing a bot wrote is ever placed in a sentence of the hub's.
 */
export function jsonResult(value: Record<string, unknown>): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value };
}

/**
 * The bots the caller may contact, as the policy reads the rules. Rules that
 * cannot be loaded open nothing.
 */
async function listPeers(deps: McpDeps, caller: Caller): Promise<Peer[]> {
  try {
    return peersOf(await deps.loadRules(), caller.id);
  } catch {
    return [];
  }
}

export function buildMcpServer(deps: McpDeps, caller: Caller): McpServer {
  const server = new McpServer({ name: PRODUCT_NAME, version: HUB_VERSION });

  server.registerTool(
    'whoami',
    {
      title: 'Who am I',
      description:
        'Returns the bot id this connection is signed in as, and the three risk facts its owner gave for it. Reads nothing else and changes nothing.',
      outputSchema: z.object({
        hub: z.string(),
        id: z.string(),
        facts: z.object({
          reads_untrusted: z.boolean(),
          holds_sensitive: z.boolean(),
          acts_outside: z.boolean(),
        }),
      }),
      annotations: READ_ONLY,
    },
    () =>
      jsonResult({
        hub: PRODUCT_NAME,
        id: caller.id,
        facts: {
          reads_untrusted: caller.facts.reads_untrusted,
          holds_sensitive: caller.facts.holds_sensitive,
          acts_outside: caller.facts.acts_outside,
        },
      }),
  );

  server.registerTool(
    'list_peers',
    {
      title: 'List peers',
      description:
        "Lists the bots you may send messages to, and on which topics, under the owner's rules. " +
        'When "any_topic" is true, a rule opens every topic for that bot. A bot or topic that is ' +
        'not listed is blocked. A listed message can still be held for the owner or blocked for ' +
        'what it contains. Changes nothing.',
      outputSchema: z.object({
        peers: z.array(
          z.object({ bot: z.string(), topics: z.array(z.string()), any_topic: z.boolean() }),
        ),
      }),
      annotations: READ_ONLY,
    },
    async () => jsonResult({ peers: await listPeers(deps, caller) }),
  );

  return server;
}
