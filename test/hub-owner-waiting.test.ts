// What waits for the owner (src/hub/owner-waiting.ts), and how much may. What
// must hold: one bot can have 20 messages waiting and no more, and never uses
// up another's 20; only the owner, signed in, sees what waits; the page shows
// who, to whom and how long, never what a bot wrote; "Read it" makes the same
// short-lived link a notice carries, and only for the owner, from this hub's
// own page; "Deny all" denies what the owner saw and nothing else, one log
// entry each, and changes no rule; and a link that no longer works says one
// thing only, and where to go.

import { describe, expect, it } from 'vitest';

import { MAX_WAITING_PER_BOT } from '../src/hub/approvals';
import { reasonInWords } from '../src/hub/approval-page';
import { newEnrollLink, SESSION_COOKIE, type HubOptions } from '../src/hub/index';
import { SESSION_MS } from '../src/hub/owner';
import { countInBar, STOP_AT_ONCE, WAITING_SHOWN } from '../src/hub/owner-waiting';
import { page as framed } from '../src/hub/page';
import { verifyLog, type Store, type StoredMessage } from '../src/store/index';
import { call, connect, startHub, tablePolicy, type BotName } from './helpers/hub';
import { softPasskey } from './helpers/passkey';
import { decision, heldMessage } from './helpers/store-contract';

