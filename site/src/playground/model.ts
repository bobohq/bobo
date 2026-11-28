// What the playground knows about a rule file and the messages it plays, and
// the words the page uses for what the policy engine decides.
//
// A scenario is a rule file, a name for each of its bots, and messages a
// visitor can send. The front page's demo is one scenario (demo.ts); each
// cookbook recipe is another (../cookbook/load.ts). Nothing here says how a
// message ends: every outcome the page shows starts at judgeUnder(), which
// calls the real evaluate() from src/policy.
//
// Nothing here touches the page, so the tests in test/ run the same code the
// playground runs.

import { PRODUCT_NAME } from '../../../src/hub/brand';
import {
  evaluate,
  type Decision,
  type DetectorName,
  type Evaluation,
  type Outcome,
  type Rule,
  type RuleFile,
} from '../../../src/policy/index';

/** A message or reply between two bots of a scenario. */
export type Message = Evaluation;

/** The name the page shows for each bot, by its id in the rule file. */
export type Names = Readonly<Record<string, string>>;

/** A bot as the map shows it. */
export interface BotView {
  id: string;
  name: string;
  /** The small line under the name. */
  does: string;
}

/** A message a visitor can send with one click. How it ends is not written here: the engine decides. */
export interface Ready {
  id: string;
  /** What the button says. */
  label: string;
  message: Message;
}

/**
 * A stranger writes to a bot on that bot's own channel, which never crosses
 * the hub. The bot, tricked, sends `message`. If it is delivered, the receiver
 * answers with `reply`.
 */
export interface Trick {
  stranger: string;
  message: Message;
  reply: Message;
  /** The line under the map while the reply is on its way. */
  saying: string;
}

/** Everything the map needs to play one rule file. */
export interface Scenario {
  id: string;
  title: string;
  /** The rule file the map starts with. Clicking a signal changes a copy, never this. */
  rules: RuleFile;
  /** The bots, in the order of the rule file. */
  bots: readonly BotView[];
  messages: readonly Ready[];
  trick?: Trick;
}

export const namesOf = (scenario: Scenario): Names =>
  Object.fromEntries(scenario.bots.map((bot) => [bot.id, bot.name]));

/* ---------- Lines ---------- */

/**
 * A line on the map: one rule, between one sender and one receiver. Rules
 * between the same two bots run side by side, each in its own lane.
 */
export interface Line {
  id: string;
  /** The rule's position in the rule file, counting from 0. */
  rule: number;
  from: string;
  to: string;
  /** Which lane of `lanes` this line runs in, counting from 0. */
  lane: number;
  lanes: number;
}

const each = (value: string | readonly string[]): readonly string[] =>
  typeof value === 'string' ? [value] : value;

const pairKey = (a: string, b: string): string => [a, b].sort().join(' ');

/** The lines of a rule file, in the order of its rules. */
export const linesOf = (rules: RuleFile): Line[] => {
  const found = rules.rules.flatMap((rule, index) =>
    each(rule.from).flatMap((from) =>
      each(rule.to).map((to) => ({ id: `r${String(index)}-${from}-${to}`, rule: index, from, to })),
    ),
  );
  const lanes = new Map<string, number>();
  const placed = found.map((line) => {
    const key = pairKey(line.from, line.to);
    const lane = lanes.get(key) ?? 0;
    lanes.set(key, lane + 1);
    return { ...line, lane };
  });
  return placed.map((line) => ({ ...line, lanes: lanes.get(pairKey(line.from, line.to)) ?? 1 }));
};

/** The same rule file with one rule's decision changed. */
export const withDecision = (rules: RuleFile, rule: number, decision: Outcome): RuleFile => ({
  ...rules,
  rules: rules.rules.map((one, index) => (index === rule ? { ...one, decision } : one)),
});

const covers = (rule: Rule | undefined, topic: string): boolean =>
  rule !== undefined && (rule.topics === undefined || rule.topics.includes(topic));

/**
 * The line a message travels along. A reply runs back along the line of the
 * message it answers. A message that no rule covers runs along any line between
 * the two bots, and `undefined` means there is none: it goes straight across.
 * This only says where the message is drawn. What happens to it is the engine's.
 */
