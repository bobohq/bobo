// The owner's answer to rules a bot suggested, on a page behind the passkey.
//
//   GET  /owner/rules         -> the suggestion, in the hub's sentences
//   POST /owner/rules/try     -> the same page, with what the rules now and
//                                the suggestion decide for one message.
//                                Changes nothing, sends nothing
//   POST /owner/rules/answer  -> puts the suggestion in use, or rejects it
//
// Only the owner, signed in, and only from a page of this hub, as a form.
// Nothing a bot sends reaches here: a bot keeps a suggestion with
// `propose_rules`, and only this answer, or the setup routes, puts it in use.

import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';

import { namesOf, type Decision, type Evaluation } from '../policy';
import { sha256Hex, type Store } from '../store';
import { decide } from './decide';
import { PAGE_HEADERS } from './approval-page';
import { called } from './names';
import { isOwner, OWNER_PATH } from './owner';
import { changesOf, putBackProposal, readProposal, takeProposal } from './proposals';
import { replaceRulesInUse } from './registration';
import { parseRuleFile } from './rules';
import {
  noRulesPage,
  RULES_PAGE_PATH,
  rulesAnsweredPage,
  rulesFailedPage,
  rulesPage,
  type Tried,
} from './rules-page';

/** Larger than anything the page sends. */
const MAX_BODY_BYTES = 16 * 1024;
const MAX_TOPIC = 64;
const MAX_TEXT = 2000;

export interface OwnerRulesDeps {
  store: Store;
  now: () => Date;
  loadRules: () => unknown;
  evaluate: (rules: unknown, input: Evaluation) => Decision;
  /** The rule file in use, as written. The page's fingerprint is taken from it when there is one. */
  readRulesText?: () => string | undefined | Promise<string | undefined>;
  /** Writes the rule file. Without it, a suggestion can only be rejected here. */
  writeRules?: (text: string) => void | Promise<void>;
}

/**
 * The headers of these pages: those of the approval pages, except that the
 * page's own address is sent with a form to this hub, so the browser names
 * the page's origin and the hub can tell its own page from any other.
 */
const HEADERS: Record<string, string> = {
  ...PAGE_HEADERS,
  'referrer-policy': 'same-origin',
  'content-type': 'text/html; charset=utf-8',
};

const NAME = /^[a-z0-9_-]{1,64}$/;

