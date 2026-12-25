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
//
// Two bots that ask each other at once would both wait for nothing. So a wait
// ends early when a message waits in the caller's own inbox, with
// `inbox_waiting`. A bot may leave a message unanswered on purpose, so for one
// question each message ends a wait early once. Which ones it has told of is
// kept in memory only: if that is lost, a wait ends early once more. The flag
// comes with an answer too: a bot that has its answer is about to finish, and
// the other one would go on waiting.
//
// A bot in the middle is asked something, and asks a third bot to be able to
// answer. The message it is working on waits in its inbox all that time. If it
// were told of that one, it would answer before it has the answer. So while the
// wait goes on, a message from before the question counts only if the bot that
// is waited for sent it. A wait that is over at once, as for a question that
// waits for the owner, tells of all of them, since the bot may finish then. Of
// three bots that ask each other in a circle, the one that asked first still
// hears of the last question.

import type { BotId } from '../policy';
import type { Store, StoredMessage } from '../store';
import { isWaiting } from './approvals';
import { decide, type DecideDeps } from './decide';
import { INBOX_NOTICE, toEnvelope, type Envelope } from './envelope';
import type { Caller } from './keys';

/** The longest wait one call may ask for. A bot that wants longer calls again. */
export const MAX_WAIT_SECONDS = 25;
export const DEFAULT_WAIT_SECONDS = 20;
/** How often the store is read while waiting. */
export const POLL_MS = 500;
/** An unanswered message counts as waiting if it was sent at most this long before the question, or came after it. */
export const RECENT_MS = 10 * 60 * 1000;
/** How many of the newest messages of the inbox are looked at. */
const AMONG = 20;
/** For how many questions of one store it is remembered what a wait has told of, and how many answers it gave. */
const REMEMBERED = 500;

/** What the stored messages say of a question that is not open any more, or waits for the owner. */
type Settled =
  /** The answer arrived. */
  | { status: 'answered'; notice: string; reply: Envelope }
  /** The question waits for the owner. */
  | { status: 'held' }
  /** The owner denied the question. */
  | { status: 'denied' }
  /** The question waited for the owner until its time ran out. */
  | { status: 'expired' };

export type ReplyWait =
  | ((
      | Settled
      /** The owner's rules no longer let an answer through, whatever it says. */
      | { status: 'blocked' }
      /** No answer was delivered yet. The bot may call again. */
      | { status: 'waiting' }
    ) & {
      /** The caller's own inbox holds a message it has not answered. */
      inbox_waiting?: true;
    })
  /** Not a message the caller sent. */
  | { status: 'unknown' };

export interface WaitDeps extends DecideDeps {
  store: Store;
  now: () => Date;
  /** Waits this many milliseconds. Only tests pass one. */
  sleep?: (ms: number) => Promise<void>;
}

const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** A question of the caller's, and what became of it. Without `settled` it is open. */
interface Standing {
  question: StoredMessage;
  settled?: Settled;
}

/** How a question that is not delivered stands. The time is compared here: the store learns of it later. */
function undelivered(message: StoredMessage, now: number): 'held' | 'denied' | 'expired' {
  if (message.state === 'denied') return 'denied';
  return isWaiting(message, now) ? 'held' : 'expired';
}

/** Where a question stands, or `undefined` if the caller sent no such message. */
async function look({ store, now }: WaitDeps, caller: Caller, messageId: string): Promise<Standing | undefined> {
  const question = await store.getMessage(messageId);
  if (question?.kind !== 'message' || question.from !== caller.id) return undefined;
  if (question.state !== 'delivered') return { question, settled: { status: undelivered(question, now().getTime()) } };

  const reply = await store.findReply(messageId);
  // One that is not delivered is not told of: see the top of this file.
  if (reply?.to !== caller.id || reply.state !== 'delivered') return { question };
  return { question, settled: { status: 'answered', notice: INBOX_NOTICE, reply: toEnvelope(reply) } };
}

/** The policy's reasons that close a line whatever the text says. */
const CLOSES: ReadonlySet<string> = new Set(['rule', 'no_rule', 'unknown_bot', 'invalid_rules']);

/**
 * Whether the rules as they are now block every answer to a question. It is
 * the caller's own line, which `list_peers` shows it too. A reason that
 * depends on the text, or an error, is not told: it says nothing about the next answer.
 */
async function closed(deps: WaitDeps, question: StoredMessage): Promise<boolean> {
  const { outcome, reasons } = await decide(deps, {
    kind: 'reply',
    from: question.to,
    to: question.from,
    topic: question.topic,
    text: '',
  });
  return outcome === 'block' && reasons.some((reason) => CLOSES.has(reason.code));
}

