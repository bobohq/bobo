import { fitAnswer } from './answer';
import { detect, redact } from './detectors';
import type { BotId, Decision, DetectorName, Evaluation, Outcome, Reason, RiskFacts } from './schema';
import { compile, InvalidRules, isId, type CompiledRule, type CompiledRules } from './validate';

const block = (reasons: Reason[]): Decision => ({ outcome: 'block', reasons });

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

/** Whether two bots together read untrusted content, hold sensitive data and act outside. */
const joinsAllThree = (a: RiskFacts, b: RiskFacts): boolean =>
  (a.reads_untrusted || b.reads_untrusted) &&
  (a.holds_sensitive || b.holds_sensitive) &&
  (a.acts_outside || b.acts_outside);

/**
 * Whether a rule lets messages from `from` to `to` arrive with nobody asked,
 * on at least one topic, once what strangers wrote is in them: the strictest
 * rule on that topic says allow, and the path check either has nothing to
 * hold (the two bots do not also hold sensitive data and act outside) or
 * `without_approval` waives it.
 */
const opensWithoutOwner = (rules: CompiledRules, rule: CompiledRule, from: BotId, to: BotId): boolean => {
  const a = rules.bots.get(from);
  const b = rules.bots.get(to);
  if (a === undefined || b === undefined) return false;
  const held = (a.holds_sensitive || b.holds_sensitive) && (a.acts_outside || b.acts_outside);
  if (rule.topics === undefined) {
    // A topic no other rule names: only rules for every topic cover it.
    const everyTopic = rules.rules.filter(
      (other) => other.topics === undefined && other.from.includes(from) && other.to.includes(to),
    );
    return strictest(everyTopic) === 'allow' && !held;
  }
  return rule.topics.some((topic) => {
    const matched = covering(rules.rules, from, to, topic);
    return strictest(matched) === 'allow' && (!held || waiving(matched) !== undefined);
  });
};

/**
 * The bots that may have read what strangers wrote: those the rule file says
 * read untrusted content, and every bot such words can reach through other
 * bots without the owner. A message carries its sender's words to the
 * receiver. A reply carries the receiver's words back, unless an answer shape
 * narrows it to a yes or no, a number or a time. A route the owner approves
 * carries nothing on its own: the owner saw the text.
 */
const exposedBots = (rules: CompiledRules): Map<BotId, BotId | undefined> => {
  // Each exposed bot, with the bot that first passed strangers' words to it.
  // `undefined`: the rule file says it reads untrusted content itself.
  const exposed = new Map<BotId, BotId | undefined>();
  for (const [bot, facts] of rules.bots) if (facts.reads_untrusted) exposed.set(bot, undefined);
  const carries: (readonly [BotId, BotId])[] = [];
  for (const rule of rules.rules) {
    if (rule.decision !== 'allow') continue;
    for (const from of rule.from) {
      for (const to of rule.to) {
        if (!opensWithoutOwner(rules, rule, from, to)) continue;
        carries.push([from, to]);
        if (rule.answer === undefined) carries.push([to, from]);
      }
    }
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const [source, target] of carries) {
      if (exposed.has(source) && !exposed.has(target)) {
        exposed.set(target, source);
        grew = true;
      }
    }
  }
  return exposed;
};

/**
 * The bots that count as reading untrusted content in the path check, each
 * with the bot that passes strangers' words on to it (`undefined` when the
 * rule file says so of the bot itself). An invalid rule file has none: it
 * blocks everything anyway.
 */
export const exposedOf = (rules: unknown): ReadonlyMap<BotId, BotId | undefined> => {
  try {
    return exposedBots(compile(rules));
  } catch {
    return new Map();
  }
};

/** The input comes from the hub, but a wrong shape must still end blocked, not thrown. */
const isEvaluation = (input: unknown): input is Evaluation => {
  if (typeof input !== 'object' || input === null) return false;
  const fields = input as Record<string, unknown>;
  const { kind, from, to, topic, text } = fields;
  const passed = fields['passed_without_approval'];
  return (
    (kind === 'message' || kind === 'reply') &&
    typeof from === 'string' &&
    typeof to === 'string' &&
    typeof topic === 'string' &&
    typeof text === 'string' &&
    (passed === undefined ||
      (typeof passed === 'number' && Number.isSafeInteger(passed) && passed >= 0))
  );
};

/**
 * The rule whose `without_approval` governs, if every rule that covers the
 * message has one: the rule with the lowest `per_day`. Otherwise `undefined`,
 * and the path check holds as usual.
 */
