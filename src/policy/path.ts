// The path check: where strangers' words and private data can travel with
// nobody asked, and which routes are held because of it.
//
// The promise: private data, strangers' words and the power to act never meet
// across a route, or a chain of routes, without the owner being asked.
//
// How it is kept. A bot has what the rule file says it has, and also whatever
// other bots can pass on to it over routes that nobody is asked about. A route
// is held when its two bots together have all three. A held route passes
// nothing on by itself, because the owner sees the text.
//
// Which step of a chain is held, and why that one. The two things that travel
// are the words and the data. The power to act does not: a bot acts outside
// through another only by passing something to it. So the step that is held is
// one that touches a bot that can act, where the words and the data would come
// together. It is the last step before the way out. The bots behind it, which
// cannot act, go on talking freely, and the text the owner reads there is the
// text that would leave. For words and data to be together at a bot that can
// act, the later of the two has to arrive over some route, and that route has
// all three on it, so it is held. That is why no chain gets past.

import { strictest, waiving } from './matching';
import type { BotId, Reason } from './schema';
import type { CompiledRule, CompiledRules } from './validate';

/** One way something can pass from a bot to another. All of them can carry private data. */
interface Step {
  from: BotId;
  to: BotId;
  /** Whether it is free text, which can carry a stranger's instructions. An answer in a shape cannot. */
  words: boolean;
  /**
   * Whether it passes even on a route the path check holds: a question under
   * `without_approval`. The yes or no that comes back on such a route is what
   * the owner agreed to there, so it is not followed further.
   */
  waived: boolean;
}

/**
 * Bots that have something, each with the bot that passed it on (`undefined`
 * when the rule file says so of the bot itself).
 */
type Reached = ReadonlyMap<BotId, BotId | undefined>;

/** The steps out of each bot. */
type Steps = ReadonlyMap<BotId, readonly Step[]>;

/** What each bot may have by the time every free route has been used. */
export interface Travelled {
  /** The bots that may have read what strangers wrote. */
  words: Reached;
  /** The bots that may have private data. */
  data: Reached;
}

/** The rules between each sender and receiver. */
const byRoute = (rules: readonly CompiledRule[]): Map<BotId, Map<BotId, CompiledRule[]>> => {
  const routes = new Map<BotId, Map<BotId, CompiledRule[]>>();
  for (const rule of rules) {
    for (const from of new Set(rule.from)) {
      const receivers = routes.get(from) ?? new Map<BotId, CompiledRule[]>();
      routes.set(from, receivers);
      for (const to of new Set(rule.to)) {
        const between = receivers.get(to);
        if (between === undefined) receivers.set(to, [rule]);
        else between.push(rule);
      }
    }
  }
  return routes;
};

/**
 * Every step the rules leave open, before the path check: on at least one
 * topic, the strictest rule says allow. A message carries what its sender has.
 * An answer carries back what the answering bot has: in free text, words and
 * data; in a shape, only data, since a number can be a balance.
 */
const openSteps = (rules: CompiledRules): Steps => {
  const steps = new Map<BotId, Step[]>();
  const add = (step: Step): void => {
    const leaving = steps.get(step.from);
    if (leaving === undefined) steps.set(step.from, [step]);
    else leaving.push(step);
  };
  for (const [from, receivers] of byRoute(rules.rules)) {
    for (const [to, between] of receivers) {
      if (from === to) continue;
      // `undefined` stands for a topic no rule names: only rules for every topic cover it.
      // One rule on its own says the same on each of its topics, so one topic is enough.
      const topics = new Set(
        between.flatMap((rule): (string | undefined)[] =>
          between.length === 1 ? [rule.topics?.[0]] : [...(rule.topics ?? [undefined])],
        ),
      );
      let [open, freeAnswer, waived] = [false, false, false];
      for (const topic of topics) {
        const matched = between.filter(
          (rule) => rule.topics === undefined || (topic !== undefined && rule.topics.includes(topic)),
        );
        if (strictest(matched) !== 'allow') continue;
        if (waiving(matched) !== undefined) {
          waived = true;
          continue;
        }
        open = true;
        if (matched.every((rule) => rule.answer === undefined)) freeAnswer = true;
      }
      if (open || waived) {
        add({ from, to, words: true, waived });
        add({ from: to, to: from, words: freeAnswer, waived: false });
      }
    }
  }
  return steps;
};

