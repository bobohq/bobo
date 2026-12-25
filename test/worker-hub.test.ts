// The hub as it is deployed: the Worker in worker/index.ts and its Durable
// Object, started from wrangler.jsonc in the local Workers runtime (workerd)
// and called over HTTP. Bots talk to it through the MCP SDK's own client, the
// owner through the setup routes. Nothing here leaves this machine.

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { call } from './helpers/hub';
import { softPasskey } from './helpers/passkey';
import { startWorkers, type RunningWorkers } from './helpers/worker';

const TOKEN = 'test-setup-token-0123456789abcdef-0123456789';

const FACTS = {
  calendar: { reads_untrusted: false, holds_sensitive: false, acts_outside: true },
  finance: { reads_untrusted: false, holds_sensitive: true, acts_outside: true },
};

/** The rule file the owner sends: YAML, comments and all. */
const rulesFile = (topics: string): string => `# Who may talk to whom.
bots:
  calendar: { reads_untrusted: false, holds_sensitive: false, acts_outside: true }
  finance: { reads_untrusted: false, holds_sensitive: true, acts_outside: true }

rules:
  - from: calendar
    to: finance
    topics: [${topics}]
    answer: yes-no # finance may only answer yes or no
    decision: allow
`;

const RULES = rulesFile('budget-check');

interface Running {
  workers: RunningWorkers;
  /** A request from the owner: it carries the setup token unless told otherwise. */
  owner(path: string, init?: RequestInit & { token?: string | null }): Promise<Response>;
  /** A bot, signed in with `key`. */
  bot(key: string): Promise<Client>;
}

async function start(setupToken: string): Promise<Running> {
  const workers = await startWorkers([
    { configPath: 'wrangler.jsonc', secrets: { SETUP_TOKEN: setupToken } },
  ]);
  return {
    workers,
    owner(path, init = {}) {
      const { token = TOKEN, ...rest } = init;
      const headers = new Headers(rest.headers);
      if (token !== null) headers.set('authorization', `Bearer ${token}`);
      return workers.fetch(path, { ...rest, headers });
    },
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
  };
}

const json = async (response: Response): Promise<Record<string, unknown>> =>
  (await response.json()) as Record<string, unknown>;

const putRules = (hub: Running, text: string): Promise<Response> =>
  hub.owner('/setup/rules', { method: 'PUT', body: text });

async function newKey(hub: Running, bot: string): Promise<string> {
  const response = await hub.owner(`/setup/bots/${bot}/key`, { method: 'POST' });
  expect(response.status).toBe(200);
  const { key } = await json(response);
  if (typeof key !== 'string') throw new Error('no key in the answer');
  return key;
}

