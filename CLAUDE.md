# Notes for coding agents

bobo is a self-hosted hub that lets one owner's personal bots exchange messages through a single MCP server, under rules the owner writes, with owner approvals and a full log. Read [ARCHITECTURE.md](ARCHITECTURE.md) and [SECURITY.md](SECURITY.md) before changing code.

## Commands

Node 22.13 or newer and npm. Do not use pnpm or yarn.

```sh
npm ci              # install exactly what the lockfile says
npm run lint        # ESLint, including the module-boundary rule
npm run typecheck   # tsc --noEmit, strict
npm test            # vitest, one run
npm run check       # all three; must pass before every commit
npm run dev         # the hub on Node at http://127.0.0.1:8787/mcp, in memory
npm run dev:worker  # the hub on the local Workers runtime, same address, data kept in .wrangler/
npm run site:dev    # the landing page and the docs pages, served locally
npm run site:build  # the same, built to site/dist
```

## Layout

```
src/policy      pure decision logic; imports nothing from outside this folder
src/hub         HTTP, MCP, sign-in, approvals, doorbells
src/store       one storage interface, two adapters
src/dashboard   server-rendered owner screens
node/           the Node entry; the only place Node built-ins are allowed
worker/         the Cloudflare Workers entry; the only place Workers-only APIs are allowed
site/           the landing page and the docs pages: static, Vite and TypeScript, no UI framework
test/           all tests (vitest)
eslint-rules/   the local lint rule that keeps src/policy pure
```

## Architecture rules

- One package, TypeScript strict, web-standard APIs. Runs on Cloudflare Workers and on Node from one codebase.
- `src/policy` may import only from inside `src/policy`: no other module, no npm package, no Node built-in. `npm run lint` fails otherwise, and `test/policy-purity.test.js` checks that the rule still bites.
- MCP: the official TypeScript SDK, spec 2026-07-28, stateless. Mark read-only tools as read-only.
- Identity comes from the credential only. Never trust a name in a message.
- Every message, reply and note passes one pipeline: identify, find rule, path check, content check, deliver in envelope, log.
- All bot-supplied text is untrusted wherever it is shown or stored.
- The rule map and the rule file are two views of one model. Neither can express something the other cannot.
- The site builds only from `site/src/styles/tokens.css`. Its playground shows what `evaluate()` decides, never a scripted outcome. Its docs pages say only what the code on the same branch does, and `test/site-docs.test.js` holds them to it. See the site section of [CONTRIBUTING.md](CONTRIBUTING.md).

## Security rules

- Default deny everywhere. An error during evaluation blocks.
- Do not hand-write an authorization server. Use a library.
- Hash stored keys. Approval links are signed, single-use and short-lived. An approval never changes a rule.
- Never weaken a security test to pass a build.

## Rules of the road

- Pull requests only: small, one concern, checks passing. The description explains the change in plain words.
- Tests go in `test/`, not next to the code. A test file inside `src/policy` would have to import the test runner, and the boundary rule forbids every npm import there.
- Docs change in the same pull request as behavior.
- A new dependency needs a one-line reason in the pull request description.
- Commit `package-lock.json` whenever it changes.
- The product name is "bobo", in lowercase. The `hub` module keeps its name. Display strings read `PRODUCT_NAME` from `src/hub/brand.ts`.
- The license is Apache-2.0 (`LICENSE`). Do not change it, or add another, without the owner.
- Only contributor-facing docs belong in this repository. No planning notes or internal decision records.
