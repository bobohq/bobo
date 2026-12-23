// The frame every page of the hub shares, its one style sheet, and the small
// parts the pages are made of. Server-rendered. The look is the site's:
// every colour here is a token of site/src/styles/tokens.css, and
// test/hub-pages.test.ts compares the two, in light and in dark.
//
// A page is one column on a phone first. What a page is made of:
//
//   the bar       the mark. For the signed-in owner, also the ways between
//                 the owner's pages, and the way out
//   .main         the one main button of a page. Every other button is quiet
//   .answers      two answers of equal weight, where the owner decides
//   .note, .warn  what just happened, and what to take care with
//   .card, .bot   one thing in a list: a bot, a choice
//   .panel        the deep green surface: who writes to whom
//   .words        text a bot wrote, set apart from the hub's own
//   pre           a key, an address or a file, to copy
//   .hint         a quiet line under a label or a heading
//   .tick         a box to tick or a choice to pick, as tall as a finger needs
//   .sign         a stretch of line with its signal: allow, ask or block
//   .stamp        the same in a word: Passed, Held or Refused
//
// Green, amber and red, and a solid, a dashed and a barred line, mean allow,
// ask and block and nothing else, and always come with a word.
//
// Whatever a bot or an app wrote is escaped where it is placed in a page.

import { PRODUCT_NAME } from './brand';

/**
 * The one style sheet, placed in the page itself. The font is the system's:
 * a page of the hub loads nothing. Nothing depends on a pointer that hovers,
 * and a field's text is 16px, so a phone does not zoom in on it.
 */
