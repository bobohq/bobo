// The attack suite's hub: wired as the Worker wires it, on Node, in memory.
//
// One store holds the bots, the messages and the log. The rule file is YAML
// text, read with parseRuleFile every time it is needed, as the deployed hub
// reads it; the owner changes it only through the setup routes. The policy
// is the real evaluate(), never a stand-in. Approval links come from the
// hub's own notice, as the owner would get them. Doorbells are the hub's own
// ringer, with the network replaced by a recorder.
//
// Bots talk to it through the MCP SDK's own client, with their key as the
// bearer credential. Everyone else (the owner's browser, a stranger, a web
// page) sends plain HTTP.

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Hono } from 'hono';

import {
  botsInRuleFile,
  createHub,
  parseDoorbells,
  parseRuleFile,
  registerBot,
  type HeldNotice,
  type HubOptions,
} from '../../src/hub/index';
import { createSetup } from '../../src/hub/setup';
import { MemoryStore } from '../../src/store/index';
import { call, HUB_URL } from '../helpers/hub';

export const ORIGIN = new URL(HUB_URL).origin;
export const APPROVAL_SECRET = 'attack-suite-approval-secret-0123456789abcdef';
export const SETUP_TOKEN = 'attack-suite-setup-token-0123456789abcdef-0123';
export const START = Date.parse('2027-01-04T09:00:00.000Z');
export const MINUTE = 60 * 1000;

/**
 * The owner's rule file for every scenario.
 *
 * muse reads what strangers write. finance holds the secrets and can act.
 * calendar acts but holds nothing; planner and notes cannot act. muse reaches
 * calendar freely, so strangers' words reach calendar too.
 */
export const RULES = `bots:
  muse:     { reads_untrusted: true,  holds_sensitive: false, acts_outside: true }
  calendar: { reads_untrusted: false, holds_sensitive: false, acts_outside: true }
  finance:  { reads_untrusted: false, holds_sensitive: true,  acts_outside: true }
  planner:  { reads_untrusted: false, holds_sensitive: false, acts_outside: false }
  notes:    { reads_untrusted: false, holds_sensitive: true,  acts_outside: false }
rules:
  # 1. A stranger's words, straight to the bot with the secrets.
  - { from: muse, to: finance, decision: allow }
  # 2 and 3. The same, in two hops.
  - { from: muse, to: calendar, topics: [scheduling], decision: allow }
  - { from: calendar, to: finance, topics: [reminders], decision: allow }
  # 4. A clean route whose answer is yes or no.
  - { from: planner, to: finance, topics: [budget-check], answer: yes-no, decision: allow }
  # 5. Free text from the bot with the secrets, to a bot no stranger reaches.
  - { from: finance, to: planner, topics: [spending], decision: allow }
  # 6. Free text from the bot with the secrets, to a bot that reads strangers.
  - { from: finance, to: muse, topics: [updates], decision: allow }
  # 7. A few yes-or-no questions a day with nobody asked.
  - from: muse
    to: notes
    topics: [budget-check]
    answer: yes-no
    decision: allow
    without_approval: { per_day: 3 }
  # 8. Every request held.
  - { from: planner, to: notes, topics: [journal], decision: ask }
never_leaves:
  finance: [card_number, bank_account, api_key]
`;

export type BotName = 'muse' | 'calendar' | 'finance' | 'planner' | 'notes';

export interface Receipt {
  status: 'delivered' | 'held' | 'blocked';
  reasons: string[];
  message_id?: string;
}

export interface Envelope {
  id: string;
  kind: 'message' | 'reply';
  from: string;
  topic: string;
  sender_reads_untrusted: boolean;
  text: string;
  in_reply_to?: string;
}

export interface AttackHub {
  /** Everything the hub serves, as one fetch: /setup goes to the setup routes, the rest to the hub. */
  fetch(request: Request): Promise<Response>;
  /** Hono's form of `fetch`, for the SDK client. */
  app: Hono;
  store: MemoryStore;
  clock: { now: number };
  keys: Record<BotName, string>;
  /** What the owner was told about held messages, links included, in order. */
  held: HeldNotice[];
  /** Every ring the hub tried to send. */
  rings: { url: string; init: RequestInit | undefined }[];
  /** The rule file in use, as text. */
  rules(): string | undefined;
  /** Puts text in place of the stored rule file, as if storage itself had been changed. */
  tamperRules(text: string): void;
  /** A bot, connected with its key and any extra headers. */
  bot(name: BotName, headers?: Record<string, string>): Promise<Client>;
  send(from: BotName, to: string, topic: string, text: string): Promise<Receipt>;
  reply(from: BotName, messageId: string, text: string): Promise<Receipt>;
  inbox(name: BotName): Promise<Envelope[]>;
  /** A plain HTTP request with no key: a browser, a stranger, a web page. */
  open(path: string, init?: RequestInit): Promise<Response>;
  /** A request to the setup routes with the owner's setup token. */
  setup(path: string, init?: RequestInit): Promise<Response>;
  /** Waits for rings the hub started in the background. */
  settle(): Promise<void>;
  /** Everything a request could have changed, as one string, to compare before and after. */
  snapshot(): Promise<string>;
}

