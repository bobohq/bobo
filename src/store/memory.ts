// The in-memory adapter: for tests and for a local run. Everything is lost
// when the process stops.

import type { BotId } from '../policy';
import { nextEntry } from './log';
import type {
  BotRecord,
  InboxPage,
  InboxSide,
  KvEntry,
  KvPage,
  LogEntry,
  LogEvent,
  LogPage,
  SaveResult,
  SentAs,
  SettleResult,
  Store,
  StoredMessage,
  Unanswered,
  WaitingLimit,
} from './types';

/** Whether a message waits for the owner at `at`. Times are ISO 8601 as the hub writes them, so they compare as text. */
const waitsAt = (message: StoredMessage, at: string): boolean =>
  message.state === 'pending' && message.held !== undefined && message.held.expires_at > at;

export class MemoryStore implements Store {
  readonly #bots = new Map<BotId, BotRecord>();
  /** In arrival order. */
  readonly #messages: StoredMessage[] = [];
  readonly #log: LogEntry[] = [];
  readonly #kv = new Map<string, { value: string; expiresAt: number | undefined }>();
  #writes: Promise<unknown> = Promise.resolve();

  /**
   * Runs log writes one at a time. Hashing is async, so without this two
   * appends could both chain onto the same entry.
   */
  #inTurn<T>(write: () => Promise<T>): Promise<T> {
    const result = this.#writes.then(write);
    this.#writes = result.catch(() => undefined);
    return result;
  }

  async #append(event: LogEvent): Promise<LogEntry> {
    const entry = await nextEntry(this.#log.at(-1), structuredClone(event));
    this.#log.push(entry);
    return structuredClone(entry);
  }

  putBot(bot: BotRecord): Promise<void> {
    for (const other of this.#bots.values()) {
      if (other.id !== bot.id && other.key_hash === bot.key_hash) {
        return Promise.reject(new Error('putBot: another bot already has this key'));
      }
    }
    this.#bots.set(bot.id, structuredClone(bot));
    return Promise.resolve();
  }

  getBot(id: BotId): Promise<BotRecord | undefined> {
    return Promise.resolve(structuredClone(this.#bots.get(id)));
  }

  listBots(): Promise<BotRecord[]> {
    return Promise.resolve(structuredClone([...this.#bots.values()]));
  }

  saveMessage(message: StoredMessage, event: LogEvent, most?: WaitingLimit): Promise<SaveResult> {
    return this.#inTurn(async (): Promise<SaveResult> => {
      if (this.#messages.some((stored) => stored.id === message.id)) {
        throw new Error('saveMessage: a message with this id is already stored');
      }
      const answers = message.in_reply_to;
      if (answers !== undefined && this.#messages.some((m) => m.in_reply_to === answers)) {
        return { saved: false, why: 'already_replied' };
      }
      if (most !== undefined && message.state === 'pending') {
        const waiting = this.#messages.filter(
          (m) =>
            m.from === message.from &&
            waitsAt(m, message.sent_at) &&
            (m.kind === 'message' || (message.kind === 'reply' && m.to === message.to)),
        );
        if (waiting.length >= most.waiting) return { saved: false, why: 'too_many_waiting' };
      }
      // The entry first: if it cannot be written, the message is not stored.
      const entry = await this.#append(event);
      this.#messages.push(structuredClone(message));
      return { saved: true, entry };
    });
  }

  getMessage(id: string): Promise<StoredMessage | undefined> {
    return Promise.resolve(structuredClone(this.#messages.find((message) => message.id === id)));
  }

  findReply(messageId: string): Promise<StoredMessage | undefined> {
    return Promise.resolve(
      structuredClone(this.#messages.find((message) => message.in_reply_to === messageId)),
    );
  }

  listInbox(bot: BotId, page: InboxPage): Promise<StoredMessage[]> {
    const inbox = this.#inbox(bot);
    const limit = Number.isNaN(page.limit) ? 0 : Math.min(Math.max(0, Math.floor(page.limit)), inbox.length);
    const cursor = inbox.findIndex((m) => m.id === page.after);
    // From the first message on, from the one after the cursor on, or the newest ones.
    const start = page.after === null ? 0 : cursor === -1 ? inbox.length - limit : cursor + 1;
    return Promise.resolve(structuredClone(inbox.slice(start, start + limit)));
  }

  countInbox(bot: BotId, side: InboxSide): Promise<number> {
    const inbox = this.#inbox(bot);
    const at = inbox.findIndex((m) => m.id === ('before' in side ? side.before : side.after));
    if (at === -1) return Promise.resolve(0);
    return Promise.resolve('before' in side ? at : inbox.length - at - 1);
  }

  async listUnanswered(bot: BotId, among: number, than?: string): Promise<Unanswered[]> {
    const answered = new Set(this.#messages.map((m) => m.in_reply_to));
    const place = this.#messages.findIndex((m) => m.id === than);
    const later = new Set(place === -1 ? [] : this.#messages.slice(place + 1).map((m) => m.id));
    return (await this.listInbox(bot, { limit: among }))
      .filter((m) => m.kind === 'message' && !answered.has(m.id))
      .map(({ id, from, sent_at }) => ({ id, from, sent_at, ...(later.has(id) ? { later: true as const } : {}) }));
  }

  findSent(same: SentAs, since: string): Promise<StoredMessage[]> {
    const found = this.#messages.filter(
      (m) =>
        m.kind === 'message' &&
        m.from === same.from &&
        m.to === same.to &&
        m.topic === same.topic &&
        m.text === same.text &&
        m.sent_at >= since &&
        (m.state === 'delivered' || m.state === 'pending'),
    );
    return Promise.resolve(structuredClone(found.reverse()));
  }

  heardBack(messageId: string): Promise<boolean> {
    const place = this.#messages.findIndex((m) => m.id === messageId);
    const first = this.#messages[place];
    return Promise.resolve(
      first !== undefined &&
        this.#messages
          .slice(place + 1)
          .some((m) => m.state === 'delivered' && m.from === first.to && m.to === first.from && m.topic === first.topic),
    );
  }

  #inbox(bot: BotId): StoredMessage[] {
    return this.#messages.filter((m) => m.to === bot && m.state === 'delivered');
  }

  listPending(): Promise<StoredMessage[]> {
    return Promise.resolve(structuredClone(this.#messages.filter((m) => m.state === 'pending')));
  }

  countWaiting(at: string): Promise<number> {
    return Promise.resolve(this.#messages.filter((m) => waitsAt(m, at)).length);
  }

  settleMessage(
    id: string,
    state: 'delivered' | 'denied' | 'expired',
    event: LogEvent,
  ): Promise<SettleResult> {
    // In turn with every other write, so of two calls for one message the
    // second finds it settled.
    return this.#inTurn(async (): Promise<SettleResult> => {
      const index = this.#messages.findIndex((message) => message.id === id);
      const pending = this.#messages[index];
      if (pending?.state !== 'pending') return { settled: false };
      // The entry first: if it cannot be written, the message stays pending.
      const entry = await this.#append(event);
      const settled: StoredMessage =
        state === 'delivered' ? { ...pending, state } : { ...pending, state, text: '' };
      this.#messages.splice(index, 1);
      // A delivered message arrives now: it goes to the end of the inbox, so
      // a bot that already read past its old place still finds it.
      if (state === 'delivered') this.#messages.push(settled);
      else this.#messages.splice(index, 0, settled);
      return { settled: true, entry, message: structuredClone(settled) };
    });
  }

  appendLog(event: LogEvent): Promise<LogEntry> {
    return this.#inTurn(() => this.#append(event));
  }

  readLog(): Promise<LogEntry[]> {
    return Promise.resolve(structuredClone(this.#log));
  }

  readLogBackward(page: LogPage): Promise<LogEntry[]> {
    const limit = Number.isNaN(page.limit) ? 0 : Math.max(0, Math.floor(page.limit));
    // Entry n is at index n - 1, so the entries below `before` end at index before - 1.
    const end =
      page.before === undefined
        ? this.#log.length
        : Number.isNaN(page.before)
          ? 0
          : Math.min(Math.max(0, Math.ceil(page.before) - 1), this.#log.length);
    const start = Math.max(0, end - Math.min(limit, end));
    return Promise.resolve(structuredClone(this.#log.slice(start, end).reverse()));
  }

  /** The record under `key` if it has not expired. An expired one is removed. */
  #live(key: string, now: number): string | undefined {
    const record = this.#kv.get(key);
    if (record === undefined) return undefined;
    if (record.expiresAt !== undefined && record.expiresAt <= now) {
      this.#kv.delete(key);
      return undefined;
    }
    return record.value;
  }

  kvGet(key: string, now: number): Promise<string | undefined> {
    return Promise.resolve(this.#live(key, now));
  }

  kvPut(key: string, value: string, expiresAt?: number): Promise<void> {
    this.#kv.set(key, { value, expiresAt });
    return Promise.resolve();
  }

  kvTake(key: string, now: number): Promise<string | undefined> {
    const value = this.#live(key, now);
    this.#kv.delete(key);
    return Promise.resolve(value);
  }

  kvDelete(key: string): Promise<void> {
    this.#kv.delete(key);
    return Promise.resolve();
  }

  kvList(prefix: string, now: number, page: KvPage): Promise<KvEntry[]> {
    const keys = [...this.#kv.keys()]
      .filter((key) => key.startsWith(prefix) && (page.after === undefined || key > page.after))
      .sort();
    const entries: KvEntry[] = [];
    for (const key of keys) {
      if (entries.length >= page.limit) break;
      const value = this.#live(key, now);
      if (value !== undefined) entries.push({ key, value });
    }
    return Promise.resolve(entries);
  }
}
