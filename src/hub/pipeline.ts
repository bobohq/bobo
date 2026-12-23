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

import { exposedOf, type BotId, type Decision, type Reason, type Topic } from '../policy';
import type { DecisionEvent, LogReason, SaveResult, Store, StoredMessage } from '../store';
import { expireHeld, MAX_WAITING_PER_BOT } from './approvals';
import { countPassed, DAY_MS, oneAtATime, wasCounted } from './cap';
import { decide, type DecideDeps } from './decide';
import type { Caller } from './keys';
import { isBotId, isTopic } from './names';
import { DEFAULT_RATE_LIMITS, take, type RateLimits } from './rate';

/** The largest message text, in UTF-8 bytes. */
export const DEFAULT_MAX_TEXT_BYTES = 16 * 1024;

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
   * Told the id of the bot a message was just delivered to, so its doorbell
   * can ring. Must return at once; what it does changes nothing here.
   */
  onDelivered?: (bot: BotId) => void;
  /** How often a bot may send. The defaults in rate.ts if absent. */
  rateLimits?: RateLimits;
}

/** How often, at most, a submission looks for held messages whose time is up. */
const SWEEP_EVERY_MS = 60 * 1000;

const lastSweep = new WeakMap<Store, number>();

/**
 * Ends the held messages whose time is up, so that the log says so even if
 * the owner never looks. It is housekeeping: it runs at most once a minute
 * for a store, and a failure here changes nothing for the message at hand. An
 * expired message can never be allowed, whether or not this has run.
 */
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
  | { code: 'already_replied' }
  /** The sender already has `limit` messages waiting for the owner. */
  | { code: 'too_many_waiting'; limit: number };

const notSaved = (why: Extract<SaveResult, { saved: false }>['why']): HubReason =>
  why === 'too_many_waiting' ? { code: 'too_many_waiting', limit: MAX_WAITING_PER_BOT } : { code: 'already_replied' };

/** What the sender is told. Reason codes only: which rule or which detector stays with the owner. */
export interface Receipt {
  status: 'delivered' | 'held' | 'blocked';
  reasons: string[];
  /** Present when the message was delivered or held. */
  message_id?: string;
}

const codes = (reasons: readonly HubReason[]): string[] => [
  ...new Set(reasons.map((reason) => reason.code)),
];

const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length;

interface Route {
  to: BotId | null;
  topic: Topic | null;
  in_reply_to?: string;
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

  let route: Route = { to: null, topic: null };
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
      if (taken.first) return await block(route, reasons);
      return { status: 'blocked', reasons: codes(reasons) };
    }

    // Where is it going? A message says. A reply goes back along the message
    // it answers, on that message's topic.
    let to: BotId;
    let topic: Topic;
    let answered: StoredMessage | undefined;
    if (submission.kind === 'message') {
      if (!isBotId(submission.to) || !isTopic(submission.topic)) {
        return await block(route, [{ code: 'invalid_request' }]);
      }
      ({ to, topic } = submission);
      route = { to, topic };
    } else {
      const id = submission.in_reply_to;
      const original =
        typeof id === 'string' && id.length <= MAX_ID_LENGTH
          ? await deps.store.getMessage(id)
          : undefined;
      // Only the bot a message was delivered to may answer it, and only a
      // message can be answered, not a reply.
      const answerable =
        original?.to === caller.id && original.state === 'delivered' && original.kind === 'message';
      if (!answerable) return await block(route, [{ code: 'no_such_message' }]);
      answered = original;
      to = original.from;
      ({ topic } = original);
      route = { to, topic, in_reply_to: original.id };
    }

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
    const finish = async (decision: Decision): Promise<Receipt> => {
      if (decision.outcome === 'block' || decision.text === undefined) {
        return block(route, decision.reasons);
      }
      if (utf8Bytes(decision.text) > deps.maxTextBytes) {
        return block(route, [{ code: 'error' }]);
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
                reasons: decision.reasons,
                expires_at: new Date(Date.parse(at) + deps.holdMs).toISOString(),
              },
            }),
      };
      const saved = await deps.store.saveMessage(
        message,
        { ...event(route, decision.outcome, decision.reasons), message_id: message.id },
        { waiting: MAX_WAITING_PER_BOT },
      );
      if (!saved.saved) return block(route, [notSaved(saved.why)]);

      if (delivered && deps.onDelivered !== undefined) {
        try {
          deps.onDelivered(message.to);
        } catch {
          // The message is delivered and logged. Ringing is not part of the decision.
        }
      }

      if (!delivered && deps.onHeld !== undefined) {
        try {
          await deps.onHeld(message);
        } catch {
          // The message is held and logged. Telling the owner is not part of the decision.
        }
      }

      return {
        status: delivered ? 'delivered' : 'held',
        reasons: codes(decision.reasons),
        message_id: message.id,
      };
    };

    // Steps 2 to 4. `from` is the caller, whatever the text claims.
    const input = { kind, from: caller.id, to, topic, text };
    const decision = await decide(deps, input);

    // A rule may let a few questions a day pass without the owner. The policy
    // says so by holding the message with `daily_cap` until it is told how
    // many have passed. Counting, deciding again and storing then happen one
    // message at a time, so that two cannot take the same last place.
    if (kind === 'message' && decision.reasons.some((reason) => reason.code === 'daily_cap')) {
      return await oneAtATime(deps.store, async () => {
        const passed = await countPassed(deps.store, caller.id, to, Date.parse(at) - DAY_MS);
        return finish(await decide(deps, { ...input, passed_without_approval: passed }));
      });
    }

    // A yes or no that a rule lets back without the owner answers a question
    // that was counted, or that the owner allowed. One from before the rule was
    // written was neither, so its answer is decided again without that rule's leave.
    if (
      answered !== undefined &&
      answered.held === undefined &&
      decision.reasons.some((reason) => reason.code === 'without_approval') &&
      !(await wasCounted(deps.store, answered))
    ) {
      return await finish(await decide(deps, { ...input, question_not_counted: true }));
    }
    return await finish(decision);
  } catch {
    // Something failed that should not have. Record a block. If even that
    // cannot be written, the error goes up and the caller gets no receipt.
    return block(route, [{ code: 'error' }]);
  }
}
