# Architecture

Status: beta. The policy engine, the store, key sign-in, the MCP endpoint with its tools and the message pipeline exist: two bots can exchange a message under the owner's rules. There are two entry points: Cloudflare Workers, with the data in a Durable Object's SQLite storage, and Node, in memory. The Workers entry has been run on the local Workers runtime only. The owner can allow or deny a held message through a signed link, signs in to the hub with a passkey, and finds what waits on a page behind it. On Workers a bot can sign in with OAuth, and the owner approves it with that passkey. A bot can have a doorbell, which the hub rings when a message is delivered to it. On Workers the hub can tell the owner on Telegram that a message waits. A bot can suggest new rules, and only the owner can put them in use. The dashboard is not built. This page describes the intended shape and says which parts are built.

bobo is one TypeScript package (strict mode, ES modules) that runs on Cloudflare Workers first and on Node second, from one codebase.

## Modules

| Module | Folder | Job |
| --- | --- | --- |
| `policy` | `src/policy` | Decides allow, ask or block for a message, given the owner's rules. Pure: no I/O, no dependencies. |
| `hub` | `src/hub` | HTTP, the MCP endpoint, sign-in, approvals and doorbells. Runs the pipeline. |
| `store` | `src/store` | Persistence behind one interface. Two adapters: in memory, and SQLite as a Durable Object has it. A Node SQLite adapter is planned. |
| `dashboard` | `src/dashboard` | Server-rendered owner screens. The rule map is the main screen. |

## Boundaries

`policy` imports from no other module, no npm package and no Node built-in. A local ESLint rule (`eslint-rules/policy-purity.js`) fails the build on any such import, and `test/policy-purity.test.js` checks that the rule still catches them. A second lint rule keeps the globals that do I/O (`fetch`, `crypto`, `console`, timers and the like, listed in `eslint-rules/policy-globals.js`) out of `policy`, checked by `test/lint-policy-globals.test.js`.

The other modules are written against web-standard APIs (`Request`, `Response`, `fetch`, Web Crypto), so the same code runs on Workers and on Node. They use no Node built-in.

## The site

`site/` holds the landing page, the docs pages for owners and the cookbook. It is not a module of the hub and nothing in `src` imports it. The landing page and the recipe pages import `src/policy` and run it in the browser, which works because `policy` is pure. A recipe page also loads its rule file with the hub's own loader, `src/hub/rules.ts`. The pages are static: there is no server behind them and they send nothing anywhere.

## The pipeline

Every message, reply and note passes the same six steps, in this order:

1. **Identify.** The caller's identity comes from its credential only. A name inside a message is never trusted. A bot that sends too often is blocked here: see [Rate limits](#rate-limits).
2. **Find rule.** Find the owner's rule that covers the message. No matching rule means block.
3. **Path check.** Check the route against the three-property combination of the bots' risk facts. A bot that strangers' words can reach through other bots without the owner counts as reading untrusted content, and one that private data can reach that way counts as holding it (`src/policy/path.ts`).
4. **Content check.** Run the detectors and the `never_leaves` checks on the text.
5. **Deliver in envelope.** Deliver the message wrapped in an envelope. Bot-supplied text stays untrusted wherever it is shown or stored.
6. **Log.** Append the outcome to the hash-chained log.

An error during evaluation blocks the message.