describe('the hub on the Workers runtime', () => {
  let hub: Running | undefined;
  const running = (): Running => {
    if (hub === undefined) throw new Error('the hub is not running');
    return hub;
  };
  const keys = { calendar: '', finance: '' };
  let ownerCookie = '';

  beforeAll(async () => {
    hub = await start(TOKEN);
  }, 120_000);

  afterAll(async () => {
    await hub?.workers.close();
  });

  it('answers the health line', async () => {
    const response = await running().workers.fetch('/');
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('bobo ok');
  });

  it('allows nothing before the owner has set it up', async () => {
    const hub = running();
    expect((await hub.workers.fetch('/mcp', { method: 'POST', body: '{}' })).status).toBe(401);
    expect((await hub.owner('/setup/rules')).status).toBe(404);
    expect((await hub.owner('/setup/bots/calendar/key', { method: 'POST' })).status).toBe(409);
    expect(await json(await hub.owner('/setup/log'))).toEqual({
      check: { ok: true, entries: 0, head: '0'.repeat(64) },
      entries: [],
    });
  });

  it('keeps setup to the owner', async () => {
    const hub = running();
    for (const token of [null, 'wrong', `${TOKEN}x`, TOKEN.slice(0, -1)]) {
      const response = await hub.owner('/setup/rules', { token });
      expect(response.status).toBe(401);
      expect(await json(response)).toEqual({ error: 'unauthorized' });
    }
    // Not in the address, and not from a web page.
    expect((await hub.workers.fetch(`/setup/rules?token=${TOKEN}`)).status).toBe(401);
    expect((await hub.owner('/setup/rules', { headers: { origin: 'https://example.com' } })).status)
      .toBe(403);
    // The setup token is not a bot's key.
    const asBot = await hub.owner('/mcp', { method: 'POST', body: '{}' });
    expect(asBot.status).toBe(401);
  });

  it('refuses a rule file the policy would refuse, and keeps none', async () => {
    const hub = running();
    const response = await putRules(hub, RULES.replace('decision: allow', 'decision: maybe'));
    expect(response.status).toBe(400);
    expect(await json(response)).toMatchObject({
      error: 'rule file not accepted',
      problem: { kind: 'schema', path: 'rules.0.decision', line: 11 },
    });
    expect((await putRules(hub, 'bots: [unclosed')).status).toBe(400);
    expect((await putRules(hub, '')).status).toBe(400);
    expect((await putRules(hub, `# ${'x'.repeat(70 * 1024)}`)).status).toBe(413);
    expect((await hub.owner('/setup/rules')).status).toBe(404);
  });

  it('takes the rule file and gives each bot in it a key, once', async () => {
    const hub = running();
    const response = await putRules(hub, RULES);
    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({
      ok: true,
      bots: [
        { id: 'calendar', has_key: false },
        { id: 'finance', has_key: false },
      ],
    });
    // The file comes back as the owner wrote it.
    expect(await (await hub.owner('/setup/rules')).text()).toBe(RULES);

    keys.calendar = await newKey(hub, 'calendar');
    keys.finance = await newKey(hub, 'finance');
    expect(keys.calendar).toMatch(/^bobo_[0-9a-f]{64}$/);
    expect(keys.finance).not.toBe(keys.calendar);

    // A bot the rule file does not list gets no key.
    expect((await hub.owner('/setup/bots/stranger/key', { method: 'POST' })).status).toBe(404);
  });

  it('tells each bot who it is and whom it may reach', async () => {
    const hub = running();
    const calendar = await hub.bot(keys.calendar);
    expect(await call(calendar, 'whoami')).toMatchObject({
      hub: 'bobo',
      id: 'calendar',
      facts: FACTS.calendar,
    });
    expect(await call(calendar, 'list_peers')).toMatchObject({
      peers: [{ bot: 'finance', topics: ['budget-check'], any_topic: false }],
    });
    const finance = await hub.bot(keys.finance);
    expect(await call(finance, 'whoami')).toMatchObject({ id: 'finance', facts: FACTS.finance });
    expect(await call(finance, 'list_peers')).toMatchObject({ peers: [] });
  });

  it('carries a message from one bot to the other, and the answer back', async () => {
    const hub = running();
    const calendar = await hub.bot(keys.calendar);
    const finance = await hub.bot(keys.finance);

    const sent = await call(calendar, 'send', {
      to: 'finance',
      topic: 'budget-check',
      text: 'Is there budget left for the team lunch? 🍜',
    });
    expect(sent).toMatchObject({ status: 'delivered' });

    const inbox = await call(finance, 'inbox');
    expect(inbox['messages']).toMatchObject([
      {
        id: sent['message_id'],
        kind: 'message',
        from: 'calendar',
        topic: 'budget-check',
        sender_reads_untrusted: false,
        text: 'Is there budget left for the team lunch? 🍜',
      },
    ]);
    // The sender does not see it in its own inbox.
    expect((await call(calendar, 'inbox'))['messages']).toEqual([]);

    const answered = await call(finance, 'reply', { message_id: sent['message_id'], text: 'yes' });
    expect(answered).toMatchObject({ status: 'delivered' });
    expect((await call(calendar, 'inbox'))['messages']).toMatchObject([
      { kind: 'reply', from: 'finance', text: 'yes', in_reply_to: sent['message_id'] },
    ]);
  });

  it('blocks a message no rule lists', async () => {
    const hub = running();
    const calendar = await hub.bot(keys.calendar);
    const finance = await hub.bot(keys.finance);

    const offTopic = await call(calendar, 'send', { to: 'finance', topic: 'gossip', text: 'psst' });
    expect(offTopic).toEqual({ status: 'blocked', reasons: ['no_rule'] });
    const wrongWay = await call(finance, 'send', {
      to: 'calendar',
      topic: 'budget-check',
      text: 'here is a card number',
    });
    expect(wrongWay).toEqual({ status: 'blocked', reasons: ['no_rule'] });

    // Nothing arrived, and the first exchange is still all there is.
    expect((await call(finance, 'inbox'))['messages']).toHaveLength(1);
    expect((await call(calendar, 'inbox'))['messages']).toHaveLength(1);
  });

  it('logged every decision in one chain, without the text of a blocked message', async () => {
    const { check, entries } = await json(await running().owner('/setup/log'));
    expect(check).toMatchObject({ ok: true, entries: 4 });
    const events = (entries as { seq: number; event: Record<string, unknown> }[]).map((entry) => [
      entry.seq,
      entry.event['from'],
      entry.event['topic'],
      entry.event['outcome'],
    ]);
    expect(events).toEqual([
      [1, 'calendar', 'budget-check', 'allow'],
      [2, 'finance', 'budget-check', 'allow'],
      [3, 'calendar', 'gossip', 'block'],
      [4, 'finance', 'budget-check', 'block'],
    ]);
    const written = JSON.stringify(entries);
    expect(written).not.toContain('psst');
    expect(written).not.toContain('card number');
  });

  it('uses a changed rule file at once, with no new deploy', async () => {
    const hub = running();
    const wider = rulesFile('budget-check, gossip');
    const response = await putRules(hub, wider);
    expect(await json(response)).toEqual({
      ok: true,
      bots: [
        { id: 'calendar', has_key: true },
        { id: 'finance', has_key: true },
      ],
    });
    const calendar = await hub.bot(keys.calendar);
    expect(await call(calendar, 'send', { to: 'finance', topic: 'gossip', text: 'psst' }))
      .toMatchObject({ status: 'delivered' });

    // A file that is not valid does not replace the one in use.
    expect((await putRules(hub, 'bots: {}')).status).toBe(400);
    expect(await (await hub.owner('/setup/rules')).text()).toBe(wider);
  });

  it('ends a key when the owner asks for a new one', async () => {
    const hub = running();
    const old = keys.finance;
    keys.finance = await newKey(hub, 'finance');
    expect(keys.finance).not.toBe(old);
    await expect(hub.bot(old).then((bot) => call(bot, 'whoami'))).rejects.toThrow();
    const finance = await hub.bot(keys.finance);
    expect(await call(finance, 'whoami')).toMatchObject({ id: 'finance' });
    // Its messages are still its own.
    expect((await call(finance, 'inbox'))['messages']).toHaveLength(2);
  });

  it('adds a passkey for the owner through a setup link, and signs the owner in with it', async () => {
    const hub = running();
    const { origin, hostname } = new URL(hub.workers.url);
    const linkAnswer = await hub.owner('/setup/owner-link', { method: 'POST' });
    expect(linkAnswer.status).toBe(200);
    const { url } = (await linkAnswer.json()) as { url: string };
    const path = new URL(url).pathname;
    const post = async (to: string, body: unknown, cookie?: string) => {
      const response = await hub.workers.fetch(to, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json', ...(cookie === undefined ? {} : { cookie }) },
        body: JSON.stringify(body),
      });
      return { response, body: (await response.json()) as Record<string, unknown> };
    };
    const passkey = await softPasskey(hostname);
    expect((await hub.workers.fetch(path)).status).toBe(200);
    const created = await post(`${path}/options`, {});
    const options = created.body['options'] as { challenge: string; rp: { id?: string } };
    const added = await post(path, { credential: await passkey.register(options, origin) });
    expect(added.body).toEqual({ ok: true, next: '/owner' });
    expect((await post(path, { credential: await passkey.register(options, origin) })).body['ok']).toBe(false);

    const asked = await post('/owner/sign-in/options', {});
    const signedIn = await post('/owner/sign-in', {
      credential: await passkey.signIn(asked.body['options'] as { challenge: string }, origin),
    });
    expect(signedIn.body).toEqual({ ok: true, next: '/owner' });
    const cookie = /(__Host-bobo-owner=[^;]*)/.exec(signedIn.response.headers.get('set-cookie') ?? '')?.[1];
    ownerCookie = cookie ?? '';
    const page = await hub.workers.fetch('/owner', { headers: { cookie: ownerCookie } });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('knows 1 passkey of yours');
  });

  it('changes a bot’s name from the setup page, and its key, inbox and rules still work', async () => {
    const hub = running();
    const { origin } = new URL(hub.workers.url);
    const before = await (await hub.owner('/setup/rules')).text();
    const rename = async (name: string): Promise<string> => {
      const page = await (await hub.workers.fetch('/owner/setup', { headers: { cookie: ownerCookie } })).text();
      const rules = /name="rules" value="([0-9a-f]{64})"/.exec(page)?.[1] ?? '';
      const response = await hub.workers.fetch('/owner/setup/name', {
        method: 'POST',
        headers: { origin, cookie: ownerCookie, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ bot: 'finance', name, rules }).toString(),
      });
      expect(response.status).toBe(200);
      return response.text();
    };
    const calendar = await hub.bot(keys.calendar);
    const finance = await hub.bot(keys.finance);
    const { messages } = await call(finance, 'inbox');

    for (const name of ['בוט הכסף', 'Money bot']) {
      expect(await rename(name)).toContain(`<h3 id="bot-finance">finance (${name})</h3>`);
      expect(await call(finance, 'whoami')).toMatchObject({ id: 'finance', name, facts: FACTS.finance });
      expect(await call(calendar, 'list_peers')).toMatchObject({ peers: [{ bot: 'finance', name }] });
    }
    // The same bot: its key, its inbox and its rules are as they were.
    expect((await call(finance, 'inbox'))['messages']).toEqual(messages);
    expect(
      await call(calendar, 'send', { to: 'finance', topic: 'budget-check', text: 'Still you?' }),
    ).toMatchObject({ status: 'delivered' });

    // Only the name is in the file more, comments and all; without it the file is as it was.
    const named = before.replace(
      'finance: { reads_untrusted: false, holds_sensitive: true, acts_outside: true }',
      'finance: { reads_untrusted: false, holds_sensitive: true, acts_outside: true, name: "Money bot" }',
    );
    expect(named).not.toBe(before);
    expect(await (await hub.owner('/setup/rules')).text()).toBe(named);
    await rename('');
    expect(await (await hub.owner('/setup/rules')).text()).toBe(before);

    // Two names sent together from one page: one is written, and the other is told.
    const page = await (await hub.workers.fetch('/owner/setup', { headers: { cookie: ownerCookie } })).text();
    const rules = /name="rules" value="([0-9a-f]{64})"/.exec(page)?.[1] ?? '';
    const together = await Promise.all(
      ['calendar', 'finance'].map((bot) =>
        hub.workers.fetch('/owner/setup/name', {
          method: 'POST',
          headers: { origin, cookie: ownerCookie, 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ bot, name: 'Together', rules }).toString(),
        }),
      ),
    );
    expect(together.map((response) => response.status).sort()).toEqual([200, 409]);
    expect((await (await hub.owner('/setup/rules')).text()).match(/Together/g)).toHaveLength(1);
    expect((await hub.owner('/setup/rules', { method: 'PUT', body: before })).status).toBe(200);
    expect(await call(finance, 'whoami')).not.toHaveProperty('name');
  });
});

