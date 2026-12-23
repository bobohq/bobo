// Telling the owner on Telegram that a message waits for an answer.
//
// The owner makes a Telegram bot of their own with @BotFather and gives the
// hub its token. Then the hub has to learn which chat is the owner's. It
// does that with a one-time code, through two setup routes:
//
//   1. `startPairing` asks Telegram for the bot's name and returns a link,
//      https://t.me/<bot>?start=<code>. Opening it in Telegram and pressing
//      Start sends the bot "/start <code>".
//   2. `finishPairing` reads the bot's new messages, finds the one with that
//      code, and keeps its chat as the owner's. The code works once, for 15
//      minutes, and only its hash is kept.
//
// From then on, each held message gets a short notice in that chat with an
// Allow and a Deny button: the message's signed approval links. A notice
// names the sender, the receiver and the topic, which are names the hub has
// checked, and beside a bot's id the name the owner gave it. It never carries the message text or the reasons it was held, so
// Telegram learns that a message waits and nothing it says.
//
// A notice never holds up a message or its receipt, and one that fails is
// not tried again: the message waits either way.
//
// The hub reads updates with `getUpdates` only while pairing. It never
// receives anything from Telegram, so nothing a stranger sends the bot can
// reach the hub.

import { sha256Hex, type Store } from '../store';
import { withName } from '../policy';
import type { HeldNotice } from './app';
import { constantTimeEqual } from './keys';
import type { ProposalNotice } from './proposals';
import { RULES_PAGE_PATH } from './rules-page';

export const TELEGRAM_API = 'https://api.telegram.org';

/** How long a pairing code works. */
export const PAIR_MS = 15 * 60 * 1000;

/** A call to Telegram that takes longer than this is given up. */
export const TELEGRAM_TIMEOUT_MS = 5000;

/** Where the owner's chat is kept: `{ "chat_id": <number>, "origin": "https://..." }`. */
export const CHAT_KEY = 'owner:telegram-chat';
/** Where the hash of the pairing code waits, until it is used or runs out. */
export const CODE_KEY = 'owner:telegram-code';

/** A bot token, as @BotFather issues it: the bot's number, a colon, and a secret. */
const TOKEN_PATTERN = /^[0-9]{1,20}:[A-Za-z0-9_-]{30,64}$/;
/** A bot's user name, as Telegram allows it. */
const USERNAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{3,31}$/;
/** What the owner's Telegram sends when they open the pairing link and press Start. */
const START_PATTERN = /^\/start ([0-9a-f]{32})$/;

/** Whether a value is shaped like a bot token. Anything else gives no Telegram at all. */
export const isTelegramToken = (value: string | undefined): value is string =>
  value !== undefined && TOKEN_PATTERN.test(value);

export interface TelegramDeps {
  /** The bot token. Sent to Telegram only, in the address it asks for. */
  token: string;
  store: Store;
  now: () => Date;
  /** Only tests pass one. */
  fetch?: typeof fetch;
  /** Keeps the runtime alive for a notice sent after the response, as a Worker's `waitUntil` does. */
  waitUntil?: (work: Promise<unknown>) => void;
}

interface OwnerChat {
  chat_id: number;
  /** The hub's address, as the owner reached it when pairing. Approval links start with it. */
  origin: string;
}

/**
 * Calls one method of the Bot API. Returns its `result`, or `undefined` if
 * the call failed in any way. Never throws.
 */
async function call(deps: TelegramDeps, method: string, body: unknown): Promise<unknown> {
  const send = deps.fetch ?? fetch;
  try {
    const response = await send(`${TELEGRAM_API}/bot${deps.token}/${method}`, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) return undefined;
    const answer = (await response.json()) as { ok?: unknown; result?: unknown };
    return answer.ok === true ? answer.result : undefined;
  } catch {
    return undefined;
  }
}

const randomCode = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');

