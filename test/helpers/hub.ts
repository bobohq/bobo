// Shared set-up for hub tests: a hub with an in-memory store, simulated bots
// that talk to it through the MCP SDK's own client, and a stand-in policy.
//
// The stand-in is for tests of the hub itself: what it does with an allow, an
// ask, a block, and a policy that fails. Tests named "the real policy" run
// the real evaluate() on a real rule file.

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Hono } from 'hono';

import { createHub, registerBot, type Evaluate, type HubOptions } from '../../src/hub/index';
import type { Decision, Evaluation, RiskFacts } from '../../src/policy/index';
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

/**
 * A stand-in policy driven by a table. A key is `from>to:topic`, or `from>to`
 * for every topic of that pair; the more specific key wins. A reply is looked
 * up under the message it answers, as the real policy does. Anything not in
 * the table is blocked.
 */
export function tablePolicy(table: Record<string, Decision['outcome']>): Evaluate {
  return (_rules: unknown, input: Evaluation): Decision => {
    const [from, to] = input.kind === 'reply' ? [input.to, input.from] : [input.from, input.to];
    const outcome = table[`${from}>${to}:${input.topic}`] ?? table[`${from}>${to}`];
    if (outcome === undefined) return { outcome: 'block', reasons: [{ code: 'no_rule' }] };
    if (outcome === 'block') return { outcome, reasons: [{ code: 'rule', rule: 0 }] };
    return { outcome, reasons: [{ code: 'rule', rule: 0 }], text: input.text };
  };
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

/**
 * All that wait_for_reply says while no answer was delivered. The same words
 * whether one is held, was denied or was never given: a bot must not be able to
 * tell these apart, so tests compare with the whole of it.
 */
export const WAITING = {
  status: 'waiting',
  help:
    'No answer yet. Your message was delivered, so it does not wait for your owner any more. The other bot may not have ' +
    'read it, for example, or your owner may have something to answer.',
};
