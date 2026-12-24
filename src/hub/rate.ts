// Rate limits. Each limit allows `max` uses in a fixed window of time, for
// one subject: a bot, a client address, or the whole hub. The counts are kept
// in the store's key-value space, one record per limit and subject, so a
// subject never has more than one record, whatever it does.
//
// A use that finds no room is not counted and writes nothing, except the
// first one in a window, which marks the window so that the caller can log
// that one and stay quiet about the rest. A flood past the limit therefore
// costs one read per limit and request, and fills nothing.

import { sha256Hex, type Store } from '../store';
import { oneAtATime } from './cap';

export interface Limit {
  /** Names the limit in its records and in what the owner reads. Lowercase letters and "-". */
  name: string;
  max: number;
  windowMs: number;
}

export interface Use {
  limit: Limit;
  /** Who is counted: a bot id, a hashed address, or "hub". */
  subject: string;
}

export type Taken =
  | { ok: true }
  | {
      ok: false;
      /** The limit that had no room. Of more than one, the one whose window ends last. */
      limit: Limit;
      /** Milliseconds since the epoch: when its window ends, so when no limit is full any more. */
      retryAt: number;
      /** Whether this is the first use refused in that window. */
      first: boolean;
    };

const PREFIX = 'rate:';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/** How often one bot may send messages and replies, counting every try. */
export const BOT_PER_MINUTE: Limit = { name: 'bot-minute', max: 30, windowMs: MINUTE_MS };
export const BOT_PER_HOUR: Limit = { name: 'bot-hour', max: 300, windowMs: HOUR_MS };

/**
 * How often anyone may ask for something before signing in: a passkey
 * prompt, an app registration, the start of a connection. Each makes the hub
 * keep a record or fetch an address, so each is counted for the address it
 * came from and for the hub as a whole.
 */
export const OPEN_PER_ADDRESS: Limit = { name: 'open-address', max: 20, windowMs: 10 * MINUTE_MS };
export const OPEN_PER_HUB: Limit = { name: 'open-hub', max: 200, windowMs: HOUR_MS };

export interface RateLimits {
  botPerMinute: Limit;
  botPerHour: Limit;
  openPerAddress: Limit;
  openPerHub: Limit;
}

export const DEFAULT_RATE_LIMITS: RateLimits = {
  botPerMinute: BOT_PER_MINUTE,
  botPerHour: BOT_PER_HOUR,
  openPerAddress: OPEN_PER_ADDRESS,
  openPerHub: OPEN_PER_HUB,
};

interface Count {
  window: number;
  count: number;
  refused: boolean;
}

const keyOf = (use: Use): string => `${PREFIX}${use.limit.name}:${use.subject}`;

/** A record that cannot be read counts as full, so that a broken record never makes room. */
function readCount(value: string | undefined, window: number, max: number): Count {
  if (value === undefined) return { window, count: 0, refused: false };
  const [w, c, r] = value.split(':');
  const kept = { window: Number(w), count: Number(c), refused: r === '1' };
  if (!Number.isSafeInteger(kept.window) || !Number.isSafeInteger(kept.count) || kept.count < 0) {
    return { window, count: max, refused: true };
  }
  return kept.window === window ? kept : { window, count: 0, refused: false };
}

const writeCount = (count: Count): string =>
  `${String(count.window)}:${String(count.count)}:${count.refused ? '1' : '0'}`;

/**
 * Counts one use against every limit in `uses`, or against none: if any of
 * them has no room, nothing is counted, and of the full ones the one that
 * ends last is returned: waiting for an earlier one would not make room.
 * Uses are checked one at a time per store, so two that arrive together
 * cannot both take the last place.
 */
export function take(store: Store, now: number, uses: readonly Use[]): Promise<Taken> {
  return oneAtATime(store, async () => {
    const counts: { use: Use; count: Count; until: number }[] = [];
    let full: (typeof counts)[number] | undefined;
    for (const use of uses) {
      const { windowMs, max } = use.limit;
      const window = Math.floor(now / windowMs);
      const until = (window + 1) * windowMs;
      const count = readCount(await store.kvGet(keyOf(use), now), window, max);
      if (count.count < max) counts.push({ use, count, until });
      else if (full === undefined || until > full.until) full = { use, count, until };
    }
    if (full !== undefined) {
      const { use, count, until } = full;
      const first = !count.refused;
      if (first) await store.kvPut(keyOf(use), writeCount({ ...count, refused: true }), until);
      return { ok: false, limit: use.limit, retryAt: until, first };
    }
    for (const { use, count, until } of counts) {
      await store.kvPut(keyOf(use), writeCount({ ...count, count: count.count + 1 }), until);
    }
    return { ok: true };
  });
}

/** The subject for a client address. The address itself is not kept, only its hash. */
export async function addressSubject(address: string | undefined): Promise<string | undefined> {
  if (address === undefined || address === '') return undefined;
  return (await sha256Hex(`address:${address}`)).slice(0, 32);
}

/**
 * Counts one request made before signing in, for its address, if it has
 * one, and for the hub. A request with no known address counts for the hub
 * alone.
 */
export async function takeOpen(
  store: Store,
  limits: RateLimits,
  now: number,
  address: string | undefined,
): Promise<Taken> {
  const subject = await addressSubject(address);
  const uses: Use[] = [{ limit: limits.openPerHub, subject: 'hub' }];
  if (subject !== undefined) uses.unshift({ limit: limits.openPerAddress, subject });
  return take(store, now, uses);
}

/** A refusal for a request made before signing in, with when to try again. */
export function tooMany(taken: Extract<Taken, { ok: false }>, now: number, body: unknown): Response {
  const seconds = Math.max(1, Math.ceil((taken.retryAt - now) / 1000));
  return new Response(JSON.stringify(body), {
    status: 429,
    headers: {
      'cache-control': 'no-store',
      'content-type': 'application/json',
      'retry-after': String(seconds),
      'x-content-type-options': 'nosniff',
    },
  });
}
