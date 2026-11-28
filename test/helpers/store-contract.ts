// What the Store interface promises, written once and run against every
// adapter. An adapter that passes this suite can be swapped for another
// without the hub noticing. A new promise goes here, not in one adapter's
// own test.

import { describe, expect, it } from 'vitest';

import {
  verifyLog,
  type BotRecord,
  type DecisionEvent,
  type Store,
  type StoredMessage,
} from '../../src/store/index';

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
      const log = await store.readLog();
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
      expect(await store.listInbox('finance', { limit: 2 })).toEqual([first, second]);
      expect(await store.listInbox('finance', { after: second.id, limit: 2 })).toEqual([third]);
      expect(await store.listInbox('finance', { after: third.id, limit: 2 })).toEqual([]);
    });

    it('reads the limit as a whole number, and shows nothing for one that is not a number', async () => {
      const store = open();
      const first = message();
      const second = message();
      await save(store, first);
      await save(store, second);
      expect(await store.listInbox('finance', { limit: 0 })).toEqual([]);
      expect(await store.listInbox('finance', { limit: -3 })).toEqual([]);
      expect(await store.listInbox('finance', { limit: 1.9 })).toEqual([first]);
      expect(await store.listInbox('finance', { limit: Number.NaN })).toEqual([]);
      expect(await store.listInbox('finance', { limit: Infinity })).toEqual([first, second]);
    });

    it("starts from the oldest when the cursor is not in the bot's inbox", async () => {
      const store = open();
      const mine = message();
      const theirs = message({ to: 'assistant' });
      const held = message({ state: 'pending' });
      for (const stored of [mine, theirs, held]) await save(store, stored);
      expect(await store.listInbox('finance', { after: theirs.id, limit: 10 })).toEqual([mine]);
      expect(await store.listInbox('finance', { after: held.id, limit: 10 })).toEqual([mine]);
      expect(await store.listInbox('finance', { after: 'unknown', limit: 10 })).toEqual([mine]);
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
      expect(await store.readLog()).toHaveLength(2);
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
      const log = await store.readLog();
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
      expect(await store.readLog()).toHaveLength(1);
    });

    it('hands out copies, not its own records', async () => {
      const store = open();
      const stored = message();
      await save(store, stored);
      const [read] = await store.listInbox('finance', { limit: 10 });
      if (read === undefined) throw new Error('message not stored');
      read.text = 'changed';
      const [entry] = await store.readLog();
      if (entry === undefined) throw new Error('entry not stored');
      entry.event.outcome = 'block';
      expect((await store.getMessage(stored.id))?.text).toBe('Is there budget left?');
      expect((await verifyLog(await store.readLog())).ok).toBe(true);
    });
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
        expect(await store.readLog()).toHaveLength(1);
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
      const log = await store.readLog();
      expect(log).toEqual([first, second]);
      expect(await verifyLog(log)).toEqual({ ok: true, entries: 2, head: second.hash });
    });

    it('keeps one chain across blocks and stored messages', async () => {
      const store = open();
      await store.appendLog(blocked(1));
      await save(store, message());
      await store.appendLog(blocked(2));
      await save(store, message({ state: 'pending' }));
      const log = await store.readLog();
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
      const log = await store.readLog();
      expect(log.map((entry) => entry.seq)).toEqual(Array.from({ length: 40 }, (_, n) => n + 1));
      expect(await verifyLog(log)).toMatchObject({ ok: true, entries: 40 });
      expect(await store.listInbox('finance', { limit: 100 })).toHaveLength(20);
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
      expect((await store.readLog())[0]?.event).toStrictEqual(event);
    });
  });
}
