# Security

Status: beta. There is no tagged version yet. The first section lists what is built and tested; the requirements after it are goals, not claims about shipped behavior.

## Reporting a vulnerability

- Report a vulnerability privately, through GitHub's private vulnerability reporting: the Security tab of this repository, then "Report a vulnerability". Do not open a public issue, pull request or discussion for it.
- Say what you did, what happened and what you expected, and the commit you tested. A failing test is the best report: a scenario for `test/attack/` that should end blocked or held and does not.
- Test against a hub of your own, on your own machine or your own Cloudflare account. Never test against a hub someone else runs.
- You get an answer in the same report. A fix comes with a test that fails without it, and the scenario joins the attack suite. The report is published when the fix is released, with your name if you want it there.

## Supported versions

None. There is no release yet.

## What is built and tested so far

- A bot's identity comes from its key only. The key is read from the `Authorization` header and from nowhere else (`test/hub-identity.test.ts`).
- Stored keys are hashed with SHA-256. A key is 32 random bytes, so a fast hash is enough: there is nothing to guess. Hashes are compared in constant time.
- A request without a registered key never reaches the MCP server. The answer does not say whether the key was wrong or replaced (`test/hub-identity.test.ts`, `test/worker-oauth.test.ts`).
- A request from a web page (one that carries an `Origin` header) is refused unless its origin is listed.
- The policy engine decides allow, ask or block, and blocks on an invalid rule file or any error (`test/policy-evaluate.test.ts`). If the rules cannot be loaded, or the policy fails or returns something malformed, the hub blocks.
- The rule file is read as untrusted input (`test/hub-rules.test.ts`): YAML 1.2 core rules, one document, 64 KiB at most. Tags, anchors, aliases, merge keys, directives, duplicate keys, keys that are not text and empty values are refused, so `yes` or `no` is never read as true or false and an alias cannot be expanded into a huge file. A file with any problem yields no rules.
- Every message and reply passes one pipeline, and every decision is logged (`test/hub-pipeline.test.ts`, `test/hub-messaging.test.ts`). A blocked message is stored nowhere, and its log entry does not hold its text.
- Only the text the decision returned is stored and delivered. The text as it was sent is not kept.
- A bot that writes to an id the hub does not have is told only the ids `list_peers` shows it (`test/hub-talk.test.ts`).
- The same message sent again within 5 minutes, before the other bot wrote back, is delivered once, held once and counted once toward `per_day` (`test/hub-talk.test.ts`). The rules decide it each time. If they now decide otherwise, if the owner has allowed or denied the first one, or if something the other bot wrote back on that topic was delivered, it is a new message: it is held, or takes a place under `per_day`, like any other.
- A bot reads only its own inbox, and can answer only a message that was delivered to it, once.
- Text from a bot is delivered as one JSON string inside an envelope written by the hub. It is never placed in the hub's own wording.
- A message text is limited to 16 KiB and a request body to 128 KiB.
- The owner's setup routes exist only while a setup token of at least 32 characters is set. Without one, each of them is the same 404 as an unknown path. With one, they need the token in the `Authorization` header, compared as a hash in constant time, and refuse a request from a web page (`test/hub-setup.test.ts`, `test/worker-hub.test.ts`).
- The one exception is the first-run page, `/setup/start`, for an owner with only a phone. It takes the token in a form, only from the hub's own page, with tries limited before the token is looked at, the same sentence for every wrong token, and nothing cached. It only leads to a new enrollment link, and only while the hub has no passkey (`test/hub-first-run.test.ts`).
- The owner's setup page, `/owner/setup`, makes keys and puts a pasted rule file in use from a phone. It needs the owner's passkey session and a form from the hub's own page. A pasted file with a problem, or one pasted beside a rule file that changed since the page was made, changes nothing. A bot's old key is replaced only when the owner ticks that it stops working, and a new key is shown once, never cached (`test/hub-owner-setup.test.ts`).
- The owner's log page, `/owner/log`, only reads, behind the passkey session. It claims only what a page proves. A page from the first entry fits the chain from the start. A later page fits together, and leads on to the newer page the owner came from, checked by one more entry. Someone who can rewrite the store could still recompute a whole chain, and no page shows that the newest entries were cut away. The newest page says that, and any page that does not fit or does not lead on says so in a warning. Every name, topic and app name on it is escaped, and characters that hide or turn text around are written out (`test/hub-owner-log.test.ts`).
- The setup token can always add a passkey: `POST /setup/owner-link` makes an enrollment link whether or not one exists, because that is how the owner adds a new phone or recovers after losing one. It can, as it can do everything under `/setup`, so whoever has it can make themselves an owner. Treat it as the hub's master key, and remove `SETUP_TOKEN` once setup is done: that switches every setup route off, and setting it again switches them back on.
- A bot's key is returned once, when the owner asks for it, and only its hash is stored. The setup token is not a bot's key and a bot's key is not the setup token.
- A rule file with a problem never replaces the one in use, and a hub without a readable rule file allows nothing.
- On Cloudflare Workers, a message and its log entry are written in one transaction in a Durable Object's SQLite storage. The store's promises are tested against that storage in the local Workers runtime (`test/worker-store.test.ts`).
- The log is a hash chain, and `verifyLog()` detects a changed, removed, added or reordered entry (`test/store-log.test.ts`). It detects a cut tail only when given the expected last hash.

