// Shared set-up for hub tests: a hub with an in-memory store, and simulated
// bots that talk to it through the MCP SDK's own client.

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Hono } from 'hono';

import { createHub, registerBot, type HubOptions } from '../../src/hub/index';
import type { RiskFacts } from '../../src/policy/index';
import { MemoryStore } from '../../src/store/index';

export const HUB_URL = 'http://hub.test/mcp';

/** The bots of docs/policy/rule-file.md. */
export const BOTS = {
  finance: { reads_untrusted: false, holds_sensitive: true, acts_outside: true },
  whatsapp: { reads_untrusted: true, holds_sensitive: false, acts_outside: true },
  calendar: { reads_untrusted: false, holds_sensitive: false, acts_outside: true },
} satisfies Record<string, RiskFacts>;

export type BotName = keyof typeof BOTS;

export interface TestHub {
  app: Hono;
  store: MemoryStore;
  keys: Record<BotName, string>;
}

export async function startHub(options: Partial<HubOptions> = {}): Promise<TestHub> {
  const store = new MemoryStore();
  const keys = {} as Record<BotName, string>;
  for (const id of Object.keys(BOTS) as BotName[]) {
    keys[id] = await registerBot(store, { id, facts: BOTS[id] });
  }
  const app = createHub({ store, loadRules: () => ({ bots: BOTS, rules: [] }), ...options });
  return { app, store, keys };
}

/** A simulated bot: the SDK's client, sending `key` as its bearer credential. */
export async function connect(
  app: Hono,
  key: string | undefined,
  mode: 'modern' | 'legacy' = 'modern',
): Promise<Client> {
  const client = new Client(
    { name: 'simulated-bot', version: '0.0.0' },
    { versionNegotiation: { mode: mode === 'modern' ? { pin: '2026-07-28' } : 'legacy' } },
  );
  const transport = new StreamableHTTPClientTransport(new URL(HUB_URL), {
    fetch: async (input, init) => {
      const headers = new Headers(init?.headers);
      if (key !== undefined) headers.set('authorization', `Bearer ${key}`);
      return app.fetch(new Request(input, { ...init, headers }));
    },
  });
  await client.connect(transport);
  return client;
}

/** Calls a tool and returns its structured result. Throws if the tool reported an error. */
export async function call(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const result = await client.callTool({ name, arguments: args });
  const structured = result.structuredContent;
  if (result.isError === true || typeof structured !== 'object' || structured === null) {
    throw new Error(`tool ${name} failed: ${JSON.stringify(result.content)}`);
  }
  return structured as Record<string, unknown>;
}
