// The hash-chained log. Each entry carries the hash of the entry before it,
// so changing, removing, adding or reordering any entry breaks every hash
// after it. verifyLog() recomputes the chain and reports the first break.

import type { LogEntry, LogEvent } from './types';

/** The `prev` of the first entry. */
export const GENESIS_HASH = '0'.repeat(64);

/** SHA-256 of a string's UTF-8 bytes, as 64 lowercase hex characters. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * JSON with object keys in sorted order, so the same value always gives the
 * same string, however it was built or stored in between. Throws on anything
 * JSON cannot carry exactly, rather than hash something ambiguous.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('canonicalJson: number is not finite');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const members = Object.entries(value)
      .filter(([, member]) => member !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, member]) => `${JSON.stringify(key)}:${canonicalJson(member)}`);
    return `{${members.join(',')}}`;
  }
  throw new TypeError(`canonicalJson: cannot serialize a ${typeof value}`);
}

function hashEntry(seq: number, prev: string, event: LogEvent): Promise<string> {
  return sha256Hex(canonicalJson({ seq, prev, event }));
}

/** Builds the entry that follows `last`. Pass `undefined` for the first entry. */
export async function nextEntry(last: LogEntry | undefined, event: LogEvent): Promise<LogEntry> {
  const seq = last === undefined ? 1 : last.seq + 1;
  const prev = last === undefined ? GENESIS_HASH : last.hash;
  return { seq, prev, hash: await hashEntry(seq, prev, event), event };
}

export type LogCheck =
  | {
      ok: true;
      entries: number;
      head: string;
      /**
       * Only for a page that starts after the first entry: the `seq` it starts
       * at, and the hash it hangs from, which is the `head` of the page before.
       */
      from?: number;
      anchor?: string;
    }
  | {
      ok: false;
      /** The first entry that does not fit. For `head`, the last entry. */
      seq: number;
      /**
       * - `seq`: entries are missing, added or out of order.
       * - `prev`: the entry does not point at the entry before it.
       * - `hash`: the entry's content was changed.
       * - `head`: the log does not end where it should, so its tail was cut or replaced.
       */
      problem: 'seq' | 'prev' | 'hash' | 'head';
    };

/**
 * Checks one page of the log: consecutive entries, oldest first, each
 * pointing at the one before and with the hash its content gives. The first
 * entry of the log must hang from the genesis hash. A page that starts later
 * hangs from its first entry's `prev`, which the check returns as `anchor`:
 * the page is proven to follow on from the page before only when that page's
 * `head` equals it. An empty page checks as the empty log.
 */
export async function verifyLogPage(entries: readonly LogEntry[]): Promise<LogCheck> {
  const first = entries[0];
  if (first === undefined || first.seq === 1) return verifyLog(entries);
  if (!Number.isSafeInteger(first.seq) || first.seq < 1) return { ok: false, seq: 1, problem: 'seq' };
  let prev = first.prev;
  let position = first.seq - 1;
  for (const entry of entries) {
    position += 1;
    if (entry.seq !== position) return { ok: false, seq: position, problem: 'seq' };
    if (entry.prev !== prev) return { ok: false, seq: position, problem: 'prev' };
    let hash: string;
    try {
      hash = await hashEntry(entry.seq, entry.prev, entry.event);
    } catch {
      return { ok: false, seq: position, problem: 'hash' };
    }
    if (entry.hash !== hash) return { ok: false, seq: position, problem: 'hash' };
    prev = hash;
  }
  return { ok: true, entries: entries.length, head: prev, from: first.seq, anchor: first.prev };
}

/**
 * Checks a whole log, oldest first. Any error while checking counts as a
 * failed check.
 *
 * The chain alone cannot show that entries were cut from the end. To catch
 * that, pass `expectedHead`: the hash of the last entry, noted somewhere the
 * log's writer cannot reach.
 */
export async function verifyLog(
  entries: readonly LogEntry[],
  expectedHead?: string,
): Promise<LogCheck> {
  let prev = GENESIS_HASH;
  let position = 0;
  for (const entry of entries) {
    position += 1;
    if (entry.seq !== position) return { ok: false, seq: position, problem: 'seq' };
    if (entry.prev !== prev) return { ok: false, seq: position, problem: 'prev' };
    let hash: string;
    try {
      hash = await hashEntry(entry.seq, entry.prev, entry.event);
    } catch {
      return { ok: false, seq: position, problem: 'hash' };
    }
    if (entry.hash !== hash) return { ok: false, seq: position, problem: 'hash' };
    prev = hash;
  }
  if (expectedHead !== undefined && expectedHead !== prev) {
    return { ok: false, seq: position, problem: 'head' };
  }
  return { ok: true, entries: position, head: prev };
}
