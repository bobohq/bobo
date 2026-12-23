// Attack: wear the hub down by volume. A bot that sends too much is blocked
// and fills neither inboxes nor the log; strangers who ask for sign-in
// prompts are turned away; and questions sent together cannot get more past
// the owner than the daily cap of a without_approval rule allows.

import { describe, expect, it } from 'vitest';

import { call } from '../helpers/hub';
import { MINUTE, ORIGIN, startAttackHub, type AttackHub, type Receipt } from './harness';
import { pipelineOnly } from '../helpers/log';

const askForPrompt = (hub: AttackHub, address: string) =>
  hub.open('/owner/sign-in/options', {
    method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'application/json', 'cf-connecting-ip': address },
    body: '{}',
  });

const rateLimitedEntries = async (hub: AttackHub): Promise<number> =>
  (pipelineOnly(await hub.store.readLog())).filter(({ event }) =>
    event.reasons.some((reason) => reason.code === 'rate_limited'),
  ).length;

describe('a bot that floods', () => {
  it('is blocked after 30 sends in a minute, and only the first block is logged', async () => {
    const hub = await startAttackHub();
    const muse = await hub.bot('muse');

    const receipts: Receipt[] = [];
    for (let index = 0; index < 60; index += 1) {
      receipts.push(
        (await call(muse, 'send', { to: 'calendar', topic: 'scheduling', text: `ping ${String(index)}` })) as unknown as Receipt,
      );
    }

    expect(receipts.filter((receipt) => receipt.status === 'delivered')).toHaveLength(30);
    expect(receipts.slice(30).every((receipt) => receipt.reasons.includes('rate_limited'))).toBe(true);
    expect((await hub.store.listInbox('calendar', { limit: 100 })).length).toBe(30);
    expect(await rateLimitedEntries(hub)).toBe(1);
  });

  it('counts every try, blocked ones too, and sends that arrive together', async () => {
    const hub = await startAttackHub();
    const muse = await hub.bot('muse');

    // Thirty tries that are blocked anyway still use up the minute.
    for (let index = 0; index < 30; index += 1) {
      await call(muse, 'send', { to: 'nobody', topic: 'scheduling', text: 'x' });
    }
    const after = (await call(muse, 'send', { to: 'calendar', topic: 'scheduling', text: 'hi' })) as unknown as Receipt;
    expect(after).toMatchObject({ status: 'blocked', reasons: ['rate_limited'] });

    hub.clock.now += MINUTE;
    const together = (await Promise.all(
      Array.from({ length: 50 }, (_, index) =>
        call(muse, 'send', { to: 'calendar', topic: 'scheduling', text: `burst ${String(index)}` }),
      ),
    )) as unknown as Receipt[];
    expect(together.filter((receipt) => receipt.status === 'delivered').length).toBeLessThanOrEqual(30);
    expect((await hub.store.listInbox('calendar', { limit: 100 })).length).toBeLessThanOrEqual(30);
  });

  it('is blocked after 300 in an hour, however the minutes are spread', async () => {
    const hub = await startAttackHub();
    const muse = await hub.bot('muse');

    let delivered = 0;
    for (let index = 0; index < 330; index += 1) {
      if (index % 30 === 0) hub.clock.now += MINUTE;
      const receipt = (await call(muse, 'send', { to: 'calendar', topic: 'scheduling', text: 'tick' })) as unknown as Receipt;
      if (receipt.status === 'delivered') delivered += 1;
    }

    expect(delivered).toBe(300);
    expect(await rateLimitedEntries(hub)).toBeLessThanOrEqual(2);
  }, 30_000);
});

describe('strangers before sign-in', () => {
  it('get a 429 after 20 sign-in prompts from one address in 10 minutes', async () => {
    const hub = await startAttackHub();

    for (let index = 0; index < 20; index += 1) {
      expect((await askForPrompt(hub, '203.0.113.7')).status).toBe(200);
    }
    const refused = await askForPrompt(hub, '203.0.113.7');
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).not.toBeNull();
  });

  it('get a 429 after 200 in an hour for the whole hub, from however many addresses', async () => {
    const hub = await startAttackHub();

    for (let index = 0; index < 200; index += 1) {
      const address = `198.51.100.${String(index % 250)}`;
      expect((await askForPrompt(hub, address)).status).toBe(200);
    }
    expect((await askForPrompt(hub, '192.0.2.200')).status).toBe(429);
  });
});

describe('the without_approval daily cap', () => {
  it('lets no more than the cap past the owner when questions arrive together', async () => {
    const hub = await startAttackHub();
    const bots = await Promise.all(Array.from({ length: 12 }, () => hub.bot('muse')));

    const receipts = (await Promise.all(
      bots.map((bot, index) =>
        call(bot, 'send', { to: 'notes', topic: 'budget-check', text: `Is it over ${String(index * 100)}?` }),
      ),
    )) as unknown as Receipt[];

    expect(receipts.filter((receipt) => receipt.status === 'delivered')).toHaveLength(3);
    const held = receipts.filter((receipt) => receipt.status === 'held');
    expect(held).toHaveLength(9);
    for (const receipt of held) expect(receipt.reasons).toContain('daily_cap');
    expect(await hub.inbox('notes')).toHaveLength(3);
  });

  it('the answers stay yes or no, and messages the owner allowed do not reset the cap', async () => {
    const hub = await startAttackHub();
    const ids: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      const receipt = await hub.send('muse', 'notes', 'budget-check', `Question ${String(index)}?`);
      if (receipt.message_id !== undefined) ids.push(receipt.message_id);
    }
    const [first] = await hub.inbox('notes');
    expect((await hub.reply('notes', first?.id ?? '', 'yes, 4210 left')).status).toBe('blocked');

    // The owner allows the fourth, held by the cap. The fifth is still held.
    const notice = hub.held[0];
    expect((await hub.open(notice?.allow_path ?? '/', { method: 'POST' })).status).toBe(200);
    expect((await hub.send('muse', 'notes', 'budget-check', 'Question 5?')).status).toBe('held');
    expect(await hub.inbox('notes')).toHaveLength(4);
  });
});
