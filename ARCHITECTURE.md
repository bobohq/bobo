# Architecture

Status: early. The policy engine and the store exist; the hub and the dashboard do not. This page describes the intended shape and says which parts are built.

bobo is one TypeScript package (strict mode, ES modules) that runs on Cloudflare Workers first and on Node second, from one codebase.

## Modules

| Module | Folder | Job |
| --- | --- | --- |
| `policy` | `src/policy` | Decides allow, ask or block for a message, given the owner's rules. Pure: no I/O, no dependencies. |
| `hub` | `src/hub` | HTTP, the MCP endpoint, sign-in, approvals and doorbells. Runs the pipeline. |
| `store` | `src/store` | Persistence behind one interface. An in-memory adapter exists; Durable Object SQLite and Node SQLite adapters are planned. |
| `dashboard` | `src/dashboard` | Server-rendered owner screens. The rule map is the main screen. |

## Boundaries

`policy` imports from no other module, no npm package and no Node built-in. A local ESLint rule (`eslint-rules/policy-purity.js`) fails the build on any such import, and `test/policy-purity.test.js` checks that the rule still catches them. A second lint rule keeps the globals that do I/O (`fetch`, `crypto`, `console`, timers and the like, listed in `eslint-rules/policy-globals.js`) out of `policy`, checked by `test/lint-policy-globals.test.js`.

The other modules are written against web-standard APIs (`Request`, `Response`, `fetch`, Web Crypto), so the same code runs on Workers and on Node. They use no Node built-in.

## The site

`site/` holds the landing page. It is not a module of the hub and nothing in `src` imports it. It imports `src/policy` and runs it in the browser, which works because `policy` is pure. The page is static: there is no server behind it and it sends nothing anywhere.

## The pipeline

Every message, reply and note passes the same six steps, in this order:

1. **Identify.** The caller's identity comes from its credential only. A name inside a message is never trusted.
2. **Find rule.** Find the owner's rule that covers the message. No matching rule means block.
3. **Path check.** Check the route against the three-property combination of the bots' risk facts.
4. **Content check.** Run the detectors and the `never_leaves` checks on the text.
5. **Deliver in envelope.** Deliver the message wrapped in an envelope. Bot-supplied text stays untrusted wherever it is shown or stored.
6. **Log.** Append the outcome to the hash-chained log.

An error during evaluation blocks the message.

The find-rule, path-check and content-check steps are implemented in `src/policy` as one function, `evaluate(rules, input)`, which returns the outcome, the reasons and the text to deliver. What it decides is specified in [docs/policy/rule-file.md](docs/policy/rule-file.md). The other steps are not implemented yet. The log that step 6 writes to exists: see [The store](#the-store).

## The store

Everything bobo keeps goes through one interface, `Store` in `src/store/types.ts`: the registered bots, the messages and the log. The hub talks to nothing else, so an adapter can be swapped without touching it. Every method is async.

| Kept | What it holds |
| --- | --- |
| Bots | The bot's id, the SHA-256 hash of its key and its three risk facts. The key itself is never stored. |
| Messages | Messages and replies that were allowed (`delivered`) or held for the owner (`pending`), with the text as the decision left it after redaction. Blocked text is never stored. |
| Log | One entry for every decision. An entry carries no message text. |

What the interface promises, whatever the adapter:

- A message is stored together with the log entry that records its decision, both or neither.
- A bot's inbox holds only delivered messages addressed to that bot.
- A message has at most one stored reply. Without this, a rule that limits a reply to yes or no could be turned into a channel for any amount of data, one reply at a time.
- Two bots cannot have the same key.

Adapters: `MemoryStore` (`src/store/memory.ts`) keeps everything in memory, for tests and local runs, and loses it when the process stops. The Durable Object SQLite and Node SQLite adapters are not written yet.

### The log

The log is a hash chain (`src/store/log.ts`). Each entry holds its position, the hash of the entry before it, and its own hash: SHA-256 over the position, the previous hash and the event, written as JSON with sorted keys. The first entry points at 64 zeros.

`verifyLog(entries)` recomputes the chain and reports the first entry that does not fit. It catches a changed, removed, added or reordered entry. It cannot by itself catch entries cut from the end, because a shorter chain is still a valid chain: for that, pass the hash of the last entry as you noted it earlier, kept somewhere the hub cannot write.

## One model, two views

The rule map and the rule file are two views of one rule model. Neither can express something the other cannot.