export const PAGE_STYLE = `:root{color-scheme:light dark;
--paper:#EEF2EF;--surface:#FBFCFB;--ink:#0C2620;--muted:#51665F;--rule:#CBD6D0;
--panel:#0E3B31;--housing:#082A22;--panel-ink:#EAF3EE;--panel-muted:#A9C4B9;--track:#C7D9D1;
--go:#46E08A;--ask:#FFC94A;--stop:#FF7468;--go-ink:#0B7A43;--ask-ink:#8A5A00;--stop-ink:#B93127;
--accent:#00665E;--accent-wash:color-mix(in srgb,var(--accent) 9%,var(--paper));
--warn:#7D2F78;--warn-wash:color-mix(in srgb,var(--warn) 9%,var(--paper));
--code:#0A2F27;--code-rule:#1E5A4C;--code-ink:#EAF3EE;
--font-code:ui-monospace,"Cascadia Mono","SF Mono",Menlo,Consolas,"Liberation Mono",monospace;
--hit:44px}
@media (prefers-color-scheme: dark){:root{
--paper:#090F0D;--surface:#121917;--ink:#E7F0EB;--muted:#9FB6AC;--rule:#2B3A35;
--panel:#0F3E31;--housing:#06221C;
--go-ink:#46E08A;--ask-ink:#FFC94A;--stop-ink:#FF7468;
--accent:#8FE0D0;--accent-wash:color-mix(in srgb,var(--accent) 12%,var(--paper));
--warn:#E3A8DC;--warn-wash:color-mix(in srgb,var(--warn) 13%,var(--paper));
--code:#0A2B24;--code-rule:#1C5145}}

*,::before,::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{--col:33rem;margin:0;background:var(--paper);color:var(--ink);font:1.0625rem/1.5 system-ui,sans-serif;overflow-wrap:anywhere}
.owner{--col:70rem}
:where(h1,h2,h3,p,ul,ol,dl,dd,pre,form,fieldset){margin:0;padding:0}
h1,h2,h3{font-weight:800;letter-spacing:-.015em;text-wrap:balance}
h1{font-size:clamp(1.75rem,7vw,2.25rem);line-height:1.1}
h2{font-size:1.3125rem;line-height:1.2}
h3{font-size:1.125rem;line-height:1.3}
a{color:var(--accent);font-weight:600;text-underline-offset:4px}
ul{padding-left:1.25rem}
li+li{margin-top:.375rem}
fieldset{border:0;min-width:0}
:focus-visible{outline:3px solid var(--accent);outline-offset:3px;border-radius:4px}

main{max-width:calc(var(--col) + 2rem);margin:0 auto;padding:1.75rem 1rem 4rem}
main>*{max-width:44rem}
main>.hub{max-width:none}
:where(main,section,form,fieldset,details,.card)>*+*{margin-top:.875rem}
main>*+*{margin-top:1.25rem}
main>:is(h2,section),.hub>section+section{margin-top:2.25rem}
main>h2+*{margin-top:.75rem}

.top{border-bottom:1px solid var(--rule)}
.top>div{display:grid;grid-template-columns:1fr auto;align-items:center;column-gap:2rem;max-width:calc(var(--col) + 2rem);margin:0 auto;padding:0 1rem}
.brand{display:inline-flex;align-items:center;justify-self:start;gap:.625rem;min-height:3.25rem;color:var(--ink);font-size:1.25rem;font-weight:800;line-height:1;letter-spacing:-.01em;text-decoration:none}
.brand svg{width:34px;height:20px}
.brand-ring{fill:var(--paper)}
.top nav{display:flex;flex-wrap:wrap;justify-content:space-between;grid-row:2;grid-column:1/-1;gap:0 .375rem;max-width:28rem}
.top nav a{display:flex;align-items:center;min-height:var(--hit);padding-block:3px;color:var(--muted);font-size:.84375rem;text-decoration:none;white-space:nowrap}
.count{min-width:1.375rem;margin-left:.3125rem;padding:0 .375rem;border-radius:1rem;background:var(--accent);color:var(--paper);font-size:.8125rem;font-weight:700;line-height:1.375rem;text-align:center}
.top nav a[aria-current]{padding-bottom:0;border-bottom:3px solid var(--accent);color:var(--accent)}

button,.button{display:flex;align-items:center;justify-content:center;gap:.625rem;width:100%;min-height:3rem;padding:.5rem 1.25rem;border:1px solid var(--accent);border-radius:8px;background:none;color:var(--accent);font:inherit;font-weight:600;line-height:1.25;text-align:center;text-decoration:none;cursor:pointer}
button:disabled{opacity:.6;cursor:default}
.main{background:var(--accent);color:var(--paper)}
.top button{width:auto;min-height:var(--hit);padding:0;border:0;color:var(--muted);font-size:1rem;font-weight:400;text-decoration:underline;text-underline-offset:4px}
.answers{display:grid;gap:.875rem;margin-top:2rem}
.answers>*{margin:0}
.answers button{min-height:3.5rem;border:2px solid var(--ink);background:var(--surface);color:var(--ink);font-size:1.125rem;font-weight:700}
.allow button::before{content:"";width:.6875rem;height:1.125rem;margin-top:-.25rem;border:solid var(--go-ink);border-width:0 3px 3px 0;transform:rotate(45deg)}
.deny button::before{content:"";width:.9375rem;height:.9375rem;background:linear-gradient(45deg,transparent calc(50% - 1.5px),var(--stop-ink) 0 calc(50% + 1.5px),transparent 0),linear-gradient(-45deg,transparent calc(50% - 1.5px),var(--stop-ink) 0 calc(50% + 1.5px),transparent 0)}

label,legend{display:block;padding:0;font-weight:700}
.hint{color:var(--muted);font-size:.9375rem;line-height:1.45}
form>label{margin-top:1.125rem}
form>label+.hint{margin-top:.25rem}
form>:is(label,.hint)+:is(input,select,textarea){margin-top:.625rem}
input[type=text],input[type=password],input[type=url],textarea,select{display:block;width:100%;min-height:3rem;padding:.5rem .75rem;border:1px solid var(--muted);border-radius:8px;background:var(--surface);color:var(--ink);font:1rem/1.4 system-ui,sans-serif}
textarea.code{font-family:var(--font-code);white-space:pre;overflow-x:auto;overflow-wrap:normal}
.tick{position:relative;min-height:3rem;padding:.6875rem 1rem .6875rem 3rem;border:1px solid var(--rule);border-radius:8px;background:var(--surface);font-weight:400;cursor:pointer}
.tick input{position:absolute;left:.9375rem;top:.875rem;width:1.25rem;height:1.25rem;margin:0;accent-color:var(--accent)}
.tick:has(:checked){border-color:var(--accent);background:var(--accent-wash)}

.note,.warn{--tone:var(--accent);position:relative;padding:.8125rem 1rem .8125rem 3.125rem;border-radius:12px;background:var(--accent-wash)}
.warn{--tone:var(--warn);background:var(--warn-wash)}
.note::before,.warn::before{content:"i";position:absolute;left:.9375rem;top:.875rem;width:1.375rem;height:1.375rem;border:2px solid var(--tone);border-radius:50%;color:var(--tone);font-size:.875rem;font-weight:800;line-height:1.125rem;text-align:center}
.warn::before{content:"!"}
:is(.note,.warn)>p+p{margin-top:.25rem}
input[type=hidden]+*{margin-top:0}

pre{padding:.875rem 1rem;border:1px solid var(--code-rule);border-radius:12px;background:var(--code);color:var(--code-ink);font:.875rem/1.6 var(--font-code);white-space:pre-wrap;overflow-wrap:anywhere;-webkit-user-select:all;user-select:all}
.words{border:1px solid var(--rule);border-left:5px solid var(--muted);border-radius:4px 12px 12px 4px;background:var(--surface)}
.words pre{padding:1rem;border:0;background:none;color:inherit;font:inherit;unicode-bidi:plaintext;-webkit-user-select:text;user-select:text}
code{padding:.125rem .3125rem;border-radius:5px;background:var(--accent-wash);font:.9em var(--font-code)}

.card{padding:1.125rem;border:1px solid var(--rule);border-radius:12px;background:var(--surface)}
.facts{display:grid;gap:.625rem}
.facts>*{margin:0}
.facts>div{display:grid;grid-template-columns:6.5rem minmax(0,1fr);gap:0 1rem}
.facts dt{color:var(--muted)}
.panel{padding:1.25rem 1.125rem;border-radius:12px;background-color:var(--panel);background-image:radial-gradient(circle,color-mix(in srgb,var(--panel-ink) 8%,transparent) 1px,transparent 1.6px);background-size:22px 22px;color:var(--panel-ink)}
.panel dt{color:var(--panel-muted)}
.panel .facts{margin-top:1.125rem;padding-top:1.125rem;border-top:1px solid color-mix(in srgb,var(--panel-ink) 18%,transparent)}
.route{position:relative;padding-left:3.25rem}
.route dl{display:grid;gap:1.75rem}
.route dd{font-size:1.25rem;font-weight:700;line-height:1.25}
.route dl>div{position:relative}
.route dl>div::before{content:"";position:absolute;left:-2.375rem;width:.25rem;background:repeating-linear-gradient(var(--track) 0 .5rem,transparent .5rem 1rem)}
.route dl>:first-child::before{top:50%;bottom:-.875rem}
.route dl>:last-child::before{top:-.875rem;bottom:50%}
.route dl>div::after{content:"";position:absolute;left:-2.8125rem;top:calc(50% - .5625rem);width:1.125rem;height:1.125rem;border:4px solid var(--panel-ink);border-radius:50%;background:var(--panel)}
.route .signal{position:absolute;left:0;top:calc(50% - 1rem)}

.signal{display:block;flex:none;width:2rem;height:2rem;padding:.4375rem;border:2px solid var(--sig);border-radius:50%;background:var(--housing);color:var(--sig)}
[data-state=allow]{--sig:var(--go);--sig-ink:var(--go-ink)}
[data-state=ask]{--sig:var(--ask);--sig-ink:var(--ask-ink)}
[data-state=block]{--sig:var(--stop);--sig-ink:var(--stop-ink)}
.sign{display:flex;align-items:center;justify-content:center;position:relative;isolation:isolate;width:4.5rem;height:2rem}
.sign::before{content:"";position:absolute;z-index:-1;inset:calc(50% - 1.5px) 0 auto;height:3px;border-radius:2px;background:var(--muted)}
.sign[data-state=ask]::before{background:repeating-linear-gradient(to right,var(--muted) 0 6px,transparent 6px 11px)}
.sign[data-state=block]::before{opacity:.4}
.sign[data-state=block]::after{content:"";position:absolute;right:.375rem;width:5px;height:1.25rem;border-radius:3px;background:var(--stop-ink)}
.sign:empty::before{background:var(--rule)}
.sign:empty::after{content:"";width:1.125rem;height:1.125rem;border:4px solid var(--accent);border-radius:50%;background:var(--paper)}
.stamp{display:inline-block;padding:.0625rem .5rem;border:2px solid;border-radius:5px;color:var(--sig-ink);font-size:.8125rem;font-weight:800;line-height:1.4;transform:rotate(-3deg)}

details{border-top:1px solid var(--rule)}
summary{display:flex;align-items:center;justify-content:space-between;gap:.75rem;min-height:var(--hit);color:var(--accent);font-weight:600;list-style:none;cursor:pointer}
summary::-webkit-details-marker{display:none}
summary::after{content:"";flex:none;width:.6875rem;height:.6875rem;margin:-.25rem .25rem 0;border:solid;border-width:0 2px 2px 0;transform:rotate(45deg)}
[open]>summary::after{margin-top:.25rem;transform:rotate(225deg)}
details>summary+*{margin-top:.25rem}
details>:last-child:not(summary){margin-bottom:.75rem}

:is(.ways,.tried){display:grid;gap:.875rem;padding:0;list-style:none}
.ways li{margin:0}
.tried dt{font-weight:700}
.bot>details{margin-top:0}
.bot>p{display:flex;align-items:center;gap:.5rem;margin-top:.25rem}
.bot>p::before{content:"";width:.75rem;height:.75rem;border:3px solid var(--accent);border-radius:50%}
.bot[data-connected=yes]>p::before{background:var(--accent)}
.bot>:is(p,form)+details{margin-top:1rem}
.bot>:last-child:is(details){margin-bottom:-1.125rem}

.log{padding:0;border-top:1px solid var(--rule);list-style:none}
.log>li{display:grid;grid-template-columns:4.5rem minmax(0,1fr);gap:0 1rem;margin:0;padding:1.125rem 0;border-bottom:1px solid var(--rule)}
.log>li>div:last-child{display:contents}
.log>li>div>:not(svg){grid-column:1/-1;margin-top:.375rem}
.log .at{grid-column:2;margin-top:0}
.log ul{padding:0;color:var(--muted);font-size:.9375rem;list-style:none}
.waits{padding:0;border-top:1px solid var(--rule);list-style:none}
.waits>li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:0 1rem;align-items:center;margin:0;padding:.875rem 0;border-bottom:1px solid var(--rule)}
.waits p+p{margin-top:.125rem}
.waits .hint>*{display:inline-block}
.waits strong{color:var(--ink)}
.waits button{width:auto;min-width:0}
.stops>*+*{margin-top:0}
.stops:is(:target,:has(:target)){min-height:24rem}
.jump{display:inline-flex;align-items:center;min-height:var(--hit)}
.at{display:flex;flex-wrap:wrap;align-items:center;gap:.25rem .5rem;min-height:2rem;color:var(--muted);font-size:.9375rem;line-height:1.3}

@media (max-width:22rem){
.top nav{display:grid;grid-template-columns:repeat(auto-fit,minmax(8rem,1fr));justify-items:start}
.top nav a{font-size:1rem}
}
@media (min-width:44rem){
main{padding-top:2.5rem}
.top>div{grid-template-columns:auto 1fr auto}
.top nav{justify-content:start;grid-row:1;grid-column:2;gap:0 1.5rem;max-width:none}
.top nav a{min-height:3.5rem;font-size:1rem}
button,.button{width:fit-content;min-width:13rem}
.top button{min-width:0}
.log>li>div:last-child{display:block}
.answers{grid-template-columns:1fr 1fr}
.answers button{width:100%}
.panel{padding:1.5rem}
}
@media (min-width:64rem){
.hub{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);grid-template-rows:auto auto 1fr;gap:2.5rem 3rem;align-items:start}
.hub>section+section{margin-top:0}
.hub>*{grid-column:1}
.hub>.file{grid-column:2;grid-row:1/span 3}
.hub>.file:first-child{grid-column:1}
.hub>.file:first-child~*{grid-column:2}
}
`;

