# Marks of other companies

These files are the marks of products that can connect to bobo. They belong to their owners. The site shows them only to say what bobo connects to, next to a line that says no partnership is implied. They are not covered by this repository's own licence.

Each file is as its source gives it: the shape and the proportions are not changed. A one-colour mark is drawn in the colour of the text around it (`site/src/styles/marks.css`); a mark with colours of its own is shown as it is. OpenAI's file keeps clear space around the mark inside the picture, so the stylesheet draws it larger to match the others; the file itself is untouched.

If an owner asks for a mark to be removed, delete the file, its rule in `marks.css` and its item in `site/index.html`, and show the product's name as text. `test/site-works-with.test.js` fails until all three agree.

| File | Mark of | Source | Fetched |
| --- | --- | --- | --- |
| `claude-code.svg` | Claude Code (Anthropic) | Simple Icons 16.38.1, `icons/claudecode.svg` | 2026-11-28 |
| `claude.svg` | Claude (Anthropic) | Simple Icons 16.38.1, `icons/claude.svg` | 2026-11-28 |
| `cursor.svg` | Cursor (Anysphere) | Simple Icons 16.38.1, `icons/cursor.svg` | 2026-11-28 |
| `github-copilot.svg` | GitHub Copilot (GitHub) | Simple Icons 16.38.1, `icons/githubcopilot.svg` | 2026-11-28 |
| `gemini.svg` | Gemini (Google) | Simple Icons 16.38.1, `icons/googlegemini.svg` | 2026-11-28 |
| `cline.svg` | Cline (Cline Bot) | Simple Icons 16.38.1, `icons/cline.svg` | 2026-11-28 |
| `openai.svg` | OpenAI, shown for Codex and ChatGPT | OpenAI's own logo pack, linked from its brand page: `OpenAI-logos/SVGs/OAI_OpenAI-Blossom_Black.svg` | 2026-11-28 |
| `openclaw.svg` | OpenClaw | The OpenClaw repository, `apps/macos/AppIconDesigns/Clawmark.icon/Assets/molty.svg` | 2026-11-28 |

Simple Icons is the open icon set at `github.com/simple-icons/simple-icons`. Its files are released under CC0 1.0; the marks themselves stay the trademarks of their owners. The OpenClaw repository is `github.com/openclaw/openclaw`, under the MIT licence.

Grok (xAI) is shown by its name, over an empty dashed slot where a mark would stand (`.mark-slot` in `site/src/styles/sections.css`), in the row of products that cannot connect yet. Simple Icons has no mark for it. Add one only from xAI's own brand page, with its row in the table above.

Before adding a mark, read the owner's brand page. A product is shown as connecting today only if its own documentation shows it can add an MCP server by address and send a key in a request header: see the site section of `CONTRIBUTING.md`.
