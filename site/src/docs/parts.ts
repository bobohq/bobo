// The drawn parts of a docs page, written by the build where the page asks for
// one. A page says what a part is, and nothing about how it looks:
//
//   <div class="callout" data-kind="note">...</div>       an icon and a tint
//   <div class="callout" data-kind="warning">...</div>
//   <!-- signal:allow -->                                  a line with its signal, or ask, or block
//   <details class="other-way"> or <details class="topic"> a chevron in its summary
//   <table class="stack">                                  rows that stack on a phone
//   <a class="play" href="/steps/x.webp">                  the sign on the button that plays a clip (recordings.ts)
//
// The signals are the ones of the map (../playground/signal-icons.ts). Text
// beside each drawing says the same, so every drawing is hidden from a screen
// reader. The maps of the teams page are drawn by team-map.ts.

import { signalIconMarkup } from '../playground/signal-icons.ts';
import { escapeHtml, textOf } from './markup.ts';

export const CHEVRON =
  '<svg class="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/** Both signs of the button under a recording. The styles show the one for what a press does next. */
const PLAY =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path class="to-play" d="M4.5 2.8v10.4L13 8z"/><path class="to-stop" d="M4 4h8v8H4z"/></svg>';

const KIND_ICONS: Readonly<Record<string, string>> = {
  note: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5"/><path d="M12 7.4v.1"/>',
  warning: '<path d="M12 3.6 21.4 20H2.6z"/><path d="M12 10v4.4"/><path d="M12 17.2v.1"/>',
};

const callout = (kind: string | undefined): string => {
  const icon = KIND_ICONS[kind ?? ''];
  if (kind === undefined || icon === undefined) {
    throw new Error(`a callout must say what it is, as data-kind: ${Object.keys(KIND_ICONS).join(' or ')}`);
  }
  return `<div class="callout" data-kind="${kind}"><svg class="callout-icon" viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>`;
};

/** A stretch of line with its signal on it: solid, dashed or barred, as on the map. */
const signal = (state: string): string =>
  `<div class="sign" aria-hidden="true"><svg><line class="trk" data-state="${state}" x1="2" y1="50%" x2="100%" y2="50%"/>${
    state === 'block' ? '<line class="bar" data-state="block" x1="50%" y1="0" x2="50%" y2="100%"/>' : ''
  }</svg><span class="signal" data-state="${state}"><i><svg class="i-${state}" viewBox="0 0 16 16">${signalIconMarkup(state)}</svg></i></span></div>`;

/**
 * A table with too many columns for a phone. Each cell after the first gets its
 * column's heading as data-label, which the styles show where the rows stack.
 * The roles say what a browser forgets once a table is no longer laid out as one.
 */
const stacking = (table: string): string => {
  const headings = [...table.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)].map(([, heading = '']) => textOf(heading));
  return table
    .replace('<table class="stack">', '<table class="stack" role="table">')
    .replace(/<(thead|tbody)>/g, '<$1 role="rowgroup">')
    .replace(/<th\b/g, '<th role="columnheader"')
    .replace(/<tr>([\s\S]*?)<\/tr>/g, (_row, cells: string) => {
      let column = 0;
      const labelled = cells.replace(/<td>/g, () => {
        const heading = headings[column];
        column += 1;
        if (heading === undefined) throw new Error('a row of a stacking table has more cells than the table has headings');
        return column === 1 ? '<td role="cell">' : `<td role="cell" data-label="${escapeHtml(heading)}">`;
      });
      return `<tr role="row">${labelled}</tr>`;
    });
};

/** A page with its drawn parts in place. */
export const withParts = (html: string): string =>
  html
    .replace(/<div class="callout"(?: data-kind="([^"]*)")?>/g, (_open, kind: string | undefined) => callout(kind))
    .replace(/<table class="stack">[\s\S]*?<\/table>/g, stacking)
    .replace(/(<a class="play" href="[^"]+">)([^<]+)<\/a>/g, (_link, open: string, words: string) => `${open}${PLAY}<span>${words}</span></a>`)
    .replace(/<!-- signal:([a-z]+) -->/g, (_marker, state: string) => signal(state))
    .replace(
      /(<details class="(?:other-way|topic)">\s*<summary>)([\s\S]*?)(<\/summary>)/g,
      (_summary, open: string, words: string, close: string) => `${open}${words}${CHEVRON}${close}`,
    );
