// The drawn parts of a docs page, written by the build where the page asks for
// one. A page says what a part is, and nothing about how it looks:
//
//   <div class="callout" data-kind="note">...</div>       an icon and a tint
//   <div class="callout" data-kind="warning">...</div>
//   <!-- signal:allow -->                                  a line with its signal, or ask, or block
//   <details class="other-way"> or <details class="topic"> a chevron in its summary
//
// The signals are the ones of the map (../playground/signal-icons.ts). Text
// beside each drawing says the same, so every drawing is hidden from a screen
// reader. The maps of the teams page are drawn by team-map.ts.

import { signalIconMarkup } from '../playground/signal-icons.ts';

export const CHEVRON =
  '<svg class="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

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

/** A page with its drawn parts in place. */
export const withParts = (html: string): string =>
  html
    .replace(/<div class="callout"(?: data-kind="([^"]*)")?>/g, (_open, kind: string | undefined) => callout(kind))
    .replace(/<!-- signal:([a-z]+) -->/g, (_marker, state: string) => signal(state))
    .replace(
      /(<details class="(?:other-way|topic)">\s*<summary>)([\s\S]*?)(<\/summary>)/g,
      (_summary, open: string, words: string, close: string) => `${open}${words}${CHEVRON}${close}`,
    );
