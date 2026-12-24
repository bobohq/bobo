// policy: decides allow, ask or block for a message, given the owner's rules.
// Pure: no I/O, no dependencies, and no imports from outside src/policy.
// Lint enforces this (see eslint-rules/policy-purity.js).

/** Version of the rule model. Bump on a change that makes rule files already written invalid, or mean something else. */
export const POLICY_VERSION = 1;

export { evaluate, exposedOf, reachOf, type Reach } from './evaluate';
export { peersOf } from './peers';
export { botNameProblem, MAX_BOT_NAME, takenBy, type BotNameProblem } from './bot-name';
export { checkRuleFile, namesOf, type RuleFileCheck } from './validate';
export { compareRuleFiles, describeRuleFile, withName, type RuleChanges, type Statement } from './describe';
export type {
  AnswerShape,
  BotEntry,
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
