// The SQLite adapter: the promises every adapter keeps, from the shared
// suite, and then what only a database can get wrong.
//
// The database here is real SQLite, opened by Node's built-in driver
// (helpers/sqlite.js). The Durable Object's own SQLite is reached through the
// same two calls; that glue is checked at the end of this file with a
// stand-in, and against the real thing where the Worker is tested.

import { afterEach, describe, expect, it } from 'vitest';

import {
  durableObjectDatabase,
  durableObjectStore,
  SqlStore,
  verifyLog,
  type DurableObjectSqlStorage,
  type SqlDatabase,
  type SqlRow,
  type SqlValue,
} from '../src/store/index';
import { openSqlite, withDatabaseFile, type TestDatabase } from './helpers/sqlite';
import {
  blocked,
  bot,
  decision,
  heldMessage,
  message,
  save,
  settle,
  storeContract,
} from './helpers/store-contract';
import { pipelineOnly } from './helpers/log';

const opened: TestDatabase[] = [];

function database(path?: string): TestDatabase {
  const db = openSqlite(path);
  opened.push(db);
  return db;
}

afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

storeContract('SqlStore', () => new SqlStore(database()));

/** A database that fails every statement `breaks` matches, and counts how often it did. */
function failing(db: SqlDatabase, breaks: RegExp): SqlDatabase & { failures: number } {
  const wrapped = {
    failures: 0,
    query(sql: string, params?: readonly SqlValue[]): SqlRow[] {
      if (breaks.test(sql)) {
        wrapped.failures += 1;
        throw new Error('disk full');
      }
      return db.query(sql, params);
    },
    transaction: <T>(work: () => T): T => db.transaction(work),
  };
  return wrapped;
}

const count = (db: SqlDatabase, table: 'bots' | 'log' | 'messages' | 'held'): unknown =>
  db.query(`SELECT COUNT(*) AS n FROM ${table}`)[0]?.['n'];

describe('SqlStore: a failed write leaves nothing behind', () => {
  it('keeps no log entry when the message cannot be written', async () => {
    const db = database();
    const broken = failing(db, /INSERT INTO messages/);
    const store = new SqlStore(broken);
    const stored = message();

    await expect(save(store, stored)).rejects.toThrow('disk full');
    expect(broken.failures).toBe(1);
    expect(count(db, 'log')).toBe(0);
    expect(count(db, 'messages')).toBe(0);
    expect(pipelineOnly(await store.readLog())).toEqual([]);
    expect(await store.getMessage(stored.id)).toBeUndefined();
  });

  it('keeps no message when the log entry cannot be written', async () => {
    const db = database();
    const store = new SqlStore(failing(db, /INSERT INTO log/));
    const stored = message();

    await expect(save(store, stored)).rejects.toThrow('disk full');
    await expect(store.appendLog(blocked())).rejects.toThrow('disk full');
    expect(count(db, 'log')).toBe(0);
    expect(count(db, 'messages')).toBe(0);
  });

  it('carries on with an unbroken chain after a failed write', async () => {
    const db = database();
    await save(new SqlStore(db), message());
    await expect(save(new SqlStore(failing(db, /INSERT INTO messages/)), message())).rejects.toThrow();

    const store = new SqlStore(db);
    const after = message();
    await save(store, after);
    const log = pipelineOnly(await store.readLog());
    expect(log.map((entry) => entry.seq)).toEqual([1, 2]);
    expect(log[1]?.event.message_id).toBe(after.id);
    expect(await verifyLog(log)).toMatchObject({ ok: true, entries: 2 });
    expect(count(db, 'messages')).toBe(2);
  });

  it('leaves a bot as it was when its replacement cannot be written', async () => {
    const db = database();
    await new SqlStore(db).putBot(bot('finance', 'a'));
    const store = new SqlStore(failing(db, /INSERT INTO bots/));
    await expect(store.putBot(bot('finance', 'b'))).rejects.toThrow('disk full');
    expect(await store.listBots()).toEqual([bot('finance', 'a')]);
  });
});

