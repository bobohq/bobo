// Which bots a bot may contact, and on which topics: what `list_peers` shows.
// It reads the same rules as evaluate(), so the two cannot disagree.

import { covering, strictest } from './evaluate';
import type { BotId, Peer } from './schema';
import { compile } from './validate';

/**
 * The bots `from` may send a message to, with the topics a rule opens for it.
 * A topic counts when the strictest rule covering it says `allow` or `ask`.
 * An invalid rule file, or a bot that is not listed, has no peers.
 *
 * This says what the rules open, not what will be delivered: the path check
 * and the content check still run on every message.
 */
export const peersOf = (rules: unknown, from: BotId): Peer[] => {
  try {
    const compiled = compile(rules);
    if (!compiled.bots.has(from)) return [];

    const peers: Peer[] = [];
    for (const to of compiled.bots.keys()) {
      const between = compiled.rules.filter((rule) => rule.from.includes(from) && rule.to.includes(to));
      const everyTopic = between.filter((rule) => rule.topics === undefined);
      const named = [...new Set(between.flatMap((rule) => rule.topics ?? []))].sort();

      const topics = named.filter((topic) => strictest(covering(between, from, to, topic)) !== 'block');
      const anyTopic = everyTopic.length > 0 && strictest(everyTopic) !== 'block';
      const name = compiled.names.get(to);
      if (topics.length > 0 || anyTopic) {
        peers.push({ bot: to, ...(name === undefined ? {} : { name }), topics, any_topic: anyTopic });
      }
    }
    return peers;
  } catch {
    return [];
  }
};
