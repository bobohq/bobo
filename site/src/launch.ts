// Whether bobo is open to the public yet, and what the buttons that depend
// on it do. This is the one place that decides it.
//
// Before launch the repository is private and there is nothing to deploy, so
// "GitHub", "Deploy yours", "Read the code" and "Read the threat model" must
// not be links: they would lead nowhere. Each is a button that says when it
// opens. At launch they become links to the real pages.
//
// To launch: set LAUNCH_STATE to 'launched', check each address in
// LAUNCH_LINKS by opening it signed out, and run `npm run check`.
// test/site-launch.test.js holds both states to their word. It also fails
// while a launched page still says in its prose that bobo is not released,
// and names the pages, so those sentences are rewritten in the same change.
//
// The build puts these in where a page has a marker (see vite.config.ts):
//
//   <!-- launch:github -->  <!-- launch:hero -->  <!-- launch:foot -->  <!-- launch:status -->
//
// vite.config.ts imports this file, so it imports nothing itself. No script
// in a page imports it either: the addresses below reach a page only as
// links, and only once the state is 'launched'.

export type LaunchState = 'pre-launch' | 'launched';

export const LAUNCH_STATE: LaunchState = 'launched';

/** Where the site is served. Canonical addresses, the sitemap and the social card use it. */
export const SITE_ORIGIN = 'https://bobo.fyi';

/** What a button that is not open yet says, on the page and when it is clicked. */
export const OPENS = 'Opens on 12 January 2027';

/** Where the links out lead once bobo is open. Not on any page before that. */
export const LAUNCH_LINKS = {
  github: 'https://github.com/bobohq/bobo',
  code: 'https://github.com/bobohq/bobo',
  threatModel: 'https://github.com/bobohq/bobo/blob/main/SECURITY.md',
} as const;

/** Where "Deploy yours" leads once bobo is open: the owner's steps on this site, phone first. */
export const DEPLOY_PATH = '/docs/getting-started/#cloudflare';

const SLOTS = ['github', 'hero', 'foot', 'status'] as const;
type Slot = (typeof SLOTS)[number];

/** A button that is not open yet. Clicking it says so (see startPreviewButtons). */
const closed = (label: string, classes = ''): string =>
  `<button type="button"${classes === '' ? '' : ` class="${classes}"`} data-preview="${OPENS}. bobo is not released yet.">${label}</button>`;

/** The one button that stays on the site: the steps to put a hub on Cloudflare. */
const deploy = `<a class="btn primary" href="${DEPLOY_PATH}">Deploy yours</a>`;

/** A link that leaves the site. Only the launched state has any. */
const open = (label: string, href: string, classes = ''): string =>
  `<a${classes === '' ? '' : ` class="${classes}"`} href="${href}" rel="noopener">${label}</a>`;

// The GitHub item in the top bar steps aside on the narrowest phones (hide-xs in page.css), where
// Getting started and Cookbook fill the bar. "Read the code" stands under the headline after the launch.
const MARKUP: Record<LaunchState, Record<Slot, string>> = {
  'pre-launch': {
    github: closed('GitHub', 'hide-xs'),
    hero: `${closed('Deploy yours', 'btn primary')}\n        <span class="opens">${OPENS}</span>`,
    foot: `${closed('Deploy yours', 'btn primary')}\n    <span class="opens">${OPENS}</span>`,
    status: `bobo is not released yet. ${OPENS.replace('Opens', 'It opens')}.`,
  },
  launched: {
    github: open('GitHub', LAUNCH_LINKS.github, 'hide-xs'),
    hero: `${deploy}\n        ${open('Read the code', LAUNCH_LINKS.code, 'textlink')}`,
    foot: `${deploy}\n    ${open('Read the threat model', LAUNCH_LINKS.threatModel, 'textlink')}`,
    status: 'bobo is in beta, and the code is on GitHub.',
  },
};

const MARKER = /<!-- launch:([a-z-]+) -->/g;

/** A page with every launch marker filled in for a state. A marker it does not know is an error. */
export const withLaunch = (html: string, state: LaunchState = LAUNCH_STATE): string =>
  html.replace(MARKER, (_marker, slot: string) => {
    if (!(SLOTS as readonly string[]).includes(slot)) throw new Error(`no launch slot named "${slot}"`);
    return MARKUP[state][slot as Slot];
  });