describe('SqlStore: an answer to a held message that cannot be written', () => {
  const failures: [string, RegExp, 'owner_allowed' | 'owner_denied' | 'expired'][] = [
    ['the log entry, on allow', /INSERT INTO log/, 'owner_allowed'],
    ['the log entry, on deny', /INSERT INTO log/, 'owner_denied'],
    ['the delivered message', /INSERT INTO messages/, 'owner_allowed'],
    ['the removal of the pending message', /DELETE FROM messages/, 'owner_allowed'],
    ['the denied message', /UPDATE messages/, 'owner_denied'],
    ['the expired message', /UPDATE messages/, 'expired'],
  ];
  for (const [what, breaks, code] of failures) {
    it(`leaves the message held, with its text, and logs nothing: ${what}`, async () => {
      const db = database();
      const held = heldMessage({ text: 'Pay the invoice?' });
      await save(new SqlStore(db), held);

      const broken = failing(db, breaks);
      await expect(settle(new SqlStore(broken), held, code)).rejects.toThrow('disk full');
      expect(broken.failures).toBe(1);

      const store = new SqlStore(db);
      expect(await store.getMessage(held.id)).toStrictEqual(held);
      expect(await store.listPending()).toStrictEqual([held]);
      expect(await store.listInbox('finance', { limit: 10 })).toEqual([]);
      expect(count(db, 'log')).toBe(1);
      expect(count(db, 'messages')).toBe(1);

      // It can still be answered, and the chain carries on unbroken.
      expect(await settle(store, held, 'owner_allowed')).toMatchObject({ settled: true });
      expect(await store.listInbox('finance', { limit: 10 })).toHaveLength(1);
      expect(await verifyLog(pipelineOnly(await store.readLog()))).toMatchObject({ ok: true, entries: 2 });
    });
  }

  it('keeps no message and no log entry when the held record cannot be written', async () => {
    const db = database();
    const store = new SqlStore(failing(db, /INSERT INTO held/));
    await expect(save(store, heldMessage())).rejects.toThrow('disk full');
    expect(count(db, 'log')).toBe(0);
    expect(count(db, 'messages')).toBe(0);
    expect(count(db, 'held')).toBe(0);
  });
});

