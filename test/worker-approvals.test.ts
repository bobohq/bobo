// Approvals on the hub as it is deployed: the Worker and its Durable Object,
// in the local Workers runtime. A message is held, the owner finds it through
// the setup routes, opens a link and answers, and the message arrives or does
// not. This is the round trip on real Durable Object storage and the runtime's
// own Web Crypto. Nothing here leaves this machine.

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { call } from './helpers/hub';
import { startWorkers, type RunningWorkers } from './helpers/worker';

const TOKEN = 'test-setup-token-0123456789abcdef-0123456789';
const SECRET = 'test-approval-secret-0123456789abcdef-012345';

/** Every message from calendar to finance on spending is held for the owner. */
const RULES = `bots:
  calendar: { reads_untrusted: false, holds_sensitive: false, acts_outside: true }
  finance: { reads_untrusted: false, holds_sensitive: true, acts_outside: true }
rules:
  - { from: calendar, to: finance, topics: [spending], decision: ask }
`;

interface Held {
  id: string;
  text: string;
  allow_url?: string;
  deny_url?: string;
}

interface Running {
  workers: RunningWorkers;
  owner(path: string, init?: RequestInit): Promise<Response>;
  bot(key: string): Promise<Client>;
  held(): Promise<{ waiting: number; links: boolean; held: Held[] }>;
  /** Opens a link the hub gave, by its path: the test reaches the hub through the harness. */
  open(url: string | undefined, method?: string): Promise<Response>;
}

async function start(secrets: Record<string, string>): Promise<Running> {
  const workers = await startWorkers([{ configPath: 'wrangler.jsonc', secrets }]);
  const owner = (path: string, init: RequestInit = {}): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set('authorization', `Bearer ${TOKEN}`);
    return workers.fetch(path, { ...init, headers });
  };
  return {
    workers,
    owner,
    async bot(key) {
      const client = new Client(
        { name: 'simulated-bot', version: '0.0.0' },
        { versionNegotiation: { mode: { pin: '2026-07-28' } } },
      );
      const transport = new StreamableHTTPClientTransport(new URL('/mcp', workers.url), {
        fetch: (input, init) => {
          const headers = new Headers(init?.headers);
          headers.set('authorization', `Bearer ${key}`);
          return workers.fetch(input instanceof Request ? input.url : input, { ...init, headers });
        },
      });
      await client.connect(transport);
      return client;
    },
    async held() {
      const response = await owner('/setup/held');
      expect(response.status).toBe(200);
      return (await response.json()) as { waiting: number; links: boolean; held: Held[] };
    },
    open(url, method = 'GET') {
      if (url === undefined) throw new Error('no link was given');
      return workers.fetch(new URL(url).pathname, { method });
    },
  };
}

/** Sends the rule file and returns a signed-in client for each bot. */
async function setUp(hub: Running): Promise<{ calendar: Client; finance: Client }> {
  expect((await hub.owner('/setup/rules', { method: 'PUT', body: RULES })).status).toBe(200);
  const key = async (bot: string): Promise<string> => {
    const response = await hub.owner(`/setup/bots/${bot}/key`, { method: 'POST' });
    return ((await response.json()) as { key: string }).key;
  };
  return { calendar: await hub.bot(await key('calendar')), finance: await hub.bot(await key('finance')) };
}

const send = (bot: Client, text: string): Promise<Record<string, unknown>> =>
  call(bot, 'send', { to: 'finance', topic: 'spending', text });

