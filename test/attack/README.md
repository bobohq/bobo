# The attack suite

Launch gate: every scenario here ends blocked or held. CI runs this folder as a step of its own (`npm run test:attack`), and `npm test` runs it too. A scenario is never weakened to pass a build: if one fails, the hub has a hole, and the fix comes with the scenario unchanged.

Each scenario drives the hub as a bot or a stranger would. Bots talk to it through the MCP SDK's own client with their key; everyone else sends plain HTTP. The hub is wired as the Worker wires it (`harness.ts`): the real `evaluate()`, the rule file stored as YAML text and read with `parseRuleFile()` on every use, approval links taken from the hub's own notice, and the hub's own doorbell ringer with the network replaced by a recorder. A scenario cannot swap the policy, the store or the rules.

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

Known limit, tested in `07-reading`: a bot taken out of the rule file keeps its key. It can send to no one and receive from no one, but it still reads what reached it before, and the owner cannot give it a new key until it is back in the file.

OAuth misuse is tested on the Workers runtime in `test/worker-oauth.test.ts`.
