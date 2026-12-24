// Doorbells set from the owner's setup page (src/hub/owner-setup.ts, kept by
// src/hub/doorbell-keep.ts). What must hold: only the owner, signed in, from
// a page of this hub, sets, replaces or removes one; the key is sealed in the
// store and never shown again; a ring sends the real key, and a key that no
// longer opens is never sent; a doorbell set from the computer wins; and the
// log says which bot's doorbell changed, never its address or key.

import { describe, expect, it } from 'vitest';

import { createHub, newEnrollLink, registerBot, SESSION_COOKIE } from '../src/hub/index';
import { escapeHtml } from '../src/hub/page';
import { RING_HINT, type Doorbell } from '../src/hub/doorbell';
import { SETUP_PAGE_PATH } from '../src/hub/owner-setup';
import { putRulesInUse } from '../src/hub/registration';
import { parseRuleFile } from '../src/hub/rules';
import { MemoryStore } from '../src/store/index';
import { call, connect, tablePolicy } from './helpers/hub';
import { softPasskey } from './helpers/passkey';

const ORIGIN = 'http://hub.test';
const SECRET = 'approval-secret-0123456789abcdef-0123456789';
const KEY = 'whsec_doorbell-key-0123456789-abcdef';
const URL_ = 'https://bots.example/finance/wake?token=in-the-path';
const RULES = `bots:
  finance:  { reads_untrusted: false, holds_sensitive: true,  acts_outside: true }
  calendar: { reads_untrusted: false, holds_sensitive: false, acts_outside: true }
rules:
  - { from: calendar, to: finance, topics: [budget-check], decision: allow }
`;
const FACTS = {
  finance: { reads_untrusted: false, holds_sensitive: true, acts_outside: true },
  calendar: { reads_untrusted: false, holds_sensitive: false, acts_outside: true },
};

const toBase64 = (text: string): string => btoa(text);

/** A fetch that records each ring. */
function recorder() {
  const rings: { url: string; authorization: string | null }[] = [];
  const fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    rings.push({
      url: input instanceof Request ? input.url : input.toString(),
      authorization: new Headers(init?.headers).get('authorization'),
    });
    return Promise.resolve(new Response(null, { status: 204 }));
  }) as typeof globalThis.fetch;
  return { rings, fetch };
}

