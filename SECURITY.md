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
- The policy engine decides allow, ask or block, and blocks on an invalid rule file or any error (`test/policy-evaluate.test.ts`). The hub does not call it for messages yet.
- The log is a hash chain, and `verifyLog()` detects a changed, removed, added or reordered entry (`test/store-log.test.ts`). It detects a cut tail only when given the expected last hash.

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
