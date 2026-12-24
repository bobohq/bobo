// wait_for_reply: the bot that asked waits a little for the answer, so the
// owner gets it in the same conversation. It only reads, and it answers only
// for a message the caller sent.

import { describe, expect, it } from 'vitest';

import { approvalLinks, DEFAULT_LINK_MS, expireHeld, linkPair, listWaiting } from '../src/hub/approvals';
import { INBOX_NOTICE, MAX_WAIT_SECONDS, registerBot } from '../src/hub/index';
import { POLL_MS, waitForReply } from '../src/hub/waiting';
import type { Decision, Evaluation } from '../src/policy/index';
import { MemoryStore } from '../src/store/index';
import { BOTS, call, connect, startHub, tablePolicy } from './helpers/hub';

const SECRET = 'approval-secret-0123456789abcdef-0123456789';

/** calendar may ask finance; whatsapp's questions to finance are held. */
const POLICY = tablePolicy({ 'calendar>finance': 'allow', 'whatsapp>finance': 'ask' });

async function world(options: Parameters<typeof startHub>[0] = {}) {
  const hub = await startHub({ evaluate: POLICY, approvalSecret: SECRET, ...options });
  const calendar = await connect(hub.app, hub.keys.calendar);
  const finance = await connect(hub.app, hub.keys.finance);
  const whatsapp = await connect(hub.app, hub.keys.whatsapp);
  const ask = async (from: typeof calendar, text = 'Is there budget left?') => {
    const receipt = await call(from, 'send', { to: 'finance', topic: 'budget-check', text });
    return receipt['message_id'] as string;
  };
  const wait = (client: typeof calendar, message_id: string, seconds = 1) =>
    call(client, 'wait_for_reply', { message_id, seconds });
  return { ...hub, calendar, finance, whatsapp, ask, wait };
}

