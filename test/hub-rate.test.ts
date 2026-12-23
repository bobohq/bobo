// Rate limits. A bot that sends too often is blocked, and only the first
// block of a window is logged. Asking for a sign-in prompt before signing in
// is limited for the address it came from and for the hub. A count never has
// more than one record per limit and subject, and a refused use writes
// nothing after the first.

import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  addressSubject,
  BOT_PER_HOUR,
  BOT_PER_MINUTE,
  DEFAULT_RATE_LIMITS,
  OPEN_PER_ADDRESS,
  OPEN_PER_HUB,
  submit,
  take,
  takeOpen,
  type Caller,
  type Limit,
  type PipelineDeps,
  type RateLimits,
} from '../src/hub/index';
import { OWNER_PATH } from '../src/hub/owner';
import { evaluate, type RuleFile } from '../src/policy/index';
import { MemoryStore, SqlStore, verifyLog, type Store } from '../src/store/index';
import { startHub } from './helpers/hub';
import { openSqlite } from './helpers/sqlite';
import { pipelineOnly } from './helpers/log';

const START = Date.parse('2026-12-01T10:00:00.000Z');
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

const adapters: [string, () => Store][] = [
  ['memory', () => new MemoryStore()],
  ['sql', () => new SqlStore(openSqlite())],
];

const THREE: Limit = { name: 'test', max: 3, windowMs: MINUTE };
const ONE_HOUR_FIVE: Limit = { name: 'test-hour', max: 5, windowMs: HOUR };

const rateRecords = async (store: Store, now: number) =>
  (await store.kvList('rate:', now, { limit: 1000 })).map((entry) => entry.key);