- A bot that strangers' words can reach through other bots without the owner, in a message or in a free-text reply, counts as reading untrusted content in the path check and in the envelope, so a stranger cannot steer a chain of bots that each look safe alone (`test/policy-evaluate.test.ts`, examples 21 and 22 in `test/policy-examples.test.ts`). Routes the owner approves message by message do not count, and neither do replies narrowed by an answer shape, unless the bot that answers can have private data too: then a stranger can have told it which of that data to give. A bot counts as well where that is so only if something now held were free, because freeing it would make it so.
- Private data is followed the same way: a bot that another bot's private data can reach without the owner, in a message or in any reply, counts as holding sensitive data in the path check. A number or a yes or no counts here, because it tells something. So private data, strangers' words and the power to act do not meet across a chain of routes without the owner being asked, on the last step, into a bot that can act. Where one of the two bots holds the data itself, both ways are held. Where it only passes through, what goes into a bot that can act is held, in any form, a number or a yes included, and the other way stays free. `test/policy-chain.test.ts` holds this against random teams, with a simulation that shares no code with the policy (`test/helpers/travel.ts`). It covers what the rules in use now let through, not what a bot read under earlier rules, and not where a bot passes on a message after the owner allowed it. Nor does it follow a number, a time or a yes from a bot that no private data can reach: a stranger can still have picked it, and once the owner has allowed the question it answers, other bots can pass it on to one that holds private data and can act.
- A route between two bots that have all three risk facts by the rule file is held for the owner, both ways; the line above says what is held when other bots pass one of the three on. The one exception is a rule the owner marks `without_approval`, which is accepted only with `answer: yes-no`, named topics, an answering bot that cannot act outside, and a cap of at most 20 questions in 24 hours (`test/policy-without-approval.test.ts`). The hub counts from its log and holds the cap when questions arrive together. The answer to a question that was neither counted nor allowed by the owner, such as one from before the rule was written, is held (`test/hub-without-approval.test.ts`). What it does not stop: each answer gives the asking bot one yes or no, so a tricked bot can piece a secret together slowly. The cap and the log are the limit on that.

- A bot may have a display name in the rule file (`test/policy-bot-names.test.ts`, `test/hub-bot-names.test.ts`, `test/attack/21-bot-names.test.ts`). A name decides nothing: a bot is the bot of its credential, and rules and `send` take ids only. A name with a character that is hidden or turns text around, one with a bracket or a quotation mark that could pass for the end of those the hub puts around it, one with a web address, an `@` or a `/command` that Telegram would make a link, one that is what the hub calls itself or the owner, and one that reads like another bot's name or id make the file invalid. The hub writes the id in front of every name. A name in a suggested file is shown to the owner as a change, in the hub's words, and nowhere else until the owner accepts it. If it would give a bot what another bot goes by now, the page says so in a warning of its own. Changing a name from the setup page needs what putting a file in use there needs: the owner's session, a form from the hub's own page, and the file the owner saw. Of two forms sent at the same moment, one is refused, so a new name never undoes a change to the rules. The log holds ids only.
- What names do not do yet: not every pair that looks alike is caught. Case, spaces, punctuation, accents, `1` for `l` and `0` for `o` are; letters of two alphabets, `rn` for `m` and other likenesses are not, so a name can look like another bot's. A name can also be a phrase that seems to speak for the hub or the owner, such as `approved by you`: only whole names such as `bobo` and `the owner` are refused. The id in front of the name is what says which bot it is, and a name that a bot suggests is used only once the owner accepts it.

