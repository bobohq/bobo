// Doorbells the owner sets from the setup page, kept in the store.
//
// A ring has to send the doorbell's key, so the hub cannot keep only a hash
// of it. It keeps it sealed instead: AES-GCM, under a key derived with HKDF
// from the approval secret (info `bobo doorbell key v1`). A dump of the
// store, a backup, or a bug that prints it shows no usable key. The sealed
// key is bound to its bot and its address, so an entry moved to another
// bot, or given another address in the store, no longer opens, and its key
// is never sent anywhere.
//
// If the approval secret changes, a kept key no longer opens: that bot's
// doorbell does not ring until the owner sets it again. Without an approval
// secret the hub keeps no doorbells; those set with `DOORBELLS` still ring.

import type { BotId } from '../policy';
import type { Store } from '../store';
import { MIN_APPROVAL_SECRET_LENGTH } from './approvals';
import type { Doorbell } from './doorbell';

/** What the derived key is for. A new format gets a new name. */
const INFO = 'bobo doorbell key v1';
const PREFIX = 'doorbell:';
/** The bots that have a kept doorbell, so one can be forgotten when the rule file drops its bot. */
const INDEX = 'doorbells';
const IV_BYTES = 12;
const MAX_SECRET_LENGTH = 1024;

/** What the store holds for one bot. */
interface Kept {
  url: string;
  /** Base64 of the AES-GCM nonce. */
  iv: string;
  /** Base64 of the sealed key, with its tag. */
  sealed: string;
}

/** A doorbell as the setup page sees it: the key itself is never shown. */
export interface KeptDoorbell {
  url: string;
  /** `false` if the key no longer opens: set under another approval secret, or changed in the store. */
  opens: boolean;
}

export interface DoorbellKeeper {
  /** The doorbell to ring, with its key; `undefined` if none is kept or its key does not open. */
  ring(bot: BotId): Promise<Doorbell | undefined>;
  /** What the page may show of a bot's doorbell; `undefined` if none is kept. */
  shown(bot: BotId): Promise<KeptDoorbell | undefined>;
  /** Keeps a doorbell, sealed, in place of any other for the bot. */
  keep(bot: BotId, doorbell: Doorbell): Promise<void>;
  /** Forgets a bot's doorbell. */
  remove(bot: BotId): Promise<void>;
}

const toBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

const fromBase64 = (text: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
};

/** What the seal is bound to: the bot and the address its key goes to. */
const boundTo = (bot: BotId, url: string) => new TextEncoder().encode(`${bot}\n${url}`);

function readKept(value: string | undefined): Kept | undefined {
  if (value === undefined) return undefined;
  try {
    const parsed = JSON.parse(value) as Partial<Kept>;
    if (typeof parsed.url !== 'string' || typeof parsed.iv !== 'string' || typeof parsed.sealed !== 'string') {
      return undefined;
    }
    return { url: parsed.url, iv: parsed.iv, sealed: parsed.sealed };
  } catch {
    return undefined;
  }
}

/**
 * The store's doorbells, sealed under a key derived from `secret`.
 * `undefined` without an approval secret of the length the hub takes.
 */
async function readIndex(store: Store, now: number): Promise<string[]> {
  try {
    const parsed = JSON.parse((await store.kvGet(INDEX, now)) ?? '[]') as unknown;
    return Array.isArray(parsed) ? parsed.filter((bot): bot is string => typeof bot === 'string') : [];
  } catch {
    return [];
  }
}

async function forget(store: Store, bot: string, now: number): Promise<void> {
  await store.kvDelete(PREFIX + bot);
  const index = await readIndex(store, now);
  if (index.includes(bot)) await store.kvPut(INDEX, JSON.stringify(index.filter((each) => each !== bot)));
}

/**
 * Forgets the kept doorbell of every bot that `listed` does not name: once
 * the rule file drops a bot, its sealed key has no reason to stay. Needs no
 * approval secret. Returns the bots whose doorbell was forgotten.
 */
export async function forgetDoorbellsNotIn(store: Store, listed: ReadonlySet<string>, now: Date): Promise<string[]> {
  const dropped = (await readIndex(store, now.getTime())).filter((bot) => !listed.has(bot));
  for (const bot of dropped) await forget(store, bot, now.getTime());
  return dropped;
}

export function doorbellKeeper(
  store: Store,
  secret: string | undefined,
  now: () => Date = () => new Date(),
): DoorbellKeeper | undefined {
  if (secret === undefined || secret.length < MIN_APPROVAL_SECRET_LENGTH || secret.length > MAX_SECRET_LENGTH) {
    return undefined;
  }
  let derived: Promise<CryptoKey> | undefined;
  const sealing = (): Promise<CryptoKey> =>
    (derived ??= crypto.subtle
      .importKey('raw', new TextEncoder().encode(secret), 'HKDF', false, ['deriveKey'])
      .then((base) =>
        crypto.subtle.deriveKey(
          { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode(INFO) },
          base,
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt'],
        ),
      ));

  const kept = async (bot: BotId): Promise<Kept | undefined> =>
    readKept(await store.kvGet(PREFIX + bot, now().getTime()));

  /** The kept key, or `undefined` if it does not open. Never throws. */
  const open = async (bot: BotId, entry: Kept): Promise<string | undefined> => {
    try {
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: fromBase64(entry.iv), additionalData: boundTo(bot, entry.url) },
        await sealing(),
        fromBase64(entry.sealed),
      );
      return new TextDecoder().decode(plain);
    } catch {
      return undefined;
    }
  };

  return {
    async ring(bot) {
      const entry = await kept(bot);
      if (entry === undefined) return undefined;
      const key = await open(bot, entry);
      return key === undefined ? undefined : { url: entry.url, key };
    },
    async shown(bot) {
      const entry = await kept(bot);
      if (entry === undefined) return undefined;
      return { url: entry.url, opens: (await open(bot, entry)) !== undefined };
    },
    async keep(bot, doorbell) {
      const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
      const sealed = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: boundTo(bot, doorbell.url) },
        await sealing(),
        new TextEncoder().encode(doorbell.key),
      );
      const entry: Kept = { url: doorbell.url, iv: toBase64(iv), sealed: toBase64(new Uint8Array(sealed)) };
      await store.kvPut(PREFIX + bot, JSON.stringify(entry));
      const index = await readIndex(store, now().getTime());
      if (!index.includes(bot)) await store.kvPut(INDEX, JSON.stringify([...index, bot]));
    },
    async remove(bot) {
      await forget(store, bot, now().getTime());
    },
  };
}
