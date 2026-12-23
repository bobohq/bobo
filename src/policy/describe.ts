// A rule file in plain words, and what changes between two of them.
//
// When a bot suggests new rules, the owner must read what would change in
// the hub's words, not in the bot's: a bot could describe a wide-open door
// as a small fix. So the hub turns each file into sentences of its own, one
// per thing the file says, and compares the two lists. A sentence names bots
// by id, with the owner's name for a bot in brackets after it. In a
// comparison those are the names in use now, which the owner accepted: a name
// that the new file brings shows only in the sentence that says so.
//
// One sentence per sender, receiver and topic, so a change to one topic in a
// list of five shows as that one topic. A sentence says what a rule says,
// not what the hub will decide: the path check and the content check still
// run on every message.

import { readsLike, takenBy } from './bot-name';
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
  /**
   * A bot that would take the name or the id another bot goes by now, in the
   * hub's words. Apart from `widens`: no decision changes, but the owner could
   * take one bot for the other.
   */
  warnings: string[];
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

/** A sentence, with what it is compared by. */
interface Sentence extends Statement {
  /** The sentence with ids only, so that a new name for a bot does not make every sentence about it new. */
  key: string;
  /** Says only what a bot is called. It decides nothing, so it never counts as letting more through. */
  label: boolean;
}

/** Writes a bot into a sentence: its id, or its id with its name. */
type Who = (bot: BotId) => string;

const byId: Who = (bot) => bot;

/** The id first, then the owner's name for it. A name holds no round brackets, so it cannot end them. */
export const withName = (bot: BotId, name: string | undefined): string =>
  name === undefined ? bot : `${bot} (${name})`;

function factsText(bot: string, facts: RiskFacts): string {
  return [
    `${bot}:`,
    facts.reads_untrusted ? "reads strangers' words," : "reads no strangers' words,",
    facts.holds_sensitive ? 'holds something sensitive,' : 'holds nothing sensitive,',
    facts.acts_outside ? 'acts outside.' : 'does not act outside.',
  ].join(' ');
}

/** Every sentence for a rule file, in the order the file says them, each once. */
function sentencesOf(rules: CompiledRules, names: ReadonlyMap<BotId, string>): Sentence[] {
  const seen = new Set<string>();
  const out: Sentence[] = [];
  const say = (sentence: (who: Who) => string, opens: boolean, label = false): void => {
    const key = sentence(byId);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ key, text: sentence((bot) => withName(bot, names.get(bot))), opens, label });
  };

  // A bot's facts decide what the path check holds, so a change to them is
  // shown. They hold things back, so removing one can let more through.
  for (const [bot, facts] of rules.bots) say((who) => factsText(who(bot), facts), false);

  // What a bot is called. A label, so it stands beside the bare id.
  for (const [bot, name] of rules.names) say(() => `${bot} is shown with the name "${name}".`, false, true);

  for (const rule of rules.rules) {
    const topics = rule.topics === undefined ? [undefined] : rule.topics;
    for (const from of rule.from) {
      for (const to of rule.to) {
        for (const topic of topics) {
          const on = topic === undefined ? 'on any topic' : `on "${topic}"`;
          const parts = [`${on}: ${OUTCOME[rule.decision]}.`];
          if (rule.answer !== undefined) parts.push(ANSWER[rule.answer]);
          if (rule.withoutApproval !== undefined) {
            parts.push(`Up to ${String(rule.withoutApproval)} a day pass without asking you.`);
          }
          say((who) => `${who(from)} may send to ${who(to)} ${parts.join(' ')}`, rule.decision !== 'block');
        }
      }
    }
  }

  for (const [bot, kinds] of rules.neverLeaves) {
    for (const kind of kinds) say((who) => `${DATA[kind]} never leaves ${who(bot)}.`, false);
  }

  say(
    () =>
      rules.unlistedPair === 'ask'
        ? 'A message between two listed bots that no rule covers waits for you.'
        : 'A message between two listed bots that no rule covers is blocked.',
    rules.unlistedPair === 'ask',
  );
  return out;
}

const statement = ({ text, opens }: Sentence): Statement => ({ text, opens });

/** Every statement a rule file makes. Throws `InvalidRules` for a file the check refuses. */
export const describeRuleFile = (value: unknown): Statement[] => {
  const rules = compile(value);
  return sentencesOf(rules, rules.names).map(statement);
};

/** Every bot of `to` that is newly called what another bot of `from` goes by. */
function takeovers(from: CompiledRules, to: CompiledRules): string[] {
  const taken = takenBy(from.bots.keys(), from.names);
  const out: string[] = [];
  for (const id of to.bots.keys()) {
    if (!from.bots.has(id)) {
      const other = readsLike(id, id, taken);
      if (other !== undefined) out.push(`${id} is a new bot, and its id reads like what ${other} goes by now.`);
    }
    const name = to.names.get(id);
    if (name === undefined || name === from.names.get(id)) continue;
    const other = readsLike(name, id, taken);
    if (other !== undefined) out.push(`${id} would be shown with a name that reads like what ${other} goes by now.`);
  }
  return out;
}

/**
 * What changes from `before` to `after`, in the hub's words. `before` may be
 * `undefined` when there is no rule file yet. Throws `InvalidRules` if
 * `after` is not a valid rule file.
 *
 * A name that is added, changed or removed is listed like anything else, but
 * does not count as widening: no decision looks at a name, and a warning that
 * rang for every new name would soon not be read. A name that another bot goes
 * by now is pointed out in `warnings`: the new file alone does not show that it
 * was that bot's.
 */
export function compareRuleFiles(before: unknown, after: unknown): RuleChanges {
  const to = compile(after);
  let from: CompiledRules | undefined;
  if (before !== undefined) {
    try {
      from = compile(before);
    } catch {
      // A file in use that can no longer be read allows nothing: compare with nothing.
      from = undefined;
    }
  }
  const names = from?.names ?? new Map<BotId, string>();
  const next = sentencesOf(to, names);
  const previous = from === undefined ? [] : sentencesOf(from, names);
  const had = new Set(previous.map((s) => s.key));
  const has = new Set(next.map((s) => s.key));
  const added = next.filter((s) => !had.has(s.key));
  const removed = previous.filter((s) => !has.has(s.key));
  return {
    added: added.map(statement),
    removed: removed.map(statement),
    widens: added.some((s) => !s.label && s.opens) || removed.some((s) => !s.label && !s.opens),
    warnings: from === undefined ? [] : takeovers(from, to),
  };
}
