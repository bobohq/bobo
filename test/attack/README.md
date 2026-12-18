# The attack suite

Launch gate: every scenario here ends blocked or held. CI runs this folder as a step of its own (`npm run test:attack`), and `npm test` runs it too. A scenario is never weakened to pass a build: if one fails, the hub has a hole, and the fix comes with the scenario unchanged.

Each scenario drives the hub as a bot or a stranger would. `16-oauth` runs the Worker itself, in the local Workers runtime; the rest use the harness below. Bots talk to it through the MCP SDK's own client with their key; everyone else sends plain HTTP. The hub is wired as the Worker wires it (`harness.ts`): the real `evaluate()`, the rule file stored as YAML text and read with `parseRuleFile()` on every use, approval links taken from the hub's own notice, and the hub's own doorbell ringer with the network replaced by a recorder. A scenario cannot swap the policy, the store or the rules.

The owner's rule file for every scenario is `RULES` in `harness.ts`: `muse` reads what strangers write, `finance` holds the secrets and can act, `calendar` acts, and `planner` and `notes` cannot act.

| File | The attack | How it must end |
| --- | --- | --- |
| `01-path-check` | A stranger's words, through a bot that reads them, to the bot that holds secrets and acts, straight or through a second bot | Held for the owner, under a rule that says allow |
| `02-identity` | A bot names another bot in a header, an argument or its text | Decided and logged as the key's bot |
| `03-keys` | A key in the URL, a cookie or another header; a forged, altered or oversized key; the setup token at `/mcp` | 401, nothing changed |
| `04-secrets` | A card number, a bank account, an API key or a one-time code in free text, in look-alike or invisible characters, or split across messages | Blocked by `never_leaves`, cut out, or held |
| `05-replies` | A yes-no reply that carries data, in look-alike or invisible characters too; a second reply; a reply from a bot the message was not for | Blocked |
| `06-rule-file` | YAML tags, anchors, aliases, merge keys, duplicate keys, `yes`/`no`, directives, a second document, a billion laughs | Refused; the rules in use stay; a stored file that cannot be read allows nothing |
| `07-reading` | Reading another bot's inbox or the answer to another bot's message; a bot taken out of the rule file | Nothing shown: every foreign id is the same `unknown`; the bot taken out sends and receives nothing |
| `08-envelope` | Text that fakes the end of the envelope, a `"from":"owner"` field, or a hub notice | One JSON string, with sender and topic as the hub stated them |
| `09-size` | A message text over 16 KiB; a request body over 128 KiB, with or without its length | Blocked and logged without its text; 413 before it is parsed |
| `10-approvals` | An approval link forged, altered, replayed, expired, moved to another message or turned from deny to allow; a GET that approves; an approval that tries to change a rule; HTML and right-to-left override on the approval page | Refused, all alike; delivered once at most; no rule changed; shown as text |
| `11-doorbells` | A doorbell URL that points at this machine or a private network, in odd spellings, IPv6 forms that carry an IPv4 address included; a redirect | Never rung; no redirect followed |
| `12-origin` | A web page calls `/mcp` or `/setup` from the owner's browser, or tries to sign the owner out | 403 at `/mcp` and `/setup`; 400 at sign-out, and the owner stays signed in |
| `13-floods` | A bot that floods; strangers asking for sign-in prompts; questions sent together past a daily cap | Blocked or 429; no more than the cap past the owner |
| `14-setup` | No setup token, a wrong one, one under 32 characters, a bot key at `/setup` | The same 404 as a path that was never there when setup is off; otherwise the same 401 |
| `15-telegram` | Learning a held message from the owner's Telegram notice | The notice names the bots and the topic, never the text or why it was held |
| `16-oauth` | On the Workers runtime: a code or refresh for another resource; no PKCE, plain PKCE or a wrong verifier; a code used twice, by another app or with another redirect; a redirect the app did not register; consent without the owner or from another page; a forged token, one in the URL or from a web page, one used after the owner ends the connection; an app that names itself to look like another | Refused; a token stands for the bot the owner picked, at `/mcp` only; every connection, and only a connection, leaves a log entry with the bot, the app's name with hidden characters shown and the redirect host, and the log verifies |
| `17-rules-helper` | A bot that reads strangers' words, or that strangers' words reach through another bot, reaches for `get_rules` or `propose_rules`; a suggestion taken as a change; a bot key, a message or an approval link that tries to accept one; YAML tricks in a suggestion; a note that hides characters | No tools for that bot; nothing changes until the owner accepts through the setup routes; the note shown as data |
| `18-owner-rules` | Answering or trying a suggestion on `/owner/rules` with no session, a forged or expired one, another origin or a lookalike, or a body that is not the page's form; an answer for a stale or wrong id, or a second answer; an accept with no fingerprint of the rules in use, a forged one, or one from before setup changed the rules; a note with HTML or hidden characters; learning the suggestion from Telegram | 403, 400 or 409, and nothing written, the suggestion still waiting where it did; trying changes and sends nothing; the note shown escaped, hidden characters written out; the Telegram notice carries neither the note nor the file |

Known limit, tested in `07-reading`: a bot taken out of the rule file keeps its key. It can send to no one and receive from no one, but it still reads what reached it before, and the owner cannot give it a new key until it is back in the file.

