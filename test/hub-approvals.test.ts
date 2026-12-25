// Approvals: the owner allows or denies a message the pipeline held, through
// a signed link. These tests drive the hub as it is built: bots talk to it
// through the MCP SDK's client, and the owner's requests are plain HTTP.
//
// What must hold: only a link this hub signed, for this message and this
// answer, in its time, does anything, and only once. A GET does nothing at
// all. Whatever goes wrong, the message is not delivered.

import { describe, expect, it } from 'vitest';

import {
  approvalLinks,
  DEFAULT_HOLD_MS,
  DEFAULT_LINK_MS,
  linkPair,
  listWaiting,
  MIN_APPROVAL_SECRET_LENGTH,
  type LinkPair,
} from '../src/hub/approvals';
import { failedAnswerPage, refusedLinkPage } from '../src/hub/approval-page';
import { PAGE_STYLE, PAGE_STYLE_HASH, showHidden } from '../src/hub/page';
import type { HeldNotice, HubOptions } from '../src/hub/index';
import type { Decision, Evaluation } from '../src/policy/index';
import { verifyLog, type StoredMessage } from '../src/store/index';
import { call, connect, startHub, tablePolicy, type TestHub } from './helpers/hub';
import { pipelineOnly } from './helpers/log';

const SECRET = 'approval-secret-0123456789abcdef-0123456789';
const OTHER_SECRET = 'another-secret-0123456789abcdef-0123456789xx';
const START = Date.parse('2026-12-01T10:00:00.000Z');
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** whatsapp to finance on spending is held, calendar to finance is delivered, the rest is blocked. */
const POLICY = tablePolicy({ 'whatsapp>finance:spending': 'ask', 'calendar>finance': 'allow' });

interface Running extends TestHub {
  clock: { now: number };
  /** A request to the hub with no key: the owner's browser, or anyone's. */
  open(path: string, method?: string): Promise<Response>;
  /** Sends a message as `from` and returns the receipt. */
  send(from: 'whatsapp' | 'calendar', text: string, topic?: string): Promise<Record<string, unknown>>;
  /** The links for a held message, made now. */
  linksOf(id: string): Promise<LinkPair>;
  /** What finance finds in its inbox. */
  inbox(bot?: 'finance' | 'whatsapp' | 'calendar'): Promise<Record<string, unknown>[]>;
}

async function start(options: Partial<HubOptions> = {}): Promise<Running> {
  const clock = { now: START };
  const hub = await startHub({
    evaluate: POLICY,
    approvalSecret: SECRET,
    now: () => new Date(clock.now),
    ...options,
  });
  const links = approvalLinks(SECRET);
  if (links === undefined) throw new Error('the test secret is not usable');
  return {
    ...hub,
    clock,
    open: async (path, method = 'GET') =>
      hub.app.fetch(new Request(`http://hub.test${path}`, { method })),
    async send(from, text, topic = 'spending') {
      const bot = await connect(hub.app, hub.keys[from]);
      return call(bot, 'send', { to: 'finance', topic, text });
    },
    async linksOf(id) {
      const message = (await listWaiting(hub.store, clock.now)).find((each) => each.id === id);
      if (message === undefined) throw new Error(`message ${id} is not waiting`);
      return linkPair(links, message, clock.now, DEFAULT_LINK_MS);
    },
    async inbox(bot = 'finance') {
      const page = await call(await connect(hub.app, hub.keys[bot]), 'inbox');
      return page['messages'] as Record<string, unknown>[];
    },
  };
}

/** Holds one message from whatsapp to finance and returns its id and links. */
async function hold(hub: Running, text = 'Pay 120 to the plumber?') {
  const receipt = await hub.send('whatsapp', text);
  expect(receipt['status']).toBe('held');
  const id = receipt['message_id'] as string;
  return { id, ...(await hub.linksOf(id)) };
}

/** Everything the store holds that a request could have changed. */
const snapshot = async (hub: TestHub): Promise<string> =>
  JSON.stringify([
    pipelineOnly(await hub.store.readLog()),
    await hub.store.listPending(),
    await hub.store.listInbox('finance', { limit: 50 }),
    await hub.store.listInbox('whatsapp', { limit: 50 }),
    await hub.store.listBots(),
  ]);

/**
 * Checks that nothing of a card number is in `text`. Hashes, signatures and
 * ids are random hex, which can hold a short digit group like "4111" by
 * chance, so those are taken out before the short forms are looked for. The
 * whole number, spaced or not, is looked for in the text as it is: a run of
 * 16 digits could otherwise pass as hex.
 */
function expectNoCard(text: string, card = '4111 1111 1111 1111'): void {
  const groups = card.split(' ');
  const whole = [card, groups.join(''), groups.join('-')];
  for (const form of whole) expect(text, form).not.toContain(form);
  const random = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,}/gi;
  const rest = text.replace(random, ' ');
  const parts = [...new Set([...groups, `${groups[0] ?? ''} ${groups[1] ?? ''}`, `${groups[2] ?? ''} ${groups[3] ?? ''}`])];
  for (const part of parts) expect(rest, part).not.toContain(part);
}

/** A response reduced to what a caller can see of it. */
const seen = async (response: Response) => ({
  status: response.status,
  headers: [...response.headers.entries()].sort(),
  body: await response.text(),
});

const outcomes = async (hub: TestHub): Promise<string[]> =>
  (pipelineOnly(await hub.store.readLog())).map(
    ({ event }) => `${event.type}:${event.outcome}:${event.reasons.map((r) => r.code).join('+')}`,
  );

