# The rule file

Status: the schema is written; the engine that applies it is not. The expected decisions are in [test/policy-examples.test.ts](../../test/policy-examples.test.ts), marked as expected failures until the engine exists.

The rule file says which of your bots may send messages to which, on which topics, and what happens to each message. Anything it does not allow is blocked.

The rule file is YAML, checked against the types in [src/policy/schema.ts](../../src/policy/schema.ts). The code that loads the YAML is not written yet.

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
| `topics` | no | The topics the rule covers. If absent, the rule covers every topic. |
| `answer` | no | The only form a reply may take. If absent, a reply is free text. |
| `decision` | yes | `allow`: deliver it. `ask`: hold it until you approve. `block`: drop it. |

Rules have no order. When several cover the same message, the strictest decision wins: `block` over `ask` over `allow`.

### `topics`

The sending bot names one topic for each message. A topic is written like a bot id: 1 to 32 lowercase letters, digits and `-`, starting with a letter. A message whose topic no rule covers has no rule, even when another rule covers the same two bots on another topic.

Each bot can see which bots it may contact, and on which topics.

### `answer`

A reply answers a message, so it uses the rule and the topic of that message: a reply from `finance` to `calendar` uses the rule from `calendar` to `finance`. A rule from `finance` to `calendar` does not cover it.

An answer shape limits what a reply can carry at all, which is stronger than scanning free text.

| Shape | A reply fits when it is | Fits | Does not fit |
| --- | --- | --- | --- |
| `yes-no` | `yes` or `no` | `Yes` | `Yes, the balance is 4,210` |
| `number` | one number: an optional `-`, digits, and an optional `.` with more digits | `4210`, `-3.5` | `4,210`, `4210 NIS` |
| `time-window` | `HH:MM-HH:MM`, with an optional `YYYY-MM-DD` and a space in front; the end is after the start | `14:00-15:30`, `2026-12-03 14:00-15:30` | `after lunch` |

Space around the reply and letter case are ignored. A reply that does not fit is blocked. When several rules cover the message, the reply must fit every answer shape among them.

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
| `card_number` | 13 to 19 digits, spaces or `-` allowed between them, with a valid Luhn checksum |
| `bank_account` | an IBAN with a valid check number |
| `api_key` | keys with a well-known prefix, such as `AKIA`, `ghp_` or `sk-` |
| `one_time_code` | 4 to 8 digits next to a word like code, OTP, PIN or verification |
| `id_number` | national ID numbers (formats to be listed) |

A hit is redacted: the detector's name in brackets replaces what matched, and the rest of the message goes on. `Book it on card 4111 1111 1111 1111.` is delivered as `Book it on card [card_number].`

A hit of a kind on the sending bot's `never_leaves` list blocks the message instead.

Detection in free text misses things. Rules that list little and answer shapes carry the weight; detectors are the last check, not the first.

## Path check

A route is dangerous when the sender and the receiver together have all three risk facts: one reads untrusted content, one holds sensitive data, and one acts outside. Text from a stranger could then steer your sensitive data out.

Such a route is never delivered without you: an `allow` becomes `ask`. A `block` stays `block`.

In the example, `whatsapp` reads untrusted content and acts outside, and `assistant` holds sensitive data. The rule from `whatsapp` to `assistant` says `allow`, but every message on it is held for you.

## Decisions

The engine returns an outcome, `allow`, `ask` or `block`, the reasons for it, and, unless it blocks, the text to deliver after redaction. A reason names a rule (by its position, counting from 0), a bot or a detector. It never contains the message text or what matched.

These always block:

- a sender or receiver that is not in `bots`
- a message that no rule covers, unless `defaults.unlisted_pair` is `ask`
- a reply that does not fit its answer shape
- data on the sending bot's `never_leaves` list
- a rule file that is invalid in any way, such as a missing risk fact, an unknown field, a rule that names an unknown bot, or a `version` other than `1`
- any error while deciding

The sender always comes from the bot's credential. A name inside the message changes nothing.
