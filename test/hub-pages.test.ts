// The frame every page of the hub shares (src/hub/page.ts). What must hold:
// its look is the site's design system and cannot drift from it, the owner's
// bar leads where the pages are and only on the owner's pages, and the way
// out in it works in a browser.

import { readdirSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createHub, newEnrollLink, SESSION_COOKIE } from '../src/hub/index';
import { failedAnswerPage, refusedLinkPage } from '../src/hub/approval-page';
import { connectFailedPage, connectPage } from '../src/hub/connect-page';
import { firstRunPage, ownedPage } from '../src/hub/first-run';
import { OWNER_PATH } from '../src/hub/owner';
import { LOG_PAGE_PATH } from '../src/hub/owner-log';
import { deadLinkPage, enrollPage, signInPage } from '../src/hub/owner-page';
import { SETUP_PAGE_PATH, setupFailedPage } from '../src/hub/owner-setup';
import { page, PAGE_STYLE, signal, when, whenLeft } from '../src/hub/page';
import { RULES_PAGE_PATH, rulesFailedPage, rulesPage } from '../src/hub/rules-page';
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

/** The page where the owner connects an app. */
const connect = connectPage(
  { clientName: 'Claude', redirectHost: 'claude.ai', redirectUri: 'https://claude.ai/back', redirectIsLoopback: false },
  { action: '/authorize', handle: 'h' },
  [{ id: 'muse', hasKey: false, apps: 0 }],
  100,
);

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
    // Every word in a value that can hold a colour is one of these: none names a colour, and no function makes one.
    const words = new Set(
      'auto calc circle color-mix in inherit linear-gradient none radial-gradient repeating-linear-gradient right solid srgb to transparent underline'.split(' '),
    );
    const painted = [...rules.matchAll(/[;{]\s*(--[a-z-]+|[a-z-]*(?:color|background|border|outline|fill|stroke|shadow|decoration)[a-z-]*):([^;}]+)/g)];
    expect(painted.length).toBeGreaterThan(50);
    for (const [, property = '', value = ''] of painted) {
      expect(value, property).not.toContain('#');
      const used = value.replace(/var\(--[a-z-]+\)/g, '').replace(/[\d.]+[a-z%]*/g, '').match(/[a-z][a-z-]*/gi) ?? [];
      expect(used.filter((word) => !words.has(word)), `${property}:${value}`).toEqual([]);
    }
    for (const name of hub.light.keys()) expect(PAGE_STYLE, name).toContain(`var(--${name})`);
    // And the other way: what a rule asks for is a token, or set in the rules themselves.
    for (const [, name] of rules.matchAll(/var\(--([a-z-]+)\)/g)) {
      expect(hub.light.has(name ?? '') || rules.includes(`--${name ?? ''}:`), name).toBe(true);
    }
  });

  it('keeps the panel green on a browser that does not know color-mix()', () => {
    // A value with var() in it is dropped only when it is used, and takes the whole declaration with it.
    // So what a colour must not be lost with stands in a declaration of its own.
    expect(/\.panel\{([^}]*)\}/.exec(PAGE_STYLE)?.[1]).toContain(';background-color:var(--panel);');
    for (const [, property] of PAGE_STYLE.matchAll(/[;{\n]([a-z-]+):[^;{}]*color-mix\(/g)) {
      if (property?.startsWith('--') !== true) expect(['background-image', 'border-top']).toContain(property);
    }
  });

  it('gives no answer of the owner more weight than the other', () => {
    // The only thing the sheet says of one answer and not of both is the small sign before its word.
    const selectors = [...PAGE_STYLE.matchAll(/(?:^|[{}])\s*([^{}@]+)\{/g)].flatMap((match) => (match[1] ?? '').split(',')).map((each) => each.trim());
    const about = (part: RegExp) => [...new Set(selectors.filter((each) => part.test(each)))];
    expect(about(/\.allow|\.deny/)).toEqual(['.allow button::before', '.deny button::before']);
    expect(about(/\.answers/)).toEqual(['.answers', '.answers>*', '.answers button']);
    expect(about(/\[(value|name|formnovalidate|action)|button:(first|last|nth|only)/)).toEqual([]);
    const suggestion = rulesPage({
      proposal: { id: 'p', from: 'duet', at: '2026-12-01T10:00:00.000Z', expires_at: '2026-12-08T10:00:00.000Z', text: 'bots: {}' },
      at: new Date('2026-12-01T10:00:00.000Z'),
      changes: { added: [], removed: [], widens: false },
      bots: ['duet'],
      canAccept: true,
      rulesInUse: 'f',
    });
    for (const [html, answers] of [[connect, ['Connect', 'Refuse']], [suggestion, ['Put these rules in use', 'Reject']]] as const) {
      const part = html.slice(html.indexOf('<div class="answers">'));
      const buttons = [...part.matchAll(/<button([^>]*)>([^<]+)<\/button>/g)].slice(0, 2);
      expect(buttons.map((button) => button[2])).toEqual([...answers]);
      for (const button of buttons) expect(button[1]).not.toContain('class');
    }
  });

  it('hides nothing from the owner', () => {
    expect(PAGE_STYLE.match(/[^{}\n]*\{[^}]*(display:none|visibility:|font-size:0)[^}]*\}/g)).toEqual(['summary::-webkit-details-marker{display:none}']);
  });

  it('gives what a jump leads to at the end of a page room to open on the screen', () => {
    // A phone scrolls no further than the page goes, so a form that unfolds at its end would open below the edge.
    expect(PAGE_STYLE).toContain('.stops:is(:target,:has(:target)){min-height:24rem}');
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
  const PATHS = [OWNER_PATH, SETUP_PAGE_PATH, LOG_PAGE_PATH, RULES_PAGE_PATH] as const;

  it('leads the owner to the four pages, what waits first, and marks the one that is open', () => {
    for (const path of PATHS) {
      const nav = /<nav[\s\S]*?<\/nav>/.exec(page('t', '', { owner: path }))?.[0] ?? '';
      expect([...nav.matchAll(/href="([^"]+)"/g)].map((match) => match[1])).toEqual([...PATHS]);
      expect([...nav.matchAll(/href="([^"]+)" aria-current="page"/g)].map((match) => match[1])).toEqual([path]);
    }
    const home = page('t', '', { owner: OWNER_PATH });
    expect(home).toContain(`<a class="brand" href="${OWNER_PATH}">`);
    expect(home).toContain(`<form method="post" action="${OWNER_PATH}/sign-out">`);
  });

  it('is the mark alone on every page that someone else may see', () => {
    const now = new Date('2026-12-01T10:00:00.000Z');
    for (const html of [
      refusedLinkPage(),
      failedAnswerPage(),
      connect,
      connectFailedPage(),
      rulesFailedPage(),
      setupFailedPage(),
      firstRunPage(),
      ownedPage(),
      deadLinkPage(),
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

describe('the ways on', () => {
  it('lead to a step of Getting started that is there, by its number', () => {
    const docs = read('site/docs/getting-started/index.html');
    const sources = readdirSync(new URL('../src/hub', import.meta.url)).map((name) => read(`src/hub/${name}`));
    const links = sources.flatMap((source) => [...source.matchAll(/gettingStarted\('([^']+)', '[Ss]tep (\d) of Getting started'\)/g)]);
    expect(links.length).toBeGreaterThan(3);
    for (const [, anchor, step] of links) expect(docs).toContain(`<h3 id="${anchor ?? ''}"><span class="stop">${step ?? ''}<`);
    expect(firstRunPage()).toContain('<a href="https://bobo.fyi/docs/getting-started/#cloudflare-secrets">step 2 of Getting started</a>');
  });

  it('are none while an app waits for the owner’s answer, and lead from a used link to what waits and what happened', () => {
    expect(connect).not.toMatch(/<a\b/);
    expect(refusedLinkPage()).toContain(`<a class="button main" href="${OWNER_PATH}">`);
    expect(refusedLinkPage()).toContain(`href="${LOG_PAGE_PATH}"`);
  });
});

describe('a time on a page', () => {
  it('is one a person can read, says it is UTC, and how long is left', () => {
    const iso = '2026-12-01T09:05:00.000Z';
    expect(when(iso)).toBe(`<time datetime="${iso}">1 Dec 2026, 09:05 UTC</time>`);
    const left = (minutes: number) => whenLeft(iso, new Date(Date.parse(iso) - minutes * 60_000)).split('</time>, ')[1];
    // Never more than there is: a page that promises a minute too much costs the owner the answer.
    expect([-1, 0.9, 1, 14.9, 60, 91, 24 * 60, 6 * 24 * 60 + 1400, 7 * 24 * 60].map(left)).toEqual([
      'less than a minute from now',
      'less than a minute from now',
      '1 minute from now',
      '14 minutes from now',
      '1 hour from now',
      '1 hour from now',
      '24 hours from now',
      '6 days from now',
      '7 days from now',
    ]);
  });

  it('is shown as it is, escaped, when it is no time', () => {
    expect(when('<b>soon</b>')).toBe('&lt;b&gt;soon&lt;/b&gt;');
    expect(when('1')).toBe('1');
  });
});
