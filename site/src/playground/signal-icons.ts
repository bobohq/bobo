// The three faces of a signal: a check, a question mark and a cross.
//
// The map draws them in the browser (map.ts), and the build writes the same
// ones into the docs pages (../docs/parts.ts, ../docs/team-map.ts). It imports
// nothing, so Node can load it with the site's config as it is.

export interface SignalIcon {
  /** The decision it stands for, as a rule file writes it. */
  state: 'allow' | 'ask' | 'block';
  /** Drawn as strokes in a box of 16 by 16. */
  paths: readonly string[];
  dot?: true;
}

export const SIGNAL_ICONS: readonly SignalIcon[] = [
  { state: 'allow', paths: ['M3 8.5l3.2 3.2L13 4.8'] },
  { state: 'ask', paths: ['M5.2 5.6a2.8 2.8 0 115 1.7c-.7.9-2.2 1.2-2.2 2.9'], dot: true },
  { state: 'block', paths: ['M4 4l8 8M12 4l-8 8'] },
];

/** What is inside an icon, as markup. The colour is the text's. */
export const signalIconMarkup = (state: string): string => {
  const icon = SIGNAL_ICONS.find((each) => each.state === state);
  if (icon === undefined) throw new Error(`there is no signal for "${state}": a decision is allow, ask or block`);
  const strokes = icon.paths.map(
    (d) => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`,
  );
  return strokes.join('') + (icon.dot === true ? '<circle cx="8" cy="13.2" r="1.3" fill="currentColor"/>' : '');
};