const ORIGIN = 'http://hub.test';
const SECRET = 'approval-secret-0123456789abcdef-0123456789';
const START = Date.parse('2026-12-01T10:00:00.000Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const TEXT = 'Zebra text that only a bot wrote';
const TOPIC = 'quokka-plans';

/** Everything is held but what finance sends to calendar, which is delivered. */
const POLICY = tablePolicy({
  'whatsapp>finance': 'ask',
  'calendar>finance': 'ask',
  'finance>whatsapp': 'ask',
  'finance>calendar': 'allow',
});

async function world(options: Partial<HubOptions> = {}) {
  const clock = { now: START };
  const hub = await startHub({
    evaluate: POLICY,
    approvalSecret: SECRET,
    now: () => new Date(clock.now),
    ...options,
  });
  const fetch = async (path: string, init: RequestInit = {}) => hub.app.fetch(new Request(`${ORIGIN}${path}`, init));
  const json = (path: string, body: unknown) =>
    fetch(path, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const passkey = await softPasskey('hub.test');
  const link = await newEnrollLink(hub.store, new Date(clock.now));
  const asked = (await (await json(`${link.path}/options`, {})).json()) as {
    options: { challenge: string; rp: { id?: string } };
  };
  const done = await json(link.path, { credential: await passkey.register(asked.options, ORIGIN) });
  const cookie = `${SESSION_COOKIE}=${/__Host-bobo-owner=([^;]*)/.exec(done.headers.get('set-cookie') ?? '')?.[1] ?? ''}`;

  const page = async (path = '/owner') => {
    const response = await fetch(path, { headers: { cookie } });
    return { status: response.status, headers: response.headers, html: await response.text() };
  };
  /** Sends a form as the owner's browser does, unless told otherwise. */
  const press = (path: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
    fetch(path, {
      method: 'POST',
      headers: { origin: ORIGIN, cookie, 'content-type': 'application/x-www-form-urlencoded', ...headers },
      body: new URLSearchParams(fields).toString(),
    });
  let sent = 0;
  /** Each with words of its own: the same words again within minutes are one message. */
  const send = async (from: BotName, to: BotName, text = `${TEXT} ${String((sent += 1))}`) =>
    call(await connect(hub.app, hub.keys[from]), 'send', { to, topic: TOPIC, text });
  /** Puts a message straight into the store, as if it had been held before. */
  const put = async (extra: Partial<StoredMessage>, leftMs = 24 * HOUR) => {
    const stored = heldMessage({
      topic: TOPIC,
      text: TEXT,
      sent_at: new Date(clock.now).toISOString(),
      held: { reasons: [{ code: 'path_check' }], expires_at: new Date(clock.now + leftMs).toISOString() },
      ...extra,
    });
    await hub.store.saveMessage(stored, decision(stored));
    return stored;
  };
  /** Presses "Read it" and returns the link it leads to. */
  const read = async (id: string): Promise<string> =>
    (await press('/owner/waiting/read', { id })).headers.get('location') ?? '';
  const state = async () => JSON.stringify([await hub.store.readLog(), await hub.store.listPending()]);
  return { ...hub, clock, fetch, page, press, send, put, read, state, cookie };
}

/** The hidden fields of the form that stops one bot, as the page made them. */
const stopForm = (html: string, bot: string): Record<string, string> => {
  const form = [...html.matchAll(/<form method="post" action="\/owner\/waiting\/stop">[\s\S]*?<\/form>/g)]
    .map((match) => match[0])
    .find((each) => each.includes(`name="from" value="${bot}"`));
  if (form === undefined) throw new Error(`no form stops ${bot}`);
  return { from: bot, ids: /name="ids" value="([^"]*)"/.exec(form)?.[1] ?? '' };
};

/** The words of each row. */
const rows = (html: string): string[] =>
  [...(/<ol class="waits">([\s\S]*?)<\/ol>/.exec(html)?.[1] ?? '').matchAll(/<li>([\s\S]*?)<\/li>/g)].map((match) =>
    (match[1] ?? '').replace(/<\/?(b|strong)>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
  );

const idsOf = (html: string): string[] =>
  [...html.matchAll(/action="\/owner\/waiting\/read">\s*<input type="hidden" name="id" value="([^"]+)"/g)].map(
    (match) => match[1] ?? '',
  );

describe('how many messages of one bot may wait', () => {
  it('is 20: the next is blocked, with a reason, and nothing of it is kept but a log entry', async () => {
    expect(MAX_WAITING_PER_BOT).toBe(20);
    const hub = await world();
    for (let n = 0; n < 20; n += 1) expect(await hub.send('whatsapp', 'finance')).toMatchObject({ status: 'held' });
    expect(await hub.send('whatsapp', 'finance', 'one too many')).toEqual({
      status: 'blocked',
      reasons: ['too_many_waiting'],
    });
    expect(await hub.store.listPending()).toHaveLength(20);
    const last = (await hub.store.readLog()).at(-1)?.event;
    expect(last).toMatchObject({
      type: 'decision',
      outcome: 'block',
      reasons: [{ code: 'too_many_waiting', limit: 20 }],
    });
    expect(JSON.stringify(last)).not.toContain('one too many');
    // Nobody else pays for it, and what needs no answer still goes through.
    expect(await hub.send('calendar', 'finance')).toMatchObject({ status: 'held' });
    expect(await hub.send('finance', 'calendar')).toMatchObject({ status: 'delivered' });
  });

  it('is never passed by messages that arrive together, and an answer or the end of a day makes room', async () => {
    const hub = await world();
    const receipts = await Promise.all(Array.from({ length: 25 }, () => hub.send('whatsapp', 'finance')));
    expect(receipts.filter((receipt) => receipt['status'] === 'held')).toHaveLength(20);
    const [first] = await hub.store.listPending();
    expect((await hub.fetch(await hub.read(first?.id ?? ''), { method: 'POST' })).status).toBe(200);
    expect(await hub.send('whatsapp', 'finance')).toMatchObject({ status: 'held' });
    expect(await hub.send('whatsapp', 'finance')).toMatchObject({ status: 'blocked' });
    hub.clock.now += 24 * HOUR;
    expect(await hub.send('whatsapp', 'finance')).toMatchObject({ status: 'held' });
  });

  it('counts a held reply too, and a reply that found no place does not use up the one answer', async () => {
    const hub = await world();
    const asked = await hub.put({ from: 'finance', to: 'whatsapp', state: 'delivered' });
    const [first] = [await hub.put({ from: 'whatsapp' })];
    for (let n = 0; n < 19; n += 1) await hub.put({ from: 'whatsapp' });
    const answer = async () =>
      call(await connect(hub.app, hub.keys.whatsapp), 'reply', { message_id: asked.id, text: 'yes' });
    expect(await answer()).toEqual({ status: 'blocked', reasons: ['too_many_waiting'] });
    await hub.press('/owner/waiting/stop', { from: 'whatsapp', ids: first.id, stop: 'yes' });
    expect(await answer()).toMatchObject({ status: 'held' });
  });

  it('has words for the owner and for the bot', async () => {
    expect(reasonInWords({ code: 'too_many_waiting', limit: 20 })).toBe(
      'The bot already had 20 messages waiting for you, the most one bot may have.',
    );
    expect(reasonInWords({ code: 'too_many_waiting', limit: '<b>' })).toBe(
      'The bot already had too many messages waiting for you.',
    );
    const hub = await world();
    const { tools } = await (await connect(hub.app, hub.keys.whatsapp)).listTools();
    for (const name of ['send', 'reply']) {
      expect(tools.find((tool) => tool.name === name)?.description).toContain(
        'With "too_many_waiting", 20 of your messages already wait for the owner: tell your owner, and send no more until some are answered.',
      );
    }
  });
});

describe('waiting for you: what the page shows', () => {
  it('sends anyone not signed in to sign in', async () => {
    const hub = await world();
    await hub.put({ from: 'whatsapp' });
    const response = await hub.fetch('/owner');
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/owner/sign-in');
  });

  it('says plainly that nothing waits, and leads on to the hub page', async () => {
    const hub = await world();
    const { status, headers, html } = await hub.page();
    expect(status).toBe(200);
    expect(html).toContain('<h1>Nothing is waiting for you</h1>');
    expect(html).toContain('<p>You are signed in. When a message needs your answer, it shows here.</p>');
    expect(html).toContain('<a class="button main" href="/owner/setup">');
    expect(html).not.toMatch(/<ol|waiting\/read|waiting\/stop|<script/);
    expect(headers.get('cache-control')).toBe('no-store');
    expect(headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(headers.get('content-security-policy')).not.toContain('unsafe');
  });

  it('greets an owner whose hub has no bots yet, and says the same', async () => {
    const hub = await world();
    hub.store.listBots = () => Promise.resolve([]);
    const { html } = await hub.page();
    expect(html).toContain('<h1>You are signed in</h1>');
    expect(html).toContain('<p>Nothing is waiting for you. When a message needs your answer, it shows here.</p>');
    expect(html).toContain('<a class="button main" href="/owner/setup">');
  });

  it('shows who writes to whom, how long ago and how long is left, the one with the least time left on top', async () => {
    const hub = await world({
      loadRules: () => ({
        bots: { finance: { name: 'Money bot', reads_untrusted: false, holds_sensitive: true, acts_outside: true } },
        rules: [],
      }),
    });
    await hub.put({ from: 'whatsapp', to: 'finance' });
    hub.clock.now += 45 * MINUTE;
    await hub.put({ from: 'calendar', to: 'finance' }, 40 * MINUTE);
    await hub.put({ from: 'finance', to: 'whatsapp', kind: 'reply' }, 30_000);
    const { html } = await hub.page();
    expect(html).toContain('<h1>Waiting for you</h1>');
    expect(html).toContain(
      '<p>3 messages wait for your answer. The one with the least time left is on top. None is delivered until you allow it.</p>',
    );
    expect(rows(html)).toEqual([
      'finance (Money bot) to whatsapp Sent less than a minute ago. Less than a minute left. Read it',
      'calendar to finance (Money bot) Sent less than a minute ago. 40 minutes left. Read it',
      'whatsapp to finance (Money bot) Sent 45 minutes ago. 23 hours left. Read it',
    ]);
    // Each button says which message it is for to whoever hears the page.
    expect(html).toContain('aria-label="Read it: calendar to finance (Money bot), sent less than a minute ago, 40 minutes left"');
    expect(html).toContain('aria-label="Read it: whatsapp to finance (Money bot), sent 45 minutes ago, 23 hours left"');
  });

  it('never shows the text, the topic or the reasons', async () => {
    const hub = await world();
    const expires_at = new Date(START + HOUR).toISOString();
    await hub.put({ from: 'whatsapp', held: { reasons: [{ code: 'rule', rule: 6 }], expires_at } });
    await hub.put({ from: 'whatsapp' });
    const { html } = await hub.page();
    expect(rows(html)).toHaveLength(2);
    for (const word of ['Zebra', TOPIC, 'rule 7', 'path_check', 'strangers']) expect(html).not.toContain(word);
  });

  it('shows ten at most and counts the rest, and leaves out what can no longer be answered', async () => {
    expect(WAITING_SHOWN).toBe(10);
    const hub = await world();
    const all: StoredMessage[] = [];
    for (let n = 0; n < 13; n += 1) {
      all.push(await hub.put({ from: n % 2 === 0 ? 'whatsapp' : 'calendar' }, (20 - n) * HOUR));
    }
    await hub.put({ from: 'whatsapp' }, 0);
    await hub.put({ from: 'whatsapp', state: 'delivered' });
    const { html } = await hub.page();
    expect(idsOf(html)).toEqual(all.slice(3).reverse().map((each) => each.id));
    expect(html).toContain('<p>13 messages wait for your answer.');
    expect(html).toContain('<p>3 more wait. They show here as you answer the ones above.</p>');
  });

  it('speaks of one as one', async () => {
    const hub = await world();
    await hub.put({ from: 'whatsapp' });
    const { html } = await hub.page();
    expect(html).toContain('<p>1 message waits for your answer. It is not delivered until you allow it.</p>');
    expect(html).not.toContain('Deny all');
    for (let n = 0; n < 10; n += 1) await hub.put({ from: 'whatsapp' });
    expect((await hub.page()).html).toContain('<p>1 more waits. It shows here once you answer one above.</p>');
  });

  it('leads from the top of a long list to the way out below it, and not from a short one', async () => {
    const hub = await world();
    const jump = '<p><a class="jump" href="#stops">Too many? Deny all from one bot</a></p>';
    for (let n = 0; n < 3; n += 1) await hub.put({ from: 'whatsapp' });
    expect((await hub.page()).html).not.toContain('Too many?');
    await hub.put({ from: 'calendar' });
    const { html } = await hub.page();
    expect(html.indexOf(jump)).toBeGreaterThan(html.indexOf('<h1>'));
    expect(html.indexOf(jump)).toBeLessThan(html.indexOf('<ol class="waits">'));
    expect(html).toContain('<section class="stops" id="stops">');
  });

  it('offers no way out where there is none: a long list with one message from each bot', async () => {
    const hub = await world();
    for (const from of ['whatsapp', 'calendar', 'finance', 'one', 'two']) await hub.put({ from });
    const { html } = await hub.page();
    expect(rows(html)).toHaveLength(5);
    expect(html).not.toContain('#stops');
  });

  it('says when a bot has all its places taken, and that its next message is blocked', async () => {
    const hub = await world({
      loadRules: () => ({
        bots: { whatsapp: { name: 'Family <b>', reads_untrusted: true, holds_sensitive: false, acts_outside: false } },
        rules: [],
      }),
    });
    for (let n = 0; n < MAX_WAITING_PER_BOT - 1; n += 1) await hub.put({ from: 'whatsapp' });
    expect((await hub.page()).html).not.toContain('the most one bot may have');
    await hub.put({ from: 'whatsapp' });
    const { html } = await hub.page();
    const told =
      '<div class="warn"><p>whatsapp (Family &lt;b&gt;) has 20 waiting, the most one bot may have. Until you answer some, new ones are blocked. ' +
      '<a href="#stop-whatsapp">Deny all from whatsapp (Family &lt;b&gt;)</a></p></div>';
    expect(html).toContain(told);
    expect(html.indexOf(told)).toBeLessThan(html.indexOf('<ol class="waits">'));
    expect(html).toContain('<details id="stop-whatsapp">');
    // One way to the same place is enough.
    expect(html).not.toContain('Too many?');
    // A hub from before the limit may hold more.
    await hub.put({ from: 'whatsapp' });
    expect((await hub.page()).html).toContain('has 21 waiting, more than the 20 one bot may have. Until you answer some');
  });

  it('says for whom a bot has no place left for answers, when only those are used up', async () => {
    const hub = await world();
    const answer = (n: number) => hub.put({ from: 'whatsapp', to: 'finance', kind: 'reply', in_reply_to: `asked-${String(n)}` });
    for (let n = 0; n < MAX_WAITING_PER_BOT - 1; n += 1) await answer(n);
    expect((await hub.page()).html).not.toContain('no place left');
    await answer(MAX_WAITING_PER_BOT);
    const { html } = await hub.page();
    expect(html).toContain(
      '<p>whatsapp has no place left for answers to finance. Until you answer some, new ones are blocked. ' +
        '<a href="#stop-whatsapp">Deny all from whatsapp</a></p>',
    );
    // Its own messages still have theirs, so the page does not say that they are used up.
    expect(html).not.toContain('the most one bot may have');
    expect(await hub.send('whatsapp', 'finance')).toMatchObject({ status: 'held' });
  });

  it('changes nothing by being read', async () => {
    const hub = await world();
    await hub.put({ from: 'whatsapp' });
    const before = await hub.state();
    await hub.page();
    await hub.page('/owner/waiting');
    expect(await hub.state()).toBe(before);
  });

  it('leads back to itself from an address a phone may keep after a form', async () => {
    const hub = await world();
    for (const path of ['/owner/waiting', '/owner/waiting/read', '/owner/waiting/stop']) {
      const response = await hub.fetch(path, { headers: { cookie: hub.cookie } });
      expect([response.status, response.headers.get('location')]).toEqual([303, '/owner']);
    }
  });
});

describe('the number in the bar', () => {
  const PATHS = ['/owner', '/owner/setup', '/owner/log', '/owner/rules'];
  const inBar = (html: string): string | undefined =>
    /<a href="\/owner"[^>]*>(Waiting[\s\S]*?)<\/a>/.exec(/<nav[\s\S]*?<\/nav>/.exec(html)?.[0] ?? '')?.[1];

  it('is on every page of the owner’s, and gone when nothing waits', async () => {
    const hub = await world();
    for (const path of PATHS) expect(inBar((await hub.page(path)).html), path).toBe('Waiting');
    await hub.put({ from: 'whatsapp' }, 30 * MINUTE);
    await hub.put({ from: 'calendar' }, 50 * MINUTE);
    for (const path of PATHS) {
      expect(inBar((await hub.page(path)).html), path).toBe('Waiting <span class="count">2</span>');
    }
    hub.clock.now += 30 * MINUTE;
    expect(inBar((await hub.page('/owner/log')).html)).toBe('Waiting <span class="count">1</span>');
    hub.clock.now += 20 * MINUTE;
    expect(inBar((await hub.page('/owner/log')).html)).toBe('Waiting');
  });

  it('keeps the page and its headers as they were, and is left out if it cannot be read', async () => {
    const hub = await world();
    await hub.put({ from: 'whatsapp' });
    hub.store.countWaiting = () => Promise.reject(new Error('disk gone'));
    const { status, headers, html } = await hub.page('/owner/setup');
    expect(status).toBe(200);
    expect(inBar(html)).toBe('Waiting');
    expect(headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(headers.get('referrer-policy')).toBe('same-origin');
    // A page that is not a 200 keeps what it was too.
    expect((await hub.page('/owner/log?before=abc')).status).toBe(400);
  });

  it('is put in for the signed-in owner only, whatever page passes', async () => {
    const hub = await world();
    await hub.put({ from: 'whatsapp' });
    const deps = { store: hub.store, now: () => new Date(hub.clock.now) };
    const pass = async (headers: Record<string, string>) => {
      const made = new Response(framed('t', '', { owner: '/owner' }), { headers: { 'content-type': 'text/html' } });
      return inBar(await (await countInBar(deps, new Request(`${ORIGIN}/owner`, { headers }), made)).text());
    };
    expect(await pass({ cookie: hub.cookie })).toBe('Waiting <span class="count">1</span>');
    for (const headers of [{}, { cookie: `${SESSION_COOKIE}=forged` }, { authorization: `Bearer ${hub.keys.whatsapp}` }]) {
      expect(await pass(headers)).toBe('Waiting');
    }
    hub.clock.now += SESSION_MS;
    expect(await pass({ cookie: hub.cookie })).toBe('Waiting');
  });

  it('is never on a page someone else may see', async () => {
    const hub = await world();
    await hub.put({ from: 'whatsapp' });
    for (const path of ['/owner/sign-in', '/owner/enroll/nothing', '/approvals/nothing', '/owner/log']) {
      expect(await (await hub.fetch(path)).text(), path).not.toMatch(/<nav|class="count"/);
    }
    const refused = await hub.press('/owner/setup/key', { bot: 'finance' }, { origin: 'https://evil.example' });
    expect(await refused.text()).not.toMatch(/<nav|class="count"/);
  });
});

describe('Read it', () => {
  it('makes a new link, single-use and for 15 minutes, and leads to it', async () => {
    const hub = await world();
    const stored = await hub.put({ from: 'whatsapp' });
    hub.clock.now += 30 * MINUTE;
    const before = await hub.state();
    const response = await hub.press('/owner/waiting/read', { id: idsOf((await hub.page()).html)[0] ?? '' });
    expect(response.status).toBe(303);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const link = response.headers.get('location') ?? '';
    const until = String(hub.clock.now + 15 * MINUTE);
    expect(link).toMatch(new RegExp(`^/approvals/${stored.id}\\.deny\\.${until}\\.[0-9a-f]{64}$`));
    expect(await hub.state()).toBe(before);

    const asked = await (await hub.fetch(link)).text();
    expect(asked).toContain(TEXT);
    expect([...asked.matchAll(/<button type="submit">([^<]+)</g)].map((match) => match[1])).toEqual(['Allow', 'Deny']);
    const allow = /<form class="allow" method="post" action="([^"]+)"/.exec(asked)?.[1] ?? '';
    const allowed = await hub.fetch(allow, { method: 'POST' });
    expect(await allowed.text()).toContain('<a class="button" href="/owner">See what else waits</a>');
    expect(await hub.store.getMessage(stored.id)).toMatchObject({ state: 'delivered' });
    for (const path of [link, allow]) expect((await hub.fetch(path, { method: 'POST' })).status).toBe(404);
  });

  it('makes a link that ends with the message, when that is sooner', async () => {
    const hub = await world();
    const stored = await hub.put({ from: 'whatsapp' }, 5 * MINUTE);
    expect(await hub.read(stored.id)).toContain(`.${String(START + 5 * MINUTE)}.`);
  });

  it('says so when the message no longer waits, and makes no link', async () => {
    const hub = await world();
    const delivered = await hub.put({ from: 'whatsapp', state: 'delivered' });
    const late = await hub.put({ from: 'whatsapp' }, 0);
    for (const id of [delivered.id, late.id, 'nothing', '', 'x'.repeat(5000)]) {
      const response = await hub.press('/owner/waiting/read', { id });
      expect(response.status).toBe(409);
      expect(response.headers.get('location')).toBeNull();
      const said = await response.text();
      expect(said).toContain('That message no longer waits. You answered it, or its time ran out.');
      expect(said).toContain('<title>bobo: that message no longer waits</title>');
    }
  });

  it('is only for the owner, from a page of this hub, as a form', async () => {
    const hub = await world();
    const stored = await hub.put({ from: 'whatsapp' });
    for (const headers of [
      { origin: 'https://evil.example' },
      { origin: 'null' },
      { origin: '' },
      { 'content-type': 'application/json' },
      { 'content-type': 'text/plain' },
    ]) {
      const response = await hub.press('/owner/waiting/read', { id: stored.id }, headers);
      expect(response.status, JSON.stringify(headers)).toBe(403);
      expect(response.headers.get('location')).toBeNull();
      expect(await response.text()).not.toContain('/approvals/');
    }
    // A session that ended while the page lay open: sign in, and see the list again.
    for (const cookie of ['', `${SESSION_COOKIE}=forged`]) {
      const response = await hub.press('/owner/waiting/read', { id: stored.id }, { cookie });
      expect([response.status, response.headers.get('location')]).toEqual([303, '/owner/sign-in']);
    }
    hub.clock.now += SESSION_MS;
    expect(await hub.read(stored.id)).toBe('/owner/sign-in');
  });

  it('is not offered by a hub that cannot sign a link, which says why', async () => {
    const hub = await world({ approvalSecret: 'short' });
    const stored = await hub.put({ from: 'whatsapp' });
    const { html } = await hub.page();
    expect(rows(html)).toHaveLength(1);
    expect(html).not.toContain('Read it');
    expect(html).toContain('Your hub has no approval secret, so you cannot read or allow a message here.');
    // With one message there is no "Deny all", so the page does not speak of it.
    expect(html).not.toMatch(/deny all/i);
    await hub.put({ from: 'whatsapp' });
    expect((await hub.page()).html).toContain(
      'says how to add one. You can still <a href="#stops">deny all from one bot</a>.</p>',
    );
    const response = await hub.press('/owner/waiting/read', { id: stored.id });
    expect(response.status).toBe(409);
    expect(response.headers.get('location')).toBeNull();
  });
});

describe('Deny all', () => {
  it('denies each message of that bot, one log entry each, and changes no rule', async () => {
    let written = 0;
    const hub = await world({
      readRulesText: () => 'bots: {}',
      writeRules: () => {
        written += 1;
      },
    });
    const mine: StoredMessage[] = [];
    for (let n = 0; n < 12; n += 1) mine.push(await hub.put({ from: 'whatsapp' }));
    const other = await hub.put({ from: 'calendar' });
    const { html } = await hub.page();
    expect(html).toContain('<summary>Deny all 12 from whatsapp</summary>');
    // A bot with one message has no such form.
    expect(html).not.toContain('from calendar</summary>');
    const entries = (await hub.store.readLog()).length;
    const response = await hub.press('/owner/waiting/stop', { ...stopForm(html, 'whatsapp'), stop: 'yes' });
    expect(response.status).toBe(200);
    const said = await response.text();
    expect(said).toContain(
      '<p>Denied: 12 messages from whatsapp. None of them is delivered.</p><p>No rule changed. If whatsapp writes again, your rules decide as before.</p>',
    );
    // The title says it too: it is what a screen reader reads first.
    expect(said).toContain('<title>bobo: denied 12 messages</title>');
    expect(rows(said)).toHaveLength(1);
    for (const each of mine) expect(await hub.store.getMessage(each.id)).toMatchObject({ state: 'denied', text: '' });
    expect(await hub.store.getMessage(other.id)).toMatchObject({ state: 'pending' });
    const log = await hub.store.readLog();
    const added = log.slice(entries).map((entry) => entry.event);
    expect(added).toHaveLength(12);
    for (const event of added) {
      expect(event).toMatchObject({
        type: 'approval',
        outcome: 'block',
        reasons: [{ code: 'owner_denied' }],
        from: 'whatsapp',
      });
    }
    expect(new Set(added.map((event) => ('message_id' in event ? event.message_id : '')))).toEqual(
      new Set(mine.map((each) => each.id)),
    );
    expect(await verifyLog(log)).toMatchObject({ ok: true });
    expect(written).toBe(0);
    // The next one is held as before.
    expect(await hub.send('whatsapp', 'finance')).toMatchObject({ status: 'held' });
  });

  it('says before the button, not after it, that the bot itself is not stopped', async () => {
    const hub = await world();
    for (let n = 0; n < 2; n += 1) await hub.put({ from: 'whatsapp' });
    const { html } = await hub.page();
    const hint = '<p class="hint">This changes no rule: whatsapp can still write.</p>';
    expect(html).toContain(`${hint}\n<button type="submit">Deny all 2</button>`);
  });

  it('does nothing until the owner ticks the box, and says so', async () => {
    const hub = await world();
    for (let n = 0; n < 2; n += 1) await hub.put({ from: 'whatsapp' });
    const form = stopForm((await hub.page()).html, 'whatsapp');
    for (const more of [{}, { stop: '' }, { stop: 'no' }]) {
      const response = await hub.press('/owner/waiting/stop', { ...form, ...more });
      expect(response.status).toBe(400);
      const html = await response.text();
      expect(html).toContain('Nothing was denied. <a href="#stop-whatsapp">Tick the box</a> to deny what waits from whatsapp.');
      expect(html).toContain('<title>bobo: nothing was denied</title>');
      expect(html).toContain('<details id="stop-whatsapp" open>\n<summary>Deny all 2 from whatsapp</summary>');
    }
    expect(await hub.store.listPending()).toHaveLength(2);
  });

  it('denies only what the page showed: what came since still waits', async () => {
    const hub = await world();
    for (let n = 0; n < 2; n += 1) await hub.put({ from: 'whatsapp' });
    const form = stopForm((await hub.page()).html, 'whatsapp');
    const since = await hub.put({ from: 'whatsapp' });
    const html = await (await hub.press('/owner/waiting/stop', { ...form, stop: 'yes' })).text();
    expect(html).toContain('Denied: 2 messages from whatsapp.');
    expect((await hub.store.listPending()).map((each) => each.id)).toEqual([since.id]);
    // The same form again finds nothing left of it.
    const again = await hub.press('/owner/waiting/stop', { ...form, stop: 'yes' });
    expect(again.status).toBe(409);
    const said = await again.text();
    expect(said).toContain('Those messages no longer wait. You answered them, or their time ran out.');
    expect(said).toContain('<title>bobo: those messages no longer wait</title>');
    expect(await hub.store.listPending()).toHaveLength(1);
  });

  it('takes no message of another bot, whatever the form says', async () => {
    const hub = await world();
    const other = await hub.put({ from: 'calendar' });
    for (const from of ['whatsapp', '', '<i>']) {
      const response = await hub.press('/owner/waiting/stop', { from, ids: other.id, stop: 'yes' });
      expect(response.status).toBe(409);
      expect(await response.text()).not.toContain('<i>');
    }
    expect(await hub.store.getMessage(other.id)).toMatchObject({ state: 'pending' });
  });

  it('takes a part at a time from a bot that had more waiting before there was a limit', async () => {
    const hub = await world();
    const many = STOP_AT_ONCE + 5;
    for (let n = 0; n < many; n += 1) await hub.put({ from: 'whatsapp' });
    const { html } = await hub.page();
    expect(html).toContain(`<summary>Deny ${String(STOP_AT_ONCE)} of the ${String(many)} from whatsapp</summary>`);
    const response = await hub.press('/owner/waiting/stop', { ...stopForm(html, 'whatsapp'), stop: 'yes' });
    expect(await response.text()).toContain('<summary>Deny all 5 from whatsapp</summary>');
  });

  it('is only for the owner, from a page of this hub, as a form', async () => {
    const hub = await world();
    for (let n = 0; n < 2; n += 1) await hub.put({ from: 'whatsapp' });
    const fields = { ...stopForm((await hub.page()).html, 'whatsapp'), stop: 'yes' };
    const press = (headers: Record<string, string>) => hub.press('/owner/waiting/stop', fields, headers);
    expect((await press({ origin: 'https://evil.example' })).status).toBe(403);
    expect((await press({ 'content-type': 'application/json' })).status).toBe(403);
    expect((await press({ cookie: '' })).headers.get('location')).toBe('/owner/sign-in');
    expect(await hub.store.listPending()).toHaveLength(2);
  });

  it('works on a hub that cannot sign links: saying no needs none', async () => {
    const hub = await world({ approvalSecret: undefined });
    for (let n = 0; n < 2; n += 1) await hub.put({ from: 'whatsapp' });
    const form = stopForm((await hub.page()).html, 'whatsapp');
    expect((await hub.press('/owner/waiting/stop', { ...form, stop: 'yes' })).status).toBe(200);
    expect(await hub.store.listPending()).toEqual([]);
  });

  it('says how far it came when the store fails half way, and delivers nothing', async () => {
    const hub = await world();
    for (let n = 0; n < 3; n += 1) await hub.put({ from: 'whatsapp' });
    const form = stopForm((await hub.page()).html, 'whatsapp');
    const settle = hub.store.settleMessage.bind(hub.store);
    let calls = 0;
    hub.store.settleMessage = (...args: Parameters<Store['settleMessage']>) => {
      calls += 1;
      return calls === 2 ? Promise.reject(new Error('disk gone')) : settle(...args);
    };
    const response = await hub.press('/owner/waiting/stop', { ...form, stop: 'yes' });
    expect(response.status).toBe(500);
    const said = await response.text();
    expect(said).toContain('Something went wrong. Denied: 1 of 3 messages from whatsapp. The rest still wait. Try again.');
    expect(said).toContain('<title>bobo: something went wrong</title>');
    expect(await hub.store.listPending()).toHaveLength(2);
    expect(await hub.store.listInbox('finance', { limit: 9 })).toEqual([]);
  });
});

describe('a link that no longer works', () => {
  it('is one answer, byte for byte, whatever was wrong, and it leads to what waits', async () => {
    const hub = await world();
    const seen = async (path: string, method: string) => {
      const response = await hub.fetch(path, { method });
      return {
        status: response.status,
        headers: [...response.headers.entries()].sort(),
        body: await response.text(),
      };
    };
    const used = await hub.read((await hub.put({ from: 'whatsapp' })).id);
    expect((await hub.fetch(used, { method: 'POST' })).status).toBe(200);
    const stopped: string[] = [];
    for (let n = 0; n < 2; n += 1) stopped.push(await hub.read((await hub.put({ from: 'whatsapp' })).id));
    await hub.press('/owner/waiting/stop', { ...stopForm((await hub.page()).html, 'whatsapp'), stop: 'yes' });
    const old = await hub.read((await hub.put({ from: 'whatsapp' })).id);
    const over = await hub.read((await hub.put({ from: 'whatsapp' }, MINUTE)).id);
    hub.clock.now += 15 * MINUTE;
    const waiting = await hub.put({ from: 'whatsapp' });
    const good = await hub.read(waiting.id);
    const forged = good.slice(0, -1) + (good.endsWith('0') ? '1' : '0');
    const turned = good.replace('.deny.', '.allow.');
    const answers = [];
    for (const path of [used, ...stopped, old, over, forged, turned, '/approvals/x', `/approvals/${'a'.repeat(400)}`]) {
      expect(path).toMatch(/^\/approvals\//);
      for (const method of ['GET', 'POST']) answers.push(await seen(path, method));
    }
    for (const answer of answers) expect(answer).toEqual(answers[0]);
    expect(answers[0]?.status).toBe(404);
    // The one useful step is the main button, right after what it is for.
    expect(answers[0]?.body).toContain(
      '<p>If the message still waits, you can answer it on your hub.</p>\n<p><a class="button main" href="/owner">See what waits for you</a></p>',
    );
    expect(await hub.store.getMessage(waiting.id)).toMatchObject({ state: 'pending' });
    expect((await hub.fetch(good)).status).toBe(200);
  });
});
