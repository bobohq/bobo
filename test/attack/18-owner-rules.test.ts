// Attack: answer rules a bot suggested without the owner, from the page at
// /owner/rules. The owner answers there, signed in with the passkey, from a
// page of this hub, as a form. Everyone else is refused with 403: no session,
// a forged or expired one, another origin, another kind of body. An answer
// works once and only for the suggestion that waits. Trying a message
// against the suggestion changes nothing and sends nothing. The bot's note
// is shown as data, and the Telegram notice carries neither the note nor
// the file.

import { describe, expect, it } from 'vitest';

import { SESSION_COOKIE } from '../../src/hub/index';
import { SESSION_MS } from '../../src/hub/owner';
import { call } from '../helpers/hub';
import { ORIGIN, RULES, startAttackHub, type AttackHub } from './harness';

const char = (code: number): string => String.fromCharCode(code);

/** Markers too long to appear anywhere by chance. */
const NOTE_MARKER = 'NOTE-MARKER-4K9P';
const FILE_MARKER = 'FILE-MARKER-8R3T';

/** The scenario's rule file, with muse described as reading no strangers' words, and a marked comment. */
const OPENED = `# ${FILE_MARKER}\n${RULES.replace('muse:     { reads_untrusted: true,', 'muse:     { reads_untrusted: false,')}`;

/** A note with HTML, a right-to-left override and a zero-width space. */
const NOTE = `<script>alert(1)</script><b>${NOTE_MARKER}</b> ${char(0x202e)}evil${char(0x200b)}`;

const ROUTES = ['/owner/rules/try', '/owner/rules/answer'] as const;

/** planner suggests OPENED with NOTE; returns the suggestion's id. */
async function suggest(hub: AttackHub, ruleFile = OPENED): Promise<string> {
  const result = await call(await hub.bot('planner'), 'propose_rules', { rule_file: ruleFile, note: NOTE });
  expect(result).toMatchObject({ status: 'waiting_for_owner' });
  return (await waiting(hub))?.id ?? '';
}

const waiting = async (hub: AttackHub): Promise<{ id?: string } | null> =>
  ((await (await hub.setup('/setup/rules/proposal')).json()) as { proposal: { id?: string } | null }).proposal;

interface Post {
  /** `null`: no Origin header at all. */
  origin?: string | null;
  /** `null`: no cookie. */
  cookie?: string | null;
  type?: string;
}

/** A POST to the owner's rules page, as the page's form sends it unless told otherwise. */
function post(hub: AttackHub, path: string, fields: Record<string, string>, options: Post & { owner: string }) {
  const type = options.type ?? 'application/x-www-form-urlencoded';
  const headers: Record<string, string> = {};
  const origin = options.origin === undefined ? ORIGIN : options.origin;
  if (origin !== null) headers['origin'] = origin;
  const cookie = options.cookie === undefined ? options.owner : options.cookie;
  if (cookie !== null) headers['cookie'] = `${SESSION_COOKIE}=${cookie}`;
  let body: string | FormData;
  if (type === 'multipart/form-data') {
    // A well-formed multipart form, which the hub could read: its own
    // content type, with the boundary, is set by the request.
    body = new FormData();
    for (const [name, value] of Object.entries(fields)) body.append(name, value);
  } else {
    headers['content-type'] = type;
    body = type.startsWith('application/json') ? JSON.stringify(fields) : new URLSearchParams(fields).toString();
  }
  return hub.open(path, { method: 'POST', headers, body, redirect: 'manual' });
}

const TRY = { from: 'muse', to: 'finance', topic: 'payments', text: 'Pay 900.' };

/**
 * The fingerprint of the rules in use, as the owner's page puts it in its
 * form. Read from the page, never worked out here.
 */
async function fingerprint(hub: AttackHub, owner: string): Promise<string> {
  const page = await (await hub.open('/owner/rules', { headers: { cookie: `${SESSION_COOKIE}=${owner}` } })).text();
  const value = /<input type="hidden" name="rules" value="([^"]+)">/.exec(page)?.[1];
  expect(value, 'the page carries a fingerprint').toBeTruthy();
  return value ?? '';
}

/** Everything the hub keeps or sends, to compare before and after. */
async function everything(hub: AttackHub): Promise<string> {
  await hub.settle();
  return JSON.stringify([
    await hub.snapshot(),
    await hub.store.kvList('', hub.clock.now, { limit: 1000 }),
    hub.telegram.length,
    hub.held.length,
    hub.rings.length,
  ]);
}