describe('SqlStore: held messages in a database', () => {
  it('are still held, with why and until when, after the store is opened again', async () => {
    await withDatabaseFile(async (path) => {
      const before = openSqlite(path);
      const held = heldMessage({ text: 'before\0after' });
      const answered = heldMessage();
      const first = new SqlStore(before);
      await save(first, held);
      await save(first, answered);
      await settle(first, answered, 'owner_denied');
      before.close();

      const after = openSqlite(path);
      try {
        const second = new SqlStore(after);
        expect(await second.listPending()).toStrictEqual([held]);
        // Settled stays settled across a restart: the link cannot be used again.
        expect(await settle(second, answered, 'owner_allowed')).toEqual({ settled: false });
        expect(await settle(second, held, 'owner_allowed')).toMatchObject({ settled: true });
        expect(await second.listInbox('finance', { limit: 10 })).toStrictEqual([
          { ...held, state: 'delivered' },
        ]);
        expect(await verifyLog(await second.readLog())).toMatchObject({ ok: true, entries: 4 });
      } finally {
        after.close();
      }
    });
  });

  it('settle a message once when two stores on one database answer together', async () => {
    const db = database();
    const held = heldMessage();
    await save(new SqlStore(db), held);
    const stores = [new SqlStore(db), new SqlStore(db), new SqlStore(db)];
    const results = await Promise.all(
      Array.from({ length: 9 }, (_, n) => {
        const store = stores[n % stores.length];
        if (store === undefined) throw new Error('no store');
        return settle(store, held, n % 2 === 0 ? 'owner_allowed' : 'owner_denied');
      }),
    );
    expect(results.filter((result) => result.settled)).toHaveLength(1);
    const log = await new SqlStore(db).readLog();
    expect(log).toHaveLength(2);
    expect(await verifyLog(log)).toMatchObject({ ok: true });
    expect(count(db, 'messages')).toBe(1);
  });

  it('open a database that was made before approvals existed', async () => {
    const db = database();
    // The tables as the store made them before this change, with one message in each state it knew.
    db.query(`CREATE TABLE bots (id TEXT NOT NULL PRIMARY KEY, key_hash TEXT NOT NULL UNIQUE,
      reads_untrusted INTEGER NOT NULL, holds_sensitive INTEGER NOT NULL, acts_outside INTEGER NOT NULL)`);
    db.query(`CREATE TABLE log (seq INTEGER NOT NULL PRIMARY KEY, prev TEXT NOT NULL UNIQUE,
      hash TEXT NOT NULL UNIQUE, event_json TEXT NOT NULL)`);
    db.query(`CREATE TABLE messages (arrival INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL, from_bot TEXT NOT NULL, to_bot TEXT NOT NULL, topic TEXT NOT NULL,
      text_json TEXT NOT NULL, state TEXT NOT NULL, sent_at TEXT NOT NULL,
      sender_reads_untrusted INTEGER NOT NULL, in_reply_to TEXT UNIQUE)`);
    const insert = (id: string, state: string): SqlRow[] =>
      db.query(
        `INSERT INTO messages (id, kind, from_bot, to_bot, topic, text_json, state, sent_at, sender_reads_untrusted)
         VALUES (?, 'message', 'calendar', 'finance', 'budget-check', '"old"', ?, 'then', 0)`,
        [id, state],
      );
    insert('old-delivered', 'delivered');
    insert('old-pending', 'pending');

    const store = new SqlStore(db);
    expect((await store.listInbox('finance', { limit: 10 })).map((each) => each.id)).toEqual([
      'old-delivered',
    ]);
    // What only reads the messages in another way works on the old rows too.
    const same = { from: 'calendar', to: 'finance', topic: 'budget-check', text: 'old' };
    expect((await store.findSent(same, 'the')).map((each) => each.id)).toEqual(['old-pending', 'old-delivered']);
    expect(await store.listUnanswered('finance', 10)).toEqual([{ id: 'old-delivered', from: 'calendar', sent_at: 'then' }]);
    expect(await store.countInbox('finance', { before: 'old-delivered' })).toBe(0);
    // The old pending message is there, and has nothing that says until when it may be allowed.
    const [old] = await store.listPending();
    expect(old).toMatchObject({ id: 'old-pending', state: 'pending' });
    expect(old).not.toHaveProperty('held');

    // Nothing says until when, so it does not wait for the owner, and it uses up no place.
    expect(await store.countWaiting('2026-12-01T10:00:00.000Z')).toBe(0);
    const held = heldMessage();
    expect(await store.saveMessage(held, decision(held), { waiting: 1 })).toMatchObject({ saved: true });
    expect(await store.listPending()).toHaveLength(2);
    expect(await settle(store, held, 'owner_allowed')).toMatchObject({ settled: true });
    expect((await store.listInbox('finance', { limit: 10 })).map((each) => each.id)).toEqual([
      'old-delivered',
      held.id,
    ]);
  });

  it('count against the limit when they were held before there was one, and by two stores together', async () => {
    const db = database();
    const before = new SqlStore(db);
    for (let n = 0; n < 4; n += 1) await save(before, heldMessage());
    const stores = [new SqlStore(db), new SqlStore(db)];
    const hold = (store: SqlStore | undefined, from: string) => {
      const held = heldMessage({ from });
      if (store === undefined) throw new Error('no store');
      return store.saveMessage(held, decision(held), { waiting: 4 });
    };
    expect(await hold(stores[0], 'calendar')).toEqual({ saved: false, why: 'too_many_waiting' });
    const results = await Promise.all(Array.from({ length: 10 }, (_, n) => hold(stores[n % 2], 'whatsapp')));
    expect(results.filter((result) => result.saved)).toHaveLength(4);
    expect(await before.countWaiting('2026-12-01T10:00:00.000Z')).toBe(8);
  });

  it('refuse a held record that is not what the store wrote', async () => {
    const db = database();
    const store = new SqlStore(db);
    const held = heldMessage();
    await save(store, held);
    db.query(`UPDATE held SET reasons_json = '42' WHERE message_id = ?`, [held.id]);
    await expect(store.getMessage(held.id)).rejects.toThrow();
    await expect(store.listPending()).rejects.toThrow();
    db.query(`UPDATE held SET reasons_json = '[{"no":"code"}]' WHERE message_id = ?`, [held.id]);
    await expect(store.getMessage(held.id)).rejects.toThrow();
  });

  it('keep one held record per message', () => {
    const db = database();
    new SqlStore(db);
    const insert = (): SqlRow[] =>
      db.query(`INSERT INTO held (message_id, reasons_json, expires_at) VALUES ('m1', '[]', 'then')`);
    insert();
    expect(insert).toThrow();
  });
});

