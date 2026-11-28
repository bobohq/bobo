// The owner's setup routes: closed without a token, closed to everyone but
// the owner with one, and never a way around the rule file or the keys.
//
// These run on Node with the in-memory store. The same routes are driven on
// the Workers runtime in worker-hub.test.ts.

import { describe, expect, it } from 'vitest';

import { createHub, identify } from '../src/hub/index';
import { createSetup, MIN_SETUP_TOKEN_LENGTH } from '../src/hub/setup';
import { MemoryStore } from '../src/store/index';

const TOKEN = 'owner-setup-token-0123456789abcdef-0123456789';

const RULES = `bots:
  calendar: { reads_untrusted: false, holds_sensitive: false, acts_outside: true }
  finance: { reads_untrusted: false, holds_sensitive: true, acts_outside: true }
rules:
  - { from: calendar, to: finance, topics: [budget-check], answer: yes-no, decision: allow }
`;

interface TestSetup {
  store: MemoryStore;
  /** The rule file in use, as the routes left it. */
  rules: () => string | undefined;
  /** How often a rule file was written. */
  writes: () => number;
  /** A request from the owner: it carries the setup token unless told otherwise. */
  request: (path: string, init?: RequestInit & { token?: string | null }) => Promise<Response>;
}

/** A setup with the owner's token and no rule file, unless `given` says otherwise. */
function setup(given: { token?: string | undefined; rules?: string } = {}): TestSetup {
  const store = new MemoryStore();
  // `token: undefined` means a hub that was given no token at all.
  const token = 'token' in given ? given.token : TOKEN;
  let text = given.rules;
  let writes = 0;
  const app = createSetup({
    store,
    token,
    readRules: () => text,
    writeRules: (next) => {
      text = next;
      writes += 1;
    },
  });
  return {
    store,
    rules: () => text,
    writes: () => writes,
    request: async (path, init = {}) => {
      const { token: sent = TOKEN, ...rest } = init;
      const headers = new Headers(rest.headers);
      if (sent !== null) headers.set('authorization', `Bearer ${sent}`);
      return app.fetch(new Request(`http://hub.test${path}`, { ...rest, headers }));
    },
  };
}

const json = async (response: Response): Promise<Record<string, unknown>> =>
  (await response.json()) as Record<string, unknown>;

const PATHS: [string, string][] = [
  ['GET', '/setup'],
  ['GET', '/setup/'],
  ['GET', '/setup/rules'],
  ['PUT', '/setup/rules'],
  ['POST', '/setup/bots/calendar/key'],
  ['GET', '/setup/log'],
];

describe('setup: without a usable token there are no setup routes', () => {
  const unusable: [string, string | undefined][] = [
    ['no token', undefined],
    ['an empty token', ''],
    ['a token one character too short', 'x'.repeat(MIN_SETUP_TOKEN_LENGTH - 1)],
    ['a token too long to be one', 'x'.repeat(2000)],
  ];
  for (const [what, token] of unusable) {
    it(what, async () => {
      const { request, store, writes } = setup({ token, rules: RULES });
      const unknown = await request('/setup/no-such-path');
      expect(unknown.status).toBe(404);
      const body = await unknown.text();
      for (const [method, path] of PATHS) {
        // Even a request that carries the very same value is turned away.
        const sent = token === undefined || token === '' ? null : token;
        const response = await request(path, { method, token: sent, body: null });
        expect(response.status).toBe(404);
        expect(await response.text()).toBe(body);
      }
      expect(await store.listBots()).toEqual([]);
      expect(writes()).toBe(0);
    });
  }

  it('answers like the hub does for a path it does not have', async () => {
    const hub = createHub({ store: new MemoryStore(), loadRules: () => ({}) });
    const fromHub = await hub.fetch(new Request('http://hub.test/no-such-path'));
    const fromSetup = await setup({ token: undefined }).request('/setup/rules', { token: null });
    expect(fromSetup.status).toBe(fromHub.status);
    expect(await fromSetup.json()).toEqual(await fromHub.json());
  });
});

