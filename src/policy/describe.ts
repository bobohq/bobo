// A rule file in plain words, and what changes between two of them.
//
// When a bot suggests new rules, the owner must read what would change in
// the hub's words, not in the bot's: a bot could describe a wide-open door
// as a small fix. So the hub turns each file into sentences of its own, one
// per thing the file says, and compares the two lists. Every name in a
// sentence is a bot id or a topic that the rule-file check already accepted.
//
// One sentence per sender, receiver and topic, so a change to one topic in a
// list of five shows as that one topic. A sentence says what a rule says,
// not what the hub will decide: the path check and the content check still
// run on every message.

import type { AnswerShape, BotId, DetectorName, Outcome, RiskFacts } from './schema';
import { compile, type CompiledRules } from './validate';

export interface Statement {
  /** The hub's sentence. */
  text: string;
  /**
   * Whether this lets something through. Adding one, or removing one that
   * does not, lets more through than before.
   */
  opens: boolean;
}

export interface RuleChanges {
  added: Statement[];
  removed: Statement[];
  /** Whether the new file lets through anything the old one did not, or holds back less. */
  widens: boolean;
}

const OUTCOME: Record<Outcome, string> = {
  allow: 'it goes through',
  ask: 'you say yes first',
  block: 'it is blocked',
};

const ANSWER: Record<AnswerShape, string> = {
  'yes-no': 'The answer can only be yes or no.',
  number: 'The answer can only be one number.',
  'time-window': 'The answer can only be a time, like 14:00-16:00.',
};

const DATA: Record<DetectorName, string> = {
  card_number: 'A card number',
  bank_account: 'A bank account number',
  api_key: 'An API key',
  one_time_code: 'A one-time code',
  id_number: 'An ID number',
};

function factsText(bot: BotId, facts: RiskFacts): string {
  return [
    `${bot}:`,
    facts.reads_untrusted ? "reads strangers' words," : "reads no strangers' words,",
    facts.holds_sensitive ? 'holds something sensitive,' : 'holds nothing sensitive,',
    facts.acts_outside ? 'acts outside.' : 'does not act outside.',
  ].join(' ');
}

/** Every statement a rule file makes, in the order the file makes them, each once. */
export function describeCompiled(rules: CompiledRules): Statement[] {
  const seen = new Set<string>();
  const out: Statement[] = [];
  const say = (text: string, opens: boolean): void => {
    if (seen.has(text)) return;
    seen.add(text);
    out.push({ text, opens });
  };

  // A bot's facts decide what the path check holds, so a change to them is
  // shown. They hold things back, so removing one can let more through.
  for (const [bot, facts] of rules.bots) say(factsText(bot, facts), false);

  for (const rule of rules.rules) {
    const topics = rule.topics === undefined ? [undefined] : rule.topics;
    for (const from of rule.from) {
      for (const to of rule.to) {
        for (const topic of topics) {
          const on = topic === undefined ? 'on any topic' : `on "${topic}"`;
          const parts = [`${from} may send to ${to} ${on}: ${OUTCOME[rule.decision]}.`];
          if (rule.answer !== undefined) parts.push(ANSWER[rule.answer]);
          if (rule.withoutApproval !== undefined) {
            parts.push(`Up to ${String(rule.withoutApproval)} a day pass without asking you.`);
          }
          say(parts.join(' '), rule.decision !== 'block');
        }
      }
    }
  }

  for (const [bot, kinds] of rules.neverLeaves) {
    for (const kind of kinds) say(`${DATA[kind]} never leaves ${bot}.`, false);
  }

  say(
    rules.unlistedPair === 'ask'
      ? 'A message between two listed bots that no rule covers waits for you.'
      : 'A message between two listed bots that no rule covers is blocked.',
    rules.unlistedPair === 'ask',
  );
  return out;
}

/** Every statement a rule file makes. Throws `InvalidRules` for a file the check refuses. */
export const describeRuleFile = (value: unknown): Statement[] => describeCompiled(compile(value));

/**
 * What changes from `before` to `after`, in the hub's words. `before` may be
 * `undefined` when there is no rule file yet. Throws `InvalidRules` if
 * `after` is not a valid rule file.
 */
export function compareRuleFiles(before: unknown, after: unknown): RuleChanges {
  const next = describeRuleFile(after);
  let previous: Statement[] = [];
  if (before !== undefined) {
    try {
      previous = describeRuleFile(before);
    } catch {
      // A file in use that can no longer be read allows nothing: compare with nothing.
      previous = [];
    }
  }
  const had = new Set(previous.map((statement) => statement.text));
  const has = new Set(next.map((statement) => statement.text));
  const added = next.filter((statement) => !had.has(statement.text));
  const removed = previous.filter((statement) => !has.has(statement.text));
  return {
    added,
    removed,
    widens: added.some((s) => s.opens) || removed.some((s) => !s.opens),
  };
}
