// Doorbells: when a message is delivered to a bot, the hub calls that bot's
// webhook, so a bot that only runs when something starts it can come and
// read its inbox.
//
// A ring says only that there is mail. It carries no message text, no sender
// and no topic: the bot still reads its inbox through the MCP endpoint, with
// its own credential and under the owner's rules. So a ring can tell nobody
// anything, and a forged ring can only make a bot look at its inbox.
//
// Each ring is a POST with a JSON body. It carries the doorbell's key twice:
// as a bearer token, which is what webhook triggers of hosted assistants ask
// for, and as the secret of a Standard Webhooks signature (`webhook-id`,
// `webhook-timestamp`, `webhook-signature`), which receivers that check
// signatures can verify.
//
// Ringing never holds up or changes a delivery. A ring that fails is not
// tried again. Rings to one bot are at least `QUIET_MS` apart: a ring asked
// for sooner is sent once at the end of that time.
//
// A bot that asked is often still there, in `wait_for_reply`, when the answer
// comes. A ring would start it a second time, for an answer it has. So the ring
// for a reply is held back `REPLY_RING_MS`, and dropped if a wait gave the
// reply to the bot by then.

import type { BotId } from '../policy';
import type { StoredMessage } from '../store';
import { isBotId } from './names';

export interface Doorbell {
  /** Where the ring goes. https, to a public address. */
  url: string;
  /** Sent as the bearer token and used as the signing secret. */
  key: string;
}

/** Longer than any key a webhook receiver issues. */
export const MAX_KEY_LENGTH = 4096;
export const MAX_URL_LENGTH = 2048;
/** A ring that takes longer than this is given up. */
export const RING_TIMEOUT_MS = 5000;
/** Rings to one bot are at least this far apart. */
export const QUIET_MS = 5000;
/** The ring for a reply waits this long. A wait looks for the reply more often than that: see `POLL_MS` in waiting.ts. */
export const REPLY_RING_MS = 2000;

/**
 * What a ring says, besides the bot and the time. Fixed text of the hub's,
 * never a bot's. For a hosted bot this is often its whole prompt. A bot told
 * only to read its inbox reads the question and answers in its own window, so
 * the hint says where an answer has to go. A ring starts a new conversation, so
 * the bot does not know what it has just asked its owner: without a word on it,
 * some bots said yes in the owner's name.
 */
export const RING_HINT =
  'You have a new message in bobo. Read it with the "inbox" tool on your bobo connector. If only your owner can know or decide what it asks, ask your owner, and do not answer for them. ' +
  'If it asks you something else, answer with the "reply" tool: what you write here does not reach the bot that asked.';

/** IPv4 ranges that are not public: [first octets, prefix length]. */
const PRIVATE_V4: readonly [number, number, number][] = [
  [0, 0, 8], // this network
  [10, 0, 8], // private
  [100, 64, 10], // carrier-grade NAT
  [127, 0, 8], // loopback
  [169, 254, 16], // link-local, including cloud metadata addresses
  [172, 16, 12], // private
  [192, 0, 24], // IETF protocol assignments
  [192, 168, 16], // private
  [198, 18, 15], // benchmarking
  [224, 0, 3], // multicast, reserved and broadcast
];

const v4Number = (host: string): number | undefined => {
  const parts = host.split('.');
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part))) return undefined;
  const octets = parts.map(Number);
  if (octets.some((octet) => octet > 255)) return undefined;
  return octets.reduce((total, octet) => total * 256 + octet, 0);
};

const isPrivateV4 = (address: number): boolean =>
  PRIVATE_V4.some(([a, b, bits]) => {
    const size = 2 ** (32 - bits);
    const start = (a * 256 + b) * 65536;
    return Math.floor(address / size) === Math.floor(start / size);
  });

/** The eight 16-bit groups of an IPv6 literal as the URL parser writes it, or `undefined`. */
const v6Groups = (host: string): number[] | undefined => {
  const halves = host.split('::');
  if (halves.length > 2) return undefined;
  const read = (half: string | undefined): number[] | undefined => {
    if (half === undefined || half === '') return [];
    const groups = half.split(':');
    if (!groups.every((group) => /^[0-9a-f]{1,4}$/.test(group))) return undefined;
    return groups.map((group) => parseInt(group, 16));
  };
  const head = read(halves[0]);
  const tail = read(halves[1]);
  if (head === undefined || tail === undefined) return undefined;
  if (halves.length === 1) return head.length === 8 ? head : undefined;
  const missing = 8 - head.length - tail.length;
  return missing < 1 ? undefined : [...head, ...Array<number>(missing).fill(0), ...tail];
};