export const lineOf = (rules: RuleFile, lines: readonly Line[], message: Message): Line | undefined => {
  const [asker, answerer] =
    message.kind === 'reply' ? [message.to, message.from] : [message.from, message.to];
  const along = lines.filter((line) => line.from === asker && line.to === answerer);
  return (
    along.find((line) => covers(rules.rules[line.rule], message.topic)) ??
    along[0] ??
    lines.find((line) => line.from === answerer && line.to === asker)
  );
};

/** The question a line's sender asks when its signal is clicked: the first ready-made message its rule covers. */
export const questionOn = (scenario: Scenario, rules: RuleFile, line: Line): Message | undefined =>
  scenario.messages.find(
    ({ message }) =>
      message.kind === 'message' &&
      message.from === line.from &&
      message.to === line.to &&
      covers(rules.rules[line.rule], message.topic),
  )?.message;

/* ---------- Decisions ---------- */

/** One message at the hub: the rules it met and what the engine decided. */
export interface Hop {
  message: Message;
  rules: RuleFile;
  decision: Decision;
  names: Names;
}

/** Puts one message through the policy engine, under a rule file. */
export const judgeUnder = (rules: RuleFile, message: Message, names: Names = {}): Hop => ({
  message,
  rules,
  decision: evaluate(rules, message),
  names,
});

const nameIn = (names: Names, id: string): string =>
  Object.hasOwn(names, id) ? (names[id] ?? 'A bot') : 'A bot';

/** Each detector in the page's words: one, and many. */
const DETECTOR_WORDS: Record<DetectorName, readonly [string, string]> = {
  card_number: ['Card number', 'Card numbers'],
  bank_account: ['Bank account number', 'Bank account numbers'],
  api_key: ['API key', 'API keys'],
  one_time_code: ['One-time code', 'One-time codes'],
  id_number: ['ID number', 'ID numbers'],
};

const hasReason = (decision: Decision, code: Decision['reasons'][number]['code']): boolean =>
  decision.reasons.some((reason) => reason.code === code);

/** What the line's own rule says, before the path check. */
const ruleSays = (hop: Hop): Outcome | undefined => {
  for (const reason of hop.decision.reasons) {
    if (reason.code === 'rule') return hop.rules.rules[reason.rule]?.decision;
  }
  return undefined;
};

/** What the detectors took out of the delivered text. */
const removedFrom = (decision: Decision): DetectorName[] =>
  decision.reasons.flatMap((reason) => (reason.code === 'redacted' ? [reason.detector] : []));

/** Why two bots trip the path check, in the page's words: who reads strangers and who holds secrets. */
const riskOf = (hop: Hop): string => {
  const { message, rules, names } = hop;
  const pair = [message.from, message.to] as const;
  const reader = pair.find((bot) => rules.bots[bot]?.reads_untrusted === true) ?? message.from;
  const holder = pair.find((bot) => rules.bots[bot]?.holds_sensitive === true) ?? message.to;
  if (reader !== holder) {
    return `${nameIn(names, reader)} reads strangers and ${nameIn(names, holder)} holds secrets.`;
  }
  const actor = pair.find((bot) => bot !== reader) ?? reader;
  return `${nameIn(names, reader)} reads strangers and holds secrets, and ${nameIn(names, actor)} acts for you.`;
};

/** What the approval card shows for a held message. */
export interface Approval {
  /** The request, with the text exactly as the engine would deliver it. */
  text: string;
  /** Why it is held. */
  why: string;
  /** The line under the map while the card waits. */
  caption: string;
}

/** The approval card for a message the engine holds. `undefined` if it is not held. */
export const approvalOf = (hop: Hop): Approval | undefined => {
  const { message, decision, names } = hop;
  if (decision.outcome !== 'ask' || decision.text === undefined) return undefined;

  const verb = message.kind === 'reply' ? 'wants to answer' : 'wants to ask';
  const text = `${nameIn(names, message.from)} ${verb} ${nameIn(names, message.to)}: “${decision.text}”`;

  if (!hasReason(decision, 'path_check')) {
    return { text, why: 'Your rule says ask.', caption: `Held. ${PRODUCT_NAME} is asking you.` };
  }

  // The path check: together the two bots read strangers, hold secrets and act outside.
  const risk = riskOf(hop);
  if (ruleSays(hop) === 'allow') {
    return {
      text,
      why: `This line is open, but ${risk}`,
      caption: `Held. The line is open, but together these two hold all three powers. ${PRODUCT_NAME} asks you first.`,
    };
  }
  return {
    text,
    why: `Your rule says ask. ${risk}`,
    caption: `Held. ${PRODUCT_NAME} is asking you.`,
  };
};

