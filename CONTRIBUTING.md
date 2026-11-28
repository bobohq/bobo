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

What CI runs today: lint, typecheck, unit tests and the site build. The other checks in the list above are not set up yet.

## Conventions

- Tests live in `test/`, not next to the code.
- `src/policy` imports only from inside `src/policy`. Lint enforces it.
- `src/` uses web-standard APIs only, so it runs on Cloudflare Workers and on Node. Node built-ins are allowed only in `node/`, which has its own `tsconfig.json`.
- What a store promises is tested once, in `test/helpers/store-contract.ts`, and every adapter runs that suite. A new promise goes there. An adapter's own test file holds only what that adapter alone can get wrong.
- The SQLite store is tested against real SQLite through Node's built-in `node:sqlite` (`test/helpers/sqlite.js`). That helper is JavaScript with a `.d.ts` beside it, because tests are typechecked without Node's types.
- Hub tests drive the hub the way a bot does, through the MCP SDK's client (`test/helpers/hub.ts`). A stand-in policy may be injected in tests only, to show what the hub does with each kind of decision; tests named "the real policy" run the real one.
- Never weaken a security test to pass a build.
- A rule file is read only by `parseRuleFile()` in `src/hub/rules.ts`, which takes text, so it runs on Workers too. Do not parse one any other way: what it refuses is listed in [docs/policy/rule-file.md](docs/policy/rule-file.md#how-the-file-is-read) and tested in `test/hub-rules.test.ts`.
- `test/node-example-rules.test.js` loads `node/rules.example.yaml` and the example in `docs/policy/rule-file.md` from the files themselves. Change an example and the loader together.
- `test/policy-examples.test.ts` holds the expected policy decisions. They are the contract of the policy engine. Never change an expected outcome to make a test pass.
- The product name is "bobo", in lowercase. Display strings read `PRODUCT_NAME` from `src/hub/brand.ts`.
