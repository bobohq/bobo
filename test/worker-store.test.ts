// The store in a real Durable Object: the shared suite again, this time
// against the SQLite storage of the local Workers runtime (workerd), not
// against Node's SQLite. If the two databases ever behaved differently, the
// same test would pass in store-sql.test.ts and fail here.
//
// The suite runs on Node and reaches the object over HTTP, through the
// test-only Worker in test/workers/store.ts. Each store is its own object.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  verifyLog,
  type BotRecord,
  type InboxPage,
  type InboxSide,
  type KvEntry,
  type KvPage,
  type LogEntry,
  type LogEvent,
  type LogPage,
  type SaveResult,
  type SentAs,
  type SettleResult,
  type Store,
  type StoredMessage,
  type Unanswered,
  type WaitingLimit,
} from '../src/store/index';
import { blocked, bot, message, save, storeContract } from './helpers/store-contract';
import { startWorkers, type RunningWorkers } from './helpers/worker';

let workers: RunningWorkers | undefined;

beforeAll(async () => {
  workers = await startWorkers([
    {
      config: {
        name: 'store-test',
        main: 'test/workers/store.ts',
        compatibility_date: '2026-11-23',
        durable_objects: { bindings: [{ name: 'STORE', class_name: 'StoreObject' }] },
        migrations: [{ tag: 'v1', new_sqlite_classes: ['StoreObject'] }],
      },
    },
  ]);
}, 120_000);

afterAll(async () => {
  await workers?.close();
});

/** JSON has no Infinity and no NaN. They travel under a name of their own. */
const sendNumbers = (_key: string, value: unknown): unknown =>
  typeof value === 'number' && !Number.isFinite(value) ? { $number: String(value) } : value;

/** A Store whose every call is one request to a Durable Object. */
class RemoteStore implements Store {
  readonly #address = `/?db=${crypto.randomUUID()}`;
  /** Which instance of the object answered last. A new one means the store was opened again. */
  instance: string | undefined;

  async #call(method: keyof Store, ...args: unknown[]): Promise<unknown> {
    if (workers === undefined) throw new Error('the Workers runtime is not running');
    const response = await workers.fetch(this.#address, {
      method: 'POST',
      body: JSON.stringify({ method, args }, sendNumbers),
    });
    const answer = (await response.json()) as {
      ok: boolean;
      instance: string;
      result?: unknown;
      error?: string;
    };
    this.instance = answer.instance;
    if (!answer.ok) throw new Error(answer.error);
    return answer.result;
  }

  /** Throws the object away and keeps its storage. The next call builds a new store on it. */
  async stop(): Promise<void> {
    if (workers === undefined) throw new Error('the Workers runtime is not running');
    // The object is gone before it can answer, so this request fails. That is the point.
    await workers
      .fetch(`${this.#address}&stop`, { method: 'POST', body: '{}' })
      .then((response) => response.text())
      .catch(() => undefined);
  }

  putBot = (record: BotRecord) => this.#call('putBot', record) as Promise<void>;
  getBot = (id: string) => this.#call('getBot', id) as Promise<BotRecord | undefined>;
  listBots = () => this.#call('listBots') as Promise<BotRecord[]>;
  saveMessage = (stored: StoredMessage, event: LogEvent, most?: WaitingLimit) =>
    this.#call('saveMessage', stored, event, ...(most === undefined ? [] : [most])) as Promise<SaveResult>;
  getMessage = (id: string) => this.#call('getMessage', id) as Promise<StoredMessage | undefined>;
  findReply = (id: string) => this.#call('findReply', id) as Promise<StoredMessage | undefined>;
  kvGet = (key: string, now: number) => this.#call('kvGet', key, now) as Promise<string | undefined>;
  kvPut = (key: string, value: string, expiresAt?: number) =>
    this.#call('kvPut', key, value, expiresAt) as Promise<void>;
  kvTake = (key: string, now: number) => this.#call('kvTake', key, now) as Promise<string | undefined>;
  kvDelete = (key: string) => this.#call('kvDelete', key) as Promise<void>;
  kvList = (prefix: string, now: number, page: KvPage) =>
    this.#call('kvList', prefix, now, page) as Promise<KvEntry[]>;
  listInbox = (id: string, page: InboxPage) =>
    this.#call('listInbox', id, page) as Promise<StoredMessage[]>;
  countInbox = (id: string, side: InboxSide) => this.#call('countInbox', id, side) as Promise<number>;
  listUnanswered = (id: string, among: number, ...than: string[]) =>
    this.#call('listUnanswered', id, among, ...than) as Promise<Unanswered[]>;
  heardBack = (id: string) => this.#call('heardBack', id) as Promise<boolean>;
  findSent = (same: SentAs, since: string) => this.#call('findSent', same, since) as Promise<StoredMessage[]>;
  listPending = () => this.#call('listPending') as Promise<StoredMessage[]>;
  countWaiting = (at: string) => this.#call('countWaiting', at) as Promise<number>;
  settleMessage = (id: string, state: 'delivered' | 'denied' | 'expired', event: LogEvent) =>
    this.#call('settleMessage', id, state, event) as Promise<SettleResult>;
  appendLog = (event: LogEvent) => this.#call('appendLog', event) as Promise<LogEntry>;
  readLog = () => this.#call('readLog') as Promise<LogEntry[]>;
  readLogBackward = (page: LogPage) => this.#call('readLogBackward', page) as Promise<LogEntry[]>;
}

