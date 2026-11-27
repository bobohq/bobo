// Reads the `bots` section of a rule file, for registering those bots in the
// store. The policy checks the file first, so a bot is never registered from
// a file the policy would refuse.

import { checkRuleFile, type BotId, type RiskFacts, type RuleFile } from '../policy';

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
