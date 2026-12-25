// Approvals: how the owner allows or denies a message the pipeline held.
//
//   GET  /approvals/<link>  -> shows the one held message the link is for,
//                              with a button for each answer
//   POST /approvals/<link>  -> takes the one answer the link carries
//
// A GET never changes anything, so a link preview or a mail scanner that
// opens a link approves nothing. Only the POST settles the message.
//
// A link is `<message id>.<answer>.<until>.<signature>`. The signature is an
// HMAC-SHA-256 over the other three parts, under a secret only the hub holds,
// so a link cannot be made without the secret, and no part of one can be
// changed: not the message, not the answer, not the time it runs out.
//
// Single use is the store's promise, not the link's: only a pending message
// can be settled, and settling ends that. Once a message is answered or its
// time is up, every link for it is refused, in the same words as a link that
// never existed.
//
// The page of either link of a message shows both answers. Each button posts
// to the link that carries its answer, so a POST can give only the answer
// that was signed into the link it went to. The two links of a message are
// one credential all the same: whoever can open one can give either answer.
//
// An approval decides one message. It never changes a rule.

import type { ApprovalEvent, LogReason, Store, StoredMessage } from '../store';
import { answeredPage, askPage, failedAnswerPage, refusedLinkPage } from './approval-page';
import { PAGE_HEADERS } from './page';
import { keptNames } from './registration';

export type Answer = 'allow' | 'deny';

/** A secret shorter than this could be guessed, so it issues no links at all. */
export const MIN_APPROVAL_SECRET_LENGTH = 32;

/** Longer than any secret an owner would set. */
const MAX_SECRET_LENGTH = 1024;

/** How long a held message waits for the owner before it expires. */
export const DEFAULT_HOLD_MS = 24 * 60 * 60 * 1000;

/** How long a link can be used. Never past the moment its message expires. */
export const DEFAULT_LINK_MS = 15 * 60 * 1000;

/**
 * How many held messages of one bot may wait at a time. One more is blocked,
 * so a bot can neither bury the owner nor use up another bot's places. Held
 * answers are counted for each bot they go to, beside the bot's own messages:
 * who gets an answer held is the one who asked, and must not cost a bot the
 * places for what it writes to others. See `WaitingLimit` in the store.
 */
export const MAX_WAITING_PER_BOT = 20;

export const APPROVALS_PATH = '/approvals';

/** Longer than any link the hub issues. Anything longer is refused unread. */
const MAX_LINK_LENGTH = 256;

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const UNTIL_PATTERN = /^[1-9][0-9]{0,15}$/;
const SIGNATURE_PATTERN = /^[0-9a-f]{64}$/;

/** What a link says, once its signature has been checked. */
export interface LinkClaim {
  messageId: string;
  answer: Answer;
  /** Milliseconds since 1970. From this moment on the link is refused. */
  until: number;
}

export interface ApprovalLinks {
  /** Makes the link for one answer to one message. Throws for an id a link cannot carry. */
  issue(claim: LinkClaim): Promise<string>;
  /** Returns what the link says, or `undefined` if it is not a link this hub signed or its time is up. */
  read(link: string, now: number): Promise<LinkClaim | undefined>;
}

