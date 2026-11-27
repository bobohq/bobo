// The one storage interface. Every adapter (in memory, SQLite in a Durable
// Object, and Node SQLite later) implements exactly this, and the hub talks to
// nothing else. All methods are async so that an adapter may sit behind a
// network hop.

import type { BotId, Outcome, RiskFacts, Topic } from '../policy';

/** A registered bot. The key itself is never stored, only its hash. */
export interface BotRecord {
  id: BotId;
  /** SHA-256 of the bot's key, as 64 lowercase hex characters. */
  key_hash: string;
  facts: RiskFacts;
}

/** A message or reply that passed the pipeline with `allow` or `ask`. Blocked text is never stored. */
export interface StoredMessage {
  /** Set by the hub. Never chosen by a bot. */
  id: string;
  kind: 'message' | 'reply';
  /** The sender, from its credential. */
  from: BotId;
  to: BotId;
  topic: Topic;
  /**
   * The text as the decision left it, after redaction. A bot wrote it, so it
   * is untrusted wherever it is shown.
   */
  text: string;
  /** `delivered` shows in the receiver's inbox. `pending` is held for the owner and does not. */
  state: 'delivered' | 'pending';
  /** ISO 8601, set by the hub. */
  sent_at: string;
  /** The sender's `reads_untrusted` fact when the message was decided. */
  sender_reads_untrusted: boolean;
  /** For a reply: the id of the message it answers. */
  in_reply_to?: string;
}

/** Why a decision came out as it did. Names rules, bots and detectors; never message text. */
export interface LogReason {
  code: string;
  [detail: string]: string | number | boolean | null;
}

/** One decision of the pipeline. It carries no message text. */
export interface DecisionEvent {
  type: 'decision';
  /** ISO 8601, set by the hub. */
  at: string;
  kind: 'message' | 'reply';
  from: BotId;
  /** `null` when the request named no usable receiver. */
  to: BotId | null;
  /** `null` when the request named no usable topic. */
  topic: Topic | null;
  outcome: Outcome;
  reasons: LogReason[];
  /** The stored message, when the outcome is `allow` or `ask`. */
  message_id?: string;
  in_reply_to?: string;
}

/** What the log records. More event types join this union as the hub grows. */
export type LogEvent = DecisionEvent;

/** One link of the hash chain. See log.ts. */
export interface LogEntry {
  /** Position in the log, counting from 1. */
  seq: number;
  /** The hash of the entry before this one. The first entry carries `GENESIS_HASH`. */
  prev: string;
  /** SHA-256 over `seq`, `prev` and `event`. */
  hash: string;
  event: LogEvent;
}

export type SaveResult =
  | { saved: true; entry: LogEntry }
  /** The message being answered already has a reply. Nothing was stored or logged. */
  | { saved: false; why: 'already_replied' };

export interface InboxPage {
  /** Return messages that arrived after the one with this id. An unknown id starts from the oldest. */
  after?: string;
  /** At most this many messages. */
  limit: number;
}

export interface Store {
  /** Adds a bot, or replaces the bot with the same id. Refuses a key hash that another bot already has. */
  putBot(bot: BotRecord): Promise<void>;
  getBot(id: BotId): Promise<BotRecord | undefined>;
  listBots(): Promise<BotRecord[]>;

  /**
   * Stores a message and appends its log entry, both or neither: a message is
   * never stored without the entry that records its decision. A message has at
   * most one stored reply; a second one is refused.
   */
  saveMessage(message: StoredMessage, event: LogEvent): Promise<SaveResult>;
  getMessage(id: string): Promise<StoredMessage | undefined>;
  /** The delivered messages addressed to `bot`, oldest first. Never another bot's, never a pending one. */
  listInbox(bot: BotId, page: InboxPage): Promise<StoredMessage[]>;

  /** Appends an entry for something that stores no message, such as a block. */
  appendLog(event: LogEvent): Promise<LogEntry>;
  /** The whole log, oldest first. Check it with `verifyLog`. */
  readLog(): Promise<LogEntry[]>;
}