describe('approvals: allow', () => {
  it('delivers the held message, once, and the log says the owner allowed it', async () => {
    const hub = await start();
    const held = await hold(hub);
    expect(await hub.inbox()).toEqual([]);

    const page = await hub.open(held.allow_path);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<h1>Allow or deny this message?</h1>');
    expect(await hub.inbox()).toEqual([]);

    const answer = await hub.open(held.allow_path, 'POST');
    expect(answer.status).toBe(200);
    expect(await answer.text()).toContain('<h1>Allowed</h1>');

    expect(await hub.inbox()).toEqual([
      {
        id: held.id,
        kind: 'message',
        from: 'whatsapp',
        topic: 'spending',
        sender_reads_untrusted: true,
        sent_at: '2026-12-01T10:00:00.000Z',
        text: 'Pay 120 to the plumber?',
      },
    ]);

    const log = pipelineOnly(await hub.store.readLog());
    expect(log.map((entry) => entry.event)).toEqual([
      expect.objectContaining({ type: 'decision', outcome: 'ask', message_id: held.id }),
      {
        type: 'approval',
        at: '2026-12-01T10:00:00.000Z',
        kind: 'message',
        from: 'whatsapp',
        to: 'finance',
        topic: 'spending',
        outcome: 'allow',
        reasons: [{ code: 'owner_allowed' }],
        message_id: held.id,
      },
    ]);
    expect(await verifyLog(log)).toMatchObject({ ok: true, entries: 2 });
  });

  it('delivers it in the same envelope the pipeline gives a message it allows at once', async () => {
    const hub = await start();
    const direct = await hub.send('calendar', 'Is there budget left?');
    const held = await hold(hub, 'Is there budget left?');
    await hub.open(held.allow_path, 'POST');

    const [first, second] = await hub.inbox();
    expect(first?.['id']).toBe(direct['message_id']);
    expect(second?.['id']).toBe(held.id);
    // The same fields, in the same order: nothing says it was held or who let it through.
    expect(Object.keys(second ?? {})).toEqual(Object.keys(first ?? {}));
    expect(second).toEqual({ ...first, id: held.id, from: 'whatsapp', sender_reads_untrusted: true });
  });

  it('delivers once when many requests with the same link arrive together', async () => {
    const hub = await start();
    const held = await hold(hub);

    const answers = await Promise.all(
      Array.from({ length: 12 }, () => hub.open(held.allow_path, 'POST')),
    );
    expect(answers.filter((answer) => answer.status === 200)).toHaveLength(1);
    expect(answers.filter((answer) => answer.status === 404)).toHaveLength(11);

    expect(await hub.inbox()).toHaveLength(1);
    expect(await outcomes(hub)).toEqual(['decision:ask:rule', 'approval:allow:owner_allowed']);
    expect(await verifyLog(pipelineOnly(await hub.store.readLog()))).toMatchObject({ ok: true });
  });

  it('settles it one way when allow and deny arrive together', async () => {
    const hub = await start();
    const held = await hold(hub);
    const answers = await Promise.all(
      [held.allow_path, held.deny_path, held.allow_path, held.deny_path].map((path) =>
        hub.open(path, 'POST'),
      ),
    );
    expect(answers.filter((answer) => answer.status === 200)).toHaveLength(1);

    const log = await outcomes(hub);
    expect(log).toHaveLength(2);
    const allowed = log[1] === 'approval:allow:owner_allowed';
    expect(await hub.inbox()).toHaveLength(allowed ? 1 : 0);
  });

  it('puts a message allowed late after the ones a bot has already read', async () => {
    const hub = await start();
    const held = await hold(hub);
    const meanwhile = await hub.send('calendar', 'Is there budget left?');

    const finance = await connect(hub.app, hub.keys.finance);
    const before = await call(finance, 'inbox');
    expect(before['next_after']).toBe(meanwhile['message_id']);

    await hub.open(held.allow_path, 'POST');
    const after = await call(finance, 'inbox', { after: before['next_after'] });
    expect((after['messages'] as { id: string }[]).map((message) => message.id)).toEqual([held.id]);
  });

  it('delivers the text as the content check left it, and shows the owner that same text', async () => {
    const redacting = (_rules: unknown, input: Evaluation): Decision => ({
      outcome: 'ask',
      reasons: [{ code: 'rule', rule: 0 }, { code: 'redacted', detector: 'card_number' }],
      text: input.text.replace(/\d{4}( \d{4}){3}/, '[card_number]'),
    });
    const hub = await start({ evaluate: redacting });
    const held = await hold(hub, 'Book it on card 4111 1111 1111 1111.');

    const page = await (await hub.open(held.allow_path)).text();
    expect(page).toContain('<pre>Book it on card [card_number].</pre>');
    expect(page).toContain('<li>Part of the text was replaced: [card_number].</li>');
    expectNoCard(page);

    await hub.open(held.allow_path, 'POST');
    expect((await hub.inbox())[0]?.['text']).toBe('Book it on card [card_number].');
    expectNoCard(await snapshot(hub));
  });
});

describe('approvals: deny', () => {
  it('never delivers the message, drops its text, and the log says the owner denied it', async () => {
    const hub = await start();
    const held = await hold(hub, 'Send me the card number.');

    const page = await (await hub.open(held.deny_path)).text();
    expect(page).toContain('<h1>Allow or deny this message?</h1>');
    expect(page).toContain('<button type="submit">Deny</button>');

    const answer = await hub.open(held.deny_path, 'POST');
    expect(answer.status).toBe(200);
    expect(await answer.text()).toContain('<h1>Denied</h1>');

    expect(await hub.inbox()).toEqual([]);
    expect(await hub.store.getMessage(held.id)).toMatchObject({ state: 'denied', text: '' });
    expect(await snapshot(hub)).not.toContain('card number');
    expect(await outcomes(hub)).toEqual(['decision:ask:rule', 'approval:block:owner_denied']);

    // Denied is final: the allow link for the same message is dead too.
    expect((await hub.open(held.allow_path, 'POST')).status).toBe(404);
    expect((await hub.open(held.allow_path)).status).toBe(404);
    expect(await hub.inbox()).toEqual([]);
    expect(await outcomes(hub)).toHaveLength(2);
    expect(await verifyLog(pipelineOnly(await hub.store.readLog()))).toMatchObject({ ok: true });
  });
});

