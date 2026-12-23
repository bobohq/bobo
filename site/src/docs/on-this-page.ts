// Marks the section being read in the "On this page" list beside the text.
//
// A heading counts as passed once it is above a line near the top of the
// window. The observer's box reaches from that line to far above the window, so
// a heading is inside it exactly when it is passed, however far a jump goes.
// The last heading passed is the section being read, with two exceptions, both
// for the section the address names. A jump to it leaves it where the page
// stops for a link, and it is marked even if the next heading is close behind.
// And at the foot of the page the last sections can no longer climb to the
// line: there it is the named one, if it is on the screen, or else the last.
//
// The folded list on a narrow screen closes when a section is picked from it.

import { all } from '../dom';

/** Where the line is, as a part of the window's height. It is a little below where a jump to a heading stops. */
const LINE = 0.18;
/** Taller than any page. */
const FAR_ABOVE = 1_000_000;

export const startOnThisPage = (): void => {
  for (const fold of document.querySelectorAll<HTMLDetailsElement>('details.docs-fold')) {
    fold.addEventListener('click', (event) => {
      if (event.target instanceof HTMLAnchorElement) fold.open = false;
    });
  }

  const list = document.querySelector('.docs-toc');
  const end = document.querySelector('.ways');
  if (!(list instanceof HTMLElement) || end === null) return;

  const sections = all('a', list).flatMap((link) => {
    const heading = document.getElementById(link.getAttribute('href')?.slice(1) ?? '');
    return heading === null ? [] : [{ link, heading }];
  });
  const passed = new Set<Element>();
  let atEnd = false;

  /** Whether a heading is where a jump to it leaves it: its scroll margin below the top of the window. */
  const justReached = (heading: HTMLElement): boolean =>
    Math.abs(heading.getBoundingClientRect().top - Number.parseFloat(window.getComputedStyle(heading).scrollMarginTop)) < 3;

  const inView = (heading: HTMLElement): boolean => {
    const { top } = heading.getBoundingClientRect();
    return top > 0 && top < window.innerHeight;
  };

  const mark = (): void => {
    const named = sections.find(({ heading }) => heading.id === window.location.hash.slice(1));
    let current = sections.findLast(({ heading }) => passed.has(heading)) ?? sections[0];
    if (named !== undefined && justReached(named.heading)) current = named;
    else if (atEnd) current = named !== undefined && inView(named.heading) ? named : sections.at(-1);
    for (const { link } of sections) {
      if (link === current?.link) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    }
    if (current === undefined) return;
    // A list longer than the window scrolls by itself, so that the mark stays in view.
    const { top, bottom } = current.link.getBoundingClientRect();
    const box = list.getBoundingClientRect();
    if (top < box.top + 48 || bottom > box.bottom - 48) {
      list.scrollTo({ top: list.scrollTop + top - box.top - box.height / 3, behavior: 'instant' });
    }
  };

  const headings = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting) passed.add(target);
        else passed.delete(target);
      }
      mark();
    },
    { rootMargin: `${String(FAR_ABOVE)}px 0px -${String((1 - LINE) * 100)}% 0px` },
  );
  for (const { heading } of sections) headings.observe(heading);

  new IntersectionObserver(
    (entries) => {
      atEnd = entries.at(-1)?.isIntersecting ?? false;
      mark();
    },
    { threshold: 1 },
  ).observe(end);
  window.addEventListener('hashchange', mark);
};