describe('setup: only the owner gets in', () => {
  it('refuses a missing or wrong token on every route, and does nothing', async () => {
    const { request, store, rules, writes } = setup({ rules: RULES });
    const wrong = [null, '', 'wrong', `${TOKEN}x`, TOKEN.slice(0, -1), TOKEN.toUpperCase()];
    for (const token of wrong) {
      for (const [method, path] of PATHS) {
        const response = await request(path, {
          method,
          token,
          body: method === 'PUT' ? 'bots: {}' : null,
        });
        expect(response.status).toBe(401);
        expect(response.headers.get('www-authenticate')).toBe('Bearer');
        expect(await response.json()).toEqual({ error: 'unauthorized' });
      }
    }
    expect(await store.listBots()).toEqual([]);
    expect(rules()).toBe(RULES);
    expect(writes()).toBe(0);
  });

  it('reads the token from the Authorization header and from nowhere else', async () => {
    const { request } = setup({ rules: RULES });
    const elsewhere: [string, RequestInit][] = [
      [`/setup/rules?token=${TOKEN}`, {}],
      [`/setup/rules?authorization=Bearer%20${TOKEN}`, {}],
      ['/setup/rules', { headers: { 'x-setup-token': TOKEN } }],
      ['/setup/rules', { headers: { cookie: `token=${TOKEN}` } }],
      ['/setup/rules', { headers: { authorization: `Basic ${TOKEN}` } }],
      ['/setup/rules', { headers: { authorization: TOKEN } }],
    ];
    for (const [path, init] of elsewhere) {
      expect((await request(path, { ...init, token: null })).status).toBe(401);
    }
    expect((await request('/setup/rules')).status).toBe(200);
  });

  it('refuses a request from a web page, even with the token', async () => {
    const { request } = setup({ rules: RULES });
    const response = await request('/setup/rules', { headers: { origin: 'https://example.com' } });
    expect(response.status).toBe(403);
  });

  it("does not take a bot's key for the token, nor the token for a bot's key", async () => {
    const { request, store } = setup({ rules: RULES });
    const { key } = await json(await request('/setup/bots/calendar/key', { method: 'POST' }));
    if (typeof key !== 'string') throw new Error('no key');
    expect((await request('/setup/rules', { token: key })).status).toBe(401);
    expect(await identify(store, TOKEN)).toBeUndefined();
  });

  it('tells no cache to keep an answer', async () => {
    const { request } = setup({ rules: RULES });
    const calls: [string, string][] = [...PATHS, ['GET', '/setup/no-such-path']];
    for (const [method, path] of calls) {
      const body = method === 'PUT' ? RULES : null;
      expect((await request(path, { method, body })).headers.get('cache-control')).toBe('no-store');
    }
    const refused = await request('/setup/rules', { token: 'wrong' });
    expect(refused.headers.get('cache-control')).toBe('no-store');
  });
});

describe('setup: the rule file', () => {
  it('says so when there is none yet', async () => {
    const { request } = setup();
    expect((await request('/setup/rules')).status).toBe(404);
    expect((await request('/setup/bots/calendar/key', { method: 'POST' })).status).toBe(409);
  });

  it('puts a rule file in use and gives it back as it was written', async () => {
    const { request, rules } = setup();
    const text = `# my rules\n${RULES}`;
    const response = await request('/setup/rules', { method: 'PUT', body: text });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      bots: [
        { id: 'calendar', has_key: false },
        { id: 'finance', has_key: false },
      ],
    });
    expect(rules()).toBe(text);
    const read = await request('/setup/rules');
    expect(read.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(read.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await read.text()).toBe(text);
  });

  it('reads JSON too, because JSON is YAML', async () => {
    const { request } = setup();
    const body = JSON.stringify({
      bots: { solo: { reads_untrusted: false, holds_sensitive: false, acts_outside: false } },
      rules: [],
    });
    expect((await request('/setup/rules', { method: 'PUT', body })).status).toBe(200);
  });

  it('refuses a file with a problem, says where, and keeps the one in use', async () => {
    const { request, rules, writes } = setup({ rules: RULES });
    const refused: [string, number, string][] = [
      [RULES.replace('decision: allow', 'decision: maybe'), 400, 'schema'],
      ['bots: [unclosed', 400, 'syntax'],
      ['', 400, 'syntax'],
      ['a: &x 1\nb: *x', 400, 'unsupported'],
      [`# ${'x'.repeat(70 * 1024)}\n${RULES}`, 413, 'too_large'],
    ];
    for (const [body, status, kind] of refused) {
      const response = await request('/setup/rules', { method: 'PUT', body });
      expect(response.status).toBe(status);
      const answer = await json(response);
      expect(answer).toMatchObject({ error: 'rule file not accepted', problem: { kind } });
      expect(typeof (answer['problem'] as { message?: unknown }).message).toBe('string');
    }
    expect(rules()).toBe(RULES);
    expect(writes()).toBe(0);
  });

  it('refuses an oversized file by its stated length, before reading it', async () => {
    const { request, writes } = setup();
    const response = await request('/setup/rules', {
      method: 'PUT',
      body: RULES,
      headers: { 'content-length': String(10 * 1024 * 1024) },
    });
    expect(response.status).toBe(413);
    expect(writes()).toBe(0);
  });

  it("brings a registered bot's facts in line with a changed file, and keeps its key", async () => {
    const { request, store } = setup({ rules: RULES });
    const { key } = await json(await request('/setup/bots/finance/key', { method: 'POST' }));
    if (typeof key !== 'string') throw new Error('no key');
    const before = await store.getBot('finance');
    expect(before?.facts.reads_untrusted).toBe(false);

    const changed = RULES.replace(
      'finance: { reads_untrusted: false',
      'finance: { reads_untrusted: true',
    );
    const response = await request('/setup/rules', { method: 'PUT', body: changed });
    expect(await response.json()).toEqual({
      ok: true,
      bots: [
        { id: 'calendar', has_key: false },
        { id: 'finance', has_key: true },
      ],
    });
    const after = await store.getBot('finance');
    expect(after?.facts).toEqual({
      reads_untrusted: true,
      holds_sensitive: true,
      acts_outside: true,
    });
    expect(after?.key_hash).toBe(before?.key_hash);
    expect(await identify(store, key)).toMatchObject({ id: 'finance' });
    // A bot without a key is not registered by a rule file alone.
    expect(await store.getBot('calendar')).toBeUndefined();
  });
});

