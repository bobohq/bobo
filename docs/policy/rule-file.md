# The rule file

Status: the engine that applies the rule file is written: `evaluate()` in [src/policy](../../src/policy). The decisions it must reach are in [test/policy-examples.test.ts](../../test/policy-examples.test.ts).

The rule file says which of your bots may send messages to which, on which topics, and what happens to each message. Anything it does not allow is blocked.

The rule file is YAML, checked against the types in [src/policy/schema.ts](../../src/policy/schema.ts). The code that loads the YAML is not written yet; the engine takes the file already parsed, and `checkRuleFile()` says where the first problem in it is.

## Example

```yaml
bots:
  finance:   { reads_untrusted: false, holds_sensitive: true,  acts_outside: true }
  whatsapp:  { reads_untrusted: true,  holds_sensitive: false, acts_outside: true }
  calendar:  { reads_untrusted: false, holds_sensitive: false, acts_outside: true }
  assistant: { reads_untrusted: false, holds_sensitive: true,  acts_outside: false }

rules:
  - from: whatsapp
    to: calendar
    topics: [scheduling]
    decision: allow
  - from: calendar
    to: finance
    topics: [budget-check]
    answer: yes-no        # finance may only answer yes or no
    decision: allow
  - from: whatsapp
    to: finance
    decision: ask         # every request goes to you first
  - from: [calendar, assistant]
    to: whatsapp
    topics: [scheduling]
    decision: allow
  - from: assistant
    to: whatsapp
    decision: block
  - from: whatsapp
    to: assistant
    topics: [reminders]
    decision: allow
  - from: calendar
    to: assistant
    topics: [scheduling]
    answer: time-window
    decision: allow
  - from: calendar
    to: finance
    topics: [budget-left]
    answer: number
    decision: allow
  - from: finance
    to: assistant
    topics: [spending]
    decision: allow

never_leaves:
  finance: [card_number, bank_account]

defaults:
  unlisted_pair: block
```

## Fields

### `version`

Optional. `1` if absent. Any other value makes the whole file invalid.

### `bots`

Every bot that may take part, by id. An id is 1 to 32 lowercase letters, digits and `-`, starting with a letter. A message from or to a bot that is not listed is blocked.

Each bot has three risk facts. All three are required:

| Fact | Question |
| --- | --- |
| `reads_untrusted` | Does it read content that strangers can write: web pages, inbound mail, group chats? |
| `holds_sensitive` | Does it hold private or sensitive data: money, mail, files, accounts? |
| `acts_outside` | Can it act outside bobo: send email, post, pay, make web requests? |

### `rules`

Each rule covers messages from any bot in `from` to any bot in `to`, on any topic in `topics`.

| Field | Required | Meaning |
| --- | --- | --- |
| `from`, `to` | yes | One bot id or a list. Each must be listed in `bots`. |
| `topics` | no | The topics the rule covers, at least one. If absent, the rule covers every topic. |
| `answer` | no | The only form a reply may take. If absent, a reply is free text. |
| `decision` | yes | `allow`: deliver it. `ask`: hold it until you approve. `block`: drop it. |

Rules have no order. When several cover the same message, the strictest decision wins: `block` over `ask` over `allow`.

### `topics`

The sending bot names one topic for each message. A topic is written like a bot id: 1 to 32 lowercase letters, digits and `-`, starting with a letter. A message whose topic is written any other way is blocked, even under a rule that covers every topic. A message whose topic no rule covers has no rule, even when another rule covers the same two bots on another topic.

Each bot can see which bots it may contact, and on which topics.

### `answer`

A reply answers a message, so it uses the rule and the topic of that message: a reply from `finance` to `calendar` uses the rule from `calendar` to `finance`. A rule from `finance` to `calendar` does not cover it. The rule's decision applies to the reply too: under an `ask` rule the reply is held for you as the message was.

An answer shape limits what a reply can carry at all, which is stronger than scanning free text.

