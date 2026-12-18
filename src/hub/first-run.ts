// The first-run page: how an owner with only a phone starts. Every other
// setup route takes the setup token in a header, which only a terminal can
// send. This page takes it in a form, once, and sends the browser on to add
// the owner's passkey. From then on the owner signs in with the passkey.
//
//   GET  /setup/start -> a page with one field: the setup token
//   POST /setup/start -> checks the token, then sends the browser to a new
//                        one-time link that adds the passkey
//
// It exists only while the setup routes do (a setup token of 32 characters
// or more). It refuses once a passkey exists: a web page is the easiest place
// to be tricked into typing the token, so it is only for the very start. The
// token itself can still add a passkey from a terminal, through
// POST /setup/owner-link, which is how an owner adds a new phone or recovers
// a lost one: the token can do everything under /setup. It is the hub's
// master key; removing SETUP_TOKEN once setup is done switches every setup
// route off. A form from any other
// page, a wrong token and
// too many tries are refused, and a wrong token gets the same words whatever
// was wrong with it. The token is never shown back, kept, or put in an
// address.

import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';

import type { Store } from '../store';
import { PRODUCT_NAME } from './brand';
import { escapeHtml, PAGE_HEADERS, PAGE_STYLE } from './approval-page';
import { hasPasskey, newEnrollLink, OWNER_PATH } from './owner';
import { DEFAULT_RATE_LIMITS, takeOpen, type RateLimits } from './rate';

export const FIRST_RUN_PATH = '/setup/start';

export interface FirstRunDeps {
  store: Store;
  now: () => Date;
  /** Whether the given text is the setup token. Compared without showing either. */
  isSetupToken: (given: string) => Promise<boolean>;
  rateLimits?: RateLimits;
  /** The address a request came from, if the platform says. */
  clientAddress?: (request: Request) => string | undefined;
}

/**
 * The approval pages' headers, except that a form sent from this page names
 * its origin, so the hub can tell its own page from any other.
 */
const HEADERS: Record<string, string> = {
  ...PAGE_HEADERS,
  'referrer-policy': 'same-origin',
  'content-type': 'text/html; charset=utf-8',
};

/** Larger than any form this page sends: a token of 1,024 characters, escaped. */
const MAX_FORM_BYTES = 4 * 1024;

const page = (title: string, body: string): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`;

/** The page with the one field. `problem` is a sentence of the hub's, never what was typed. */
export function firstRunPage(problem?: string): string {
  return page(
    `Set up ${PRODUCT_NAME}`,
    `<h1>Set up ${PRODUCT_NAME}</h1>
<p>Paste the setup token you gave this hub when you deployed it. Next you add a passkey on this phone, and from then on you sign in with it.</p>
${problem === undefined ? '' : `<p class="warn">${escapeHtml(problem)}</p>\n`}<form method="post" action="${FIRST_RUN_PATH}">
<label for="token">Setup token (32 or more characters)</label>
<input type="password" id="token" name="token" required minlength="32" maxlength="1024" autocomplete="current-password" autocapitalize="off" spellcheck="false">
<button type="submit" class="allow">Continue</button>
</form>
`,
  );
}

/** Once a passkey exists, the owner signs in with it instead. */
export function ownedPage(): string {
  return page(
    `${PRODUCT_NAME} is set up`,
    `<h1>This hub already has its owner</h1>
<p>A passkey was added to this hub, so this page adds no other. Sign in with your passkey.</p>
<p><a href="${OWNER_PATH}/sign-in">Sign in</a></p>
`,
  );
}

const NOT_ACCEPTED = 'That did not work. Check the setup token and try again.';
const FROM_ELSEWHERE = 'Open this page on the hub itself and try again.';
const TOO_MANY = 'Too many tries. Wait a few minutes and try again.';

export function firstRunRoutes(deps: FirstRunDeps): Hono {
  const { store } = deps;
  const app = new Hono();
  const html = (
    c: Context,
    body: string,
    status: 200 | 400 | 403 | 409 | 413 | 429 = 200,
    more: Record<string, string> = {},
  ) => c.body(body, status, { ...HEADERS, ...more });

  app.get(FIRST_RUN_PATH, (c) => html(c, firstRunPage()));

  app.post(
    FIRST_RUN_PATH,
    bodyLimit({
      maxSize: MAX_FORM_BYTES,
      onError: (c) => html(c, firstRunPage(NOT_ACCEPTED), 413),
    }),
    async (c) => {
      // Only a form sent from this hub's own page. A page elsewhere cannot
      // know the token, but it gets no answer to try one with either.
      const form = (c.req.header('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
      if (c.req.header('origin') !== new URL(c.req.url).origin || form !== 'application/x-www-form-urlencoded') {
        return html(c, firstRunPage(FROM_ELSEWHERE), 403);
      }
      // Anyone can try a token, so how often is limited, for the address
      // and for the hub, before the token is looked at.
      const at = deps.now().getTime();
      const taken = await takeOpen(store, deps.rateLimits ?? DEFAULT_RATE_LIMITS, at, deps.clientAddress?.(c.req.raw));
      if (!taken.ok) {
        const seconds = Math.max(1, Math.ceil((taken.retryAt - at) / 1000));
        return html(c, firstRunPage(TOO_MANY), 429, {
          'retry-after': String(seconds),
        });
      }
      const given = new URLSearchParams(await c.req.text()).get('token');
      if (given === null || !(await deps.isSetupToken(given))) {
        return html(c, firstRunPage(NOT_ACCEPTED), 403);
      }
      // Asked only of someone who has the token: a stranger learns nothing.
      if (await hasPasskey(store, deps.now())) return html(c, ownedPage(), 409);
      const link = await newEnrollLink(store, deps.now());
      return c.body(null, 303, {
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        location: link.path,
      });
    },
  );

  return app;
}