/** What is signed. Copied into a buffer of its own, which is what Web Crypto takes on every runtime. */
const signedText = (messageId: string, answer: string, until: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(new TextEncoder().encode(`approval-link-v1\n${messageId}\n${answer}\n${until}`));

const toHex = (bytes: ArrayBuffer): string =>
  Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');

function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

/**
 * The maker and reader of approval links, or `undefined` when the secret is
 * missing, too short or too long. Without it no link is issued and none is
 * accepted, so a held message stays held.
 */
export function approvalLinks(secret: string | undefined): ApprovalLinks | undefined {
  if (
    secret === undefined ||
    secret.length < MIN_APPROVAL_SECRET_LENGTH ||
    secret.length > MAX_SECRET_LENGTH
  ) {
    return undefined;
  }
  let imported: Promise<CryptoKey> | undefined;
  const key = (): Promise<CryptoKey> =>
    (imported ??= crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign', 'verify'],
    ));

  return {
    async issue({ messageId, answer, until }) {
      const untilText = String(until);
      if (!ID_PATTERN.test(messageId) || !UNTIL_PATTERN.test(untilText)) {
        throw new Error('approval link: this message cannot be put in a link');
      }
      const signature = await crypto.subtle.sign(
        'HMAC',
        await key(),
        signedText(messageId, answer, untilText),
      );
      return `${messageId}.${answer}.${untilText}.${toHex(signature)}`;
    },

    async read(link, now) {
      if (link.length > MAX_LINK_LENGTH) return undefined;
      const parts = link.split('.');
      const [messageId, answer, untilText, signature] = parts;
      if (
        parts.length !== 4 ||
        messageId === undefined ||
        untilText === undefined ||
        signature === undefined ||
        !ID_PATTERN.test(messageId) ||
        (answer !== 'allow' && answer !== 'deny') ||
        !UNTIL_PATTERN.test(untilText) ||
        !SIGNATURE_PATTERN.test(signature)
      ) {
        return undefined;
      }
      // The signature first, and by the runtime's own comparison, which does
      // not stop at the first wrong byte. Nothing is looked up for a link
      // that fails here.
      const genuine = await crypto.subtle.verify(
        'HMAC',
        await key(),
        fromHex(signature),
        signedText(messageId, answer, untilText),
      );
      if (!genuine) return undefined;
      const until = Number(untilText);
      if (!(now < until)) return undefined;
      return { messageId, answer, until };
    },
  };
}

/** A held message that carries what the owner needs to answer it. */
export type Waiting = StoredMessage & { held: NonNullable<StoredMessage['held']> };

/**
 * Whether a message still waits for the owner at `now`. A time that cannot be
 * read counts as up, so that it can never keep a message open.
 */
export function isWaiting(message: StoredMessage | undefined, now: number): message is Waiting {
  return (
    message?.state === 'pending' &&
    message.held !== undefined &&
    now < Date.parse(message.held.expires_at)
  );
}

/** The held messages the owner can still answer, oldest first. Reads only. */
export async function listWaiting(store: Store, now: number): Promise<Waiting[]> {
  return (await store.listPending()).filter((message) => isWaiting(message, now));
}

function approvalEvent(
  message: StoredMessage,
  at: string,
  outcome: ApprovalEvent['outcome'],
  reason: LogReason,
): ApprovalEvent {
  return {
    type: 'approval',
    at,
    kind: message.kind,
    from: message.from,
    to: message.to,
    topic: message.topic,
    outcome,
    reasons: [reason],
    message_id: message.id,
    ...(message.in_reply_to === undefined ? {} : { in_reply_to: message.in_reply_to }),
  };
}

/**
 * The owner's no to one held message, without a link: for the owner's own
 * page. Ends it undelivered, with its log entry, and says whether this ended
 * it. It changes no rule.
 */
export async function denyWaiting(store: Store, message: Waiting, now: Date): Promise<boolean> {
  const event = approvalEvent(message, now.toISOString(), 'block', { code: 'owner_denied' });
  return (await store.settleMessage(message.id, 'denied', event)).settled;
}

const expiredEvent = (message: Waiting, at: string): ApprovalEvent =>
  approvalEvent(message, at, 'block', { code: 'expired', expired_at: message.held.expires_at });

/**
 * Ends every held message whose time is up: it is settled as `expired`, its
 * text is dropped and the log gets an entry. Returns how many it ended. A
 * pending message that was stored without an expiry is left as it is: it can
 * never be allowed.
 */
export async function expireHeld(store: Store, now: Date): Promise<number> {
  let ended = 0;
  for (const message of await store.listPending()) {
    if (message.held === undefined || isWaiting(message, now.getTime())) continue;
    const result = await store.settleMessage(
      message.id,
      'expired',
      expiredEvent({ ...message, held: message.held }, now.toISOString()),
    );
    if (result.settled) ended += 1;
  }
  return ended;
}

/** The links for one held message: where the owner allows it and where the owner denies it. */
export interface LinkPair {
  /** A path on the hub, such as `/approvals/<link>`. */
  allow_path: string;
  deny_path: string;
  /** ISO 8601. After this the two links are refused and new ones are needed. */
  links_expire_at: string;
}

