# Security

Status: early. bobo is private and pre-release. The first section lists what is built and tested; the requirements after it are goals, not claims about shipped behavior.

## Reporting a vulnerability

To be filled in before the repository is public.

## Supported versions

None. There is no release yet.

## What is built and tested so far

- A bot's identity comes from its key only. The key is read from the `Authorization` header and from nowhere else (`test/hub-identity.test.ts`).
- Stored keys are hashed with SHA-256. A key is 32 random bytes, so a fast hash is enough: there is nothing to guess. Hashes are compared in constant time.
- A request without a registered key never reaches the MCP server.
- A request from a web page (one that carries an `Origin` header) is refused unless its origin is listed.
- The policy engine decides allow, ask or block, and blocks on an invalid rule file or any error (`test/policy-evaluate.test.ts`). If the rules cannot be loaded, or the policy fails or returns something malformed, the hub blocks.
- The rule file is read as untrusted input (`test/hub-rules.test.ts`): YAML 1.2 core rules, one document, 64 KiB at most. Tags, anchors, aliases, merge keys, directives, duplicate keys, keys that are not text and empty values are refused, so `yes` or `no` is never read as true or false and an alias cannot be expanded into a huge file. A file with any problem yields no rules.
- Every message and reply passes one pipeline, and every decision is logged (`test/hub-pipeline.test.ts`, `test/hub-messaging.test.ts`). A blocked message is stored nowhere, and its log entry does not hold its text.
- Only the text the decision returned is stored and delivered. The text as it was sent is not kept.
- A bot reads only its own inbox, and can answer only a message that was delivered to it, once.
- Text from a bot is delivered as one JSON string inside an envelope written by the hub. It is never placed in the hub's own wording.
- A message text is limited to 16 KiB and a request body to 128 KiB.
- The owner's setup routes exist only while a setup token of at least 32 characters is set. Without one, each of them is the same 404 as an unknown path. With one, they need the token in the `Authorization` header, compared as a hash in constant time, and refuse a request from a web page (`test/hub-setup.test.ts`, `test/worker-hub.test.ts`).
- A bot's key is returned once, when the owner asks for it, and only its hash is stored. The setup token is not a bot's key and a bot's key is not the setup token.
- A rule file with a problem never replaces the one in use, and a hub without a readable rule file allows nothing.
- On Cloudflare Workers, a message and its log entry are written in one transaction in a Durable Object's SQLite storage. The store's promises are tested against that storage in the local Workers runtime (`test/worker-store.test.ts`).
- The log is a hash chain, and `verifyLog()` detects a changed, removed, added or reordered entry (`test/store-log.test.ts`). It detects a cut tail only when given the expected last hash.

- A route that joins all three risk facts is held for the owner. The one exception is a rule the owner marks `without_approval`, which is accepted only with `answer: yes-no`, named topics, an answering bot that cannot act outside, and a cap of at most 20 questions in 24 hours (`test/policy-without-approval.test.ts`). The hub counts from its log and holds the cap when questions arrive together (`test/hub-without-approval.test.ts`). What it does not stop: each answer gives the asking bot one yes or no, so a tricked bot can piece a secret together slowly. The cap and the log are the limit on that.

Not built yet: OAuth, rate limits, approvals, doorbells, the dashboard and the attack suite.

## Requirements the code must meet

These come from the project brief. Each one becomes a tested behavior before release.

- Default deny everywhere. An error during evaluation blocks.
- A bot's identity comes from its credential only. A name inside a message is never trusted.
- All bot-supplied text is untrusted wherever it is shown or stored. Message text is always escaped.
- The authorization server is a library, not hand-written code.
- Stored keys are hashed.
- Approval links are signed, single-use and short-lived. An approval never changes a rule.
- Doorbell URLs that point at private or loopback addresses are refused.
- Size limits and rate limits apply per bot.
- Strict content security policy on every page.
- No telemetry.
- An attack suite runs in CI. Each scenario must end blocked or held. A security test is never weakened to pass a build.

## Threat model

To be written.
