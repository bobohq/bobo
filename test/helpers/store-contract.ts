// What the Store interface promises, written once and run against every
// adapter. An adapter that passes this suite can be swapped for another
// without the hub noticing. A new promise goes here, not in one adapter's
// own test.

import { describe, expect, it } from 'vitest';

import {
  verifyLog,
  type ApprovalEvent,
  type BotRecord,
  type DecisionEvent,
  type LogEntry,
  type LogPage,
  type Store,
  type StoredMessage,
} from '../../src/store/index';
import { pipelineOnly } from './log';

export const bot = (id: string, keyHash: string): BotRecord => ({
  id,
  key_hash: keyHash.repeat(64),
  facts: { reads_untrusted: false, holds_sensitive: true, acts_outside: false },
});

let counter = 0;
export const message = (extra: Partial<StoredMessage> = {}): StoredMessage => {
  counter += 1;
  return {
    id: `m${String(counter)}`,
    kind: 'message',
    from: 'calendar',
    to: 'finance',
    topic: 'budget-check',
    text: 'Is there budget left?',
    state: 'delivered',
    sent_at: '2026-12-01T10:00:00.000Z',
    sender_reads_untrusted: false,
    ...extra,
  };
};

export const decision = (stored: StoredMessage): DecisionEvent => ({
  type: 'decision',
  at: stored.sent_at,
  kind: stored.kind,
  from: stored.from,
  to: stored.to,
  topic: stored.topic,
  outcome: stored.state === 'delivered' ? 'allow' : 'ask',
  reasons: [{ code: 'rule', rule: 1 }],
  message_id: stored.id,
});

export const blocked = (n = 0): DecisionEvent => ({
  type: 'decision',
  at: `2026-12-01T10:00:${String(n % 60).padStart(2, '0')}.000Z`,
  kind: 'message',
  from: 'calendar',
  to: 'finance',
  topic: 'gossip',
  outcome: 'block',
  reasons: [{ code: 'no_rule' }],
});

export const save = (store: Store, stored: StoredMessage) =>
  store.saveMessage(stored, decision(stored));

/** A message the pipeline held, with what the owner needs to answer it later. */
export const heldMessage = (extra: Partial<StoredMessage> = {}): StoredMessage =>
  message({
    state: 'pending',
    held: {
      reasons: [{ code: 'rule', rule: 2 }, { code: 'path_check' }],
      expires_at: '2026-12-02T10:00:00.000Z',
    },
    ...extra,
  });

type Ending = 'owner_allowed' | 'owner_denied' | 'expired';

/** The log event for the end of a held message's wait. */
export const answered = (stored: StoredMessage, code: Ending): ApprovalEvent => ({
  type: 'approval',
  at: '2026-12-01T10:05:00.000Z',
  kind: stored.kind,
  from: stored.from,
  to: stored.to,
  topic: stored.topic,
  outcome: code === 'owner_allowed' ? 'allow' : 'block',
  reasons: [{ code }],
  message_id: stored.id,
  ...(stored.in_reply_to === undefined ? {} : { in_reply_to: stored.in_reply_to }),
});

const STATE_OF = {
  owner_allowed: 'delivered',
  owner_denied: 'denied',
  expired: 'expired',
} as const;

export const settle = (store: Store, stored: StoredMessage, code: Ending) =>
  store.settleMessage(stored.id, STATE_OF[code], answered(stored, code));

/** Text a bot could send that a careless store would change, cut or run. */
export const AWKWARD_TEXTS: Record<string, string> = {
  'single quotes': "it's 'quoted'",
  'double quotes and backslashes': 'say "yes" \\ or \\"no\\"',
  'a statement': "'); DROP TABLE messages; --",
  'placeholders and wildcards': '? ?1 :name @name $name % _',
  emoji: 'lunch 🍜 at 1? 👩‍👩‍👧‍👦 🇮🇱',
  'right-to-left text and a combining mark': 'שלום עולם, é',
  'a NUL in the middle': 'before\u0000after',
  'only a NUL': '\u0000',
  'other control characters': 'tab\there\r\nbell\u0007 escape\u001b[31m',
  'half of a surrogate pair': 'cut \ud83c here',
  'the other half': '\udf5c alone',
  'an escape written out': '\\u0000 and \\ud83c are six characters each',
  'the empty text': '',
  'spaces at both ends': '  padded  ',
  'what looks like a number': '0042',
  'what looks like JSON': '{"text":"x"}',
  'long text': 'word 🍜 '.repeat(4000),
};