/** The IPv4 address that two groups carry. */
const v4Of = (high: number | undefined, low: number | undefined): number => (high ?? 0) * 65536 + (low ?? 0);

/**
 * Whether an IPv6 literal, without its brackets, is not a public address.
 * An address that carries an IPv4 address inside it is judged by that IPv4
 * address: mapped and translated, NAT64 (64:ff9b::/96) and 6to4 (2002::/16).
 * Teredo (2001::/32) hides its address, and local-use NAT64 (64:ff9b:1::/48)
 * reaches a private network by definition, so both are refused whole.
 */
const isPrivateV6 = (host: string): boolean => {
  const groups = v6Groups(host.toLowerCase());
  if (groups === undefined) return true;
  const [first = 0, second = 0, third = 0] = groups;
  // ::/64 holds the unspecified and loopback addresses, the old
  // IPv4-compatible form, and IPv4 mapped (::ffff:a.b.c.d) or translated
  // (::ffff:0:a.b.c.d). Only the last two can name a public host.
  if (groups.slice(0, 4).every((group) => group === 0)) {
    const carriesV4 =
      (groups[4] === 0 && groups[5] === 0xffff) || (groups[4] === 0xffff && groups[5] === 0);
    return !carriesV4 || isPrivateV4(v4Of(groups[6], groups[7]));
  }
  if (first === 0x64 && second === 0xff9b) {
    if (third === 1) return true;
    return groups.slice(2, 6).some((group) => group !== 0) || isPrivateV4(v4Of(groups[6], groups[7]));
  }
  if (first === 0x2002) return isPrivateV4(v4Of(second, third));
  if (first === 0x2001 && second === 0) return true;
  // fc00::/7 unique local, fe80::/10 link-local, ff00::/8 multicast.
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00;
};

/**
 * Names that the standards keep for private networks: `.internal` (where
 * cloud metadata services live), `.local` (multicast DNS) and `.home.arpa`.
 */
const PRIVATE_SUFFIXES = ['.internal', '.local', '.home.arpa'];

/**
 * Whether a URL may receive rings: https, no user name or password, and a
 * host that is not this machine or a private network, by name or by address.
 * A name is not looked up, so a public name that leads to a private address
 * is not caught here. Rings never follow a redirect.
 */
export function isDoorbellUrl(value: string): boolean {
  if (value.length > MAX_URL_LENGTH) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host === '' || host === 'localhost' || host.endsWith('.localhost')) return false;
  if (PRIVATE_SUFFIXES.some((suffix) => host === suffix.slice(1) || host.endsWith(suffix))) return false;
  if (host.startsWith('[')) return !isPrivateV6(host.slice(1, -1));
  const v4 = v4Number(host);
  if (v4 !== undefined) return !isPrivateV4(v4);
  // A name with no dot reaches only a local network.
  return host.includes('.');
}

/**
 * Reads doorbells from JSON: `{ "<bot id>": { "url": "...", "key": "..." } }`.
 * An entry that is not well formed is left out, and text that is not JSON
 * gives none: a missing doorbell only means no ring.
 */
export function parseDoorbells(text: string | undefined): Map<BotId, Doorbell> {
  const doorbells = new Map<BotId, Doorbell>();
  if (text === undefined || text.trim() === '') return doorbells;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return doorbells;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return doorbells;
  for (const [bot, entry] of Object.entries(parsed)) {
    if (!isBotId(bot) || typeof entry !== 'object' || entry === null) continue;
    const { url, key } = entry as Record<string, unknown>;
    if (typeof url !== 'string' || !isDoorbellUrl(url)) continue;
    if (typeof key !== 'string' || key.length === 0 || key.length > MAX_KEY_LENGTH) continue;
    doorbells.set(bot, { url, key });
  }
  return doorbells;
}

const base64 = (bytes: ArrayBuffer): string => {
  let binary = '';
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary);
};

