# Architecture

Status: scaffold. The modules exist as nearly empty folders. This page describes the intended shape.

bobo is one TypeScript package (strict mode, ES modules) that runs on Cloudflare Workers first and on Node second, from one codebase.

## Modules

| Module | Folder | Job |
| --- | --- | --- |
| `policy` | `src/policy` | Decides allow, ask or block for a message, given the owner's rules. Pure: no I/O, no dependencies. |
| `hub` | `src/hub` | HTTP, the MCP endpoint, sign-in, approvals and doorbells. Runs the pipeline. |
| `store` | `src/store` | Persistence behind one interface, with two adapters: Durable Object SQLite and Node SQLite. |
| `dashboard` | `src/dashboard` | Server-rendered owner screens. The rule map is the main screen. |

## Boundaries

`policy` imports from no other module, no npm package and no Node built-in. A local ESLint rule (`eslint-rules/policy-purity.js`) fails the build on any such import, and `test/policy-purity.test.js` checks that the rule still catches them.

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

The find-rule, path-check and content-check steps are implemented in `src/policy` as one function, `evaluate(rules, input)`, which returns the outcome, the reasons and the text to deliver. What it decides is specified in [docs/policy/rule-file.md](docs/policy/rule-file.md). The other steps are not implemented yet.

## One model, two views

The rule map and the rule file are two views of one rule model. Neither can express something the other cannot.
