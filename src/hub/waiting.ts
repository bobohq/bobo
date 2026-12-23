// wait_for_reply: lets the bot that asked a question wait a little for the
// answer, so the owner gets it in the same conversation.
//
// It only reads. It answers for a message the caller sent, and for no other:
// a message of another bot, a reply, or an id that does not exist are all
// "unknown", in the same words, so the tool tells a bot nothing about other
// bots' messages.
//
// It never says that an answer is held, was denied or ran out of time. To the
// bot that asked, that looks like no answer yet, and takes as long. Otherwise a
// stranger could have one bot answer or stay silent, and read from another,
// question by question, what the owner was never asked about.

import type { Store, StoredMessage } from '../store';
import { INBOX_NOTICE, toEnvelope, type Envelope } from './envelope';
import type { Caller } from './keys';

/** The longest wait one call may ask for. A bot that wants longer calls again. */
export const MAX_WAIT_SECONDS = 25;
export const DEFAULT_WAIT_SECONDS = 20;
/** How often the store is read while waiting. */
export const POLL_MS = 500;

export type ReplyWait =
  /** The answer arrived. */
  | { status: 'answered'; notice: string; reply: Envelope }
  /** The question waits for the owner. */
  | { status: 'held' }
  /** The owner denied the question, or its time ran out. */
  | { status: 'refused' }
  /** No answer was delivered yet. The bot may call again. */
  | { status: 'waiting' }
  /** Not a message the caller sent. */
  | { status: 'unknown' };

export interface WaitDeps {
  store: Store;
  now: () => Date;
  /** Waits this many milliseconds. Only tests pass one. */
  sleep?: (ms: number) => Promise<void>;
}

const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const ENDED: readonly StoredMessage['state'][] = ['denied', 'expired'];

/** Where the question stands now, or `undefined` while there is no answer yet. */
async function look(store: Store, caller: Caller, messageId: string): Promise<ReplyWait | undefined> {
  const question = await store.getMessage(messageId);
  if (question?.kind !== 'message' || question.from !== caller.id) return { status: 'unknown' };
  if (ENDED.includes(question.state)) return { status: 'refused' };
  if (question.state === 'pending') return { status: 'held' };

  const reply = await store.findReply(messageId);
  if (reply === undefined || reply.to !== caller.id || reply.state !== 'delivered') return undefined;
  return { status: 'answered', notice: INBOX_NOTICE, reply: toEnvelope(reply) };
}

/**
 * Waits up to `seconds` for the answer to `messageId` and returns as soon as
 * there is one. A question that waits for the owner returns `held` at once: the
 * owner may take far longer than a call can wait.
 */
export async function waitForReply(
  deps: WaitDeps,
  caller: Caller,
  messageId: string,
  seconds: number = DEFAULT_WAIT_SECONDS,
): Promise<ReplyWait> {
  const sleep = deps.sleep ?? pause;
  const wait = Math.min(Math.max(0, Math.floor(seconds)), MAX_WAIT_SECONDS) * 1000;
  const until = deps.now().getTime() + wait;
  // Bounded by count as well as by the clock, so a clock that stands still
  // cannot keep a call open.
  for (let looks = Math.ceil(wait / POLL_MS); ; looks -= 1) {
    const found = await look(deps.store, caller, messageId);
    if (found !== undefined) return found;
    const left = until - deps.now().getTime();
    if (left <= 0 || looks <= 0) return { status: 'waiting' };
    await sleep(Math.min(POLL_MS, left));
  }
}
