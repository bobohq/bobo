# Contributing

Status: private, pre-release. Outside contributions are not open yet.

## Before you push

Needs Node 22.13 or newer and npm.

```sh
npm ci
npm run check
```

`npm run check` runs lint, typecheck and tests. It must pass.

## Repository standards

- Pull requests only: small, one concern, checks passing.
- CI: lint, typecheck, unit, property-based, simulated-bot integration, attack suite, code scanning, dependency review.
- No new dependency without a one-line reason in the pull request description.
- Docs change in the same pull request as behavior: README, SECURITY.md, ARCHITECTURE.md, CONTRIBUTING.md, policy reference, per-bot guides.
- Releases: semantic versions, generated changelog, signed provenance.

What CI runs today: lint, typecheck and unit tests. The other checks in the list above are not set up yet.

## Conventions

- Tests live in `test/`, not next to the code.
- `src/policy` imports only from inside `src/policy`. Lint enforces it.
- Never weaken a security test to pass a build.
- `test/policy-examples.test.ts` holds the expected policy decisions, run as expected failures until the engine exists. When one starts to pass, add its name to `passing` in that file. Never change an expected outcome to make it pass.
- The product name is "bobo", in lowercase. Display strings read `PRODUCT_NAME` from `src/hub/brand.ts`.