| Shape | A reply fits when it is | Fits | Does not fit |
| --- | --- | --- | --- |
| `yes-no` | `yes` or `no` | `Yes` | `Yes, the balance is 4,210` |
| `number` | one number: an optional `-`, digits, and an optional `.` with more digits, 15 digits at most | `4210`, `-3.5` | `4,210`, `4210 NIS` |
| `time-window` | `HH:MM-HH:MM`, with an optional `YYYY-MM-DD` and a space in front; the end is after the start | `14:00-15:30`, `2026-12-03 14:00-15:30` | `after lunch` |

Space around the reply and letter case are ignored, and the reply is delivered in its plain form: ` Yes ` arrives as `yes`. A reply that does not fit is blocked. When several rules cover the message, the reply must fit every answer shape among them.

A reply with no answer shape is free text. The detectors still run on it.

### `never_leaves`

Per bot, the kinds of data that must never leave it. Each kind is the name of a [detector](#detectors). When a bot sends a message or a reply that contains one of its listed kinds, the whole message is blocked. No rule can allow it.

In the example, a card number or a bank account number in anything `finance` sends blocks it. A one-time code from `finance` is not on its list, so it is redacted like anywhere else.

### `defaults`

| Field | Values | Meaning |
| --- | --- | --- |
| `unlisted_pair` | `block` (if absent) or `ask` | What happens to a message between two listed bots that no rule covers. |

There is no `allow` here: nothing passes without a rule. A bot that is not listed in `bots` is always blocked.

## Detectors

These run on every message and reply, with or without an answer shape.

| Detector | Finds |
| --- | --- |
| `card_number` | 13 to 19 digits with a valid Luhn checksum, written together or in groups with spaces or `-` |
| `bank_account` | an IBAN with a valid check number, written together or in groups |
| `api_key` | keys with a well-known prefix: AWS (`AKIA`, `ASIA`), GitHub (`ghp_`, `github_pat_` and the like), GitLab (`glpat-`), `sk-` keys, Stripe (`sk_live_`, `rk_live_`), Slack (`xox…-`), Google (`AIza`), npm (`npm_`), Telegram bot tokens, JSON Web Tokens, and private key blocks |
| `one_time_code` | 4 to 8 digits, or two groups of 3, with a word like code, OTP, PIN or verification within a few words in the same sentence. English and Hebrew |
| `id_number` | an Israeli ID number (9 digits with a valid check digit), or a US Social Security number written `123-45-6789` |

A hit is redacted: the detector's name in brackets replaces what matched, and the rest of the message goes on. `Book it on card 4111 1111 1111 1111.` is delivered as `Book it on card [card_number].` Text that is held for you is redacted the same way.

Before they look, the detectors drop invisible characters and read odd spaces, dashes and full-width digits as plain ones, so `4111` and `1111` joined by a zero-width space is still found. Each detector reads the text once, so a long message costs time in proportion to its length.

A hit of a kind on the sending bot's `never_leaves` list blocks the message instead.

Detection in free text misses things. Rules that list little and answer shapes carry the weight; detectors are the last check, not the first.

## Path check

A route is dangerous when the sender and the receiver together have all three risk facts: one reads untrusted content, one holds sensitive data, and one acts outside. Text from a stranger could then steer your sensitive data out.

Such a route is never delivered without you: an `allow` becomes `ask`. A `block` stays `block`.

In the example, `whatsapp` reads untrusted content and acts outside, and `assistant` holds sensitive data. The rule from `whatsapp` to `assistant` says `allow`, but every message on it is held for you. Replies on such a route are held too.

## Decisions

The engine returns an outcome, `allow`, `ask` or `block`, the reasons for it, and, unless it blocks, the text to deliver after redaction. A reason names a rule (by its position, counting from 0), a bot or a detector. It never contains the message text or what matched. When several rules cover a message, the reasons name the ones that decided. A receiver's name that is not written like a bot id is left out of the reason, so a bot cannot write text of its choosing into your log.

These always block:

- a sender or receiver that is not in `bots`
- a topic that is not written like a topic
- a message that no rule covers, unless `defaults.unlisted_pair` is `ask`
- a reply that does not fit its answer shape
- data on the sending bot's `never_leaves` list
- a rule file that is invalid in any way, such as a missing risk fact, an unknown field, a rule that names an unknown bot, or a `version` other than `1`
- any error while deciding

The sender always comes from the bot's credential. A name inside the message changes nothing.