storeContract('SqlStore in a Durable Object', () => new RemoteStore());

describe('SqlStore in a Durable Object: an object that was stopped and started again', () => {
  it('finds what it wrote before and continues the chain', async () => {
    const store = new RemoteStore();
    await store.putBot(bot('finance', 'a'));
    const kept = message({ text: 'before\u0000after 🍜 it\'s "quoted"' });
    await save(store, kept);
    await store.appendLog(blocked(1));
    const head = (await store.readLog()).at(-1)?.hash;
    const before = store.instance;

    await store.stop();

    expect(await store.listBots()).toEqual([bot('finance', 'a')]);
    expect(store.instance).not.toBe(before);
    expect(await store.listInbox('finance', { limit: 10 })).toEqual([kept]);
    expect(await verifyLog(await store.readLog(), head)).toMatchObject({ ok: true, entries: 2 });

    const next = message();
    expect(await save(store, next)).toMatchObject({ saved: true, entry: { seq: 3, prev: head } });
    expect(await verifyLog(await store.readLog())).toMatchObject({ ok: true, entries: 3 });
    expect(await store.listInbox('finance', { after: kept.id, limit: 10 })).toEqual([next]);
  });

  it('still refuses a second reply, a used id and a used key', async () => {
    const store = new RemoteStore();
    await store.putBot(bot('finance', 'a'));
    const question = message();
    await save(store, question);
    const reply = () =>
      message({ kind: 'reply', from: 'finance', to: 'calendar', in_reply_to: question.id });
    await save(store, reply());
    const before = store.instance;

    await store.stop();

    expect(await save(store, reply())).toEqual({ saved: false, why: 'already_replied' });
    await expect(save(store, question)).rejects.toThrow();
    await expect(store.putBot(bot('calendar', 'a'))).rejects.toThrow();
    expect(await store.readLog()).toHaveLength(2);
    expect(store.instance).not.toBe(before);
  });
});

describe('SqlStore in a Durable Object: each object has its own database', () => {
  it('shows one hub nothing of another', async () => {
    const one = new RemoteStore();
    const other = new RemoteStore();
    await one.putBot(bot('finance', 'a'));
    await save(one, message());
    expect(await other.listBots()).toEqual([]);
    expect(await other.listInbox('finance', { limit: 10 })).toEqual([]);
    expect(await other.readLog()).toEqual([]);
  });
});
