// store: persistence behind one interface (types.ts). The in-memory adapter
// exists; the Durable Object SQLite and Node SQLite adapters come later,
// behind the same interface.

export { canonicalJson, GENESIS_HASH, nextEntry, sha256Hex, verifyLog } from './log';
export type { LogCheck } from './log';
export { MemoryStore } from './memory';
export type {
  BotRecord,
  DecisionEvent,
  InboxPage,
  LogEntry,
  LogEvent,
  LogReason,
  SaveResult,
  Store,
  StoredMessage,
} from './types';
