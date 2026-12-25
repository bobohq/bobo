// The SQLite adapter. It is written against the small `SqlDatabase` interface
// below, not against a driver, so the same store sits behind a Durable
// Object's SQLite storage (durable-object.ts) and, later, behind Node's.
//
// What the database itself enforces, whatever this file does:
//   - one bot per id and per key hash          (bots.id, bots.key_hash)
//   - one message per id, one reply per message (messages.id, messages.in_reply_to)
//   - one record of why and until when per held message (held.message_id)
//   - one log entry per position, and at most one entry chained onto any
//     other entry                               (log.seq, log.prev)
// A message and its log entry are written in one transaction, and so are the
// end of a held message's wait and the entry that records it.
//
// Every value reaches SQL as a bound parameter. No statement is ever built
// from one.

import type { BotId } from '../policy';
import { canonicalJson, nextEntry } from './log';
import type {
  BotRecord,
  HeldInfo,
  InboxPage,
  InboxSide,
  KvEntry,
  KvPage,
  LogEntry,
  LogEvent,
  LogPage,
  LogReason,
  SaveResult,
  SentAs,
  SettleResult,
  Store,
  StoredMessage,
  Unanswered,
  WaitingLimit,
} from './types';

/** A value bound to a `?` placeholder. */
export type SqlValue = string | number | null;

/** One row, by column name. Values are checked where they are read. */
export type SqlRow = Record<string, unknown>;

/**
 * All the store needs from a SQLite database. Both calls are synchronous, as
 * a Durable Object's SQLite storage and Node's built-in driver both are.
 */
