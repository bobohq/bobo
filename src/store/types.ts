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

/** What is kept with a message the pipeline held, so that the owner can answer it later. */
export interface HeldInfo {
  /** Why it was held. Names rules, bots and detectors; never message text. */
  reasons: LogReason[];
  /** ISO 8601, set by the hub. From this moment on the message can no longer be allowed. */
  expires_at: string;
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
  /**
   * `delivered` shows in the receiver's inbox. `pending` is held for the owner
   * and shows nowhere. `denied` and `expired` are how a held message ends when
   * it is not allowed: it shows nowhere, and its text is no longer kept.
   */
  state: 'delivered' | 'pending' | 'denied' | 'expired';
  /** ISO 8601, set by the hub. */
  sent_at: string;
  /** The sender's `reads_untrusted` fact when the message was decided. */
  sender_reads_untrusted: boolean;
  /** For a reply: the id of the message it answers. */
  in_reply_to?: string;
  /** For a message the pipeline held. It stays after the owner's answer. */
  held?: HeldInfo;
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
  /** The stored message, when the outcome is `allow` or `ask`. With the reason `duplicate`, the earlier one. */
  message_id?: string;
  in_reply_to?: string;
}

/**
 * How a held message ended: the owner allowed it, the owner denied it, or its
 * time ran out. It has the fields of a decision, so every entry of the log
 * reads the same way, and it carries no message text either.
 */
export interface ApprovalEvent {
  type: 'approval';
  /** ISO 8601, set by the hub: when the answer was taken, or when the hub saw that the time was up. */
  at: string;
  kind: 'message' | 'reply';
  from: BotId;
  to: BotId;
  topic: Topic;
  /** `allow`: delivered. `block`: never delivered. */
  outcome: 'allow' | 'block';
  /** One of `owner_allowed`, `owner_denied` and `expired`. */
  reasons: LogReason[];
  /** The held message. Its decision entry carries the same id. */
  message_id: string;
  in_reply_to?: string;
}

/**
 * The owner connected an app as one of their bots. From then on the app's
 * tokens stand for that bot, so the log says which app, by what it called
 * itself and where it sends the owner back to.
 */
export interface ConnectionEvent {
  type: 'connection';
  /** ISO 8601, set by the hub. */
  at: string;
  /** The bot the app now is. */
  bot: BotId;
  /** The app's name, as the connect page showed it. The app's own words unless `client_domain` is set. */
  client: string;
  /** The domain that published the app's details, when the library checked it. */
  client_domain: string | null;
  /** Where the owner was sent back to. */
  redirect_host: string;
}

/**
 * The owner set, replaced or removed a bot's doorbell on the setup page. The
 * log names the bot and what changed, never the address or the key.
 */
export interface DoorbellEvent {
  type: 'doorbell';
  /** ISO 8601, set by the hub. */
  at: string;
  bot: BotId;
  change: 'set' | 'replaced' | 'removed';
}

/** What the log records. More event types join this union as the hub grows. */
export type LogEvent = DecisionEvent | ApprovalEvent | ConnectionEvent | DoorbellEvent;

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
  /**
   * The message being answered already has a reply, or the sender already has
   * as many messages waiting as it may. Nothing was stored or logged.
   */
  | { saved: false; why: 'already_replied' | 'too_many_waiting' };

/**
 * How many held messages of one sender may wait for the owner at a time. A
 * message counts with the sender's other messages. A reply counts with those
 * messages and with the sender's replies to the same bot, never with its replies
 * to others: who asks a lot uses up the places for answers to itself only.
 */
export interface WaitingLimit {
  waiting: number;
}

export type SettleResult =
  | { settled: true; entry: LogEntry; /** The message as it is kept now. */ message: StoredMessage }
  /** The message is not pending: unknown, delivered, or settled before. Nothing was changed or logged. */
  | { settled: false };

export interface InboxPage {
  /**
   * Return messages that arrived after the one with this id, or, for `null`,
   * from the first one on. Absent, or an id that is not in this inbox: the
   * newest messages.
   */
  after?: string | null;
  /** At most this many messages. */
  limit: number;
}

/** What makes two messages the same: who wrote what to whom, on which topic. The text is the stored one. */
export type SentAs = Pick<StoredMessage, 'from' | 'to' | 'topic' | 'text'>;

/** A message a bot has stored no reply to. */
export interface Unanswered {
  id: string;
  from: BotId;
  sent_at: string;
  later?: true;
}

/** One side of a message in an inbox: what arrived before it, or after it. */
export type InboxSide = { before: string } | { after: string };

