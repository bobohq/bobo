// The in-memory adapter: for tests and for a local run. Everything is lost
// when the process stops.

import type { BotId } from '../policy';
import { nextEntry } from './log';
import type {
  BotRecord,
  InboxPage,
  LogEntry,
  LogEvent,
  SaveResult,
  Store,
  StoredMessage,
} from './types';

export class MemoryStore implements Store {
  readonly #bots = new Map<BotId, BotRecord>();
  /** In arrival order. */
  readonly #messages: StoredMessage[] = [];
  readonly #log: LogEntry[] = [];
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

  saveMessage(message: StoredMessage, event: LogEvent): Promise<SaveResult> {
    return this.#inTurn(async (): Promise<SaveResult> => {
      if (this.#messages.some((stored) => stored.id === message.id)) {
        throw new Error('saveMessage: a message with this id is already stored');
      }
      const answers = message.in_reply_to;
      if (answers !== undefined && this.#messages.some((m) => m.in_reply_to === answers)) {
        return { saved: false, why: 'already_replied' };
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

  listInbox(bot: BotId, page: InboxPage): Promise<StoredMessage[]> {
    const inbox = this.#messages.filter((m) => m.to === bot && m.state === 'delivered');
    const cursor = page.after === undefined ? -1 : inbox.findIndex((m) => m.id === page.after);
    const limit = Math.max(0, Math.floor(page.limit));
    return Promise.resolve(structuredClone(inbox.slice(cursor + 1, cursor + 1 + limit)));
  }

  appendLog(event: LogEvent): Promise<LogEntry> {
    return this.#inTurn(() => this.#append(event));
  }

  readLog(): Promise<LogEntry[]> {
    return Promise.resolve(structuredClone(this.#log));
  }
}