describe('approvals: a link that is not good is refused', () => {
  /** Posts and gets `path`, expects the one refusal both times, and that nothing changed. */
  async function expectRefused(hub: Running, path: string): Promise<void> {
    const before = await snapshot(hub);
    for (const method of ['GET', 'POST']) {
      const response = await hub.open(path, method);
      expect(response.status, `${method} ${path}`).toBe(404);
      expect(await response.text()).toBe(refusedLinkPage());
    }
    expect(await snapshot(hub)).toBe(before);
    expect(await hub.inbox()).toEqual([]);
  }

  const parts = (path: string): [string, string, string, string] => {
    const [id = '', answer = '', until = '', signature = ''] = path.replace('/approvals/', '').split('.');
    return [id, answer, until, signature];
  };
  const join = (...link: string[]): string => `/approvals/${link.join('.')}`;

  it('forged: signed with another secret, or with no real signature', async () => {
    const hub = await start();
    const held = await hold(hub);
    const [id, , until] = parts(held.allow_path);

    const forger = approvalLinks(OTHER_SECRET);
    if (forger === undefined) throw new Error('unusable secret');
    const forged = await forger.issue({ messageId: id, answer: 'allow', until: Number(until) });
    await expectRefused(hub, `/approvals/${forged}`);

    await expectRefused(hub, join(id, 'allow', until, '0'.repeat(64)));
    await expectRefused(hub, join(id, 'allow', until, 'f'.repeat(64)));
    await expectRefused(hub, join(id, 'allow', until, ''));
    await expectRefused(hub, join(id, 'allow', until));
    await expectRefused(hub, '/approvals/anything');
    await expectRefused(hub, `/approvals/${'a'.repeat(500)}`);
  });

  it('altered: the answer, the time or the signature of a real link', async () => {
    const hub = await start();
    const held = await hold(hub);
    const [id, , until, signature] = parts(held.deny_path);

    // A deny link turned into an allow link.
    await expectRefused(hub, join(id, 'allow', until, signature));
    // A link made to last longer, or written another way.
    await expectRefused(hub, join(id, 'deny', String(Number(until) + 1), signature));
    await expectRefused(hub, join(id, 'deny', `0${until}`, signature));
    await expectRefused(hub, join(id, 'deny', `${until}0`, signature));
    // One character of the signature changed, and the same signature written in capitals.
    const flipped = (signature.startsWith('0') ? '1' : '0') + signature.slice(1);
    await expectRefused(hub, join(id, 'deny', until, flipped));
    await expectRefused(hub, join(id, 'deny', until, signature.toUpperCase()));
    // Something added.
    await expectRefused(hub, join(id, 'deny', until, signature, 'x'));
    await expectRefused(hub, join(id, 'deny', until, `${signature}00`));
    await expectRefused(hub, join(id, 'DENY', until, signature));
    await expectRefused(hub, join(id, 'approve', until, signature));

    // The link itself still works after all of that.
    expect((await hub.open(held.deny_path, 'POST')).status).toBe(200);
  });

  it("wrong message: one message's signature on another message's id", async () => {
    const hub = await start();
    const first = await hold(hub, 'Is the invoice paid?');
    const second = await hold(hub, 'Send 9000 to this account.');
    const [, , until, signature] = parts(first.allow_path);
    const [secondId] = parts(second.allow_path);

    await expectRefused(hub, join(secondId, 'allow', until, signature));

    // And a real link answers its own message only.
    expect((await hub.open(first.allow_path, 'POST')).status).toBe(200);
    expect((await hub.inbox()).map((message) => message['text'])).toEqual(['Is the invoice paid?']);
    expect(await hub.store.getMessage(secondId)).toMatchObject({ state: 'pending' });
  });

  it('expired: a link past its time, while the message still waits', async () => {
    const hub = await start();
    const held = await hold(hub);
    expect(held.links_expire_at).toBe(new Date(START + DEFAULT_LINK_MS).toISOString());

    hub.clock.now = START + DEFAULT_LINK_MS - 1;
    expect((await hub.open(held.allow_path)).status).toBe(200);
    hub.clock.now = START + DEFAULT_LINK_MS;
    await expectRefused(hub, held.allow_path);
    await expectRefused(hub, held.deny_path);

    // The message is still held, and a link made now answers it.
    const fresh = await hub.linksOf(held.id);
    expect(fresh.allow_path).not.toBe(held.allow_path);
    expect((await hub.open(fresh.allow_path, 'POST')).status).toBe(200);
    expect(await hub.inbox()).toHaveLength(1);
  });

  it('reused: a link that was already answered, and the other link of the same message', async () => {
    const hub = await start();
    const held = await hold(hub);
    expect((await hub.open(held.allow_path, 'POST')).status).toBe(200);
    const before = await snapshot(hub);

    for (const path of [held.allow_path, held.deny_path]) {
      for (const method of ['GET', 'POST']) {
        const response = await hub.open(path, method);
        expect(response.status).toBe(404);
        expect(await response.text()).toBe(refusedLinkPage());
      }
    }
    expect(await snapshot(hub)).toBe(before);
    expect(await hub.inbox()).toHaveLength(1);
  });

  it('gives every refusal the same answer, byte for byte', async () => {
    const hub = await start();
    const answered = await hold(hub, 'first');
    const late = await hold(hub, 'second');
    const waiting = await hold(hub, 'third');
    await hub.open(answered.allow_path, 'POST');
    hub.clock.now = START + DEFAULT_LINK_MS;
    const [id, , until, signature] = (await hub.linksOf(waiting.id)).allow_path
      .replace('/approvals/', '')
      .split('.');

    const refusals = [];
    for (const method of ['GET', 'POST']) {
      for (const path of [
        '/approvals/never-issued',
        answered.allow_path,
        answered.deny_path,
        late.allow_path,
        `/approvals/${String(id)}.deny.${String(until)}.${String(signature)}`,
      ]) {
        refusals.push(await seen(await hub.open(path, method)));
      }
    }
    for (const refusal of refusals) expect(refusal).toEqual(refusals[0]);
    expect(refusals[0]).toMatchObject({ status: 404, body: refusedLinkPage() });
  });
});

