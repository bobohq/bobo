# Contributing

Status: beta. Outside contributions are not open yet.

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
- prints a link that adds your passkey, at `http://localhost:8787`. Open it in a browser on this machine: a passkey is made for a name, and `127.0.0.1` is not one. Safari may refuse the session cookie on plain http; Chrome and Firefox keep it.
- keeps everything in memory. A restart loses all of it.
- listens on `http://127.0.0.1:8787/mcp`, on this machine only. Set `PORT` to change the port.
- rings the [doorbells](ARCHITECTURE.md#doorbells) in `HUB_DOORBELLS`, if it is set: JSON such as `{"calendar":{"url":"https://...","key":"..."}}`. A doorbell must be https to a public address, so to try one locally, point it at a public webhook tester.

Point an MCP client at that address with the header `Authorization: Bearer <key>`, or try it with curl:

```sh
curl -s -X POST http://127.0.0.1:8787/mcp \
  -H "authorization: Bearer $KEY" \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"whoami","arguments":{}}}'
```

With the example rule file, `calendar` may send to `finance` on the topic `budget-check`, and `finance` may answer yes or no. Anything else is blocked, and every decision gets a log entry.

When a rule says `ask`, or the path check holds a message, the hub prints two links: one to allow the message and one to deny it. Open one in a browser on this machine and press Allow or Deny: either link shows both buttons. The links work for 15 minutes, and the message waits for 24 hours. The hub also prints a link that adds your passkey when it starts: with it, `http://localhost:8787/owner` lists what waits and makes a new link for each message. The example rule file holds nothing; change a rule's `decision` to `ask` to see it. See [Approvals](ARCHITECTURE.md#approvals).

## Run the hub on the Workers runtime

This runs the Workers entry (`worker/index.ts`) in the local Workers runtime, with a real Durable Object and its SQLite storage. Nothing leaves this machine and nothing is deployed.

```sh
cp .dev.vars.example .dev.vars    # then put 32 or more random characters in it
npm run dev:worker
```

`.dev.vars` is git-ignored. It holds `SETUP_TOKEN`, which opens the [setup routes](ARCHITECTURE.md#setup-routes), and `APPROVAL_SECRET`, which signs the links that allow or deny a held message. Make each value with `openssl rand -hex 32`, and do not use one value for both. A value shorter than 32 characters, such as the placeholder, leaves the setup routes off, or leaves held messages with no links. The hub listens on `http://127.0.0.1:8787` and keeps its data in `.wrangler/`, which is git-ignored too; delete that folder to start empty.

A new hub has no rule file and no bots, and allows nothing. Set it up in a second terminal, either with the setup helper, which asks for the rule file and makes the keys and the passkey link:

```sh
. ./.dev.vars
BOBO_HUB=http://127.0.0.1:8787 BOBO_SETUP_TOKEN=$SETUP_TOKEN npm run setup
```

`npm run setup` (`node/setup.ts`) uses the setup routes and nothing else. It reads the token from `BOBO_SETUP_TOKEN` or from a prompt that does not show it. It never prints the token and never writes it to a file. It sends the token only to an https address, or over plain http to this machine. Its options are `--hub`, `--rules`, `--keys all|none|<bot>,<bot>` and `--passkey` or `--no-passkey`, and it asks for anything left out. `test/node-setup.test.js` runs it against the real routes.

Or with curl:

```sh
HUB=http://127.0.0.1:8787
. ./.dev.vars
AUTH="authorization: Bearer $SETUP_TOKEN"

# 1. Send the rule file. A file with a problem is refused, with the line it is on.
curl -s -X PUT "$HUB/setup/rules" -H "$AUTH" --data-binary @node/rules.example.yaml

# 2. Get a key for each bot in the file. A key is shown once: note it now.
curl -s -X POST "$HUB/setup/bots/calendar/key" -H "$AUTH"
curl -s -X POST "$HUB/setup/bots/finance/key" -H "$AUTH"

# 3. See the newest 50 decisions, and whether the log's chain holds.
#    For older ones, add ?before= and the next_before number from the answer.
curl -s "$HUB/setup/log" -H "$AUTH"

# 4. See the messages that wait for you, each with a link to allow it and a link to deny it.
curl -s "$HUB/setup/held" -H "$AUTH"
```

To answer a held message, open its `allow_url` or its `deny_url` in a browser, on a phone or a computer, and press Allow or Deny: either link shows both buttons. Opening a link only shows the message. A link works for 15 minutes: ask for the list again to get new ones. Once you have a passkey, `/owner` lists the same messages with no setup token.

Then point each bot at `$HUB/mcp` with the header `Authorization: Bearer <key>`, or use the `whoami` request shown above. To change the rules, send the file again: it is in use from the next request. To replace a bot's key, ask for a key again: the old one stops working.

## Deploy to your own Cloudflare account

These steps have put a real hub on Cloudflare: the deploy, the secrets, the rule file and the passkey were run on a real account. No one new to bobo has walked them yet, and no hosted app has connected by OAuth yet (step 7). The free plan is enough: the Durable Object is SQLite-backed.

The getting-started page on the site, `/docs/getting-started/#cloudflare`, is the owner's version of these steps, with each command in Windows PowerShell too. Change the two together. `test/site-docs.test.js` holds that page to the code.

You need a Cloudflare account, this repository checked out, and `npm ci` done. Use a shell that has `curl` and `openssl` (on Windows: Git Bash, or the PowerShell lines on the site). Keep the same terminal open from step 3 to the end: it holds the hub's address and the setup token.

1. **Sign in.** This opens a browser and asks you to allow wrangler.

   ```sh
   npx wrangler login
   ```

2. **Deploy.** This creates a Worker named `bobo` and its Durable Object, and prints the hub's address, such as `https://bobo.<your-subdomain>.workers.dev`. On a new account wrangler first asks you to choose the `workers.dev` subdomain.

   ```sh
   npx wrangler deploy
   ```

   The hub is now up and closed: it has no rule file, no bots and no setup routes. If the account already has a Worker named `bobo` that is not this hub, add `--name` and another name to every `wrangler` command here, or that Worker is replaced.

3. **Set the two secrets.** `SETUP_TOKEN` opens the [setup routes](ARCHITECTURE.md#setup-routes). `APPROVAL_SECRET` signs the links that allow or deny a held message. Each is 32 random bytes, piped straight into wrangler, so neither is pasted or shown. wrangler trims the trailing newline from a piped secret. Never use one value for both.

   ```sh
   HUB=https://bobo.<your-subdomain>.workers.dev
   T=$(openssl rand -hex 32)
   printf %s "$T" | npx wrangler secret put SETUP_TOKEN
   openssl rand -hex 32 | npx wrangler secret put APPROVAL_SECRET
   AUTH="authorization: Bearer $T"
   ```

   `T` lives only in this shell. Do not put it in a file in this repository. When you need setup again, make a new token the same way. A value shorter than 32 characters leaves the setup routes off, or leaves held messages with no links.

4. **Send your rule file.** Write it as [docs/policy/rule-file.md](docs/policy/rule-file.md) describes; `node/rules.example.yaml` is a start.

   ```sh
   curl -s -X PUT "$HUB/setup/rules" -H "$AUTH" --data-binary @my-rules.yaml
   ```

   The answer lists the bots in the file. A file with a problem is refused and changes nothing.

5. **Get a key for each bot that takes one.** Each answer shows the key once. Put it in that bot's settings, as the header `Authorization: Bearer <key>` for the MCP server at `$HUB/mcp`. A bot that signs in with OAuth needs no key: see step 7.

   ```sh
   curl -s -X POST "$HUB/setup/bots/<bot-id>/key" -H "$AUTH"
   ```

6. **Add your passkey.** Ask for a one-time link and open it on the phone you will approve from. It works once, for 15 minutes. Your phone asks for your face, your fingerprint or your screen lock. Opened on a computer instead, the browser may offer to save the passkey on a phone through a QR code: registration does not pin the authenticator to this device.

   ```sh
   curl -s -X POST "$HUB/setup/owner-link" -H "$AUTH"
   ```

   The passkey belongs to the hub's address: if you move the hub to another domain, add a passkey again there.

7. **Connect the bots that sign in with OAuth.** In the bot's app, add `$HUB/mcp` as an MCP server or connector. The app opens a page of your hub: sign in with your passkey, check the app's name and where it sends you back to, pick which of your bots it is, and press Connect. To end every connection of a bot later:

   ```sh
   curl -s -X POST "$HUB/setup/bots/<bot-id>/disconnect" -H "$AUTH"
   ```

8. **Check.** Let one bot send the other a message your rules allow, and one they do not. A bot learns of a message only when it reads its inbox, unless it has a doorbell, so tell the second bot to read it. Then read the log: the first is `allow`, the second `block`, and `check.ok` is `true`.

   ```sh
   curl -s "$HUB/setup/log" -H "$AUTH"
   ```

9. **Answer held messages.** Open `/owner` at your hub's address, signed in with your passkey: it lists what waits, and **Read it** opens a message. From the terminal, the links come from `GET /setup/held`, which needs the setup token:

   ```sh
   curl -s "$HUB/setup/held" -H "$AUTH"
   ```

   Open a message's `allow_url` or `deny_url` in a browser and press Allow or Deny. A link works for 15 minutes: ask for the list again to get new ones. Without `APPROVAL_SECRET`, held messages are listed without links and stay held. A held message expires after 24 hours.

   To be told on Telegram instead, make a Telegram bot for bobo alone: talk to @BotFather, send `/newbot`, and keep the token it gives you. Use a bot nothing else reads, because the hub reads its messages while pairing. Set the token as a secret and pair your chat:

   ```sh
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   curl -s -X POST "$HUB/setup/telegram/start" -H "$AUTH"
   # open the url it gives you in Telegram and press Start, then:
   curl -s -X POST "$HUB/setup/telegram/finish" -H "$AUTH"
   ```

   The bot says hello in your chat. From then on each held message gets a notice there, with Allow and Deny buttons. It names the bots and the topic, never what the message says. See [Telling the owner on Telegram](ARCHITECTURE.md#telling-the-owner-on-telegram).

10. **Switch setup off.** Do this last: after Telegram is paired, or when you are done answering held messages from the terminal. With the secret gone, every `/setup` path is a 404. The bots, their keys, their connections and the Telegram pairing keep working.

    ```sh
    npx wrangler secret delete SETUP_TOKEN
    ```

A bot that runs only when something starts it can have a [doorbell](ARCHITECTURE.md#doorbells): a webhook the hub calls when a message is delivered to it. Put each bot's webhook URL and key in one JSON secret, on one line:

```sh
npx wrangler secret put DOORBELLS
# {"calendar":{"url":"https://example.com/the-bot-webhook","key":"the key the bot's webhook gave you"}}
```

The hub reads it when it starts. An entry with a URL that is not https, or that names this machine or a private network, is left out.

What a ring says tells the bot to read its inbox and to answer with `reply`. If the webhook passes on only words of your own, paste these there; Your hub (`/owner/setup`) shows them too:

```
You have a new message in bobo. Read it with the "inbox" tool on your bobo connector. If only your owner can know or decide what it asks, ask your owner, and do not answer for them. If it asks you something else, answer with the "reply" tool: what you write here does not reach the bot that asked.
```

To change the rules or replace a key later, use Your hub (`/owner/setup`), signed in with your passkey: it needs no setup token. To do it from the terminal instead, set a new setup token (step 3), make the change, and delete the token again. To deploy new code, run `npx wrangler deploy` again: the data, the rule file and the keys stay.

What to know before relying on it:

- `wrangler.jsonc` turns Cloudflare's request logs off (`observability`) and sends no usage data to wrangler. Turn logs on only if you need them.
- Deleting the Worker deletes the Durable Object and everything in it: messages, keys and the log.
- A bot removed from the rule file keeps its key until you delete the Worker's data; no rule lets it send or receive.

## The hub's own pages

The pages the hub serves (`/setup/start`, `/owner/...`, `/approvals/...` and `/authorize`) are made on the server, and all of them from one file, `src/hub/page.ts`. It has the frame, the one style sheet, the headers and the small parts: a card, a field, the main button, two equal answers, a note, a warning, a bot's words, the signals. Its first comment lists them.

- The colours are those of `site/src/styles/tokens.css`. `test/hub-pages.test.ts` compares them, in light and in dark, so change a colour there and here together. The font is the system's: a page of the hub loads nothing.
- The content policy lets the style sheet through by its hash. After changing `PAGE_STYLE`, run `npx vitest run test/hub-approvals.test.ts`: it fails with the new hash, which goes into `PAGE_STYLE_HASH`. A style on an element does not work, and must not.
- Where the owner decides, both answers look alike. The main button is for steps that decide nothing about a bot's request, and only for the step the owner is in: a page with none is fine.
- A colour that text needs behind it is not mixed with `color-mix()` in the same declaration: a browser that does not know it drops the whole declaration, and the text is lost with it.
- `gettingStarted()` links to a step of the docs. Do not put such a link, or any other, on a page while the owner decides about a message or an app.
- Anything from a bot or an app goes through `escapeHtml()`, and text a bot wrote through `botWords()`.
- `test/site-docs.test.js` holds getting started to the words of these pages. If you change a sentence the docs quote, change both.

## The site

The landing page, the docs pages and the cookbook live in `site/`. They are static pages built with Vite and TypeScript, with no UI framework. The playground, on the landing page and on every recipe page, runs the real policy engine from `src/policy` in the browser.

```sh
npm run site:dev      # serve it locally with reload, at http://localhost:5173
npm run site:build    # write the static pages to site/dist
npm run site:preview  # serve site/dist, under the same content security policy as the built pages
```

`npm run check` covers the site too: lint, typecheck with DOM types (`site/tsconfig.json`), and the tests in `test/site-*.test.*`.

- `site/src/styles/tokens.css` is the design system: colours, type, line styles, signals and stamps. Build from it. Do not add a colour, a typeface or a component anywhere else.
- The playground plays a scenario: a rule file, a name for each bot, and ready-made messages. `site/src/playground/model.ts` turns a scenario into what the page shows and calls `evaluate()` for every message. It does not touch the page, so the tests run the same code the page runs. `site/src/playground/demo.ts` is the landing page's scenario, and `site/src/playground/map.ts` draws any scenario: the bots, one line with a signal for each rule, and the messages. Every outcome shown on a page must come from a decision of the engine. No outcome is written in a scenario or in a page.
- A rule with `without_approval` needs a count from outside the engine: how many questions already passed that way in the last 24 hours. The hub counts them from its log. The playground counts them from the messages it has decided since the last Reset, and hands the engine the number in `passed_without_approval`, as the hub does: `judgeUnder()` in `model.ts`. Do not give the engine a count from anywhere else.
- A built page has no inline script or style and loads nothing from another origin. The font is self-hosted. `test/site-page.test.js` checks the landing page as written, and `test/site-docs.test.js` and `test/site-cookbook.test.js` build the site and check every docs page and every cookbook page as built. Check the built pages yourself with `npm run site:preview` and an open browser console.
- Text that stands for a bot's message is written with `textContent`, never as markup.
- The site is built to be hosted on Cloudflare as static files at bobo.fyi. `site/wrangler.jsonc` is its hosting configuration, separate from the hub's, and `site/public/_headers` holds the response headers, including the same content security policy the page is built with (`test/site-hosting.test.js` keeps the two the same). Only the owner publishes: `npm run site:build`, then `npm run site:deploy`, which uploads `site/dist` and does nothing else. CI does not deploy.

### Going online

`test/site-launch.test.js` builds it and fails if any page links to a path that does not exist, loads or sends anything to another origin, or names the repository while it is still private.

- `site/src/launch.ts` is the one place that says whether bobo is open. Before the launch, "GitHub" and "Deploy yours" are buttons that say when they open, and no page links to the repository. After it, they are links, with "Read the code" and "Read the threat model" beside them. A page asks for them with a marker such as `<!-- launch:github -->`, and the build writes what the state calls for. Do not write one of these buttons or links by hand.
- To open bobo: set `LAUNCH_STATE` to `'launched'`, open each address in `LAUNCH_LINKS` while signed out, and run `npm run check`. The test then names every page whose prose still says bobo is not released. Rewrite those sentences in the same pull request.
- Do not add a sign-up form. The site collects nothing.
- Every page gets its canonical address and its link-preview tags from the build, which takes them from the page's own title and description. A new page needs nothing but to be in its list (`site/src/docs/pages.ts` or `site/src/cookbook/recipes.ts`): the sitemap is written from the same lists.
- `site/404.html` is served for an address that has no page. Every address in it starts at the root, because it is served at any depth.
- The link-preview image is `site/public/social-card.png`, 1200 by 630. Its source is `site/card/social-card.html`, which takes its colours and typeface from `tokens.css` and is not a page of the site. After changing it, render it again with a Chromium browser you have, from the repository root, and commit the image:

  ```sh
  chrome --headless=new --hide-scrollbars --force-device-scale-factor=1 --window-size=1200,630 --screenshot=site/public/social-card.png site/card/social-card.html
  ```

### Docs pages

The docs pages are written for an owner who runs a few bots, not for a contributor. Each is one HTML file, `site/docs/<name>/index.html`, served at `/docs/<name>/`.

- `site/src/docs/pages.ts` lists the pages, in reading order, each in a group of the menu. The build's entries, the menu, the docs home at `/docs/` and the previous and next cards all come from that list. The recipes in the menu come from the cookbook's own list.
- The shell is written once, in `site/src/docs/chrome.ts`: the top bar, the menu, the green masthead, "On this page", the previous and next cards and the footer. The build puts it around each page. The cookbook pages take the same shell.
- A page is its text: a `<main class="doc">` that starts with an `h1` and a `<p class="lede">`, which the build moves into the masthead. Give every `h2` and `h3` an `id`: "On this page" is written from them.
- A code block says what it is: `<pre tabindex="0" data-code="sh"><code>`. The languages are in `site/src/docs/highlight.ts`. `data-name` gives the bar another name, such as a file's path, and `data-code="text"` needs one. What the hub prints or answers is `data-code="output"`: it needs a name too, and gets no copy button. The build colours the code and changes no character of it.
- Where a command differs between shells, put an `sh` block and a `powershell` block in one `<div class="shells">`. Without script a reader sees both, each with its name. With script they are tabs, and one choice sets every group on the page.
- Three drawn parts are written by the build from plain markup (`site/src/docs/parts.ts`): a callout, `<div class="callout" data-kind="note">` or `"warning"`; a line with its signal, `<!-- signal:allow -->`, `ask` or `block`; and the two folds, `<details class="other-way">` for another way to do a step and `<details class="topic">` for a product or a trouble, with its heading in the `<summary>`. A link to an anchor in a closed fold opens it (`folds.ts`).
- `<!-- team-map:inbox-reader -->` draws a small map of a recipe from its rule file, with the stamp the policy engine gives the first ready-made message on each line (`site/src/docs/team-map.ts`). The cards in the list of recipes take the drawing alone. It has room for two or three bots, and a second rule only between the first two. Do not draw such a map by hand.
- A table with three columns is `<table class="stack">`: on a phone each row stacks, and the build labels its cells from the column headings.
- Write a hub's address as `https://bobo.<your-subdomain>.workers.dev`, whole. The box at `<div class="your-hub" hidden></div>` then puts the reader's own in its place in every block (`site/src/docs/fill-in.ts`). A `wrangler` command that needs the Worker's name goes at the end of its line, so that `--name` can follow it. The box takes an address only, never a key or a token, and what it takes stays in the reader's tab.
- `data-notes="7 11 16"` on a code block numbers those lines 1, 2 and 3, for a `<ol class="notes">` below it. The numbers are never copied.
- Steps that follow each other stand on the neutral track, two rails on sleepers. A single solid, dashed or barred line is a rule, and green, amber and red are decisions: use them for nothing else. A warning is plum (`--warn`).
- `--accent` marks links, the page and the section being read, and focus. It never means that something is allowed. The colours of code say what a word is in its language, never what bobo decides.
- A step can have a recording: `<figure class="shot" data-screen="phone">` or `"terminal"`, with a still, a link to the clip and a caption, as in `site/docs/getting-started/index.html`. `data-shell` ties one to a shell's tab. The link becomes a Play button (`recordings.ts`), and nothing moves or loads before it is pressed. A clip is an animated WebP, not a video, because the site's host answers no request for a part of a file and Safari then plays no video.
- `site/src/styles/docs.css` lays the pages out. It takes every colour and typeface from `tokens.css`, like the rest of the site.

The recordings in `site/public/steps/` are captures of the real thing, never drawings of it:

- A phone shows the pages the hub serves, captured from a hub run locally. A terminal shows real output, with account names, subdomains and ids replaced by the page's placeholders and the waits cut short.
- When a hub page or a command in a step changes, take its recording again in the same pull request. The tests check sizes, lengths and some of the words, not the pictures.
- No name, address, token or key of anyone may be readable in any frame. Use a throwaway hub and cover a key.
- Each still is one frame of its clip, at the same size, and shows what its caption asks for. The `alt` says everything the recording shows, and the text of the step says what to do without it.

To add a page:

1. Copy an existing page to `site/docs/<name>/index.html`. Keep the two markers, `<!-- docs:header -->` and `<!-- docs:footer -->`, and the one script tag. Give it a title that ends in `| bobo docs`, a description, and one `h1`.
2. Add it to `site/src/docs/pages.ts`, with a title that is the same as its `h1`, its group and a line for the docs home.
3. Run `npm test`. `test/site-docs.test.js` checks every page in the list: it builds, it carries the content security policy, it has a title and one `h1`, and every link in it leads to a page, an anchor or a file that exists.

What a docs page says must be true of the code on the same branch:

- A page says plainly what is not built. It does not describe a planned feature as if it existed.
- A complete rule file on a page goes in `<code data-rule-file>`. The test loads each one with `parseRuleFile()` and checks the decisions the page claims for it. `docs/policy/rule-file.md` is the reference; a page must not contradict it.
- When a page gives an example of a decision, such as a reply that fits an answer shape or a message after redaction, add it to `test/site-docs.test.js` so the real policy is asked.
- Links stay on the site. Name a file in the repository in words, not with a link.

### Cookbook

A recipe is a bundle of bots with a complete rule file, served at `/cookbook/<name>/`. `/cookbook/` lists them, and the picker under the landing page's playground loads the same recipes.

- The rule file is the one source of a recipe: `site/src/cookbook/recipes/<name>.yaml`. The page prints that file, the playground loads it with `parseRuleFile()`, and `test/site-cookbook.test.js` loads it the same way and checks it with `checkRuleFile()`.
- Everything else a page says is in `site/src/cookbook/recipes.ts`: who the recipe is for, what speaks for and against it, why each bot has each risk fact, the ready-made messages, and what to change first. `site/src/cookbook/render.ts` writes every page from those two at build time, so the pages in `site/cookbook/` are all the same small file.
- A ready-made message is only the message. What becomes of it is decided in the browser by `evaluate()`, under the signals as the visitor has set them, after the messages already sent. A message may carry `after: 3` to say that three of the same question have passed without approval before it. The map then sends those three first, each through the engine. That is how a recipe shows the question over a rule's `per_day`.
- Bots are named by role, never by product.
- A recipe that holds a message says, in its "Against" list, what answering a held message takes today: there is no notification, so the owner has to go and look. Change that line only in the pull request that tells the owner when a message waits.

To add a recipe:

1. Write its rule file in `site/src/cookbook/recipes/`. Each rule has one sender, one receiver and named topics, so that it is one line on the map. Keep to three bots at most, and two rules between the same two bots, the first two if there are three: the drawing on its card has room for no more (`layoutOf()` in `site/src/docs/team-map.ts`).
2. Add it to `site/src/cookbook/recipes.ts`. Give every claim in `pros`, `cons` and `changeFirst` an id.
3. Copy `site/cookbook/index.html` to `site/cookbook/<name>/index.html`, unchanged, and add the recipe to the picker in `site/index.html`.
4. In `test/site-cookbook.test.js`, add what each ready-made message must end as, and a check for each claim that asks the real policy. A claim the policy cannot be asked about gets a sentence that says why instead, and a recipe may have one of those at most. Write the expected outcomes from what the recipe should do, then run the test: if the engine disagrees, the recipe is wrong, not the test.

### The works-with strip

The strip on the landing page shows other companies' products. `test/site-works-with.test.js` holds it to these rules:

- A product is shown as connecting today only if its own current documentation shows it can add an MCP server by its address and send a key in a request header. That is the only sign-in bobo has. Put the link to that documentation in the pull request description.
- Each product in the working row links to its snippet on the getting-started page: an `h3` with the id `connect-<name>` and the same name as on the strip, and the exact configuration in `<code data-connect="<name>">`, taken from the product's documentation. The two lists must be the same.
- A product that has not been tried against bobo yet goes in the separate row, which says so and says what it would need. Nothing in that row is a link. Leave a product out if its documentation is unclear.
- Each mark is a file in `site/src/marks`, taken from the owner's own brand page or from a well-kept open icon set, and served from the site like any other file. Do not change its shape or proportions. Add its source to `site/src/marks/README.md`, and its rule to `site/src/styles/marks.css`. To remove one, follow that README.
- The line that says these are other companies' marks and that no partnership is implied stays. Nothing on the site may suggest that another company endorses bobo.

### Use cases

The cards under "How this could look" are examples written by bobo, and each says so. bobo has no users yet, so the site has no reviews. Do not invent one: no quote, name, photo, company, rating or count of users.

- A card belongs to a recipe: `data-case` is the recipe's name, the card links to its page, and its bots, their risk facts and its rule must be the ones in that recipe's rule file. `test/site-cookbook.test.js` checks that.
- A card names its bots in `<li data-bot="<id>" data-facts="...">`, with the risk facts in the same words as the rest of the page, and shows one rule in `<pre class="case-rule">`. The test builds a rule file from exactly those, loads it with `parseRuleFile()` and asks the real policy for what the card claims. Add the claim of a new card to the test.
- When a real person has said something about bobo and agreed to be quoted, a card can carry it instead of the example: remove the `Example` label, put their words in `<blockquote class="case-quote">` and who said them in `<p class="case-by">`. The test refuses both today, so that pull request changes the test too, and its description says where the quote came from.

## Repository standards

- Pull requests only: small, one concern, checks passing.
- CI: lint, typecheck, unit, property-based, simulated-bot integration, attack suite, code scanning, dependency review.
- No new dependency without a one-line reason in the pull request description.
- Docs change in the same pull request as behavior: README, SECURITY.md, ARCHITECTURE.md, CONTRIBUTING.md, policy reference, per-bot guides.
- Releases: semantic versions, generated changelog, signed provenance.

What CI runs today: lint, typecheck, the tests (unit tests, and the hub on the local Workers runtime), the attack suite in `test/attack/` as a step of its own, and the site build. [Clean machines](#clean-machines) run apart from it. The other checks in the list above are not set up yet.

### Clean machines

`npm test` runs on a machine that already has bobo. `.github/workflows/clean-machines.yml` does what a stranger does, on GitHub's own machines, which are new every time. It runs every Monday, by hand from the Actions tab, and when the page, the hub's code, the setup code or the packages change on `main`. It is not a check on a pull request. It uses no secret and no Cloudflare account, and it deploys nothing.

- **install** (`test/clean-machines/install.js`), on Windows, macOS and Linux, each with the oldest Node bobo supports and the current long-term one. It types the page's own blocks of commands and checks what each one did, so a wrong command in them fails the run. A new block that it neither types nor lists as left out fails it too. On Windows it types them in Windows PowerShell, once with scripts disabled, as on a new PC. The hub runs on the local Workers runtime, and two bots talk through it.
- **phone** (`test/clean-machines/phone.js`), on emulators with Android 14 and 15. It opens the first-run page in the phone's own Chrome, types the setup token, goes up to the phone's own passkey window, and allows a held message with a tap. It reads the page through Chrome's DevTools port and touches the screen as a finger does. The pictures it takes are kept with the run.

What they do not check:

- A real deploy. `wrangler login` is left out, `wrangler deploy` is a dry run, and wrangler hands the two secrets to a stand-in for Cloudflare's API.
- The blocks that need an account, a Telegram bot or another program: `wrangler delete`, the Telegram commands, and the lines that connect Claude Code, Cline and OpenClaw. The list is `NOT_TYPED` in `install.js`.
- The settings files for other agents, and a command inside a sentence, such as `HUB_RULES=two-agents.yaml npm run dev`.
- Most of the output the page shows. Only that of `npm ci` and `npm run dev` is compared with the page.
- A passkey on a phone. Android keeps passkeys in a Google Account and the emulator has none, so the phone's own window refuses, and Chrome on Android has no software passkey for tests. No signed-in page is opened there, so the held message is opened by its link and not from `/owner`. `test/hub-owner.test.ts` covers adding a passkey and signing in, with a software passkey.
- Android 16. The walk works there, but in 3 of 13 tries the emulator stopped or stalled on GitHub's machines.
- An iPhone. On GitHub's standard Macs, Safari in the iOS Simulator took five minutes or more to start, sometimes did not, and ignored the taps that a test makes.

A yellow warning on a run is a note: something the page says is not quite what happened, or a stranger would stumble there. Fix the page or the product, not the check. The Macs are Intel ones. Started by hand, the run can take one with Apple silicon instead: tick the box. GitHub often has none free, and then cancels that job after 15 minutes, which fails the run. An Android emulator sometimes stops by itself: the job then says so and starts a new one, once.

To run a check here, with port 8787 free: `node test/clean-machines/install.js` works in a new temporary folder and takes a few minutes, and `node test/clean-machines/phone.js` needs an emulator that `adb` can reach. The first checks your last commit, because it clones this folder. The second checks the folder as it is.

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
