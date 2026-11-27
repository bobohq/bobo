// The shape of a bot id and of a topic, as docs/policy/rule-file.md gives it:
// 1 to 32 lowercase letters, digits and `-`, starting with a letter.
//
// The hub checks names before it stores, logs or shows them, so a name can
// never carry free text. Whether a well-formed name is known, and what it may
// do, is for the store and the policy to say.

import type { BotId, Topic } from '../policy';

export const NAME_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

export function isBotId(value: unknown): value is BotId {
  return typeof value === 'string' && NAME_PATTERN.test(value);
}

export function isTopic(value: unknown): value is Topic {
  return typeof value === 'string' && NAME_PATTERN.test(value);
}