/** The Standard Webhooks signature of one ring. */
async function sign(key: string, id: string, timestamp: string, body: string): Promise<string> {
  const secret = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'HMAC',
    secret,
    new TextEncoder().encode(`${id}.${timestamp}.${body}`),
  );
  return `v1,${base64(signature)}`;
}

export interface RingerDeps {
  /** Doorbells set with `DOORBELLS`. A bot named here rings here, whatever else is kept. */
  doorbells: ReadonlyMap<BotId, Doorbell>;
  /** Doorbells the owner set on the setup page, opened when a ring is due. See doorbell-keep.ts. */
  kept?: (bot: BotId) => Promise<Doorbell | undefined>;
  now: () => Date;
  /** What the owner calls a bot, if it has a name. It rings beside the id. */
  nameOf?: (bot: BotId) => Promise<string | undefined>;
  /** Only tests pass one. */
  fetch?: typeof fetch;
  /** Waits this many milliseconds. Only tests pass one. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Keeps the runtime alive for work that ends after the response, as a
   * Worker's `waitUntil` does. Without one, a ring simply runs on its own.
   */
  waitUntil?: (work: Promise<unknown>) => void;
}

/** Rings a bot's doorbell. Returns at once; the ring runs on its own. */
export type Ring = (bot: BotId) => void;

const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Lets work run on past the response, and keeps its failure to itself. */
const keeperOf =
  (waitUntil: RingerDeps['waitUntil']) =>
  (work: Promise<unknown>): void => {
    const quiet = work.catch(() => undefined);
    if (waitUntil === undefined) void quiet;
    else waitUntil(quiet);
  };

export function doorbellRinger(deps: RingerDeps): Ring {
  const send = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? pause;
  const last = new Map<BotId, number>();
  const queued = new Set<BotId>();

  const ringNow = async (bot: BotId): Promise<void> => {
    let doorbell = deps.doorbells.get(bot);
    if (doorbell === undefined) {
      try {
        doorbell = await deps.kept?.(bot);
      } catch {
        return;
      }
    }
    if (doorbell === undefined) return;
    const at = deps.now();
    last.set(bot, at.getTime());
    // A ring without the name is as good: nothing about names may stop one.
    const name = await deps.nameOf?.(bot).catch(() => undefined);
    const id = `ring_${crypto.randomUUID()}`;
    const timestamp = String(Math.floor(at.getTime() / 1000));
    const body = JSON.stringify({
      type: 'message.received',
      bot,
      ...(name === undefined ? {} : { name }),
      at: at.toISOString(),
      hint: RING_HINT,
    });
    try {
      await send(doorbell.url, {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(RING_TIMEOUT_MS),
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${doorbell.key}`,
          'webhook-id': id,
          'webhook-timestamp': timestamp,
          'webhook-signature': await sign(doorbell.key, id, timestamp, body),
        },
        body,
      });
    } catch {
      // A ring that fails is not tried again. The message is in the inbox either way.
    }
  };

  const keep = keeperOf(deps.waitUntil);

  return (bot) => {
    if (!deps.doorbells.has(bot) && deps.kept === undefined) return;
    const since = deps.now().getTime() - (last.get(bot) ?? Number.NEGATIVE_INFINITY);
    if (since >= QUIET_MS) {
      keep(ringNow(bot));
      return;
    }
    if (queued.has(bot)) return;
    queued.add(bot);
    keep(
      sleep(QUIET_MS - since).then(() => {
        queued.delete(bot);
        return ringNow(bot);
      }),
    );
  };
}

export interface DeliveryDeps extends Pick<RingerDeps, 'sleep' | 'waitUntil'> {
  ring: Ring;
  /** Whether the bot that asked was given this reply already. */
  hasReply: (id: string) => boolean;
}

/** Rings for a message at once, and for a reply only if the bot that asked did not get it from its wait. */
export function deliveryRinger({ ring, hasReply, sleep = pause, waitUntil }: DeliveryDeps) {
  const keep = keeperOf(waitUntil);
  return ({ id, kind, to }: Pick<StoredMessage, 'id' | 'kind' | 'to'>): void => {
    if (kind !== 'reply') {
      ring(to);
      return;
    }
    keep(
      sleep(REPLY_RING_MS).then(() => {
        if (!hasReply(id)) ring(to);
      }),
    );
  };
}