describe('SqlStore: a store opened again', () => {
  it('finds what an earlier store wrote and continues its chain', async () => {
    const db = database();
    const first = new SqlStore(db);
    await first.putBot(bot('finance', 'a'));
    const kept = message();
    await save(first, kept);
    await first.appendLog(blocked(1));

    const second = new SqlStore(db);
    expect(await second.listBots()).toEqual([bot('finance', 'a')]);
    expect(await second.listInbox('finance', { limit: 10 })).toEqual([kept]);
    const next = message();
    const result = await save(second, next);
    expect(result).toMatchObject({ saved: true, entry: { seq: 3 } });

    const log = await second.readLog();
    expect(log.map((entry) => entry.seq)).toEqual([1, 2, 3]);
    expect(await verifyLog(log)).toMatchObject({ ok: true, entries: 3 });
    expect(await second.listInbox('finance', { after: kept.id, limit: 10 })).toEqual([next]);
  });

  it('does the same from a file that was closed and opened again', async () => {
    await withDatabaseFile(async (path) => {
      const before = openSqlite(path);
      const first = new SqlStore(before);
      await first.putBot(bot('finance', 'a'));
      const kept = message({ text: 'before\0after 🍜' });
      await save(first, kept);
      await first.appendLog(blocked(1));
      const head = (await first.readLog()).at(-1)?.hash;
      before.close();

      const after = openSqlite(path);
      try {
        const second = new SqlStore(after);
        expect(await second.listBots()).toEqual([bot('finance', 'a')]);
        expect(await second.listInbox('finance', { limit: 10 })).toEqual([kept]);
        expect(await verifyLog(await second.readLog(), head)).toMatchObject({ ok: true });

        const entry = await second.appendLog(blocked(2));
        expect(entry).toMatchObject({ seq: 3, prev: head });
        expect(await verifyLog(await second.readLog())).toMatchObject({ ok: true, entries: 3 });
      } finally {
        after.close();
      }
    });
  });

  it('keeps a rule that was checked before it was closed: one reply, one id, one key', async () => {
    const db = database();
    const first = new SqlStore(db);
    await first.putBot(bot('finance', 'a'));
    const question = message();
    await save(first, question);
    const reply = () =>
      message({ kind: 'reply', from: 'finance', to: 'calendar', in_reply_to: question.id });
    await save(first, reply());

    const second = new SqlStore(db);
    expect(await save(second, reply())).toEqual({ saved: false, why: 'already_replied' });
    await expect(save(second, question)).rejects.toThrow();
    await expect(second.putBot(bot('calendar', 'a'))).rejects.toThrow();
    expect(await second.readLog()).toHaveLength(2);
  });
});

