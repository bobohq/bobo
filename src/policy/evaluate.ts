import { fitAnswer } from './answer';
import { detect, redact } from './detectors';
import { covering, strictest, waiving } from './matching';
import { isHeld, passedOn, sourceOf, travelled } from './path';
import type { BotId, Decision, DetectorName, Evaluation, Outcome, Reason } from './schema';
import { compile, InvalidRules, isId, type CompiledRules } from './validate';

const block = (reasons: Reason[]): Decision => ({ outcome: 'block', reasons });

/**
 * The bots that count as reading untrusted content in the path check, each
 * with the bot that passes strangers' words on to it (`undefined` when the
 * rule file says so of the bot itself). An invalid rule file has none: it
 * blocks everything anyway.
 */
export const exposedOf = (rules: unknown): ReadonlyMap<BotId, BotId | undefined> => {
  try {
    return travelled(compile(rules)).words;
  } catch {
    return new Map();
  }
};

/** What a bot can have by the time every free route has been used, and whether it can act. */
export interface Reach {
  /** Whether strangers' words can reach it: it reads them itself, or other bots can pass them on. */
  strangers_words: boolean;
  /** The bot whose private data it can have: itself, if the rule file says so. */
  private_data?: BotId;
  acts_outside: boolean;
}

/**
 * What the path check counts a bot as having. It is for telling the owner what
 * a yes does, never for deciding. `undefined` for a bot the rules do not list,
 * or an invalid rule file.
 */
export const reachOf = (rules: unknown, bot: BotId): Reach | undefined => {
  try {
    const compiled = compile(rules);
    const facts = compiled.bots.get(bot);
    if (facts === undefined) return undefined;
    const { words, data } = travelled(compiled);
    return {
      strangers_words: words.has(bot),
      ...(data.has(bot) ? { private_data: sourceOf(data, bot) } : {}),
      acts_outside: facts.acts_outside,
    };
  } catch {
    return undefined;
  }
};

/** The input comes from the hub, but a wrong shape must still end blocked, not thrown. */
const isEvaluation = (input: unknown): input is Evaluation => {
  if (typeof input !== 'object' || input === null) return false;
  const fields = input as Record<string, unknown>;
  const { kind, from, to, topic, text } = fields;
  const passed = fields['passed_without_approval'];
  const uncounted = fields['question_not_counted'];
  return (
    (kind === 'message' || kind === 'reply') &&
    typeof from === 'string' &&
    typeof to === 'string' &&
    typeof topic === 'string' &&
    typeof text === 'string' &&
    (passed === undefined ||
      (typeof passed === 'number' && Number.isSafeInteger(passed) && passed >= 0)) &&
    (uncounted === undefined || typeof uncounted === 'boolean')
  );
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

  // 3. Path check: a message or a reply that would join all three risk facts is
  // not delivered without the owner. What other bots can pass on counts,
  // whatever the file says of the bot itself: see path.ts. The one way past is
  // `without_approval`, on every rule that covers the message. A question then
  // passes while the lowest `per_day` is not used up. A reply passes when it is
  // the one yes or no to a question that was counted, or that the owner
  // approved: the hub says when it is not. So a question under it is judged
  // together with its answer: if the answer would be held, the question is what
  // gets counted.
  const reach = travelled(rules);
  const waiver = outcome === 'allow' ? waiving(matched) : undefined;
  const held =
    isHeld(rules, reach, { from, to }) ||
    (waiver !== undefined && kind === 'message' && isHeld(rules, reach, { from: to, to: from }));
  if (held) {
    const passed = input.passed_without_approval;
    if (waiver === undefined || (kind === 'reply' && input.question_not_counted === true)) {
      outcome = 'ask';
      reasons.push({ code: 'path_check' }, ...passedOn(reach, from, to));
    } else if (kind === 'reply' || (passed !== undefined && passed < waiver.perDay)) {
      reasons.push({ code: 'without_approval', rule: waiver.rule });
    } else {
      outcome = 'ask';
      reasons.push({ code: 'path_check' }, ...passedOn(reach, from, to), { code: 'daily_cap', rule: waiver.rule });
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
