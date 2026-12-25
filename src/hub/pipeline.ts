// The pipeline. Every message and every reply goes through submit(), and
// nothing reaches a bot's inbox any other way.
//
//   1. Identify            the caller comes in already identified, from its key
//   2. Find rule      \
//   3. Path check      >   the policy decides all three in one call
//   4. Content check  /
//   5. Deliver in envelope  the store keeps the text the decision returned
//   6. Log                 one entry per submission, whatever the outcome
//
// Default deny: anything unexpected ends as a block, and the log entry of a
// block never holds the text.
//
// Before all of it, the sender's rate limits: a bot that sends too often is
// blocked with `rate_limited`. Only the first such block in a window is
// logged, so that a bot stuck in a loop cannot fill the log. See rate.ts.
//
// A message the policy answers with `ask` is stored as pending, with why it
// was held and until when the owner can answer. It reaches an inbox only if
// the owner allows it in that time: see approvals.ts.

import { exposedOf, reachOf, type BotId, type Decision, type Reason, type Topic } from '../policy';
import type { DecisionEvent, LogReason, SaveResult, Store, StoredMessage } from '../store';
import { expireHeld, isWaiting, MAX_WAITING_PER_BOT } from './approvals';
import { countPassed, DAY_MS, oneAtATime, wasCounted } from './cap';
import { decide, type DecideDeps } from './decide';
import type { Caller } from './keys';
import { isBotId, isTopic } from './names';
import { DEFAULT_RATE_LIMITS, take, type RateLimits } from './rate';

/** The largest message text, in UTF-8 bytes. */
export const DEFAULT_MAX_TEXT_BYTES = 16 * 1024;

/**
 * The same message sent again within this time, before the other bot has
 * written back, is the same message: a bot that got no receipt can send it
 * again and it is delivered once.
 */
export const DUPLICATE_MS = 5 * 60 * 1000;

/** Longer than any id the hub issues. */
const MAX_ID_LENGTH = 64;

export interface PipelineDeps extends DecideDeps {
  store: Store;
  now: () => Date;
  newId: () => string;
  maxTextBytes: number;
  /** How long a held message waits for the owner, in milliseconds. After that it expires undelivered. */
  holdMs: number;
  /**
   * Told about each message right after it was held. What it does, and
   * whether it fails, changes nothing about the message or its receipt.
   */
  onHeld?: (message: StoredMessage) => void | Promise<void>;
  /**
   * Told of each message right after it was delivered, so the doorbell of the
   * bot it is for can ring. Must return at once; what it does changes nothing here.
   */
  onDelivered?: (message: StoredMessage) => void;
  /** How often a bot may send. The defaults in rate.ts if absent. */
  rateLimits?: RateLimits;
}

/** How often, at most, a submission looks for held messages whose time is up. */
const SWEEP_EVERY_MS = 60 * 1000;

const lastSweep = new WeakMap<Store, number>();

/**
 * Whether the sender may carry what strangers wrote: the rule file says it
 * reads untrusted content, or such words reach it through other bots without
 * the owner. If the rules cannot be read, the answer is yes.
 */
async function senderReadsUntrusted(deps: PipelineDeps, caller: Caller): Promise<boolean> {
  if (caller.facts.reads_untrusted) return true;
  try {
    return exposedOf(await deps.loadRules()).has(caller.id);
  } catch {
    return true;
  }
}

/**
 * What is kept with a held message of why it waits. With `path_check` goes what
 * each of the two bots can have, by the rules of now, because the same reasons
 * can mean two things: that the text would carry something out, or that a
 * stranger would speak to a bot that has private data. The approval page says
 * which: see `whatToWeigh`. Only the owner sees it.
 */
async function reasonsToKeep(deps: PipelineDeps, reasons: readonly Reason[], from: BotId, to: BotId): Promise<LogReason[]> {
  if (!reasons.some((reason) => reason.code === 'path_check')) return [...reasons];
  let more: Record<string, string | boolean> = {};
  try {
    const rules = await deps.loadRules();
    const [sender, receiver] = [reachOf(rules, from), reachOf(rules, to)];
    more = {
      ...(sender?.strangers_words === true ? { sender_strangers: true } : {}),
      ...(sender?.private_data === undefined ? {} : { sender_data: sender.private_data }),
      ...(receiver?.private_data === undefined ? {} : { receiver_data: receiver.private_data }),
      ...(receiver?.acts_outside === true ? { receiver_acts: true } : {}),
    };
  } catch {
    // The message waits either way, and the page says what it can.
  }
  return reasons.map((reason) => (reason.code === 'path_check' ? { ...reason, ...more } : reason));
}