A rule may carry `without_approval`, which lets a few yes-or-no questions a day pass the path check without the owner ([docs/policy/rule-file.md](docs/policy/rule-file.md#without-approval)). The policy stays pure: it holds such a question with the reason `daily_cap` until the hub tells it, in `passed_without_approval`, how many have passed from that bot to that bot in the last 24 hours. The hub counts them from its own log (`src/hub/cap.ts`), and counts, decides again and stores one such message at a time, so two that arrive together cannot both take the last place. The count reads the log back from its newest entry and stops at the first entry written more than an hour before the 24 hours began, so its cost grows with the last day's messages and not with the whole log. The hour is room for two requests that overlap, whose entries can be written out of time order by a few seconds; a hub clock that stepped back by more than an hour could make the count miss questions. A yes or no comes back under such a rule only to a question that was counted, or that the owner allowed. The hub finds the question's own log entry, and if it was neither, as when the question passed before the owner wrote the rule, tells the policy so in `question_not_counted`, and the answer is held. The one-at-a-time rule holds within one running hub, which is what a Durable Object and the Node entry are.

The pipeline is one function, `submit()` in `src/hub/pipeline.ts`. `send` and `reply` both call it, and nothing reaches an inbox any other way.

| Step | Where it happens |
| --- | --- |
| 1. Identify | Before `submit()`: see [Sign-in](#sign-in). The sender is the caller. A submission has no field for it. |
| 2 to 4 | One call to the policy's `evaluate(rules, input)`, which returns a decision: `allow`, `ask` or `block`, the reasons, and the text to deliver after redaction. What it decides is specified in [docs/policy/rule-file.md](docs/policy/rule-file.md). The call goes through `decide()` in `src/hub/decide.ts`, which turns a failure into a block. |
| 5. Deliver | `allow`: the message is stored as `delivered` and shows in the receiver's inbox. `ask`: it is stored as `pending` and shows nowhere unless the owner allows it: see [Approvals](#approvals). `block`: nothing is stored. |
| 6. Log | One entry per submission, whatever the outcome, written together with the message if one is stored: see [The store](#the-store). The one exception: of the sends a rate limit blocks, only the first in a window is logged. |

What `submit()` guarantees:

- **The stored text is the text the decision returned**, never the text that was sent. What a detector redacted is kept nowhere.
- **A blocked message leaves only a log entry**, and the entry holds the reasons but not the text.
- **Anything unexpected ends blocked:** the rules fail to load, the policy throws or returns something that is not a well-formed decision, or the store fails. If even the block cannot be logged, the caller gets an error and no receipt. The policy does not fail this way itself; the hub does not rely on that.
- **A message text is at most 16 KiB** (UTF-8 bytes). A longer one is blocked and logged before the policy is asked.
- **A bot sends at most 30 a minute and 300 an hour.** Past that, a send is blocked with `rate_limited` before anything else is looked at: see [Rate limits](#rate-limits).
- **At most 20 messages of one bot wait for the owner at a time.** The next one that would be held is blocked with `too_many_waiting`. Its answers are counted for each bot they go to: see [How many may wait](#how-many-may-wait).
- **A reply goes back along the message it answers**, on that message's topic. Only the bot the message was delivered to can answer it, a message can be answered once, and a reply cannot itself be answered: the bot that received one gets `reply_to_reply`, and goes on with `send`. An answer to a reply would open a line of talk that no rule covers and no cap counts. A blocked reply does not use up the one answer. A held reply does, whatever the owner then decides.
- **The same message sent again within 5 minutes is one message.** A bot that got an error or no result does not know whether its message arrived, so it may send it again. If the first one still stands (same sender, receiver, topic and stored text; delivered without the owner, or still waiting for the owner), nothing the receiver wrote back on that topic was delivered since, and the rules of now decide it the same way, the bot gets the first receipt with `duplicate: true`. Nothing is delivered, no doorbell rings, the owner is not asked, and no place under `per_day` is taken. The try counts for the rate limit and is logged with the reason `duplicate`. It is a new message if the rules now decide otherwise, if they now count the question under `without_approval` and did not when it passed, if the owner has allowed or denied the first one, because an approval is for one message only, or if the receiver has written back: its answer, or any other message of it to the sender on that topic, was delivered after the first one. In that last case the same words ask anew, or answer something else, as a second "yes" does, and the old answer must not pass for a new one. Only what was delivered counts, never an answer that is held or was denied, so a bot learns nothing here that its inbox does not show it. The cost: a bot that lost its receipt and sends again after the other one wrote is heard twice.
- **Names are checked before anything else.** A receiver or topic that is not a well-formed name is refused, and what was given in its place is never written to the log. The hub never turns one name into another: `Dinner budget` is refused, and the error gives the allowed form and says to write `dinner-budget`.

The sender gets a receipt: `delivered`, `held` or `blocked`, with reason codes such as `no_rule`, `too_large` or `rate_limited`. Which rule matched and which detector fired stay in the log, for the owner. For a reason a bot can do something about, `send` and `reply` add `help`, a fixed sentence of the hub's (`src/hub/mcp.ts`). So does `send` when the message is held: it says to call `wait_for_reply` before telling the owner how it stands, because the inbox does not show a denial and nothing rings for one. A held reply gets no such words, since `wait_for_reply` answers `unknown` to a reply's id. When `send` gives `unknown_bot`, `peers` comes with it: the ids `list_peers` shows that bot and no other.

### The envelope

A delivered message is shown to its receiver in an envelope (`src/hub/envelope.ts`):

```json
{
  "id": "5f0c…",
  "kind": "message",
  "from": "whatsapp",
  "topic": "scheduling",
  "sender_reads_untrusted": true,
  "sent_at": "2026-12-04T09:00:00.000Z",
  "text": "Lunch at 1?"
}
```

`from`, `topic` and `sender_reads_untrusted` are stated by the hub. `text` is what the sender wrote, and it is data: it travels as one JSON string and is never joined into a sentence of the hub's, so nothing in it can pass for something the hub said. Every inbox page carries the same fixed notice saying so. The notice also says that answering a question in a message is fine, with `reply`.

## The hub

`createHub()` in `src/hub/app.ts` returns a [Hono](https://hono.dev) app with these routes: `GET /`, a health line, `/mcp`, the MCP endpoint, and `GET` and `POST /approvals/<link>`, where the owner answers a held message. Everything else is a 404. The owner's [setup routes](#setup-routes) are a second app, mounted beside it by the Workers entry. The hub is given a store and a function that returns the rule file; it reads no configuration of its own.

### Sign-in

A bot signs in with a static key, sent as `Authorization: Bearer <key>` on every request, or, on Workers, with OAuth: see [Bots that sign in with OAuth](#bots-that-sign-in-with-oauth). Either way the bot is whatever its credential says. The points below are about keys.

- A key is 32 random bytes, issued by `registerBot()` and shown once. The store keeps only its SHA-256 hash.
- `identify()` hashes the key it was sent and compares the hash with every registered bot's, in constant time and without stopping at a match.
- The bot's id comes from that match and from nowhere else. No header, tool argument or message text can name a different bot.
- A missing or unknown key gets a 401, and the request never reaches the MCP server. The body says that no key in use came with the request and that the owner can make a new one, in the same words for no key, a wrong key and a replaced one. On Workers the OAuth library answers a request that carries no bearer credential itself, with an empty body. A key is accepted only in the `Authorization` header, never in the address.
- A request that carries an `Origin` header comes from a web page, not a bot. It is refused with a 403 unless the origin is listed in `allowedOrigins`, which is empty by default.
- A request body over 128 KiB is refused with a 413 before it is parsed.

### The owner's passkey

The owner signs in with a passkey: the face, fingerprint or screen lock of a phone or computer. There is no password. `src/hub/owner.ts` holds the routes and `src/hub/owner-page.ts` the pages. Each page for the signed-in owner has the same bar, from `src/hub/page.ts`: Waiting, Your hub, What happened, Suggestions, and Sign out. Beside Waiting stands how many messages wait, if any do. The number is put in as the page leaves the hub, for the signed-in owner only, and is left out if it cannot be read. The page that connects an app is the exception: an app sent the owner there to decide one thing, so it has the mark alone and no way off it but the two answers. Passkeys are checked by [SimpleWebAuthn](https://simplewebauthn.dev/) (`@simplewebauthn/server`), not by code of the hub's. A session opens the owner's pages, the first of which is [what waits](#where-the-owner-finds-what-is-waiting), and the page where the owner connects a bot that signs in with OAuth.

| Route | What it does |
| --- | --- |
| `GET /owner/enroll/<token>` | The page that adds a passkey. It changes nothing: a link preview adds no passkey. |
| `POST /owner/enroll/<token>/options` | Options for the browser's passkey prompt, with a new challenge. |
| `POST /owner/enroll/<token>` | Checks what the prompt made, adds the passkey, ends the link and starts a session. |
| `GET /owner/sign-in` | The sign-in page. `next` says where to go after it, on this hub only. |
| `POST /owner/sign-in/options` | Options for the prompt, with a new challenge. They name no passkey, so they say nothing about which exist. |
| `POST /owner/sign-in` | Checks the passkey's answer and starts a session. |
| `POST /owner/sign-out` | Ends the session. Like the other POST routes, it is taken only from a page of this hub. |
| `GET /owner` | What waits for the owner: see [Where the owner finds what is waiting](#where-the-owner-finds-what-is-waiting). Anyone else is sent to sign in. |
| `POST /owner/waiting/read` | Makes a link to one message that waits and leads to it. |
| `POST /owner/waiting/stop` | Denies the messages of one bot that wait, once the owner ticks it. |
| `GET /owner/rules` | Rules a bot suggested: see [Rules a bot suggests](#rules-a-bot-suggests). |
| `POST /owner/rules/try` | The same page, with what the rules now and the suggestion decide for one message. |
| `POST /owner/rules/answer` | Puts the suggestion in use, or rejects it. |
| `GET /owner/setup` | The owner's setup page, for a phone: the address the bots connect to, each bot the rule file lists with whether it has a key and how many apps are connected as it, and the rule file. |
| `POST /owner/setup/key` | A new key for a bot the rule file lists, shown once. |
| `POST /owner/setup/name` | Changes a bot's name in the rule file in use, or removes it: see [Names for bots](#names-for-bots). |
| `POST /owner/setup/rules` | Puts a pasted rule file in use. |
| `POST /owner/setup/telegram/start` | Shows a link that pairs the owner's Telegram chat. Only with `TELEGRAM_BOT_TOKEN`. |
| `POST /owner/setup/telegram/finish` | Keeps the chat that pressed Start with that link as the owner's. |
| `POST /owner/setup/telegram/stop` | Forgets the owner's chat, once the owner ticks that notices stop. |
| `POST /owner/setup/doorbell` | Sets or replaces a bot's doorbell, its key sealed. Only with an approval secret: see [Doorbells](#doorbells). |
| `POST /owner/setup/doorbell/remove` | Removes it, once the owner ticks that it stops ringing. |
| `GET /owner/log` | What happened, newest first, 25 entries a page (`?before=` for older ones), each in the hub's words. It only reads, a page at a time, with `readLogBackward` and `verifyLogPage`, and says only what a page proves. A page from the first entry fits the chain from the start. A later page fits together within itself. An older page is read with one entry more, the first entry of the newer page the owner came from, and leads on to it only if that entry's `prev` is the page's last hash. No page can show that the newest entries were cut away, and the newest page says so. Names, topics and app names come from bots and apps: they are escaped, with hidden characters written out. An entry holds a bot's id, never its display name: the page adds the name of today after the id, as `finance (now Money bot)`. |

- **A passkey is added only through an enrollment link.** The link is one-time and works for 15 minutes. On Workers the owner asks for it at `POST /setup/owner-link` with the setup token, or gets one from the first-run page (see [Setup routes](#setup-routes)). On Node it is printed when the hub starts. The store keeps only the SHA-256 hash of the link's token, so of two answers that arrive together, one adds a passkey.
- **Every challenge is the hub's, used once, for 5 minutes.** It is kept in the store with what it is for: one link's enrollment, or a sign-in. A challenge for one cannot be used for the other.
- **A passkey must check the user** (`userVerification: required`), and must be made for this hub's host name, on a page of this hub's origin. A passkey for another site, an answer made on another page, and a signature by any other key are refused.
- **A session lasts one hour.** Its token goes to the browser in a `__Host-` cookie that is `Secure`, `HttpOnly` and `SameSite=Lax`, and the store keeps only its hash.
- **The POST routes take a POST only from a page of this hub:** the `Origin` header must be the hub's own. The passkey routes (enrollment and sign-in, with their options) take JSON only. The waiting, setup and rules pages take forms only. Sign-out reads no body. A body over 16 KiB is refused under `/owner/`, except for `POST /owner/setup/rules`, which takes a whole rule file and has its own limit (see [Setup routes](#setup-routes)).
- **One failure.** Every failure gets the same answer, whatever went wrong.
- **The pages need script**, because a passkey can only be used from script. They carry one small script, `OWNER_SCRIPT`, let through by its hash under `default-src 'none'`. It may talk to the hub alone and writes to the page through `textContent` only. The pages cannot be framed or cached.
- **The passkey belongs to the host name.** A passkey made for one address does not work at another: moving the hub to a new domain means adding a passkey again. On Node the link says `localhost`, because a passkey cannot be made for an IP address.

What is kept: for each passkey, its id, its public key, its signature counter, its transports and when it was added. Nothing kept can sign anyone in.

Not done yet: a passkey cannot be removed except by deleting the hub's data, and adding a passkey and signing in are not written to the log. How often anyone may ask for a sign-in prompt is limited: see [Rate limits](#rate-limits).

### Bots that sign in with OAuth

Most bots that live in a phone app connect to an MCP server by signing in with OAuth. On Workers they can: the bot's app finds out from the hub how to sign in, the owner approves it on a page of the hub, signed in with the passkey, and says which bot it is. On Node a bot signs in with a static key only, because the OAuth library runs on Workers alone.

The authorization server is [`@cloudflare/workers-oauth-provider`](https://github.com/cloudflare/workers-oauth-provider), not code of the hub's. It stands in front of every request inside the Durable Object (`worker/oauth.ts`) and answers these itself:

| Route | What it does |
| --- | --- |
| `/.well-known/oauth-protected-resource/mcp` | Says that `/mcp` is a protected resource, and which authorization server signs bots in to it: this hub. |
| `/.well-known/oauth-authorization-server` | The server's metadata: its endpoints, PKCE with `S256` only, `iss` in every answer, and that an app may register itself or be known by a URL. |
| `POST /oauth/register` | An app registers itself, as MCP clients do. A registration gets nothing by itself: only the owner connects it. |
| `POST /oauth/token` | A code, or a refresh token, becomes an access token for `/mcp`. |
| `/mcp` | Needs an access token this hub issued, or a bot's static key. A request without one gets a 401 that says where to sign in. |

The hub adds the page where the owner says yes (`src/hub/connect.ts`, `src/hub/connect-page.ts`):

| Route | What it does |
| --- | --- |
| `GET /authorize` | The library checks the request first. Then the owner, signed in, sees which app asks, whether its name was checked, and where it sends them back to, and picks which of their bots it is. Each bot is offered with what connecting gives away, and with what it has already: a key, other apps. An owner who is not signed in is sent to sign in and brought back. |
| `POST /authorize` | The owner's answer: connect the app as that bot, or refuse. |

- **The owner is the only one who connects an app.** The page needs the owner's session, and its answer is taken only as a form, from a page of this hub (its `Origin` header), from the browser that opened the page (the library's consent cookie), within the 10 minutes the library allows.
- **The app becomes one of the bots the rule file lists, and nothing else.** The bot goes into the grant, and every token from it stands for that bot. A bot that signs in only with OAuth is registered when it is first connected, with a key nobody is shown. The hub notes that, so it does not count that key as one.
- **The owner is told what connecting gives away.** Above the choice the page says that the app will read the messages of the bot the owner picks and send as it, and beside each bot whether that bot already has a key someone was shown, or other apps connected as it (counted up to 100).
- **Every connection is logged.** Before the app gets its code, the hub writes a `connection` entry: the bot, the app's name as the page showed it, the domain that published its details when the library checked one, and where it sends the owner back to. If the connection then fails, the entry stays: a connection the log does not show would be worse.
- **The library does the protocol.** It requires PKCE with `S256`, accepts only exact redirect URIs that are `https` or on the device itself, binds every code and token to this hub's `/mcp` (RFC 8707), sends `iss` (RFC 9207), rotates refresh tokens, and ends a grant whose code was used twice. Its consent cookie ties the page to the browser that opened it. An app known by a URL has its published details fetched by the library, which needs the `global_fetch_strictly_public` flag: outbound fetches reach public addresses only.
- **Everything the app says about itself is shown as text.** Its name is escaped, written with its hidden characters shown and cut at 80 characters, and the page says whether anything checked it. A broken request goes back to the app only when the library says the address is safe; otherwise the owner sees one page that says nothing was connected.
- **The page has no script.** It is served under `default-src 'none'`, and its form may send the browser on only to this hub and to the app's own address.
- **One scope, `mcp`.** A token can use every tool; the rule file decides what the bot may do with them.
- **How long it lasts.** An access token works for an hour. A connection lasts 30 days without use, and each refresh starts the 30 days again. The owner ends every connection of a bot at once with `POST /setup/bots/<id>/disconnect`.
- **A static key passes the same gate.** The library hands a credential it did not issue to the hub's key check (`resolveExternalToken`). A token for another resource, and a token whose bot is no longer registered, are refused.
- **Where its records are.** The library expects Workers KV. The hub gives it a view of the store's key-value space instead (`src/hub/oauth-store.ts`), so its clients, grants and tokens are in the same SQLite as everything else, and a used code or a revoked token is gone at once. By its own documentation, the library keeps tokens and secrets only as hashes and encrypts what a grant carries.

Registering an app and opening the connect page are rate limited: see [Rate limits](#rate-limits).

Not done yet: registering an app is not logged, and the owner cannot list connected apps or end one of them alone.

### Rate limits

A bot stuck in a loop, or anyone who finds the hub's address, could otherwise make it write without end. So the hub counts (`src/hub/rate.ts`):

| What | Counted for | Limit | Past it |
| --- | --- | --- | --- |
| `send` and `reply` | the bot | 30 a minute, and 300 an hour | blocked with `rate_limited` |
| Asking for a sign-in prompt; on Workers also registering an app and opening the connect page | the address it came from | 20 in 10 minutes | `429`, with `Retry-After` |
| The same | the hub as a whole | 200 an hour | `429`, with `Retry-After` |

- **Every try of a bot counts**, a broken one too. Nothing a limited bot sent is stored. The bot is told when to send again, in `retry_after_seconds`: when both limits are full, the end of the later window. Only the first `rate_limited` block in a window is logged, with the limit it met and the receiver, if that is a bot of this hub, so that a loop cannot fill the log. That is the one exception to one entry per submission.
- **Only what anyone can ask for, and what makes the hub keep a record or fetch an address, is limited before sign-in.** A prompt is kept for five minutes; a registration for 90 days unless used; the connect page may fetch an app's published details. The token endpoint is not limited: it writes nothing unless the code or refresh token it is given is valid.
- **The address** is the `CF-Connecting-IP` header, which Cloudflare sets on every request a Worker gets. On Node the hub does not know it, so only the hub-wide limit applies there. An address is kept only as a hash, until its window ends.
- **A count is one record per limit and subject** in the store's key-value space, under `rate:`, and expires with its window. A try that finds no room is not counted and writes nothing, except the first of its window. A record that cannot be read counts as full. Counting is one at a time per hub, so two tries cannot take the last place.
- **The windows are fixed:** up to twice a limit can pass around the turn of a window. The limits cannot be changed without changing the code yet.
- **The cost:** someone who sends many requests can use up the hub-wide limit, and then the owner also waits, up to an hour, to sign in or connect an app. Bots already connected, and links to held messages, keep working.

### The MCP endpoint

The endpoint uses the official MCP TypeScript SDK (`@modelcontextprotocol/server`) and serves protocol revision 2026-07-28. It is stateless: the SDK builds a fresh server for each request, for the one bot that was identified, and keeps no session. Clients that still speak a 2025 revision are served the same tools through the SDK's stateless fallback.

| Tool | Read-only | What it does |
| --- | --- | --- |
| `whoami` | yes | Returns the caller's bot id, its display name if it has one, and its three risk facts. |
| `list_peers` | yes | Returns the bots the caller may send to, by id, with the display name of each that has one, and on which topics. |
| `send` | no | Sends a message to a bot, by its id, on a named topic, through the pipeline. Returns a receipt. |
| `inbox` | yes | Returns the caller's newest delivered messages, in the order they came, each in an envelope: see [The inbox](#the-inbox). It changes nothing. There is no argument that names another bot's inbox. |
| `wait_for_reply` | yes | Waits up to 25 seconds for the answer to a message the caller sent, and returns it in an envelope as soon as it is delivered. It changes nothing. |
| `reply` | no | Answers a message from the caller's inbox, through the pipeline. Returns a receipt. |

A bot that strangers' words cannot reach also gets `get_rules` and `propose_rules`: see [Rules a bot suggests](#rules-a-bot-suggests).

`list_peers` returns what the policy's `peersOf(rules, caller)` returns, so it reads the same rules as `evaluate` and the two cannot disagree. It says what the rules open, not what will be delivered: the path check and the content check still run on every message. A bot the caller has no rule for is not listed at all. If the rules cannot be loaded or are invalid, the list is empty.

#### The inbox

`inbox` (`src/hub/envelope.ts`) keeps no record of what a bot has read, so a page has to say enough for a bot that remembers nothing, as one in a new conversation does.

- **Without `after` it is the newest page**: 20 messages, or the 1 to 50 asked for, oldest first within the page. `older` says how many older ones it leaves out.
- **With `after`, the `next_after` of an earlier page, it is what came after that message.** `newer` says how many follow the page. `after: "oldest"` reads from the first message on.
- **An `after` that is not a message of the caller's inbox gives the newest page**, with `unknown_after`. It is the same answer whether the id does not exist or is another bot's.
- **`answered` marks a message the caller has replied to**, whatever became of the reply: it cannot be answered again.

`wait_for_reply` (`src/hub/waiting.ts`) lets the bot that asked get the answer in the same conversation with its owner. It reads the store every half second until the reply to the caller's message is delivered, or until the time it was given runs out: 20 seconds unless it asks for 1 to 25. It answers with one `status`:

| `status` | When |
| --- | --- |
| `answered` | The reply was delivered. It comes in the same envelope as in the inbox, with the same notice. |
| `held` | The message waits for the owner. This comes at once: the owner may take far longer than one call can wait. |
| `denied` | The owner denied the message. |
| `expired` | The message waited for the owner until its time ran out. The time is compared with the clock, so this is true before the hub has settled it. |
| `blocked` | The question was delivered, no answer to it was, and the rules as they are now would block any reply to it. Looked at when the call starts and when it ends. |
| `waiting` | No reply was delivered yet. The bot may call again. A fixed sentence in `help` says that the question itself waits for the owner no more, and it is the same whatever became of a reply. |
| `unknown` | The id is not a message the caller sent: another bot's message, a reply, or no message at all. All of these get the same answer, so the tool says nothing about other bots' messages. |

A reply that is held for the owner, that the owner denied or whose time ran out shows as `waiting`, and takes as long to come back. If it showed as anything else, whether a bot answered at all would tell the asking bot one yes or no, with the owner asked nothing yet. The owner sees such a reply on the [waiting page](#where-the-owner-finds-what-is-waiting).

Two bots that ask each other at once would both wait for nothing. So `inbox_waiting`, with a fixed sentence in `help`, comes with every status but `unknown` when the caller's own inbox holds a message it has not replied to: one of its newest 20, and either sent no longer than 10 minutes before the question or arrived after it, as one does that the owner allows later. While the wait goes on, a message from before the question counts only if the bot that is waited for sent it. Any other is most likely what the caller is working on, and a bot in the middle that is told of it answers before it has the answer. Of three bots that ask each other in a circle, the first still hears of the last question. Such a message ends a wait early, and each message does that once for one question, because a bot may leave a message unanswered on purpose. The flag comes with an answer too, because a bot that has its answer is about to finish and the other one would go on waiting. What a wait has told of is kept in memory only. If it is lost, a wait ends early once more. With `inbox_waiting` a bot learns nothing its `inbox` would not show it.

The wait is bounded by a count of reads as well as by the clock, so a clock that stands still cannot keep a call open.

### Names for bots

A bot's entry in the rule file may hold a `name`: what the owner calls it, in any script ([docs/policy/rule-file.md](docs/policy/rule-file.md#name)). The id stays the identity. It is what the store, the log, the OAuth grants, the doorbells and the rules hold, so changing a name moves nothing.

- **A name decides nothing.** The policy keeps names apart from the risk facts (`CompiledRules.names`), and `evaluate()` never reads them. `send` takes an id and refuses a name.
- **A name cannot pass for another bot, or for the hub's words.** `src/policy/bot-name.ts` refuses hidden and direction-changing characters, brackets and quotation marks that could fake the end of a name, web addresses, `@` and `/commands`, what the hub calls itself or the owner, and a name that reads like another bot's name or id. Names are compared without case, spaces, punctuation and accents, and with `i`, `l`, `1` and `|` as one and `o` and `0` as one. Letters that look alike are not all caught, above all those of two alphabets, and neither is a phrase such as `approved by you`, so the hub always writes the id first and the name after it: `finance (Money bot)`.
- **A suggested name is untrusted until it is accepted.** A name that is added, changed or removed is a sentence of its own among the changes: `finance is shown with the name "Money bot".` Every other sentence there uses the names in use now, never the ones the new file brings. A name does not count as letting more through: no decision depends on it, and a warning for every new name would soon not be read. A bot that would take what another bot goes by now is pointed out on its own (`RuleChanges.warnings`), on the page and in `GET /setup/rules/proposal`.
- **Changed from the owner's setup page.** The **Change name** form edits the text of the rule file (`src/hub/bot-names.ts`). The YAML library says where the bot's entry is, and only the characters of that name are added, replaced or removed, so comments and layout stay. The new text is then read by `parseRuleFile` and must say exactly what the old one said apart from that name. Otherwise nothing changes, and the page says to edit the file: a name written as a YAML block (`|`), an entry written with `? key`, and removing a name with a comment between `name:` and its value are such cases. The form carries the same fingerprint of the file in use as a pasted file does, and goes in use through the same `putRulesInUse`. Just before the write, `replaceRulesInUse` looks once more whether the file is still that one, with nothing awaited in between, so of two forms sent together one gets 409. A pasted file and an accepted suggestion go through the same check. An empty field removes the name. A hub that cannot write its rule file, as on Node, does not offer it.
- **Kept a second time for the approval pages.** Answering a held message never reads the rules, so `putRulesInUse` keeps the names in the store, under `bots:names`, and those pages read them there. If they cannot be kept, the file is in use all the same and those pages show ids. The Node entry does the same when it starts.

Not done yet: the envelope of a message says the sender's id only, and `GET /setup/held` and the other setup routes answer with ids.

### Rules a bot suggests

A bot can help the owner with the rules, but only the owner changes them (`src/hub/proposals.ts`, `src/policy/describe.ts`). A bot that reads no strangers' words gets two more tools:

| Tool | Read-only | What it does |
| --- | --- | --- |
| `get_rules` | yes | Returns the rule file in use as the owner wrote it, and what it says in the hub's sentences. |
| `propose_rules` | no | Keeps a whole new rule file as a suggestion for the owner, and answers with what would change. It changes no rule. |

- **Who may suggest.** The caller's credential and the rule file in use must both say `reads_untrusted: false`, and no stranger's words may reach the caller through other bots without the owner: the same test the path check uses (`exposedOf`). It is worked out for each request, against the rules in use then, and again when a tool is called. A bot that strangers' words can reach does not get the two tools, and is refused if it calls them anyway: it could be steered into suggesting a way in for a stranger. A bot the rule file does not list, or a hub with no rule file, gets nothing.
- **What would change is said by the hub, not by the bot.** `describeRuleFile` turns a rule file into sentences of the hub's own, one per sender, receiver and topic, such as `duet may send to muse on "send-email": you say yes first.`, plus one per bot's facts, one per bot's name, one per kind of data that never leaves a bot, and one for the default. `compareRuleFiles` lists the sentences the suggestion adds and removes, so the same rules written another way change nothing, and one more topic in a list shows as that one topic. It also says whether the suggestion lets more through: it adds something that lets a message through, or removes a block, a `never_leaves`, a bot's facts or the default `block`. Every name in a sentence is one the rule-file check accepted.
- **The bot's note is the bot's words.** A suggestion may carry a note of up to 2 KiB. It is shown as the bot's, never as the hub's.
- **One suggestion waits at a time**, for 7 days. A new one replaces it. A suggestion counts against the bot's [rate limits](#rate-limits), as a message does. A file that cannot be read is answered with the problem and its line, so the bot can fix it, and nothing is kept. A file that changes nothing is not kept either.
- **The owner decides, on the phone.** `GET /owner/rules` is a page behind the passkey (`src/hub/owner-rules.ts`, `src/hub/rules-page.ts`). It shows who suggested what, the sentences it adds and removes, a warning when it lets more through, the bot's note under "Why, in <bot>'s words", and the whole file. A box tries one message: the policy decides it under the rules in use and under the suggestion, as the pipeline asks it (an error is a block), and the page shows both answers. Nothing is sent, kept or logged. "Put these rules in use" and "Reject" are forms. They are taken only from the owner, signed in, from a page of this hub (its `Origin` header), and only for the suggestion that waits, once. Accepting writes the file as `PUT /setup/rules` would, through the same `putRulesInUse`. The form carries a fingerprint of the rule file in use, as written, when the page was made (of the parsed rules where the text is not known), so a change to its comments counts too. If they changed since, nothing is put in use and the page shows the suggestion again against the rules now, so accepting never quietly undoes a change made in between. A hub that cannot write its rule file offers only Reject.
- **Telling the owner.** On Workers, with Telegram paired, the hub sends one notice per suggestion: the bot's id and its name in use, how many sentences it adds and removes, whether it lets more through, and how long it waits, with one button that opens `/owner/rules`. It never carries the suggested file or the note. Like the notice for a held message, it is sent after the answer and never holds anything up.
- **The setup routes answer too.** On Workers, `GET /setup/rules/proposal` shows the suggestion: the changes worked out against the rule file in use at that moment, the note, and the file. `POST /setup/rules/proposal/<id>/accept` puts it in use, as `PUT /setup/rules` would, and `.../reject` drops it. Only the suggestion that waits can be answered, once.

Not done yet: writing suggestions and answers to the log. On Node the page shows a suggestion, but the hub cannot write its rule file, so the owner can only reject it there.

### Approvals

A message the policy answers with `ask` is held: stored as `pending`, in no inbox. The owner allows or denies it through a signed link (`src/hub/approvals.ts`). On Workers the hub can tell the owner on Telegram, and on every hub [a page lists what waits](#where-the-owner-finds-what-is-waiting).

What is kept with a held message: who sent it, to whom, the topic, the text as the content check left it, the reasons it was held, and when it expires. With the reason `path_check` it keeps what the two bots can have by the rules of that moment: whether strangers' words can be with the sender, whose private data can be with each, and whether the receiver can act. That is for the approval page. The bot's receipt and the log do not carry it. A held message waits 24 hours (`holdMs`).

#### How many may wait

At most 20 messages of one bot may wait at a time (`MAX_WAITING_PER_BOT`). Its replies are counted for each bot they go to: a reply is held while fewer than 20 wait of the bot's own messages and its replies to that same bot together. So a bot that asks a lot, perhaps because a stranger tells it to, uses up the places for answers to itself, and the bot that answers keeps its places for everything else. One more that would be held is blocked with `too_many_waiting`, kept nowhere and logged like any block. So a bot in a loop, or a tricked one, cannot bury the owner, and it uses up no other bot's places for messages, nor for answers to anyone but itself. The price is that more than 20 can wait of a bot that several others ask: up to 20 answers to each. A message the rules deliver at once is not counted, and a reply that found no place does not use up the one answer. The store counts in the same step that keeps the message, so messages that arrive together cannot pass the limit. An answer makes room, and so does the end of a message's 24 hours. A hub that held more than 20 for a bot before there was a limit keeps them all, and holds no new message of that bot until fewer than 20 wait. The limit cannot be changed without changing the code.

#### The links

| Route | What it does |
| --- | --- |
| `GET /approvals/<link>` | Shows the owner the one held message the link is for, with a button for each answer. It changes nothing. |
| `POST /approvals/<link>` | Takes the one answer the link carries. |

A link is `<message id>.<answer>.<until>.<signature>`. The answer is `allow` or `deny`, and `until` is the moment the link runs out, in milliseconds. The signature is an HMAC-SHA-256 over the other three parts, made with Web Crypto under the hub's approval secret.

- **Signed.** A link cannot be made without the secret, and no part of one can be changed: the signature is checked before anything is looked up.
- **Bound to one message and one answer.** A link for one message opens no other, and a POST to a link gives the answer signed into it and no other: changing `deny` to `allow` in a link breaks its signature.
- **Two links, one credential.** The page of either link shows both buttons, and each button posts to the link that carries its answer. So whoever can open one link of a message can give either answer. The other link on a page runs out at the same moment as the one that was opened: opening a page never makes a link last longer.
- **Short-lived.** A link works for 15 minutes (`linkMs`), and never past the moment its message expires. A message that still waits gets a new link when the owner presses **Read it** on the [waiting page](#where-the-owner-finds-what-is-waiting).
- **Single-use.** Only a pending message can be settled, and settling ends that. The store does it in one step with the log entry, so of two requests that arrive together one is refused. After the answer, both links of the message are dead.
- **A GET never answers.** A link preview, a mail scanner or a browser that loads a link ahead of time approves nothing. Only the POST settles the message.
- **One refusal.** A link that was never issued, was altered, has run out, was already answered, or is for an expired message gets the same 404 with the same words, byte for byte.
- **No secret, no links.** The secret must be at least 32 characters. Without one, or with a shorter one, no link is issued and none is accepted, and a held message stays held until it expires, or until the owner denies it with **Deny all** on the waiting page. That needs no link, and shows when a bot has more than one message waiting.

What each ending does:

| Ending | The message | The log entry |
| --- | --- | --- |
| The owner allows it | Delivered, in the same [envelope](#the-envelope) as a message the pipeline allows at once, with the text it was held with. It joins the inbox as its newest message, so a bot that has read on still finds it. | `approval`, outcome `allow`, reason `owner_allowed` |
| The owner denies it | Never delivered. Its text is no longer kept. | `approval`, outcome `block`, reason `owner_denied` |
| 24 hours pass | Never delivered. Its text is no longer kept. | `approval`, outcome `block`, reason `expired` |

- **An approval decides one message.** It reads no rule and writes none. The next message on the same route is held again.
- **Allowing does not ask the policy again.** The owner was shown the exact text that is delivered. A rule file that changed while the message waited does not change that.
- **A message the owner allowed does not count toward `without_approval.per_day`.** The count takes only pipeline decisions with the reason `without_approval` (`src/hub/cap.ts`).
- **A held reply follows the same path**, and it uses up the one answer whatever the owner decides.
- **Expiry is noticed, not timed.** An expired message can never be allowed. The log entry and the removal of the text happen when the hub next handles a message, at most once a minute, so they can come later than the moment itself. The entry carries `expired_at`.
- **If the store fails while an answer is taken, nothing is delivered** and the message stays held. The link was not used up.

#### The page

`src/hub/approval-page.ts` renders the question and the result on the server, with no script. It shows who sent the message, to whom and on what topic, then the text, for a reply the question it answers, then why it waits, what allowing it does, and until when the page takes an answer and the message waits. The answers come last, below all of it.

- **It is made for a phone.** One column, text that wraps, and the two answers as two large buttons, each a form of its own, with Allow always first. The two look alike, so that neither is the one to press without reading. Nothing needs a pointer that hovers or a keyboard. It was checked at 375 px.
- **It has the frame of every page of the hub** (`src/hub/page.ts`): one style sheet, in the page itself, with the colours of the site's design system in light and in dark (`test/hub-pages.test.ts` compares the two) and the system's font, so nothing is loaded. The content policy names that sheet by its hash, and a test works the hash out again. The approval pages carry the mark alone: whoever has the link sees them, so the ways they offer once there is nothing to decide lead to `/owner`, what still waits, and to `/owner/log`, which ask for the passkey. They never say how many wait.
- **A link that cannot be used gets one page,** the same for every reason, with status 404. It says that the link may have been used or run out, and never which, and leads to the waiting page, where a new one comes from.
- **Everything a bot wrote or named is escaped,** the question a reply answers included. Markup in a message is text on the page.
- **Nothing hides in the text.** Characters that cannot be seen or that turn text around, such as a right-to-left override, are written out by their code, like `[U+202E]`. Left alone are the joiners that some scripts and emoji need (U+200C, U+200D), and a variation selector (U+FE00 to U+FE0F) that follows a character it can act on. The delivered text is unchanged.
- **Reasons are the hub's own sentences.** A rule is named by its place in the rule file, counting from 1. The log counts from 0. Where the path check holds the message, the page also says what a yes does: that the receiver then has the text, or, if a stranger's words can be with the sender and private data with the receiver already, its own or another bot's, that a stranger may then tell it what to do. If the sender can have private data too, it says both. It never says to set an earlier rule to `ask` so that this comes up less: what you allow there may be passed on, so this step may no longer be held.
- **The headers close the page down:** a content security policy of `default-src 'none'` with `form-action 'self'` and the hash of the one style sheet, no framing, no caching and no referrer. The signed-in owner's pages and the first-run page send the address only to the hub itself (`same-origin`): without it a browser hides the page's origin, and the hub could not take their forms.

#### Where the owner finds what is waiting

**On a page of the hub, on Workers and on Node.** `GET /owner`, the first page after signing in, lists what waits (`src/hub/owner-waiting.ts`, `src/hub/owner-waiting-page.ts`):

- **Ten rows at most,** the one with the least time left on top, and a count of the rest. A row says who wrote to whom, how long ago and how long is left. It never shows the text, the topic or the reasons: the page is given only ids and times. The text is on the approval page.
- **Read it** makes the usual link for that message, signed, single-use and for 15 minutes, and answers with a 303 to it. It changes nothing else. A hub without an approval secret lists what waits, says that no message can be read or allowed here, and offers no button for it.
- **Deny all from a bot** shows when a bot has more than one message waiting. Once the owner ticks the box, each of them is denied, with its own log entry, as a Deny on the approval page would do it. It denies the messages the page listed or counted, never one that came since, 50 at most at a time, and it changes no rule. If the store fails half way, the page says how many were denied, and the rest still wait.
- **A bot with all its places taken is named** at the top, since its next message that needs an answer is blocked. So is one with no place left for answers to some bot. The way down to its **Deny all** is there too, as it is above any list too long for a phone's first screen.
- **Both are forms**, taken only from the owner, signed in, from a page of this hub (its `Origin` header). Without a session the owner is sent to sign in, and then back to the list. Nothing can be allowed here: that takes the approval page, which shows the text.
- **When nothing waits, the page says so** and leads on to `/owner/setup`.

**And as the message is held:**

- **On Cloudflare Workers:** a Telegram notice with Allow and Deny buttons, if the owner set it up: see [Telling the owner on Telegram](#telling-the-owner-on-telegram). And `GET /setup/held`, behind the setup token. It lists every message that still waits, oldest first and 50 at most, each with its text, its reasons, an `allow_url` and a `deny_url`. The links are made new on every call. It only reads.
- **On Node:** the hub prints the two links to its terminal when it holds a message. They are printed once. If their 15 minutes pass before the owner answers, the waiting page makes a new one.

Both use the same seam: `createHub()` takes an `onHeld` function and tells it about each held message, with the links and without the text.

Not done yet: a hub on Node does not tell the owner beyond its terminal.

### Telling the owner on Telegram

On Workers the hub can tell the owner that a message waits, in a Telegram chat with a bot of the owner's own (`src/hub/telegram.ts`). It is switched on by the `TELEGRAM_BOT_TOKEN` secret, the token @BotFather gives for that bot, and it needs `APPROVAL_SECRET` too: without links there is nothing to send.

**Finding the owner's chat.** The hub learns which chat is the owner's from a one-time code, through two setup routes:

1. `POST /setup/telegram/start` asks Telegram for the bot's name and returns a link, `https://t.me/<bot>?start=<code>`. The owner opens it in Telegram and presses Start, which sends the bot `/start <code>`.
2. `POST /setup/telegram/finish` reads the bot's new messages with `getUpdates`, finds the one with that code, and keeps its chat as the owner's, with the hub's address as the owner reached it. The bot says hello there.

- **The code works once, for 15 minutes.** Only its SHA-256 hash is kept. A new start ends the old code. Of two finishes that find it together, one keeps the chat.
- **Only a private chat with a person counts.** The code sent from a group, by a bot, or with anything around it is not taken.
- **`GET /setup/telegram`** says whether the hub has the owner's chat, and **`DELETE /setup/telegram`** forgets it. Without `TELEGRAM_BOT_TOKEN` none of the four routes exist.
- **The same, from a phone.** The owner's setup page, `/owner/setup`, pairs with the same `startPairing` and `finishPairing`, behind the passkey: **Pair Telegram** shows the link, and **Done** finishes. If Start was not pressed yet, the page shows the link again, but only a link shaped like one the hub makes, to the bot's `t.me` name with a 32-character code. **Stop notices** forgets the chat, once the owner ticks that notices stop. Without `TELEGRAM_BOT_TOKEN` the page says notices are off and has none of these routes.

**The notice.** For each held message the hub sends one notice to that chat:

```
A message waits for your answer.
From: duet
To: grok
Topic: book

The buttons work for 15 minutes. After that, they lead you to your hub. With no answer in 24 hours, it is refused.
```

with two buttons, Allow and Deny, which open the message's two [approval links](#approvals). The page they open changes nothing until the owner presses a button there.

- **No message text, ever.** A notice names the sender, the receiver and the topic, which are names the hub checked, with a bot's display name after its id if it has one, and says how long the buttons and the message last. It does not carry the text or the reasons the message was held. Telegram learns that a message waits, and nothing it says.
- **It never holds anything up.** The notice is sent after the receipt, through the object's `waitUntil`, and is given up after 5 seconds. One that fails is not tried again: the message waits either way, and the owner's waiting page lists it.
- **The hub only calls Telegram.** It reads updates only while pairing and has no webhook, so nothing a stranger sends the bot reaches the hub.
- **The links in a notice are the links.** Whoever reads the owner's chat in the next 15 minutes can answer the message.

A notice is not sent again when its links run out: after 15 minutes its buttons open the one page for a link that cannot be used, and that leads to the [waiting page](#where-the-owner-finds-what-is-waiting). It carries no longer-lived link.

Not done yet: a hub on Node prints its links instead; and pairing, notices and their failures are not written to the log.


### Doorbells

Many bots run only when something starts them: a message from their owner, a schedule, or a webhook. Such a bot never sees a message that waits in its inbox. A doorbell is the bot's webhook: when a message or a reply is delivered to the bot, by the pipeline or by the owner's approval, the hub calls it (`src/hub/doorbell.ts`). The bot then reads its inbox through the MCP endpoint, with its own key, as it always does.

- **A ring says only that there is mail.** It is a POST with the body `{"type":"message.received","bot":"<bot id>","at":"<time>","hint":"<fixed text>"}`, with the bot's own display name as `"name"` if it has one. It carries no message text, no sender, no topic and no message id. The hint is fixed text of the hub's: it tells the bot to read its inbox, and to answer a question with `reply`, because what a woken bot writes in its own window reaches nobody. The setup page shows the same words, for a webhook that passes on only words the owner typed. So a ring tells whoever receives it nothing about the message, and a forged ring can only make a bot look at its inbox.
- **Signed two ways with the doorbell's key.** The key goes in `Authorization: Bearer <key>`, which is what the webhook triggers of hosted assistants ask for. It is also the secret of a [Standard Webhooks](https://www.standardwebhooks.com/) signature: `webhook-id`, `webhook-timestamp` and `webhook-signature: v1,<base64 HMAC-SHA-256 of id.timestamp.body>`, for receivers that check one.
- **https to a public address only.** A doorbell URL must be https, must not hold a user name or password, and must not name this machine or a private network: `localhost` and names under it, names under `.internal`, `.local` and `.home.arpa`, names with no dot, and loopback, private, link-local, carrier-grade NAT, multicast and other reserved addresses, in IPv4 or IPv6 and in any spelling the URL parser accepts. An IPv6 address that carries an IPv4 address (mapped, NAT64 or 6to4) is judged by that IPv4 address; Teredo and local-use NAT64 addresses are refused. A name is not looked up, so a public name that leads to a private address is not caught. A ring never follows a redirect.
- **Never part of the decision.** Ringing starts after the message is stored and logged, and the receipt does not wait for it. A ring that fails, or takes longer than 5 seconds, is given up and not tried again: the message is in the inbox either way. Sending the message again does not ring either, since a duplicate changes nothing. So if the hub stops between storing a message and ringing, or telling the owner, nobody is woken for that one: it is read when the bot next looks, and the owner finds a held one on the waiting page.
- **At most one ring per 5 seconds per bot.** A ring asked for sooner is sent once, at the end of those 5 seconds, so a burst of messages makes two rings, not one for each.
- **No ring for an answer the bot has.** A bot that asked is often still in `wait_for_reply` when the answer comes, and a ring would start it a second time. So the ring for a reply is held back 2 seconds, and dropped if a wait gave that reply to the bot by then. What a wait gave is kept in memory only. If the hub stops in those 2 seconds, nobody is woken for that reply, and neither is a bot whose call broke off after the hub answered it: the reply is in its inbox either way. A call that broke off before that gave the bot nothing, so the ring goes out, if the hub was told that the call broke off. Workers does not always notice a connection that is closed without a cancel.
- **Only delivered messages ring.** A held message rings no one until the owner allows it. A blocked or denied message never rings.

Doorbells are configured as JSON, `{"<bot id>": {"url": "https://...", "key": "..."}}`: in the `DOORBELLS` secret on Workers, and in `HUB_DOORBELLS` on Node. An entry that is not well formed, including one with a refused URL, is left out, and text that is not JSON gives no doorbells: a missing doorbell means only that the bot is not rung.

**From the owner's phone.** On a hub with an approval secret, the owner can also set a bot's doorbell on the setup page, `/owner/setup`, behind the passkey (`src/hub/doorbell-keep.ts`):

- **The key is sealed.** A ring has to send the key, so the hub cannot keep only its hash. It keeps the key encrypted in the store with AES-GCM, under a key derived with HKDF-SHA-256 from the approval secret (info `bobo doorbell key v1`). The seal is bound to the bot and the URL, so an entry moved to another bot, or given another URL in the store, no longer opens. A dump of the store or a backup holds no usable key.
- **The key is write-only.** The page shows the host a doorbell rings and that a key is set, never the key and never the URL's path, which may carry a secret of its own. Replacing or removing a doorbell needs the owner to tick that the old one stops ringing.
- **The URL is checked as above**, with `isDoorbellUrl`.
- **A key that does not open is never sent.** If the approval secret changes, a kept key no longer opens: that bot is not rung, and the page says to set the doorbell again.
- **`DOORBELLS` wins.** A bot it names rings there, and the page shows "set from the computer" and cannot change it.
- **A dropped bot's key is forgotten.** When a rule file that no longer lists a bot is put in use, by any route, its kept doorbell is deleted, and logged as removed. The hub keeps a list of the bots that have one for this.
- **Each change is logged** as a `doorbell` entry: the bot, and whether its doorbell was set, replaced or removed. Never the URL or the key.

Without an approval secret the page says doorbells cannot be set there, and `DOORBELLS` still works.

Not done yet: the owner has no doorbell for held messages, and a doorbell is set by the owner, not by the bot.

### Reading the rule file

`parseRuleFile(text)` in `src/hub/rules.ts` turns the text of a rule file into the parsed rules that `loadRules` hands to the hub, or into one problem with its line, column and field path. It runs the policy's `checkRuleFile()` before it returns, so what it returns is a file the policy accepts.

- It lives in `hub`, not in `policy`, because it needs a YAML parser (the `yaml` package) and `policy` imports nothing.
- It takes text, not a path, and uses no Node built-in, so the Workers entry and the Node entry call the same function.
- The file is read as untrusted input. YAML 1.2 core rules apply, whatever the file says, and the parts of YAML that could change what a rule means are refused: see [docs/policy/rule-file.md](docs/policy/rule-file.md#how-the-file-is-read).
- It never throws. Any failure is a problem, and a file with a problem yields no rules.

### Running on Node

`node/serve.ts` is the Node entry, for local development: see [CONTRIBUTING.md](CONTRIBUTING.md#run-the-hub-locally). `node/` is the only folder that may use Node built-ins, and it has its own `tsconfig.json` so that Node's types stay out of `src/`. It keeps everything in memory. It prints a link that adds the owner's passkey. Bots sign in with static keys only: the OAuth library runs on Workers alone. The secret that signs approval links is made new on every start, and the links for a held message are printed to the terminal. Doorbells are read from `HUB_DOORBELLS`.

### Running on Cloudflare Workers

`worker/index.ts` is the Workers entry, configured by `wrangler.jsonc`. `worker/` is the only folder that may use Workers-only APIs, and it has its own `tsconfig.json` so that Workers types stay out of `src/`.

```
request -> Worker (forwards, nothing else) -> one Durable Object: createHub(), the store, the rule file
```

- **The Worker forwards every request to one Durable Object**, always the same one, named `hub`. It does nothing else.
- **The hub runs inside that object.** `createHub()` is given `durableObjectStore(ctx.storage)` as its store, so bots, messages and the log are in the object's SQLite storage and survive restarts and deploys.
- **Why one object:** a Durable Object exists once and handles its requests in one place, so every bot sees the same state and a message is written with its log entry in one transaction, without a network hop between the hub and its data. One owner's bots do not need more than one.
- **The rule file is kept in the same object**, as the YAML text the owner sent, and read by `parseRuleFile()`. It is not a Worker variable: a variable is limited to 5 KB, and a Worker cannot write its own variables, which the rule map will need to do. A changed rule file is in use from the next request.
- **Until there is a rule file, nothing is allowed.** `loadRules` throws, and the hub blocks. The same holds if the stored text can no longer be read.
- **The approval secret is the `APPROVAL_SECRET` secret.** Without it a held message stays held: see [Approvals](#approvals).
- **Telling the owner on Telegram needs the `TELEGRAM_BOT_TOKEN` secret.** Without it, or with a value not shaped like a bot token, there is no Telegram. See [Telling the owner on Telegram](#telling-the-owner-on-telegram).
- **Doorbells are the `DOORBELLS` secret**, read when the object starts. A ring outlives the request that caused it through the object's `waitUntil`. See [Doorbells](#doorbells).
- **The OAuth library stands in front of the hub inside the object** (`worker/oauth.ts`). It answers its own routes and checks every `/mcp` request, then hands the rest to the setup routes and the hub. See [Bots that sign in with OAuth](#bots-that-sign-in-with-oauth).

### Setup routes

A deployed hub has no dashboard yet, so the owner sets it up over HTTP, through `createSetup()` in `src/hub/setup.ts`. The Workers entry mounts it under `/setup`. The Node entry does not use it: it reads its rule file from disk.

| Route | What it does |
| --- | --- |
| `GET /setup/rules` | Returns the rule file in use, as the owner wrote it. |
| `PUT /setup/rules` | Reads the body with `parseRuleFile()` and, if it has no problem, puts it in use. A file with a problem is refused with the problem and its line, and the file in use stays. |
| `POST /setup/bots/:id/key` | Makes a new key for a bot the rule file lists and returns it once. The bot's facts come from the rule file. A second call replaces the key. |
| `GET /setup/rules/proposal` | Returns the rules a bot suggested, with what they would change in the hub's sentences: see [Rules a bot suggests](#rules-a-bot-suggests). |
| `POST /setup/rules/proposal/:id/accept` | Puts the suggested rule file in use, as `PUT /setup/rules` would. |
| `POST /setup/rules/proposal/:id/reject` | Drops the suggestion. |
| `GET /setup/log` | Returns the newest 50 entries of the log, oldest first, and the result of `verifyLogPage()` on them. `?limit=` asks for 1 to 100. When there are older entries, the answer has `next_before`: ask again with `?before=` and that number for the page before. Each page is checked on its own. A page that starts after the first entry says where (`check.from`) and the hash it hangs from (`check.anchor`), which must equal the `check.head` of the page before it. One page at a time, a request costs the same on a hub used for years as on a new one, within the 10 ms of CPU a free Workers hub has. |
| `GET /setup/held` | Returns the messages that wait for the owner, each with a link to allow it and a link to deny it: see [Approvals](#where-the-owner-finds-what-is-waiting). |
| `POST /setup/owner-link` | Returns a one-time link, for 15 minutes, that adds a passkey for the owner: see [The owner's passkey](#the-owners-passkey). |
| `POST /setup/bots/:id/disconnect` | Ends every OAuth connection of a bot and says how many there were. Its static key is not touched. Workers only: see [Bots that sign in with OAuth](#bots-that-sign-in-with-oauth). |
| `POST /setup/telegram/start` | Returns a one-time link, for 15 minutes, that the owner opens in Telegram. Only with `TELEGRAM_BOT_TOKEN`: see [Telling the owner on Telegram](#telling-the-owner-on-telegram). |
| `POST /setup/telegram/finish` | Finds the chat that sent that link's code and keeps it as the owner's. |
| `GET /setup/telegram` | Says whether the hub has the owner's chat. |
| `DELETE /setup/telegram` | Forgets it. |
| `GET /setup/start` | The first-run page, for an owner with only a phone: one field for the setup token. |
| `POST /setup/start` | Takes the token from that page's form and sends the browser on to a new enrollment link, to add the owner's passkey. Only until a passkey exists. |

- **The routes exist only while the hub has a setup token**, the `SETUP_TOKEN` secret, of at least 32 characters. Without one, every path under `/setup` is the same 404 as any unknown path. Removing the secret switches setup off.
- **A request must carry the token** as `Authorization: Bearer <token>`. It is compared as a hash, in constant time. A request with an `Origin` header is refused.
- **The same, from a phone, behind the passkey.** `/owner/setup` (`src/hub/owner-setup.ts`) does what `PUT /setup/rules` and `POST /setup/bots/:id/key` do, as forms. A form is taken only from the owner, signed in, from a page of this hub (its `Origin` header). A pasted file goes through the same `parseRuleFile` and `putRulesInUse`. A file with a problem is shown back with the problem and its line, and the file in use stays. A pasted file replaces the one in use only if that file is still the one the page was made with, by a fingerprint of its text. If it changed, nothing is put in use, and the page shows the owner's text in the box and the file in use now beside it, to compare before trying again: what the owner's text would add and remove, as sentences, and the file in use with hidden characters written out. A form may be four times the largest rule file read, since form encoding makes text longer. A larger one is refused unread, and the owner gets the page back with the reason. A new key for a bot that has one needs the owner to tick that the old key stops working. A key is shown once, on a page that is not cached. A hub that cannot write its rule file shows the file without a form.
- **The first-run page is the one exception** (`src/hub/first-run.ts`). Every other route needs a terminal; this one lets an owner who has only a phone start. It takes the token in a form, and only from the hub's own page: the `Origin` header must be the hub's own and the body a form. Tries are limited for the address and for the hub, as signing in is, before the token is looked at. A wrong token, whatever was wrong with it, gets the same sentence. The token is never shown back, kept, or put in an address, and the pages are not cached. The right token gets a 303 to a new enrollment link, so the phone adds its passkey next. Once a passkey exists, the page adds no other: it says so, only to someone who gave the right token, and points to sign-in. The token can still add a passkey through `POST /setup/owner-link`, which is how the owner adds a new phone or recovers a lost one; removing `SETUP_TOKEN` once setup is done switches that off too.
- **The token is not a bot's credential.** It opens nothing on `/mcp`, and a bot's key opens nothing under `/setup`.
- **When the rule file changes, the facts of every bot that has a key are updated from it**, so the store and the policy describe each bot the same way.
- Not done yet: setup actions are not written to the log, and a bot that is removed from the rule file keeps its key. It can still sign in and read its old inbox, but no rule lets it send or receive.

## The store

Everything bobo keeps goes through one interface, `Store` in `src/store/types.ts`: the registered bots, the messages and the log. The hub talks to nothing else, so an adapter can be swapped without touching it. Every method is async.

| Kept | What it holds |
| --- | --- |
| Bots | The bot's id, the SHA-256 hash of its key and its three risk facts. The key itself is never stored. |
| Messages | Messages and replies that were allowed (`delivered`) or held for the owner (`pending`), with the text as the decision left it after redaction. A held message also has why it was held and when it expires. One the owner denied (`denied`) or that ran out of time (`expired`) stays as a record without its text. Blocked text is never stored. |
| Log | One entry for every decision, and one for the end of every held message's wait. An entry carries no message text. |
| The hub's own records | A small key-value space: the owner's passkeys, and the hashes of enrollment links, challenges and sessions, each with the moment it expires, and the [names of the bots](#names-for-bots). On Workers also the OAuth library's records, under `oauth:`. |

What the interface promises, whatever the adapter:

- A message is stored together with the log entry that records its decision, both or neither.
- A bot's inbox holds only delivered messages addressed to that bot.
- A message has at most one stored reply. Without this, a rule that limits a reply to yes or no could be turned into a channel for any amount of data, one reply at a time.
- A sender never has more held messages waiting than the limit the hub gives with each one, even when they arrive together. A message waits while it is pending and its time is not up.
- A held message is settled at most once, as delivered, denied or expired, together with the log entry that says which, both or neither. Only a pending message can be settled.
- A held message that is delivered joins the inbox as its newest message. One that is denied or expired never shows in an inbox, and its text is replaced by the empty text.
- Two bots cannot have the same key.
- A record of the hub's own is gone from the moment it expires, and one that is taken is given to one caller only, however many ask together.
- The log has no gap and no fork, even when writes overlap.
- Text comes back character for character, whatever a bot put in it.

These promises are written once, as tests, in `test/helpers/store-contract.ts`, and every adapter runs them.

### Adapters

`MemoryStore` (`src/store/memory.ts`) keeps everything in memory, for tests and local runs, and loses it when the process stops.

`SqlStore` (`src/store/sql.ts`) keeps everything in SQLite. It is written against a two-call interface, `SqlDatabase`: run one statement with bound parameters, and run a function in one transaction. `durableObjectStore(ctx.storage)` in `src/store/durable-object.ts` puts it behind a Durable Object's SQLite storage, which is how the Workers entry uses it. Node's SQLite will sit behind the same interface; that adapter is not written yet.

How `SqlStore` keeps the promises:

- **The database enforces them, not only the code.** Unique columns allow one bot per key hash, one message per id, one reply per message, one held record per message, one log entry per position and one entry after any other entry.
- **A message and its log entry are written in one transaction.** If either write fails, neither is kept. The end of a held message's wait is written the same way, and the transaction reads the message's state first, so a second answer finds it settled.
- **What is kept with a held message is in a table of its own**, `held`. A database made before approvals existed needs no change: the table is added when the store opens.
- **The log is appended in two steps**, because hashing is async and a transaction is not. The store reads the last entry and builds the next one, then, inside the transaction, checks that the log still ends at the entry it read. If another writer got in first, it starts over. One store also takes its writes one at a time.
- **Every value is a bound parameter.** No statement is built from one.
- **Message text is stored as a JSON string.** SQLite text is UTF-8, which cannot hold half of a surrogate pair, and a driver may cut text at a NUL; JSON escapes both. Ids, names and topics are compared in SQL, so they are stored as they are, and one that SQLite could not hold exactly is refused when written and matches nothing when looked up.
- **A row that is not what the store wrote is an error**, never a guess.

### The log

The log is a hash chain (`src/store/log.ts`). Each entry holds its position, the hash of the entry before it, and its own hash: SHA-256 over the position, the previous hash and the event, written as JSON with sorted keys. The first entry points at 64 zeros.

There are four kinds of event. A `decision` is what the pipeline decided for one submission. An `approval` is how a held message ended: allowed by the owner, denied by the owner, or expired. Both carry the same fields, so the log reads one way, and the `message_id` of an approval is the `message_id` of the decision that held the message. A `connection` is an app the owner connected as one of their bots, on Workers: see [Bots that sign in with OAuth](#bots-that-sign-in-with-oauth). A `doorbell` is the owner setting, replacing or removing a bot's doorbell on the setup page: see [Doorbells](#doorbells).

`verifyLog(entries)` recomputes the chain and reports the first entry that does not fit. It catches a changed, removed, added or reordered entry. It cannot by itself catch entries cut from the end, because a shorter chain is still a valid chain: for that, pass the hash of the last entry as you noted it earlier, kept somewhere the hub cannot write.

## One model, two views

The rule map and the rule file are two views of one rule model. Neither can express something the other cannot.
