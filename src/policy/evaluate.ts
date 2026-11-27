import { fitAnswer } from './answer';
import { detect, redact } from './detectors';
import type { Decision, DetectorName, Evaluation, Outcome, Reason, RiskFacts } from './schema';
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

/** The input comes from the hub, but a wrong shape must still end blocked, not thrown. */
const isEvaluation = (input: unknown): input is Evaluation => {
  if (typeof input !== 'object' || input === null) return false;
  const { kind, from, to, topic, text } = input as Record<string, unknown>;
  return (
    (kind === 'message' || kind === 'reply') &&
    typeof from === 'string' &&
    typeof to === 'string' &&
    typeof topic === 'string' &&
    typeof text === 'string'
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

  // 3. Path check: a route that joins all three risk facts is never delivered without the owner.
  if (joinsAllThree(sender, receiver)) {
    outcome = 'ask';
    reasons.push({ code: 'path_check' });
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
