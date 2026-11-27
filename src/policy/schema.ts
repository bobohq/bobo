// The rule file: what the owner writes. docs/policy/rule-file.md explains each
// field in plain words. The rule map shows this same model, so a field added
// here must be shown there too.
//
// These types describe a rule file that is already parsed. The file on disk is
// untrusted input until evaluate() has checked it against these types.

/** A bot's id in the rule file: lowercase letters, digits and `-`, 1 to 32 characters, starting with a letter. */
export type BotId = string;

/** What happens to a message. */
export type Outcome = 'allow' | 'ask' | 'block';

/** The three risk facts the owner gives when registering a bot. All three are required. */
export interface RiskFacts {
  /** Can it read the owner's private data: mail, files, calendar, accounts? */
  reads_private_data: boolean;
  /** Does it read content that strangers can write: web pages, inbound mail, group chats? */
  reads_untrusted_content: boolean;
  /** Can it send anything outside bobo: email, posts, web requests? */
  can_send_out: boolean;
}

/** The detectors that run on every message and reply. */
export type DetectorName =
  | 'card_number'
  | 'bank_account'
  | 'api_key'
  | 'one_time_code'
  | 'id_number';

/** The shape a reply must have. A reply that does not fit is blocked. */
export type ReplyShape =
  | { shape: 'text'; max_length?: number }
  | { shape: 'yes_no' }
  | { shape: 'choice'; options: string[] }
  | { shape: 'number'; min?: number; max?: number }
  | { shape: 'date' };

/** One line of the rule file: which bots may send to which, and what happens. */
export interface Rule {
  from: BotId | BotId[];
  to: BotId | BotId[];
  decision: Outcome;
  /** If present, the receiver may reply, in this shape. If absent, replies are blocked. */
  reply?: ReplyShape;
  /** Detectors that do not block on this route. Every other detector still runs. */
  allow_detected?: DetectorName[];
}

/** A piece of text that must never appear in any message or reply. */
export interface NeverLeaves {
  /** Shown in the log and the dashboard instead of the text itself. */
  name: string;
  /** Matched ignoring case, spaces and punctuation. At least 4 letters or digits. */
  text: string;
}

export interface RuleFile {
  version: 1;
  bots: Record<BotId, RiskFacts>;
  rules: Rule[];
  never_leaves?: NeverLeaves[];
}

/** One message or reply to decide on. The hub fills `from` from the caller's credential. */
export interface Evaluation {
  /** A reply answers a message that went from `to` to `from`, and uses that message's rule. */
  kind: 'message' | 'reply';
  from: BotId;
  to: BotId;
  text: string;
}

/**
 * Why a decision came out the way it did. Reasons name rules, detectors and
 * never_leaves entries. They never contain the message text or what matched.
 */
export type Reason =
  | { code: 'rule'; rule: number }
  | { code: 'no_rule' }
  | { code: 'unknown_bot'; bot: BotId }
  | { code: 'path_check' }
  | { code: 'detector'; detector: DetectorName }
  | { code: 'never_leaves'; name: string }
  | { code: 'reply_shape'; rule: number }
  | { code: 'reply_not_allowed'; rule: number }
  | { code: 'invalid_rules'; path: string }
  | { code: 'error' }
  | { code: 'not_implemented' };

export interface Decision {
  outcome: Outcome;
  reasons: Reason[];
}