describe('setup: keys', () => {
  it('gives a bot in the rule file a key that signs it in, with the facts from the file', async () => {
    const { request, store } = setup({ rules: RULES });
    const response = await request('/setup/bots/finance/key', { method: 'POST' });
    expect(response.status).toBe(200);
    const answer = await json(response);
    expect(answer).toEqual({ bot: 'finance', key: answer['key'] });
    expect(answer['key']).toMatch(/^bobo_[0-9a-f]{64}$/);
    expect(await identify(store, answer['key'] as string)).toEqual({
      id: 'finance',
      facts: { reads_untrusted: false, holds_sensitive: true, acts_outside: true },
    });
  });

  it('stores the hash of a key, never the key', async () => {
    const { request, store } = setup({ rules: RULES });
    const { key } = await json(await request('/setup/bots/finance/key', { method: 'POST' }));
    if (typeof key !== 'string') throw new Error('no key');
    const kept = JSON.stringify([await store.listBots(), await store.readLog()]);
    expect(kept).not.toContain(key);
    expect(kept).not.toContain(key.slice('bobo_'.length));
    expect(kept).not.toContain(TOKEN);
  });

  it('ends the old key when it gives a new one', async () => {
    const { request, store } = setup({ rules: RULES });
    const first = (await json(await request('/setup/bots/finance/key', { method: 'POST' })))['key'];
    const second = (await json(await request('/setup/bots/finance/key', { method: 'POST' })))[
      'key'
    ];
    expect(second).not.toBe(first);
    expect(await identify(store, first as string)).toBeUndefined();
    expect(await identify(store, second as string)).toMatchObject({ id: 'finance' });
    expect(await store.listBots()).toHaveLength(1);
  });

  it('gives no key for a bot the rule file does not list', async () => {
    const { request, store } = setup({ rules: RULES });
    const ids = ['stranger', 'Finance', 'finance%20', '%00', 'a'.repeat(33), 'finance.json'];
    for (const id of ids) {
      const response = await request(`/setup/bots/${id}/key`, { method: 'POST' });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: 'no such bot in the rule file' });
    }
    // An address that walks out of the route is not this route at all.
    for (const id of ['..', '%2e%2e', 'finance/..', 'finance/extra']) {
      expect((await request(`/setup/bots/${id}/key`, { method: 'POST' })).status).toBe(404);
    }
    expect(await store.listBots()).toEqual([]);
  });

  it('gives no key over GET', async () => {
    const { request, store } = setup({ rules: RULES });
    expect((await request('/setup/bots/finance/key')).status).toBe(404);
    expect(await store.listBots()).toEqual([]);
  });

  it('gives no key while the stored rule file cannot be read', async () => {
    const { request, store } = setup({ rules: 'bots: [broken' });
    expect((await request('/setup/bots/finance/key', { method: 'POST' })).status).toBe(409);
    expect(await store.listBots()).toEqual([]);
  });
});

describe('setup: the log', () => {
  it('returns the log and says whether its chain holds', async () => {
    const { request, store } = setup({ rules: RULES });
    const entry = await store.appendLog({
      type: 'decision',
      at: '2026-12-01T10:00:00.000Z',
      kind: 'message',
      from: 'calendar',
      to: 'finance',
      topic: 'gossip',
      outcome: 'block',
      reasons: [{ code: 'no_rule' }],
    });
    expect(await json(await request('/setup/log'))).toEqual({
      check: { ok: true, entries: 1, head: entry.hash },
      entries: [entry],
    });
  });
});

describe('setup: when something fails inside', () => {
  it('says nothing about it', async () => {
    const app = createSetup({
      store: new MemoryStore(),
      token: TOKEN,
      readRules: () => {
        throw new Error('secret detail');
      },
      writeRules: () => undefined,
    });
    const response = await app.fetch(
      new Request('http://hub.test/setup/rules', { headers: { authorization: `Bearer ${TOKEN}` } }),
    );
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'internal error' });
  });
});