/**
 * Ends the held messages whose time is up, so that the log says so even if
 * the owner never looks. It is housekeeping: it runs at most once a minute
 * for a store, and a failure here changes nothing for the message at hand. An
 * expired message can never be allowed, whether or not this has run.
 */
async function sweepExpired(deps: PipelineDeps): Promise<void> {
  const now = deps.now();
  const last = lastSweep.get(deps.store);
  if (last !== undefined && Math.abs(now.getTime() - last) < SWEEP_EVERY_MS) return;
  lastSweep.set(deps.store, now.getTime());
  try {
    await expireHeld(deps.store, now);
  } catch {
    // Tried again at the next sweep.
  }
}

/**
 * What a bot asks the hub to carry. Every field is `unknown` on purpose: it
 * arrived from a bot. There is no field for the sender, because the sender is
 * the caller.
 */
export type Submission =
  | { kind: 'message'; to: unknown; topic: unknown; text: unknown }
  | { kind: 'reply'; in_reply_to: unknown; text: unknown };

/** The reasons the hub itself can give, next to the policy's. */
export type HubReason =
  | Reason
  /** A bot id, topic or text that is not one. */
  | { code: 'invalid_request' }
  | { code: 'too_large'; limit: number }
  /** The sender used up a rate limit: `limit` sends per `window_seconds`. */
  | { code: 'rate_limited'; limit: number; window_seconds: number }
  /** A reply to something the caller did not receive. Deliberately says no more than that. */
  | { code: 'no_such_message' }
  /** An answer to a reply the caller received. Only a message can be answered. */
  | { code: 'reply_to_reply' }
  | { code: 'already_replied' }
  /** The same message again, soon after the first. The first one stands. */
  | { code: 'duplicate' }
  /** The sender already has `limit` messages waiting for the owner. For a reply, its replies to `answers_to` count too. */
  | { code: 'too_many_waiting'; limit: number; answers_to?: BotId };

const notSaved = (why: Extract<SaveResult, { saved: false }>['why'], { kind, to }: StoredMessage): HubReason =>
  why === 'too_many_waiting'
    ? { code: 'too_many_waiting', limit: MAX_WAITING_PER_BOT, ...(kind === 'reply' ? { answers_to: to } : {}) }
    : { code: 'already_replied' };

/** What the sender is told. Reason codes only: which rule or which detector stays with the owner. */
export interface Receipt {
  status: 'delivered' | 'held' | 'blocked';
  reasons: string[];
  /** Present when the message was delivered or held. */
  message_id?: string;
  /** This message was sent before: `message_id` and `status` are those of the first one, and nothing more happened. */
  duplicate?: true;
  /** With `rate_limited`: when the sender may send again. */
  retry_after_seconds?: number;
}

const codes = (reasons: readonly { code: string }[]): string[] => [
  ...new Set(reasons.map((reason) => reason.code)),
];

const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length;

/** What a submission came to, and what was stored, if anything was. */
interface Finished {
  receipt: Receipt;
  stored?: StoredMessage;
}

interface Route {
  to: BotId | null;
  topic: Topic | null;
  in_reply_to?: string;
}

/** A submission that names nowhere to go. What was given in the place of a name is not kept. */
const NOWHERE: Route = { to: null, topic: null };

type Destination =
  /** `answered` is the message a reply answers. */
  | { to: BotId; topic: Topic; in_reply_to?: string; answered?: StoredMessage }
  /** It goes nowhere, for this reason. `route` is as much as may be logged. */
  | { refused: HubReason; route: Route };

/**
 * Where a submission is going. A message says. A reply goes back along the
 * message it answers, on that message's topic.
 */
