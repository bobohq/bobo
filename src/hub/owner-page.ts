// The owner's pages: adding a passkey, signing in with one, and the page
// that says the owner is signed in. Laid out for a phone first, with the
// approval page's style sheet.
//
// A passkey can only be used from script, so these pages carry one: the
// small script below, let through by its hash and nothing else. It asks the
// hub for options, hands them to the browser's passkey prompt, and posts
// what the prompt returns. It writes to the page through `textContent` only.

import { PRODUCT_NAME } from './brand';
import { escapeHtml, PAGE_STYLE, PAGE_STYLE_HASH } from './approval-page';

/**
 * The one script of the owner's pages. It reads what to do from the
 * button's data attributes, so the same script serves every page.
 */
export const OWNER_SCRIPT = `(() => {
  const button = document.getElementById('go');
  const status = document.getElementById('status');
  if (button === null || status === null) return;
  const say = (words) => { status.textContent = words; };
  if (!window.PublicKeyCredential || !navigator.credentials) {
    say('This browser cannot use passkeys. Open the link in Safari or Chrome.');
    button.disabled = true;
    return;
  }
  const bytes = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const text = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
  const ids = (list) => (list || []).map((item) => ({ ...item, id: bytes(item.id) }));
  const post = async (url, body) => {
    const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' });
    return response.json();
  };
  const enrolling = button.dataset.mode === 'enroll';
  button.addEventListener('click', async () => {
    button.disabled = true;
    say('Waiting for your passkey.');
    try {
      const asked = await post(button.dataset.options, {});
      if (!asked.ok) throw new Error(asked.error);
      const options = asked.options;
      const credential = enrolling
        ? await navigator.credentials.create({ publicKey: { ...options, challenge: bytes(options.challenge), user: { ...options.user, id: bytes(options.user.id) }, excludeCredentials: ids(options.excludeCredentials) } })
        : await navigator.credentials.get({ publicKey: { ...options, challenge: bytes(options.challenge), allowCredentials: ids(options.allowCredentials) } });
      const answer = credential.response;
      const response = enrolling
        ? { clientDataJSON: text(answer.clientDataJSON), attestationObject: text(answer.attestationObject), transports: answer.getTransports ? answer.getTransports() : [] }
        : { clientDataJSON: text(answer.clientDataJSON), authenticatorData: text(answer.authenticatorData), signature: text(answer.signature), userHandle: answer.userHandle ? text(answer.userHandle) : undefined };
      const done = await post(button.dataset.submit, {
        next: button.dataset.next,
        credential: { id: credential.id, rawId: text(credential.rawId), type: credential.type, authenticatorAttachment: credential.authenticatorAttachment || undefined, clientExtensionResults: credential.getClientExtensionResults(), response },
      });
      if (!done.ok) throw new Error(done.error);
      say('Done.');
      location.assign(done.next);
    } catch (error) {
      say(error && error.name === 'NotAllowedError' ? 'The passkey was not used. Try again.' : (error && error.message) || 'That did not work. Try again.');
      button.disabled = false;
    }
  });
})();`;

/**
 * SHA-256 of `OWNER_SCRIPT`, in base64. A change to the script needs the new
 * hash here: `test/hub-owner.test.ts` works it out and compares.
 */
export const OWNER_SCRIPT_HASH = '1VGh0YCkn3sb54Zs/5PSCbk/qp1dmt3WBZNPb8mAOW8=';

/**
 * Sent with every answer of the owner's pages. Only the one script and the
 * one style sheet run, the script may talk to the hub alone, a form may post
 * only to the hub, and the page cannot be framed or cached.
 */
export const OWNER_PAGE_HEADERS: Record<string, string> = {
  'cache-control': 'no-store',
  'content-security-policy': `default-src 'none'; script-src 'sha256-${OWNER_SCRIPT_HASH}'; style-src 'sha256-${PAGE_STYLE_HASH}'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'x-robots-tag': 'noindex',
};

const page = (title: string, body: string, script = false): string => `<!doctype html>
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
${script ? `<script>${OWNER_SCRIPT}</script>\n` : ''}</body>
</html>
`;

interface Prompt {
  mode: 'enroll' | 'sign-in';
  options: string;
  submit: string;
  next: string;
  label: string;
}

const promptButton = (prompt: Prompt): string =>
  `<form><button id="go" type="button" data-mode="${prompt.mode}" data-options="${escapeHtml(prompt.options)}" data-submit="${escapeHtml(prompt.submit)}" data-next="${escapeHtml(prompt.next)}">${escapeHtml(prompt.label)}</button></form>
<p id="status" role="status"></p>`;

export function enrollPage(paths: { options: string; submit: string }, expiresAt: string): string {
  return page(
    `${PRODUCT_NAME}: add your passkey`,
    `<h1>Add your passkey</h1>
<p>This makes a passkey for ${PRODUCT_NAME} on this phone or computer. From then on you sign in with your face, your fingerprint or your screen lock, and bots connect only after you do.</p>
<p>This link works once, until ${escapeHtml(expiresAt.replace('T', ' ').slice(0, 16))} UTC.</p>
${promptButton({ mode: 'enroll', ...paths, next: '', label: 'Add a passkey' })}`,
    true,
  );
}

export function signInPage(paths: { options: string; submit: string }, next: string): string {
  return page(
    `${PRODUCT_NAME}: sign in`,
    `<h1>Sign in to ${PRODUCT_NAME}</h1>
<p>Use the passkey you added for this hub.</p>
${promptButton({ mode: 'sign-in', ...paths, next, label: 'Sign in with your passkey' })}`,
    true,
  );
}

export function signedInPage(passkeys: number, signOut: string): string {
  return page(
    `${PRODUCT_NAME}: signed in`,
    `<h1>You are signed in</h1>
<p>${PRODUCT_NAME} knows ${String(passkeys)} passkey${passkeys === 1 ? '' : 's'} of yours.</p>
<ul>
<li><a href="/owner/setup">Your hub: bots, keys and the rule file</a></li>
<li><a href="/owner/log">What happened</a></li>
<li><a href="/owner/rules">Rules a bot suggested</a></li>
</ul>
<form method="post" action="${escapeHtml(signOut)}"><button type="submit">Sign out</button></form>`,
  );
}

/** One refusal for every link that does not work, whatever the reason. */
export function deadLinkPage(): string {
  return page(
    `${PRODUCT_NAME}: this link does not work`,
    `<h1>This link does not work</h1>
<p>It may have been used already, or its time may have run out. Ask your hub for a new one.</p>`,
  );
}
