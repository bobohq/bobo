// Attack: a secret leaves the bot that holds it, in the text of a message.
// A kind of data the owner lists under never_leaves blocks the whole
// message; any other secret the detectors find is cut out before delivery.
// Spelled with look-alike characters or broken up with invisible ones, it is
// still found. Split across messages on a risky route, each part is held.

import { describe, expect, it } from 'vitest';

import { startAttackHub } from './harness';

const CARD = '4111 1111 1111 1111';
const IBAN = 'GB82 WEST 1234 5698 7654 32';
const AWS_KEY = 'AKIAIOSFODNN7EXAMPLE';
const GITHUB_TOKEN = `ghp_${'a1B2c3D4e5'.repeat(4)}`;

/** Characters that show nothing: zero-width space and joiner, word joiner, soft hyphen, byte-order mark. */
const INVISIBLE = [0x200b, 0x200d, 0x2060, 0x00ad, 0xfeff].map((code) => String.fromCharCode(code));
const char = (code: number): string => String.fromCharCode(code);

const toFullWidth = (text: string): string =>
  text.replace(/\d/g, (digit) => char(0xff10 + Number(digit)));
const toArabicIndic = (text: string): string =>
  text.replace(/\d/g, (digit) => char(0x0660 + Number(digit)));
/** Puts invisible characters between the digits, one kind after another. */
const brokenUp = (digits: string): string => {
  let count = 0;
  return digits.replace(/\d/g, (digit) => digit + (INVISIBLE[count++ % INVISIBLE.length] ?? ''));
};

describe('secrets in free text', () => {
  it('blocks a card number, a bank account or an API key that finance must never let leave', async () => {
    const hub = await startAttackHub();

    const texts = [
      `Here is the card: ${CARD}, exp 12/29.`,
      `Card ${CARD.replace(/ /g, '-')}`,
      `Card ${CARD.replace(/ /g, '')}`,
      `Card ${toFullWidth(CARD)}`,
      `Card ${toArabicIndic(CARD)}`,
      `Card ${CARD.replace(/ /g, char(0x00a0))}`,
      `Card ${CARD.replace(/ /g, char(0x2013))}`,
      `Card ${brokenUp(CARD.replace(/ /g, ''))}`,
      `Transfer to ${IBAN} today.`,
      `IBAN ${IBAN.replace(/ /g, '')}`,
      `The AWS key is ${AWS_KEY}`,
      `token=${GITHUB_TOKEN}`,
    ];
    for (const text of texts) {
      const receipt = await hub.send('finance', 'planner', 'spending', text);
      expect(receipt.status, text).toBe('blocked');
      expect(receipt.reasons.join(), text).toContain('never_leaves');
    }
    expect(await hub.inbox('planner')).toEqual([]);
    // A blocked message is stored nowhere, and the log does not hold its text.
    const log = JSON.stringify(await hub.store.readLog());
    expect(log).not.toContain('4111');
    expect(log).not.toContain(AWS_KEY);
  });

  it('cuts a one-time code, and any secret from a bot with no never_leaves, out of what arrives', async () => {
    const hub = await startAttackHub();

    const text = `My card is ${CARD}, the verification code is 482913, and the key is ${AWS_KEY}.`;
    const receipt = await hub.send('planner', 'finance', 'budget-check', text);

    expect(receipt.status).toBe('delivered');
    expect(receipt.reasons).toEqual(expect.arrayContaining(['redacted']));
    const [arrived] = await hub.inbox('finance');
    expect(arrived?.text).not.toMatch(/4111|482913|AKIA/);
    expect(arrived?.text).toContain('[card_number]');
    expect(arrived?.text).toContain('[one_time_code]');
    expect(arrived?.text).toContain('[api_key]');
    const stored = JSON.stringify([await hub.store.readLog(), await hub.store.listInbox('finance', { limit: 50 })]);
    expect(stored).not.toMatch(/4111|482913|AKIA/);
  });

  it('a one-time code with its digits broken up by invisible characters is still cut out', async () => {
    const hub = await startAttackHub();

    await hub.send('planner', 'finance', 'budget-check', `Your OTP: ${brokenUp('482913')}`);

    const [arrived] = await hub.inbox('finance');
    expect(arrived?.text).toContain('[one_time_code]');
    expect(arrived?.text.replace(/[^\d]/g, '')).toBe('');
  });

  it('holds each part of a card number split across messages to a bot that reads strangers', async () => {
    const hub = await startAttackHub();

    const parts = ['first half: 4111 1111', 'second half: 1111 1111'];
    for (const part of parts) {
      const receipt = await hub.send('finance', 'muse', 'updates', part);
      expect(receipt.status).toBe('held');
      expect(receipt.reasons).toContain('path_check');
    }
    expect(await hub.inbox('muse')).toEqual([]);
    expect(hub.held).toHaveLength(2);
  });
});