/**
 * SHA-256 of `PAGE_STYLE`, in base64. The content policy lets this one style
 * sheet through by its hash and no other, so a change to the style sheet needs
 * the new hash here: `test/hub-approvals.test.ts` works it out and compares.
 */
export const PAGE_STYLE_HASH = 'ERMvTyjswu21XzuoZbZxtW41jO56Ta8lv4RtuL14xLc=';

/**
 * Sent with every page that has no script. No script, image or frame can
 * load, and no style but the page's own sheet. A form can post only to the
 * hub itself, the page cannot be framed, nothing is cached and no address is
 * passed on to another site.
 */
export const PAGE_HEADERS: Record<string, string> = {
  'cache-control': 'no-store',
  'content-security-policy': `default-src 'none'; style-src 'sha256-${PAGE_STYLE_HASH}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'x-robots-tag': 'noindex',
};

/**
 * The same, for a page with a form that the hub takes only from itself. Not
 * `no-referrer`: with it, a browser sends `Origin: null` with a form, and the
 * hub could not tell its own page from any other. Another site still gets
 * nothing. Every page with the owner's bar has such a form: the way out.
 */
export const FORM_PAGE_HEADERS: Record<string, string> = {
  ...PAGE_HEADERS,
  'referrer-policy': 'same-origin',
  'content-type': 'text/html; charset=utf-8',
};

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Makes any text safe to place in HTML, between tags or inside a quoted attribute. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => ENTITIES[character] ?? '');
}

/**
 * Control characters other than tab and line breaks, characters that take no
 * room or are blank, and the ones that turn the direction of the text around.
 * The joiners that scripts and emoji need (U+200C, U+200D) are left alone.
 */
const HIDDEN: readonly (readonly [number, number])[] = [
  [0x00, 0x08], // control characters, but not tab (09) or the line breaks (0A, 0D)
  [0x0b, 0x0c],
  [0x0e, 0x1f],
  [0x7f, 0x9f],
  [0xad, 0xad], // soft hyphen
  [0x34f, 0x34f], // combining grapheme joiner
  [0x61c, 0x61c], // Arabic letter mark
  [0x115f, 0x1160], // Hangul fillers, which show as nothing
  [0x180e, 0x180e],
  [0x200b, 0x200b], // zero width space
  [0x200e, 0x200f], // left-to-right and right-to-left marks
  [0x2028, 0x202e], // line and paragraph separators, embeddings and overrides
  [0x2060, 0x2069], // word joiner, invisible operators, isolates
  [0x2800, 0x2800], // the empty braille pattern
  [0x3164, 0x3164], // Hangul filler
  [0xd800, 0xdfff], // half of a surrogate pair
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0], // Hangul filler, half width
  [0xfff9, 0xfffb],
  [0xe0000, 0xe01ef], // tag characters, and variation selectors no phone needs
];

const isHidden = (codePoint: number): boolean =>
  HIDDEN.some(([first, last]) => codePoint >= first && codePoint <= last);

/** Picks how the character before it is drawn, as in many emoji. One is ordinary; a row of them can hide a message. */
const isSelector = (codePoint: number): boolean => codePoint >= 0xfe00 && codePoint <= 0xfe0f;

/** The text with every hidden character written out as `[U+202E]`, and whether there was one. */
export function showHidden(text: string): { text: string; found: boolean } {
  let found = false;
  let shown = '';
  // Whether a selector here would have a character to act on.
  let drawn = false;
  // By code point, so a whole emoji stays whole and half of one is caught.
  for (const character of text) {
    const codePoint = character.codePointAt(0) ?? 0;
    const selector = isSelector(codePoint);
    const hidden: boolean = isHidden(codePoint) || (selector && !drawn);
    drawn = !hidden && !selector;
    if (hidden) {
      found = true;
      shown += `[U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}]`;
    } else {
      shown += character;
    }
  }
  return { text: shown, found };
}

const HIDDEN_SHOWN = '<p class="hint">Characters that cannot be seen are shown by their code, such as [U+202E].</p>\n';

/** Text a bot wrote, in a box of its own: escaped, with every hidden character written out. */
export function botWords(text: string): string {
  const shown = showHidden(text);
  return `<div class="words">