- A held message reaches an inbox only if the owner allows it through an approval link (`test/hub-approvals.test.ts`). A link is signed with HMAC-SHA-256 under a secret of at least 32 characters, is bound to one message and one answer, works for 15 minutes and never past the message's 24 hours, and can be used once. A forged, altered, expired or reused link, and a link moved to another message, are all refused with the same answer as a link that never existed. Without a usable secret no link is issued and none is accepted.
- Opening a link changes nothing. Only a POST answers, so a link preview or a mail scanner cannot approve.
- Allowing delivers the text the owner was shown, once, even when requests arrive together: the store settles a held message at most once, in one transaction with its log entry (`test/helpers/store-contract.ts`, `test/worker-approvals.test.ts`). Denying and expiry never deliver, and the text is then no longer kept. If the store fails, nothing is delivered.
- The owner's waiting page, `/owner`, lists what waits, behind the passkey session (`test/hub-owner-waiting.test.ts`, `test/attack/22-waiting-page.test.ts`). It shows which bots and how long, never the text, the topic or the reasons. A signed-in owner can do two things there, each as a form from the hub's own page. **Read it** makes a link to one message, as signed, single-use and short-lived as any other. **Deny all** denies the messages of one bot that the page showed or counted, after a tick, each with its own log entry. Nothing can be allowed there without opening the message, and no rule changes. So whoever has the owner's session can answer held messages: it lasts an hour, in a cookie no script can read.
- At most 20 messages of one bot can wait for the owner, and its answers to each other bot are counted apart (`test/helpers/store-contract.ts`, `test/hub-teams.test.ts`). The next is blocked with `too_many_waiting` and kept nowhere. The store counts in the same transaction that keeps the message, so messages that arrive together cannot pass the limit. One bot never uses up another's places: a bot that asks a lot uses up only those for answers to itself.
- An approval decides one message. It reads no rule and changes none (its page reads the bots' names from a record of their own), and a message the owner allowed does not count toward `without_approval.per_day` (`test/hub-without-approval.test.ts`).
- The approval page has no script. It is served under `default-src 'none'`, with its one style sheet let through by hash, and cannot be framed or cached. Every bot-supplied value on it is escaped, and characters that cannot be seen or that turn text around are written out by their code. For a reply it shows the question too, in the same way, because a bare yes or a number tells the owner nothing without it.

What approvals do not do yet:

- Whoever holds a link can answer it. They can also read the message and, for a reply, the question it answers. A link is a credential for 15 minutes: do not paste it where others can read it. There is no sign-in in front of it. The page of either link of a message offers both answers, so the two links are one credential: an allow link and a deny link differ in what a POST to them does, not in who may answer.
- A Telegram notice is not sent again when its links run out: after 15 minutes the owner answers on the waiting page. A hub on Node tells nobody: it prints the links to its terminal, once, and the waiting page has new ones.
- Expiry is noticed when the hub next handles a message, so the log entry and the removal of the text can come later than the moment itself. An expired message is never delivered, whenever that is.
- A bot that fills its 20 places has its next held messages blocked until the owner answers some, or their 24 hours end. A tricked bot can shut itself out this way, but no other bot. Up to 20 answers to each bot that asks it can wait beside its own messages, so the owner may find more than 20 from one bot.
- The owner sees the sending bot's words, after redaction. A tricked bot's words can still mislead.

The owner's passkey (`test/hub-owner.test.ts`, `test/worker-hub.test.ts`):

- The owner signs in with a passkey, checked by SimpleWebAuthn. There is no password.
- A passkey is added only through a one-time link that works for 15 minutes. Of two answers that arrive together, one adds a passkey. Opening the link changes nothing.
- A passkey must verify the user and must have been made for this hub. A passkey for another site, an answer made on another page, a signature by another key, a challenge used twice or after 5 minutes, and a challenge issued for something else are all refused, with the same answer.
- A session lasts one hour, in a `__Host-` cookie that script cannot read. The store keeps only hashes of links, sessions and their tokens; nothing it keeps can sign anyone in.
- The pages run one script, let through by its hash, that writes to the page as text only. The POST routes take a POST only from the hub's own pages: the passkey routes take JSON only, and the waiting, setup and rules pages take forms only.

What the passkey does not do yet: a passkey cannot be removed without deleting the hub's data, and signing in is not logged.

Bots that sign in with OAuth, on Workers (`test/worker-oauth.test.ts`, `test/hub-connect.test.ts`, `test/hub-oauth-store.test.ts`):

- The authorization server is `@cloudflare/workers-oauth-provider`, not code of the hub's. It requires PKCE with `S256`, binds every code and token to this hub's `/mcp`, sends `iss`, and refuses a code used twice, a wrong verifier, another resource and a refresh for another resource.
- Only the owner, signed in with the passkey, connects an app, and only by a form from the hub's own page, in the browser that opened it. The app becomes a bot the rule file lists, and every token stands for that bot only.
- Everything an app says about itself is shown as text, with its hidden characters written out. The page has no script, and its form may send the browser on only to the hub and to the app's own address.
- A static key passes the same gate. A token for another resource and a request from a web page are refused.
- The owner ends every connection of a bot with one call.

- Every connection is logged, with the bot, the app's name as shown and where it sends the owner back to, before the app gets its code. The connect page says what the app gets (that bot's messages, and sending as it) and what that bot already has: a key, other apps.