for (const [name, make] of adapters) {
  describe(`take, in the ${name} store`, () => {
    it('allows max uses in a window, then refuses until the next window', async () => {
      const store = make();
      const use = [{ limit: THREE, subject: 'a' }];
      for (let n = 0; n < 3; n += 1) expect(await take(store, START, use)).toEqual({ ok: true });
      expect(await take(store, START + 59_999, use)).toEqual({
        ok: false,
        limit: THREE,
        retryAt: START + MINUTE,
        first: true,
      });
      expect(await take(store, START + 59_999, use)).toMatchObject({ ok: false, first: false });
      expect(await take(store, START + MINUTE, use)).toEqual({ ok: true });
    });

    it('counts each subject on its own', async () => {
      const store = make();
      for (let n = 0; n < 3; n += 1) await take(store, START, [{ limit: THREE, subject: 'a' }]);
      expect((await take(store, START, [{ limit: THREE, subject: 'a' }])).ok).toBe(false);
      expect((await take(store, START, [{ limit: THREE, subject: 'b' }])).ok).toBe(true);
    });

    it('counts against every limit or none: a refused use leaves the others as they were', async () => {
      const store = make();
      const both = [
        { limit: THREE, subject: 'a' },
        { limit: ONE_HOUR_FIVE, subject: 'hub' },
      ];
      for (let n = 0; n < 3; n += 1) expect((await take(store, START, both)).ok).toBe(true);
      // The minute is full: the hour must not be counted for the refused tries.
      for (let n = 0; n < 10; n += 1) expect((await take(store, START, both)).ok).toBe(false);
      expect((await take(store, START + MINUTE, both)).ok).toBe(true);
      expect((await take(store, START + MINUTE, both)).ok).toBe(true);
      // 3 + 2 = 5: now the hour is full, and says so, whatever the minute.
      expect(await take(store, START + 2 * MINUTE, both)).toMatchObject({ ok: false, limit: ONE_HOUR_FIVE });
    });

    it('does not count an earlier limit when a later one is full', async () => {
      const store = make();
      const hub = { limit: ONE_HOUR_FIVE, subject: 'hub' };
      for (let n = 0; n < 5; n += 1) await take(store, START, [hub]);
      for (let n = 0; n < 5; n += 1) {
        expect(await take(store, START, [{ limit: THREE, subject: 'b' }, hub])).toMatchObject({
          ok: false,
          limit: ONE_HOUR_FIVE,
        });
      }
      for (let n = 0; n < 3; n += 1) expect((await take(store, START, [{ limit: THREE, subject: 'b' }])).ok).toBe(true);
    });

    it('names the full limit that ends last, so that waiting it out makes room', async () => {
      const store = make();
      const both = [
        { limit: THREE, subject: 'a' },
        { limit: { ...ONE_HOUR_FIVE, max: 3 }, subject: 'a' },
      ];
      for (let n = 0; n < 3; n += 1) await take(store, START, both);
      const refused = await take(store, START, both);
      expect(refused).toMatchObject({ ok: false, limit: { name: 'test-hour' }, retryAt: START + HOUR, first: true });
      expect(await take(store, START, both)).toMatchObject({ limit: { name: 'test-hour' }, first: false });
      expect(await take(store, START + HOUR, both)).toEqual({ ok: true });
    });

    it('keeps one record per limit and subject, however many windows pass', async () => {
      const store = make();
      for (let minute = 0; minute < 50; minute += 1) {
        for (let n = 0; n < 5; n += 1) await take(store, START + minute * MINUTE, [{ limit: THREE, subject: 'a' }]);
      }
      expect(await rateRecords(store, START + 49 * MINUTE)).toEqual(['rate:test:a']);
    });

    it('writes nothing for a refused use after the first of its window', async () => {
      const store = make();
      const use = [{ limit: THREE, subject: 'a' }];
      for (let n = 0; n < 4; n += 1) await take(store, START, use);
      const writes: string[] = [];
      const put = store.kvPut.bind(store);
      store.kvPut = (key, value, expiresAt) => {
        writes.push(key);
        return put(key, value, expiresAt);
      };
      for (let n = 0; n < 20; n += 1) await take(store, START, use);
      expect(writes).toEqual([]);
    });

    it('lets the record go when its window ends', async () => {
      const store = make();
      await take(store, START, [{ limit: THREE, subject: 'a' }]);
      expect(await rateRecords(store, START + MINUTE - 1)).toEqual(['rate:test:a']);
      expect(await rateRecords(store, START + MINUTE)).toEqual([]);
    });

    it('treats a record it cannot read as full', async () => {
      const store = make();
      await store.kvPut('rate:test:a', 'not a count', START + MINUTE);
      expect((await take(store, START, [{ limit: THREE, subject: 'a' }])).ok).toBe(false);
      await store.kvPut('rate:test:a', `${String(Math.floor(START / MINUTE))}:-5:0`, START + MINUTE);
      expect((await take(store, START, [{ limit: THREE, subject: 'a' }])).ok).toBe(false);
    });

    it('gives the last place to one of many uses that arrive together', async () => {
      const store = make();
      const results = await Promise.all(
        Array.from({ length: 20 }, () => take(store, START, [{ limit: THREE, subject: 'a' }])),
      );
      expect(results.filter((result) => result.ok)).toHaveLength(3);
      expect(results.filter((result) => !result.ok && result.first)).toHaveLength(1);
    });
  });
}

describe('the limits the hub uses', () => {
  it('are the ones the docs give', () => {
    expect(BOT_PER_MINUTE).toMatchObject({ max: 30, windowMs: MINUTE });
    expect(BOT_PER_HOUR).toMatchObject({ max: 300, windowMs: HOUR });
    expect(OPEN_PER_ADDRESS).toMatchObject({ max: 20, windowMs: 10 * MINUTE });
    expect(OPEN_PER_HUB).toMatchObject({ max: 200, windowMs: HOUR });
    expect(DEFAULT_RATE_LIMITS).toEqual({
      botPerMinute: BOT_PER_MINUTE,
      botPerHour: BOT_PER_HOUR,
      openPerAddress: OPEN_PER_ADDRESS,
      openPerHub: OPEN_PER_HUB,
    });
    const architecture = readFileSync('ARCHITECTURE.md', 'utf8');
    expect(architecture).toContain('| `send` and `reply` | the bot | 30 a minute, and 300 an hour | blocked with `rate_limited` |');
    expect(architecture).toContain('| the address it came from | 20 in 10 minutes |');
    expect(architecture).toContain('| the hub as a whole | 200 an hour |');
    expect(readFileSync('SECURITY.md', 'utf8')).toContain(
      'limited to 20 in 10 minutes for an address and 200 an hour for the hub',
    );
    expect(readFileSync('site/docs/limits/index.html', 'utf8')).toContain(
      'A bot can send 30 messages a minute and 300 an hour.',
    );
  });

  it('never keep an address, only its hash', async () => {
    const store = new MemoryStore();
    await takeOpen(store, DEFAULT_RATE_LIMITS, START, '203.0.113.9');
    const keys = await rateRecords(store, START);
    expect(keys).toHaveLength(2);
    expect(keys.join(' ')).not.toContain('203.0.113.9');
    expect(keys).toContain(`rate:open-address:${String(await addressSubject('203.0.113.9'))}`);
    expect(await addressSubject(undefined)).toBeUndefined();
    expect(await addressSubject('')).toBeUndefined();
  });
});