const waiving = (matched: readonly CompiledRule[]): { rule: number; perDay: number } | undefined => {
  let lowest: { rule: number; perDay: number } | undefined;
  for (const rule of matched) {
    if (rule.decision !== 'allow' || rule.withoutApproval === undefined) return undefined;
    if (lowest === undefined || rule.withoutApproval < lowest.perDay) {
      lowest = { rule: rule.index, perDay: rule.withoutApproval };
    }
  }
  return lowest;
};

const decide = (rules: CompiledRules, input: Evaluation): Decision => {
  const { kind, from, to, topic } = input;

  // 1. Both bots must be listed. A name that is not written like a bot id is not echoed.
  const sender = rules.bots.get(from);
  const receiver = rules.bots.get(to);
  if (sender === undefined || receiver === undefined) {
    const unknown = [...new Set([sender === undefined ? from : undefined, receiver === undefined ? to : undefined])];
    return block(
      unknown.flatMap((bot): Reason[] =>
        bot === undefined ? [] : [{ code: 'unknown_bot', bot: isId(bot) ? bot : '' }],
      ),
    );
  }

  // The topic ends up in the envelope, so it must be a plain name, whatever the rules say.
  if (!isId(topic)) return block([{ code: 'invalid_topic' }]);

  // 2. Find the rules. A reply uses the rules of the message it answers.
  const matched =
    kind === 'message' ? covering(rules.rules, from, to, topic) : covering(rules.rules, to, from, topic);
  const reasons: Reason[] = [];
  let outcome: Outcome;
  if (matched.length === 0) {
    outcome = rules.unlistedPair;
    reasons.push({ code: 'no_rule' });
  } else {
    outcome = strictest(matched);
    for (const rule of matched) {
      if (rule.decision === outcome) reasons.push({ code: 'rule', rule: rule.index });
    }
  }
  if (outcome === 'block') return block(reasons);

  // 3. Path check: a route that joins all three risk facts is not delivered
  // without the owner. A bot that strangers' words can reach through other
  // bots counts as reading untrusted content, whatever the file says of it. The one way past is `without_approval`, on every rule
  // that covers the message. A question then passes while the lowest
  // `per_day` is not used up. A reply always passes: it can only be the one
  // yes or no to a question that was counted, or that the owner approved.
  const exposed = exposedBots(rules);
  if (
    joinsAllThree(
      { ...sender, reads_untrusted: exposed.has(from) },
      { ...receiver, reads_untrusted: exposed.has(to) },
    )
  ) {
    const waiver = outcome === 'allow' ? waiving(matched) : undefined;
    const passed = input.passed_without_approval;
    if (waiver === undefined) {
      outcome = 'ask';
      reasons.push({ code: 'path_check' });
    } else if (kind === 'reply' || (passed !== undefined && passed < waiver.perDay)) {
      reasons.push({ code: 'without_approval', rule: waiver.rule });
    } else {
      outcome = 'ask';
      reasons.push({ code: 'path_check' }, { code: 'daily_cap', rule: waiver.rule });
    }
  }

  // 4. Content check: the answer shape first, then the detectors.
  let text = input.text;
  if (kind === 'reply') {
    const misfits: Reason[] = [];
    for (const rule of matched) {
      if (rule.answer === undefined) continue;
      const fitted = fitAnswer(rule.answer, input.text);
      if (fitted === undefined) misfits.push({ code: 'answer_shape', rule: rule.index });
      else text = fitted;
    }
    if (misfits.length > 0) return block(misfits);
  }

  const hits = detect(text);
  const neverLeaves = rules.neverLeaves.get(from);
  if (neverLeaves !== undefined) {
    const leaked: DetectorName[] = [];
    for (const hit of hits) {
      if (neverLeaves.has(hit.detector) && !leaked.includes(hit.detector)) leaked.push(hit.detector);
    }
    if (leaked.length > 0) {
      return block(leaked.map((detector): Reason => ({ code: 'never_leaves', bot: from, detector })));
    }
  }

  const redacted = redact(text, hits);
  for (const detector of redacted.detectors) reasons.push({ code: 'redacted', detector });
  return { outcome, reasons, text: redacted.text };
};

/**
 * Decides allow, ask or block for one message or reply.
 *
 * `rules` is `unknown` on purpose: it comes from a file, and checking it is part
 * of the decision. Any problem with it, or any error while deciding, blocks.
 *
 * The steps are the middle of the hub's pipeline: find the rule, check the
 * path, check the content. docs/policy/rule-file.md describes each.
 */
export const evaluate: (rules: unknown, input: Evaluation) => Decision = (rules, input) => {
  try {
    const compiled = compile(rules);
    if (!isEvaluation(input)) return block([{ code: 'error' }]);
    return decide(compiled, input);
  } catch (error) {
    if (error instanceof InvalidRules) return block([{ code: 'invalid_rules', path: error.path }]);
    return block([{ code: 'error' }]);
  }
};