const toldOf = new WeakMap<Store, Map<string, Set<string>>>();

/** The messages that waits for this question have told of. The oldest question is forgotten when there are too many. */
function told(store: Store, question: string): Set<string> {
  let questions = toldOf.get(store);
  if (questions === undefined) {
    questions = new Map<string, Set<string>>();
    toldOf.set(store, questions);
  }
  let messages = questions.get(question);
  if (messages === undefined) {
    messages = new Set<string>();
    questions.set(question, messages);
    const [oldest] = questions.keys();
    if (questions.size > REMEMBERED && oldest !== undefined) questions.delete(oldest);
  }
  return messages;
}

const handed = new WeakMap<Store, Set<string>>();

/** Remembers that a wait gave this answer to the bot that asked. In memory only, and the newest ones only. */
function handOver(store: Store, reply: string): void {
  const replies = handed.get(store) ?? new Set<string>();
  handed.set(store, replies);
  replies.add(reply);
  const [oldest] = replies;
  if (replies.size > REMEMBERED && oldest !== undefined) replies.delete(oldest);
}

/** Whether a wait gave this answer to the bot that asked, so that nothing has to wake it for that. */
export const wasHandedOver = (store: Store, reply: string): boolean => handed.get(store)?.has(reply) === true;

const waits = (mail: readonly string[]): { inbox_waiting?: true } => (mail.length === 0 ? {} : { inbox_waiting: true });

/**
 * Finds what waits in the caller's inbox, beside the wait for one question.
 * While that one is `open`, a message from before it that another bot sent is
 * most likely what the caller asks for, so it is left out.
 */
async function inboxMail(store: Store, bot: BotId, question: StoredMessage, open: boolean): Promise<string[]> {
  const asked = Date.parse(question.sent_at);
  // One that arrived after the question counts too, however long ago it was
  // sent: the owner may have allowed it only now, between two waits.
  return (await store.listUnanswered(bot, AMONG, question.id))
    .filter(({ from, sent_at, later }) => {
      const sent = Date.parse(sent_at);
      // By the time it was sent, too: a question the owner allowed late arrived after mail that is newer than it.
      return later === true || sent > asked || (sent >= asked - RECENT_MS && (!open || from === question.to));
    })
    .map(({ id }) => id);
}

/**
 * Waits up to `seconds` for the answer to `messageId` and returns as soon as
 * there is one, or as soon as a message waits in the caller's own inbox that
 * no wait for this question has told of. A question that waits for the owner
 * returns `held` at once: the owner may take far longer than a call can wait.
 *
 * `signal` says that the caller has gone. The wait then ends, and nothing it
 * found counts as told or handed over: a bot that did not get its answer still
 * has to be woken for it.
 */
export async function waitForReply(
  deps: WaitDeps,
  caller: Caller,
  messageId: string,
  seconds: number = DEFAULT_WAIT_SECONDS,
  signal?: AbortSignal,
): Promise<ReplyWait> {
  const sleep = deps.sleep ?? pause;
  const gone = (): boolean => signal?.aborted === true;
  const wait = Math.min(Math.max(0, Math.floor(seconds)), MAX_WAIT_SECONDS) * 1000;
  const until = deps.now().getTime() + wait;
  // Bounded by count as well as by the clock, so a clock that stands still
  // cannot keep a call open.
  const most = Math.ceil(wait / POLL_MS);
  for (let looks = most; ; looks -= 1) {
    const standing = await look(deps, caller, messageId);
    if (standing === undefined) return { status: 'unknown' };
    const { question, settled } = standing;
    // `held` is not open here: it returns at once, so the caller may finish, and has to hear of everything.
    const mail = await inboxMail(deps.store, caller.id, question, settled === undefined);
    if (gone()) return { status: 'waiting' };
    if (settled?.status === 'answered') handOver(deps.store, settled.reply.id);
    if (settled !== undefined) return { ...settled, ...waits(mail) };
    const left = until - deps.now().getTime();
    const last = left <= 0 || looks <= 0;
    // Reading the rules costs more than reading the store: at the start and at the end is enough.
    if ((looks === most || last) && (await closed(deps, question))) {
      return { status: 'blocked', ...waits(await inboxMail(deps.store, caller.id, question, false)) };
    }

    // Again, because reading the rules takes a while. What nobody heard is not marked as told.
    if (gone()) return { status: 'waiting' };
    const known = told(deps.store, messageId);
    const news = mail.some((id) => !known.has(id));
    for (const id of mail) known.add(id);
    if (news || last) return { status: 'waiting', ...waits(mail) };
    await sleep(Math.min(POLL_MS, left));
  }
}
