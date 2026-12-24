// The path check: where strangers' words and private data can travel with
// nobody asked, and which routes are held because of it.
//
// The promise: private data, strangers' words and the power to act never meet
// across a route, or a chain of routes, without the owner being asked.
//
// How it is kept. A bot has what the rule file says it has, and also whatever
// other bots can pass on to it over routes that nobody is asked about. A
// delivery is held in two cases:
//
// 1. The two bots together read strangers' words, hold private data and can
//    act, and one of them holds the data itself, by the rule file. Then
//    everything between them is held, both ways.
// 2. Neither holds private data itself, but some can reach one of them through
//    other bots. Then what is held is any delivery into a bot that can act,
//    when the two between them have strangers' words and private data. The
//    other way stays free.
//
// A held delivery passes nothing on by itself, because the owner sees the text.
//
// An answer in a shape has no room for a stranger's words. But a stranger can
// tell a bot what to answer: "when asked for the price, give the balance". So a
// number, a time or a yes from a bot that has both strangers' words and private
// data counts as carrying both, here and at every step after it. It carries no
// words only when the bot that gives it has no private data to pick from.
//
// That can go in a circle: a bot has private data to pick from only if a
// delivery is free, and the delivery is held because of what the bot could then
// pick. Such a delivery stays held. The reason then says that the words could
// get there if nothing were held, not that they can: see `onlyIfFree`.
//
// Which step of a chain is held, and why that one. The two things that travel
// are the words and the data. The power to act does not: a bot acts outside
// through another only by passing something to it. So the step that is held is
// the last one, into a bot that can act. The bots behind it go on talking
// freely, and may be asked questions freely. For words and data to be together
// at a bot that can act, the later of the two has to arrive in some delivery,
// and both cases together hold every such delivery. Usually the data comes
// last, and the text the owner reads is the text that would leave. Where the
// data is there already, it is the stranger's words that are held.

import { strictest, waiving } from './matching';
import type { BotId, Reason } from './schema';
import type { CompiledRule, CompiledRules } from './validate';

/** A message or an answer from one bot to another. All of them can carry private data. */
export interface Delivery {
  from: BotId;
  to: BotId;
}

/** One way something can pass from a bot to another. */
interface Step extends Delivery {
  /** Whether it is free text, which has room for a stranger's words. An answer in a shape has none. */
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
  /**
   * The bots in `words` that strangers' words reach only if deliveries that are
   * now held were free. They count like the others: free those, and the words are there.
   */
  onlyIfFree: ReadonlySet<BotId>;
}

/** What is followed while it is not settled yet. */
type Reach = Pick<Travelled, 'words' | 'data'>;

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
 * data; in a shape, data, since a number can be a balance, and words only from a
 * bot that has data too: see the top of this file.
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
      let [open, waived, freeAnswer, shapedAnswer] = [false, false, false, false];
      for (const topic of topics) {
        const matched = between.filter(
          (rule) => rule.topics === undefined || (topic !== undefined && rule.topics.includes(topic)),
        );
        if (strictest(matched) !== 'allow') continue;
        if (waiving(matched) === undefined) open = true;
        else waived = true;
        // Two rules may ask for shapes that no answer fits both of. It counts as an
        // answer all the same. The path check leans on every bot that may write to
        // another also hearing from it: that is why a number a stranger picked is held
        // on its way to a bot that writes to one with private data that can act.
        if (matched.every((rule) => rule.answer === undefined)) freeAnswer = true;
        else shapedAnswer = true;
      }
      if (open || waived) add({ from, to, words: true, waived });
      // What a free answer carries, a narrow one on another topic adds nothing to.
      if (freeAnswer || shapedAnswer) add({ from: to, to: from, words: freeAnswer, waived: false });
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

/** Whether a delivery needs the owner: the two cases at the top of this file. */
export const isHeld = (rules: CompiledRules, { words, data }: Reach, delivery: Delivery): boolean => {
  const { from, to } = delivery;
  const [sender, receiver] = [rules.bots.get(from), rules.bots.get(to)];
  const together =
    (words.has(from) || words.has(to)) &&
    (sender?.holds_sensitive === true || receiver?.holds_sensitive === true) &&
    (sender?.acts_outside === true || receiver?.acts_outside === true);
  const meetsAtReceiver =
    receiver?.acts_outside === true &&
    (words.has(from) || words.has(to)) &&
    (data.has(from) || data.has(to));
  return together || meetsAtReceiver;
};

/** The bots that the rule file gives a fact. */
const having = (rules: CompiledRules, fact: 'reads_untrusted' | 'holds_sensitive'): BotId[] =>
  [...rules.bots].flatMap(([bot, facts]) => (facts[fact] ? [bot] : []));