/**
 * Follows something from the bots that have it, over the steps that let it
 * pass. It goes one step further at a time and takes the first bot by id where
 * several could have passed it on, so the order of the file changes nothing.
 */
const spread = (sources: readonly BotId[], steps: Steps, passes: (step: Step) => boolean): Reached => {
  const reached = new Map<BotId, BotId | undefined>(sources.map((bot) => [bot, undefined]));
  let latest = [...sources];
  while (latest.length > 0) {
    const next: BotId[] = [];
    for (const from of latest.sort()) {
      for (const step of steps.get(from) ?? []) {
        if (reached.has(step.to) || !passes(step)) continue;
        reached.set(step.to, from);
        next.push(step.to);
      }
    }
    latest = next;
  }
  return reached;
};

/** Whether either of two bots can act outside. */
const canAct = (rules: CompiledRules, a: BotId, b: BotId): boolean =>
  rules.bots.get(a)?.acts_outside === true || rules.bots.get(b)?.acts_outside === true;

/** Whether two bots together have a stranger's words, private data and the power to act. */
export const joinsAllThree = (rules: CompiledRules, { words, data }: Travelled, a: BotId, b: BotId): boolean =>
  (words.has(a) || words.has(b)) && (data.has(a) || data.has(b)) && canAct(rules, a, b);

/**
 * Where strangers' words and private data can travel with nobody asked.
 *
 * What travels decides which routes are held, and a held route stops what
 * travels. To settle that, the words go first, as far as they can: they stop
 * only at a route that is held whatever else happens, because one of its two
 * bots holds private data by the file and one acts. The data goes next, and
 * stops where it would meet the words beside a bot that can act. That may hold
 * a route the words had used, so both are followed again, until the words stop
 * at the same bots. A round can only take bots away from the words, never add
 * one, so it ends.
 */
export const travelled = (rules: CompiledRules): Travelled => {
  const steps = openSteps(rules);
  const having = (fact: 'reads_untrusted' | 'holds_sensitive'): BotId[] =>
    [...rules.bots].flatMap(([bot, facts]) => (facts[fact] ? [bot] : []));
  const readers = having('reads_untrusted');
  const holders = having('holds_sensitive');

  const holdsByFile = new Set(holders);
  let words = spread(
    readers,
    steps,
    ({ from, to, words: carried, waived }) =>
      carried && (waived || !((holdsByFile.has(from) || holdsByFile.has(to)) && canAct(rules, from, to))),
  );
  for (let round = 0; round <= rules.bots.size; round += 1) {
    const before = words;
    const data = spread(
      holders,
      steps,
      ({ from, to, waived }) => waived || !((before.has(from) || before.has(to)) && canAct(rules, from, to)),
    );
    words = spread(
      readers,
      steps,
      (step) => step.words && (step.waived || !joinsAllThree(rules, { words: before, data }, step.from, step.to)),
    );
    if (words.size === before.size) return { words, data };
  }
  // It cannot come to this. If it ever does, nothing is decided, and that blocks.
  throw new Error('the path check did not settle');
};

/**
 * For a held route, what one of its two bots has only because another bot can
 * pass it on. Empty when the rule file itself gives the two all three.
 */
export const passedOn = ({ words, data }: Travelled, from: BotId, to: BotId): Reason[] => {
  const reasons: Reason[] = [];
  for (const [what, reached] of [
    ['strangers_words', words],
    ['private_data', data],
  ] as const) {
    const having = [from, to].filter((bot) => reached.has(bot));
    // One of the two has it by the file: there is nothing to explain.
    if (having.some((bot) => reached.get(bot) === undefined)) continue;
    // Where one of them got it from the other, name the bot it came from before that.
    const receiver = having.find((bot) => !having.includes(reached.get(bot) ?? bot)) ?? having[0];
    const source = receiver === undefined ? undefined : reached.get(receiver);
    if (receiver === undefined || source === undefined) continue;
    reasons.push({ code: 'passed_on', what, from: source, to: receiver });
  }
  return reasons;
};