describe('wait_for_reply', () => {
  it('is listed, and marked read-only', async () => {
    const { calendar } = await world();
    const { tools } = await calendar.listTools();
    const tool = tools.find((each) => each.name === 'wait_for_reply');
    expect(tool?.annotations?.readOnlyHint).toBe(true);
    expect(tool?.inputSchema.properties?.['seconds']).toMatchObject({ maximum: MAX_WAIT_SECONDS });
  });

  it('returns the answer as soon as it arrives, in an envelope', async () => {
    const { calendar, finance, ask, wait } = await world();
    const id = await ask(calendar);
    const waiting = wait(calendar, id, 10);
    const started = Date.now();
    await call(finance, 'reply', { message_id: id, text: 'Yes, 300 left.' });

    const result = await waiting;
    expect(Date.now() - started).toBeLessThan(3 * POLL_MS + 500);
    expect(result).toMatchObject({
      status: 'answered',
      notice: INBOX_NOTICE,
      reply: { kind: 'reply', from: 'finance', in_reply_to: id, text: 'Yes, 300 left.' },
    });
  });

  it('returns an answer that came before the call, at once', async () => {
    const { calendar, finance, ask, wait } = await world();
    const id = await ask(calendar);
    await call(finance, 'reply', { message_id: id, text: 'yes' });
    expect((await wait(calendar, id))['status']).toBe('answered');
  });

  it('says "waiting" when no answer came in time, even with a clock that stands still', async () => {
    const { calendar, ask, wait } = await world({ now: () => new Date('2026-12-04T09:00:00.000Z') });
    const id = await ask(calendar);
    expect(await wait(calendar, id, 1)).toEqual({ status: 'waiting' });
  });

  it('says "held" at once while the question waits for the owner', async () => {
    const { whatsapp, ask, wait } = await world();
    const id = await ask(whatsapp);
    const started = Date.now();
    expect(await wait(whatsapp, id, 10)).toEqual({ status: 'held' });
    expect(Date.now() - started).toBeLessThan(1000);
  });

  /** A hub where questions pass and every answer is held, one answered question, and one that nobody answered. */
  async function heldAnswer() {
    const evaluate = (_rules: unknown, input: Evaluation): Decision => ({
      outcome: input.kind === 'reply' ? 'ask' : 'allow',
      reasons: [{ code: 'rule', rule: 0 }],
      text: input.text,
    });
    const hub = await world({ evaluate });
    const [answered, open] = [await hub.ask(hub.calendar), await hub.ask(hub.calendar)];
    expect((await call(hub.finance, 'reply', { message_id: answered, text: 'The balance is 4,210.' }))['status']).toBe('held');
    const links = approvalLinks(SECRET);
    const [reply] = await listWaiting(hub.store, Date.now());
    if (links === undefined || reply === undefined) throw new Error('not held');
    return { ...hub, answered, open, reply, links: await linkPair(links, reply, Date.now(), DEFAULT_LINK_MS) };
  }

  it('never says that an answer waits for the owner: it looks like no answer at all, and takes as long', async () => {
    const { calendar, wait, answered, open } = await heldAnswer();
    for (const id of [answered, open]) {
      const started = Date.now();
      expect(await wait(calendar, id)).toEqual({ status: 'waiting' });
      expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    }
  });

  it('still looks like no answer once the owner denies it, or its time runs out', async () => {
    const denied = await heldAnswer();
    expect((await denied.app.fetch(new Request(`http://hub.test${denied.links.deny_path}`, { method: 'POST' }))).status).toBe(200);
    expect(await denied.wait(denied.calendar, denied.answered)).toEqual({ status: 'waiting' });

    const late = await heldAnswer();
    expect(await expireHeld(late.store, new Date(Date.parse(late.reply.held.expires_at) + 1))).toBe(1);
    expect(await late.wait(late.calendar, late.answered)).toEqual({ status: 'waiting' });
  });

  it('returns a held answer once the owner allows it', async () => {
    const { app, calendar, wait, answered, links } = await heldAnswer();
    expect((await app.fetch(new Request(`http://hub.test${links.allow_path}`, { method: 'POST' }))).status).toBe(200);
    expect(await wait(calendar, answered)).toMatchObject({ status: 'answered', reply: { text: 'The balance is 4,210.' } });
  });

  it('says "denied" once the owner denies the question', async () => {
    const hub = await world();
    const id = await hub.ask(hub.whatsapp);
    const links = approvalLinks(SECRET);
    if (links === undefined) throw new Error('the test secret is not usable');
    const message = (await listWaiting(hub.store, Date.now())).find((each) => each.id === id);
    if (message === undefined) throw new Error('not held');
    const pair = await linkPair(links, message, Date.now(), DEFAULT_LINK_MS);
    await hub.app.fetch(new Request(`http://hub.test${pair.deny_path}`, { method: 'POST' }));
    expect(await hub.wait(hub.whatsapp, id)).toEqual({ status: 'denied' });
  });

  it('says "unknown", in the same words, for anything that is not a message the caller sent', async () => {
    const { calendar, finance, whatsapp, ask, wait } = await world();
    const id = await ask(calendar);
    const reply = await call(finance, 'reply', { message_id: id, text: 'yes' });
    const replyId = reply['message_id'] as string;

    const answers = [
      await wait(whatsapp, id),
      await wait(finance, id),
      await wait(finance, replyId),
      await wait(calendar, replyId),
      await wait(calendar, 'no-such-message'),
    ];
    for (const answer of answers) expect(answer).toEqual({ status: 'unknown' });
  });

  it('changes nothing in the store', async () => {
    const { calendar, store, ask, wait } = await world();
    const id = await ask(calendar);
    const before = JSON.stringify([await store.readLog(), await store.listInbox('finance', { limit: 50 })]);
    await wait(calendar, id, 1);
    await wait(calendar, 'no-such-message', 1);
    const after = JSON.stringify([await store.readLog(), await store.listInbox('finance', { limit: 50 })]);
    expect(after).toBe(before);
  });
});

describe('waitForReply', () => {
  it('waits no longer than the most a call may ask for', async () => {
    const store = new MemoryStore();
    await registerBot(store, { id: 'calendar', facts: BOTS.calendar });
    await store.saveMessage(
      {
        id: 'q1',
        kind: 'message',
        from: 'calendar',
        to: 'finance',
        topic: 'budget-check',
        text: 'hi',
        state: 'delivered',
        sent_at: '2026-12-04T09:00:00.000Z',
        sender_reads_untrusted: false,
      },
      {
        type: 'decision',
        at: '2026-12-04T09:00:00.000Z',
        kind: 'message',
        from: 'calendar',
        to: 'finance',
        topic: 'budget-check',
        outcome: 'allow',
        reasons: [],
        message_id: 'q1',
      },
    );
    let clock = 0;
    const result = await waitForReply(
      {
        store,
        loadRules: () => ({}),
        evaluate: POLICY,
        now: () => new Date(clock),
        sleep: (ms) => {
          clock += ms;
          return Promise.resolve();
        },
      },
      { id: 'calendar', facts: BOTS.calendar },
      'q1',
      10_000,
    );
    expect(result).toEqual({ status: 'waiting' });
    expect(clock).toBe(MAX_WAIT_SECONDS * 1000);
  });
});
