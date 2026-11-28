# Architecture

Status: early. The policy engine, the store, key sign-in, the MCP endpoint with its five tools and the message pipeline exist: two bots can exchange a message under the owner's rules. There are two entry points: Cloudflare Workers, with the data in a Durable Object's SQLite storage, and Node, in memory. The Workers entry has been run on the local Workers runtime only. Approvals, doorbells and the dashboard are not built. This page describes the intended shape and says which parts are built.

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

1. **Identify.** The caller's identity comes from its credential only. A name inside a message is never trusted.
2. **Find rule.** Find the owner's rule that covers the message. No matching rule means block.
3. **Path check.** Check the route against the three-property combination of the bots' risk facts.
4. **Content check.** Run the detectors and the `never_leaves` checks on the text.
5. **Deliver in envelope.** Deliver the message wrapped in an envelope. Bot-supplied text stays untrusted wherever it is shown or stored.
6. **Log.** Append the outcome to the hash-chained log.

An error during evaluation blocks the message.

A rule may carry `without_approval`, which lets a few yes-or-no questions a day pass the path check without the owner ([docs/policy/rule-file.md](docs/policy/rule-file.md#without-approval)). The policy stays pure: it holds such a question with the reason `daily_cap` until the hub tells it, in `passed_without_approval`, how many have passed from that bot to that bot in the last 24 hours. The hub counts them from its own log (`src/hub/cap.ts`), and counts, decides again and stores one such message at a time, so two that arrive together cannot both take the last place. The count reads the whole log, and the one-at-a-time rule holds within one running hub, which is what a Durable Object and the Node entry are.

The pipeline is one function, `submit()` in `src/hub/pipeline.ts`. `send` and `reply` both call it, and nothing reaches an inbox any other way.

| Step | Where it happens |
| --- | --- |
| 1. Identify | Before `submit()`: see [Sign-in](#sign-in). The sender is the caller. A submission has no field for it. |
| 2 to 4 | One call to the policy's `evaluate(rules, input)`, which returns a decision: `allow`, `ask` or `block`, the reasons, and the text to deliver after redaction. What it decides is specified in [docs/policy/rule-file.md](docs/policy/rule-file.md). The call goes through `decide()` in `src/hub/decide.ts`, which turns a failure into a block. |
| 5. Deliver | `allow`: the message is stored as `delivered` and shows in the receiver's inbox. `ask`: it is stored as `pending` and shows nowhere until the owner approves it (the approval screens are not built). `block`: nothing is stored. |
| 6. Log | One entry per submission, whatever the outcome, written together with the message: see [The store](#the-store). |

What `submit()` guarantees:

- **The stored text is the text the decision returned**, never the text that was sent. What a detector redacted is kept nowhere.
- **A blocked message leaves only a log entry**, and the entry holds the reasons but not the text.
- **Anything unexpected ends blocked:** the rules fail to load, the policy throws or returns something that is not a well-formed decision, or the store fails. If even the block cannot be logged, the caller gets an error and no receipt. The policy does not fail this way itself; the hub does not rely on that.
- **A message text is at most 16 KiB** (UTF-8 bytes). A longer one is blocked and logged before the policy is asked.
- **A reply goes back along the message it answers**, on that message's topic. Only the bot the message was delivered to can answer it, a message can be answered once, and a reply cannot itself be answered. A blocked reply does not use up the one answer.
- **Names are checked before anything else.** A receiver or topic that is not a well-formed name is refused, and what was given in its place is never written to the log.

The sender gets a receipt: `delivered`, `held` or `blocked`, with reason codes such as `no_rule` or `too_large`. Which rule matched and which detector fired stay in the log, for the owner.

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

`from`, `topic` and `sender_reads_untrusted` are stated by the hub. `text` is what the sender wrote, and it is data: it travels as one JSON string and is never joined into a sentence of the hub's, so nothing in it can pass for something the hub said. Every inbox page carries the same fixed notice saying so.

## The hub

`createHub()` in `src/hub/app.ts` returns a [Hono](https://hono.dev) app with two routes: `GET /`, a health line, and `/mcp`, the MCP endpoint. Everything else is a 404. The owner's [setup routes](#setup-routes) are a second app, mounted beside it by the Workers entry. The hub is given a store and a function that returns the rule file; it reads no configuration of its own.

### Sign-in

Today a bot signs in with a static key, sent as `Authorization: Bearer <key>` on every request. OAuth is planned and will use a library.

- A key is 32 random bytes, issued by `registerBot()` and shown once. The store keeps only its SHA-256 hash.
- `identify()` hashes the key it was sent and compares the hash with every registered bot's, in constant time and without stopping at a match.
- The bot's id comes from that match and from nowhere else. No header, tool argument or message text can name a different bot.
- A missing or unknown key gets a 401, and the request never reaches the MCP server. A key is accepted only in the `Authorization` header, never in the address.
- A request that carries an `Origin` header comes from a web page, not a bot. It is refused with a 403 unless the origin is listed in `allowedOrigins`, which is empty by default.
- A request body over 128 KiB is refused with a 413 before it is parsed.

### The MCP endpoint

The endpoint uses the official MCP TypeScript SDK (`@modelcontextprotocol/server`) and serves protocol revision 2026-07-28. It is stateless: the SDK builds a fresh server for each request, for the one bot that was identified, and keeps no session. Clients that still speak a 2025 revision are served the same tools through the SDK's stateless fallback.

| Tool | Read-only | What it does |
| --- | --- | --- |
| `whoami` | yes | Returns the caller's bot id and its three risk facts. |
| `list_peers` | yes | Returns the bots the caller may send to, and on which topics. |
| `send` | no | Sends a message to a bot on a named topic, through the pipeline. Returns a receipt. |
| `inbox` | yes | Returns the caller's delivered messages, oldest first, each in an envelope. It changes nothing: a bot passes the `next_after` cursor to see only newer messages. There is no argument that names another bot's inbox. |
| `reply` | no | Answers a message from the caller's inbox, through the pipeline. Returns a receipt. |

`list_peers` returns what the policy's `peersOf(rules, caller)` returns, so it reads the same rules as `evaluate` and the two cannot disagree. It says what the rules open, not what will be delivered: the path check and the content check still run on every message. A bot the caller has no rule for is not listed at all. If the rules cannot be loaded or are invalid, the list is empty.

### Reading the rule file

`parseRuleFile(text)` in `src/hub/rules.ts` turns the text of a rule file into the parsed rules that `loadRules` hands to the hub, or into one problem with its line, column and field path. It runs the policy's `checkRuleFile()` before it returns, so what it returns is a file the policy accepts.

- It lives in `hub`, not in `policy`, because it needs a YAML parser (the `yaml` package) and `policy` imports nothing.
- It takes text, not a path, and uses no Node built-in, so the Workers entry and the Node entry call the same function.
- The file is read as untrusted input. YAML 1.2 core rules apply, whatever the file says, and the parts of YAML that could change what a rule means are refused: see [docs/policy/rule-file.md](docs/policy/rule-file.md#how-the-file-is-read).
- It never throws. Any failure is a problem, and a file with a problem yields no rules.

### Running on Node

`node/serve.ts` is the Node entry, for local development: see [CONTRIBUTING.md](CONTRIBUTING.md#run-the-hub-locally). `node/` is the only folder that may use Node built-ins, and it has its own `tsconfig.json` so that Node's types stay out of `src/`. It keeps everything in memory.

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

### Setup routes

A deployed hub has no dashboard yet, so the owner sets it up over HTTP, through `createSetup()` in `src/hub/setup.ts`. The Workers entry mounts it under `/setup`. The Node entry does not use it: it reads its rule file from disk.

| Route | What it does |
| --- | --- |
| `GET /setup/rules` | Returns the rule file in use, as the owner wrote it. |
| `PUT /setup/rules` | Reads the body with `parseRuleFile()` and, if it has no problem, puts it in use. A file with a problem is refused with the problem and its line, and the file in use stays. |
| `POST /setup/bots/:id/key` | Makes a new key for a bot the rule file lists and returns it once. The bot's facts come from the rule file. A second call replaces the key. |
| `GET /setup/log` | Returns the log and the result of `verifyLog()`. |

- **The routes exist only while the hub has a setup token**, the `SETUP_TOKEN` secret, of at least 32 characters. Without one, every path under `/setup` is the same 404 as any unknown path. Removing the secret switches setup off.
- **A request must carry the token** as `Authorization: Bearer <token>`. It is compared as a hash, in constant time. A request with an `Origin` header is refused.
- **The token is not a bot's credential.** It opens nothing on `/mcp`, and a bot's key opens nothing under `/setup`.
- **When the rule file changes, the facts of every bot that has a key are updated from it**, so the store and the policy describe each bot the same way.
- Not done yet: setup actions are not written to the log, and a bot that is removed from the rule file keeps its key. It can still sign in and read its old inbox, but no rule lets it send or receive.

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
- The log has no gap and no fork, even when writes overlap.
- Text comes back character for character, whatever a bot put in it.

These promises are written once, as tests, in `test/helpers/store-contract.ts`, and every adapter runs them.

### Adapters

`MemoryStore` (`src/store/memory.ts`) keeps everything in memory, for tests and local runs, and loses it when the process stops.

`SqlStore` (`src/store/sql.ts`) keeps everything in SQLite. It is written against a two-call interface, `SqlDatabase`: run one statement with bound parameters, and run a function in one transaction. `durableObjectStore(ctx.storage)` in `src/store/durable-object.ts` puts it behind a Durable Object's SQLite storage, which is how the Workers entry uses it. Node's SQLite will sit behind the same interface; that adapter is not written yet.

How `SqlStore` keeps the promises:

- **The database enforces them, not only the code.** Unique columns allow one bot per key hash, one message per id, one reply per message, one log entry per position and one entry after any other entry.
- **A message and its log entry are written in one transaction.** If either write fails, neither is kept.
- **The log is appended in two steps**, because hashing is async and a transaction is not. The store reads the last entry and builds the next one, then, inside the transaction, checks that the log still ends at the entry it read. If another writer got in first, it starts over. One store also takes its writes one at a time.
- **Every value is a bound parameter.** No statement is built from one.
- **Message text is stored as a JSON string.** SQLite text is UTF-8, which cannot hold half of a surrogate pair, and a driver may cut text at a NUL; JSON escapes both. Ids, names and topics are compared in SQL, so they are stored as they are, and one that SQLite could not hold exactly is refused when written and matches nothing when looked up.
- **A row that is not what the store wrote is an error**, never a guess.

### The log

The log is a hash chain (`src/store/log.ts`). Each entry holds its position, the hash of the entry before it, and its own hash: SHA-256 over the position, the previous hash and the event, written as JSON with sorted keys. The first entry points at 64 zeros.

`verifyLog(entries)` recomputes the chain and reports the first entry that does not fit. It catches a changed, removed, added or reordered entry. It cannot by itself catch entries cut from the end, because a shorter chain is still a valid chain: for that, pass the hash of the last entry as you noted it earlier, kept somewhere the hub cannot write.

## One model, two views

The rule map and the rule file are two views of one rule model. Neither can express something the other cannot.