<pre>${escapeHtml(shown.text)}</pre>
</div>
${shown.found ? HIDDEN_SHOWN : ''}`;
}

/** A whole rule file, folded under its name. Escaped, with every hidden character written out. */
export function foldedFile(name: string, text: string, open = false): string {
  const shown = showHidden(text);
  return `<details${open ? ' open' : ''}>
<summary>${escapeHtml(name)}</summary>
<pre>${escapeHtml(shown.text)}</pre>
${shown.found ? HIDDEN_SHOWN : ''}</details>`;
}

/**
 * A link to a step of Getting started, in the docs. It loads nothing. Never
 * on a page where the owner decides about a message or an app.
 */
export const gettingStarted = (anchor: string, words: string): string =>
  `<a href="https://bobo.fyi/docs/getting-started/#${anchor}">${words}</a>`;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `2026-12-01T10:00:00.000Z` as `1 Dec 2026, 10:00 UTC`. What is not written like that is shown as it is. */
export function when(iso: string): string {
  const at = new Date(iso);
  if (!/^\d{4}-\d\d-\d\dT/.test(iso) || Number.isNaN(at.getTime())) return escapeHtml(showHidden(iso).text);
  const exact = at.toISOString();
  return `<time datetime="${exact}">${String(at.getUTCDate())} ${MONTHS[at.getUTCMonth()] ?? ''} ${String(at.getUTCFullYear())}, ${exact.slice(11, 16)} UTC</time>`;
}

/**
 * The same, with how long that still is: no owner should have to work UTC out
 * to know. Rounded down, so a page never promises more time than there is.
 */
export const whenLeft = (iso: string, now: Date): string =>
  `${when(iso)}, ${lasting(Date.parse(iso) - now.getTime())} from now`;

/** A stretch of time in words, such as `40 minutes`. Rounded down. */
export function lasting(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (!(minutes >= 1)) return 'less than a minute';
  const [count, unit] =
    minutes < 60
      ? [minutes, 'minute']
      : minutes < 48 * 60
        ? [Math.floor(minutes / 60), 'hour']
        : [Math.floor(minutes / (24 * 60)), 'day'];
  return `${String(count)} ${unit}${count === 1 ? '' : 's'}`;
}

export type Outcome = 'allow' | 'ask' | 'block';

/** The three faces of a signal, the ones of the site's map: a check, a question mark and a cross. */
const SIGNALS: Record<Outcome, string> = {
  allow: '<path d="M3 8.5l3.2 3.2L13 4.8"/>',
  ask: '<path d="M5.2 5.6a2.8 2.8 0 115 1.7c-.7.9-2.2 1.2-2.2 2.9"/><circle cx="8" cy="13.2" r="1.3" fill="currentColor" stroke="none"/>',
  block: '<path d="M4 4l8 8M12 4l-8 8"/>',
};

/** A signal by itself. Decoration: the words beside it say the same. */
export const signal = (outcome: Outcome): string =>
  `<svg class="signal" data-state="${outcome}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SIGNALS[outcome]}</svg>`;

