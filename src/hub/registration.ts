// Reads the `bots` section of a rule file, for registering those bots in the
// store. The policy checks the file first, so a bot is never registered from
// a file the policy would refuse.

import { checkRuleFile, namesOf, type BotId, type RiskFacts, type RuleFile } from '../policy';
import type { Store } from '../store';
import { forgetDoorbellsNotIn } from './doorbell-keep';
import type { BotNames } from './names';

export function botsInRuleFile(rules: unknown): { id: BotId; name?: string; facts: RiskFacts }[] {
  const check = checkRuleFile(rules);
  if (!check.ok) throw new Error(`rule file: not valid at "${check.path}"`);
  return Object.entries((rules as RuleFile).bots).map(([id, { name, ...facts }]) => ({
    id,
    ...(name === undefined ? {} : { name }),
    facts: {
      reads_untrusted: facts.reads_untrusted,
      holds_sensitive: facts.holds_sensitive,
      acts_outside: facts.acts_outside,
    },
  }));
}

/** Where the names of the rule file in use are kept a second time. */
const NAMES_KEY = 'bots:names';

/**
 * Keeps what the owner calls each bot, taken from the rule file that goes in
 * use, for the approval pages: answering a held message never reads the
 * rules, so those pages read the names here.
 */
export async function keepNames(store: Store, rules: RuleFile): Promise<void> {
  const names = namesOf(rules);
  if (names.size === 0) await store.kvDelete(NAMES_KEY);
  else await store.kvPut(NAMES_KEY, JSON.stringify([...names]));
}

/** The names `keepNames` kept. None if there are none, or they cannot be read. Never throws. */
export async function keptNames(store: Store, now: number): Promise<BotNames> {
  try {
    return new Map(JSON.parse((await store.kvGet(NAMES_KEY, now)) ?? '[]') as [string, string][]);
  } catch {
    return new Map();
  }
}

/**
 * Puts a rule file that passed `parseRuleFile` in use: writes it, then
 * brings each registered bot's facts in line with it, so the hub and the
 * policy describe each bot the same way. Says which listed bots have a key.
 */
export async function putRulesInUse(
  store: Store,
  writeRules: (text: string) => void | Promise<void>,
  text: string,
  rules: RuleFile,
  now: Date,
): Promise<{ ok: true; bots: { id: BotId; has_key: boolean }[] }> {
  await writeRules(text);
  await keepNames(store, rules);
  const registered = new Map((await store.listBots()).map((bot) => [bot.id, bot]));
  const listed = botsInRuleFile(rules);
  // A bot the file no longer lists gets no messages, so its doorbell never rings: forget its key.
  const dropped = await forgetDoorbellsNotIn(store, new Set(listed.map(({ id }) => id)), now);
  for (const bot of dropped) {
    await store.appendLog({ type: 'doorbell', at: now.toISOString(), bot, change: 'removed' });
  }
  for (const { id, facts } of listed) {
    const bot = registered.get(id);
    if (bot !== undefined) await store.putBot({ ...bot, facts });
  }
  return { ok: true, bots: listed.map(({ id }) => ({ id, has_key: registered.has(id) })) };
}
