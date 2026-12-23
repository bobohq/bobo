// Static-key sign-in. A bot's identity is whatever its key says, and nothing
// else: no header, argument or message text can name a different bot.
//
// A key is 32 random bytes. The store keeps only its SHA-256 hash. A fast hash
// is enough here, because there is nothing to guess: the key is not a
// password, it is 256 bits from the system's random source.

import type { BotId, RiskFacts } from '../policy';
import { sha256Hex, type Store } from '../store';
import { PRODUCT_NAME } from './brand';
import { isBotId } from './names';

/**
 * A bot whose credential was checked. Only `identify` (a static key) and
 * `registeredCaller` (a bot the OAuth library vouched for) make one.
 */
export interface Caller {
  readonly id: BotId;
  readonly facts: Readonly<RiskFacts>;
}

/**
 * What a request without a key in use is told. The same words for no key, a
 * wrong one and a replaced one, so they say nothing about the key that came.
 */
export const NO_KEY_IN_USE =
  "No key in use came with this request. A bot's old key stops working when it gets a new one. " +
  'The owner can make a new key on the setup page of the hub.';

/** Longer than any key the hub issues. Anything longer is refused unhashed. */
const MAX_KEY_LENGTH = 256;

/** A new key: the product name, `_`, and 64 hex characters. Shown to the owner once, never stored. */
export function generateKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${PRODUCT_NAME}_${hex}`;
}

export function hashKey(key: string): Promise<string> {
  return sha256Hex(key);
}

/**
 * Compares two strings without stopping at the first difference. It is used
 * on key hashes only, so even if a runtime made its timing uneven, the timing
 * would describe a hash and not a key.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) {
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return difference === 0;
}

/**
 * Registers a bot, or gives an existing bot a new key, and returns the key.
 * This is the only moment the key exists outside the bot.
 */
export async function registerBot(
  store: Store,
  bot: { id: BotId; facts: RiskFacts },
  options: { shown?: boolean } = {},
): Promise<string> {
  if (!isBotId(bot.id)) throw new Error('registerBot: not a valid bot id');
  const key = generateKey();
  await store.putBot({ id: bot.id, key_hash: await hashKey(key), facts: { ...bot.facts } });
  // A key nobody is shown is no key: the hub notes it, so it can tell the
  // owner which bots have one.
  if (options.shown === false) await store.kvPut(keylessKey(bot.id), '1');
  else await store.kvDelete(keylessKey(bot.id));
  return key;
}

const keylessKey = (id: BotId) => `bot:keyless:${id}`;

/** Whether a bot has a key that someone was shown, and so may still hold. */
export async function hasKey(store: Store, id: BotId, now: number): Promise<boolean> {
  if ((await store.getBot(id)) === undefined) return false;
  return (await store.kvGet(keylessKey(id), now)) === undefined;
}

/**
 * Finds the bot a key belongs to. Returns `undefined` for a missing, empty,
 * oversized or unknown key.
 *
 * Every registered bot is compared, with no early exit, so the time taken
 * does not depend on which bot matched or whether one did.
 */
export async function identify(store: Store, key: string | undefined): Promise<Caller | undefined> {
  if (key === undefined || key === '' || key.length > MAX_KEY_LENGTH) return undefined;
  const hash = await hashKey(key);
  let caller: Caller | undefined;
  for (const bot of await store.listBots()) {
    if (constantTimeEqual(bot.key_hash, hash)) caller = { id: bot.id, facts: bot.facts };
  }
  return caller;
}

/**
 * The caller for a bot the OAuth library has already identified, from the
 * grant the owner made. The bot must still be registered: one that is gone
 * signs in as nothing.
 */
export async function registeredCaller(store: Store, id: unknown): Promise<Caller | undefined> {
  if (!isBotId(id)) return undefined;
  const bot = await store.getBot(id);
  return bot === undefined ? undefined : { id: bot.id, facts: bot.facts };
}

/** The key in an `Authorization: Bearer <key>` header, if that is what the header holds. */
export function bearerKey(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  const match = /^Bearer ([^\s]+)$/i.exec(header);
  return match?.[1];
}
