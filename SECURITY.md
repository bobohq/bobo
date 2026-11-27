# Security

Status: skeleton. bobo is private and pre-release. No feature is implemented yet, so nothing below is a claim about shipped behavior.

## Reporting a vulnerability

To be filled in before the repository is public.

## Supported versions

None. There is no release yet.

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