What OAuth does not do yet: the owner cannot list connected apps or end one alone, only all of a bot's at once. On Node, bots sign in with static keys only.

Doorbells (`test/hub-doorbell.test.ts`):

- A ring says only that a message arrived for that bot. It carries that bot's id and display name, no message text, no sender, no topic and no message id, so it gives nothing away and a forged ring can only make a bot read its inbox.
- A ring carries the doorbell's key as a bearer token and signs its body with it, in the Standard Webhooks format.
- A doorbell URL must be https and must not hold a user name or password. A URL that names this machine or a private network, by name or by address in any spelling, is refused, and so is an IPv6 address that carries a private IPv4 address inside it (mapped, NAT64, 6to4 or Teredo) and a name under `.internal`, `.local` or `.home.arpa`. A ring never follows a redirect. A name is not looked up, so a public name that leads to a private address is not caught.
- Ringing never changes a delivery. Only a delivered message rings, after it is stored and logged. A ring that fails is not tried again, and rings to one bot are at least 5 seconds apart. The ring for a reply waits 2 seconds, and is left out if the bot got the reply from `wait_for_reply` by then.
- A doorbell set on the owner's setup page (`test/hub-owner-doorbell.test.ts`) needs the owner's passkey session and a form from the hub's own page. Its key is kept sealed with AES-GCM under a key derived from the approval secret, bound to the bot and the URL. The store, a backup and the log hold no usable key, and the page never shows it again. A key that no longer opens, after the approval secret changed or the URL was altered in the store, is never sent. A doorbell set with `DOORBELLS` wins and cannot be changed from the page.

`wait_for_reply` only reads (`test/hub-wait-for-reply.test.ts`). It answers only for a message the caller sent: another bot's message, a reply and an id that does not exist all get the same `unknown`. A bot may learn how its own question stands (`test/hub-talk.test.ts`): that the owner has to decide on it, that the owner denied it, that the time for that ran out, or that the rules now block every reply to it, which `list_peers` tells it about its own lines too. It shows a reply only once it is delivered. Until then, and after the owner denied it or its time ran out, the asking bot gets the same status, as late, as for a question nobody answered: otherwise which questions got a held answer would tell it one yes or no each (`test/attack/07-reading.test.ts`). It does not learn either that a reply was tried and blocked for what it said, or that the rules cannot be read: both are `waiting`.

Rate limits (`test/hub-rate.test.ts`, `test/worker-oauth.test.ts`):

- A bot may send 30 messages and replies a minute and 300 an hour, every try counted. Past that a send is blocked with `rate_limited` and nothing it sent is stored. The bot is told how long to wait. Only the first such block in a window is logged, so a bot in a loop cannot fill the log.
- Before sign-in, asking for a passkey prompt, and on Workers registering an app or opening the connect page, are limited to 20 in 10 minutes for an address and 200 an hour for the hub. Past that the answer is a 429.
- A count is one record per limit and subject, and expires with its window. A refused try writes nothing after the first of its window. An address is kept only as a hash. A count that cannot be read counts as full; in the pipeline, a store that fails blocks.

What rate limits do not do yet: the token endpoint is not limited (it writes only for a valid code or refresh token); on Node the address is not known, so only the hub-wide limit applies; and whoever uses up the hub-wide limit also makes the owner wait to sign in, and so to reach the waiting page, or to connect an app, for up to an hour. Links already sent keep working.

Rules a bot suggests (`test/hub-proposals.test.ts`):