// A bot's sends, through the pipeline with the real policy.

const BOTS = {
  instinct: { reads_untrusted: false, holds_sensitive: false, acts_outside: false },
  grok: { reads_untrusted: false, holds_sensitive: true, acts_outside: true },
  muse: { reads_untrusted: false, holds_sensitive: false, acts_outside: false },
};
type BotName = keyof typeof BOTS;

const RULES = {
  bots: BOTS,
  rules: [
    { from: 'instinct', to: 'grok', topics: ['ping'], decision: 'allow' },
    { from: 'muse', to: 'grok', topics: ['ping'], decision: 'allow' },
  ],
} satisfies RuleFile;

const SMALL: RateLimits = {
  ...DEFAULT_RATE_LIMITS,
  botPerMinute: { name: 'bot-minute', max: 3, windowMs: MINUTE },
  botPerHour: { name: 'bot-hour', max: 5, windowMs: HOUR },
};

async function pipeline(rateLimits?: RateLimits) {
  const store = new MemoryStore();
  for (const id of Object.keys(BOTS) as BotName[]) {
    await store.putBot({ id, key_hash: id.padEnd(64, '0'), facts: BOTS[id] });
  }
  const clock = { now: START };
  let count = 0;
  const deps: PipelineDeps = {
    store,
    loadRules: () => RULES,
    evaluate,
    now: () => new Date(clock.now),
    newId: () => {
      count += 1;
      return `msg-${String(count)}`;
    },
    maxTextBytes: 1000,
    holdMs: HOUR,
    ...(rateLimits === undefined ? {} : { rateLimits }),
  };
  const caller = (id: BotName): Caller => ({ id, facts: BOTS[id] });
  let sends = 0;
  // Words of their own: the same message twice within minutes is one message.
  const send = (from: BotName, to: unknown = 'grok') =>
    submit(deps, caller(from), { kind: 'message', to, topic: 'ping', text: `hello ${String((sends += 1))}` });
  return { store, clock, deps, caller, send };
}

