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

- A bot that strangers' words can reach through other bots without the owner, in a message or in a free-text reply, counts as reading untrusted content in the path check and in the envelope, so a stranger cannot steer a chain of bots that each look safe alone (`test/policy-evaluate.test.ts`, examples 21 and 22 in `test/policy-examples.test.ts`). Routes the owner approves message by message, and replies narrowed by an answer shape, do not count.
- A route that joins all three risk facts is held for the owner. The one exception is a rule the owner marks `without_approval`, which is accepted only with `answer: yes-no`, named topics, an answering bot that cannot act outside, and a cap of at most 20 questions in 24 hours (`test/policy-without-approval.test.ts`). The hub counts from its log and holds the cap when questions arrive together (`test/hub-without-approval.test.ts`). What it does not stop: each answer gives the asking bot one yes or no, so a tricked bot can piece a secret together slowly. The cap and the log are the limit on that.

- A held message reaches an inbox only if the owner allows it through an approval link (`test/hub-approvals.test.ts`). A link is signed with HMAC-SHA-256 under a secret of at least 32 characters, is bound to one message and one answer, works for 15 minutes and never past the message's 24 hours, and can be used once. A forged, altered, expired or reused link, and a link moved to another message, are all refused with the same answer as a link that never existed. Without a usable secret no link is issued and none is accepted.
- Opening a link changes nothing. Only a POST answers, so a link preview or a mail scanner cannot approve.
- Allowing delivers the text the owner was shown, once, even when requests arrive together: the store settles a held message at most once, in one transaction with its log entry (`test/helpers/store-contract.ts`, `test/worker-approvals.test.ts`). Denying and expiry never deliver, and the text is then no longer kept. If the store fails, nothing is delivered.
- An approval decides one message. It reads no rule and changes none, and a message the owner allowed does not count toward `without_approval.per_day` (`test/hub-without-approval.test.ts`).
- The approval page has no script. It is served under `default-src 'none'`, with its one style sheet let through by hash, and cannot be framed or cached. Every bot-supplied value on it is escaped, and characters that cannot be seen or that turn text around are written out by their code.

What approvals do not do yet:

- Whoever holds a link can answer it. A link is a credential for 15 minutes: do not paste it where others can read it. There is no sign-in in front of it. The page of either link of a message offers both answers, so the two links are one credential: an allow link and a deny link differ in what a POST to them does, not in who may answer.
- A Telegram notice is not sent again when its links run out: after 15 minutes the owner reads new links from `GET /setup/held`, which needs the setup token. A hub on Node tells nobody: it prints the links to its terminal, once, and if they run out before the owner answers, the message stays held until it expires.
- Expiry is noticed when the hub next handles a message, so the log entry and the removal of the text can come later than the moment itself. An expired message is never delivered, whenever that is.
- Nothing limits how many messages a bot can have held.
- The owner sees the sending bot's words, after redaction. A tricked bot's words can still mislead.

The owner's passkey (`test/hub-owner.test.ts`, `test/worker-hub.test.ts`):

- The owner signs in with a passkey, checked by SimpleWebAuthn. There is no password.
- A passkey is added only through a one-time link that works for 15 minutes. Of two answers that arrive together, one adds a passkey. Opening the link changes nothing.
- A passkey must verify the user and must have been made for this hub. A passkey for another site, an answer made on another page, a signature by another key, a challenge used twice or after 5 minutes, and a challenge issued for something else are all refused, with the same answer.
- A session lasts one hour, in a `__Host-` cookie that script cannot read. The store keeps only hashes of links, sessions and their tokens; nothing it keeps can sign anyone in.
- The pages run one script, let through by its hash, that writes to the page as text only. The POST routes take JSON only from the hub's own pages.

What the passkey does not do yet: a passkey cannot be removed without deleting the hub's data, and signing in is not logged.

Bots that sign in with OAuth, on Workers (`test/worker-oauth.test.ts`, `test/hub-connect.test.ts`, `test/hub-oauth-store.test.ts`):

- The authorization server is `@cloudflare/workers-oauth-provider`, not code of the hub's. It requires PKCE with `S256`, binds every code and token to this hub's `/mcp`, sends `iss`, and refuses a code used twice, a wrong verifier, another resource and a refresh for another resource.
- Only the owner, signed in with the passkey, connects an app, and only by a form from the hub's own page, in the browser that opened it. The app becomes a bot the rule file lists, and every token stands for that bot only.
- Everything an app says about itself is shown as text, with its hidden characters written out. The page has no script, and its form may send the browser on only to the hub and to the app's own address.
- A static key passes the same gate. A token for another resource and a request from a web page are refused.
- The owner ends every connection of a bot with one call.