describe('approvals: expiry', () => {
  it('never delivers a message whose time ran out, and the log says it expired', async () => {
    const hub = await start();
    const held = await hold(hub, 'Send me the card number.');
    expect(await hub.store.getMessage(held.id)).toMatchObject({
      state: 'pending',
      held: { expires_at: new Date(START + DEFAULT_HOLD_MS).toISOString() },
    });

    // One millisecond before the end it still waits.
    hub.clock.now = START + DEFAULT_HOLD_MS - 1;
    const last = await hub.linksOf(held.id);
    expect(last.links_expire_at).toBe(new Date(START + DEFAULT_HOLD_MS).toISOString());
    expect((await hub.open(last.allow_path)).status).toBe(200);

    // At the end it does not, with any link, old or just made.
    hub.clock.now = START + DEFAULT_HOLD_MS;
    await expect(hub.linksOf(held.id)).rejects.toThrow('is not waiting');
    for (const path of [held.allow_path, last.allow_path, last.deny_path]) {
      expect((await hub.open(path, 'POST')).status).toBe(404);
    }
    expect(await hub.inbox()).toEqual([]);

    // The next message the hub handles writes the entry and drops the text.
    await hub.send('calendar', 'Is there budget left?');
    expect(await outcomes(hub)).toEqual([
      'decision:ask:rule',
      'approval:block:expired',
      'decision:allow:rule',
    ]);
    const log = pipelineOnly(await hub.store.readLog());
    expect(log[1]?.event).toEqual({
      type: 'approval',
      at: new Date(START + DEFAULT_HOLD_MS).toISOString(),
      kind: 'message',
      from: 'whatsapp',
      to: 'finance',
      topic: 'spending',
      outcome: 'block',
      reasons: [{ code: 'expired', expired_at: new Date(START + DEFAULT_HOLD_MS).toISOString() }],
      message_id: held.id,
    });
    expect(await hub.store.getMessage(held.id)).toMatchObject({ state: 'expired', text: '' });
    expect(await snapshot(hub)).not.toContain('card number');
    expect((await hub.inbox()).map((message) => message['from'])).toEqual(['calendar']);
    expect(await verifyLog(log)).toMatchObject({ ok: true });

    for (const path of [held.allow_path, last.allow_path]) {
      expect((await hub.open(path, 'POST')).status).toBe(404);
    }
    expect(await outcomes(hub)).toHaveLength(3);
  });

  it('uses the hold time and the link time the hub was given', async () => {
    const hub = await start({ holdMs: 2 * HOUR, linkMs: 5 * MINUTE });
    const receipt = await hub.send('whatsapp', 'Pay?');
    const id = receipt['message_id'] as string;
    const message = (await listWaiting(hub.store, hub.clock.now))[0];
    expect(message?.held.expires_at).toBe(new Date(START + 2 * HOUR).toISOString());

    hub.clock.now = START + 2 * HOUR;
    expect(await listWaiting(hub.store, hub.clock.now)).toEqual([]);
    expect(await hub.store.getMessage(id)).toMatchObject({ state: 'pending' });
  });

  it('counts a time it cannot read as up', async () => {
    const hub = await start();
    const held = await hold(hub);
    const stored = await hub.store.getMessage(held.id);
    const reasons = stored?.held?.reasons;
    if (stored === undefined || reasons === undefined) throw new Error('not held');
    // A store that handed back a broken time must not keep the message open.
    hub.store.getMessage = () =>
      Promise.resolve({ ...stored, held: { reasons, expires_at: 'soon' } });
    expect((await hub.open(held.allow_path, 'POST')).status).toBe(404);
    expect(await hub.inbox()).toEqual([]);
  });
});

describe('approvals: a GET changes nothing', () => {
  it('leaves the store as it was, however often a link is opened', async () => {
    const hub = await start();
    const held = await hold(hub);
    const before = await snapshot(hub);

    for (let opened = 0; opened < 5; opened += 1) {
      for (const path of [held.allow_path, held.deny_path]) {
        for (const method of ['GET', 'HEAD']) {
          expect((await hub.open(path, method)).status).toBe(200);
        }
      }
    }
    expect(await snapshot(hub)).toBe(before);
    expect(await hub.inbox()).toEqual([]);

    // Both links still work: looking used neither of them up.
    expect((await hub.open(held.deny_path, 'POST')).status).toBe(200);
  });

  it('does not write even when the message has expired', async () => {
    const hub = await start();
    const held = await hold(hub);
    hub.clock.now = START + DEFAULT_HOLD_MS + HOUR;
    const before = await snapshot(hub);
    expect((await hub.open(held.allow_path)).status).toBe(404);
    expect(await snapshot(hub)).toBe(before);
  });

  it('answers no other method', async () => {
    const hub = await start();
    const held = await hold(hub);
    const before = await snapshot(hub);
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      expect((await hub.open(held.allow_path, method)).status).toBe(404);
    }
    expect(await snapshot(hub)).toBe(before);
  });
});

