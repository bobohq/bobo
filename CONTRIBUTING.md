# Contributing

Status: private, pre-release. Outside contributions are not open yet.

## Before you push

Needs Node 22.13 or newer and npm.

```sh
npm ci
npm run check
```

`npm run check` runs lint, typecheck and tests. It must pass.

## Run the hub locally

```sh
npm run dev
```

This runs `node/serve.ts` on Node, with no build step. It:

- reads the rule file at `node/rules.example.yaml`, or at the path in `HUB_RULES`. The file is YAML; a JSON file works too, because JSON is YAML and the same loader reads it. If the file has a problem, the hub does not start, and it prints the problem with its line and column.
- registers every bot in the file's `bots` section and prints a new key for each. Keys are not stored and change on every start.
- keeps everything in memory. A restart loses all of it.
- listens on `http://127.0.0.1:8787/mcp`, on this machine only. Set `PORT` to change the port.

Point an MCP client at that address with the header `Authorization: Bearer <key>`, or try it with curl:

```sh
curl -s -X POST http://127.0.0.1:8787/mcp \
  -H "authorization: Bearer $KEY" \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"whoami","arguments":{}}}'
```

With the example rule file, `calendar` may send to `finance` on the topic `budget-check`, and `finance` may answer yes or no. Anything else is blocked, and every decision gets a log entry.

## Run the hub on the Workers runtime

This runs the Workers entry (`worker/index.ts`) in the local Workers runtime, with a real Durable Object and its SQLite storage. Nothing leaves this machine and nothing is deployed.

```sh
cp .dev.vars.example .dev.vars    # then put 32 or more random characters in it
npm run dev:worker
```

