// Which rules cover a message, and what they say together.

import type { Outcome } from './schema';
import type { CompiledRule } from './validate';

const STRICTNESS: Record<Outcome, number> = { allow: 0, ask: 1, block: 2 };

/** The strictest decision among some rules: block over ask over allow. */
export const strictest = (rules: readonly CompiledRule[]): Outcome =>
  rules.reduce<Outcome>(
    (worst, rule) => (STRICTNESS[rule.decision] > STRICTNESS[worst] ? rule.decision : worst),
    'allow',
  );

/** The rules that cover a message from `from` to `to` on `topic`. */
export const covering = (
  rules: readonly CompiledRule[],
  from: string,
  to: string,
  topic: string,
): CompiledRule[] =>
  rules.filter(
    (rule) =>
      rule.from.includes(from) &&
      rule.to.includes(to) &&
      (rule.topics === undefined || rule.topics.includes(topic)),
  );

/**
 * The rule whose `without_approval` governs, if every rule that covers the
 * message has one: the rule with the lowest `per_day`. Otherwise `undefined`,
 * and the path check holds as usual.
 */
export const waiving = (matched: readonly CompiledRule[]): { rule: number; perDay: number } | undefined => {
  let lowest: { rule: number; perDay: number } | undefined;
  for (const rule of matched) {
    if (rule.decision !== 'allow' || rule.withoutApproval === undefined) return undefined;
    if (lowest === undefined || rule.withoutApproval < lowest.perDay) {
      lowest = { rule: rule.index, perDay: rule.withoutApproval };
    }
  }
  return lowest;
};