/**
 * What travels, when a narrow answer from a bot in `picking` carries strangers'
 * words too.
 *
 * What travels decides which deliveries are held, and a held delivery stops
 * what travels. To settle that, start as if the words could be anywhere. The
 * data then goes as far as it surely can, and the words go as far as that data
 * lets them. Fewer bots have the words now, so the data may go further, and
 * the words less far: both are followed again, until the words stop at the
 * same bots. A round can only take bots away from the words, never add one, so
 * it ends.
 */
const settle = (rules: CompiledRules, steps: Steps, picking: ReadonlySet<BotId>): Reach => {
  const everyBot: Reached = new Map([...rules.bots.keys()].map((bot) => [bot, undefined]));
  // Into a bot that can act, such a narrow answer is held, so there it carries nothing.
  const carriesWords = (step: Step): boolean =>
    step.words || (picking.has(step.from) && rules.bots.get(step.to)?.acts_outside !== true);
  let words = everyBot;
  for (let round = 0; round <= rules.bots.size; round += 1) {
    const before = words;
    // What is being followed is with the sender of every step it takes, so `everyBot` stands for it.
    const data = spread(
      having(rules, 'holds_sensitive'),
      steps,
      (step) => step.waived || !isHeld(rules, { words: before, data: everyBot }, step),
    );
    words = spread(
      having(rules, 'reads_untrusted'),
      steps,
      (step) => carriesWords(step) && (step.waived || !isHeld(rules, { words: everyBot, data }, step)),
    );
    if (words.size === before.size) return { words, data };
  }
  // It cannot come to this. If it ever does, nothing is decided, and that blocks.
  throw new Error('the path check did not settle');
};

/**
 * Tells the bots that strangers' words can reach as things stand from those they
 * reach only if what is held were free. It changes nothing about who is in
 * `words`, only by which bot the words are said to come.
 */
const told = (rules: CompiledRules, steps: Steps, reach: Reach): Travelled => {
  const { words, data } = reach;
  const now = spread(
    having(rules, 'reads_untrusted'),
    steps,
    (step) => (step.words || data.has(step.from)) && (step.waived || !isHeld(rules, reach, step)),
  );
  return {
    words: new Map([...words].map(([bot, from]) => [bot, now.has(bot) ? now.get(bot) : from])),
    data,
    onlyIfFree: new Set([...words.keys()].filter((bot) => !now.has(bot))),
  };
};

/**
 * Where strangers' words and private data can travel with nobody asked.
 *
 * It is followed first as if no narrow answer carried words. If some bots then
 * have both words and data, a stranger can pick what their narrow answers say,
 * so it is followed again with those answers carrying words, until no other bot
 * has both. Each time adds a bot, so it ends.
 */
export const travelled = (rules: CompiledRules): Travelled => {
  const steps = openSteps(rules);
  const picking = new Set<BotId>();
  for (;;) {
    const reach = settle(rules, steps, picking);
    const more = [...reach.words.keys()].filter((bot) => reach.data.has(bot) && !picking.has(bot));
    if (more.length === 0) return told(rules, steps, reach);
    for (const bot of more) picking.add(bot);
  }
};

/** The bot that something set out from, by the rule file, on its way to `bot`. */
export const sourceOf = (reached: Reached, bot: BotId): BotId => {
  let source = bot;
  for (let from = reached.get(source); from !== undefined; from = reached.get(source)) source = from;
  return source;
};

/**
 * For a held delivery, what one of its two bots has only because other bots
 * can pass it on: from which bot it sets out, and which bot passes it on last.
 * Empty when the rule file itself gives the two all three.
 */
export const passedOn = ({ words, data, onlyIfFree }: Travelled, from: BotId, to: BotId): Reason[] => {
  const reasons: Reason[] = [];
  for (const [what, reached] of [
    ['strangers_words', words],
    ['private_data', data],
  ] as const) {
    const ifFree = (bot: BotId): boolean => what === 'strangers_words' && onlyIfFree.has(bot);
    // What can be there as things stand says more than what could be there.
    const having = [from, to].filter((bot) => reached.has(bot)).sort((a, b) => Number(ifFree(a)) - Number(ifFree(b)));
    // One of the two has it by the file: there is nothing to explain.
    if (having.some((bot) => reached.get(bot) === undefined)) continue;
    // Where one of them got it from the other, name the bot it came from before that.
    const receiver = having.find((bot) => !having.includes(reached.get(bot) ?? bot)) ?? having[0];
    const last = receiver === undefined ? undefined : reached.get(receiver);
    if (receiver === undefined || last === undefined) continue;
    reasons.push({
      code: 'passed_on',
      what,
      source: sourceOf(reached, last),
      from: last,
      to: receiver,
      ...(ifFree(receiver) ? { if_free: true } : {}),
    });
  }
  return reasons;
};