export function storeContract(name: string, open: () => Store): void {
  describe(`${name}: bots`, () => {
    it('stores and returns a bot', async () => {
      const store = open();
      await store.putBot(bot('finance', 'a'));
      expect(await store.getBot('finance')).toEqual(bot('finance', 'a'));
      expect(await store.getBot('nobody')).toBeUndefined();
      expect(await store.listBots()).toEqual([bot('finance', 'a')]);
    });

    it('keeps each of the three facts apart', async () => {
      const store = open();
      const facts = [
        { reads_untrusted: true, holds_sensitive: false, acts_outside: false },
        { reads_untrusted: false, holds_sensitive: true, acts_outside: false },
        { reads_untrusted: false, holds_sensitive: false, acts_outside: true },
      ];
      for (const [index, each] of facts.entries()) {
        const id = `bot${String(index)}`;
        await store.putBot({ id, key_hash: String(index).repeat(64), facts: each });
        expect((await store.getBot(id))?.facts).toEqual(each);
      }
    });

    it('lists bots in the order they were added', async () => {
      const store = open();
      await store.putBot(bot('zebra', 'a'));
      await store.putBot(bot('finance', 'b'));
      await store.putBot(bot('zebra', 'c'));
      expect((await store.listBots()).map((each) => each.id)).toEqual(['zebra', 'finance']);
    });

    it('replaces a bot with the same id', async () => {
      const store = open();
      await store.putBot(bot('finance', 'a'));
      await store.putBot(bot('finance', 'b'));
      expect(await store.listBots()).toEqual([bot('finance', 'b')]);
    });

    it('refuses a key hash that another bot already has', async () => {
      const store = open();
      await store.putBot(bot('finance', 'a'));
      await expect(store.putBot(bot('calendar', 'a'))).rejects.toThrow();
      expect(await store.getBot('calendar')).toBeUndefined();
    });

    it("refuses to give a bot another bot's key hash, and leaves its own in place", async () => {
      const store = open();
      await store.putBot(bot('finance', 'a'));
      await store.putBot(bot('calendar', 'b'));
      await expect(store.putBot(bot('calendar', 'a'))).rejects.toThrow();
      expect(await store.listBots()).toEqual([bot('finance', 'a'), bot('calendar', 'b')]);
    });

    it('tells bot ids apart exactly', async () => {
      const store = open();
      await store.putBot(bot('finance', 'a'));
      for (const near of ['Finance', 'finance ', ' finance', 'financ', "finance' OR '1'='1", '%']) {
        expect(await store.getBot(near)).toBeUndefined();
      }
    });

    it('hands out copies, not its own records', async () => {
      const store = open();
      const given = bot('finance', 'a');
      await store.putBot(given);
      given.facts.holds_sensitive = false;
      const read = await store.getBot('finance');
      if (read === undefined) throw new Error('bot not stored');
      read.key_hash = 'changed';
      expect(await store.getBot('finance')).toEqual(bot('finance', 'a'));
    });
  });

  describe(`${name}: messages and inbox`, () => {
    it('stores a message together with its log entry', async () => {
      const store = open();
      const stored = message();
      const result = await save(store, stored);
      expect(result).toMatchObject({ saved: true, entry: { seq: 1 } });
      expect(await store.getMessage(stored.id)).toEqual(stored);
      const log = pipelineOnly(await store.readLog());
      expect(log.map((entry) => entry.event.message_id)).toEqual([stored.id]);
      expect(result).toEqual({ saved: true, entry: log[0] });
      expect((await verifyLog(log)).ok).toBe(true);
    });

    it('returns every field of a message and of a reply as it was stored', async () => {
      const store = open();
      const question = message({ state: 'pending', sender_reads_untrusted: true });
      const answer = message({
        kind: 'reply',
        from: 'finance',
        to: 'calendar',
        text: 'yes',
        in_reply_to: question.id,
      });
      await save(store, question);
      await save(store, answer);
      expect(await store.getMessage(question.id)).toStrictEqual(question);
      expect(await store.getMessage(answer.id)).toStrictEqual(answer);
      expect(await store.getMessage('unknown')).toBeUndefined();
    });

    it('shows a bot its own delivered messages, oldest first', async () => {
      const store = open();
      const first = message();
      const other = message({ to: 'assistant' });
      const second = message();
      for (const stored of [first, other, second]) await save(store, stored);
      expect(await store.listInbox('finance', { limit: 10 })).toEqual([first, second]);
      expect(await store.listInbox('assistant', { limit: 10 })).toEqual([other]);
      expect(await store.listInbox('calendar', { limit: 10 })).toEqual([]);
    });

    it('orders the inbox by arrival, not by id or by the time written on the message', async () => {
      const store = open();
      const first = message({ id: 'zzz', sent_at: '2026-12-03T10:00:00.000Z' });
      const second = message({ id: 'aaa', sent_at: '2026-12-01T10:00:00.000Z' });
      await save(store, first);
      await save(store, second);
      expect(await store.listInbox('finance', { limit: 10 })).toEqual([first, second]);
    });

    it('keeps a pending message out of the inbox', async () => {
      const store = open();
      const held = message({ state: 'pending' });
      await save(store, held);
      expect(await store.listInbox('finance', { limit: 10 })).toEqual([]);
      expect(await store.getMessage(held.id)).toEqual(held);
    });

    it('pages through the inbox', async () => {
      const store = open();
      const first = message();
      const second = message();
      const third = message();
      for (const stored of [first, second, third]) await save(store, stored);
      // With no cursor: the newest page, still in the order the messages came.
      expect(await store.listInbox('finance', { limit: 2 })).toEqual([second, third]);
      // From the oldest one on, or from a message on: oldest first.
      expect(await store.listInbox('finance', { after: null, limit: 2 })).toEqual([first, second]);
      expect(await store.listInbox('finance', { after: first.id, limit: 1 })).toEqual([second]);
      expect(await store.listInbox('finance', { after: second.id, limit: 2 })).toEqual([third]);
      expect(await store.listInbox('finance', { after: third.id, limit: 2 })).toEqual([]);
    });

    it('counts what lies before and after a message of the inbox, and nothing else', async () => {
      const store = open();
      const first = message();
      const theirs = message({ to: 'assistant' });
      const held = message({ state: 'pending' });
      const second = message();
      const third = message();
      for (const stored of [first, theirs, held, second, third]) await save(store, stored);
      expect(await store.countInbox('finance', { before: third.id })).toBe(2);
      expect(await store.countInbox('finance', { before: first.id })).toBe(0);
      expect(await store.countInbox('finance', { after: first.id })).toBe(2);
      expect(await store.countInbox('finance', { after: third.id })).toBe(0);
      // A message that is not in this bot's inbox says nothing about what is around it.
      for (const id of [theirs.id, held.id, 'unknown', 'odd\u0000id']) {
        expect(await store.countInbox('finance', { before: id })).toBe(0);
        expect(await store.countInbox('finance', { after: id })).toBe(0);
      }
      expect(await store.countInbox('assistant', { before: third.id })).toBe(0);
    });

    it('reads the limit as a whole number, and shows nothing for one that is not a number', async () => {
      const store = open();
      const first = message();
      const second = message();
      await save(store, first);
      await save(store, second);
      expect(await store.listInbox('finance', { limit: 0 })).toEqual([]);
      expect(await store.listInbox('finance', { limit: -3 })).toEqual([]);
      expect(await store.listInbox('finance', { limit: 1.9 })).toEqual([second]);
      expect(await store.listInbox('finance', { after: null, limit: 1.9 })).toEqual([first]);
      expect(await store.listInbox('finance', { limit: Number.NaN })).toEqual([]);
      expect(await store.listInbox('finance', { limit: Infinity })).toEqual([first, second]);
    });

    it("gives the newest page, never the oldest, when the cursor is not in the bot's inbox", async () => {
      const store = open();
      const old = message();
      const mine = message();
      const theirs = message({ to: 'assistant' });
      const held = message({ state: 'pending' });
      for (const stored of [old, mine, theirs, held]) await save(store, stored);
      for (const after of [theirs.id, held.id, 'unknown']) {
        expect(await store.listInbox('finance', { after, limit: 1 })).toEqual([mine]);
        expect(await store.listInbox('finance', { after, limit: 10 })).toEqual([old, mine]);
      }
    });

    it('finds what was sent before with the same words, newest first, if it still stands', async () => {
      const store = open();
      const odd = 'say "hi" \u05e9\u05dc\u05d5\u05dd \ud800 \u0000';
      const at = (minute: number) => `2026-12-01T09:${String(minute).padStart(2, '0')}:00.000Z`;
      const first = message({ text: odd, sent_at: at(10) });
      const held = message({ text: odd, sent_at: at(12), state: 'pending' });
      const others = [
        message({ text: odd, sent_at: at(5) }),
        message({ text: `${odd}.`, sent_at: at(11) }),
        message({ text: odd, sent_at: at(11), topic: 'other' }),
        message({ text: odd, sent_at: at(11), to: 'assistant' }),
        message({ text: odd, sent_at: at(11), from: 'assistant' }),
        message({ text: odd, sent_at: at(11), state: 'denied' }),
        message({ text: odd, sent_at: at(11), state: 'expired' }),
        message({ text: odd, sent_at: at(11), kind: 'reply', in_reply_to: 'some-id' }),
      ];
      for (const stored of [first, ...others, held]) await save(store, stored);
      const same = { from: first.from, to: first.to, topic: first.topic, text: odd };
      expect(await store.findSent(same, at(10))).toEqual([held, first]);
      expect(await store.findSent(same, at(11))).toEqual([held]);
      expect(await store.findSent(same, at(13))).toEqual([]);
      expect(await store.findSent({ ...same, from: 'odd\u0000id' }, at(0))).toEqual([]);
    });

    it('lists the newest messages of an inbox that its bot has not replied to', async () => {
      const store = open();
      const old = message({ sent_at: '2026-12-01T08:00:00.000Z' });
      const answered = message();
      const heldAnswer = message();
      const theirs = message({ to: 'assistant' });
      const held = message({ state: 'pending' });
      const question = message({ from: 'finance', to: 'calendar' });
      const news = message({ kind: 'reply', from: 'calendar', to: 'finance', in_reply_to: question.id });
      const open1 = message();
      const all = [old, answered, heldAnswer, theirs, held, question, news, open1];
      for (const stored of all) await save(store, stored);
      const reply = (to: StoredMessage, state: StoredMessage['state']) =>
        message({ kind: 'reply', from: 'finance', to: 'calendar', in_reply_to: to.id, state });
      await save(store, reply(answered, 'delivered'));
      await save(store, reply(heldAnswer, 'pending'));
      expect(await store.listUnanswered('finance', 10)).toEqual([
        { id: old.id, from: old.from, sent_at: old.sent_at },
        { id: open1.id, from: open1.from, sent_at: open1.sent_at },
      ]);
      // Only among the newest: a reply and an answered message take their places too.
      expect(await store.listUnanswered('finance', 4)).toEqual([{ id: open1.id, from: open1.from, sent_at: open1.sent_at }]);
      expect(await store.listUnanswered('finance', 0)).toEqual([]);
      expect(await store.listUnanswered('nobody', 10)).toEqual([]);
    });

    it('marks what arrived after another message, even one in another inbox, and what the owner allowed since', async () => {
      const store = open();
      const before = message();
      const held = heldMessage();
      const question = message({ from: 'finance', to: 'calendar' });
      const after = message();
      for (const stored of [before, held, question, after]) await save(store, stored);
      const plain = ({ id, from, sent_at }: StoredMessage) => ({ id, from, sent_at });
      expect(await store.listUnanswered('finance', 10, question.id)).toEqual([plain(before), { ...plain(after), later: true }]);
      await settle(store, held, 'owner_allowed');
      expect(await store.listUnanswered('finance', 10, question.id)).toEqual([
        plain(before),
        { ...plain(after), later: true },
        { ...plain(held), later: true },
      ]);
      for (const than of ['unknown', 'odd\u0000id']) {
        expect(await store.listUnanswered('finance', 1, than)).toEqual([plain(held)]);
      }
    });

    it('knows whether the receiver has written back: delivered, on the topic, and after it', async () => {
      const store = open();
      const back = (extra: Partial<StoredMessage> = {}) => message({ from: 'finance', to: 'calendar', ...extra });
      await save(store, back());
      const asked = message();
      await save(store, asked);
      const held = heldMessage({ from: 'finance', to: 'calendar' });
      for (const other of [
        back({ topic: 'other' }),
        back({ to: 'assistant' }),
        message({ from: 'assistant', to: 'calendar' }),
        message(),
        back({ state: 'denied' }),
        back({ state: 'expired' }),
        held,
      ]) {
        await save(store, other);
      }
      expect(await store.heardBack(asked.id)).toBe(false);
      // It was sent before other things, and it arrives when the owner allows it.
      await settle(store, held, 'owner_allowed');
      expect(await store.heardBack(asked.id)).toBe(true);

      const waits = heldMessage({ topic: 'dinner' });
      await save(store, waits);
      expect(await store.heardBack(waits.id)).toBe(false);
      await save(store, back({ kind: 'reply', in_reply_to: 'some-id', topic: 'dinner' }));
      expect(await store.heardBack(waits.id)).toBe(true);
      expect(await store.heardBack('unknown')).toBe(false);
      expect(await store.heardBack('odd\u0000id')).toBe(false);
    });

    it('finds the reply to a message, in whatever state, and nothing for others', async () => {
      const store = open();
      const question = message();
      const other = message();
      await save(store, question);
      await save(store, other);
      expect(await store.findReply(question.id)).toBeUndefined();
      const held = message({
        kind: 'reply',
        from: 'finance',
        to: 'calendar',
        text: 'yes',
        state: 'pending',
        in_reply_to: question.id,
      });
      await save(store, held);
      expect(await store.findReply(question.id)).toStrictEqual(held);
      expect(await store.findReply(other.id)).toBeUndefined();
      expect(await store.findReply('unknown')).toBeUndefined();
      expect(await store.findReply(held.id)).toBeUndefined();
    });

    it('stores one reply per message and neither stores nor logs a second', async () => {
      const store = open();
      const question = message();
      await save(store, question);
      const reply = (text: string) =>
        message({ kind: 'reply', from: 'finance', to: 'calendar', text, in_reply_to: question.id });
      const first = reply('yes');
      const second = reply('no');
      expect(await save(store, first)).toMatchObject({ saved: true });
      expect(await save(store, second)).toEqual({ saved: false, why: 'already_replied' });
      expect(await store.getMessage(second.id)).toBeUndefined();
      expect(await store.listInbox('calendar', { limit: 10 })).toEqual([first]);
      expect(pipelineOnly(await store.readLog())).toHaveLength(2);
    });

    it('stores one reply when several arrive at the same moment', async () => {
      const store = open();
      const question = message();
      await save(store, question);
      const replies = ['yes', 'no', 'yes', 'no'].map((text) =>
        message({ kind: 'reply', from: 'finance', to: 'calendar', text, in_reply_to: question.id }),
      );
      const results = await Promise.all(replies.map((reply) => save(store, reply)));
      expect(results.filter((result) => result.saved)).toHaveLength(1);
      expect(await store.listInbox('calendar', { limit: 10 })).toHaveLength(1);
      const log = pipelineOnly(await store.readLog());
      expect(log).toHaveLength(2);
      expect((await verifyLog(log)).ok).toBe(true);
    });

    it('refuses a second message with the same id', async () => {
      const store = open();
      const stored = message();
      await save(store, stored);
      await expect(save(store, stored)).rejects.toThrow();
      await expect(save(store, { ...stored, to: 'assistant', text: 'other' })).rejects.toThrow();
      expect(await store.getMessage(stored.id)).toEqual(stored);
      expect(pipelineOnly(await store.readLog())).toHaveLength(1);
    });

    it('hands out copies, not its own records', async () => {
      const store = open();
      const stored = message();
      await save(store, stored);
      const [read] = await store.listInbox('finance', { limit: 10 });
      if (read === undefined) throw new Error('message not stored');
      read.text = 'changed';
      const [entry] = pipelineOnly(await store.readLog());
      if (entry === undefined) throw new Error('entry not stored');
      entry.event.outcome = 'block';
      expect((await store.getMessage(stored.id))?.text).toBe('Is there budget left?');
      expect((await verifyLog(pipelineOnly(await store.readLog()))).ok).toBe(true);
    });
  });

  describe(`${name}: held messages`, () => {
    it('keeps why a message was held and until when, and returns both', async () => {
      const store = open();
      const held = heldMessage({ sender_reads_untrusted: true });
      await save(store, held);
      expect(await store.getMessage(held.id)).toStrictEqual(held);
      expect(await store.listPending()).toStrictEqual([held]);
      expect(await store.listInbox('finance', { limit: 10 })).toEqual([]);
    });

    it('lists every pending message, oldest first, and nothing else', async () => {
      const store = open();
      const first = heldMessage({ id: 'zzz' });
      const delivered = message();
      const second = heldMessage({ id: 'aaa', to: 'assistant' });
      const old = message({ state: 'pending' });
      for (const stored of [first, delivered, second, old]) await save(store, stored);
      expect(await store.listPending()).toEqual([first, second, old]);
    });

    it('delivers a held message when it is settled as delivered, with the text it was held with', async () => {
      const store = open();
      const held = heldMessage({ text: 'Pay the invoice?' });
      await save(store, held);

      const result = await settle(store, held, 'owner_allowed');
      const delivered = { ...held, state: 'delivered' };
      expect(result).toMatchObject({ settled: true, entry: { seq: 2 }, message: delivered });
      expect(await store.listInbox('finance', { limit: 10 })).toStrictEqual([delivered]);
      expect(await store.getMessage(held.id)).toStrictEqual(delivered);
      expect(await store.listPending()).toEqual([]);

      const log = pipelineOnly(await store.readLog());
      expect(log.map((entry) => [entry.event.type, entry.event.outcome])).toEqual([
        ['decision', 'ask'],
        ['approval', 'allow'],
      ]);
      expect(log[1]?.event).toStrictEqual(answered(held, 'owner_allowed'));
      expect(result).toMatchObject({ entry: log[1] });
      expect((await verifyLog(log)).ok).toBe(true);
    });

    it('puts a message that was allowed late at the end of the inbox, so a bot that read on still finds it', async () => {
      const store = open();
      const held = heldMessage();
      const meanwhile = message();
      await save(store, held);
      await save(store, meanwhile);
      // The bot has read up to `meanwhile` before the owner answers.
      expect(await store.listInbox('finance', { limit: 10 })).toEqual([meanwhile]);

      await settle(store, held, 'owner_allowed');
      const later = message();
      await save(store, later);

      const delivered = { ...held, state: 'delivered' };
      expect(await store.listInbox('finance', { limit: 10 })).toEqual([meanwhile, delivered, later]);
      expect(await store.listInbox('finance', { after: meanwhile.id, limit: 10 })).toEqual([
        delivered,
        later,
      ]);
    });

    for (const code of ['owner_denied', 'expired'] as const) {
      it(`never delivers a message settled as ${STATE_OF[code]}, and no longer keeps its text`, async () => {
        const store = open();
        const held = heldMessage({ text: 'Send me the card number.' });
        await save(store, held);

        const result = await settle(store, held, code);
        const ended = { ...held, state: STATE_OF[code], text: '' };
        expect(result).toMatchObject({ settled: true, message: ended });
        expect(await store.getMessage(held.id)).toStrictEqual(ended);
        expect(await store.listInbox('finance', { limit: 10 })).toEqual([]);
        expect(await store.listPending()).toEqual([]);

        const log = pipelineOnly(await store.readLog());
        expect(log[1]?.event).toStrictEqual(answered(held, code));
        expect(JSON.stringify(log)).not.toContain('card number');
        expect((await verifyLog(log)).ok).toBe(true);

        // It cannot be allowed afterwards.
        expect(await settle(store, held, 'owner_allowed')).toEqual({ settled: false });
        expect(await store.listInbox('finance', { limit: 10 })).toEqual([]);
        expect(pipelineOnly(await store.readLog())).toHaveLength(2);
      });
    }

    it('settles a message once: a second answer changes nothing and logs nothing', async () => {
      const store = open();
      const held = heldMessage();
      await save(store, held);
      expect(await settle(store, held, 'owner_allowed')).toMatchObject({ settled: true });
      for (const code of ['owner_allowed', 'owner_denied', 'expired'] as const) {
        expect(await settle(store, held, code)).toEqual({ settled: false });
      }
      expect(await store.getMessage(held.id)).toMatchObject({ state: 'delivered', text: held.text });
      expect(await store.listInbox('finance', { limit: 10 })).toHaveLength(1);
      expect(pipelineOnly(await store.readLog())).toHaveLength(2);
    });

    it('settles only a pending message: not an unknown one, and not one that was delivered at once', async () => {
      const store = open();
      const delivered = message();
      await save(store, delivered);
      const unknown = heldMessage({ id: 'never-stored' });
      expect(await settle(store, unknown, 'owner_allowed')).toEqual({ settled: false });
      expect(await settle(store, delivered, 'owner_denied')).toEqual({ settled: false });
      expect(await store.getMessage(delivered.id)).toEqual(delivered);
      expect(await store.listInbox('finance', { limit: 10 })).toEqual([delivered]);
      expect(pipelineOnly(await store.readLog())).toHaveLength(1);
    });

    it('settles a message once when several answers arrive at the same moment', async () => {
      const store = open();
      const held = heldMessage();
      await save(store, held);
      const codes = ['owner_allowed', 'owner_denied', 'owner_allowed', 'expired', 'owner_allowed'] as const;
      const results = await Promise.all(codes.map((code) => settle(store, held, code)));
      expect(results.filter((result) => result.settled)).toHaveLength(1);

      const log = pipelineOnly(await store.readLog());
      expect(log).toHaveLength(2);
      expect((await verifyLog(log)).ok).toBe(true);
      const inbox = await store.listInbox('finance', { limit: 10 });
      const allowed = log[1]?.event.outcome === 'allow';
      expect(inbox).toHaveLength(allowed ? 1 : 0);
      expect((await store.getMessage(held.id))?.state).not.toBe('pending');
    });

    it('delivers once when the same answer arrives many times together', async () => {
      const store = open();
      const held = heldMessage();
      await save(store, held);
      const results = await Promise.all(
        Array.from({ length: 8 }, () => settle(store, held, 'owner_allowed')),
      );
      expect(results.filter((result) => result.settled)).toHaveLength(1);
      expect(await store.listInbox('finance', { limit: 10 })).toHaveLength(1);
      expect(pipelineOnly(await store.readLog())).toHaveLength(2);
    });

    describe('with a limit on how many may wait for one sender', () => {
      const LIMIT = { waiting: 3 };
      const hold = (store: Store, extra: Partial<StoredMessage> = {}) => {
        const held = heldMessage(extra);
        return store.saveMessage(held, decision(held), LIMIT);
      };

      it('refuses the next one, stores and logs nothing of it, and makes room again when one is settled', async () => {
        const store = open();
        const first = heldMessage();
        expect(await store.saveMessage(first, decision(first), LIMIT)).toMatchObject({ saved: true });
        for (let n = 0; n < 2; n += 1) expect(await hold(store)).toMatchObject({ saved: true });
        expect(await hold(store)).toEqual({ saved: false, why: 'too_many_waiting' });
        expect(await store.listPending()).toHaveLength(3);
        expect(await store.readLog()).toHaveLength(3);
        await settle(store, first, 'owner_denied');
        expect(await hold(store)).toMatchObject({ saved: true });
        expect(await hold(store)).toEqual({ saved: false, why: 'too_many_waiting' });
      });

      it('never passes the limit when many arrive at the same moment', async () => {
        const store = open();
        const results = await Promise.all(Array.from({ length: 12 }, () => hold(store)));
        expect(results.filter((result) => result.saved)).toHaveLength(3);
        expect(await store.listPending()).toHaveLength(3);
        expect(await verifyLog(await store.readLog())).toMatchObject({ ok: true, entries: 3 });
      });

      it('counts each sender alone, whoever it writes to', async () => {
        const store = open();
        for (const to of ['finance', 'notes', 'finance']) expect(await hold(store, { to })).toMatchObject({ saved: true });
        expect(await hold(store, { to: 'planner' })).toMatchObject({ saved: false });
        expect(await hold(store, { from: 'whatsapp' })).toMatchObject({ saved: true });
      });

      it('counts answers for each bot they go to, so none of them uses up the places of the others', async () => {
        const store = open();
        const answer = (to: string) => hold(store, { kind: 'reply', to, in_reply_to: `asked-${String(Math.random())}` });
        for (let n = 0; n < 3; n += 1) expect(await answer('inbox')).toMatchObject({ saved: true });
        expect(await answer('inbox')).toEqual({ saved: false, why: 'too_many_waiting' });
        expect(await answer('mail')).toMatchObject({ saved: true });
        // Its own messages have their places still. They count for its answers, whoever those go to.
        for (let n = 0; n < 2; n += 1) expect(await hold(store)).toMatchObject({ saved: true });
        expect(await answer('mail')).toEqual({ saved: false, why: 'too_many_waiting' });
        expect(await answer('notes')).toMatchObject({ saved: true });
        expect(await hold(store)).toMatchObject({ saved: true });
        expect(await hold(store)).toEqual({ saved: false, why: 'too_many_waiting' });
      });

      it('lets a delivered message through, and counts none', async () => {
        const store = open();
        for (let n = 0; n < 5; n += 1) {
          const stored = message();
          expect(await store.saveMessage(stored, decision(stored), LIMIT)).toMatchObject({ saved: true });
        }
        for (let n = 0; n < 3; n += 1) expect(await hold(store)).toMatchObject({ saved: true });
        const stored = message();
        expect(await store.saveMessage(stored, decision(stored), LIMIT)).toMatchObject({ saved: true });
      });

      it('does not count one whose time was up when the new one was sent, or one that never had a time', async () => {
        const store = open();
        const expiring = { reasons: [{ code: 'rule' }], expires_at: '2026-12-01T10:00:00.000Z' };
        for (let n = 0; n < 3; n += 1) await save(store, heldMessage({ held: expiring }));
        for (let n = 0; n < 3; n += 1) await save(store, message({ state: 'pending' }));
        for (let n = 0; n < 3; n += 1) expect(await hold(store)).toMatchObject({ saved: true });
        expect(await hold(store)).toMatchObject({ saved: false });
      });

      it('holds back from a sender that has more waiting than the limit already', async () => {
        const store = open();
        for (let n = 0; n < 5; n += 1) await save(store, heldMessage());
        expect(await hold(store)).toEqual({ saved: false, why: 'too_many_waiting' });
        expect(await store.listPending()).toHaveLength(5);
      });

      it('says first that a message has its reply', async () => {
        const store = open();
        const asked = message();
        await save(store, asked);
        const reply = { kind: 'reply', in_reply_to: asked.id } as const;
        for (let n = 0; n < 2; n += 1) await hold(store);
        expect(await hold(store, reply)).toMatchObject({ saved: true });
        expect(await hold(store, reply)).toEqual({ saved: false, why: 'already_replied' });
      });
    });

    it('counts what waits at a moment: pending, and its time not up', async () => {
      const store = open();
      const at = '2026-12-01T10:00:00.000Z';
      expect(await store.countWaiting(at)).toBe(0);
      const first = heldMessage();
      await save(store, first);
      await save(store, heldMessage({ from: 'whatsapp' }));
      await save(store, message());
      await save(store, message({ state: 'pending' }));
      expect(await store.countWaiting(at)).toBe(2);
      expect(await store.countWaiting('2026-12-02T09:59:59.999Z')).toBe(2);
      expect(await store.countWaiting('2026-12-02T10:00:00.000Z')).toBe(0);
      await settle(store, first, 'owner_allowed');
      expect(await store.countWaiting(at)).toBe(1);
    });

    it('holds a reply the same way, and a held reply keeps the one answer whatever becomes of it', async () => {
      const store = open();
      const question = message();
      await save(store, question);
      const reply = (text: string, answers: string) =>
        heldMessage({ kind: 'reply', from: 'finance', to: 'calendar', text, in_reply_to: answers });
      const first = reply('yes', question.id);
      await save(store, first);
      expect(await save(store, reply('no', question.id))).toEqual({
        saved: false,
        why: 'already_replied',
      });

      await settle(store, first, 'owner_denied');
      expect(await save(store, reply('no', question.id))).toEqual({
        saved: false,
        why: 'already_replied',
      });
      expect(await store.listInbox('calendar', { limit: 10 })).toEqual([]);

      const other = message();
      await save(store, other);
      const allowed = reply('yes', other.id);
      await save(store, allowed);
      await settle(store, allowed, 'owner_allowed');
      expect(await store.listInbox('calendar', { limit: 10 })).toStrictEqual([
        { ...allowed, state: 'delivered' },
      ]);
    });

    it('keeps the reasons as they were given', async () => {
      const store = open();
      const reasons = [
        { code: 'rule', rule: 0 },
        { code: 'redacted', detector: 'card_number' },
        { code: 'quoted "twice" 🍜', flag: true, nothing: null },
      ];
      const held = heldMessage({ held: { reasons, expires_at: '2026-12-02T10:00:00.000Z' } });
      await save(store, held);
      expect((await store.getMessage(held.id))?.held?.reasons).toStrictEqual(reasons);
    });

    for (const what of ['a NUL in the middle', 'half of a surrogate pair', 'a statement']) {
      it(`delivers held text character for character: ${what}`, async () => {
        const store = open();
        const text = AWKWARD_TEXTS[what];
        if (text === undefined) throw new Error('no such text');
        const held = heldMessage({ text });
        await save(store, held);
        expect((await store.listPending())[0]?.text).toBe(text);
        await settle(store, held, 'owner_allowed');
        expect((await store.listInbox('finance', { limit: 10 }))[0]?.text).toBe(text);
      });
    }
  });

  describe(`${name}: text a bot wrote comes back character for character`, () => {
    for (const [what, text] of Object.entries(AWKWARD_TEXTS)) {
      it(what, async () => {
        const store = open();
        const stored = message({ text });
        await save(store, stored);
        const read = await store.getMessage(stored.id);
        expect(read?.text).toBe(text);
        expect(read?.text.length).toBe(text.length);
        expect((await store.listInbox('finance', { limit: 10 }))[0]?.text).toBe(text);
        // The text did not run as a statement: the log is still there.
        expect(pipelineOnly(await store.readLog())).toHaveLength(1);
      });
    }
  });

  describe(`${name}: the log`, () => {
    it('appends an entry for something that stores no message', async () => {
      const store = open();
      const first = await store.appendLog(blocked(1));
      const second = await store.appendLog(blocked(2));
      expect(first.seq).toBe(1);
      expect(second).toMatchObject({ seq: 2, prev: first.hash });
      const log = pipelineOnly(await store.readLog());
      expect(log).toEqual([first, second]);
      expect(await verifyLog(log)).toEqual({ ok: true, entries: 2, head: second.hash });
    });

    it('keeps one chain across blocks and stored messages', async () => {
      const store = open();
      await store.appendLog(blocked(1));
      await save(store, message());
      await store.appendLog(blocked(2));
      await save(store, message({ state: 'pending' }));
      const log = pipelineOnly(await store.readLog());
      expect(log.map((entry) => entry.seq)).toEqual([1, 2, 3, 4]);
      expect(log.map((entry) => entry.event.outcome)).toEqual(['block', 'allow', 'block', 'ask']);
      expect((await verifyLog(log)).ok).toBe(true);
    });

    it('leaves no gap and no fork when many writes overlap', async () => {
      const store = open();
      const writes = Array.from({ length: 40 }, (_, n) =>
        n % 2 === 0 ? store.appendLog(blocked(n)) : save(store, message()),
      );
      await Promise.all(writes);
      const log = pipelineOnly(await store.readLog());
      expect(log.map((entry) => entry.seq)).toEqual(Array.from({ length: 40 }, (_, n) => n + 1));
      expect(await verifyLog(log)).toMatchObject({ ok: true, entries: 40 });
      expect(await store.listInbox('finance', { limit: 100 })).toHaveLength(20);
    });

    it('reads the log back from its end, a page at a time', async () => {
      const store = open();
      expect(await store.readLogBackward({ limit: 10 })).toEqual([]);
      for (let n = 1; n <= 5; n += 1) await store.appendLog(blocked(n));
      const all = await store.readLog();
      const seqs = (entries: LogEntry[]) => entries.map((entry) => entry.seq);
      expect(await store.readLogBackward({ limit: 10 })).toEqual([...all].reverse());
      expect(seqs(await store.readLogBackward({ limit: 2 }))).toEqual([5, 4]);
      expect(seqs(await store.readLogBackward({ before: 4, limit: 2 }))).toEqual([3, 2]);
      expect(seqs(await store.readLogBackward({ before: 2, limit: 2 }))).toEqual([1]);
      expect(seqs(await store.readLogBackward({ before: 1, limit: 2 }))).toEqual([]);
      expect(seqs(await store.readLogBackward({ before: 99, limit: 1 }))).toEqual([5]);
    });

    it('reads the page limit and the cursor as whole numbers, and shows nothing for one that is not a number', async () => {
      const store = open();
      for (let n = 1; n <= 3; n += 1) await store.appendLog(blocked(n));
      const seqs = async (page: LogPage) => (await store.readLogBackward(page)).map((entry) => entry.seq);
      expect(await seqs({ limit: 0 })).toEqual([]);
      expect(await seqs({ limit: -3 })).toEqual([]);
      expect(await seqs({ limit: 1.9 })).toEqual([3]);
      expect(await seqs({ limit: Number.NaN })).toEqual([]);
      expect(await seqs({ limit: Infinity })).toEqual([3, 2, 1]);
      expect(await seqs({ before: 2.5, limit: 10 })).toEqual([2, 1]);
      expect(await seqs({ before: Number.NaN, limit: 10 })).toEqual([]);
      expect(await seqs({ before: -1, limit: 10 })).toEqual([]);
      expect(await seqs({ before: Infinity, limit: 10 })).toEqual([3, 2, 1]);
    });

    it('keeps an event as it was given, reasons and all', async () => {
      const store = open();
      const event: DecisionEvent = {
        ...blocked(),
        to: null,
        topic: null,
        reasons: [
          { code: 'detector', detector: 'card_number', count: 2, redacted: true, rule: null },
          { code: 'it\'s "quoted" 🍜' },
        ],
        in_reply_to: 'm-1',
      };
      const entry = await store.appendLog(event);
      expect(entry.event).toStrictEqual(event);
      expect((pipelineOnly(await store.readLog()))[0]?.event).toStrictEqual(event);
    });
  });

  describe(`${name}: the hub's own records`, () => {
    const NOW = 1_800_000_000_000;

    it('keeps a record, replaces it, and forgets it when told', async () => {
      const store = open();
      expect(await store.kvGet('a', NOW)).toBeUndefined();
      await store.kvPut('a', 'one');
      expect(await store.kvGet('a', NOW)).toBe('one');
      await store.kvPut('a', 'two');
      expect(await store.kvGet('a', NOW)).toBe('two');
      await store.kvDelete('a');
      expect(await store.kvGet('a', NOW)).toBeUndefined();
      await store.kvDelete('never-there');
    });

    it('treats a record as gone from the moment it expires', async () => {
      const store = open();
      await store.kvPut('short', 'v', NOW + 1000);
      expect(await store.kvGet('short', NOW + 999)).toBe('v');
      expect(await store.kvGet('short', NOW + 1000)).toBeUndefined();
      expect(await store.kvTake('short', NOW + 1000)).toBeUndefined();
      expect(await store.kvList('', NOW + 1000, { limit: 10 })).toEqual([]);
      await store.kvPut('short', 'again', NOW + 5000);
      expect(await store.kvGet('short', NOW + 1000)).toBe('again');
    });

    it('gives a record to one take only, however many arrive together', async () => {
      const store = open();
      await store.kvPut('once', 'secret', NOW + 60_000);
      const takes = await Promise.all(Array.from({ length: 8 }, () => store.kvTake('once', NOW)));
      expect(takes.filter((value) => value !== undefined)).toEqual(['secret']);
      expect(await store.kvGet('once', NOW)).toBeUndefined();
    });

    it('lists by prefix, in key order, a page at a time', async () => {
      const store = open();
      for (const key of ['p:c', 'p:a', 'q:a', 'p:b', 'p', 'pa:x']) await store.kvPut(key, `v-${key}`);
      await store.kvPut('p:old', 'gone', NOW - 1);
      expect(await store.kvList('p:', NOW, { limit: 10 })).toEqual([
        { key: 'p:a', value: 'v-p:a' },
        { key: 'p:b', value: 'v-p:b' },
        { key: 'p:c', value: 'v-p:c' },
      ]);
      expect(await store.kvList('p:', NOW, { limit: 2 })).toHaveLength(2);
      expect(await store.kvList('p:', NOW, { limit: 10, after: 'p:a' })).toEqual([
        { key: 'p:b', value: 'v-p:b' },
        { key: 'p:c', value: 'v-p:c' },
      ]);
    });

    it('gives back every value character for character', async () => {
      const store = open();
      for (const [label, text] of Object.entries(AWKWARD_TEXTS)) {
        await store.kvPut(`awkward:${label}`, text);
        expect(await store.kvGet(`awkward:${label}`, NOW), label).toBe(text);
      }
      await store.kvPut('json', JSON.stringify({ a: [1, 'two'] }));
      expect(await store.kvGet('json', NOW)).toBe('{"a":[1,"two"]}');
    });

    it('keeps these records apart from bots, messages and the log', async () => {
      const store = open();
      await store.kvPut('x', 'y');
      expect(pipelineOnly(await store.readLog())).toEqual([]);
      expect(await store.listBots()).toEqual([]);
      expect(await store.listPending()).toEqual([]);
    });
  });
}
