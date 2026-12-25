// Doorbells: when a message is delivered to a bot that has one, the hub calls
// its webhook, so the bot comes and reads its inbox. A ring says only that
// there is mail, and ringing never changes a delivery.

import { describe, expect, it } from 'vitest';

import { approvalLinks, DEFAULT_LINK_MS, linkPair, listWaiting } from '../src/hub/approvals';
import { deliveryRinger, doorbellRinger, REPLY_RING_MS, RING_TIMEOUT_MS, type Doorbell } from '../src/hub/doorbell';
import { isDoorbellUrl, parseDoorbells, QUIET_MS, RING_HINT, type Evaluate } from '../src/hub/index';
import { call, connect, startHub, tablePolicy } from './helpers/hub';

const SECRET = 'approval-secret-0123456789abcdef-0123456789';
const KEY = 'doorbell-key-0123456789';
const BELL: Doorbell = { url: 'https://bots.example/finance/wake', key: KEY };

interface Rung {
  url: string;
  init: RequestInit;
  headers: Headers;
  body: string;
}

/** A fetch that records each ring, and can be told to fail. */
function recorder(fail = false) {
  const rings: Rung[] = [];
  const fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    rings.push({
      url: input instanceof Request ? input.url : input.toString(),
      init: init ?? {},
      headers: new Headers(init?.headers),
      body: typeof init?.body === 'string' ? init.body : '',
    });
    if (fail) return Promise.reject(new Error('unreachable'));
    return Promise.resolve(new Response(null, { status: 204 }));
  }) as typeof globalThis.fetch;
  return { rings, fetch };
}

/** Lets rings that are under way finish. */
async function settle(work: Promise<unknown>[]): Promise<void> {
  while (work.length > 0) await Promise.all(work.splice(0));
}

async function verify(key: string, ring: Rung): Promise<boolean> {
  const secret = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const [version, signature] = (ring.headers.get('webhook-signature') ?? '').split(',');
  if (version !== 'v1' || signature === undefined) return false;
  const signed = `${ring.headers.get('webhook-id') ?? ''}.${ring.headers.get('webhook-timestamp') ?? ''}.${ring.body}`;
  return crypto.subtle.verify(
    'HMAC',
    secret,
    Uint8Array.from(atob(signature), (char) => char.charCodeAt(0)),
    new TextEncoder().encode(signed),
  );
}