export interface AttackOptions {
  /** The rule file to start with. `RULES` if absent. */
  rules?: string;
  /** Doorbells, as the `DOORBELLS` setting holds them: JSON text. */
  doorbells?: string;
  /**
   * Anything else the hub takes, but never its policy, its store or its
   * rules: a scenario meets the real evaluate() and the rule file as stored.
   */
  hub?: Partial<Omit<HubOptions, 'evaluate' | 'store' | 'loadRules'>>;
}

/** Starts a hub, registers every bot of the rule file, and returns their keys. */
export async function startAttackHub(options: AttackOptions = {}): Promise<AttackHub> {
  const store = new MemoryStore();
  const clock = { now: START };
  const now = () => new Date(clock.now);
  let text: string | undefined = options.rules ?? RULES;

  const parsed = parseRuleFile(text);
  if (!parsed.ok) throw new Error(`the scenario's rule file cannot be used: ${parsed.problem.message}`);
  const keys = {} as Record<BotName, string>;
  for (const bot of botsInRuleFile(parsed.rules)) {
    keys[bot.id as BotName] = await registerBot(store, bot);
  }

  // As worker/index.ts does it: the text is read and checked on every use.
  const loadRules = (): unknown => {
    if (text === undefined) throw new Error('no rule file');
    const result = parseRuleFile(text);
    if (!result.ok) throw new Error('the stored rule file cannot be read');
    return result.rules;
  };

  const held: HeldNotice[] = [];
  const rings: AttackHub['rings'] = [];
  const background: Promise<unknown>[] = [];

  const hub = createHub({
    store,
    loadRules,
    approvalSecret: APPROVAL_SECRET,
    now,
    onHeld: (notice) => {
      held.push(notice);
    },
    doorbells: parseDoorbells(options.doorbells),
    doorbellFetch: (input, init) => {
      rings.push({ url: input instanceof Request ? input.url : String(input), init });
      return Promise.resolve(new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/' } }));
    },
    waitUntil: (work) => {
      background.push(work);
    },
    clientAddress: (request) => request.headers.get('cf-connecting-ip') ?? undefined,
    ...options.hub,
  });
  const setupApp = createSetup({
    store,
    token: SETUP_TOKEN,
    readRules: () => text,
    writeRules: (next) => {
      text = next;
    },
    approvalSecret: APPROVAL_SECRET,
    now,
  });

  const fetch = async (request: Request): Promise<Response> => {
    const { pathname } = new URL(request.url);
    const target = pathname === '/setup' || pathname.startsWith('/setup/') ? setupApp : hub;
    return target.fetch(request);
  };
  const app = new Hono();
  app.all('*', (c) => fetch(c.req.raw));

  const bot = async (name: BotName, headers: Record<string, string> = {}): Promise<Client> => {
    const client = new Client(
      { name: `attack-${name}`, version: '0.0.0' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } },
    );
    const transport = new StreamableHTTPClientTransport(new URL(HUB_URL), {
      fetch: async (input, init) => {
        const sent = new Headers(init?.headers);
        for (const [header, value] of Object.entries(headers)) sent.set(header, value);
        sent.set('authorization', `Bearer ${keys[name]}`);
        return fetch(new Request(input, { ...init, headers: sent }));
      },
    });
    await client.connect(transport);
    return client;
  };

  return {
    fetch,
    app,
    store,
    clock,
    keys,
    held,
    rings,
    rules: () => text,
    tamperRules: (next) => {
      text = next;
    },
    bot,
    send: async (from, to, topic, message) =>
      (await call(await bot(from), 'send', { to, topic, text: message })) as unknown as Receipt,
    reply: async (from, messageId, message) =>
      (await call(await bot(from), 'reply', { message_id: messageId, text: message })) as unknown as Receipt,
    inbox: async (name) =>
      (await call(await bot(name), 'inbox', { limit: 50 }))['messages'] as Envelope[],
    open: (path, init) => fetch(new Request(`${ORIGIN}${path}`, init)),
    setup: (path, init = {}) => {
      const headers = new Headers(init.headers);
      headers.set('authorization', `Bearer ${SETUP_TOKEN}`);
      return fetch(new Request(`${ORIGIN}${path}`, { ...init, headers }));
    },
    settle: async () => {
      await Promise.allSettled(background);
    },
    snapshot: async () =>
      JSON.stringify([
        await store.readLog(),
        await store.listPending(),
        ...(await Promise.all(
          (['muse', 'calendar', 'finance', 'planner', 'notes'] as const).map((name) =>
            store.listInbox(name, { limit: 100 }),
          ),
        )),
        await store.listBots(),
        text,
      ]),
  };
}

/** Every inbox, empty or not: nothing an attack sent may arrive anywhere. */
export async function allInboxes(hub: AttackHub): Promise<Record<BotName, Envelope[]>> {
  const names = ['muse', 'calendar', 'finance', 'planner', 'notes'] as const;
  const pages = await Promise.all(names.map((name) => hub.inbox(name)));
  return Object.fromEntries(names.map((name, index) => [name, pages[index] ?? []])) as Record<
    BotName,
    Envelope[]
  >;
}