- No bot changes a rule. A bot may only suggest a whole new rule file. It is put in use only by the owner's accept: on the page behind the passkey, as a form from the hub's own page, or through the setup routes with the setup token. Only the suggestion that waits can be accepted, once.
- Only a bot whose credential and whose entry in the rule file both say it reads no strangers' words, and that strangers' words cannot reach through other bots by the path check's own test, may read the rules or suggest. Other bots do not get the tools, and are refused if they call them.
- The owner reads what would change in the hub's own sentences, worked out from both files when the owner looks, with a flag when the suggestion lets more through. The bot's note is shown as the bot's words, with characters that hide or turn text around written out.
- A suggestion counts against the bot's rate limits, is limited to 64 KiB with a note of 2 KiB, and one waits at a time, for 7 days.

- Trying a message on the page runs the real policy under both sets of rules, and sends, keeps and logs nothing. The Telegram notice for a suggestion carries the bot's id, its name in use and counts, never the file or the note.

What suggestions do not do yet: suggestions and answers are not written to the log; and the sentences say what the rules say, not what the path check will hold, which the owner sees by trying a message.

Telling the owner on Telegram (`test/hub-telegram.test.ts`):

- The hub learns the owner's chat only from a one-time code sent from it, through routes behind the setup token or the owner's passkey session (`test/hub-owner-telegram.test.ts`). The code works once, for 15 minutes, and only its hash is kept. A code from a group, from a bot, or with other text around it is not taken.
- A notice carries the sender's and receiver's ids and display names, the topic and the two approval links, and nothing else: never the message text or the reasons it was held.
- A notice never delays or changes a message. One that fails is not tried again, and the message waits either way.
- The hub calls Telegram and never listens to it: it reads the bot's messages only while pairing, so nothing a stranger sends the bot reaches the hub. The bot token goes only to `api.telegram.org`.

What Telegram notices do not do yet: Telegram sees that a message waits, between which bots, what you call them, and on which topic; whoever can read the owner's chat can use the buttons for 15 minutes; and pairing and notices are not written to the log.

The attack suite (`test/attack/`, listed in its `README.md`):

- Each scenario is an attack a stranger or a tricked bot can really try, and each must end blocked or held. It drives the hub as a bot does, through the MCP SDK's client and the real policy, with the rule file stored as text and read on every use, as the Worker reads it.
- It covers the path check, straight and through a second bot, and private data that a clean bot in between would fetch, or that a stranger picks for it to give as a number; a claimed identity; a key sent anywhere but the `Authorization` header, forged or altered; secrets in free text, in look-alike or invisible characters, and split across messages; a reply that carries more than its answer shape, in look-alike or invisible characters too; a second reply; YAML tricks in the rule file; reading another bot's inbox or replies; text that tries to break out of the envelope; and messages and request bodies over the size limits. For the owner's side it covers approval links that are forged, altered, replayed, expired or moved; a GET that tries to approve; an approval that tries to change a rule; HTML and characters that turn text around on the approval page; doorbell URLs that point at a private address in odd spellings; a web page's `Origin`, at `/mcp`, at `/setup` and on signing the owner out; floods; questions sent together past the daily cap; the setup routes without a valid token; what a Telegram notice carries; and suggested rules, which change nothing until the owner accepts them, which no bot key, message or approval accepts, and which a bot that reads strangers' words, itself or through another bot without the owner, cannot read or make; and the owner's page for them, which takes an answer only from the owner, signed in, on the hub's own page, once, and an accept only beside the rules the owner saw, and whose Telegram notice carries neither the bot's note nor the file; and the first-run page, where every wrong setup token gets the same answer, tries are limited before the token is read, a form from another page is refused, the token is never sent back or kept, and a passkey already added means no new enrollment link; and the owner's setup and log pages, which change nothing for anyone but the owner, signed in, on the hub's own page, make a key only for a bot the rule file lists and never replace one silently, put no pasted file in use that has a problem or was pasted beside a file that changed since, and show what bots and apps named as data, saying when the log was changed; and the owner's waiting page, which gives a link to a held message, or denies the messages of a bot, only for the owner, signed in, on the hub's own page, and shows nothing a bot wrote; and a bot that tries to bury the owner in held messages. On the Workers runtime it covers OAuth misuse: a token for another resource, a missing or wrong PKCE verifier, a code used twice or by another app, a redirect the app did not register, consent the owner did not give, and a token that is forged, sent in the URL or from a web page, or used after the owner ends the connection; and that every connection, and nothing else, leaves an entry in the log, with the app's name made plain, and the log still verifies.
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

What bobo protects, from whom, and what it does not stop. Each attack named here has a scenario in the attack suite (`test/attack/`), and each scenario must end blocked or held.

### What bobo protects