export interface SqlDatabase {
  /**
   * Runs one statement, with `params` filling its `?` placeholders in order,
   * and returns the rows it produced. A statement that produces none returns
   * an empty list.
   */
  query(sql: string, params?: readonly SqlValue[]): SqlRow[];
  /**
   * Runs `work` in one transaction and returns what it returned. If `work`
   * throws, nothing it wrote is kept and the error is thrown on.
   */
  transaction<T>(work: () => T): T;
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS bots (
     id TEXT NOT NULL PRIMARY KEY,
     key_hash TEXT NOT NULL UNIQUE,
     reads_untrusted INTEGER NOT NULL,
     holds_sensitive INTEGER NOT NULL,
     acts_outside INTEGER NOT NULL
   )`,
  // seq is given by the store, never by the database. `prev` is unique, so no
  // two entries can follow the same entry.
  `CREATE TABLE IF NOT EXISTS log (
     seq INTEGER NOT NULL PRIMARY KEY,
     prev TEXT NOT NULL UNIQUE,
     hash TEXT NOT NULL UNIQUE,
     event_json TEXT NOT NULL
   )`,
  // arrival gives the inbox its order. AUTOINCREMENT never hands out a number
  // twice, even after rows are removed. in_reply_to is unique where it is
  // set: one stored reply per message.
  `CREATE TABLE IF NOT EXISTS messages (
     arrival INTEGER PRIMARY KEY AUTOINCREMENT,
     id TEXT NOT NULL UNIQUE,
     kind TEXT NOT NULL,
     from_bot TEXT NOT NULL,
     to_bot TEXT NOT NULL,
     topic TEXT NOT NULL,
     text_json TEXT NOT NULL,
     state TEXT NOT NULL,
     sent_at TEXT NOT NULL,
     sender_reads_untrusted INTEGER NOT NULL,
     in_reply_to TEXT UNIQUE
   )`,
  `CREATE INDEX IF NOT EXISTS messages_inbox ON messages (to_bot, state, arrival)`,
  `CREATE INDEX IF NOT EXISTS messages_state ON messages (state, arrival)`,
  // Finds what a bot sent in the last minutes, however much it sent before.
  `CREATE INDEX IF NOT EXISTS messages_sent ON messages (from_bot, sent_at)`,
  // What is kept with a held message, in a table of its own so that a
  // database made before approvals existed needs no change. The row stays
  // after the owner's answer.
  `CREATE TABLE IF NOT EXISTS held (
     message_id TEXT NOT NULL PRIMARY KEY,
     reasons_json TEXT NOT NULL,
     expires_at TEXT NOT NULL
   )`,
  // The hub's own records. The value is kept as JSON text, as message text
  // is, so that it comes back exactly. expires_at is in milliseconds, or
  // NULL for a record that does not expire.
  `CREATE TABLE IF NOT EXISTS kv (
     key TEXT NOT NULL PRIMARY KEY,
     value_json TEXT NOT NULL,
     expires_at INTEGER
   )`,
  `CREATE INDEX IF NOT EXISTS kv_expiry ON kv (expires_at)`,
];

/**
 * How often a write starts over when another writer on the same database got
 * its entry in first, before it gives up with an error. Within one store,
 * writes take turns and never start over; this is for two stores on one
 * database, where each lost turn means the other store wrote an entry.
 */
const MAX_ATTEMPTS = 100;

/**
 * SQLite text is UTF-8, which cannot hold half of a surrogate pair, and some
 * drivers cut text at a NUL. A string with either might come back as a
 * different string, and two different strings might come back the same. Ids
 * and names are compared in SQL, so such a string is never written and never
 * looked up. Message text is free text and takes another road: see `text_json`.
 */
function isExact(value: string): boolean {
  return !value.includes('\0') && !/\p{Cs}/u.test(value);
}

function exact(value: string, what: string): string {
  if (!isExact(value)) throw new Error(`store: ${what} cannot be stored exactly`);
  return value;
}

function textIn(row: SqlRow, column: string): string {
  const value = row[column];
  if (typeof value !== 'string') throw new Error(`store: ${column} is not text`);
  return value;
}

function integerIn(row: SqlRow, column: string): number {
  const value = row[column];
  const number = typeof value === 'bigint' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isSafeInteger(number)) {
    throw new Error(`store: ${column} is not a whole number`);
  }
  return number;
}

function flagIn(row: SqlRow, column: string): boolean {
  const value = integerIn(row, column);
  if (value !== 0 && value !== 1) throw new Error(`store: ${column} is not a flag`);
  return value === 1;
}

function oneOf<const T extends string>(row: SqlRow, column: string, allowed: readonly T[]): T {
  const value = textIn(row, column);
  const found = allowed.find((item) => item === value);
  if (found === undefined) throw new Error(`store: ${column} holds an unknown value`);
  return found;
}

const flag = (value: boolean): number => (value ? 1 : 0);

/** A limit that is not a number shows nothing. One past what SQLite counts in shows everything. */
const wholeLimit = (limit: number): number =>
  Number.isNaN(limit) ? 0 : Math.min(Math.max(0, Math.floor(limit)), Number.MAX_SAFE_INTEGER);

function botIn(row: SqlRow): BotRecord {
  return {
    id: textIn(row, 'id'),
    key_hash: textIn(row, 'key_hash'),
    facts: {
      reads_untrusted: flagIn(row, 'reads_untrusted'),
      holds_sensitive: flagIn(row, 'holds_sensitive'),
      acts_outside: flagIn(row, 'acts_outside'),
    },
  };
}

function isReason(value: unknown): value is LogReason {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>)['code'] === 'string'
  );
}

/** The held record joined onto a message row, if the message has one. */
function heldIn(row: SqlRow): HeldInfo | undefined {
  if (row['reasons_json'] === null && row['expires_at'] === null) return undefined;
  const reasons: unknown = JSON.parse(textIn(row, 'reasons_json'));
  if (!Array.isArray(reasons) || !reasons.every(isReason)) {
    throw new Error('store: reasons_json is not a list of reasons');
  }
  return { reasons, expires_at: textIn(row, 'expires_at') };
}

function messageIn(row: SqlRow): StoredMessage {
  const text: unknown = JSON.parse(textIn(row, 'text_json'));
  if (typeof text !== 'string') throw new Error('store: text_json is not a string');
  const message: StoredMessage = {
    id: textIn(row, 'id'),
    kind: oneOf(row, 'kind', ['message', 'reply']),
    from: textIn(row, 'from_bot'),
    to: textIn(row, 'to_bot'),
    topic: textIn(row, 'topic'),
    text,
    state: oneOf(row, 'state', ['delivered', 'pending', 'denied', 'expired']),
    sent_at: textIn(row, 'sent_at'),
    sender_reads_untrusted: flagIn(row, 'sender_reads_untrusted'),
  };
  if (row['in_reply_to'] !== null) message.in_reply_to = textIn(row, 'in_reply_to');
  const held = heldIn(row);
  if (held !== undefined) message.held = held;
  return message;
}

/**
 * The values of a message row, in column order. The text is written as a
 * JSON string, which escapes exactly the characters SQLite text could lose,
 * so it comes back character for character whatever a bot put in it.
 */
function messageValues(message: StoredMessage): SqlValue[] {
  return [
    exact(message.id, 'a message id'),
    message.kind,
    exact(message.from, 'a bot id'),
    exact(message.to, 'a bot id'),
    exact(message.topic, 'a topic'),
    JSON.stringify(message.text),
    message.state,
    exact(message.sent_at, 'a time'),
    flag(message.sender_reads_untrusted),
    message.in_reply_to === undefined ? null : exact(message.in_reply_to, 'a message id'),
  ];
}

/** The values of a held row, in column order. The reasons are written as JSON, like a log event. */
function heldValues(message: StoredMessage): SqlValue[] | undefined {
  if (message.held === undefined) return undefined;
  return [
    exact(message.id, 'a message id'),
    canonicalJson(message.held.reasons),
    exact(message.held.expires_at, 'a time'),
  ];
}

function entryIn(row: SqlRow): LogEntry {
  return {
    seq: integerIn(row, 'seq'),
    prev: textIn(row, 'prev'),
    hash: textIn(row, 'hash'),
    // Written by this store as canonical JSON of a LogEvent. verifyLog()
    // notices if it has been changed since.
    event: JSON.parse(textIn(row, 'event_json')) as LogEvent,
  };
}

const MESSAGE_COLUMNS =
  'id, kind, from_bot, to_bot, topic, text_json, state, sent_at, sender_reads_untrusted, in_reply_to';

const INSERT_MESSAGE = `INSERT INTO messages (${MESSAGE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

/** A message with its held record, if it has one. Follow it with a WHERE on `m`. */
const SELECT_MESSAGE = `SELECT m.id, m.kind, m.from_bot, m.to_bot, m.topic, m.text_json, m.state,
     m.sent_at, m.sender_reads_untrusted, m.in_reply_to, h.reasons_json, h.expires_at
   FROM messages m LEFT JOIN held h ON h.message_id = m.id`;

/**
 * Counts the messages that wait for the owner at a moment. Times are ISO 8601
 * as the hub writes them, so they compare as text. A pending message without a
 * held record can never be allowed, so it is not waiting.
 */
const COUNT_WAITING = `SELECT COUNT(*) AS n FROM messages m JOIN held h ON h.message_id = m.id
   WHERE m.state = 'pending' AND h.expires_at > ?`;

export class SqlStore implements Store {
  readonly #db: SqlDatabase;
  #writes: Promise<unknown> = Promise.resolve();

  /** Creates the tables if the database does not have them yet. */
  constructor(db: SqlDatabase) {
    this.#db = db;
    db.transaction(() => {
      for (const statement of SCHEMA) db.query(statement);
    });
  }

  /** Runs `work` now and reports a throw as a rejected promise, as every method of a store must. */
  #answer<T>(work: () => T): Promise<T> {
    return new Promise((resolve) => {
      resolve(work());
    });
  }

  /** Runs log writes one at a time, so that two of them never hash onto the same entry. */
  #inTurn<T>(write: () => Promise<T>): Promise<T> {
    const result = this.#writes.then(write);
    this.#writes = result.catch(() => undefined);
    return result;
  }

  #head(): LogEntry | undefined {
    const [row] = this.#db.query(
      'SELECT seq, prev, hash, event_json FROM log ORDER BY seq DESC LIMIT 1',
    );
    return row === undefined ? undefined : entryIn(row);
  }

  /**
   * Appends the entry for `event` and, with it, makes `change`: one
   * transaction, both or neither. `change` runs inside the transaction. It
   * may refuse by returning a word before it has written anything, and then
   * nothing is logged either.
   *
   * Hashing is async and a transaction is not, so the entry is built first
   * and the transaction then checks that the log still ends where the entry
   * was built to follow. If another writer got in between, it starts over.
   */
  async #commit<Refusal extends string>(
    event: LogEvent,
    change: () => Refusal | undefined,
  ): Promise<LogEntry | Refusal> {
    // Read from the caller's object before the first await. An event that
    // cannot be written exactly throws here, with nothing written.
    const eventJson = canonicalJson(event);

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const head = this.#head();
      const entry = await nextEntry(head, JSON.parse(eventJson) as LogEvent);

      const result = this.#db.transaction((): LogEntry | Refusal | undefined => {
        if (this.#head()?.hash !== head?.hash) return undefined;
        const refusal = change();
        if (refusal !== undefined) return refusal;
        this.#db.query('INSERT INTO log (seq, prev, hash, event_json) VALUES (?, ?, ?, ?)', [
          entry.seq,
          entry.prev,
          entry.hash,
          eventJson,
        ]);
        return entry;
      });
      if (result !== undefined) return result;
    }
    throw new Error('store: the log kept moving and nothing was written');
  }

  #exists(sql: string, value: string): boolean {
    return this.#db.query(sql, [value]).length > 0;
  }

  #count(sql: string, params: readonly SqlValue[]): number {
    const [row] = this.#db.query(sql, params);
    if (row === undefined) throw new Error('store: a count gave no row');
    return integerIn(row, 'n');
  }

  putBot(bot: BotRecord): Promise<void> {
    return this.#answer(() => {
      const values: SqlValue[] = [
        exact(bot.id, 'a bot id'),
        exact(bot.key_hash, 'a key hash'),
        flag(bot.facts.reads_untrusted),
        flag(bot.facts.holds_sensitive),
        flag(bot.facts.acts_outside),
      ];
      this.#db.transaction(() => {
        const taken = this.#db.query('SELECT 1 FROM bots WHERE key_hash = ? AND id <> ?', [
          bot.key_hash,
          bot.id,
        ]);
        if (taken.length > 0) throw new Error('putBot: another bot already has this key');
        this.#db.query(
          `INSERT INTO bots (id, key_hash, reads_untrusted, holds_sensitive, acts_outside)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET
             key_hash = excluded.key_hash,
             reads_untrusted = excluded.reads_untrusted,
             holds_sensitive = excluded.holds_sensitive,
             acts_outside = excluded.acts_outside`,
          values,
        );
      });
    });
  }

  getBot(id: BotId): Promise<BotRecord | undefined> {
    return this.#answer(() => {
      if (!isExact(id)) return undefined;
      const [row] = this.#db.query(
        'SELECT id, key_hash, reads_untrusted, holds_sensitive, acts_outside FROM bots WHERE id = ?',
        [id],
      );
      return row === undefined ? undefined : botIn(row);
    });
  }

  listBots(): Promise<BotRecord[]> {
    return this.#answer(() =>
      this.#db
        .query(
          'SELECT id, key_hash, reads_untrusted, holds_sensitive, acts_outside FROM bots ORDER BY rowid',
        )
        .map(botIn),
    );
  }

  saveMessage(message: StoredMessage, event: LogEvent, most?: WaitingLimit): Promise<SaveResult> {
    return this.#inTurn(async (): Promise<SaveResult> => {
      // Everything is read from the caller's message before the first await,
      // and anything that cannot be stored exactly throws here.
      const values = messageValues(message);
      const held = heldValues(message);
      const { id, in_reply_to: answers, kind, from, to, sent_at: at } = message;
      const limit = message.state === 'pending' ? most?.waiting : undefined;

      const result = await this.#commit(event, () => {
        if (this.#exists('SELECT 1 FROM messages WHERE id = ?', id)) {
          throw new Error('saveMessage: a message with this id is already stored');
        }
        if (
          answers !== undefined &&
          this.#exists('SELECT 1 FROM messages WHERE in_reply_to = ?', answers)
        ) {
          return 'already_replied';
        }
        if (limit !== undefined) {
          const waiting =
            kind === 'message'
              ? this.#count(`${COUNT_WAITING} AND m.from_bot = ? AND m.kind = 'message'`, [at, from])
              : this.#count(`${COUNT_WAITING} AND m.from_bot = ? AND (m.kind = 'message' OR m.to_bot = ?)`, [at, from, to]);
          if (waiting >= limit) return 'too_many_waiting';
        }
        this.#db.query(INSERT_MESSAGE, values);
        if (held !== undefined) {
          this.#db.query(
            'INSERT INTO held (message_id, reasons_json, expires_at) VALUES (?, ?, ?)',
            held,
          );
        }
        return undefined;
      });
      return typeof result === 'string' ? { saved: false, why: result } : { saved: true, entry: result };
    });
  }

  getMessage(id: string): Promise<StoredMessage | undefined> {
    return this.#answer(() => this.#message(id));
  }

  #message(id: string): StoredMessage | undefined {
    if (!isExact(id)) return undefined;
    const [row] = this.#db.query(`${SELECT_MESSAGE} WHERE m.id = ?`, [id]);
    return row === undefined ? undefined : messageIn(row);
  }

  findReply(messageId: string): Promise<StoredMessage | undefined> {
    return this.#answer(() => {
      if (!isExact(messageId)) return undefined;
      const [row] = this.#db.query(`${SELECT_MESSAGE} WHERE m.in_reply_to = ?`, [messageId]);
      return row === undefined ? undefined : messageIn(row);
    });
  }

  listInbox(bot: BotId, page: InboxPage): Promise<StoredMessage[]> {
    return this.#answer(() => {
      if (!isExact(bot)) return [];
      const limit = wholeLimit(page.limit);

      // The cursor counts only if it is a message in this bot's own inbox.
      // Without one, the newest page is read from its end and turned round.
      const after = page.after === null ? 0 : this.#arrival(bot, page.after);
      if (after === undefined) {
        return this.#db
          .query(
            `${SELECT_MESSAGE}
             WHERE m.to_bot = ? AND m.state = 'delivered'
             ORDER BY m.arrival DESC LIMIT ?`,
            [bot, limit],
          )
          .map(messageIn)
          .reverse();
      }
      return this.#db
        .query(
          `${SELECT_MESSAGE}
           WHERE m.to_bot = ? AND m.state = 'delivered' AND m.arrival > ?
           ORDER BY m.arrival LIMIT ?`,
          [bot, after, limit],
        )
        .map(messageIn);
    });
  }

  /** The place of a message in `bot`'s own inbox. `undefined` for any other id. */
  #arrival(bot: BotId, id: string | undefined): number | undefined {
    if (id === undefined || !isExact(id)) return undefined;
    const [row] = this.#db.query(
      `SELECT arrival FROM messages WHERE id = ? AND to_bot = ? AND state = 'delivered'`,
      [id, bot],
    );
    return row === undefined ? undefined : integerIn(row, 'arrival');
  }

  countInbox(bot: BotId, side: InboxSide): Promise<number> {
    return this.#answer(() => {
      if (!isExact(bot)) return 0;
      const before = 'before' in side;
      const arrival = this.#arrival(bot, before ? side.before : side.after);
      if (arrival === undefined) return 0;
      const [row] = this.#db.query(
        before
          ? `SELECT COUNT(*) AS n FROM messages WHERE to_bot = ? AND state = 'delivered' AND arrival < ?`
          : `SELECT COUNT(*) AS n FROM messages WHERE to_bot = ? AND state = 'delivered' AND arrival > ?`,
        [bot, arrival],
      );
      return row === undefined ? 0 : integerIn(row, 'n');
    });
  }

  listUnanswered(bot: BotId, among: number, than?: string): Promise<Unanswered[]> {
    return this.#answer(() => {
      if (!isExact(bot)) return [];
      return this.#db
        .query(
          `SELECT m.id, m.from_bot, m.sent_at, COALESCE(m.arrival > (SELECT arrival FROM messages WHERE id = ?), 0) AS later
           FROM (SELECT id, kind, from_bot, sent_at, arrival FROM messages
                 WHERE to_bot = ? AND state = 'delivered'
                 ORDER BY arrival DESC LIMIT ?) m
           WHERE m.kind = 'message'
             AND NOT EXISTS (SELECT 1 FROM messages r WHERE r.in_reply_to = m.id)
           ORDER BY m.arrival`,
          [than !== undefined && isExact(than) ? than : null, bot, wholeLimit(among)],
        )
        .map((row) => ({
          id: textIn(row, 'id'),
          from: textIn(row, 'from_bot'),
          sent_at: textIn(row, 'sent_at'),
          ...(flagIn(row, 'later') ? { later: true as const } : {}),
        }));
    });
  }

  findSent(same: SentAs, since: string): Promise<StoredMessage[]> {
    return this.#answer(() => {
      if (!isExact(same.from) || !isExact(same.to) || !isExact(same.topic)) return [];
      return this.#db
        .query(
          `${SELECT_MESSAGE}
           WHERE m.from_bot = ? AND m.sent_at >= ? AND m.to_bot = ? AND m.topic = ? AND m.text_json = ?
             AND m.kind = 'message' AND m.state IN ('delivered', 'pending')
           ORDER BY m.arrival DESC`,
          [same.from, since, same.to, same.topic, JSON.stringify(same.text)],
        )
        .map(messageIn);
    });
  }

  heardBack(messageId: string): Promise<boolean> {
    return this.#answer(
      () =>
        isExact(messageId) &&
        this.#exists(
          `SELECT 1 FROM messages sent JOIN messages back
             ON back.to_bot = sent.from_bot AND back.state = 'delivered' AND back.arrival > sent.arrival
           WHERE sent.id = ? AND back.from_bot = sent.to_bot AND back.topic = sent.topic
           LIMIT 1`,
          messageId,
        ),
    );
  }

  listPending(): Promise<StoredMessage[]> {
    return this.#answer(() =>
      this.#db.query(`${SELECT_MESSAGE} WHERE m.state = 'pending' ORDER BY m.arrival`).map(messageIn),
    );
  }

  countWaiting(at: string): Promise<number> {
    return this.#answer(() => this.#count(COUNT_WAITING, [at]));
  }

  settleMessage(
    id: string,
    state: 'delivered' | 'denied' | 'expired',
    event: LogEvent,
  ): Promise<SettleResult> {
    return this.#inTurn(async (): Promise<SettleResult> => {
      let settled: StoredMessage | undefined;
      const result = await this.#commit(event, () => {
        // Read inside the transaction: of two calls for one message, the
        // second finds it settled.
        const pending = this.#message(id);
        if (pending?.state !== 'pending') return 'not_pending';
        if (state === 'delivered') {
          // It arrives now. Written again, it gets the next place in the
          // inbox, so a bot that already read past its old place still finds it.
          settled = { ...pending, state };
          this.#db.query('DELETE FROM messages WHERE id = ?', [id]);
          this.#db.query(INSERT_MESSAGE, messageValues(settled));
        } else {
          settled = { ...pending, state, text: '' };
          this.#db.query('UPDATE messages SET state = ?, text_json = ? WHERE id = ?', [
            state,
            JSON.stringify(''),
            id,
          ]);
        }
        return undefined;
      });
      if (typeof result === 'string' || settled === undefined) return { settled: false };
      return { settled: true, entry: result, message: settled };
    });
  }

  appendLog(event: LogEvent): Promise<LogEntry> {
    return this.#inTurn(() => this.#commit<never>(event, () => undefined));
  }

  readLog(): Promise<LogEntry[]> {
    return this.#answer(() =>
      this.#db.query('SELECT seq, prev, hash, event_json FROM log ORDER BY seq').map(entryIn),
    );
  }

  readLogBackward(page: LogPage): Promise<LogEntry[]> {
    return this.#answer(() => {
      const limit = wholeLimit(page.limit);
      if (page.before !== undefined && Number.isNaN(page.before)) return [];
      const before =
        page.before === undefined
          ? Number.MAX_SAFE_INTEGER
          : Math.min(Math.max(0, Math.ceil(page.before)), Number.MAX_SAFE_INTEGER);
      return this.#db
        .query('SELECT seq, prev, hash, event_json FROM log WHERE seq < ? ORDER BY seq DESC LIMIT ?', [
          before,
          limit,
        ])
        .map(entryIn);
    });
  }

  #kvValue(row: SqlRow | undefined): string | undefined {
    if (row === undefined) return undefined;
    const value: unknown = JSON.parse(textIn(row, 'value_json'));
    if (typeof value !== 'string') throw new Error('store: a kv value is not text');
    return value;
  }

  kvGet(key: string, now: number): Promise<string | undefined> {
    return this.#answer(() => {
      if (!isExact(key)) return undefined;
      const [row] = this.#db.query(
        'SELECT value_json FROM kv WHERE key = ? AND (expires_at IS NULL OR expires_at > ?)',
        [key, now],
      );
      return this.#kvValue(row);
    });
  }

  kvPut(key: string, value: string, expiresAt?: number): Promise<void> {
    return this.#answer(() => {
      const values: SqlValue[] = [exact(key, 'a kv key'), JSON.stringify(value), expiresAt ?? null];
      this.#db.query(
        `INSERT INTO kv (key, value_json, expires_at) VALUES (?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, expires_at = excluded.expires_at`,
        values,
      );
    });
  }

  kvTake(key: string, now: number): Promise<string | undefined> {
    return this.#answer(() => {
      if (!isExact(key)) return undefined;
      return this.#db.transaction(() => {
        const [row] = this.#db.query(
          'SELECT value_json FROM kv WHERE key = ? AND (expires_at IS NULL OR expires_at > ?)',
          [key, now],
        );
        this.#db.query('DELETE FROM kv WHERE key = ?', [key]);
        // Housekeeping: expired records go whenever one is taken.
        this.#db.query('DELETE FROM kv WHERE expires_at IS NOT NULL AND expires_at <= ?', [now]);
        return this.#kvValue(row);
      });
    });
  }

  kvDelete(key: string): Promise<void> {
    return this.#answer(() => {
      if (!isExact(key)) return;
      this.#db.query('DELETE FROM kv WHERE key = ?', [key]);
    });
  }

  kvList(prefix: string, now: number, page: KvPage): Promise<KvEntry[]> {
    return this.#answer(() => {
      if (!isExact(prefix) || (page.after !== undefined && !isExact(page.after))) return [];
      const rows = this.#db.query(
        `SELECT key, value_json FROM kv
         WHERE substr(key, 1, ?) = ? AND key > ? AND (expires_at IS NULL OR expires_at > ?)
         ORDER BY key LIMIT ?`,
        [prefix.length, prefix, page.after ?? '', now, Math.max(0, Math.floor(page.limit))],
      );
      return rows.map((row) => ({ key: textIn(row, 'key'), value: this.#kvValue(row) ?? '' }));
    });
  }
}