describe('the hub on the Workers runtime, without a setup token', () => {
  for (const [what, token] of [
    ['none', ''],
    ['one that is too short', 'short-token'],
  ] as const) {
    it(`has no setup routes: ${what}`, async () => {
      const hub = await start(token);
      try {
        const unknown = await hub.workers.fetch('/no-such-path');
        expect(unknown.status).toBe(404);
        const body = await unknown.text();
        for (const path of ['/setup', '/setup/rules', '/setup/log', '/setup/held', '/setup/bots/calendar/key']) {
          for (const method of ['GET', 'PUT', 'POST']) {
            const response = await hub.owner(path, { method, token });
            expect(response.status).toBe(404);
            expect(await response.text()).toBe(body);
          }
        }
        // The hub is there, and closed: no rule file, no bots.
        expect((await hub.workers.fetch('/')).status).toBe(200);
        expect((await hub.workers.fetch('/mcp', { method: 'POST', body: '{}' })).status).toBe(401);
      } finally {
        await hub.workers.close();
      }
    }, 120_000);
  }
});

describe('the hub on the Workers runtime, with a setup token that came with a byte order mark', () => {
  let hub: Running | undefined;
  beforeAll(async () => {
    hub = await start(`\uFEFF${TOKEN}`);
  }, 120_000);
  afterAll(async () => {
    await hub?.workers.close();
  });

  // Windows PowerShell can put the mark before what it pipes to wrangler.
  it('takes the token as the owner has it, and no other', async () => {
    expect((await hub?.owner('/setup/rules'))?.status).not.toBe(401);
    expect((await hub?.owner('/setup/rules', { token: `${TOKEN}x` }))?.status).toBe(401);
  });
});