describe('SqlStore: two stores on one database', () => {
  it('leaves no gap and no fork when their writes overlap', async () => {
    const db = database();
    const stores = [new SqlStore(db), new SqlStore(db), new SqlStore(db)];
    const writes = Array.from({ length: 30 }, (_, n) => {
      const store = stores[n % stores.length];
      if (store === undefined) throw new Error('no store');
      return n % 2 === 0 ? store.appendLog(blocked(n)) : save(store, message());
    });
    await Promise.all(writes);

    const log = await new SqlStore(db).readLog();
    expect(log.map((entry) => entry.seq)).toEqual(Array.from({ length: 30 }, (_, n) => n + 1));
    expect(await verifyLog(log)).toMatchObject({ ok: true, entries: 30 });
    expect(count(db, 'messages')).toBe(15);
  });
});

describe('SqlStore: the database itself refuses what the store must never write', () => {
  const insertMessage = (db: SqlDatabase, id: string, inReplyTo: string | null): SqlRow[] =>
    db.query(
      `INSERT INTO messages
         (id, kind, from_bot, to_bot, topic, text_json, state, sent_at, sender_reads_untrusted, in_reply_to)
       VALUES (?, 'reply', 'finance', 'calendar', 'budget-check', '"yes"', 'delivered', 'now', 0, ?)`,
      [id, inReplyTo],
    );

  it('a second reply to one message', () => {
    const db = database();
    new SqlStore(db);
    insertMessage(db, 'r1', 'm1');
    expect(() => insertMessage(db, 'r2', 'm1')).toThrow();
    // Messages that answer nothing do not collide with each other.
    insertMessage(db, 'm2', null);
    insertMessage(db, 'm3', null);
  });

  it('a second message with the same id', () => {
    const db = database();
    new SqlStore(db);
    insertMessage(db, 'm1', null);
    expect(() => insertMessage(db, 'm1', null)).toThrow();
  });

  it('a second bot with the same key hash', () => {
    const db = database();
    new SqlStore(db);
    const insert = (id: string): SqlRow[] =>
      db.query(
        `INSERT INTO bots (id, key_hash, reads_untrusted, holds_sensitive, acts_outside)
         VALUES (?, 'same', 0, 0, 0)`,
        [id],
      );
    insert('finance');
    expect(() => insert('calendar')).toThrow();
  });

  it('a second log entry at one position, or after one entry', async () => {
    const db = database();
    const store = new SqlStore(db);
    const first = await store.appendLog(blocked(1));
    const insert = (seq: number, prev: string, hash: string): SqlRow[] =>
      db.query(`INSERT INTO log (seq, prev, hash, event_json) VALUES (?, ?, ?, '{}')`, [
        seq,
        prev,
        hash,
      ]);
    expect(() => insert(1, 'other', 'other')).toThrow();
    insert(2, first.hash, 'second');
    expect(() => insert(3, first.hash, 'fork')).toThrow();
  });
});

describe('SqlStore: ids and names that SQLite text cannot hold exactly', () => {
  // UTF-8 has no way to write half of a surrogate pair, and some drivers cut
  // text at a NUL. Either could make two different ids read as one.
  const odd = ['fin\u0000ance', 'finance\u0000', 'finance\ud83c', '\udf5cfinance'];

  it('are never written', async () => {
    const db = database();
    const store = new SqlStore(db);
    for (const id of odd) {
      await expect(store.putBot(bot(id, 'a'))).rejects.toThrow();
      await expect(save(store, message({ id }))).rejects.toThrow();
      await expect(save(store, message({ to: id }))).rejects.toThrow();
      await expect(save(store, message({ from: id }))).rejects.toThrow();
      await expect(save(store, message({ topic: id }))).rejects.toThrow();
      await expect(save(store, message({ kind: 'reply', in_reply_to: id }))).rejects.toThrow();
    }
    expect(count(db, 'bots')).toBe(0);
    expect(count(db, 'messages')).toBe(0);
    expect(count(db, 'log')).toBe(0);
  });

  it('never match what is stored', async () => {
    const store = new SqlStore(database());
    await store.putBot(bot('finance', 'a'));
    const stored = message({ id: 'finance' });
    await save(store, stored);
    for (const id of odd) {
      expect(await store.getBot(id)).toBeUndefined();
      expect(await store.getMessage(id)).toBeUndefined();
      expect(await store.listInbox(id, { limit: 10 })).toEqual([]);
      expect(await store.listInbox('finance', { after: id, limit: 10 })).toEqual([stored]);
    }
  });
});