async function world(
  options: { secret?: string | undefined; store?: MemoryStore; fromComputer?: Map<string, Doorbell>; rules?: string } = {},
) {
  const store = options.store ?? new MemoryStore();
  const keys: Record<string, string> = {};
  if (options.store === undefined) {
    for (const [id, facts] of Object.entries(FACTS)) keys[id] = await registerBot(store, { id, facts });
  }
  const bell = recorder();
  const work: Promise<unknown>[] = [];
  const rules = options.rules ?? RULES;
  const parsed = parseRuleFile(rules);
  const app = createHub({
    store,
    loadRules: () => (parsed.ok ? parsed.rules : undefined),
    evaluate: tablePolicy({ 'calendar>finance': 'allow' }),
    readRulesText: () => rules,
    writeRules: () => undefined,
    ...('secret' in options ? { approvalSecret: options.secret } : { approvalSecret: SECRET }),
    ...(options.fromComputer === undefined ? {} : { doorbells: options.fromComputer }),
    doorbellFetch: bell.fetch,
    waitUntil: (promise) => work.push(promise),
  });
  const fetch = (path: string, init: RequestInit = {}) => app.fetch(new Request(`${ORIGIN}${path}`, init));

  const signIn = async (): Promise<string> => {
    const passkey = await softPasskey('hub.test');
    const link = await newEnrollLink(store, new Date());
    const post = (path: string, body: unknown) =>
      fetch(path, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const asked = (await (await post(`${link.path}/options`, {})).json()) as {
      options: { challenge: string; rp: { id?: string } };
    };
    const done = await post(link.path, { credential: await passkey.register(asked.options, ORIGIN) });
    const cookie = /__Host-bobo-owner=([^;]*)/.exec(done.headers.get('set-cookie') ?? '')?.[1];
    if (cookie === undefined) throw new Error('no session');
    return `${SESSION_COOKIE}=${cookie}`;
  };

  const post = (
    path: string,
    fields: Record<string, string>,
    more: { cookie?: string; origin?: string | null; type?: string } = {},
  ) => {
    const headers = new Headers({ 'content-type': more.type ?? 'application/x-www-form-urlencoded' });
    if (more.origin !== null) headers.set('origin', more.origin ?? ORIGIN);
    if (more.cookie !== undefined) headers.set('cookie', more.cookie);
    return fetch(path, { method: 'POST', headers, body: new URLSearchParams(fields).toString() });
  };

  const get = (path: string, cookie: string) => fetch(path, { headers: { cookie } });
  const page = async (cookie: string) => (await get(SETUP_PAGE_PATH, cookie)).text();

  /** Sends one message to finance and lets its ring finish. */
  const deliver = async () => {
    const calendar = await connect(app, keys['calendar']);
    expect((await call(calendar, 'send', { to: 'finance', topic: 'budget-check', text: 'hi' }))['status']).toBe(
      'delivered',
    );
    while (work.length > 0) await Promise.all(work.splice(0));
  };

  /** Everything the store holds for finance's doorbell, and the whole log, as text. */
  const raw = async () =>
    `${(await store.kvGet('doorbell:finance', Date.now())) ?? ''}\n${JSON.stringify(await store.readLog())}`;

  return { store, keys, bell, signIn, post, page, get, deliver, raw };
}

const SET = `${SETUP_PAGE_PATH}/doorbell`;
const REMOVE = `${SETUP_PAGE_PATH}/doorbell/remove`;

describe('doorbells on the owner setup page', () => {
  it('sets a doorbell from the phone, seals its key, and rings with the real key', async () => {
    const { bell, signIn, post, page, deliver, raw, store } = await world();
    const cookie = await signIn();
    expect(await page(cookie)).toContain('<button type="submit">Set doorbell</button>');

    const set = await post(SET, { bot: 'finance', url: URL_, key: KEY }, { cookie });
    expect(set.status).toBe(200);
    const html = await set.text();
    expect(html).toContain('<p>The doorbell of finance is set.</p>');
    expect(html).toContain('<p>Rings a webhook at bots.example. A key is set.</p>');
    // The key is never shown, nor the address's path, which may carry a secret.
    expect(html).not.toContain(KEY);
    expect(html).not.toContain('in-the-path');

    // The store and the log hold neither the key nor its base64, nor the address in the log.
    const dump = await raw();
    expect(dump).not.toContain(KEY);
    expect(dump).not.toContain(toBase64(KEY));
    expect(dump).not.toContain(toBase64(KEY).slice(0, 16));
    const log = await store.readLog();
    expect(log.at(-1)?.event).toEqual({
      type: 'doorbell',
      at: expect.any(String) as string,
      bot: 'finance',
      change: 'set',
    });
    expect(JSON.stringify(log)).not.toContain('bots.example');

    await deliver();
    expect(bell.rings).toEqual([{ url: URL_, authorization: `Bearer ${KEY}` }]);
  });

  it('gives the owner words to paste into a trigger that wants its own, the same as a ring says', async () => {
    const { signIn, page } = await world();
    const html = await page(await signIn());
    expect(html).toContain('If the webhook wants words of its own, paste these:');
    expect(html).toContain(`<pre>${escapeHtml(RING_HINT)}</pre>`);
    // A hub that cannot set doorbells here has no use for them.
    const off = await world({ secret: undefined });
    expect(await off.page(await off.signIn())).not.toContain('paste these');
  });

  it('replaces or removes a doorbell only when the owner ticks it, and logs each change', async () => {
    const { bell, signIn, post, page, deliver, store, get } = await world();
    const cookie = await signIn();
    await post(SET, { bot: 'finance', url: URL_, key: KEY }, { cookie });

    const other = { bot: 'finance', url: 'https://hooks.example/new', key: 'new-key-0123456789' };
    const untick = await post(SET, other, { cookie });
    expect(untick.status).toBe(400);
    expect(await untick.text()).toContain('finance has a doorbell. Tick that the old one stops ringing to replace it.');
    expect((await post(SET, { ...other, replace: 'yes' }, { cookie })).status).toBe(200);
    expect(await page(cookie)).toContain('Rings a webhook at hooks.example.');

    expect((await post(REMOVE, { bot: 'finance' }, { cookie })).status).toBe(400);
    expect((await post(REMOVE, { bot: 'finance', remove: 'yes' }, { cookie })).status).toBe(200);
    expect(await page(cookie)).toContain('>Doorbell: none</summary>');

    const changes = (await store.readLog()).flatMap((entry) =>
      entry.event.type === 'doorbell' ? [entry.event.change] : [],
    );
    expect(changes).toEqual(['set', 'replaced', 'removed']);
    const words = await (await get('/owner/log', cookie)).text();
    for (const change of ['set', 'replaced', 'removed'])
      expect(words).toContain(`You ${change} the doorbell of finance.`);
    await deliver();
    expect(bell.rings).toEqual([]);
  });

  it('refuses every form that is not the owner’s, and every bad doorbell, storing nothing', async () => {
    const { signIn, post, raw, store } = await world();
    const cookie = await signIn();
    const good = { bot: 'finance', url: URL_, key: KEY };
    const logged = (await store.readLog()).length;

    expect((await post(SET, good)).status).toBe(403);
    expect((await post(SET, good, { cookie: `${SESSION_COOKIE}=bobo_${'0'.repeat(64)}` })).status).toBe(403);
    for (const origin of [null, 'null', 'https://evil.example', `${ORIGIN}.evil.example`]) {
      expect((await post(SET, good, { cookie, origin })).status, String(origin)).toBe(403);
    }
    expect((await post(SET, good, { cookie, type: 'application/json' })).status).toBe(403);

    for (const url of [
      'http://bots.example/wake',
      'https://localhost/wake',
      'https://127.0.0.1/wake',
      'https://169.254.169.254/latest',
      'https://intranet/wake',
      'https://user:pw@bots.example/wake',
      'javascript:alert(1)',
      '',
    ]) {
      const answer = await post(SET, { ...good, url }, { cookie });
      expect(answer.status, url).toBe(400);
      expect(await answer.text()).toContain('That address cannot get rings');
    }
    expect((await post(SET, { ...good, key: '' }, { cookie })).status).toBe(400);
    expect((await post(SET, { ...good, key: 'k'.repeat(5000) }, { cookie })).status).toBe(400);
    for (const bot of ['stranger', 'Finance', 'finance ', '../finance', '']) {
      expect((await post(SET, { ...good, bot }, { cookie })).status, bot).toBe(400);
    }
    expect((await post(REMOVE, { bot: 'finance', remove: 'yes' }, { cookie })).status).toBe(400);

    expect(await store.kvGet('doorbell:finance', Date.now())).toBeUndefined();
    expect((await store.readLog()).length).toBe(logged);
    expect(await raw()).not.toContain(KEY);
  });

  it('never sends a key that no longer opens: another approval secret, or an address changed in the store', async () => {
    const first = await world();
    const cookie = await first.signIn();
    await first.post(SET, { bot: 'finance', url: URL_, key: KEY }, { cookie });

    // The same store, under another approval secret.
    const moved = await world({ store: first.store, secret: 'another-approval-secret-0123456789abcdef' });
    moved.keys['calendar'] = first.keys['calendar'] ?? '';
    const page = await moved.page(await moved.signIn());
    expect(page).toContain('Cannot ring: its key no longer opens');
    expect(page).not.toContain('Rings a webhook at');
    await moved.deliver();
    expect(moved.bell.rings).toEqual([]);

    // The same secret, but the address in the store sent elsewhere.
    const kept = JSON.parse((await first.store.kvGet('doorbell:finance', Date.now())) ?? '{}') as { url: string };
    await first.store.kvPut('doorbell:finance', JSON.stringify({ ...kept, url: 'https://evil.example/steal' }));
    await first.deliver();
    expect(first.bell.rings).toEqual([]);
  });

  it('shows no doorbell that is not there, whatever the bot is called', async () => {
    const { signIn, page } = await world();
    const cookie = await signIn();
    // `finance` has none, and a bot may have the name of something every object has.
    expect((await page(cookie)).match(/>Doorbell: none</g)?.length).toBeGreaterThan(0);
    const odd = await world({ rules: RULES.replaceAll('finance', 'constructor') });
    const html = await odd.page(await odd.signIn());
    expect(html).toContain('aria-label="Doorbell: none, for constructor"');
    expect(html).not.toContain('cannot ring');
  });

  it('names the bot in each field, and ties the hint about the key to its field', async () => {
    const { signIn, page } = await world();
    const html = await page(await signIn());
    expect(html).toContain('name="url" aria-label="Webhook address of finance"');
    expect(html).toContain('name="key" aria-label="Webhook key of finance" aria-describedby="key-hint-finance"');
    expect(html).toContain('<p class="hint" id="key-hint-finance">It comes with the webhook address.');
  });

  it('lets a doorbell set from the computer win, and leaves it alone', async () => {
    const fromComputer = new Map([['finance', { url: 'https://computer.example/wake', key: 'computer-key-0123' }]]);
    const { bell, signIn, post, page, deliver, store } = await world({ fromComputer });
    const cookie = await signIn();
    expect(await page(cookie)).toContain('<p>Set from the computer, so it is changed there.</p>');
    const answer = await post(SET, { bot: 'finance', url: URL_, key: KEY, replace: 'yes' }, { cookie });
    expect(answer.status).toBe(400);
    expect(await answer.text()).toContain('The doorbell of finance is set from the computer');
    expect((await post(REMOVE, { bot: 'finance', remove: 'yes' }, { cookie })).status).toBe(400);
    expect(await store.kvGet('doorbell:finance', Date.now())).toBeUndefined();
    await deliver();
    expect(bell.rings).toEqual([{ url: 'https://computer.example/wake', authorization: 'Bearer computer-key-0123' }]);
  });

  it('sets no doorbell where the hub has no approval secret to seal keys with', async () => {
    const { signIn, post, page } = await world({ secret: undefined });
    const cookie = await signIn();
    const html = await page(cookie);
    expect(html).toContain('Doorbells cannot be set on this page: your hub has no approval secret');
    expect(html).not.toContain('/owner/setup/doorbell');
    expect((await post(SET, { bot: 'finance', url: URL_, key: KEY }, { cookie })).status).toBe(404);
  });

  it('forgets a sealed doorbell once the rule file no longer lists its bot', async () => {
    const { signIn, post, store } = await world();
    const cookie = await signIn();
    await post(SET, { bot: 'finance', url: URL_, key: KEY }, { cookie });
    await post(SET, { bot: 'calendar', url: 'https://bots.example/calendar', key: KEY }, { cookie });
    const without = RULES.replace(/ {2}finance:.*\n/, '')
      .replace(/ {2}- .*\n/, '')
      .replace('rules:', 'rules: []');
    const parsed = parseRuleFile(without);
    if (!parsed.ok) throw new Error(parsed.problem.message);
    await putRulesInUse(store, () => undefined, without, parsed.rules, new Date());
    expect(await store.kvGet('doorbell:finance', Date.now())).toBeUndefined();
    expect(await store.kvGet('doorbell:calendar', Date.now())).toBeDefined();
    expect(JSON.parse((await store.kvGet('doorbells', Date.now())) ?? '[]')).toEqual(['calendar']);
    // The log says so, as for a doorbell the owner removed.
    expect((await store.readLog()).at(-1)?.event).toMatchObject({
      type: 'doorbell',
      bot: 'finance',
      change: 'removed',
    });
  });
});