- The owner's secrets. A bot that holds money, mail, files or accounts must not pass them to another bot that the owner did not allow, or in a form the owner did not allow.
- The owner's bots. Words a stranger wrote must not steer a bot that holds secrets and can act, whether they arrive straight from a bot that read them or through other bots in between.
- The owner's control. Only the owner writes the rules, answers held messages, gives out keys and connects apps. Nothing a bot sends changes any of these.
- The record. Every decision is logged, and the log shows if an entry was changed, removed, added or reordered.

### Who it protects them from

- **A stranger whose words a bot reads.** A web page, an email or a group chat can hold instructions, and a bot that reads untrusted content may follow them. This is the main threat. The stranger has no key, but can make a bot send anything that bot may send. The hub treats every bot's text as data, never as instructions; it marks a sender that strangers can reach; and the path check holds for the owner any route that joins untrusted content, sensitive data and the power to act, counting what other bots can pass on.
- **A tricked bot.** Any bot may be tricked at any time, so the hub trusts a bot only as far as its key and the rule file go. A bot cannot name itself, read another bot's inbox, answer a message that was not delivered to it, answer twice, or carry more in a reply than its answer shape lets through.
- **A stranger on the internet.** Anyone can reach the hub's address. Without a bot's key, the setup token, an approval link or the owner's passkey, they reach nothing but refusals, which are the same whatever was wrong, and rate limits on what can be asked before sign-in.
- **A web page the owner opens.** A request from a browser carries an `Origin` header and is refused at `/mcp` and `/setup`. The owner's pages take answers only from the hub's own pages, and the approval page runs no script and shows every character a bot sent.
- **An app that wants a token.** On Workers, only the owner, signed in with the passkey, connects an app, and the OAuth library requires PKCE and binds every token to this hub's `/mcp` and to the one bot the owner picked.
- **Someone who sees a link.** An approval link is signed, is for one message and one answer, and works once, for 15 minutes. Opening it changes nothing.

### What bobo trusts

- The owner, the owner's passkey and the setup token.
- The machine or the Cloudflare account that runs the hub, and the secrets set there.
- The risk facts the owner writes for each bot. If a bot that reads untrusted content is described as one that does not, the path check is only as right as that description.
- The libraries it builds on: the MCP SDK, the OAuth library on Workers and SimpleWebAuthn.

### What bobo does not stop

- **A leaked key.** Whoever holds a bot's key is that bot. A bot taken out of the rule file keeps its key and can still read what reached it before.
- **An app the owner is tricked into connecting.** On Workers, an app the owner connects becomes the bot the owner picks, until the owner ends that bot's connections. A stranger can name an app anything and send the owner a link to connect it. Each connection is logged, and the connect page says what the app gets and what that bot already has. Connections are not yet listed, and a second app for a bot does not end the first, so the owner sees one in the log, not on a page.
- **What the detectors cannot see.** The detectors look for card numbers, bank accounts, API keys, one-time codes and ID numbers in one message at a time, written in digits, look-alike digits or with invisible characters between them. A secret spelled out in words, encoded, reversed or split across messages passes them. Where the path check applies, each such message is held for the owner; on a route the owner allows freely, it is delivered. Answer shapes are the strong control: a reply that must be yes or no can carry nothing else.
- **What a bot already knows.** The path check works from the rules in use now. What a bot read under earlier rules, or in a message the owner allowed, it still has, and it may pass that on over a route that is open.
- **A slow leak through answers.** A `without_approval` rule lets a few yes-or-no answers a day through without the owner. A tricked bot can piece a secret together one answer at a time. The daily cap and the log are the limit on that.
- **Words that mislead the owner.** A held message shows the owner what the bot wrote. A tricked bot can write something that looks harmless.
- **What a bot does outside bobo.** The hub decides what passes between bots. It does not see a bot's own tools, mail or web requests.
- **Whoever runs the hub.** Someone with control of the machine or the Cloudflare account can read the store, change the rules and answer for the owner.
- **Traffic and timing.** A bot that was tricked can say something by when it answers, or by not answering, on a route where its answers are free. A reply you allow carries the time it was sent. A Telegram notice tells Telegram which bots and which topic. A watcher of the network can see when bots talk.
- **Floods past the limits.** Whoever uses up the hub-wide limit before sign-in also makes the owner wait, for up to an hour.
- **A cut log.** Entries cut from the end of the log are detected only by an owner who kept the last hash somewhere the hub cannot write.
- **A name that leads to a private address.** A doorbell URL is checked by its text. A public name that leads to a private address is not caught.