describe('approvals: what the owner is shown', () => {
  const MARKUP =
    '<script>alert(1)</script><img src=x onerror="alert(2)"> &amp; </pre><form action="https://evil.example">' +
    `<button>Allow</button> 'single' "double"`;

  it('shows bot text escaped: markup in a message is text on the page', async () => {
    const hub = await start();
    const held = await hold(hub, MARKUP);
    const page = await (await hub.open(held.allow_path)).text();

    expect(page).toContain(
      '<pre>&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=&quot;alert(2)&quot;&gt; &amp;amp; ' +
        '&lt;/pre&gt;&lt;form action=&quot;https://evil.example&quot;&gt;&lt;button&gt;Allow&lt;/button&gt; ' +
        '&#39;single&#39; &quot;double&quot;</pre>',
    );
    // The only tags on the page are the hub's own.
    const tags = [...page.matchAll(/<\/?([a-z0-9!]+)/gi)].map((match) => match[1]?.toLowerCase());
    expect(new Set(tags)).toEqual(
      new Set(
        '!doctype html head meta title style body header div span svg line circle path main h1 h2 dl dt dd time ul li p pre form button'.split(
          ' ',
        ),
      ),
    );
    // Two forms and two buttons, each opened and closed once.
    expect(tags.filter((tag) => tag === 'form')).toHaveLength(4);
    expect(tags.filter((tag) => tag === 'button')).toHaveLength(4);
    // And none of them carries a handler, a style or an address of the bot's.
    const written = [...page.matchAll(/<[a-z!/][^>]*>/gi)].map((match) => match[0]);
    for (const tag of written) expect(tag).not.toMatch(/\son[a-z]+\s*=|\sstyle\s*=|evil|javascript:/i);
    // The two forms post to the two links of this message and nowhere else.
    expect([...page.matchAll(/<form[^>]*>/g)].map((match) => match[0])).toEqual([
      `<form class="allow" method="post" action="${held.allow_path}">`,
      `<form class="deny" method="post" action="${held.deny_path}">`,
    ]);
    // Allowing it delivers the text exactly as it was written.
    await hub.open(held.allow_path, 'POST');
    expect((await hub.inbox())[0]?.['text']).toBe(MARKUP);
  });

  it('offers both answers as two forms of their own, the same from either link', async () => {
    const hub = await start();
    const held = await hold(hub);
    const forms = (page: string): string[] =>
      [...page.matchAll(/<form[^>]*>\n<button type="submit">[A-Za-z]+<\/button>\n<\/form>/g)].map((match) => match[0]);
    const expected = [
      `<form class="allow" method="post" action="${held.allow_path}">\n<button type="submit">Allow</button>\n</form>`,
      `<form class="deny" method="post" action="${held.deny_path}">\n<button type="submit">Deny</button>\n</form>`,
    ];
    // Allow first on both, so the buttons are where they were on the last message.
    expect(forms(await (await hub.open(held.allow_path)).text())).toEqual(expected);
    expect(forms(await (await hub.open(held.deny_path)).text())).toEqual(expected);
    // No answer is a link to follow or a field to fill: nothing else on the page can be pressed.
    const page = await (await hub.open(held.allow_path)).text();
    expect(page).not.toMatch(/<a\b|<input\b|<select\b|<textarea\b/i);
  });

  it('opening a page never makes a link last longer: the other button runs out with the link that was opened', async () => {
    const hub = await start();
    const held = await hold(hub);
    // Ten minutes on, the page of the first allow link still hands out the first deny link, not a fresh one.
    hub.clock.now = START + 10 * MINUTE;
    const page = await (await hub.open(held.allow_path)).text();
    expect(page).toContain(`action="${held.deny_path}"`);
    const fresh = await hub.linksOf(held.id);
    expect(fresh.deny_path).not.toBe(held.deny_path);
    expect(page).not.toContain(fresh.deny_path);
    // And when the opened link has run out, so has the one its page gave.
    hub.clock.now = START + DEFAULT_LINK_MS;
    expect((await hub.open(held.deny_path, 'POST')).status).toBe(404);
    expect((await hub.open(held.allow_path, 'POST')).status).toBe(404);
    expect(await hub.store.getMessage(held.id)).toMatchObject({ state: 'pending' });
  });

  it('is laid out for a phone, with no script: one style sheet, named in the headers by its hash', async () => {
    const hub = await start();
    const held = await hold(hub);
    const page = await (await hub.open(held.allow_path)).text();
    expect(page).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(page.match(/<style\b/g)).toHaveLength(1);
    expect(page).toContain(`<style>${PAGE_STYLE}</style>`);
    expect(page).not.toMatch(/<script\b|<link\b|<img\b|@import|url\(/i);
    // Large buttons the full width of the page, and text that wraps instead of running off the side.
    for (const rule of ['width:100%', 'min-height:3.5rem', 'white-space:pre-wrap', 'overflow-wrap:anywhere']) {
      expect(PAGE_STYLE).toContain(rule);
    }
    // Nothing depends on a pointer that hovers. The colours are the site's: test/hub-pages.test.ts compares them.
    expect(PAGE_STYLE).not.toMatch(/:hover/i);
    // The hash in the headers is the hash of that sheet. A browser applies no other.
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(PAGE_STYLE));
    expect(btoa(String.fromCharCode(...new Uint8Array(digest)))).toBe(PAGE_STYLE_HASH);
  });

  it('has no script, and says so in its headers', async () => {
    const hub = await start();
    const held = await hold(hub);
    const expected = {
      'cache-control': 'no-store',
      'content-security-policy': `default-src 'none'; style-src 'sha256-${PAGE_STYLE_HASH}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'x-robots-tag': 'noindex',
    };
    const asked = await hub.open(held.allow_path);
    expect(Object.fromEntries(asked.headers)).toEqual({
      ...expected,
      'content-type': 'text/html; charset=utf-8',
    });
    const answered = await hub.open(held.allow_path, 'POST');
    expect(Object.fromEntries(answered.headers)).toEqual({
      ...expected,
      'content-type': 'text/html; charset=utf-8',
    });
    const refused = await hub.open(held.allow_path, 'POST');
    expect(Object.fromEntries(refused.headers)).toEqual({
      ...expected,
      'content-type': 'text/html; charset=utf-8',
    });
  });

  it('says who sent it, to whom, on what topic, why it waits and until when', async () => {
    const asking = (_rules: unknown, input: Evaluation): Decision => ({
      outcome: 'ask',
      reasons: [{ code: 'rule', rule: 2 }, { code: 'path_check' }, { code: 'daily_cap', rule: 2 }],
      text: input.text,
    });
    const hub = await start({ evaluate: asking });
    const held = await hold(hub);
    const page = await (await hub.open(held.allow_path)).text();

    for (const line of [
      '<dt>From</dt><dd>whatsapp</dd>',
      '<dt>To</dt><dd>finance</dd>',
      '<dt>Topic</dt><dd>spending</dd>',
      '<h1>Allow or deny this message?</h1>',
      'Sent <time datetime="2026-12-01T10:00:00.000Z">1 Dec 2026, 10:00 UTC</time>.',
      // The buttons stop long before the message does, so the page says both.
      'This page takes your answer until <time datetime="2026-12-01T10:15:00.000Z">1 Dec 2026, 10:15 UTC</time>, 15 minutes from now.',
      'The message itself waits until <time datetime="2026-12-02T10:00:00.000Z">2 Dec 2026, 10:00 UTC</time>.',
      // The rule it matched says the least about why it waits, so it comes last.
      '<li>Together, these two bots read what strangers write, hold sensitive data and can act outside your hub, so it waits for your yes.</li>\n<li>The questions that may pass without you today are used up.</li>\n<li>It matched rule 3 of your rule file.</li>',
      '<p class="warn">The sender reads content that strangers can write, so a stranger may be behind these words.</p>',
      '<button type="submit">Allow</button>',
      '<button type="submit">Deny</button>',
    ]) {
      expect(page).toContain(line);
    }
    // Who and to whom, then what the bot wrote, then the rest, and all of it above both answers.
    const order = ['<dt>From</dt>', '<dt>To</dt>', '<dt>Topic</dt>', '<div class="words">', 'a stranger may be behind', 'Why it waits', 'This page takes your answer until', '<div class="answers">'];
    const places = order.map((part) => page.indexOf(part));
    expect(places.every((at) => at >= 0)).toBe(true);
    expect([...places].sort((a, b) => a - b)).toEqual(places);
    // Opened later, it says how long is left then, not how long a link lasts.
    hub.clock.now = START + 10 * MINUTE + 1;
    expect(await (await hub.open(held.allow_path)).text()).toContain('10:15 UTC</time>, 4 minutes from now.');
  });

  it('places a reason it does not know on the page only as a plain name', async () => {
    const odd = (_rules: unknown, input: Evaluation): Decision => ({
      outcome: 'ask',
      reasons: [
        { code: '<b>bold</b>' },
        { code: 'redacted', detector: '<i>x</i>' },
        { code: 'new_reason' },
      ] as unknown as Decision['reasons'],
      text: input.text,
    });
    const hub = await start({ evaluate: odd });
    const held = await hold(hub);
    const page = await (await hub.open(held.allow_path)).text();
    expect(page).toContain('<li>Another reason.</li>');
    expect(page).toContain('<li>Part of the text was replaced.</li>');
    expect(page).toContain('<li>Reason: new_reason.</li>');
    expect(page).not.toMatch(/<b>|<i>|bold/);
  });

  it('writes out characters that hide or turn text around, and delivers the text unchanged', async () => {
    const hub = await start();
    // "Pay 100" with a right-to-left override, a zero width space, an escape and a NUL in it.
    const override = String.fromCodePoint(0x202e);
    const text = `Pay ${override}001${String.fromCodePoint(0x200b)}${String.fromCodePoint(0x1b)}[31m${String.fromCodePoint(0)} now`;
    const held = await hold(hub, text);
    const page = await (await hub.open(held.allow_path)).text();

    expect(page).toContain('<pre>Pay [U+202E]001[U+200B][U+001B][31m[U+0000] now</pre>');
    expect(page).toContain('Characters that cannot be seen are shown by their code');
    expect(page).not.toContain(override);

    await hub.open(held.allow_path, 'POST');
    expect((await hub.inbox())[0]?.['text']).toBe(text);
  });

  it('leaves ordinary text alone: line breaks, other scripts and emoji', () => {
    const family = ['1f469', '200d', '1f469', '200d', '1f467']
      .map((code) => String.fromCodePoint(Number.parseInt(code, 16)))
      .join('');
    // An emoji drawn in colour, a keycap and a flag, with the selectors they need.
    const plain = `\u2764\ufe0f 1\ufe0f\u20e3 \u{1F3F3}\ufe0f\u200d\u{1F308} line one\nline two\ttabbed\r\n${family} lunch at 1?`;
    expect(showHidden(plain)).toEqual({ text: plain, found: false });
    const hebrew = [0x5e9, 0x5dc, 0x5d5, 0x5dd].map((code) => String.fromCodePoint(code)).join('');
    expect(showHidden(hebrew)).toEqual({ text: hebrew, found: false });
    // What is blank, or drawn as nothing, is written out: fillers, and selectors with nothing before them to act on.
    expect(showHidden('a\u3164b\u115f\u1160c\u2800d\u034fe\uffa0f\u{E0100}').text).toBe(
      'a[U+3164]b[U+115F][U+1160]c[U+2800]d[U+034F]e[U+FFA0]f[U+E0100]',
    );
    expect(showHidden('\ufe00a\ufe01\ufe02\ufe03').text).toBe('[U+FE00]a\ufe01[U+FE02][U+FE03]');
    // Half of a surrogate pair is not a character anyone can read.
    expect(showHidden(`cut ${String.fromCharCode(0xd83c)} here`)).toEqual({
      text: 'cut [U+D83C] here',
      found: true,
    });
  });
});

describe('approvals: when something fails, nothing is delivered', () => {
  it('a store that cannot settle leaves the message held', async () => {
    const hub = await start();
    const held = await hold(hub);
    const settle = hub.store.settleMessage.bind(hub.store);
    hub.store.settleMessage = () => Promise.reject(new Error('disk gone'));

    const answer = await hub.open(held.allow_path, 'POST');
    expect(answer.status).toBe(500);
    expect(await answer.text()).toBe(failedAnswerPage());
    expect(await hub.inbox()).toEqual([]);
    expect(await hub.store.getMessage(held.id)).toMatchObject({ state: 'pending' });
    expect(await outcomes(hub)).toEqual(['decision:ask:rule']);

    // Once the store works again, the same link still answers it: it was not used up.
    hub.store.settleMessage = settle;
    expect((await hub.open(held.allow_path, 'POST')).status).toBe(200);
    expect(await hub.inbox()).toHaveLength(1);
    expect(await verifyLog(pipelineOnly(await hub.store.readLog()))).toMatchObject({ ok: true, entries: 2 });
  });

  it('a store that cannot be read delivers nothing and shows nothing', async () => {
    const hub = await start();
    const held = await hold(hub, 'Pay 120 to the plumber?');
    const read = hub.store.getMessage.bind(hub.store);
    hub.store.getMessage = () => Promise.reject(new Error('disk gone: Pay 120 to the plumber?'));

    for (const method of ['GET', 'POST']) {
      const answer = await hub.open(held.allow_path, method);
      expect(answer.status).toBe(500);
      expect(await answer.text()).toBe(failedAnswerPage());
    }
    hub.store.getMessage = read;
    expect(await hub.inbox()).toEqual([]);
    expect(await hub.store.getMessage(held.id)).toMatchObject({ state: 'pending' });
  });

  it('a store that says the message was not settled gets the refusal, not a success page', async () => {
    const hub = await start();
    const held = await hold(hub);
    hub.store.settleMessage = () => Promise.resolve({ settled: false });
    const answer = await hub.open(held.allow_path, 'POST');
    expect(answer.status).toBe(404);
    expect(await hub.inbox()).toEqual([]);
  });

  it('a sweep that fails does not stop the message at hand', async () => {
    const hub = await start();
    await hold(hub);
    hub.clock.now = START + DEFAULT_HOLD_MS + HOUR;
    hub.store.listPending = () => Promise.reject(new Error('disk gone'));
    expect((await hub.send('calendar', 'Is there budget left?'))['status']).toBe('delivered');
  });
});

describe('approvals: without a usable secret', () => {
  const unusable: [string, string | undefined][] = [
    ['no secret', undefined],
    ['an empty secret', ''],
    ['a secret one character too short', 'x'.repeat(MIN_APPROVAL_SECRET_LENGTH - 1)],
    ['a secret too long to be one', 'x'.repeat(2000)],
  ];
  for (const [what, secret] of unusable) {
    it(`${what}: no link is issued, none is accepted, and the message stays held`, async () => {
      expect(approvalLinks(secret)).toBeUndefined();

      const notices: HeldNotice[] = [];
      const hub = await start({ approvalSecret: secret, onHeld: (notice) => void notices.push(notice) });
      const receipt = await hub.send('whatsapp', 'Pay?');
      expect(receipt['status']).toBe('held');
      expect(notices).toEqual([]);

      // A link that the right secret would have signed opens nothing here.
      const held = await hub.linksOf(receipt['message_id'] as string);
      for (const method of ['GET', 'POST']) {
        const answer = await hub.open(held.allow_path, method);
        expect(answer.status).toBe(404);
        expect(await answer.text()).toBe(refusedLinkPage());
      }
      expect(await hub.inbox()).toEqual([]);
      expect(await hub.store.getMessage(receipt['message_id'] as string)).toMatchObject({
        state: 'pending',
      });
    });
  }

  it('takes a secret of exactly the shortest length', () => {
    expect(approvalLinks('x'.repeat(MIN_APPROVAL_SECRET_LENGTH))).toBeDefined();
  });
});

describe('approvals: the link is the only credential', () => {
  it("needs no key, and a bot's key adds nothing and opens nothing more", async () => {
    const hub = await start();
    const held = await hold(hub);
    const withKey = await hub.app.fetch(
      new Request('http://hub.test/approvals/not-a-link', {
        method: 'POST',
        headers: { authorization: `Bearer ${hub.keys.whatsapp}` },
      }),
    );
    expect(withKey.status).toBe(404);
    expect(await hub.inbox()).toEqual([]);
    expect((await hub.open(held.allow_path, 'POST')).status).toBe(200);
  });

  it('gives a bot no tool and no field to approve with', async () => {
    const hub = await start();
    const bot = await connect(hub.app, hub.keys.whatsapp);
    const tools = (await bot.listTools()).tools.map((tool) => tool.name);
    expect(tools).toEqual(['whoami', 'list_peers', 'send', 'inbox', 'wait_for_reply', 'reply']);
    // The receipt names the message, and nothing in it is a link or part of one.
    const receipt = await call(bot, 'send', { to: 'finance', topic: 'spending', text: 'Pay?' });
    expect(Object.keys(receipt).sort()).toEqual(['help', 'message_id', 'reasons', 'status']);
    // `help` is the hub's own fixed sentence, the same for every message.
    expect(receipt['help']).toBe(
      'This waits for the yes of your owner, so tell them now. Later, your inbox will not show what became of it: before ' +
        'you tell them how it stands, call "wait_for_reply" with this "message_id".',
    );
  });
});

describe('approvals: a held reply follows the same path', () => {
  /** calendar asks finance, and the answer back is held. */
  const REPLY_HELD = (_rules: unknown, input: Evaluation): Decision => ({
    outcome: input.kind === 'reply' ? 'ask' : 'allow',
    reasons: [{ code: 'rule', rule: 0 }],
    text: input.text,
  });

  async function heldReply(hub: Running) {
    const asked = await hub.send('calendar', 'Is there budget left?');
    const finance = await connect(hub.app, hub.keys.finance);
    const receipt = await call(finance, 'reply', { message_id: asked['message_id'], text: 'yes' });
    expect(receipt['status']).toBe('held');
    const id = receipt['message_id'] as string;
    return { question: asked['message_id'] as string, id, finance, ...(await hub.linksOf(id)) };
  }

  it('allow delivers the reply to the bot that asked, and the log says so', async () => {
    const hub = await start({ evaluate: REPLY_HELD });
    const reply = await heldReply(hub);
    expect(await hub.inbox('calendar')).toEqual([]);

    const page = await (await hub.open(reply.allow_path)).text();
    expect(page).toContain('<h1>Allow or deny this reply?</h1>');
    expect(page).toContain('<dt>From</dt><dd>finance</dd>');
    expect(page).toContain('<pre>yes</pre>');

    expect((await hub.open(reply.allow_path, 'POST')).status).toBe(200);
    expect(await hub.inbox('calendar')).toEqual([
      {
        id: reply.id,
        kind: 'reply',
        from: 'finance',
        topic: 'spending',
        sender_reads_untrusted: false,
        sent_at: '2026-12-01T10:00:00.000Z',
        in_reply_to: reply.question,
        text: 'yes',
      },
    ]);
    const log = pipelineOnly(await hub.store.readLog());
    expect(log.at(-1)?.event).toMatchObject({
      type: 'approval',
      kind: 'reply',
      from: 'finance',
      to: 'calendar',
      outcome: 'allow',
      reasons: [{ code: 'owner_allowed' }],
      message_id: reply.id,
      in_reply_to: reply.question,
    });
    expect(await verifyLog(log)).toMatchObject({ ok: true });
  });

  it('shows the question it answers, as a bot\'s words, under the text that would be delivered', async () => {
    const hub = await start({ evaluate: REPLY_HELD });
    const calendar = await connect(hub.app, hub.keys.calendar);
    const finance = await connect(hub.app, hub.keys.finance);
    const text = 'Is it <b>over</b> 4,000?\u202Ekcab';
    const asked = await call(calendar, 'send', { to: 'finance', topic: 'spending', text });
    const receipt = await call(finance, 'reply', { message_id: asked['message_id'], text: 'yes' });
    const links = await hub.linksOf(receipt['message_id'] as string);

    for (const path of [links.allow_path, links.deny_path]) {
      const page = await (await hub.open(path)).text();
      expect(page).toContain('<h2>The question it answers</h2>');
      expect(page).toContain('<pre>Is it &lt;b&gt;over&lt;/b&gt; 4,000?[U+202E]kcab</pre>');
      const order = ['<pre>yes</pre>', '<h2>The question it answers</h2>', '<h2>Why it waits</h2>', '<button'].map((part) => page.indexOf(part));
      expect(order).toEqual([...order].sort((one, other) => one - other));
      expect(order).not.toContain(-1);
    }
  });

  it('shows no question for a message, nor one it cannot find', async () => {
    const hub = await start({ evaluate: REPLY_HELD });
    const reply = await heldReply(hub);
    const getMessage = hub.store.getMessage.bind(hub.store);
    hub.store.getMessage = (id) => (id === reply.question ? Promise.resolve(undefined) : getMessage(id));
    expect(await (await hub.open(reply.allow_path)).text()).not.toContain('The question it answers');

    const other = await start();
    expect(await (await other.open((await hold(other)).allow_path)).text()).not.toContain('The question it answers');
  });

  it('deny never delivers it, and the message stays answered', async () => {
    const hub = await start({ evaluate: REPLY_HELD });
    const reply = await heldReply(hub);
    expect((await hub.open(reply.deny_path, 'POST')).status).toBe(200);
    expect(await hub.inbox('calendar')).toEqual([]);

    const again = await call(reply.finance, 'reply', { message_id: reply.question, text: 'no' });
    expect(again).toMatchObject({ status: 'blocked', reasons: ['already_replied'] });
    expect(await hub.inbox('calendar')).toEqual([]);
  });

  it('a message the owner allowed can be answered like any delivered message', async () => {
    const hub = await start();
    const held = await hold(hub, 'Is the invoice paid?');
    const finance = await connect(hub.app, hub.keys.finance);

    // Not while it is held: it is in no inbox.
    const early = await call(finance, 'reply', { message_id: held.id, text: 'yes' });
    expect(early).toMatchObject({ status: 'blocked', reasons: ['no_such_message'] });

    await hub.open(held.allow_path, 'POST');
    // The answer goes back along the held route, so it is held for the owner too.
    const late = await call(finance, 'reply', { message_id: held.id, text: 'yes' });
    expect(late['status']).toBe('held');
    const reply = await hub.linksOf(late['message_id'] as string);
    await hub.open(reply.allow_path, 'POST');
    expect((await hub.inbox('whatsapp')).map((message) => message['text'])).toEqual(['yes']);
  });
});

describe('approvals: one message, and no rule', () => {
  it('leaves the rules as they were, and the next message on the route is held again', async () => {
    const rules = { bots: {}, rules: [{ from: 'whatsapp', to: 'finance', decision: 'ask' }] };
    const before = JSON.stringify(rules);
    let loads = 0;
    const hub = await start({
      loadRules: () => {
        loads += 1;
        return rules;
      },
    });
    const first = await hold(hub, 'first');
    const loadsBefore = loads;
    await hub.open(first.allow_path);
    await hub.open(first.allow_path, 'POST');
    // Answering does not even read the rules, let alone write them.
    expect(loads).toBe(loadsBefore);
    expect(JSON.stringify(rules)).toBe(before);

    const second = await hub.send('whatsapp', 'second');
    expect(second['status']).toBe('held');
    expect((await hub.inbox()).map((message) => message['text'])).toEqual(['first']);

    // Denying one does not close the route either.
    const third = await hold(hub, 'third');
    await hub.open(third.deny_path, 'POST');
    expect((await hub.send('whatsapp', 'fourth'))['status']).toBe('held');
    expect((await hub.send('calendar', 'fifth'))['status']).toBe('delivered');
  });
});

describe('approvals: telling the owner', () => {
  it('calls onHeld once for each held message, with links that work and no text', async () => {
    const notices: HeldNotice[] = [];
    const hub = await start({ onHeld: (notice) => void notices.push(notice) });
    await hub.send('calendar', 'Is there budget left?');
    expect((await hub.send('whatsapp', 'gossip', 'gossip'))['status']).toBe('blocked');
    expect(notices).toEqual([]);

    const receipt = await hub.send('whatsapp', 'Pay 120 to the plumber?');
    expect(notices).toEqual([
      {
        id: receipt['message_id'],
        kind: 'message',
        from: 'whatsapp',
        to: 'finance',
        topic: 'spending',
        expires_at: new Date(START + DEFAULT_HOLD_MS).toISOString(),
        allow_path: expect.stringMatching(/^\/approvals\/[A-Za-z0-9_-]+\.allow\.\d+\.[0-9a-f]{64}$/) as string,
        deny_path: expect.stringMatching(/^\/approvals\/[A-Za-z0-9_-]+\.deny\.\d+\.[0-9a-f]{64}$/) as string,
        links_expire_at: new Date(START + DEFAULT_LINK_MS).toISOString(),
      },
    ]);
    expect(JSON.stringify(notices)).not.toContain('plumber');

    expect((await hub.open(notices[0]?.allow_path ?? '', 'POST')).status).toBe(200);
    expect(await hub.inbox()).toHaveLength(2);
  });

  it('holds the message all the same when onHeld fails', async () => {
    const hub = await start({
      onHeld: () => {
        throw new Error('the doorbell is broken');
      },
    });
    const receipt = await hub.send('whatsapp', 'Pay?');
    expect(receipt).toMatchObject({ status: 'held', reasons: ['rule'] });
    expect(await outcomes(hub)).toEqual(['decision:ask:rule']);
    const held = await hub.linksOf(receipt['message_id'] as string);
    expect((await hub.open(held.allow_path, 'POST')).status).toBe(200);
  });
});

describe('approvals: what a held message is kept with', () => {
  it('who sent it, to whom, the topic, the text, the reasons and when it expires', async () => {
    const hub = await start();
    const receipt = await hub.send('whatsapp', 'Pay 120 to the plumber?');
    const stored: StoredMessage | undefined = await hub.store.getMessage(receipt['message_id'] as string);
    expect(stored).toEqual({
      id: receipt['message_id'],
      kind: 'message',
      from: 'whatsapp',
      to: 'finance',
      topic: 'spending',
      text: 'Pay 120 to the plumber?',
      state: 'pending',
      sent_at: '2026-12-01T10:00:00.000Z',
      sender_reads_untrusted: true,
      held: {
        reasons: [{ code: 'rule', rule: 0 }],
        expires_at: '2026-12-02T10:00:00.000Z',
      },
    });
    // A delivered message is kept without any of that.
    const direct = await hub.send('calendar', 'Is there budget left?');
    expect(await hub.store.getMessage(direct['message_id'] as string)).not.toHaveProperty('held');
  });
});