async function destination(store: Store, caller: Caller, submission: Submission): Promise<Destination> {
  if (submission.kind === 'message') {
    const { to, topic } = submission;
    if (!isBotId(to) || !isTopic(topic)) return { refused: { code: 'invalid_request' }, route: NOWHERE };
    return { to, topic };
  }
  const id = submission.in_reply_to;
  const original = typeof id === 'string' && id.length <= MAX_ID_LENGTH ? await store.getMessage(id) : undefined;
  // Only the bot a message was delivered to may answer it.
  if (original?.to !== caller.id || original.state !== 'delivered') {
    return { refused: { code: 'no_such_message' }, route: NOWHERE };
  }
  const route = { to: original.from, topic: original.topic, in_reply_to: original.id };
  // Only a message can be answered. A reply runs back along the rule that
  // let the question through, free of its cap, so an answer to a reply
  // would open a line of talk no rule of the owner's covers.
  return original.kind === 'message' ? { ...route, answered: original } : { refused: { code: 'reply_to_reply' }, route };
}

export async function submit(
  deps: PipelineDeps,
  caller: Caller,
  submission: Submission,
): Promise<Receipt> {
  const at = deps.now().toISOString();
  const { kind } = submission;

  const event = (
    route: Route,
    outcome: DecisionEvent['outcome'],
    reasons: readonly HubReason[],
  ): DecisionEvent => ({
    type: 'decision',
    at,
    kind,
    from: caller.id,
    to: route.to,
    topic: route.topic,
    outcome,
    reasons: reasons as LogReason[],
    ...(route.in_reply_to === undefined ? {} : { in_reply_to: route.in_reply_to }),
  });

  const block = async (route: Route, reasons: readonly HubReason[]): Promise<Receipt> => {
    await deps.store.appendLog(event(route, 'block', reasons));
    return { status: 'blocked', reasons: codes(reasons) };
  };

  await sweepExpired(deps);

  let route: Route = NOWHERE;
  try {
    // Counted before anything else, so that every try counts, a broken one too.
    const limits = deps.rateLimits ?? DEFAULT_RATE_LIMITS;
    const taken = await take(deps.store, Date.parse(at), [
      { limit: limits.botPerMinute, subject: caller.id },
      { limit: limits.botPerHour, subject: caller.id },
    ]);
    if (!taken.ok) {
      const reasons: HubReason[] = [
        { code: 'rate_limited', limit: taken.limit.max, window_seconds: taken.limit.windowMs / 1000 },
      ];
      // Only the one that is logged is worth looking up: the log names its
      // receiver, if that is a bot of this hub.
      if (taken.first) {
        const going = await destination(deps.store, caller, submission);
        if (!('refused' in going) && (await deps.store.getBot(going.to)) !== undefined) route = going;
        await block(route, reasons);
      }
      const wait = Math.max(1, Math.ceil((taken.retryAt - Date.parse(at)) / 1000));
      return { status: 'blocked', reasons: codes(reasons), retry_after_seconds: wait };
    }

    const going = await destination(deps.store, caller, submission);
    if ('refused' in going) {
      ({ route } = going);
      return await block(route, [going.refused]);
    }
    const { to, topic, answered } = going;
    route = going;

    const { text } = submission;
    if (typeof text !== 'string') return await block(route, [{ code: 'invalid_request' }]);
    if (utf8Bytes(text) > deps.maxTextBytes) {
      return await block(route, [{ code: 'too_large', limit: deps.maxTextBytes }]);
    }
    if ((await deps.store.getBot(to)) === undefined) {
      return await block(route, [{ code: 'unknown_bot', bot: to }]);
    }

    // Steps 5 and 6, as one write: the text the decision returned, never the
    // text that was sent.
    const finish = async (decision: Decision): Promise<Finished> => {
      if (decision.outcome === 'block' || decision.text === undefined) {
        return { receipt: await block(route, decision.reasons) };
      }
      if (utf8Bytes(decision.text) > deps.maxTextBytes) {
        return { receipt: await block(route, [{ code: 'error' }]) };
      }
      const delivered = decision.outcome === 'allow';
      const message: StoredMessage = {
        id: deps.newId(),
        kind,
        from: caller.id,
        to,
        topic,
        text: decision.text,
        state: delivered ? 'delivered' : 'pending',
        sent_at: at,
        sender_reads_untrusted: await senderReadsUntrusted(deps, caller),
        ...(route.in_reply_to === undefined ? {} : { in_reply_to: route.in_reply_to }),
        // A held message is kept with why it was held and until when the
        // owner can answer it.
        ...(delivered
          ? {}
          : {
              held: {
                reasons: await reasonsToKeep(deps, decision.reasons, caller.id, to),
                expires_at: new Date(Date.parse(at) + deps.holdMs).toISOString(),
              },
            }),
      };
      const saved = await deps.store.saveMessage(
        message,
        { ...event(route, decision.outcome, decision.reasons), message_id: message.id },
        { waiting: MAX_WAITING_PER_BOT },
      );
      if (!saved.saved) return { receipt: await block(route, [notSaved(saved.why, message)]) };
      return {
        receipt: {
          status: delivered ? 'delivered' : 'held',
          reasons: codes(decision.reasons),
          message_id: message.id,
        },
        stored: message,
      };
    };

    // Rings, or tells the owner. Never while other messages wait their turn.
    const announce = async ({ receipt, stored }: Finished): Promise<Receipt> => {
      if (stored?.state === 'delivered' && deps.onDelivered !== undefined) {
        try {
          deps.onDelivered(stored);
        } catch {
          // The message is delivered and logged. Ringing is not part of the decision.
        }
      }
      if (stored?.state === 'pending' && deps.onHeld !== undefined) {
        try {
          await deps.onHeld(stored);
        } catch {
          // The message is held and logged. Telling the owner is not part of the decision.
        }
      }
      return receipt;
    };

    // Steps 2 to 4. `from` is the caller, whatever the text claims.
    const input = { kind, from: caller.id, to, topic, text };
    const decision = await decide(deps, input);
    // A yes or no that a rule lets back without the owner answers a question
    // that was counted, or that the owner allowed. One from before the rule was
    // written was neither, so its answer is decided again without that rule's leave.
    if (
      answered !== undefined &&
      answered.held === undefined &&
      decision.reasons.some((reason) => reason.code === 'without_approval') &&
      !(await wasCounted(deps.store, answered))
    ) {
      return await announce(await finish(await decide(deps, { ...input, question_not_counted: true })));
    }
    if (kind === 'reply' || decision.outcome === 'block') return await announce(await finish(decision));

    // Counting, looking for the same message and storing happen one message
    // at a time, so that two that arrive together cannot take the same last
    // place, or both be the first.
    const finished = await oneAtATime(deps.store, async (): Promise<Finished> => {
      // A rule may let a few questions a day pass without the owner. The
      // policy says so by holding the message with `daily_cap` until it is
      // told how many have passed.
      const capped = decision.reasons.some((reason) => reason.code === 'daily_cap');
      const passed = capped ? await countPassed(deps.store, caller.id, to, Date.parse(at) - DAY_MS) : 0;
      const decideAfter = async (count: number): Promise<Decision> =>
        capped ? decide(deps, { ...input, passed_without_approval: count }) : decision;

      // The same message again, if the rules of now decide it as they did the
      // first time. One the owner has allowed is not looked at: an approval is
      // for one message, so the next one like it is held again. Once the other
      // bot has written back on the topic, the first one is over: the same words
      // now ask anew, or answer something else, as a second "yes" does. Only
      // what was delivered counts, so this tells the sender nothing of an answer
      // that is held. One that took a place under the cap does not count against
      // itself.
      if (decision.text !== undefined) {
        const since = new Date(Date.parse(at) - DUPLICATE_MS).toISOString();
        for (const first of await deps.store.findSent({ from: caller.id, to, topic, text: decision.text }, since)) {
          const held = isWaiting(first, Date.parse(at));
          const passedAlone = first.state === 'delivered' && first.held === undefined;
          if (!held && !passedAlone) continue;
          if (await deps.store.heardBack(first.id)) continue;
          const again = await decideAfter(held ? passed : Math.max(0, passed - 1));
          if (again.outcome !== (held ? 'ask' : 'allow') || again.text !== first.text) continue;
          // The rules count it now and did not then: it is a new question, which
          // takes a place, so that its yes or no can come back.
          const counts = again.reasons.some((reason) => reason.code === 'without_approval');
          if (counts && !(await wasCounted(deps.store, first))) continue;
          await deps.store.appendLog({ ...event(route, 'block', [{ code: 'duplicate' }]), message_id: first.id });
          return {
            receipt: {
              status: held ? 'held' : 'delivered',
              reasons: codes(first.held?.reasons ?? again.reasons),
              message_id: first.id,
              duplicate: true,
            },
          };
        }
      }
      return finish(await decideAfter(passed));
    });
    return await announce(finished);
  } catch {
    // Something failed that should not have. Record a block. If even that
    // cannot be written, the error goes up and the caller gets no receipt.
    return block(route, [{ code: 'error' }]);
  }
}
