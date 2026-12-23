// Checks a parsed rule file against the schema and turns it into the form the
// engine reads. Anything unexpected makes the whole file invalid: an unknown
// field, a wrong type, a rule that names a bot that is not listed.

import { botNameProblem, takenBy, type BotNameProblem } from './bot-name';
import type { AnswerShape, BotId, DetectorName, Outcome, RiskFacts, Topic } from './schema';

export const DETECTOR_NAMES = [
  'card_number',
  'bank_account',
  'api_key',
  'one_time_code',
  'id_number',
] as const satisfies readonly DetectorName[];

const ANSWER_SHAPES = ['yes-no', 'number', 'time-window'] as const satisfies readonly AnswerShape[];
const OUTCOMES = ['allow', 'ask', 'block'] as const satisfies readonly Outcome[];
const FACTS = ['reads_untrusted', 'holds_sensitive', 'acts_outside'] as const;

/** The most questions a rule may let pass without the owner in 24 hours. */
export const MAX_PER_DAY = 20;

const ID = /^[a-z][a-z0-9-]{0,31}$/;

/** Whether a value is written like a bot id or a topic. */
export const isId = (value: unknown): value is string =>
  typeof value === 'string' && ID.test(value);

/** One rule, ready to match against. `index` is its position in the file. */
export interface CompiledRule {
  index: number;
  from: readonly BotId[];
  to: readonly BotId[];
  /** `undefined` covers every topic. */
  topics: readonly Topic[] | undefined;
  answer: AnswerShape | undefined;
  decision: Outcome;
  /** The rule's `without_approval.per_day`. `undefined`: the path check holds as usual. */
  withoutApproval: number | undefined;
}

/**
 * A rule file that passed every check. Bots are in maps, never in plain
 * objects, so a name like `constructor` cannot find something inherited.
 */
export interface CompiledRules {
  bots: ReadonlyMap<BotId, RiskFacts>;
  /**
   * What the owner calls each bot that has a name. Kept apart from the facts:
   * for the views, never for a decision.
   */
  names: ReadonlyMap<BotId, string>;
  rules: readonly CompiledRule[];
  neverLeaves: ReadonlyMap<BotId, ReadonlySet<DetectorName>>;
  unlistedPair: 'block' | 'ask';
}

/** Thrown for the first problem found. `path` says where, such as `rules.2.to`. */
export class InvalidRules extends Error {
  readonly path: string;
  /** For a bot's name that is text, but not one it may have: why. */
  readonly nameProblem: BotNameProblem | undefined;

  constructor(path: string, nameProblem?: BotNameProblem) {
    super('invalid rule file');
    this.path = path;
    this.nameProblem = nameProblem;
  }
}

