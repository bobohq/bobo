# Contributing

Status: private, pre-release. Outside contributions are not open yet.

## Before you push

Needs Node 22.13 or newer and npm.

```sh
npm ci
npm run check
```

`npm run check` runs lint, typecheck and tests. It must pass.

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
- Nothing here deploys the site.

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
- Never weaken a security test to pass a build.
- `test/policy-examples.test.ts` holds the expected policy decisions. They are the contract of the policy engine. Never change an expected outcome to make a test pass.
- The product name is "bobo", in lowercase. Display strings read `PRODUCT_NAME` from `src/hub/brand.ts`.
