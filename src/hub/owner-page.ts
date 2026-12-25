// The owner's pages: adding a passkey, signing in with one, and the page
// that says the owner is signed in.
//
// A passkey can only be used from script, so the first two carry one: the
// small script below, let through by its hash and nothing else. It asks the
// hub for options, hands them to the browser's passkey prompt, and posts
// what the prompt returns. It writes to the page through `textContent` only.

import { PRODUCT_NAME } from './brand';
import { escapeHtml, page, PAGE_STYLE_HASH, whenLeft } from './page';

/**
 * The one script of the owner's pages. It reads what to do from the
 * button's data attributes, so the same script serves every page.
 */
export const OWNER_SCRIPT = `(() => {
  const button = document.getElementById('go');
  const status = document.getElementById('status');
  if (button === null || status === null) return;
  const say = (words) => { status.textContent = words; };
  const enrolling = button.dataset.mode === 'enroll';
  const again = 'That did not work. Try again.';
  // The hub's own words are shown as they are. A browser's are not: they are for its makers.
  const refused = (words) => Object.assign(new Error(), { hub: words || again });
  const explain = (error) => {
    if (error && error.hub) return error.hub;
    const name = error && error.name;
    if (enrolling && name === 'InvalidStateError') return 'This hub already has a passkey here. Sign in with it.';
    const used = name === 'NotAllowedError' ? 'The passkey was not used. Try again.' : again;
    return used + (enrolling
      ? ' If it fails again, check that this phone or computer has a screen lock, and a place to keep passkeys, such as a Google Account or iCloud Keychain.'
      : ' If it fails again, use the phone or computer where you added the passkey, and check that its screen lock is on.');
  };
  if (!window.PublicKeyCredential || !navigator.credentials) {
    say('This browser cannot use passkeys. Open the link in Safari or Chrome.');
    button.disabled = true;
    return;
  }
  const bytes = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const text = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
  const ids = (list) => (list || []).map((item) => ({ ...item, id: bytes(item.id) }));
  const post = async (url, body) => {
    const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' })
      .then((answer) => answer.json())
      .catch(() => { throw refused('The hub did not answer as it should. Check your connection and try again.'); });
    if (!response.ok) throw refused(response.error);
    return response;
  };
  button.addEventListener('click', async () => {
    button.disabled = true;
    say('Waiting for your passkey.');
    try {
      const asked = await post(button.dataset.options, {});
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
      say('Done.');
      location.assign(done.next);
    } catch (error) {
      say(explain(error));
      button.disabled = false;
    }
  });
})();`;

/**
 * SHA-256 of `OWNER_SCRIPT`, in base64. A change to the script needs the new
 * hash here: `test/hub-owner.test.ts` works it out and compares.
 */
export const OWNER_SCRIPT_HASH = 'K21NhZOjxmDtCZ7u75nsc6Z5a9IYvX41lZ4jgT+7d9g=';

/**
 * Sent with the pages that carry the script. Only the one script and the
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

interface Prompt {
  mode: 'enroll' | 'sign-in';
  options: string;
  submit: string;
  next: string;
  label: string;
}

const promptButton = (prompt: Prompt): string =>
  `<form><button id="go" class="main" type="button" data-mode="${prompt.mode}" data-options="${escapeHtml(prompt.options)}" data-submit="${escapeHtml(prompt.submit)}" data-next="${escapeHtml(prompt.next)}">${escapeHtml(prompt.label)}</button></form>
<p id="status" role="status"></p>`;

export function enrollPage(paths: { options: string; submit: string }, expiresAt: string, now: Date): string {
  return page(
    `${PRODUCT_NAME}: add your passkey`,
    `<h1>Add your passkey</h1>
<p>This makes a passkey for ${PRODUCT_NAME} on this phone or computer. From then on you sign in with your face, your fingerprint or your screen lock, and bots connect only after you do.</p>
${promptButton({ mode: 'enroll', ...paths, next: '', label: 'Add a passkey' })}
<p class="hint">This page works once, until ${whenLeft(expiresAt, now)}.</p>`,
    { script: OWNER_SCRIPT },
  );
}

export function signInPage(paths: { options: string; submit: string }, next: string): string {
  return page(
    `${PRODUCT_NAME}: sign in`,
    `<h1>Sign in to ${PRODUCT_NAME}</h1>
<p>Use the passkey you added for this hub.</p>
${promptButton({ mode: 'sign-in', ...paths, next, label: 'Sign in with your passkey' })}`,
    { script: OWNER_SCRIPT },
  );
}

/** One refusal for every link that does not work, whatever the reason. */
export function deadLinkPage(): string {
  return page(
    `${PRODUCT_NAME}: this link does not work`,
    `<h1>This link does not work</h1>
<p>It may have been used already, or its time may have run out. Ask your hub for a new one.</p>
<p>If you added a passkey before, sign in with it.</p>
<p><a class="button" href="/owner/sign-in">Sign in</a></p>`,
  );
}