/** The owner's answer to an approval card. No answer in time is `timeout`. */
export type Answer = 'yes' | 'no' | 'timeout';

export type Stamp = 'passed' | 'held' | 'refused';

/** How one message ends on the page. */
export interface Shown {
  stamp: Stamp;
  /** The small line under the log entry. */
  note: string;
  /** The line under the map. */
  caption: string;
  /** Whether the message reached the receiver. */
  delivered: boolean;
  /** Whether the detectors took something out of what was delivered. */
  redacted: boolean;
}

/**
 * How a message ends, from the engine's decision and, for a held message, the
 * owner's answer. A held message with no answer stays held.
 */
export const settle = (hop: Hop, answer: Answer = 'timeout'): Shown => {
  const { decision, names } = hop;
  const refused = (note: string, caption: string): Shown => ({
    stamp: 'refused',
    note,
    caption,
    delivered: false,
    redacted: false,
  });

  if (decision.outcome === 'block') {
    for (const reason of decision.reasons) {
      if (reason.code === 'never_leaves') {
        const [one, many] = DETECTOR_WORDS[reason.detector];
        return refused(
          `${one} never leaves`,
          `Refused. ${many} never leave ${nameIn(names, reason.bot)}.`,
        );
      }
    }
    if (hasReason(decision, 'answer_shape')) {
      return refused('Answer does not fit', 'Refused. The answer is not in the form the rule allows.');
    }
    if (hasReason(decision, 'rule')) return refused('Line closed', 'Refused. That line is closed.');
    return refused('No rule allows it', 'Refused. Nothing passes without a rule.');
  }

  if (decision.outcome === 'ask' && answer !== 'yes') {
    if (answer === 'no') return refused('You said no', 'Refused. You said no.');
    return {
      stamp: 'held',
      note: 'Waiting for you',
      caption: 'Held. Nothing moves until you answer.',
      delivered: false,
      redacted: false,
    };
  }

  const removed = removedFrom(decision).map((detector) => DETECTOR_WORDS[detector][0]);
  const approved = decision.outcome === 'ask';
  const base = approved
    ? { note: 'You allowed it', caption: 'Passed. You allowed it.' }
    : { note: 'Line open', caption: 'Passed. That line is open.' };
  if (removed.length === 0) return { stamp: 'passed', ...base, delivered: true, redacted: false };
  const what = removed.join(', ');
  return {
    stamp: 'passed',
    note: `${what} removed`,
    caption: `Passed, with this removed: ${what.toLowerCase()}.`,
    delivered: true,
    redacted: true,
  };
};

/* ---------- The rule file, written out ---------- */

const list = (value: string | readonly string[]): string =>
  typeof value === 'string' ? value : `[${value.join(', ')}]`;

/**
 * The rule file as the owner would write it, one block of text per top-level
 * field. Every value in it is a bot id, a topic, a detector name or a fixed
 * word, so nothing needs quoting.
 */
export const ruleFileBlocks = (rules: RuleFile): string[] => {
  const bots = Object.entries(rules.bots).map(
    ([id, facts]) =>
      `  ${id}:\n` +
      `    reads_untrusted: ${String(facts.reads_untrusted)}\n` +
      `    holds_sensitive: ${String(facts.holds_sensitive)}\n` +
      `    acts_outside: ${String(facts.acts_outside)}`,
  );
  const lines = rules.rules.map((rule) =>
    [
      `  - from: ${list(rule.from)}`,
      `    to: ${list(rule.to)}`,
      ...(rule.topics === undefined ? [] : [`    topics: ${list(rule.topics)}`]),
      ...(rule.answer === undefined ? [] : [`    answer: ${rule.answer}`]),
      `    decision: ${rule.decision}`,
    ].join('\n'),
  );
  const blocks = [`bots:\n${bots.join('\n')}`, `rules:\n${lines.join('\n')}`];
  if (rules.never_leaves !== undefined) {
    const kept = Object.entries(rules.never_leaves).map(([id, kinds]) => `  ${id}: ${list(kinds)}`);
    blocks.push(`never_leaves:\n${kept.join('\n')}`);
  }
  if (rules.defaults?.unlisted_pair !== undefined) {
    blocks.push(`defaults:\n  unlisted_pair: ${rules.defaults.unlisted_pair}`);
  }
  return blocks;
};