describe("a bot's rate limit", () => {
  it('blocks the 31st send in a minute with rate_limited, by default', async () => {
    const { send } = await pipeline();
    for (let n = 0; n < 30; n += 1) expect((await send('instinct')).status).toBe('delivered');
    expect(await send('instinct')).toEqual({
      status: 'blocked',
      reasons: ['rate_limited'],
      retry_after_seconds: 60,
    });
  });

  it('logs the first block of a window and no more, and the log stays whole', async () => {
    const { store, send } = await pipeline(SMALL);
    for (let n = 0; n < 3; n += 1) await send('instinct');
    for (let n = 0; n < 50; n += 1) expect((await send('instinct')).reasons).toEqual(['rate_limited']);
    const log = pipelineOnly(await store.readLog());
    expect(log).toHaveLength(4);
    expect(log[3]?.event).toMatchObject({
      type: 'decision',
      from: 'instinct',
      to: 'grok',
      topic: 'ping',
      outcome: 'block',
      reasons: [{ code: 'rate_limited', limit: 3, window_seconds: 60 }],
    });
    expect(await verifyLog(log)).toMatchObject({ ok: true });
  });

  it('names in the log only a receiver the hub can name, and for a reply the bot it answers', async () => {
    const last = async (store: Store) => (pipelineOnly(await store.readLog())).at(-1)?.event;

    const odd = await pipeline(SMALL);
    for (let n = 0; n < 3; n += 1) await odd.send('instinct');
    await odd.send('instinct', 'Not a bot <b>');
    expect(await last(odd.store)).toMatchObject({ to: null, topic: null, reasons: [{ code: 'rate_limited' }] });

    // A well-formed id that no bot here has is a name a bot made up.
    const made = await pipeline(SMALL);
    for (let n = 0; n < 3; n += 1) await made.send('instinct');
    await made.send('instinct', 'nobody');
    expect(await last(made.store)).toMatchObject({ to: null, topic: null, reasons: [{ code: 'rate_limited' }] });

    const answers = await pipeline(SMALL);
    const { message_id } = await answers.send('instinct');
    const reply = (id: unknown) =>
      submit(answers.deps, answers.caller('grok'), { kind: 'reply', in_reply_to: id, text: 'yes' });
    for (let n = 0; n < 3; n += 1) await reply('nothing');
    expect(await reply(message_id)).toEqual({ status: 'blocked', reasons: ['rate_limited'], retry_after_seconds: 60 });
    expect(await last(answers.store)).toMatchObject({
      kind: 'reply',
      from: 'grok',
      to: 'instinct',
      topic: 'ping',
      in_reply_to: message_id,
    });

    // A message the bot did not receive is not named, neither to it nor in the log.
    const theirs = await pipeline(SMALL);
    const sent = await theirs.send('instinct');
    for (let n = 0; n < 4; n += 1) {
      await submit(theirs.deps, theirs.caller('muse'), { kind: 'reply', in_reply_to: sent.message_id, text: 'yes' });
    }
    expect(await last(theirs.store)).toMatchObject({ from: 'muse', to: null, reasons: [{ code: 'rate_limited' }] });
  });

  it('stores nothing that a limited bot sent', async () => {
    const { store, send } = await pipeline(SMALL);
    for (let n = 0; n < 10; n += 1) await send('instinct');
    expect(await store.listInbox('grok', { limit: 100 })).toHaveLength(3);
  });

  it('counts every try, a broken one too, and replies as well as messages', async () => {
    const { deps, caller, send, clock } = await pipeline(SMALL);
    await send('instinct', 'Not A Bot');
    await send('instinct', 'nobody');
    const sent = await send('instinct');
    expect(sent.status).toBe('delivered');
    expect((await send('instinct')).reasons).toEqual(['rate_limited']);

    clock.now += MINUTE;
    const id = sent.message_id;
    for (let n = 0; n < 3; n += 1) {
      await submit(deps, caller('grok'), { kind: 'reply', in_reply_to: 'nothing', text: 'x' });
    }
    expect((await submit(deps, caller('grok'), { kind: 'reply', in_reply_to: id, text: 'yes' })).reasons).toEqual([
      'rate_limited',
    ]);
  });

  it('limits each bot on its own', async () => {
    const { send } = await pipeline(SMALL);
    for (let n = 0; n < 4; n += 1) await send('instinct');
    expect((await send('instinct')).status).toBe('blocked');
    expect((await send('muse')).status).toBe('delivered');
  });

  it('makes room in the next minute, until the hour is full', async () => {
    const { store, send, clock } = await pipeline(SMALL);
    for (let n = 0; n < 4; n += 1) await send('instinct');
    clock.now += MINUTE;
    expect((await send('instinct')).status).toBe('delivered');
    expect((await send('instinct')).status).toBe('delivered');
    clock.now += MINUTE;
    expect(await send('instinct')).toEqual({
      status: 'blocked',
      reasons: ['rate_limited'],
      // The hour that is full began at START.
      retry_after_seconds: 58 * 60,
    });
    const last = (pipelineOnly(await store.readLog())).at(-1)?.event;
    expect(last?.reasons).toEqual([{ code: 'rate_limited', limit: 5, window_seconds: 3600 }]);
    clock.now = START + HOUR;
    expect((await send('instinct')).status).toBe('delivered');
  });

  it('tells a bot that filled the minute and the hour to wait for the hour, and logs each window once', async () => {
    const { store, send, clock } = await pipeline({ ...SMALL, botPerHour: { ...SMALL.botPerHour, max: 6 } });
    for (let n = 0; n < 10; n += 1) await send('instinct');
    clock.now += MINUTE;
    for (let n = 0; n < 3; n += 1) expect((await send('instinct')).status).toBe('delivered');
    // Both are full now. After a minute there would still be no room.
    expect((await send('instinct')).retry_after_seconds).toBe(59 * 60);
    for (let n = 0; n < 10; n += 1) await send('instinct');
    const limited = pipelineOnly(await store.readLog()).flatMap(({ event }) =>
      event.type === 'decision' ? event.reasons.filter((reason) => reason.code === 'rate_limited') : [],
    );
    expect(limited.map((reason) => reason['window_seconds'])).toEqual([60, 3600]);
  });

  it('blocks, and logs it, when the count cannot be read', async () => {
    const { store, send } = await pipeline(SMALL);
    store.kvGet = () => Promise.reject(new Error('the store is down'));
    expect(await send('instinct')).toEqual({ status: 'blocked', reasons: ['error'] });
    expect((pipelineOnly(await store.readLog())).at(-1)?.event).toMatchObject({ outcome: 'block', reasons: [{ code: 'error' }] });
  });
});

