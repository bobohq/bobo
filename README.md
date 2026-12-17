# bobo

bobo is a self-hosted server that lets one owner's personal bots exchange messages through a single MCP server.
The owner writes the rules: each message is allowed, held for the owner's approval, or blocked, and anything not listed is blocked.
Every decision goes into a hash-chained log.

- Status: private, pre-release. Bots can sign in with a key, or with OAuth on Workers, and send, read and answer messages under the owner's rules, and every decision is logged. The hub runs on Cloudflare Workers, with its data in a Durable Object's SQLite storage, and on Node, in memory. It has been run on the local Workers runtime only: nothing is deployed yet. The owner allows or denies a held message through a signed link, and signs in with a passkey. A bot can have a doorbell, which the hub rings when a message is delivered to it. On Workers the hub can tell the owner on Telegram that a message waits. The dashboard is not built.
- License: to be decided (Apache-2.0 proposed).

## Run the checks

Needs Node 22.13 or newer and npm.

```sh
npm ci
npm run check
```

`npm run check` runs `npm run lint`, `npm run typecheck` and `npm test` in that order. CI runs the same three on every push and pull request.

## Run the hub locally

```sh
npm run dev
```

This starts the hub on Node at `http://127.0.0.1:8787/mcp`, with everything kept in memory, and prints a key for each bot in the example rule file. [CONTRIBUTING.md](CONTRIBUTING.md#run-the-hub-locally) has the details, and the steps to run it on the Workers runtime and to deploy it to your own Cloudflare account.

## Run the site

The landing page, with a playground that runs the policy engine in the browser, is in `site/`, together with the docs pages for owners (getting started, the rule file, how a message is decided, and limits) and a cookbook of bot bundles, each with a complete rule file to copy and try.

```sh
npm run site:dev
```

[CONTRIBUTING.md](CONTRIBUTING.md#the-site) has the rest.

## Where things are

- [ARCHITECTURE.md](ARCHITECTURE.md): the four modules and the message pipeline.
- [docs/policy/rule-file.md](docs/policy/rule-file.md): the rule file, field by field.
- [SECURITY.md](SECURITY.md): security requirements and reporting.
- [CONTRIBUTING.md](CONTRIBUTING.md): repository standards.
- [CLAUDE.md](CLAUDE.md): notes for coding agents.