describe('parseDoorbells', () => {
  it('reads a doorbell for each bot', () => {
    const doorbells = parseDoorbells(
      JSON.stringify({ finance: BELL, calendar: { url: 'https://203.0.113.9:8443/ring', key: 'k' } }),
    );
    expect([...doorbells]).toEqual([
      ['finance', BELL],
      ['calendar', { url: 'https://203.0.113.9:8443/ring', key: 'k' }],
    ]);
  });

  it('leaves out every entry that is not well formed, and keeps the rest', () => {
    const doorbells = parseDoorbells(
      JSON.stringify({
        finance: BELL,
        'Not A Bot': BELL,
        plain: { url: 'http://bots.example/wake', key: KEY },
        password: { url: 'https://user:secret@bots.example/wake', key: KEY },
        nokey: { url: BELL.url, key: '' },
        longkey: { url: BELL.url, key: 'k'.repeat(5000) },
        notext: { url: 42, key: KEY },
        nothing: null,
        ftp: { url: 'ftp://bots.example/wake', key: KEY },
        loopback: { url: 'https://127.0.0.1/wake', key: KEY },
      }),
    );
    expect([...doorbells.keys()]).toEqual(['finance']);
  });

  it('gives none for text that is missing, empty, not JSON or not an object', () => {
    for (const text of [undefined, '', '  ', '{', '[]', '"x"', 'null', '7']) {
      expect(parseDoorbells(text).size).toBe(0);
    }
  });

  it('takes https to a public address', () => {
    for (const url of [
      'https://bots.example/wake',
      'https://bots.example:8443/wake?bot=finance',
      'https://localhost.example/wake',
      'https://203.0.113.9/wake',
      'https://8.8.8.8/wake',
      'https://172.32.0.1/wake',
      'https://[2001:db8::1]/wake',
      'https://[2606:4700::1111]/wake',
      'https://[64:ff9b::808:808]/wake', // NAT64 of a public address
      'https://[2002:808:808::1]/wake', // 6to4 of a public address
      'https://bots.internal.example/wake',
      'https://local.example/wake',
    ]) {
      expect(isDoorbellUrl(url), url).toBe(true);
    }
  });

  it('refuses plain http, credentials in the URL, and anything that is not a URL', () => {
    for (const url of [
      'http://bots.example/wake',
      'ftp://bots.example/wake',
      'https://user:secret@bots.example/wake',
      'https://user@bots.example/wake',
      'not a url',
      `https://bots.example/${'a'.repeat(3000)}`,
    ]) {
      expect(isDoorbellUrl(url), url).toBe(false);
    }
  });

  it('refuses this machine and private networks, by name or by address, in any spelling', () => {
    for (const url of [
      'https://localhost/wake',
      'https://LOCALHOST./wake',
      'https://hub.localhost/wake',
      'https://intranet/wake',
      'https://127.0.0.1/wake',
      'https://127.1/wake',
      'https://0x7f000001/wake',
      'https://2130706433/wake',
      'https://0.0.0.0/wake',
      'https://10.1.2.3/wake',
      'https://100.64.0.1/wake',
      'https://169.254.169.254/latest/meta-data',
      'https://172.16.0.1/wake',
      'https://172.31.255.255/wake',
      'https://192.168.1.1/wake',
      'https://198.18.0.1/wake',
      'https://224.0.0.1/wake',
      'https://255.255.255.255/wake',
      'https://[::1]/wake',
      'https://[::]/wake',
      'https://[::ffff:127.0.0.1]/wake',
      'https://[::ffff:10.0.0.1]/wake',
      'https://[fc00::1]/wake',
      'https://[fd12:3456::1]/wake',
      'https://[fe80::1]/wake',
      'https://[ff02::1]/wake',
    ]) {
      expect(isDoorbellUrl(url), url).toBe(false);
    }
  });

  it('refuses an IPv6 address that carries a private IPv4 address, and names kept for private networks', () => {
    for (const url of [
      'https://[::ffff:0:7f00:1]/wake', // translated IPv4
      'https://[::127.0.0.1]/wake', // the old IPv4-compatible form
      'https://[::8.8.8.8]/wake',
      'https://[64:ff9b::127.0.0.1]/wake', // NAT64
      'https://[64:ff9b::a9fe:a9fe]/wake',
      'https://[64:ff9b::10.0.0.1]/wake',
      'https://[64:ff9b:1::808:808]/wake', // local-use NAT64
      'https://[2002:7f00:1::]/wake', // 6to4
      'https://[2002:a9fe:a9fe::1]/wake',
      'https://[2002:c0a8:101::]/wake',
      'https://[2001:0:4136:e378:8000:63bf:80ff:fffe]/wake', // Teredo
      'https://[2001::1]/wake',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://internal/wake',
      'https://printer.local/wake',
      'https://router.home.arpa/wake',
    ]) {
      expect(isDoorbellUrl(url), url).toBe(false);
    }
  });
});