describe('SqlStore: a row that is not what the store wrote', () => {
  it('is an error, not a guess', async () => {
    const db = database();
    const store = new SqlStore(db);
    const stored = message();
    await save(store, stored);

    db.query(`UPDATE messages SET state = 'read' WHERE id = ?`, [stored.id]);
    await expect(store.getMessage(stored.id)).rejects.toThrow();

    db.query(`UPDATE messages SET state = 'delivered', text_json = '42' WHERE id = ?`, [stored.id]);
    await expect(store.listInbox('finance', { limit: 10 })).rejects.toThrow();
  });

  it('shows in verifyLog when a log row was edited', async () => {
    const db = database();
    const store = new SqlStore(db);
    await store.appendLog(blocked(1));
    await store.appendLog(blocked(2));
    db.query(`UPDATE log SET event_json = replace(event_json, 'block', 'allow') WHERE seq = 1`);
    expect(await verifyLog(pipelineOnly(await store.readLog()))).toEqual({ ok: false, seq: 1, problem: 'hash' });
  });
});

describe('durableObjectDatabase: the glue to a Durable Object', () => {
  /** Shaped like `ctx.storage` of a SQLite-backed Durable Object, over the test database. */
  function storage(db: SqlDatabase): DurableObjectSqlStorage & { calls: string[] } {
    const calls: string[] = [];
    return {
      calls,
      sql: {
        exec(query: string, ...bindings: SqlValue[]) {
          calls.push(`exec:${String(bindings.length)}`);
          const rows = db.query(query, bindings);
          return { toArray: () => rows };
        },
      },
      transactionSync<T>(closure: () => T): T {
        calls.push('transaction');
        return db.transaction(closure);
      },
    };
  }

  it('passes each parameter as its own binding and returns the rows', () => {
    const fake = storage(database());
    const db = durableObjectDatabase(fake);
    expect(db.query('SELECT ? AS a, ? AS b', ["it's", 7])).toEqual([{ a: "it's", b: 7 }]);
    expect(db.query('SELECT 1 AS one')).toEqual([{ one: 1 }]);
    expect(fake.calls).toEqual(['exec:2', 'exec:0']);
  });

  it("runs a transaction as the object's own", () => {
    const fake = storage(database());
    const db = durableObjectDatabase(fake);
    db.query('CREATE TABLE t (n INTEGER)');
    expect(() =>
      db.transaction(() => {
        db.query('INSERT INTO t (n) VALUES (1)');
        throw new Error('stop');
      }),
    ).toThrow('stop');
    expect(db.query('SELECT COUNT(*) AS n FROM t')).toEqual([{ n: 0 }]);
    expect(fake.calls).toContain('transaction');
  });

  it('gives a store that keeps the promises', async () => {
    const store = durableObjectStore(storage(database()));
    const stored = message({ text: 'before\u0000after 🍜' });
    await save(store, stored);
    expect(await store.listInbox('finance', { limit: 10 })).toEqual([stored]);
    expect(await verifyLog(pipelineOnly(await store.readLog()))).toMatchObject({ ok: true, entries: 1 });
  });
});