/** One record of the hub's own key-value space. */
export interface KvEntry {
  key: string;
  value: string;
}

/** A page of the log read from its end. */
export interface LogPage {
  /** Only entries whose `seq` is below this one. Absent: from the newest entry. */
  before?: number;
  /** At most this many entries. */
  limit: number;
}

export interface KvPage {
  /** At most this many records. */
  limit: number;
  /** Only records whose key comes after this one. */
  after?: string;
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
   *
   * With `most`, a pending message is refused while that many of its sender's
   * still wait: see `WaitingLimit` for which count. They are counted in the same step that stores the message, so
   * messages that arrive together cannot pass the limit. One waits while it is
   * pending and its time was not up when the new one was sent.
   */
  saveMessage(message: StoredMessage, event: LogEvent, most?: WaitingLimit): Promise<SaveResult>;
  getMessage(id: string): Promise<StoredMessage | undefined>;
  /** The reply to the message with this id, in whatever state it is, if one was stored. */
  findReply(messageId: string): Promise<StoredMessage | undefined>;
  /**
   * A page of the delivered messages addressed to `bot`, always in the order
   * they arrived. Never another bot's, never a pending one.
   */
  listInbox(bot: BotId, page: InboxPage): Promise<StoredMessage[]>;
  /** How many messages of `bot`'s inbox lie on one side of one of them. 0 for an id that is not in it. */
  countInbox(bot: BotId, side: InboxSide): Promise<number>;
  /**
   * Of the newest `among` messages in `bot`'s inbox, those it has stored no
   * reply to, in the order they arrived. A reply cannot be answered, so none is
   * listed. It leaves out the text, because it is asked for again and again.
   * `later` marks those that arrived after the message with the id `than`,
   * whoever's inbox that one is in. One the owner allows arrives then.
   */
  listUnanswered(bot: BotId, among: number, than?: string): Promise<Unanswered[]>;
  /**
   * The messages, not replies, that are the same as this one, were sent at
   * `since` (ISO 8601) or later, and are delivered or pending. Newest first.
   */
  findSent(same: SentAs, since: string): Promise<StoredMessage[]>;
  /**
   * Whether the receiver of the message with this id has written back: a message
   * or a reply from it to the sender, on the same topic, was delivered and
   * arrived after this one. One that is held, denied or expired never counts.
   */
  heardBack(messageId: string): Promise<boolean>;
  /** Every pending message, oldest first. */
  listPending(): Promise<StoredMessage[]>;
  /** How many pending messages still wait at `at` (ISO 8601): those whose time is not up. */
  countWaiting(at: string): Promise<number>;
  /**
   * Ends the wait of a pending message and appends the log entry that says
   * how, both or neither. Only a pending message can be settled, so a message
   * is settled at most once, however many calls arrive together.
   *
   * `delivered`: the message joins the receiver's inbox as its newest, with
   * the text it was held with. `denied` and `expired`: it never shows in an
   * inbox, and its text is replaced by the empty text.
   */
  settleMessage(
    id: string,
    state: 'delivered' | 'denied' | 'expired',
    event: LogEvent,
  ): Promise<SettleResult>;

  /**
   * A small key-value space for the hub's own records: the owner's passkeys,
   * one-time links, sign-in challenges and sessions. A key is text the hub
   * chose; a value is text the hub wrote. A record whose `expiresAt`, in
   * milliseconds, is at or before `now` is as if it were not there.
   */
  kvGet(key: string, now: number): Promise<string | undefined>;
  /** Writes a record, or replaces the one with the same key. Without `expiresAt` it never expires. */
  kvPut(key: string, value: string, expiresAt?: number): Promise<void>;
  /**
   * Returns a record and removes it, in one step: of calls for one key that
   * arrive together, one gets the value and the others get nothing.
   */
  kvTake(key: string, now: number): Promise<string | undefined>;
  kvDelete(key: string): Promise<void>;
  /** The records whose key starts with `prefix`, in key order. */
  kvList(prefix: string, now: number, page: KvPage): Promise<KvEntry[]>;

  /** Appends an entry for something that stores no message, such as a block. */
  appendLog(event: LogEvent): Promise<LogEntry>;
  /** The whole log, oldest first. Check it with `verifyLog`. */
  readLog(): Promise<LogEntry[]>;
  /**
   * Part of the log, newest first, so that a reader who needs only the last
   * day does not read every entry ever written. Page on with the lowest `seq`
   * it returned as the next `before`. Empty once the first entry is passed.
   */
  readLogBackward(page: LogPage): Promise<LogEntry[]>;
}