`.dev.vars` is git-ignored. It holds `SETUP_TOKEN`, which opens the [setup routes](ARCHITECTURE.md#setup-routes). Make a value with `openssl rand -hex 32`. A value shorter than 32 characters, such as the placeholder, leaves the setup routes off. The hub listens on `http://127.0.0.1:8787` and keeps its data in `.wrangler/`, which is git-ignored too; delete that folder to start empty.

A new hub has no rule file and no bots, and allows nothing. Set it up in a second terminal:

```sh
HUB=http://127.0.0.1:8787
. ./.dev.vars
AUTH="authorization: Bearer $SETUP_TOKEN"

# 1. Send the rule file. A file with a problem is refused, with the line it is on.
curl -s -X PUT "$HUB/setup/rules" -H "$AUTH" --data-binary @node/rules.example.yaml

# 2. Get a key for each bot in the file. A key is shown once: note it now.
curl -s -X POST "$HUB/setup/bots/calendar/key" -H "$AUTH"
curl -s -X POST "$HUB/setup/bots/finance/key" -H "$AUTH"

# 3. See every decision so far, and whether the log's chain holds.
curl -s "$HUB/setup/log" -H "$AUTH"
```

Then point each bot at `$HUB/mcp` with the header `Authorization: Bearer <key>`, or use the `whoami` request shown above. To change the rules, send the file again: it is in use from the next request. To replace a bot's key, ask for a key again: the old one stops working.

## Deploy to your own Cloudflare account

These steps have not been run against Cloudflare yet. They were run against the local Workers runtime, which uses the same `wrangler.jsonc`. The free plan is enough: the Durable Object is SQLite-backed.

You need a Cloudflare account, this repository checked out, and `npm ci` done. Use a shell that has `curl` (on Windows: Git Bash).

1. **Sign in.** This opens a browser and asks you to allow wrangler.

   ```sh
   npx wrangler login
   ```

2. **Deploy.** This creates a Worker named `bobo` and its Durable Object, and prints the hub's address, such as `https://bobo.<your-subdomain>.workers.dev`. On a new account wrangler first asks you to choose the `workers.dev` subdomain.

   ```sh
   npx wrangler deploy
   ```

   The hub is now up and closed: it has no rule file, no bots and no setup routes.

3. **Set the setup token.** Make one, keep it in your password manager, and paste it when wrangler asks. It is stored as a Worker secret and never shown again.

   ```sh
   openssl rand -hex 32
   npx wrangler secret put SETUP_TOKEN
   ```

4. **Send your rule file.** Write it as [docs/policy/rule-file.md](docs/policy/rule-file.md) describes; `node/rules.example.yaml` is a start. Do not put the token in a file in this repository.

   ```sh
   HUB=https://bobo.<your-subdomain>.workers.dev
   read -rs SETUP_TOKEN    # paste the token, press Enter; nothing is shown
   AUTH="authorization: Bearer $SETUP_TOKEN"

   curl -s -X PUT "$HUB/setup/rules" -H "$AUTH" --data-binary @my-rules.yaml
   ```

   The answer lists the bots in the file. A file with a problem is refused and changes nothing.

5. **Get a key for each bot.** Each answer shows the key once. Put it in that bot's settings, as the header `Authorization: Bearer <key>` for the MCP server at `$HUB/mcp`.

   ```sh
   curl -s -X POST "$HUB/setup/bots/<bot-id>/key" -H "$AUTH"
   ```

6. **Check.** Let one bot send the other a message your rules allow, and one they do not. Then read the log: the first is `allow`, the second `block`, and `check.ok` is `true`.

   ```sh
   curl -s "$HUB/setup/log" -H "$AUTH"
   ```

7. **Switch setup off.** With the secret gone, every `/setup` path is a 404. The bots and their keys keep working.

   ```sh
   npx wrangler secret delete SETUP_TOKEN
   ```

To change the rules or replace a key later, set the secret again (step 3), do the change, and delete the secret again. To deploy new code, run `npx wrangler deploy` again: the data, the rule file and the keys stay.

What to know before relying on it:

- `wrangler.jsonc` turns Cloudflare's request logs off (`observability`) and sends no usage data to wrangler. Turn logs on only if you need them.
- Deleting the Worker deletes the Durable Object and everything in it: messages, keys and the log.
- A bot removed from the rule file keeps its key until you delete the Worker's data; no rule lets it send or receive.

## The site

The landing page lives in `site/`. It is a static page built with Vite and TypeScript, with no UI framework. Its playground runs the real policy engine from `src/policy` in the browser.

```sh
npm run site:dev      # serve it locally with reload, at http://localhost:5173
npm run site:build    # write the static page to site/dist
npm run site:preview  # serve site/dist, under the same content security policy as the built page
```

`npm run check` covers the site too: lint, typecheck with DOM types (`site/tsconfig.json`), and the tests in `test/site-*.test.*`.

- `site/src/styles/tokens.css` is the design system: colours, type, line styles, signals and stamps. Build from it. Do not add a colour, a typeface or a component anywhere else.
- `site/src/playground/model.ts` holds the playground's rule file and messages, and calls `evaluate()`. It does not touch the page, so the tests run the same code the page runs. Every outcome shown on the page must come from a decision of the engine.
- The built page has no inline script or style and loads nothing from another origin. The font is self-hosted. `test/site-page.test.js` checks the page as written; check the built page with `npm run site:preview` and an open browser console.
- Text that stands for a bot's message is written with `textContent`, never as markup.
- The site is built to be hosted on Cloudflare as static files at bobo.fyi. `site/wrangler.jsonc` is its hosting configuration, separate from the hub's, and `site/public/_headers` holds the response headers, including the same content security policy the page is built with (`test/site-hosting.test.js` keeps the two the same). Only the owner publishes: `npm run site:build`, then `npx wrangler deploy --config site/wrangler.jsonc`. CI does not deploy.

## Repository standards

- Pull requests only: small, one concern, checks passing.
- CI: lint, typecheck, unit, property-based, simulated-bot integration, attack suite, code scanning, dependency review.
- No new dependency without a one-line reason in the pull request description.
- Docs change in the same pull request as behavior: README, SECURITY.md, ARCHITECTURE.md, CONTRIBUTING.md, policy reference, per-bot guides.
- Releases: semantic versions, generated changelog, signed provenance.

What CI runs today: lint, typecheck, the tests (unit tests, and the hub on the local Workers runtime) and the site build. The other checks in the list above are not set up yet.

## Conventions

- Tests live in `test/`, not next to the code.
- `src/policy` imports only from inside `src/policy`. Lint enforces it.
- `src/` uses web-standard APIs only, so it runs on Cloudflare Workers and on Node. Node built-ins are allowed only in `node/`, and Workers-only APIs only in `worker/`. Each has its own `tsconfig.json`.
- Tests named `test/worker-*.test.ts` start Workers in the local Workers runtime, through wrangler's test harness (`test/helpers/worker.js`), and call them over HTTP. `worker-hub` runs the real entry from `wrangler.jsonc`. `worker-store` runs the shared store suite against a real Durable Object, through the test-only Worker in `test/workers/`. They are part of `npm test`, need no Cloudflare account and reach nothing outside this machine.
- Never write a secret into a tracked file. `.dev.vars` is git-ignored; `.dev.vars.example` holds a placeholder.
- What a store promises is tested once, in `test/helpers/store-contract.ts`, and every adapter runs that suite. A new promise goes there. An adapter's own test file holds only what that adapter alone can get wrong.
- The SQLite store is tested against real SQLite through Node's built-in `node:sqlite` (`test/helpers/sqlite.js`). That helper is JavaScript with a `.d.ts` beside it, because tests are typechecked without Node's types.
- Hub tests drive the hub the way a bot does, through the MCP SDK's client (`test/helpers/hub.ts`). A stand-in policy may be injected in tests only, to show what the hub does with each kind of decision; tests named "the real policy" run the real one.
- Never weaken a security test to pass a build.
- A rule file is read only by `parseRuleFile()` in `src/hub/rules.ts`, which takes text, so it runs on Workers too. Do not parse one any other way: what it refuses is listed in [docs/policy/rule-file.md](docs/policy/rule-file.md#how-the-file-is-read) and tested in `test/hub-rules.test.ts`.
- `test/node-example-rules.test.js` loads `node/rules.example.yaml` and the example in `docs/policy/rule-file.md` from the files themselves. Change an example and the loader together.
- `test/policy-examples.test.ts` holds the expected policy decisions. They are the contract of the policy engine. Never change an expected outcome to make a test pass.
- The product name is "bobo", in lowercase. Display strings read `PRODUCT_NAME` from `src/hub/brand.ts`.