/** A signal on its line: solid, dashed or barred. */
export const sign = (outcome: Outcome): string => `<div class="sign" data-state="${outcome}">${signal(outcome)}</div>`;

/** The mark: two bots and the hub between them. */
const MARK =
  '<svg viewBox="0 0 34 20" aria-hidden="true"><line x1="5" y1="10" x2="29" y2="10" stroke="currentColor" stroke-width="2.5"/><circle cx="5" cy="10" r="4" fill="currentColor"/><circle cx="29" cy="10" r="4" fill="currentColor"/><circle class="brand-ring" cx="17" cy="10" r="6.5" stroke="currentColor" stroke-width="2.5"/></svg>';

/** The owner's pages, as the bar names them. */
const WAYS = [
  { path: '/owner', name: 'Waiting' },
  { path: '/owner/setup', name: 'Your hub' },
  { path: '/owner/log', name: 'What happened' },
  { path: '/owner/rules', name: 'Suggestions' },
] as const;

/** A page of the signed-in owner: one the bar leads to. */
type OwnerPath = (typeof WAYS)[number]['path'];

const ownerBar = (at: OwnerPath): string => `<header class="top"><div>
<a class="brand" href="/owner">${MARK}${PRODUCT_NAME}</a>
<nav aria-label="Your pages">
${WAYS.map(({ path, name }) => `<a href="${path}"${path === at ? ' aria-current="page"' : ''}>${name}</a>`).join('\n')}
</nav>
<form method="post" action="/owner/sign-out"><button type="submit">Sign out</button></form>
</div></header>`;

/** The owner's page with how many messages wait, in the bar. The bar comes before anything else on a page. */
export const withWaitingCount = (html: string, waiting: number): string =>
  html.replace('>Waiting</a>', () => `>Waiting <span class="count">${waiting > 99 ? '99+' : String(waiting)}</span></a>`);

/** The mark alone, and no link: whoever sees the page may not be the owner. */
const plainBar = `<header class="top"><div>
<span class="brand">${MARK}${PRODUCT_NAME}</span>
</div></header>`;

/**
 * One page. `title` is text; `body` is markup, with everything in it that
 * came from outside escaped already. `owner` is for a page that only the
 * signed-in owner gets: it says which page this is, and brings the bar with
 * the ways and the way out. Serve such a page with a referrer policy of
 * `same-origin`, or the way out does not work.
 */
export const page = (
  title: string,
  body: string,
  options: { owner?: OwnerPath; script?: string } = {},
): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>${PAGE_STYLE}</style>
</head>
<body${options.owner === undefined ? '' : ' class="owner"'}>
${options.owner === undefined ? plainBar : ownerBar(options.owner)}
<main>
${body}
</main>
${options.script === undefined ? '' : `<script>${options.script}</script>\n`}</body>
</html>
`;