export async function linkPair(
  links: ApprovalLinks,
  message: Waiting,
  now: number,
  linkMs: number,
): Promise<LinkPair> {
  const until = Math.min(now + linkMs, Date.parse(message.held.expires_at));
  const path = async (answer: Answer): Promise<string> =>
    `${APPROVALS_PATH}/${await links.issue({ messageId: message.id, answer, until })}`;
  return {
    allow_path: await path('allow'),
    deny_path: await path('deny'),
    links_expire_at: new Date(until).toISOString(),
  };
}

export interface ApprovalDeps {
  store: Store;
  now: () => Date;
  /** `undefined` when the hub has no usable secret: every link is then refused. */
  links: ApprovalLinks | undefined;
  /** Told the id of the bot an allowed message was delivered to. Must return at once. */
  onDelivered?: (message: StoredMessage) => void;
}

const page = (html: string, status = 200): Response =>
  new Response(html, {
    status,
    headers: { ...PAGE_HEADERS, 'content-type': 'text/html; charset=utf-8' },
  });

/**
 * The one refusal. A link that was never issued, one that was altered, one
 * whose time is up, one for a message that was already answered and one for a
 * message that expired all get exactly this, so the answer tells none of them
 * apart.
 */
export const refusedLink = (): Response => page(refusedLinkPage(), 404);

/** Something failed after the link was accepted. Nothing was delivered by this request. */
const failed = (): Response => page(failedAnswerPage(), 500);

/** The message a link is for, if the link is good and the message still waits. */
async function waitingFor(
  deps: ApprovalDeps,
  link: string,
  now: number,
): Promise<{ claim: LinkClaim; message: Waiting } | undefined> {
  const claim = await deps.links?.read(link, now);
  if (claim === undefined) return undefined;
  const message = await deps.store.getMessage(claim.messageId);
  return isWaiting(message, now) ? { claim, message } : undefined;
}

/**
 * GET: shows the owner the message and a button for each answer. Changes
 * nothing. The button for the other answer posts to the other link of the
 * same message, which runs out at the same moment as this one: opening a page
 * never makes a link last longer.
 */
export async function showApproval(deps: ApprovalDeps, link: string): Promise<Response> {
  try {
    const { links } = deps;
    const now = deps.now();
    const found = await waitingFor(deps, link, now.getTime());
    if (found === undefined || links === undefined) return refusedLink();
    const { claim, message } = found;
    const path = async (answer: Answer): Promise<string> =>
      answer === claim.answer
        ? `${APPROVALS_PATH}/${link}`
        : `${APPROVALS_PATH}/${await links.issue({ messageId: message.id, answer, until: claim.until })}`;
    const until = new Date(claim.until).toISOString();
    const actions = { allow: await path('allow'), deny: await path('deny') };
    const question = message.in_reply_to === undefined ? undefined : await deps.store.getMessage(message.in_reply_to);
    return page(askPage(message, actions, until, now, await keptNames(deps.store, now.getTime()), question));
  } catch {
    return failed();
  }
}

/**
 * POST: takes the answer. Allow delivers the message as the pipeline would
 * have, deny ends it undelivered, and either way the log gets an entry. The
 * store settles a message at most once, so of two requests that arrive
 * together one is refused.
 */
export async function takeAnswer(deps: ApprovalDeps, link: string): Promise<Response> {
  try {
    const now = deps.now();
    const found = await waitingFor(deps, link, now.getTime());
    if (found === undefined) return refusedLink();
    const { claim, message } = found;

    const allowed = claim.answer === 'allow';
    const result = await deps.store.settleMessage(
      message.id,
      allowed ? 'delivered' : 'denied',
      approvalEvent(
        message,
        now.toISOString(),
        allowed ? 'allow' : 'block',
        allowed ? { code: 'owner_allowed' } : { code: 'owner_denied' },
      ),
    );
    if (!result.settled) return refusedLink();
    if (allowed) {
      try {
        deps.onDelivered?.(message);
      } catch {
        // Delivered and logged. Ringing is not part of the answer.
      }
    }
    return page(answeredPage(message, claim.answer, await keptNames(deps.store, now.getTime())));
  } catch {
    // The store settles and logs both or neither, so a failure here leaves
    // the message held.
    return failed();
  }
}
