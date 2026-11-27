# The rule file

Status: the schema is written; the engine that applies it is not. The expected decisions are in [test/policy-examples.test.ts](../../test/policy-examples.test.ts), marked as expected failures until the engine exists.

The rule file says which of your bots may send messages to which, and what happens to each message. Anything it does not allow is blocked.

The types are in [src/policy/schema.ts](../../src/policy/schema.ts). The file format on disk is not chosen yet. The examples here use YAML.

## Example

```yaml
version: 1

bots:
  assistant: { reads_private_data: false, reads_untrusted_content: true,  can_send_out: false }
  planner:   { reads_private_data: true,  reads_untrusted_content: false, can_send_out: false }
  calendar:  { reads_private_data: true,  reads_untrusted_content: false, can_send_out: false }
  mailer:    { reads_private_data: false, reads_untrusted_content: false, can_send_out: true }
  browser:   { reads_private_data: false, reads_untrusted_content: true,  can_send_out: true }

rules:
  - { from: assistant, to: planner, decision: allow, reply: { shape: text, max_length: 500 } }
  - { from: planner, to: calendar, decision: allow, reply: { shape: choice, options: [free, busy] } }
  - { from: planner, to: assistant, decision: ask }
  - { from: [assistant, calendar], to: mailer, decision: allow }
  - { from: assistant, to: mailer, decision: block }
  - { from: calendar, to: browser, decision: allow }
  - { from: mailer, to: planner, decision: allow, allow_detected: [one_time_code] }
  - { from: browser, to: planner, decision: block }

never_leaves:
  - { name: home address, text: 12 Herzl Street }
```

## Fields

### `version`

Always `1`. Any other value makes the whole file invalid.

### `bots`

Every bot that may take part, by id. An id is 1 to 32 lowercase letters, digits and `-`, starting with a letter. A message from or to a bot that is not listed is blocked.

Each bot has three risk facts. All three are required:

| Fact | Question |
| --- | --- |
| `reads_private_data` | Can it read your private data: mail, files, calendar, accounts? |
| `reads_untrusted_content` | Does it read content that strangers can write: web pages, inbound mail, group chats? |
| `can_send_out` | Can it send anything outside bobo: email, posts, web requests? |

### `rules`

Each rule covers messages from any bot in `from` to any bot in `to`. Both take one id or a list.

| Field | Required | Meaning |
| --- | --- | --- |
| `from`, `to` | yes | Bot ids. Each must be listed in `bots`. |
| `decision` | yes | `allow`: deliver it. `ask`: hold it until you approve. `block`: drop it. |
| `reply` | no | If present, the receiver may reply, in this shape. If absent, replies are blocked. |
| `allow_detected` | no | Detectors that do not block on this route. The other detectors still run. |

Rules have no order. When several cover the same message, the strictest decision wins: `block` over `ask` over `allow`.

### `reply`

A reply answers a message, so it uses the rule of that message: a reply from `calendar` to `planner` uses the rule from `planner` to `calendar`. A rule from `calendar` to `planner` does not cover it.

| Shape | A reply fits when it is |
| --- | --- |
| `{ shape: text, max_length: 500 }` | any text, at most `max_length` characters (if given) |
| `{ shape: yes_no }` | `yes` or `no` |
| `{ shape: choice, options: [free, busy] }` | exactly one of the options |
| `{ shape: number, min: 0, max: 10 }` | a number, within `min` and `max` (if given) |
| `{ shape: date }` | a date written `YYYY-MM-DD` |

Space around the reply and letter case are ignored. A reply that does not fit is blocked. When several rules cover the message, the reply must fit all of them.

### `never_leaves`

Text that must never appear in any message or reply, such as your home address or passport number. Each entry has a `name`, which the log and the dashboard show, and the `text` itself, which they never show.

Matching ignores letter case, spaces and punctuation, so `12-HERZL street` matches `12 Herzl Street`. The text must contain at least 4 letters or digits. A match always blocks. No rule can allow it.

## Detectors

These run on every message and reply. A hit blocks, unless the rule lists the detector in `allow_detected`.

| Detector | Finds |
| --- | --- |
| `card_number` | 13 to 19 digits, spaces or `-` allowed between them, with a valid Luhn checksum |
| `bank_account` | an IBAN with a valid check number |
| `api_key` | keys with a well-known prefix, such as `AKIA`, `ghp_` or `sk-` |
| `one_time_code` | 4 to 8 digits next to a word like code, OTP, PIN or verification |
| `id_number` | national ID numbers (formats to be listed) |

## Path check

A route is dangerous when, between the sender and the receiver, it joins all three risk facts: a bot that reads private data, a bot that reads untrusted content, and a bot that can send out. Text from a stranger could then steer your private data out.

Such a route is never delivered without you: an `allow` becomes `ask`. A `block` stays `block`.

## Decisions

The engine returns an outcome, `allow`, `ask` or `block`, and the reasons for it. A reason names a rule (by its position, counting from 0), a detector or a `never_leaves` entry. It never contains the message text or what matched.

These always block:

- a sender or receiver that is not in `bots`
- a route that no rule covers
- a rule file that is invalid in any way, such as a missing risk fact, an unknown field, a rule that names an unknown bot, or a `version` other than `1`
- any error while deciding

The sender always comes from the bot's credential. A name inside the message changes nothing.