export function ownerRulesRoutes(deps: OwnerRulesDeps): Hono {
  const { store } = deps;
  const app = new Hono();
  const html = (c: Context, body: string, status: 200 | 400 | 403 | 409 = 200) => c.body(body, status, HEADERS);

  const rulesNow = async (): Promise<unknown> => {
    try {
      return await deps.loadRules();
    } catch {
      return undefined;
    }
  };

  /** The rule file in use, as written. `undefined` if the hub does not give it. */
  const textNow = async (): Promise<string | undefined> => {
    try {
      return await deps.readRulesText?.();
    } catch {
      return undefined;
    }
  };

  /**
   * A fingerprint of the rules in use, put in the page's form. An answer
   * that carries another one was given to a page made before the rules
   * changed, and is refused: accepting it would quietly undo that change.
   */
  const fingerprint = async (rules: unknown, text: string | undefined): Promise<string> =>
    // The file as written, so a change to its comments counts too: accepting
    // replaces the whole file. The parsed rules where the text is not known.
    sha256Hex(text === undefined ? `parsed:${JSON.stringify(rules ?? null)}` : `text:${text}`);

  /** The page for the suggestion that waits, with what was tried, if anything. */
  const show = async (
    c: Context,
    tried?: (suggested: unknown, now: unknown) => Promise<Tried> | undefined,
    status: 200 | 409 = 200,
  ) => {
    const proposal = await readProposal(store, deps.now().getTime());
    if (proposal === undefined) return html(c, noRulesPage());
    const inUse = await rulesNow();
    const parsed = parseRuleFile(proposal.text);
    const changes = changesOf(proposal, inUse);
    const bots = new Set<string>();
    for (const file of [inUse, parsed.ok ? parsed.rules : undefined]) {
      const listed = (file as { bots?: unknown } | undefined)?.bots;
      if (typeof listed === 'object' && listed !== null) for (const id of Object.keys(listed)) bots.add(id);
    }
    const result = await tried?.(parsed.ok ? parsed.rules : undefined, inUse);
    return html(
      c,
      rulesPage({
        rulesInUse: await fingerprint(inUse, await textNow()),
        ...(status === 409 ? { changedSinceShown: true } : {}),
        proposal,
        changes:
          changes === undefined
            ? undefined
            : {
                added: changes.added.map((s) => s.text),
                removed: changes.removed.map((s) => s.text),
                widens: changes.widens,
                warnings: changes.warnings,
              },
        bots: [...bots].sort(),
        // The names in use, never those the suggestion brings.
        names: namesOf(inUse),
        canAccept: deps.writeRules !== undefined,
        ...(result === undefined ? {} : { tried: result }),
      }),
      status,
    );
  };

  /** The form, if the request is the owner's, from a page of this hub. */
  const form = async (c: Context): Promise<FormData | undefined> => {
    if (c.req.header('origin') !== new URL(c.req.url).origin) return undefined;
    if (!(c.req.header('content-type') ?? '').startsWith('application/x-www-form-urlencoded')) return undefined;
    if (!(await isOwner(store, c.req.raw, deps.now()))) return undefined;
    try {
      return await c.req.raw.clone().formData();
    } catch {
      return undefined;
    }
  };

  app.use(`${RULES_PAGE_PATH}/*`, bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => html(c, rulesFailedPage(), 400) }));

  app.get(RULES_PAGE_PATH, async (c) => {
    if (!(await isOwner(store, c.req.raw, deps.now()))) {
      return c.redirect(`${OWNER_PATH}/sign-in?next=${encodeURIComponent(RULES_PAGE_PATH)}`, 303);
    }
    return show(c);
  });

  app.post(`${RULES_PAGE_PATH}/try`, async (c) => {
    const fields = await form(c);
    if (fields === undefined) return html(c, rulesFailedPage(), 403);
    const from = fields.get('from');
    const to = fields.get('to');
    const topic = fields.get('topic');
    const text = fields.get('text') ?? '';
    if (typeof from !== 'string' || typeof to !== 'string' || typeof topic !== 'string' || typeof text !== 'string') {
      return html(c, rulesFailedPage(), 400);
    }
    if (!NAME.test(from) || !NAME.test(to) || topic.length === 0 || topic.length > MAX_TOPIC || text.length > MAX_TEXT) {
      return html(c, rulesFailedPage(), 400);
    }
    // The policy decides, under each set of rules, as the pipeline asks it:
    // an error is a block. Nothing is sent or kept.
    const input: Evaluation = { kind: 'message', from, to, topic, text };
    const ask = (rules: unknown) => decide({ loadRules: () => rules, evaluate: deps.evaluate }, input);
    return show(c, async (suggested, inUse) => ({
      from,
      to,
      topic,
      text,
      now: await ask(inUse),
      suggested: await ask(suggested),
    }));
  });

  app.post(`${RULES_PAGE_PATH}/answer`, async (c) => {
    const fields = await form(c);
    if (fields === undefined) return html(c, rulesFailedPage(), 403);
    const id = fields.get('id');
    const decision = fields.get('decision');
    if (typeof id !== 'string' || id.length === 0 || id.length > 128) return html(c, rulesFailedPage(), 400);
    if (decision !== 'accept' && decision !== 'reject') return html(c, rulesFailedPage(), 400);
    const { writeRules } = deps;
    if (decision === 'accept' && writeRules === undefined) return html(c, rulesFailedPage(), 400);
    // Accepting puts the whole suggested file in use: only if the rules are
    // still the ones the owner saw beside it.
    const seen = await textNow();
    if (decision === 'accept' && fields.get('rules') !== (await fingerprint(await rulesNow(), seen))) {
      if ((await readProposal(store, deps.now().getTime()))?.id !== id) return html(c, rulesFailedPage(), 400);
      return show(c, undefined, 409);
    }
    // Only the suggestion that waits, once.
    const proposal = await takeProposal(store, id, deps.now().getTime());
    if (proposal === undefined) return html(c, rulesFailedPage(), 400);
    const from = called(proposal.from, namesOf(await rulesNow()));
    if (decision === 'reject' || writeRules === undefined) return html(c, rulesAnsweredPage('reject', from));
    const parsed = parseRuleFile(proposal.text);
    if (!parsed.ok) return html(c, rulesFailedPage(), 400);
    const file = { read: () => deps.readRulesText?.(), writeRules };
    if ((await replaceRulesInUse(store, file, seen, proposal.text, parsed.rules, deps.now())) === undefined) {
      // Another file went in use in this very moment: the suggestion waits on, to be read against it.
      await putBackProposal(store, proposal, deps.now().getTime());
      return show(c, undefined, 409);
    }
    return html(c, rulesAnsweredPage('accept', from));
  });

  return app;
}