// Asking for a sign-in prompt, before signing in.

const ORIGIN = 'http://hub.test';
const FEW: RateLimits = {
  ...DEFAULT_RATE_LIMITS,
  openPerAddress: { name: 'open-address', max: 2, windowMs: 10 * MINUTE },
  openPerHub: { name: 'open-hub', max: 5, windowMs: HOUR },
};

async function signInHub(clientAddress?: (request: Request) => string | undefined) {
  const clock = { now: START };
  const hub = await startHub({
    now: () => new Date(clock.now),
    rateLimits: FEW,
    ...(clientAddress === undefined ? {} : { clientAddress }),
  });
  const ask = (from?: string, origin = ORIGIN) =>
    hub.app.fetch(
      new Request(`${ORIGIN}${OWNER_PATH}/sign-in/options`, {
        method: 'POST',
        headers: {
          origin,
          'content-type': 'application/json',
          ...(from === undefined ? {} : { 'x-test-address': from }),
        },
        body: '{}',
      }),
    );
  return { hub, clock, ask };
}

const fromHeader = (request: Request) => request.headers.get('x-test-address') ?? undefined;

describe('asking for a sign-in prompt', () => {
  it('is limited for each address, with when to try again', async () => {
    const { ask, clock } = await signInHub(fromHeader);
    expect((await ask('198.51.100.1')).status).toBe(200);
    expect((await ask('198.51.100.1')).status).toBe(200);
    clock.now += 1000;
    const refused = await ask('198.51.100.1');
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe(String(10 * 60 - 1));
    expect(refused.headers.get('cache-control')).toBe('no-store');
    expect(await refused.json()).toEqual({ ok: false, error: 'Too many tries. Wait a few minutes, then try again.' });
    expect((await ask('198.51.100.2')).status).toBe(200);
    clock.now = START + 10 * MINUTE;
    expect((await ask('198.51.100.1')).status).toBe(200);
  });

  it('is limited for the hub as a whole, whatever the addresses', async () => {
    const { ask } = await signInHub(fromHeader);
    for (let n = 0; n < 5; n += 1) expect((await ask(`198.51.100.${String(n)}`)).status).toBe(200);
    expect((await ask('198.51.100.99')).status).toBe(429);
  });

  it('counts for the hub alone when the address is not known', async () => {
    const { ask } = await signInHub();
    for (let n = 0; n < 5; n += 1) expect((await ask(`198.51.100.${String(n)}`)).status).toBe(200);
    expect((await ask('198.51.100.99')).status).toBe(429);
  });

  it('keeps no challenge for a refused ask', async () => {
    const { hub, ask } = await signInHub(fromHeader);
    for (let n = 0; n < 12; n += 1) await ask('198.51.100.1');
    const challenges = await hub.store.kvList('owner:challenge:', START, { limit: 100 });
    expect(challenges).toHaveLength(2);
  });

  it('does not count an ask the hub refuses anyway, from another page', async () => {
    const { ask } = await signInHub(fromHeader);
    for (let n = 0; n < 5; n += 1) expect((await ask('198.51.100.1', 'https://evil.example')).status).toBe(400);
    expect((await ask('198.51.100.1')).status).toBe(200);
  });
});
