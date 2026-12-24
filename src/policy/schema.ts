// The rule file: what the owner writes. docs/policy/rule-file.md explains each
// field in plain words. The rule map shows this same model, so a field added
// here must be shown there too.
//
// These types describe a rule file that is already parsed. The file on disk is
// untrusted input until evaluate() has checked it against these types.

/** A bot's id in the rule file: lowercase letters, digits and `-`, 1 to 32 characters, starting with a letter. */
export type BotId = string;

/** What a message is about. The sender names it. Written like a bot id. */
export type Topic = string;

/** What happens to a message. */
export type Outcome = 'allow' | 'ask' | 'block';

/** The three risk facts the owner gives when registering a bot. All three are required. */
export interface RiskFacts {
  /** Does it read content that strangers can write: web pages, inbound mail, group chats? */
  reads_untrusted: boolean;
  /** Does it hold private or sensitive data: money, mail, files, accounts? */
  holds_sensitive: boolean;
  /** Can it act outside bobo: send email, post, pay, make web requests? */
  acts_outside: boolean;
}

/** One bot in the rule file: its risk facts, and what the owner calls it. */
export interface BotEntry extends RiskFacts {
  /**
   * What the owner calls the bot, in any script: 1 to 40 characters. Only for
   * people to read. The id stays the identity, and no decision looks at this.
   * It may not read like another bot's name or id: see `bot-name.ts`.
   */
  name?: string;
}

/** The detectors that run on every message and reply. */
export type DetectorName =
  | 'card_number'
  | 'bank_account'
  | 'api_key'
  | 'one_time_code'
  | 'id_number';

/**
 * The only form a reply may take. A reply that does not fit is blocked.
 * - `yes-no`: yes or no.
 * - `number`: one number, with no separators and no unit.
 * - `time-window`: `HH:MM-HH:MM`, with an optional `YYYY-MM-DD ` in front.
 */
export type AnswerShape = 'yes-no' | 'number' | 'time-window';

/** One line of the rule file: which bots may send to which, on which topics, and what happens. */
export interface Rule {
  from: BotId | BotId[];
  to: BotId | BotId[];
  /** The topics this rule covers. If absent, it covers every topic. */
  topics?: Topic[];
  /** If present, a reply must have this shape. If absent, a reply is free text. */
  answer?: AnswerShape;
  decision: Outcome;
  /**
   * Lets this line pass the path check without the owner: a question goes
   * through and its yes or no comes back, with nobody asked. It is accepted
   * only on a rule that has `decision: allow`, `answer: yes-no` and `topics`,
   * and whose `to` bots all have `acts_outside: false`. Anything else makes
   * the file invalid.
   */
  without_approval?: WithoutApproval;
}

export interface WithoutApproval {
  /**
   * How many questions may pass in any 24 hours, from one bot to another: a
   * whole number from 1 to 20. The next one is held for the owner.
   */
  per_day: number;
}

export interface Defaults {
  /**
   * What happens to a message between two listed bots that no rule covers.
   * `block` if absent. There is no `allow`: nothing passes without a rule.
   */
  unlisted_pair?: 'block' | 'ask';
}

export interface RuleFile {
  /** `1` if absent. Any other value makes the file invalid. */
  version?: 1;
  bots: Record<BotId, BotEntry>;
  rules: Rule[];
  /** Per bot: the kinds of data that must never leave it. A hit blocks what that bot sends. */
  never_leaves?: Record<BotId, DetectorName[]>;
  defaults?: Defaults;
}

/** One message or reply to decide on. The hub fills `from` from the caller's credential. */
export interface Evaluation {
  /** A reply answers a message that went from `to` to `from`, and uses that message's rule. */
  kind: 'message' | 'reply';
  from: BotId;
  to: BotId;
  /** For a reply, the topic of the message it answers. */
  topic: Topic;
  text: string;
  /**
   * How many messages from `from` to `to` passed without approval in the last
   * 24 hours. The hub counts them from its log. If absent, a message that
   * needs the count is held, as if the cap were reached.
   */
  passed_without_approval?: number;
  /**
   * For a reply: the message it answers passed with nobody asked and was not
   * counted, because the rules were others then. Its yes or no does not pass
   * under `without_approval`. The hub looks it up in its log.
   */
  question_not_counted?: boolean;
}

/**
 * Why a decision came out the way it did. Reasons name rules, bots and
 * detectors. They never contain the message text or what matched.
 *
 * - `rule`: the rule that decided, by its position in the file, counting from 0.
 * - `unknown_bot`: `bot` is empty when the name is not written like a bot id,
 *   so that a bot cannot write text of its choosing into a reason.
 * - `invalid_topic`: the topic is not written like a topic. Always blocks.
 * - `invalid_rules`: `path` says where the first problem is, such as `rules.2.to`.
 * - `path_check`: the two bots together have all three risk facts.
 * - `passed_on`: comes with `path_check` when one of the three is there only
 *   because other bots can pass it on, over routes nobody is asked about.
 *   `what` sets out from `source`, the bot that has it by the rule file, and
 *   `from` passes it on last, to `to`, which is one of the two bots. `source`
 *   and `from` are the same bot when nothing is in between. With `if_free`, it
 *   cannot get to `to` as things stand: it could if deliveries that are held
 *   now, such as this one, were free.
 * - `without_approval`: the route joins all three risk facts, and `rule` let it
 *   pass without the owner.
 * - `daily_cap`: `rule` would have let it pass without the owner, but its
 *   `per_day` is used up, or the hub gave no count. Comes with `path_check`.
 */
export type Reason =
  | { code: 'rule'; rule: number }
  | { code: 'no_rule' }
  | { code: 'unknown_bot'; bot: BotId }
  | { code: 'invalid_topic' }
  | { code: 'path_check' }
  | { code: 'passed_on'; what: 'strangers_words' | 'private_data'; source: BotId; from: BotId; to: BotId; if_free?: true }
  | { code: 'without_approval'; rule: number }
  | { code: 'daily_cap'; rule: number }
  | { code: 'answer_shape'; rule: number }
  | { code: 'redacted'; detector: DetectorName }
  | { code: 'never_leaves'; bot: BotId; detector: DetectorName }
  | { code: 'invalid_rules'; path: string }
  | { code: 'error' };

export interface Decision {
  outcome: Outcome;
  reasons: Reason[];
  /**
   * The text to deliver, with every detector hit replaced by the detector's
   * name in brackets, such as `[card_number]`. A reply with an answer shape is
   * delivered in its plain form: trimmed, and lower case for yes-no. Present
   * only when the outcome is `allow` or `ask`.
   */
  text?: string;
}

/** A bot that another bot may contact: one entry of what `list_peers` shows. */
export interface Peer {
  bot: BotId;
  /** What the owner calls it, if the rule file says. */
  name?: string;
  /** The named topics a rule opens, in alphabetical order. */
  topics: Topic[];
  /** Whether a rule without `topics` opens every topic. A stricter rule can still block one. */
  any_topic: boolean;
}
