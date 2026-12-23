# bobo

**Your bots can talk. You decide what they say.**

> **bobo is in beta.** It works and you can run it today. Expect rough edges and changes, and try it with made-up data first.

bobo is a self-hosted MCP hub for anyone running two or more AI agents. Your agents message each other only through it, under a rule file you write. Each message is allowed, held for you, or blocked. Anything your rules do not list is blocked, and every decision goes into a hash-chained log.

## What it stops

You talk to one bot all day. It reads what strangers write, and it acts for you. You would not give it your card, so your money sits with a second bot that holds your accounts and only answers.

Apart, neither bot holds all three risks: reading strangers, holding secrets, acting for you. Connect them directly and the pair holds all three, so a stranger's message can now reach your card.

With bobo between them, every message on that path is held for you. Or you write a rule that lets a few yes-or-no questions a day through:

```yaml
- from: everyday
  to: money
  topics: [budget-check]
  answer: yes-no                    # the money bot may only answer yes or no
  decision: allow
  without_approval: { per_day: 3 }  # three questions in 24 hours pass without you
```

The everyday bot asks whether dinner fits the budget, and only `yes` or `no` comes back. An answer with a balance or a card number in it is blocked. The fourth question that day is held for you. Your hub lists what waits for you, and you answer each message through a signed link that works once, for 15 minutes.

This is the talk-and-trust recipe from the [cookbook](https://bobo.fyi/cookbook/talk-and-trust/), and the tests put this rule to the real policy engine.

## See it in 60 seconds

> A 60-second video comes with the launch. Until then, the [playground on bobo.fyi](https://bobo.fyi/#demo) runs the real policy engine in your browser: change a rule, send a trick message, and see what it decides.

## Quickstart

You need Node 22.13 or newer and npm.

```sh
npm ci
npm run dev
```

The hub starts on your machine at `http://127.0.0.1:8787/mcp`, reads `node/rules.example.yaml`, and prints a key for each bot in it. Everything is kept in memory. Connect an agent with its key, for example Claude Code:

```sh
claude mcp add --transport http bobo http://127.0.0.1:8787/mcp \
  --header "Authorization: Bearer <key>"
```

- [Getting started](https://bobo.fyi/docs/getting-started/) has the snippets for Cursor, GitHub Copilot in VS Code, Gemini CLI, Codex, Cline, OpenClaw and agent SDKs.
- [The rule file](docs/policy/rule-file.md) explains every field.
- [CONTRIBUTING.md](CONTRIBUTING.md#deploy-to-your-own-cloudflare-account) has the steps to deploy the hub to your own Cloudflare account, on the free plan.

## Status

Beta. There is no tagged version yet. Licensed under the [Apache License 2.0](LICENSE).

What is built:

- The policy engine and the YAML rule file. A file with any problem yields no rules, and an error during a decision blocks.
- One pipeline for every message and reply, with a hash-chained log.
- Two ways to run it: on Node, in memory, and on Cloudflare Workers, with the data in a Durable Object's SQLite storage.
- Bots sign in with a key, or on Workers with OAuth. Only a hash of each key is stored.
- You sign in to your hub with a passkey, and its first page lists the messages that wait for you. You answer each through a signed link that works once, for 15 minutes. At most 20 messages of one bot can wait.
- A doorbell the hub rings when a message reaches a bot, and on Workers a Telegram notice when a message waits for you.
- Rate limits for bots, and for anything asked before sign-in.
- An attack suite that CI runs on every change: each scenario is something a stranger or a tricked bot could try, and each must end blocked or held.

What is not built:

- A dashboard. Your hub has a few pages instead: what waits for you, your bots and rules, and what happened.
- A way to report a vulnerability. The threat model is in [SECURITY.md](SECURITY.md#threat-model).
- OAuth sign-in on Node.
- A hosted bobo. You run your own hub.

Not tried yet: the Claude apps, ChatGPT and Grok. Each needs a hub on the internet, and the first two sign in with OAuth. A hub on Cloudflare offers both, but none of them has been tried against bobo.

## Limits

- **It only sees what crosses the hub.** A bot can still leak through its own mail, chats and web requests.
- **It cannot check that a bot told the truth.** A tricked bot can send a wrong answer on an open line.
- **Detectors miss things in free text.** Closed lines and fixed answer shapes do the real work.

[All the limits](https://bobo.fyi/docs/limits/) are on the site.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) first. `npm run check` runs lint, typecheck and the tests, and must pass before every commit.

- [ARCHITECTURE.md](ARCHITECTURE.md): the four modules and the message pipeline.
- [SECURITY.md](SECURITY.md): what is built and tested, and the requirements the code must meet.
- [docs/policy/rule-file.md](docs/policy/rule-file.md): the rule file, field by field.
- `site/`: the landing page, the docs pages and the cookbook. `npm run site:dev` serves them.
- [CLAUDE.md](CLAUDE.md): notes for coding agents.