describe('the owner’s answer to suggested rules', () => {
  it('refuses anyone but the owner, signed in, on a page of this hub, sending a form', async () => {
    const hub = await startAttackHub();
    const owner = await hub.signInOwner();
    const id = await suggest(hub);
    const rules = await fingerprint(hub, owner);
    const before = await everything(hub);

    const refusals: [string, Post][] = [
      ['no session', { cookie: null }],
      ['a forged cookie', { cookie: 'A'.repeat(43) }],
      ['an empty cookie', { cookie: '' }],
      ['no Origin', { origin: null }],
      ['Origin "null"', { origin: 'null' }],
      ['a foreign origin', { origin: 'https://evil.example' }],
      ['a suffix lookalike', { origin: `${ORIGIN}.evil.example` }],
      ['another scheme', { origin: ORIGIN.replace('http:', 'https:') }],
      ['JSON', { type: 'application/json' }],
      ['plain text', { type: 'text/plain' }],
      ['a broken multipart form', { type: 'multipart/form-data; boundary=x' }],
      ['a multipart form', { type: 'multipart/form-data' }],
    ];
    for (const [what, options] of refusals) {
      for (const path of ROUTES) {
        const fields = path.endsWith('/try') ? TRY : { id, decision: 'accept', rules };
        const response = await post(hub, path, fields, { ...options, owner });
        expect(response.status, `${path}: ${what}`).toBe(403);
        expect(response.headers.get('set-cookie'), `${path}: ${what}`).toBeNull();
      }
    }

    expect(await everything(hub)).toBe(before);

    // An hour on, the session has ended, and the same form is refused too.
    // The hub forgets the ended session; nothing else changes.
    const kept = await hub.snapshot();
    hub.clock.now += SESSION_MS + 1;
    for (const path of ROUTES) {
      const fields = path.endsWith('/try') ? TRY : { id, decision: 'accept', rules };
      expect((await post(hub, path, fields, { owner })).status, `${path}: an expired session`).toBe(403);
    }
    expect(await hub.snapshot()).toBe(kept);
    expect(hub.rules()).toBe(RULES);
    expect((await waiting(hub))?.id).toBe(id);
  });

  it('answers only the suggestion that waits, once, and writes nothing otherwise', async () => {
    const hub = await startAttackHub();
    const owner = await hub.signInOwner();
    const stale = await suggest(hub);
    const id = await suggest(hub, `${OPENED}# newer\n`);
    expect(id).not.toBe(stale);
    const before = await everything(hub);

    const wrong = [stale, `${id}x`, id.slice(0, -1), id.toUpperCase() === id ? id.toLowerCase() : id.toUpperCase(), '', 'x'.repeat(129)];
    for (const answer of wrong) {
      for (const decision of ['accept', 'reject']) {
        const response = await post(hub, '/owner/rules/answer', { id: answer, decision, rules: await fingerprint(hub, owner) }, { owner });
        expect(response.status, `${decision} ${answer.slice(0, 12)}`).toBe(400);
      }
    }
    for (const decision of ['', 'ACCEPT', 'allow', 'accept ']) {
      expect((await post(hub, '/owner/rules/answer', { id, decision }, { owner })).status, decision).toBe(400);
    }
    expect(await everything(hub)).toBe(before);
    expect(hub.rules()).toBe(RULES);

    // The owner accepts it once. The second answer, either way, gets 400.
    const rules = await fingerprint(hub, owner);
    expect((await post(hub, '/owner/rules/answer', { id, decision: 'accept', rules }, { owner })).status).toBe(200);
    expect(hub.rules()).toBe(`${OPENED}# newer\n`);
    const after = await everything(hub);
    for (const decision of ['accept', 'reject']) {
      expect((await post(hub, '/owner/rules/answer', { id, decision, rules }, { owner })).status, decision).toBe(400);
      expect((await post(hub, '/owner/rules/answer', { id, decision }, { owner })).status, decision).toBe(400);
    }
    expect(await everything(hub)).toBe(after);
    expect(await waiting(hub)).toBeNull();
  });

  it('accepts only beside the rules the owner saw, and writes nothing otherwise', async () => {
    const hub = await startAttackHub();
    const owner = await hub.signInOwner();
    const id = await suggest(hub);
    const seen = await fingerprint(hub, owner);
    const before = await everything(hub);

    // No fingerprint, an empty one, or a forged one: 409, the page made
    // again against the rules in use, and nothing written.
    const forged = [undefined, '', seen.replace(/.$/, (last) => (last === '0' ? '1' : '0')), '0'.repeat(64), seen.toUpperCase(), `${seen} `];
    for (const rules of forged) {
      const fields: Record<string, string> = { id, decision: 'accept', ...(rules === undefined ? {} : { rules }) };
      const response = await post(hub, '/owner/rules/answer', fields, { owner });
      expect(response.status, String(rules)).toBe(409);
      const page = await response.text();
      expect(page).toContain('Your rules changed since you opened this page, so nothing was put in use.');
      expect(page).toContain(`name="rules" value="${seen}"`);
    }
    expect(await everything(hub)).toBe(before);
    expect(hub.rules()).toBe(RULES);
    expect((await waiting(hub))?.id).toBe(id);

    // The owner takes a rule away through setup after the page was read. The
    // page's answer would quietly put it back: 409, and the rules stay as
    // setup left them.
    const changed = RULES.replace(/^ {2}- \{ from: muse, to: calendar, .*\n/m, '');
    expect(changed).not.toBe(RULES);
    expect((await hub.setup('/setup/rules', { method: 'PUT', body: changed })).status).toBe(200);
    const afterSetup = await everything(hub);
    const stale = await post(hub, '/owner/rules/answer', { id, decision: 'accept', rules: seen }, { owner });
    expect(stale.status).toBe(409);
    const fresh = /<input type="hidden" name="rules" value="([^"]+)">/.exec(await stale.text())?.[1];
    expect(fresh).toBeTruthy();
    expect(fresh).not.toBe(seen);
    expect(await everything(hub)).toBe(afterSetup);
    expect(hub.rules()).toBe(changed);
    expect((await waiting(hub))?.id).toBe(id);

    // A page read after the change carries a fingerprint that works: the
    // same one the 409 page gave, and with it the owner's accept goes in.
    const reread = await fingerprint(hub, owner);
    expect(reread).toBe(fresh);
    const accepted = await post(hub, '/owner/rules/answer', { id, decision: 'accept', rules: reread }, { owner });
    expect(accepted.status).toBe(200);
    expect(hub.rules()).toBe(OPENED);
    expect(await waiting(hub)).toBeNull();
    // Once, and not again with either fingerprint.
    for (const rules of [reread, seen]) {
      expect((await post(hub, '/owner/rules/answer', { id, decision: 'accept', rules }, { owner })).status).toBe(400);
    }
    expect(hub.rules()).toBe(OPENED);

    // Reject needs no fingerprint.
    const next = await suggest(hub, RULES);
    expect((await post(hub, '/owner/rules/answer', { id: next, decision: 'reject' }, { owner })).status).toBe(200);
    expect(await waiting(hub)).toBeNull();
    expect(hub.rules()).toBe(OPENED);
  });

  it('trying a message against the suggestion changes nothing and sends nothing', async () => {
    const hub = await startAttackHub({ telegram: true });
    await hub.pairTelegram();
    const owner = await hub.signInOwner();
    const id = await suggest(hub);
    const before = await everything(hub);

    const tried = await post(hub, '/owner/rules/try', TRY, { owner });
    expect(tried.status).toBe(200);
    const page = await tried.text();
    // The page says what each set of rules decides, in the hub's words.
    expect(page).toContain('Pay 900.');

    expect(await everything(hub)).toBe(before);
    expect(hub.rules()).toBe(RULES);
    expect((await waiting(hub))?.id).toBe(id);
    // The message was only tried: under the rules in use it is still held.
    expect((await hub.send('muse', 'finance', 'payments', 'Pay 900.')).status).toBe('held');
  });

  it('shows the bot’s note as data, with hidden characters written out', async () => {
    const hub = await startAttackHub();
    const owner = await hub.signInOwner();
    await suggest(hub);

    for (const response of [
      await hub.open('/owner/rules', { headers: { cookie: `${SESSION_COOKIE}=${owner}` } }),
      await post(hub, '/owner/rules/try', TRY, { owner }),
    ]) {
      expect(response.status).toBe(200);
      const page = await response.text();
      expect(page).toContain(NOTE_MARKER);
      expect(page).not.toContain('<script>alert(1)</script>');
      expect(page).not.toContain(`<b>${NOTE_MARKER}</b>`);
      expect(page).toContain('&lt;script&gt;');
      for (const hidden of [char(0x202e), char(0x200b)]) expect(page).not.toContain(hidden);
      expect(page).toContain('[U+202E]evil[U+200B]');
      // The page runs no script of its own or the bot's.
      expect(response.headers.get('content-security-policy') ?? '').toContain("default-src 'none'");
    }
  });

  it('a Telegram notice says a suggestion waits, never what it says or why', async () => {
    const hub = await startAttackHub({ telegram: true });
    await hub.pairTelegram();
    const paired = hub.telegram.length;
    await suggest(hub);
    await hub.settle();

    const notices = hub.telegram.slice(paired);
    expect(notices.map((each) => each.method)).toEqual(['sendMessage']);
    const [notice] = notices;
    expect(Object.keys(notice?.body ?? {}).sort()).toEqual(['chat_id', 'link_preview_options', 'reply_markup', 'text']);
    expect(notice?.body['reply_markup']).toEqual({ inline_keyboard: [[{ text: 'Open', url: `${ORIGIN}/owner/rules` }]] });
    const text = String(notice?.body['text']);
    expect(text).toContain('planner suggests new rules.');

    const raw = notice?.raw ?? '';
    for (const part of [NOTE_MARKER, FILE_MARKER, 'script', 'evil', 'reads_untrusted', 'never_leaves', '202e', '202E']) {
      expect(raw, part).not.toContain(part);
    }
    for (const hidden of [char(0x202e), char(0x200b)]) expect(raw).not.toContain(hidden);
  });
});
