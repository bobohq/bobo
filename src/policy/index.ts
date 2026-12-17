// policy: decides allow, ask or block for a message, given the owner's rules.
// Pure: no I/O, no dependencies, and no imports from outside src/policy.
// Lint enforces this (see eslint-rules/policy-purity.js).

/** Version of the rule model. Bump when the rule-file schema changes. */
export const POLICY_VERSION = 1;

export { evaluate, exposedOf } from './evaluate';
export { peersOf } from './peers';
export { checkRuleFile, type RuleFileCheck } from './validate';
export { compareRuleFiles, describeRuleFile, type RuleChanges, type Statement } from './describe';
export type {
  AnswerShape,
  BotId,
  Decision,
  Defaults,
  DetectorName,
  Evaluation,
  Outcome,
  Peer,
  Reason,
  RiskFacts,
  Rule,
  RuleFile,
  Topic,
  WithoutApproval,
} from './schema';
