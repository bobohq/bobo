// The count behind a rule's `without_approval.per_day`: how many messages one
// bot sent another, in the last 24 hours, that passed the path check without
// the owner. The policy decides; the hub only counts, from its own log.
//
// A message that needs the count is decided and stored one at a time, so two
// that arrive together cannot both be counted as "one under the cap".

import type { BotId } from '../policy';
import type { LogEntry, Store } from '../store';

/** The window `per_day` is counted over. */
export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How many messages from `from` to `to` passed without approval after `since`.
 * The whole log is read: an entry is never trusted to be in time order.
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