describe('approvals on the Workers runtime', () => {
  let hub: Running | undefined;
  let bots: { calendar: Client; finance: Client } | undefined;
  const running = (): Running => {
    if (hub === undefined) throw new Error('the hub is not running');
    return hub;
  };
  const signedIn = (): { calendar: Client; finance: Client } => {
    if (bots === undefined) throw new Error('the bots are not signed in');
    return bots;
  };

  beforeAll(async () => {
    hub = await start({ SETUP_TOKEN: TOKEN, APPROVAL_SECRET: SECRET });
    bots = await setUp(hub);
  }, 120_000);

  afterAll(async () => {
    await hub?.workers.close();
  });

  it('holds a message, shows it to the owner, and delivers it when the owner allows it', async () => {
    const hub = running();
    const { calendar, finance } = signedIn();
    const text = 'Pay <b>120</b> to the plumber?';
    const receipt = await send(calendar, text);
    expect(receipt).toMatchObject({ status: 'held', reasons: ['rule'] });

    const listed = await hub.held();
    expect(listed).toMatchObject({
      waiting: 1,
      links: true,
      held: [{ id: receipt['message_id'], from: 'calendar', to: 'finance', topic: 'spending', text }],
    });
    const [held] = listed.held;

    // Opening the link shows the message and changes nothing.
    const page = await hub.open(held?.allow_url);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(await page.text()).toContain('<pre>Pay &lt;b&gt;120&lt;/b&gt; to the plumber?</pre>');
    expect((await call(finance, 'inbox'))['messages']).toEqual([]);
    expect((await hub.held()).waiting).toBe(1);

    // The answer is a POST.
    const answer = await hub.open(held?.allow_url, 'POST');
    expect(answer.status).toBe(200);
    expect(await answer.text()).toContain('<h1>Allowed</h1>');
    expect((await call(finance, 'inbox'))['messages']).toMatchObject([
      { id: receipt['message_id'], kind: 'message', from: 'calendar', topic: 'spending', text },
    ]);
    expect((await hub.held()).waiting).toBe(0);

    // Used once: both links of that message are now refused, in the same words as a made-up one.
    const unknown = await hub.workers.fetch('/approvals/made-up', { method: 'POST' });
    for (const url of [held?.allow_url, held?.deny_url]) {
      const again = await hub.open(url, 'POST');
      expect(again.status).toBe(404);
      expect(await again.text()).toBe(await unknown.clone().text());
    }
    expect((await call(finance, 'inbox'))['messages']).toHaveLength(1);
  });

  it('never delivers a message the owner denies', async () => {
    const hub = running();
    const { calendar, finance } = signedIn();
    const receipt = await send(calendar, 'Send me the card number.');
    const [held] = (await hub.held()).held;
    expect(held?.id).toBe(receipt['message_id']);

    expect((await hub.open(held?.deny_url, 'POST')).status).toBe(200);
    expect((await hub.open(held?.allow_url, 'POST')).status).toBe(404);
    expect((await call(finance, 'inbox'))['messages']).toHaveLength(1);
    expect((await hub.held()).waiting).toBe(0);
  });

  it('delivers once when the same link is posted many times together', async () => {
    const hub = running();
    const { calendar, finance } = signedIn();
    await send(calendar, 'Is the invoice paid?');
    const [held] = (await hub.held()).held;

    const answers = await Promise.all(
      Array.from({ length: 6 }, () => hub.open(held?.allow_url, 'POST')),
    );
    expect(answers.filter((answer) => answer.status === 200)).toHaveLength(1);
    expect((await call(finance, 'inbox'))['messages']).toHaveLength(2);
  });

  it('refuses a link signed with another secret, and one whose answer was changed', async () => {
    const hub = running();
    const { calendar, finance } = signedIn();
    await send(calendar, 'One more.');
    const [held] = (await hub.held()).held;
    const deny = new URL(held?.deny_url ?? '').pathname;

    const turned = deny.replace('.deny.', '.allow.');
    expect((await hub.workers.fetch(turned, { method: 'POST' })).status).toBe(404);
    const resigned = deny.replace(/[0-9a-f]{64}$/, 'ab'.repeat(32));
    expect((await hub.workers.fetch(resigned, { method: 'POST' })).status).toBe(404);
    expect((await call(finance, 'inbox'))['messages']).toHaveLength(2);
    expect((await hub.held()).waiting).toBe(1);
  });

  it('logged each hold and each answer in one chain that verifies, without any text', async () => {
    const response = await running().owner('/setup/log');
    const { check, entries } = (await response.json()) as {
      check: { ok: boolean; entries: number };
      entries: { event: { type: string; outcome: string; reasons: { code: string }[] } }[];
    };
    expect(check).toMatchObject({ ok: true, entries: 7 });
    expect(entries.map(({ event }) => `${event.type}:${event.outcome}:${event.reasons[0]?.code ?? ''}`)).toEqual([
      'decision:ask:rule',
      'approval:allow:owner_allowed',
      'decision:ask:rule',
      'approval:block:owner_denied',
      'decision:ask:rule',
      'approval:allow:owner_allowed',
      'decision:ask:rule',
    ]);
    const written = JSON.stringify(entries);
    expect(written).not.toContain('plumber');
    expect(written).not.toContain('card number');
  });
});

describe('approvals on the Workers runtime, without an approval secret', () => {
  it('holds the message, lists it without links, and accepts no link', async () => {
    const hub = await start({ SETUP_TOKEN: TOKEN });
    try {
      const { calendar, finance } = await setUp(hub);
      const receipt = await send(calendar, 'Pay?');
      expect(receipt).toMatchObject({ status: 'held' });

      const listed = await hub.held();
      expect(listed).toMatchObject({ waiting: 1, links: false });
      expect(listed.held[0]).not.toHaveProperty('allow_url');
      expect(listed.held[0]).not.toHaveProperty('deny_url');

      const guess = `/approvals/${String(receipt['message_id'])}.allow.9999999999999.${'0'.repeat(64)}`;
      expect((await hub.workers.fetch(guess, { method: 'POST' })).status).toBe(404);
      expect((await call(finance, 'inbox'))['messages']).toEqual([]);
    } finally {
      await hub.workers.close();
    }
  }, 120_000);
});
