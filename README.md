# bobo

bobo is a self-hosted server that lets one owner's personal bots exchange messages through a single MCP server.
The owner writes the rules: each message is allowed, held for the owner's approval, or blocked, and anything not listed is blocked.
Every decision goes into a hash-chained log.

- Status: private, pre-release. The policy engine and the store (with the hash-chained log) exist. Nothing runs yet: there is no server.
- License: to be decided (Apache-2.0 proposed).

## Run the checks

Needs Node 22.13 or newer and npm.

```sh
npm ci
npm run check
```

`npm run check` runs `npm run lint`, `npm run typecheck` and `npm test` in that order. CI runs the same three on every push and pull request.

## Run the site

The landing page, with a playground that runs the policy engine in the browser, is in `site/`.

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
