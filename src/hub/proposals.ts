// Suggested rules: a bot may suggest a new rule file, and only the owner can
// put it in use. A suggestion changes nothing by itself.
//
// Only a bot that reads no strangers' words may suggest, by its credential's
// facts and by the rule file in use: a bot that strangers can reach could be
// steered into suggesting a way in for them. The owner reads what would
// change in the hub's words (`compareRuleFiles`), not in the bot's. The
// bot's note is kept as the bot's words, to be shown as such.
//
// One suggestion waits at a time, for 7 days. A new one replaces it.

import { compareRuleFiles, exposedOf, type RiskFacts, type RuleChanges } from '../policy';
import type { Store } from '../store';
import type { Caller } from './keys';
import { MAX_RULE_FILE_BYTES, parseRuleFile, type RuleFileProblem } from './rules';

/** Where the one suggestion waits. */
export const PROPOSAL_KEY = 'rules:proposal';

/** How long a suggestion waits for the owner. */
export const PROPOSAL_MS = 7 * 24 * 60 * 60 * 1000;

/** The longest note a bot may add, in UTF-8 bytes. */
export const MAX_NOTE_BYTES = 2 * 1024;

/** What `onProposal` is told: names and counts the hub worked out, never the bot's file or note. */
export interface ProposalNotice {
  id: string;
  /** The bot that suggested it. */
  from: string;
  /** What the owner calls it in the rules in use, never in the suggestion. */
  from_name?: string;
  added: number;
  removed: number;
  /** The suggestion lets more through than the rules in use. */
  widens: boolean;
  /** ISO 8601. When the suggestion stops waiting. */
  expires_at: string;
}

export interface Proposal {
  id: string;
  /** The bot that suggested it. */
  from: string;
  /** ISO 8601. */
  at: string;
  expires_at: string;
  /** The suggested rule file, as the bot sent it. */
  text: string;
  /** The bot's own words about it. Untrusted: shown as the bot's, never as the hub's. */
  note?: string;
}

export interface ProposalDeps {
  store: Store;
  /** The rule file in use, parsed. Throws while there is none. */
  loadRules: () => unknown;
  now: () => Date;
  newId: () => string;
}

export type ProposeResult =
  | { status: 'waiting_for_owner'; proposal_id: string; changes: RuleChanges }
  | { status: 'unchanged' }
  | { status: 'invalid'; problem: RuleFileProblem }
  | { status: 'refused'; reason: 'reads_untrusted' | 'too_large' };

async function rulesInUse(loadRules: () => unknown): Promise<unknown> {
  try {
    return await loadRules();
  } catch {
    return undefined;
  }
}

/** The facts the rule file in use gives a bot, or `undefined` if it lists no such bot. */
function factsInFile(rules: unknown, bot: string): RiskFacts | undefined {
  if (typeof rules !== 'object' || rules === null) return undefined;
  const bots = (rules as { bots?: unknown }).bots;
  if (typeof bots !== 'object' || bots === null || !Object.hasOwn(bots, bot)) return undefined;
  return (bots as Record<string, RiskFacts>)[bot];
}

/**
 * Whether a bot may read the rules and suggest new ones: its credential and
 * the rule file in use must both say that it reads no strangers' words.
 */
export async function maySuggest(deps: Pick<ProposalDeps, 'loadRules'>, caller: Caller): Promise<boolean> {
  if (caller.facts.reads_untrusted) return false;
  const rules = await rulesInUse(deps.loadRules);
  const facts = factsInFile(rules, caller.id);
  if (facts === undefined || facts.reads_untrusted) return false;
  // The path check's own answer: a bot that strangers' words reach through
  // other bots, without the owner, counts as reading them.
  return !exposedOf(rules).has(caller.id);
}

const bytes = (text: string): number => new TextEncoder().encode(text).length;

/** Keeps a suggestion for the owner. Puts nothing in use. */
export async function propose(
  deps: ProposalDeps,
  caller: Caller,
  text: string,
  note: string | undefined,
): Promise<ProposeResult> {
  if (!(await maySuggest(deps, caller))) return { status: 'refused', reason: 'reads_untrusted' };
  if (bytes(text) > MAX_RULE_FILE_BYTES) return { status: 'refused', reason: 'too_large' };
  if (note !== undefined && bytes(note) > MAX_NOTE_BYTES) return { status: 'refused', reason: 'too_large' };

  const parsed = parseRuleFile(text);
  if (!parsed.ok) return { status: 'invalid', problem: parsed.problem };

  const changes = compareRuleFiles(await rulesInUse(deps.loadRules), parsed.rules);
  if (changes.added.length === 0 && changes.removed.length === 0) return { status: 'unchanged' };

  const at = deps.now();
  const until = at.getTime() + PROPOSAL_MS;
  const proposal: Proposal = {
    id: deps.newId(),
    from: caller.id,
    at: at.toISOString(),
    expires_at: new Date(until).toISOString(),
    text,
    ...(note === undefined || note === '' ? {} : { note }),
  };
  await deps.store.kvPut(PROPOSAL_KEY, JSON.stringify(proposal), until);
  return { status: 'waiting_for_owner', proposal_id: proposal.id, changes };
}

/** The suggestion that waits, if any. */
export async function readProposal(store: Store, now: number): Promise<Proposal | undefined> {
  const value = await store.kvGet(PROPOSAL_KEY, now);
  if (value === undefined) return undefined;
  try {
    const proposal = JSON.parse(value) as Proposal;
    return typeof proposal.id === 'string' && typeof proposal.text === 'string' ? proposal : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What the waiting suggestion would change, against the rule file in use
 * now, which may have changed since it was made. `undefined` if the
 * suggested file can no longer be read.
 */
export function changesOf(proposal: Proposal, inUse: unknown): RuleChanges | undefined {
  const parsed = parseRuleFile(proposal.text);
  if (!parsed.ok) return undefined;
  return compareRuleFiles(inUse, parsed.rules);
}

/**
 * Takes the suggestion with this id out of waiting, in one step: of two
 * calls together, one gets it. `undefined` if it is not the one waiting.
 */
export async function takeProposal(store: Store, id: string, now: number): Promise<Proposal | undefined> {
  const waiting = await readProposal(store, now);
  if (waiting === undefined || waiting.id !== id) return undefined;
  const value = await store.kvTake(PROPOSAL_KEY, now);
  if (value === undefined) return undefined;
  const taken = JSON.parse(value) as Proposal;
  if (taken.id === id) return taken;
  // Another suggestion replaced it in the meantime: put that one back.
  await store.kvPut(PROPOSAL_KEY, value, Date.parse(taken.expires_at));
  return undefined;
}

/** Lets a suggestion that was taken wait again, unless a newer one waits by now. */
export async function putBackProposal(store: Store, proposal: Proposal, now: number): Promise<void> {
  if ((await readProposal(store, now)) !== undefined) return;
  await store.kvPut(PROPOSAL_KEY, JSON.stringify(proposal), Date.parse(proposal.expires_at));
}
