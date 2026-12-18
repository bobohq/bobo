// Reads the `bots` section of a rule file, for registering those bots in the
// store. The policy checks the file first, so a bot is never registered from
// a file the policy would refuse.

import { checkRuleFile, type BotId, type RiskFacts, type RuleFile } from '../policy';
import type { Store } from '../store';
import { forgetDoorbellsNotIn } from './doorbell-keep';

export function botsInRuleFile(rules: unknown): { id: BotId; facts: RiskFacts }[] {
  const check = checkRuleFile(rules);
  if (!check.ok) throw new Error(`rule file: not valid at "${check.path}"`);
  return Object.entries((rules as RuleFile).bots).map(([id, facts]) => ({
    id,
    facts: {
      reads_untrusted: facts.reads_untrusted,
      holds_sensitive: facts.holds_sensitive,
      acts_outside: facts.acts_outside,
    },
  }));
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