const fail = (path: string): never => {
  throw new InvalidRules(path);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const record = (value: unknown, path: string, allowed?: readonly string[]): Record<string, unknown> => {
  if (!isRecord(value)) return fail(path);
  if (allowed !== undefined) {
    for (const key of Object.keys(value)) {
      if (!allowed.includes(key)) return fail(path === '' ? key : `${path}.${key}`);
    }
  }
  return value;
};

/** Reads a field only if the object itself has it, never an inherited one. */
const own = (from: Record<string, unknown>, key: string): unknown =>
  Object.hasOwn(from, key) ? from[key] : undefined;

const oneOf = <T extends string>(value: unknown, choices: readonly T[], path: string): T =>
  choices.find((choice) => choice === value) ?? fail(path);

const idList = (
  value: unknown,
  path: string,
  bots: ReadonlyMap<BotId, RiskFacts> | undefined,
): BotId[] => {
  const known = (id: unknown, at: string): BotId => {
    if (!isId(id)) return fail(at);
    if (bots !== undefined && !bots.has(id)) return fail(at);
    return id;
  };
  if (!Array.isArray(value)) return [known(value, path)];
  if (value.length === 0) return fail(path);
  return value.map((id, index) => known(id, `${path}.${String(index)}`));
};

const compileBots = (value: unknown): { bots: Map<BotId, RiskFacts>; names: Map<BotId, string> } => {
  const bots = new Map<BotId, RiskFacts>();
  const names = new Map<BotId, string>();
  for (const [id, facts] of Object.entries(record(value, 'bots'))) {
    const path = `bots.${id}`;
    if (!isId(id)) return fail(path);
    const given = record(facts, path, ['name', ...FACTS]);
    const fact = (name: (typeof FACTS)[number]): boolean => {
      const flag = own(given, name);
      return typeof flag === 'boolean' ? flag : fail(`${path}.${name}`);
    };
    bots.set(id, {
      reads_untrusted: fact('reads_untrusted'),
      holds_sensitive: fact('holds_sensitive'),
      acts_outside: fact('acts_outside'),
    });
    const name = own(given, 'name');
    if (typeof name === 'string') names.set(id, name);
    else if (name !== undefined) return fail(`${path}.name`);
  }
  // Once every bot is known: a name may not read like any other bot's name or id.
  const taken = takenBy(bots.keys(), names);
  for (const [id, name] of names) {
    const problem = botNameProblem(id, name, taken);
    if (problem !== undefined) throw new InvalidRules(`bots.${id}.name`, problem);
  }
  return { bots, names };
};

/**
 * Checks a rule's `without_approval`. It is the one way past the path check,
 * so it is accepted only where the damage a tricked bot could do is small:
 * the answer is one yes or no, the topics are named, the count is capped, and
 * the bot that answers cannot act outside, whatever the question tells it.
 */
const perDay = (
  value: unknown,
  path: string,
  rule: CompiledRule,
  bots: ReadonlyMap<BotId, RiskFacts>,
): number => {
  const given = own(record(value, path, ['per_day']), 'per_day');
  if (typeof given !== 'number' || !Number.isInteger(given) || given < 1 || given > MAX_PER_DAY) {
    return fail(`${path}.per_day`);
  }
  if (rule.decision !== 'allow' || rule.answer !== 'yes-no' || rule.topics === undefined) {
    return fail(path);
  }
  for (const id of rule.to) {
    if (bots.get(id)?.acts_outside !== false) return fail(path);
  }
  return given;
};

const compileRule = (
  value: unknown,
  index: number,
  bots: ReadonlyMap<BotId, RiskFacts>,
): CompiledRule => {
  const path = `rules.${String(index)}`;
  const rule = record(value, path, [
    'from',
    'to',
    'topics',
    'answer',
    'decision',
    'without_approval',
  ]);
  const topics = own(rule, 'topics');
  const answer = own(rule, 'answer');
  if (topics !== undefined && !Array.isArray(topics)) return fail(`${path}.topics`);
  const compiled: CompiledRule = {
    index,
    from: idList(own(rule, 'from'), `${path}.from`, bots),
    to: idList(own(rule, 'to'), `${path}.to`, bots),
    topics: topics === undefined ? undefined : idList(topics, `${path}.topics`, undefined),
    answer: answer === undefined ? undefined : oneOf(answer, ANSWER_SHAPES, `${path}.answer`),
    decision: oneOf(own(rule, 'decision'), OUTCOMES, `${path}.decision`),
    withoutApproval: undefined,
  };
  const waiver = own(rule, 'without_approval');
  if (waiver !== undefined) {
    compiled.withoutApproval = perDay(waiver, `${path}.without_approval`, compiled, bots);
  }
  return compiled;
};

const compileNeverLeaves = (
  value: unknown,
  bots: ReadonlyMap<BotId, RiskFacts>,
): Map<BotId, Set<DetectorName>> => {
  const neverLeaves = new Map<BotId, Set<DetectorName>>();
  if (value === undefined) return neverLeaves;
  for (const [id, kinds] of Object.entries(record(value, 'never_leaves'))) {
    const path = `never_leaves.${id}`;
    if (!bots.has(id) || !Array.isArray(kinds)) return fail(path);
    neverLeaves.set(
      id,
      new Set(kinds.map((kind, index) => oneOf(kind, DETECTOR_NAMES, `${path}.${String(index)}`))),
    );
  }
  return neverLeaves;
};

/** Checks a parsed rule file. Throws `InvalidRules` for the first problem. */
export const compile = (value: unknown): CompiledRules => {
  const file = record(value, '', ['version', 'bots', 'rules', 'never_leaves', 'defaults']);

  const version = own(file, 'version');
  if (version !== undefined && version !== 1) return fail('version');

  const { bots, names } = compileBots(own(file, 'bots'));

  const rules = own(file, 'rules');
  if (!Array.isArray(rules)) return fail('rules');

  const defaults = own(file, 'defaults');
  const unlistedPair =
    defaults === undefined
      ? undefined
      : own(record(defaults, 'defaults', ['unlisted_pair']), 'unlisted_pair');

  return {
    bots,
    names,
    rules: rules.map((rule, index) => compileRule(rule, index, bots)),
    neverLeaves: compileNeverLeaves(own(file, 'never_leaves'), bots),
    unlistedPair:
      unlistedPair === undefined
        ? 'block'
        : oneOf(unlistedPair, ['block', 'ask'] as const, 'defaults.unlisted_pair'),
  };
};

/**
 * The result of checking a rule file: fine, or where the first problem is.
 * `name_problem` says why a bot's name was refused, when that is the problem.
 */
export type RuleFileCheck =
  | { ok: true }
  | { ok: false; path: string; name_problem?: BotNameProblem };

/**
 * Checks a parsed rule file without deciding anything, so a loader or an
 * editor can show the owner where a problem is. Never throws.
 */
export const checkRuleFile = (rules: unknown): RuleFileCheck => {
  try {
    compile(rules);
    return { ok: true };
  } catch (error) {
    if (!(error instanceof InvalidRules)) return { ok: false, path: '' };
    const { path, nameProblem } = error;
    return { ok: false, path, ...(nameProblem === undefined ? {} : { name_problem: nameProblem }) };
  }
};

/**
 * What the owner calls each bot, by id. Only bots that have a name are in it.
 * A rule file that is missing or not valid gives no names. Never throws.
 */
export const namesOf = (rules: unknown): ReadonlyMap<BotId, string> => {
  try {
    return compile(rules).names;
  } catch {
    return new Map();
  }
};
