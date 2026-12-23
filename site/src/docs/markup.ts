// Text and markup, for the parts of a page the build writes.
//
// vite.config.ts imports this file through chrome.ts, so it imports nothing:
// Node loads the config and what it imports as they are.

/** Text as markup. Everything on these pages is written by us, and is escaped all the same. */
export const escapeHtml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

const ENTITIES: Readonly<Record<string, string>> = { lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' };

/** The text a piece of markup shows. An entity it does not know stops the build, so no text changes quietly. */
export const textOf = (markup: string): string =>
  markup.replace(/<[^>]+>/g, '').replace(/&([^;\s&]+);/g, (entity, name: string) => {
    const character = ENTITIES[name];
    if (character === undefined) throw new Error(`the docs build does not know the entity ${entity}`);
    return character;
  });
