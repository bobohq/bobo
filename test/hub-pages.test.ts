// The frame every page of the hub shares (src/hub/page.ts). What must hold:
// its look is the site's design system and cannot drift from it, the owner's
// bar leads where the pages are and only on the owner's pages, and the way
// out in it works in a browser.

import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createHub, newEnrollLink, SESSION_COOKIE } from '../src/hub/index';
import { failedAnswerPage, refusedLinkPage } from '../src/hub/approval-page';
import { connectFailedPage } from '../src/hub/connect-page';
import { OWNER_PATH } from '../src/hub/owner';
import { LOG_PAGE_PATH } from '../src/hub/owner-log';
import { enrollPage, signInPage } from '../src/hub/owner-page';
import { SETUP_PAGE_PATH } from '../src/hub/owner-setup';
import { page, PAGE_STYLE, signal, when, whenLeft } from '../src/hub/page';
import { RULES_PAGE_PATH, rulesFailedPage } from '../src/hub/rules-page';
import { MemoryStore } from '../src/store/index';
import { SIGNAL_ICONS } from '../site/src/playground/signal-icons';
import { softPasskey } from './helpers/passkey';

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

/** The custom properties of one block of CSS. Spaces do not count. */
const tokensOf = (block: string): Map<string, string> =>
  new Map(
    [...block.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/--([a-z-]+):([^;}]+)/g)].map((match) => [
      match[1] ?? '',
      (match[2] ?? '').replace(/\s+/g, ''),
    ]),
  );

/** Every token with its value in light and in dark, where dark changes only some. */
function schemes(css: string, light: RegExp, dark: RegExp): { light: Map<string, string>; dark: Map<string, string> } {
  const base = tokensOf(light.exec(css)?.[1] ?? '');
  return { light: base, dark: new Map([...base, ...tokensOf(dark.exec(css)?.[1] ?? '')]) };
}

const DARK = '@media \\(prefers-color-scheme: dark\\)\\{\\s*';
const site = schemes(
  read('site/src/styles/tokens.css'),
  /\n:root\{([\s\S]*?)\n\}/,
  new RegExp(`${DARK}:root:not\\(\\[data-theme="light"\\]\\)\\{([\\s\\S]*?)\\}`),
);
const hub = schemes(PAGE_STYLE, /^:root\{([\s\S]*?)\}/, new RegExp(`${DARK}:root\\{([\\s\\S]*?)\\}`));

