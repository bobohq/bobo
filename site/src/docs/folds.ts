// Opens the closed part a link leads to. A product's snippet and a trouble are
// each a <details> whose anchor is its heading, in the summary: without script
// a link lands on the summary, and the reader opens it.

/** Opens every closed part around an anchor of this page, and brings the anchor back into view if that moved it. */
const reveal = (id: string): void => {
  const target = id === '' ? null : document.getElementById(id);
  if (target === null) return;
  let opened = false;
  for (let part = target.closest('details'); part !== null; part = part.parentElement?.closest('details') ?? null) {
    if (!part.open) {
      part.open = true;
      opened = true;
    }
  }
  if (opened) target.scrollIntoView({ behavior: 'instant' });
};

export const startFolds = (): void => {
  const named = (): void => {
    reveal(window.location.hash.slice(1));
  };
  named();
  window.addEventListener('hashchange', named);
  // A second click on the same link changes no address, and must open the part again.
  document.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[href^="#"]') : null;
    if (link !== null) reveal(link.getAttribute('href')?.slice(1) ?? '');
  });
};
