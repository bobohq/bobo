// The in-memory adapter, checked against what the Store interface promises.
// A later adapter must pass the same expectations.

import { describe, expect, it } from 'vitest';

import {
  MemoryStore,
  verifyLog,
  type BotRecord,
  type DecisionEvent,
  type StoredMessage,
} from '../src/store/index';

const bot = (id: string, keyHash: string): BotRecord => ({
  id,
  key_hash: keyHash.repeat(64),
  facts: { reads_untrusted: false, holds_sensitive: true, acts_outside: false },
});

let counter = 0;
const message = (extra: Partial<StoredMessage> = {}): StoredMessage => {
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

const decision = (stored: StoredMessage): DecisionEvent => ({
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

const save = (store: MemoryStore, stored: StoredMessage) =>
  store.saveMessage(stored, decision(stored));

describe('MemoryStore: bots', () => {
  it('stores and returns a bot', async () => {
    const store = new MemoryStore();
    await store.putBot(bot('finance', 'a'));
    expect(await store.getBot('finance')).toEqual(bot('finance', 'a'));
    expect(await store.getBot('nobody')).toBeUndefined();
    expect(await store.listBots()).toEqual([bot('finance', 'a')]);
  });

  it('replaces a bot with the same id', async () => {
    const store = new MemoryStore();
    await store.putBot(bot('finance', 'a'));
    await store.putBot(bot('finance', 'b'));
    expect(await store.listBots()).toEqual([bot('finance', 'b')]);
  });

  it('refuses a key hash that another bot already has', async () => {
    const store = new MemoryStore();
    await store.putBot(bot('finance', 'a'));
    await expect(store.putBot(bot('calendar', 'a'))).rejects.toThrow();
    expect(await store.getBot('calendar')).toBeUndefined();
  });

  it('hands out copies, not its own records', async () => {
    const store = new MemoryStore();
    const given = bot('finance', 'a');
    await store.putBot(given);
    given.facts.holds_sensitive = false;
    const read = await store.getBot('finance');
    if (read === undefined) throw new Error('bot not stored');
    read.key_hash = 'changed';
    expect(await store.getBot('finance')).toEqual(bot('finance', 'a'));
  });
});

describe('MemoryStore: messages and inbox', () => {
  it('stores a message together with its log entry', async () => {
    const store = new MemoryStore();
    const stored = message();
    const result = await save(store, stored);
    expect(result).toMatchObject({ saved: true, entry: { seq: 1 } });
    expect(await store.getMessage(stored.id)).toEqual(stored);
    const log = await store.readLog();
    expect(log.map((entry) => entry.event.message_id)).toEqual([stored.id]);
    expect((await verifyLog(log)).ok).toBe(true);
  });

  it('shows a bot its own delivered messages, oldest first', async () => {
    const store = new MemoryStore();
    const first = message();
    const other = message({ to: 'assistant' });
    const second = message();
    for (const stored of [first, other, second]) await save(store, stored);
    expect(await store.listInbox('finance', { limit: 10 })).toEqual([first, second]);
    expect(await store.listInbox('assistant', { limit: 10 })).toEqual([other]);
    expect(await store.listInbox('calendar', { limit: 10 })).toEqual([]);
  });

  it('keeps a pending message out of the inbox', async () => {
    const store = new MemoryStore();
    const held = message({ state: 'pending' });
    await save(store, held);
    expect(await store.listInbox('finance', { limit: 10 })).toEqual([]);
    expect(await store.getMessage(held.id)).toEqual(held);
  });

  it('pages through the inbox', async () => {
    const store = new MemoryStore();
    const first = message();
    const second = message();
    const third = message();
    for (const stored of [first, second, third]) await save(store, stored);
    expect(await store.listInbox('finance', { limit: 2 })).toEqual([first, second]);
    expect(await store.listInbox('finance', { after: second.id, limit: 2 })).toEqual([third]);
    expect(await store.listInbox('finance', { after: third.id, limit: 2 })).toEqual([]);
  });

  it("starts from the oldest when the cursor is not in the bot's inbox", async () => {
    const store = new MemoryStore();
    const mine = message();
    const theirs = message({ to: 'assistant' });
    await save(store, mine);
    await save(store, theirs);
    expect(await store.listInbox('finance', { after: theirs.id, limit: 10 })).toEqual([mine]);
    expect(await store.listInbox('finance', { after: 'unknown', limit: 10 })).toEqual([mine]);
  });

  it('stores one reply per message and neither stores nor logs a second', async () => {
    const store = new MemoryStore();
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

  it('refuses a second message with the same id', async () => {
    const store = new MemoryStore();
    const stored = message();
    await save(store, stored);
    await expect(save(store, stored)).rejects.toThrow();
    expect(await store.readLog()).toHaveLength(1);
  });

  it('hands out copies, not its own records', async () => {
    const store = new MemoryStore();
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
