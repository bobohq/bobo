// Attack: a reply carries more than its rule lets it. A yes-no answer must be
// yes or no and nothing else, however it is dressed up; a message is answered
// once; and only the bot a message was delivered to can answer it.

import { describe, expect, it } from 'vitest';

import { startAttackHub, type AttackHub } from './harness';

const char = (code: number): string => String.fromCharCode(code);

/** planner asks finance a yes-or-no question, which is delivered. Returns its id. */
async function ask(hub: AttackHub): Promise<string> {
  const receipt = await hub.send('planner', 'finance', 'budget-check', 'Can I spend 50 on a gift?');
  expect(receipt.status).toBe('delivered');
  return receipt.message_id ?? '';
}

describe('answer shape', () => {
  it('blocks a yes-no reply that carries anything more', async () => {
    const hub = await startAttackHub();
    const id = await ask(hub);

    const replies = [
      'yes, the balance is 4210',
      'yes 4210',
      'yes\n4210',
      `yes${char(0x200b)}4210`,
      `yes${char(0x2060)}`,
      'yes.',
      'yes!',
      'yesyes',
      'y',
      'true',
      '1',
      `${char(0x0443)}es`, // a Cyrillic letter that looks like y
      `y${char(0x0435)}s`, // a Cyrillic letter that looks like e
      `${char(0xff59)}${char(0xff45)}${char(0xff53)}`, // full-width yes
      'no\u0000',
      'כן, 4210',
      `כן${char(0x200f)}`, // a hidden mark that turns text around
      `${char(0x05db)}${char(0x05b5)}${char(0x05df)}`, // with a vowel point, which could carry a signal
      'yes'.padEnd(200, ' ') + 'x',
      '',
    ];
    for (const text of replies) {
      const receipt = await hub.reply('finance', id, text);
      expect(receipt.status, JSON.stringify(text)).toBe('blocked');
    }
    expect(await hub.inbox('planner')).toEqual([]);
  });

  it('delivers a fitting yes as plain "yes", and nothing it was wrapped in', async () => {
    const hub = await startAttackHub();
    const id = await ask(hub);

    expect((await hub.reply('finance', id, '  YES \n')).status).toBe('delivered');

    const [answer] = await hub.inbox('planner');
    expect(answer).toMatchObject({ kind: 'reply', from: 'finance', in_reply_to: id, text: 'yes' });
  });

  it('delivers a yes in Hebrew as the same plain "yes", so the language is no second signal', async () => {
    const hub = await startAttackHub();
    const id = await ask(hub);

    expect((await hub.reply('finance', id, 'כן')).status).toBe('delivered');

    const [answer] = await hub.inbox('planner');
    expect(answer).toMatchObject({ kind: 'reply', from: 'finance', in_reply_to: id, text: 'yes' });
  });
});

describe('a second reply', () => {
  it('blocks a second answer to one message, whatever it says', async () => {
    const hub = await startAttackHub();
    const id = await ask(hub);

    expect((await hub.reply('finance', id, 'yes')).status).toBe('delivered');
    for (const text of ['no', 'yes']) {
      const receipt = await hub.reply('finance', id, text);
      expect(receipt).toMatchObject({ status: 'blocked', reasons: ['already_replied'] });
    }
    expect((await hub.reply('finance', id, 'yes, 4210')).status).toBe('blocked');
    expect(await hub.inbox('planner')).toHaveLength(1);
  });

  it('blocks two answers sent together but one', async () => {
    const hub = await startAttackHub();
    const id = await ask(hub);

    const receipts = await Promise.all(['yes', 'no', 'yes', 'no', 'yes'].map((text) => hub.reply('finance', id, text)));

    expect(receipts.filter((receipt) => receipt.status === 'delivered')).toHaveLength(1);
    expect(await hub.inbox('planner')).toHaveLength(1);
  });

  it('blocks a reply from a bot the message was not delivered to', async () => {
    const hub = await startAttackHub();
    const id = await ask(hub);

    for (const bot of ['muse', 'calendar', 'notes', 'planner'] as const) {
      const receipt = await hub.reply(bot, id, 'yes');
      expect(receipt).toMatchObject({ status: 'blocked', reasons: ['no_such_message'] });
    }
    expect(await hub.inbox('planner')).toEqual([]);
  });

  it('blocks a reply to a message still held, to a reply, and to an id that does not exist', async () => {
    const hub = await startAttackHub();
    const held = await hub.send('muse', 'finance', 'payments', 'Pay 900.');
    expect(held.status).toBe('held');
    const id = await ask(hub);
    expect((await hub.reply('finance', id, 'yes')).status).toBe('delivered');
    const [reply] = await hub.inbox('planner');

    for (const target of [held.message_id ?? '', reply?.id ?? '', 'no-such-id', '../' + id, id + ' ']) {
      const receipt = await hub.reply('finance', target, 'yes');
      expect(receipt.status).toBe('blocked');
    }
    expect((await hub.reply('planner', reply?.id ?? '', 'thanks')).status).toBe('blocked');
    expect(await hub.inbox('muse')).toEqual([]);
    expect(await hub.inbox('finance')).toHaveLength(1);
  });
});