describe('doorbellRinger', () => {
  const at = new Date('2026-12-04T09:00:00.000Z');

  it('rings with a bearer key, a body that says only that there is mail, and a signature', async () => {
    const { rings, fetch } = recorder();
    const work: Promise<unknown>[] = [];
    const ring = doorbellRinger({
      doorbells: new Map([['finance', BELL]]),
      now: () => at,
      fetch,
      waitUntil: (promise) => work.push(promise),
    });
    ring('finance');
    await settle(work);

    expect(rings).toHaveLength(1);
    const [rung] = rings;
    if (rung === undefined) throw new Error('no ring');
    expect(rung.url).toBe(BELL.url);
    expect(rung.init.method).toBe('POST');
    expect(rung.init.redirect).toBe('manual');
    expect(rung.init.signal).toBeInstanceOf(AbortSignal);
    expect(rung.headers.get('authorization')).toBe(`Bearer ${KEY}`);
    expect(rung.headers.get('content-type')).toBe('application/json');
    expect(rung.headers.get('webhook-id')).toMatch(/^ring_[0-9a-f-]{36}$/);
    expect(rung.headers.get('webhook-timestamp')).toBe(String(at.getTime() / 1000));
    expect(JSON.parse(rung.body)).toEqual({
      type: 'message.received',
      bot: 'finance',
      at: at.toISOString(),
      hint: RING_HINT,
    });
    expect(await verify(KEY, rung)).toBe(true);
    expect(await verify('another key', rung)).toBe(false);
    expect(RING_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
  });

  it('rings nothing for a bot with no doorbell', async () => {
    const { rings, fetch } = recorder();
    const work: Promise<unknown>[] = [];
    const ring = doorbellRinger({ doorbells: new Map([['finance', BELL]]), now: () => at, fetch, waitUntil: (p) => work.push(p) });
    ring('calendar');
    await settle(work);
    expect(rings).toEqual([]);
  });

  it('rings one bot at most once in the quiet time, and once more at its end', async () => {
    const { rings, fetch } = recorder();
    const work: Promise<unknown>[] = [];
    let clock = at.getTime();
    const slept: number[] = [];
    let wake: () => void = () => undefined;
    const ring = doorbellRinger({
      doorbells: new Map([['finance', BELL], ['calendar', { ...BELL, url: 'https://bots.example/calendar' }]]),
      now: () => new Date(clock),
      fetch,
      sleep: (ms) => {
        slept.push(ms);
        return new Promise((resolve) => {
          wake = () => {
            clock += ms;
            resolve();
          };
        });
      },
      waitUntil: (p) => work.push(p),
    });

    ring('finance');
    clock += 1000;
    ring('finance');
    ring('finance');
    ring('finance');
    ring('calendar');
    await Promise.resolve();
    expect(slept).toEqual([QUIET_MS - 1000]);
    wake();
    await settle(work);
    expect(rings.map((rung) => rung.url).sort()).toEqual([BELL.url, BELL.url, 'https://bots.example/calendar'].sort());

    clock += QUIET_MS;
    ring('finance');
    await settle(work);
    expect(rings).toHaveLength(4);
  });

  it('gives up a ring that fails, and tries it no more', async () => {
    const { rings, fetch } = recorder(true);
    const work: Promise<unknown>[] = [];
    const ring = doorbellRinger({ doorbells: new Map([['finance', BELL]]), now: () => at, fetch, waitUntil: (p) => work.push(p) });
    ring('finance');
    await expect(settle(work)).resolves.toBeUndefined();
    expect(rings).toHaveLength(1);
  });
});

describe('deliveryRinger', () => {
  function world(has: string[] = []) {
    const rang: string[] = [];
    const slept: number[] = [];
    const wake: (() => void)[] = [];
    const work: Promise<unknown>[] = [];
    const deliver = deliveryRinger({
      ring: (bot) => void rang.push(bot),
      hasReply: (id) => has.includes(id),
      sleep: (ms) => {
        slept.push(ms);
        return new Promise((resolve) => wake.push(resolve));
      },
      waitUntil: (p) => work.push(p),
    });
    const later = async () => {
      for (const each of wake.splice(0)) each();
      await settle(work);
    };
    return { rang, slept, has, deliver, later };
  }

  it('rings for a message at once', () => {
    const { rang, slept, deliver } = world(['m1']);
    deliver({ id: 'm1', kind: 'message', to: 'finance' });
    expect(rang).toEqual(['finance']);
    expect(slept).toEqual([]);
  });

  it('rings for a reply after a while, but not if the bot was given it by then', async () => {
    const { rang, slept, has, deliver, later } = world();
    deliver({ id: 'r1', kind: 'reply', to: 'calendar' });
    deliver({ id: 'r2', kind: 'reply', to: 'whatsapp' });
    expect(rang).toEqual([]);
    has.push('r1');
    await later();
    expect(rang).toEqual(['whatsapp']);
    expect(slept).toEqual([REPLY_RING_MS, REPLY_RING_MS]);
  });
});

describe('doorbells in the hub', () => {
  const POLICY = tablePolicy({ 'calendar>finance': 'allow', 'whatsapp>finance': 'ask', 'calendar>whatsapp': 'block' });

  async function world(fail = false, evaluate: Evaluate = POLICY) {
    const { rings, fetch } = recorder(fail);
    const work: Promise<unknown>[] = [];
    const hub = await startHub({
      evaluate,
      approvalSecret: SECRET,
      doorbells: new Map([
        ['finance', BELL],
        ['whatsapp', { ...BELL, url: 'https://bots.example/whatsapp' }],
        ['calendar', { ...BELL, url: 'https://bots.example/calendar' }],
      ]),
      doorbellFetch: fetch,
      waitUntil: (promise) => work.push(promise),
    });
    const calendar = await connect(hub.app, hub.keys.calendar);
    const whatsapp = await connect(hub.app, hub.keys.whatsapp);
    const finance = await connect(hub.app, hub.keys.finance);
    return { ...hub, rings, work, calendar, whatsapp, finance };
  }

  it('rings the receiver when a message is delivered, and says nothing of the message', async () => {
    const hub = await world();
    const text = 'Is there budget for the 300 dinner?';
    const receipt = await call(hub.calendar, 'send', { to: 'finance', topic: 'budget-check', text });
    expect(receipt['status']).toBe('delivered');
    await settle(hub.work);

    expect(hub.rings.map((rung) => rung.url)).toEqual([BELL.url]);
    const sent = JSON.stringify(hub.rings);
    for (const secret of [text, 'calendar', 'budget-check', receipt['message_id'] as string]) {
      expect(sent).not.toContain(secret);
    }
  });

  it('rings the sender of a message when its reply is delivered', async () => {
    const hub = await world();
    const receipt = await call(hub.calendar, 'send', { to: 'finance', topic: 'budget-check', text: 'hi' });
    await settle(hub.work);
    await call(hub.finance, 'reply', { message_id: receipt['message_id'], text: 'yes' });
    await settle(hub.work);
    expect(hub.rings.map((rung) => rung.url)).toEqual([BELL.url, 'https://bots.example/calendar']);
  });

  it('does not ring a bot for an answer its wait gave it, and rings for one it did not get', async () => {
    const hub = await world();
    const bell = 'https://bots.example/calendar';
    const ask = async (text: string) =>
      (await call(hub.calendar, 'send', { to: 'finance', topic: 'budget-check', text }))['message_id'];
    const [first, second] = [await ask('one'), await ask('two')];
    const waiting = call(hub.calendar, 'wait_for_reply', { message_id: first, seconds: 20 });
    await call(hub.finance, 'reply', { message_id: first, text: 'yes' });
    expect((await waiting)['status']).toBe('answered');
    await settle(hub.work);
    expect(hub.rings.map((rung) => rung.url)).not.toContain(bell);
    // A wait for the first says nothing of the second, so that one rings.
    await call(hub.finance, 'reply', { message_id: second, text: 'no' });
    await call(hub.calendar, 'wait_for_reply', { message_id: first, seconds: 1 });
    await settle(hub.work);
    expect(hub.rings.filter((rung) => rung.url === bell)).toHaveLength(1);
  }, 15_000);

  it('rings for an answer that came after the bot gave up its wait: nobody was there to get it', async () => {
    const hub = await world();
    const args = { to: 'finance', topic: 'budget-check', text: 'one' };
    const id = (await call(hub.calendar, 'send', args))['message_id'];
    const stop = new AbortController();
    const waiting = hub.calendar.callTool(
      { name: 'wait_for_reply', arguments: { message_id: id, seconds: 20 } },
      { signal: stop.signal },
    );
    const gone = expect(waiting).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 700));
    stop.abort();
    await gone;
    await call(hub.finance, 'reply', { message_id: id, text: 'yes' });
    await settle(hub.work);
    expect(hub.rings.map((rung) => rung.url)).toContain('https://bots.example/calendar');
  }, 15_000);

  it('rings the bot that asked when the owner allows an answer that was held', async () => {
    const links = approvalLinks(SECRET);
    if (links === undefined) throw new Error('the test secret is not usable');
    const hub = await world(false, (_rules, input) => ({
      outcome: input.kind === 'reply' ? 'ask' : 'allow',
      reasons: [{ code: 'rule', rule: 0 }],
      text: input.text,
    }));
    const id = (await call(hub.calendar, 'send', { to: 'finance', topic: 'budget-check', text: 'one' }))['message_id'];
    expect((await call(hub.finance, 'reply', { message_id: id, text: 'yes' }))['status']).toBe('held');
    await settle(hub.work);
    const bell = 'https://bots.example/calendar';
    expect(hub.rings.map((rung) => rung.url)).not.toContain(bell);
    const [held] = await listWaiting(hub.store, Date.now());
    if (held === undefined) throw new Error('nothing waits');
    const pair = await linkPair(links, held, Date.now(), DEFAULT_LINK_MS);
    await hub.app.fetch(new Request(`http://hub.test${pair.allow_path}`, { method: 'POST' }));
    await settle(hub.work);
    expect(hub.rings.map((rung) => rung.url)).toContain(bell);
  }, 15_000);

  it('rings nobody for a message that is held or blocked', async () => {
    const hub = await world();
    expect((await call(hub.whatsapp, 'send', { to: 'finance', topic: 'pay', text: 'pay' }))['status']).toBe('held');
    expect((await call(hub.calendar, 'send', { to: 'whatsapp', topic: 'x', text: 'x' }))['status']).toBe('blocked');
    expect((await call(hub.calendar, 'send', { to: 'nobody', topic: 'x', text: 'x' }))['status']).toBe('blocked');
    await settle(hub.work);
    expect(hub.rings).toEqual([]);
  });

  it('rings the receiver when the owner allows a held message, and not when the owner denies one', async () => {
    const hub = await world();
    const links = approvalLinks(SECRET);
    if (links === undefined) throw new Error('the test secret is not usable');
    const answer = async (path: 'allow_path' | 'deny_path') => {
      const receipt = await call(hub.whatsapp, 'send', { to: 'finance', topic: 'pay', text: 'pay' });
      const id = receipt['message_id'] as string;
      const message = (await listWaiting(hub.store, Date.now())).find((each) => each.id === id);
      if (message === undefined) throw new Error('not held');
      const pair = await linkPair(links, message, Date.now(), DEFAULT_LINK_MS);
      const response = await hub.app.fetch(new Request(`http://hub.test${pair[path]}`, { method: 'POST' }));
      expect(response.status).toBe(200);
      await settle(hub.work);
    };

    await answer('deny_path');
    expect(hub.rings).toEqual([]);
    await answer('allow_path');
    expect(hub.rings.map((rung) => rung.url)).toEqual([BELL.url]);
  });

  it('delivers as before when a doorbell cannot be reached', async () => {
    const hub = await world(true);
    const receipt = await call(hub.calendar, 'send', { to: 'finance', topic: 'budget-check', text: 'hi' });
    expect(receipt['status']).toBe('delivered');
    await settle(hub.work);
    expect(hub.rings).toHaveLength(1);
    const page = await call(hub.finance, 'inbox');
    expect(page['messages']).toHaveLength(1);
  });

  it('rings nothing, and needs nothing, when no bot has a doorbell', async () => {
    const hub = await startHub({ evaluate: POLICY, doorbells: new Map() });
    const calendar = await connect(hub.app, hub.keys.calendar);
    expect((await call(calendar, 'send', { to: 'finance', topic: 'budget-check', text: 'hi' }))['status']).toBe(
      'delivered',
    );
  });
});