async function readChat(store: Store, now: number): Promise<OwnerChat | undefined> {
  const value = await store.kvGet(CHAT_KEY, now);
  if (value === undefined) return undefined;
  try {
    const parsed = JSON.parse(value) as Partial<OwnerChat>;
    if (!Number.isSafeInteger(parsed.chat_id) || typeof parsed.origin !== 'string') return undefined;
    return { chat_id: parsed.chat_id as number, origin: parsed.origin };
  } catch {
    return undefined;
  }
}

/** Whether the hub has an owner's chat to tell. */
export async function hasOwnerChat(store: Store, now: number): Promise<boolean> {
  return (await readChat(store, now)) !== undefined;
}

export type PairingStart =
  | { ok: true; url: string; expires_at: string }
  | { ok: false; error: 'telegram_unreachable' };

/**
 * Makes a new pairing code, which ends any earlier one, and returns the link
 * that sends it to the owner's bot. Fails if Telegram does not know the token.
 */
export async function startPairing(deps: TelegramDeps): Promise<PairingStart> {
  const me = (await call(deps, 'getMe', {})) as { username?: unknown } | undefined;
  const username = me?.username;
  if (typeof username !== 'string' || !USERNAME_PATTERN.test(username)) {
    return { ok: false, error: 'telegram_unreachable' };
  }
  const code = randomCode();
  const until = deps.now().getTime() + PAIR_MS;
  await deps.store.kvPut(CODE_KEY, await sha256Hex(code), until);
  return {
    ok: true,
    url: `https://t.me/${username}?start=${code}`,
    expires_at: new Date(until).toISOString(),
  };
}

export type PairingFinish =
  | { ok: true }
  | { ok: false; error: 'no_code' | 'not_found' | 'telegram_unreachable' };

interface Update {
  update_id?: unknown;
  message?: {
    text?: unknown;
    chat?: { id?: unknown; type?: unknown };
    from?: { is_bot?: unknown };
  };
}

/**
 * Looks among the bot's new messages for the pairing code and, if one sent
 * it, keeps that chat as the owner's, for the hub at `origin`. The code is
 * used up only when it is found. Says hello in the chat it found.
 */
export async function finishPairing(deps: TelegramDeps, origin: string): Promise<PairingFinish> {
  const at = deps.now().getTime();
  const expected = await deps.store.kvGet(CODE_KEY, at);
  if (expected === undefined) return { ok: false, error: 'no_code' };

  const updates = await call(deps, 'getUpdates', { allowed_updates: ['message'], timeout: 0 });
  if (!Array.isArray(updates)) return { ok: false, error: 'telegram_unreachable' };

  let chat: number | undefined;
  let last: number | undefined;
  for (const update of updates as Update[]) {
    if (Number.isSafeInteger(update.update_id)) {
      last = Math.max(last ?? 0, update.update_id as number);
    }
    const message = update.message;
    if (message?.chat?.type !== 'private' || message.from?.is_bot !== false) continue;
    if (typeof message.text !== 'string' || !Number.isSafeInteger(message.chat.id)) continue;
    const match = START_PATTERN.exec(message.text);
    if (match === null) continue;
    if (constantTimeEqual(await sha256Hex(match[1] ?? ''), expected)) chat = message.chat.id as number;
  }
  if (chat === undefined) return { ok: false, error: 'not_found' };

  // Of two calls that found the code together, one keeps the chat.
  if ((await deps.store.kvTake(CODE_KEY, at)) === undefined) return { ok: false, error: 'no_code' };
  await deps.store.kvPut(CHAT_KEY, JSON.stringify({ chat_id: chat, origin } satisfies OwnerChat));

  // Mark what was read as read, so the next pairing looks only at new messages.
  if (last !== undefined) await call(deps, 'getUpdates', { offset: last + 1, timeout: 0 });
  await call(deps, 'sendMessage', { chat_id: chat, text: PAIRED_TEXT });
  return { ok: true };
}

/** Forgets the owner's chat: no more notices until the owner pairs again. */
export async function forgetOwnerChat(store: Store): Promise<void> {
  await store.kvDelete(CHAT_KEY);
  await store.kvDelete(CODE_KEY);
}

