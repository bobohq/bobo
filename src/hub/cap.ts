// The count behind a rule's `without_approval.per_day`: how many messages one
// bot sent another, in the last 24 hours, that passed the path check without
// the owner. The policy decides; the hub only counts, from its own log.
//
// A yes or no comes back under such a rule only to a question that was counted,
// or that the owner allowed. A question from before the rule was written was
// neither, and `wasCounted` finds that out, from the same log.
//
// A message that needs the count is decided and stored one at a time, so two
// that arrive together cannot both be counted as "one under the cap".

import type { BotId } from '../policy';
import type { LogEntry, Store, StoredMessage } from '../store';

/** The window `per_day` is counted over. */
export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How far before the window `countPassed` still reads. Only the hub writes
 * the log, one entry after another, and an entry carries the hub's clock from
 * when its submission began. So an entry can come after a newer one only by
 * the time one request takes, a few seconds at most. An hour leaves room for
 * that, and for a clock that is put right by a little.
 */
export const CLOCK_SLACK_MS = 60 * 60 * 1000;

/** How many log entries `countPassed` reads at a time. */
const PAGE = 200;

/**
 * How many messages from `from` to `to` passed without approval after `since`,
 * among `entries`. The entries may be in any order.
 */
export function passedWithoutApproval(
  entries: readonly LogEntry[],
  from: BotId,
  to: BotId,
  since: number,
): number {
  let passed = 0;
  for (const { event } of entries) {
    // Only a decision of the pipeline counts. A message the owner allowed is
    // logged as an approval, and passed with the owner, not without.
    if (event.type !== 'decision') continue;
    if (event.kind !== 'message' || event.outcome !== 'allow') continue;
    if (event.from !== from || event.to !== to) continue;
    if (!event.reasons.some((reason) => reason.code === 'without_approval')) continue;
    const at = Date.parse(event.at);
    // A time that cannot be read counts, so that it can never make room.
    if (Number.isNaN(at) || at > since) passed += 1;
  }
  return passed;
}

/**
 * The log's entries since a moment, newest first. It stops at the first entry
 * whose time is `CLOCK_SLACK_MS` or more before `since`: no entry before that
 * one can be from then or later. An entry whose time cannot be read does not
 * stop it.
 */
async function* newestFirst(store: Store, since: number): AsyncGenerator<LogEntry> {
  const stop = since - CLOCK_SLACK_MS;
  let before: number | undefined;
  for (;;) {
    const page = await store.readLogBackward(before === undefined ? { limit: PAGE } : { before, limit: PAGE });
    for (const entry of page) {
      const at = Date.parse(entry.event.at);
      if (!Number.isNaN(at) && at <= stop) return;
      yield entry;
    }
    const lowest = page.at(-1)?.seq;
    if (lowest === undefined || lowest <= 1) return;
    // A store that does not move back would keep this going for ever.
    if (before !== undefined && lowest >= before) throw new Error('the log did not move back');
    before = lowest;
  }
}

/**
 * The same count, read from the store's log. The work grows with the last
 * day's messages, not with every message the hub has ever logged.
 */
export async function countPassed(
  store: Store,
  from: BotId,
  to: BotId,
  since: number,
): Promise<number> {
  let passed = 0;
  for await (const entry of newestFirst(store, since)) passed += passedWithoutApproval([entry], from, to, since);
  return passed;
}

/**
 * Whether a delivered question was counted when it passed, by the entry in the
 * log that let it through. If there is no such entry, it was not.
 */
export async function wasCounted(store: Store, question: StoredMessage): Promise<boolean> {
  for await (const { event } of newestFirst(store, Date.parse(question.sent_at))) {
    if (event.type !== 'decision' || event.message_id !== question.id) continue;
    // The same question sent again is logged as blocked, under the id of the first.
    if (event.outcome !== 'allow') continue;
    return event.reasons.some((reason) => reason.code === 'without_approval');
  }
  return false;
}

const turns = new WeakMap<Store, Promise<unknown>>();

/** Runs `work` after every earlier `oneAtATime` call on the same store has finished. */
export function oneAtATime<T>(store: Store, work: () => Promise<T>): Promise<T> {
  const result = (turns.get(store) ?? Promise.resolve()).then(work);
  turns.set(
    store,
    result.catch(() => undefined),
  );
  return result;
}