What OAuth does not do yet: connections are not logged, and the owner cannot list connected apps. On Node, bots sign in with static keys only.

Doorbells (`test/hub-doorbell.test.ts`):

- A ring says only that a message arrived for that bot. It carries no message text, no sender, no topic and no message id, so it gives nothing away and a forged ring can only make a bot read its inbox.
- A ring carries the doorbell's key as a bearer token and signs its body with it, in the Standard Webhooks format.
- A doorbell URL must be https and must not hold a user name or password. A URL that names this machine or a private network, by name or by address in any spelling, is refused, and so is an IPv6 address that carries a private IPv4 address inside it (mapped, NAT64, 6to4 or Teredo) and a name under `.internal`, `.local` or `.home.arpa`. A ring never follows a redirect. A name is not looked up, so a public name that leads to a private address is not caught.
- Ringing never changes a delivery. Only a delivered message rings, after it is stored and logged. A ring that fails is not tried again, and rings to one bot are at least 5 seconds apart.

`wait_for_reply` only reads (`test/hub-wait-for-reply.test.ts`). It answers only for a message the caller sent: another bot's message, a reply and an id that does not exist all get the same `unknown`. It shows a reply only once it is delivered.

Rate limits (`test/hub-rate.test.ts`, `test/worker-oauth.test.ts`):

- A bot may send 30 messages and replies a minute and 300 an hour, every try counted. Past that a send is blocked with `rate_limited` and nothing it sent is stored. Only the first such block in a window is logged, so a bot in a loop cannot fill the log.
- Before sign-in, asking for a passkey prompt, and on Workers registering an app or opening the connect page, are limited to 20 in 10 minutes for an address and 200 an hour for the hub. Past that the answer is a 429.
- A count is one record per limit and subject, and expires with its window. A refused try writes nothing after the first of its window. An address is kept only as a hash. A count that cannot be read counts as full; in the pipeline, a store that fails blocks.

What rate limits do not do yet: the token endpoint is not limited (it writes only for a valid code or refresh token); on Node the address is not known, so only the hub-wide limit applies; and whoever uses up the hub-wide limit also makes the owner wait to sign in or connect an app, for up to an hour.

Telling the owner on Telegram (`test/hub-telegram.test.ts`):

- The hub learns the owner's chat only from a one-time code sent from it, through routes behind the setup token. The code works once, for 15 minutes, and only its hash is kept. A code from a group, from a bot, or with other text around it is not taken.
- A notice carries the sender's and receiver's ids, the topic and the two approval links, and nothing else: never the message text or the reasons it was held.
- A notice never delays or changes a message. One that fails is not tried again, and the message waits either way.
- The hub calls Telegram and never listens to it: it reads the bot's messages only while pairing, so nothing a stranger sends the bot reaches the hub. The bot token goes only to `api.telegram.org`.

What Telegram notices do not do yet: Telegram sees that a message waits, between which bots and on which topic; whoever can read the owner's chat can use the buttons for 15 minutes; and pairing and notices are not written to the log.

The attack suite (`test/attack/`, listed in its `README.md`):

- Each scenario is an attack a stranger or a tricked bot can really try, and each must end blocked or held. It drives the hub as a bot does, through the MCP SDK's client and the real policy, with the rule file stored as text and read on every use, as the Worker reads it.
- It covers the path check, straight and through a second bot; a claimed identity; a key sent anywhere but the `Authorization` header, forged or altered; secrets in free text, in look-alike or invisible characters, and split across messages; a reply that carries more than its answer shape, in look-alike or invisible characters too; a second reply; YAML tricks in the rule file; reading another bot's inbox or replies; text that tries to break out of the envelope; and messages and request bodies over the size limits. For the owner's side it covers approval links that are forged, altered, replayed, expired or moved; a GET that tries to approve; an approval that tries to change a rule; HTML and characters that turn text around on the approval page; doorbell URLs that point at a private address in odd spellings; a web page's `Origin`; floods; questions sent together past the daily cap; the setup routes without a valid token; and what a Telegram notice carries. On the Workers runtime it covers OAuth misuse: a token for another resource, a missing or wrong PKCE verifier, a code used twice or by another app, a redirect the app did not register, consent the owner did not give, and a token that is forged, sent in the URL or from a web page, or used after the owner ends the connection.
- What it shows the hub does not stop: a bot taken out of the rule file keeps its key. It can send to no one and receive from no one, but it still reads what reached it before, and the owner cannot give it a new key until it is back in the file.
- CI runs it as a step of its own, and it must pass. A scenario is never weakened to pass a build.

Not built yet: telling the owner on Node that a message waits, the dashboard, and OAuth on Node.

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