/** What the bot says once it knows the owner's chat. Fixed text of the hub's. */
export const PAIRED_TEXT =
  'bobo will tell you here when a message waits for your answer. ' +
  'It sends who wrote to whom and the topic, never what the message says.';

const plural = (count: number, unit: string): string =>
  `${String(count)} ${unit}${count === 1 ? '' : 's'}`;

/** A span of time in words, rounded down: "15 minutes", "1 hour", "24 hours". */
export function span(ms: number): string {
  const minutes = Math.max(1, Math.floor(ms / 60000));
  if (minutes < 120) return plural(minutes, 'minute');
  return plural(Math.floor(minutes / 60), 'hour');
}

/**
 * The words of a notice. Every part is the hub's own text, or a name the hub
 * has checked: a bot id, the owner's name for that bot, or a topic. Nothing
 * in it is a bot's text.
 */
export function noticeText(notice: HeldNotice, now: number): string {
  const what = notice.kind === 'reply' ? 'A reply' : 'A message';
  return [
    `${what} waits for your answer.`,
    `From: ${withName(notice.from, notice.from_name)}`,
    `To: ${withName(notice.to, notice.to_name)}`,
    `Topic: ${notice.topic}`,
    '',
    `The buttons work for ${span(Date.parse(notice.links_expire_at) - now)}. ` +
      `After that, they lead you to your hub. With no answer in ${span(Date.parse(notice.expires_at) - now)}, it is refused.`,
  ].join('\n');
}

/**
 * The words of a notice about rules a bot suggested. Only the hub's words,
 * a bot id with the owner's name for it, and counts: never the suggested file or the bot's note.
 */
export function proposalNoticeText(notice: ProposalNotice, now: number): string {
  return [
    `${withName(notice.from, notice.from_name)} suggests new rules.`,
    `It adds ${String(notice.added)} and removes ${String(notice.removed)} of the things your rules say.`,
    ...(notice.widens ? ['It lets more through than your rules do now.'] : []),
    '',
    `Nothing changes until you put them in use. The suggestion waits ${span(Date.parse(notice.expires_at) - now)}.`,
  ].join('\n');
}

/**
 * Tells the owner's chat that a bot suggested new rules, with a button that
 * opens the page where the owner reads and answers them, behind the passkey.
 */
export function telegramProposalNotifier(deps: TelegramDeps): (notice: ProposalNotice) => void {
  const notify = async (notice: ProposalNotice): Promise<void> => {
    const at = deps.now().getTime();
    const chat = await readChat(deps.store, at);
    if (chat === undefined) return;
    await call(deps, 'sendMessage', {
      chat_id: chat.chat_id,
      text: proposalNoticeText(notice, at),
      link_preview_options: { is_disabled: true },
      reply_markup: { inline_keyboard: [[{ text: 'Open', url: chat.origin + RULES_PAGE_PATH }]] },
    });
  };
  return (notice) => {
    const work = notify(notice).catch(() => undefined);
    if (deps.waitUntil === undefined) void work;
    else deps.waitUntil(work);
  };
}

/**
 * Tells the owner's chat about a held message. Returns at once: the notice
 * is sent on its own, and a failure changes nothing about the message.
 */
export function telegramNotifier(deps: TelegramDeps): (notice: HeldNotice) => void {
  const notify = async (notice: HeldNotice): Promise<void> => {
    const at = deps.now().getTime();
    const chat = await readChat(deps.store, at);
    if (chat === undefined) return;
    await call(deps, 'sendMessage', {
      chat_id: chat.chat_id,
      text: noticeText(notice, at),
      link_preview_options: { is_disabled: true },
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'Allow', url: chat.origin + notice.allow_path },
            { text: 'Deny', url: chat.origin + notice.deny_path },
          ],
        ],
      },
    });
  };
  return (notice) => {
    const work = notify(notice).catch(() => undefined);
    if (deps.waitUntil === undefined) void work;
    else deps.waitUntil(work);
  };
}