describe('the look of the hub’s pages', () => {
  it('has the values of the site’s design system, in light and in dark', () => {
    expect(hub.light.size).toBeGreaterThan(20);
    for (const scheme of ['light', 'dark'] as const) {
      for (const [name, value] of hub[scheme]) {
        expect(`${scheme} --${name}: ${value}`).toBe(`${scheme} --${name}: ${site[scheme].get(name) ?? 'not a token'}`);
      }
    }
  });

  it('names a colour nowhere else, and defines no token it does not use', () => {
    const rules = PAGE_STYLE.replace(/^:root\{[\s\S]*?\}/, '').replace(new RegExp(`${DARK}:root\\{[\\s\\S]*?\\}\\}`), '');
    expect(rules).not.toMatch(/#[0-9a-f]{3}|rgba?\(|hsla?\(|:\s*(white|black|red|green)\b/i);
    for (const name of hub.light.keys()) expect(PAGE_STYLE, name).toContain(`var(--${name})`);
    // And the other way: what a rule asks for is a token, or set in the rules themselves.
    for (const [, name] of rules.matchAll(/var\(--([a-z-]+)\)/g)) {
      expect(hub.light.has(name ?? '') || rules.includes(`--${name ?? ''}:`), name).toBe(true);
    }
  });

  it('loads nothing', () => {
    expect(PAGE_STYLE).not.toMatch(/url\(|@import|@font-face/i);
  });

  it('draws the site’s signals and the site’s mark', () => {
    for (const { state, paths, dot } of SIGNAL_ICONS) {
      const drawn = signal(state);
      expect([...drawn.matchAll(/<path d="([^"]+)"/g)].map((match) => match[1])).toEqual([...paths]);
      expect(drawn.includes('<circle')).toBe(dot === true);
    }
    const mark = /const BRAND_MARK =\s*'([^']+)'/.exec(read('site/src/docs/chrome.ts'))?.[1];
    expect(mark).toMatch(/^<svg /);
    expect(page('t', '')).toContain(mark);
  });
});

describe('the bar', () => {
  const PATHS = [SETUP_PAGE_PATH, LOG_PAGE_PATH, RULES_PAGE_PATH] as const;

  it('leads the owner to the three pages, and marks the one that is open', () => {
    for (const path of PATHS) {
      const nav = /<nav[\s\S]*?<\/nav>/.exec(page('t', '', { owner: path }))?.[0] ?? '';
      expect([...nav.matchAll(/href="([^"]+)"/g)].map((match) => match[1])).toEqual([...PATHS]);
      expect([...nav.matchAll(/href="([^"]+)" aria-current="page"/g)].map((match) => match[1])).toEqual([path]);
    }
    const home = page('t', '', { owner: OWNER_PATH });
    expect(home).toContain(`<a class="brand" href="${OWNER_PATH}">`);
    expect(home).not.toContain('aria-current="page"');
    expect(home).toContain(`<form method="post" action="${OWNER_PATH}/sign-out">`);
  });

  it('is the mark alone on every page that someone else may see', () => {
    const now = new Date('2026-12-01T10:00:00.000Z');
    for (const html of [
      refusedLinkPage(),
      failedAnswerPage(),
      connectFailedPage(),
      rulesFailedPage(),
      signInPage({ options: '/o', submit: '/s' }, '/owner'),
      enrollPage({ options: '/o', submit: '/s' }, now.toISOString(), now),
    ]) {
      const bar = /<header[\s\S]*?<\/header>/.exec(html)?.[0] ?? '';
      expect(bar).toContain('bobo');
      expect(bar).not.toMatch(/<a\b|<form\b|<nav\b/);
    }
  });

  it('is served so that its way out works: the browser names the page’s origin with the form', async () => {
    const origin = 'http://hub.test';
    const store = new MemoryStore();
    const now = new Date('2026-12-01T10:00:00.000Z');
    const app = createHub({ store, now: () => now, loadRules: () => ({}) });
    const post = (path: string, body: unknown) =>
      app.fetch(
        new Request(origin + path, {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
    const passkey = await softPasskey('hub.test');
    const link = await newEnrollLink(store, now);
    const asked = (await (await post(`${link.path}/options`, {})).json()) as {
      options: { challenge: string; rp: { id?: string } };
    };
    const done = await post(link.path, { credential: await passkey.register(asked.options, origin) });
    const session = /__Host-bobo-owner=([^;]*)/.exec(done.headers.get('set-cookie') ?? '')?.[1] ?? '';
    for (const path of [OWNER_PATH, LOG_PAGE_PATH, RULES_PAGE_PATH]) {
      const response = await app.fetch(new Request(origin + path, { headers: { cookie: `${SESSION_COOKIE}=${session}` } }));
      expect(response.status, path).toBe(200);
      expect(await response.text(), path).toContain(`action="${OWNER_PATH}/sign-out"`);
      expect(response.headers.get('referrer-policy'), path).toBe('same-origin');
    }
  });
});

describe('a time on a page', () => {
  it('is one a person can read, says it is UTC, and how long is left', () => {
    const iso = '2026-12-01T09:05:00.000Z';
    expect(when(iso)).toBe(`<time datetime="${iso}">1 Dec 2026, 09:05 UTC</time>`);
    const left = (minutes: number) => whenLeft(iso, new Date(Date.parse(iso) - minutes * 60_000)).split('</time>, ')[1];
    expect([0, 1, 15, 60, 23 * 60 + 50, 7 * 24 * 60].map(left)).toEqual([
      '1 minute from now',
      '1 minute from now',
      '15 minutes from now',
      '1 hour from now',
      '24 hours from now',
      '7 days from now',
    ]);
  });

  it('is shown as it is, escaped, when it is no time', () => {
    expect(when('<b>soon</b>')).toBe('&lt;b&gt;soon&lt;/b&gt;');
  });
});
