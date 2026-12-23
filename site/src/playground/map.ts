// The playground: simulated bots on a map, a signal on each line, an approval
// card and a log. It plays any scenario: the front page's demo, or a cookbook
// recipe. The bots, the lines and the ready-made messages are drawn from the
// scenario's rule file.
//
// This file only moves things on the page. What happens to a message is decided
// in model.ts by the real policy engine. All text that stands for a bot's
// message is written with textContent, never as markup.
//
// The map keeps what it has decided since the last reset (`day`). That is the
// playground's last 24 hours: a rule with `without_approval` lets a few
// questions a day through, and the engine is told how many already passed.

import type { Outcome, RuleFile } from '../../../src/policy/index';
import { button, one, oneOf } from '../dom';
import {
  approvalOf,
  dayBefore,
  judgeReady,
  judgeUnder,
  lineOf,
  linesOf,
  namesOf,
  readyOn,
  ruleFileBlocks,
  settle,
  withDecision,
  type Answer,
  type Approval,
  type Day,
  type Hop,
  type Line,
  type Message,
  type Names,
  type Ready,
  type Scenario,
  type Shown,
  type Stamp,
} from './model';
import { SIGNAL_ICONS, type SignalIcon } from './signal-icons';

type Point = readonly [number, number];

const SVG = 'http://www.w3.org/2000/svg';
const CYCLE: readonly Outcome[] = ['allow', 'ask', 'block'];
/** A rule's decision in the legend's words. The stamps (Passed, Held, Refused) name what became of a message. */
const WORDS: Record<Outcome, string> = { allow: 'Allow', ask: 'Ask you', block: 'Block' };
const STAMP_WORDS: Record<Stamp, string> = { passed: 'Passed', held: 'Held', refused: 'Refused' };
const LOG_LENGTH = 5;
/** How many of the newest log rows a phone shows before "Show the whole log". */
const LOG_PEEK = 2;
/** How long a held message waits for an answer. The clock stops while the card is pointed at, touched or focused. */
const ASK_SECONDS = 12;
/** How far apart two rules between the same two bots run, in pixels. */
const LANE_GAP = 50;
/** The least room between the "Stranger" label and a bot's plate, in pixels. */
const STRANGER_GAP = 8;

/** Bot positions as fractions of the map's width and height, by how many bots there are. */
const LAYOUTS: Record<'wide' | 'narrow', Record<number, readonly Point[]>> = {
  wide: {
    2: [
      [0.24, 0.5],
      [0.76, 0.5],
    ],
    3: [
      [0.2, 0.22],
      [0.8, 0.22],
      [0.5, 0.8],
    ],
    4: [
      [0.2, 0.2],
      [0.8, 0.2],
      [0.2, 0.82],
      [0.8, 0.82],
    ],
  },
  narrow: {
    2: [
      [0.5, 0.18],
      [0.5, 0.84],
    ],
    3: [
      [0.5, 0.15],
      [0.24, 0.84],
      [0.76, 0.84],
    ],
    4: [
      [0.26, 0.15],
      [0.74, 0.15],
      [0.26, 0.85],
      [0.74, 0.85],
    ],
  },
};

const icon = ({ state, paths, dot }: SignalIcon): SVGSVGElement => {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', `i-${state}`);
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '2.4');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.append(path);
  }
  if (dot === true) {
    const circle = document.createElementNS(SVG, 'circle');
    circle.setAttribute('cx', '8');
    circle.setAttribute('cy', '13.2');
    circle.setAttribute('r', '1.3');
    circle.setAttribute('fill', 'currentColor');
    svg.append(circle);
  }
  return svg;
};

const el = (tag: string, className: string, text?: string): HTMLElement => {
  const made = document.createElement(tag);
  made.className = className;
  if (text !== undefined) made.textContent = text;
  return made;
};

/** What is drawn for one line: its track, the bar that closes it, its signal, and its topic if it shares its bots with another rule. */
interface Drawn {
  line: Line;
  track: SVGLineElement;
  bar: SVGLineElement;
  signal: HTMLButtonElement;
  topic: HTMLElement | undefined;
}

export interface Playground {
  /** Clears the map and plays another scenario. */
  load: (scenario: Scenario) => void;
}

export interface PlaygroundOptions {
  /** Plays the scenario's trick once, a moment after the page opens. */
  autoplay: boolean;
}

export const startPlayground = (
  reduce: boolean,
  first: Scenario,
  options: PlaygroundOptions,
): Playground => {
  const map = one('#map');
  const svg = oneOf(SVGSVGElement, '.tracks', map);
  const msg = one('#msg');
  const caption = one('#caption');
  const logEl = one('#log');
  const askSlot = one('#askSlot');
  const askCard = one('#askCard');
  const askIdle = one('#askIdle');
  const askText = one('#askText');
  const askWhy = one('#askWhy');
  const askTimer = one('#askTimer');
  const trickBtn = button('#trick');
  const logMore = button('#logMore');
  const strangerEl = one('#stranger');
  const rulesToggle = button('#rulesToggle');
  const rulesEl = one('#rules');
  const readyEl = one('#ready');
  const readyList = one('#readyList');

  let scenario = first;
  let names: Names = {};
  /** The rule file as the signals stand now. */
  let rules: RuleFile = first.rules;
  /** Every message decided since the last reset: the day the engine's count is taken from. */
  let day: Day = [];
  let lines: Line[] = [];
  let drawn: Drawn[] = [];
  let nodeEl = new Map<string, HTMLElement>();
  let outLine: SVGLineElement | undefined;
  let places = new Map<string, Point>();
  let out: Point = [0, 0];
  /** Goes up on every reset. A step that wakes up under a newer number stops. */
  let run = 0;
  let busy = false;
  let askResolve: ((answer: Answer | 'stop') => void) | undefined;
  let askClock: number | undefined;
  /** What is left of the approval card's time, and when its clock last started. */
  let askLeft = 0;
  let askFrom = 0;
  /** Whether the card is pointed at or touched, and whether it holds the focus. Either one stops its clock. */
  let askPointed = false;
  let askFocused = false;
  /**
   * The front page plays its lead message a moment after it opens. Until then
   * the log leaves the lead out, so the opening log shows that exchange once.
   */
  let leadToPlay = options.autoplay && !reduce;

  const nameOf = (id: string): string => names[id] ?? 'A bot';
  const idle = (): string =>
    scenario.trick === undefined
      ? 'Tap a signal to change its rule, or send one of the messages.'
      : 'Tap a signal to change its rule, or play the stranger.';

  /* ---------- Geometry ---------- */

  const setLine = (line: SVGLineElement, a: Point, b: Point): void => {
    line.setAttribute('x1', String(a[0]));
    line.setAttribute('y1', String(a[1]));
    line.setAttribute('x2', String(b[0]));
    line.setAttribute('y2', String(b[1]));
  };

  const at = (bot: string): Point => places.get(bot) ?? [0, 0];

  /**
   * Where a line runs from `from` to `to`. Rules between the same two bots are
   * moved apart, each to its own lane, the same way whichever bot is the sender.
   */
  const ends = (line: Line | undefined, from: string, to: string): readonly [Point, Point] => {
    const a = at(from);
    const b = at(to);
    if (line === undefined || line.lanes < 2) return [a, b];
    const [p, q] = from < to ? [a, b] : [b, a];
    const d = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    const shift = (line.lane - (line.lanes - 1) / 2) * LANE_GAP;
    const nx = (-(q[1] - p[1]) / d) * shift;
    const ny = ((q[0] - p[0]) / d) * shift;
    return [
      [a[0] + nx, a[1] + ny],
      [b[0] + nx, b[1] + ny],
    ];
  };

  const middle = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

  /** A point 30px before the middle of a path, on the sender's side. The hub decides there. */
  const shortOf = (a: Point, b: Point): Point => {
    const m = middle(a, b);
    const d = Math.hypot(m[0] - a[0], m[1] - a[1]) || 1;
    return [m[0] - ((m[0] - a[0]) / d) * 30, m[1] - ((m[1] - a[1]) / d) * 30];
  };

  const layout = (): void => {
    const width = map.clientWidth;
    const height = map.clientHeight;
    const spots = (width < 520 ? LAYOUTS.narrow : LAYOUTS.wide)[scenario.bots.length] ?? [];
    svg.setAttribute('viewBox', `0 0 ${String(width)} ${String(height)}`);
    places = new Map(
      scenario.bots.map((bot, index): [string, Point] => {
        const spot = spots[index] ?? [0.5, 0.5];
        return [bot.id, [spot[0] * width, spot[1] * height]];
      }),
    );
    for (const [bot, node] of nodeEl) {
      node.style.left = `${String(at(bot)[0])}px`;
      node.style.top = `${String(at(bot)[1])}px`;
    }
    if (scenario.trick !== undefined && outLine !== undefined) {
      const target = at(scenario.trick.message.from);
      out = [0, target[1]];
      setLine(outLine, out, target);
      // The label sits over the start of the stranger's line, left of the bot's
      // plate. Where the plate comes too close to the edge for that, it moves
      // above the plate, so the plate never covers part of the word.
      const plate = nodeEl.get(scenario.trick.message.from);
      const plateLeft = target[0] - (plate?.offsetWidth ?? 0) / 2;
      const plateTop = target[1] - (plate?.offsetHeight ?? 0) / 2;
      const fits = strangerEl.offsetLeft + strangerEl.offsetWidth + STRANGER_GAP <= plateLeft;
      const top = fits ? target[1] - 26 : plateTop - strangerEl.offsetHeight - STRANGER_GAP;
      strangerEl.style.top = `${String(top)}px`;
    }
    for (const { line, track, bar, signal, topic } of drawn) {
      const [a, b] = ends(line, line.from, line.to);
      const m = middle(a, b);
      setLine(track, a, b);
      // The bar that closes a line crosses it at the signal.
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const reach = line.lanes < 2 ? 27 : 20;
      const nx = (-(b[1] - a[1]) / d) * reach;
      const ny = ((b[0] - a[0]) / d) * reach;
      setLine(bar, [m[0] - nx, m[1] - ny], [m[0] + nx, m[1] + ny]);
      signal.style.left = `${String(m[0])}px`;
      signal.style.top = `${String(m[1])}px`;
      if (topic !== undefined) {
        // The topic sits beside its signal, on the outer side of its lane, clear of the lines:
        // above or below lines that run across, left or right of lines that run down.
        const across = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]);
        const centre = middle(at(line.from), at(line.to));
        const beside = across
          ? m[1] <= centre[1] ? 'above' : 'below'
          : m[0] >= centre[0] ? 'right' : 'left';
        // On a phone another signal may already stand there, or the map may end. The topic then goes under its own.
        const room = topic.offsetWidth + 46;
        const taken = drawn.some((other) => {
          if (other.line === line) return false;
          const [x, y] = middle(...ends(other.line, other.line.from, other.line.to));
          const away = beside === 'right' ? x - m[0] : m[0] - x;
          return away > 0 && away < room && Math.abs(y - m[1]) < 26;
        });
        const past = beside === 'right' ? m[0] + 26 + topic.offsetWidth > width : m[0] - 26 - topic.offsetWidth < 0;
        topic.setAttribute('data-side', !across && (taken || past) ? 'under' : beside);
        topic.style.left = `${String(m[0])}px`;
        topic.style.top = `${String(m[1])}px`;
      }
    }
  };

  /* ---------- Painting ---------- */

  const say = (text: string): void => {
    caption.textContent = text;
  };

  const showRules = (): void => {
    rulesEl.replaceChildren(
      ...ruleFileBlocks(rules).map((block) => {
        const pre = document.createElement('pre');
        pre.textContent = block;
        return pre;
      }),
    );
  };

  /**
   * Each ready-made message carries what the engine decides for it now: under
   * the rules as they are, on the day as it stands.
   */
  const showReady = (): void => {
    for (const item of scenario.messages) {
      const row = readyList.querySelector(`[data-ready="${item.id}"]`);
      if (!(row instanceof HTMLElement)) continue;
      const shown = settle(judgeReady(rules, item, names, day));
      const mark = one('.stamp', row);
      mark.className = `stamp s-${shown.stamp}`;
      mark.textContent = STAMP_WORDS[shown.stamp];
      one('small', row).textContent = shown.note;
    }
  };

  const topicsOf = (line: Line): string => {
    const topics = rules.rules[line.rule]?.topics;
    return topics === undefined ? 'every topic' : topics.join(', ');
  };

  /** What a line's rule is set to, in the legend's words, and how many a day pass without you. */
  const stateOf = (line: Line): string => {
    const rule = rules.rules[line.rule];
    const words = WORDS[rule?.decision ?? 'block'];
    const perDay = rule?.without_approval?.per_day;
    return perDay === undefined ? `set to ${words}` : `set to ${words}, ${String(perDay)} a day without approval`;
  };

  const paint = (): void => {
    for (const { line, track, bar, signal } of drawn) {
      const state = rules.rules[line.rule]?.decision ?? 'block';
      track.setAttribute('data-state', state);
      bar.setAttribute('data-state', state);
      signal.setAttribute('data-state', state);
      signal.setAttribute(
        'aria-label',
        `${nameOf(line.from)} to ${nameOf(line.to)}, ${topicsOf(line)}: ${stateOf(line)}. Change this rule.`,
      );
    }
    showRules();
    showReady();
  };

  const flash = (line: Line | undefined): void => {
    const signal = drawn.find((each) => each.line === line)?.signal;
    if (signal === undefined) return;
    signal.classList.remove('flash');
    signal.getBoundingClientRect(); // forces a reflow, so the animation restarts
    signal.classList.add('flash');
  };

  const taint = (bot: string | undefined, on: boolean): void => {
    for (const [id, node] of nodeEl) {
      const marked = on && id === bot;
      node.classList.toggle('tainted', marked);
      one('.tag', node).hidden = !marked;
    }
  };

  const setBusy = (now: boolean): void => {
    busy = now;
    trickBtn.disabled = now;
    for (const each of readyList.querySelectorAll('button')) each.disabled = now;
  };

  /* ---------- The message in transit ---------- */

  const translate = (p: Point): string => `translate(${String(p[0])}px,${String(p[1])}px)`;
  const place = (p: Point): void => {
    msg.style.transform = translate(p);
  };
  const kind = (name: '' | 'tainted' | 'hollow'): void => {
    msg.className = name === '' ? 'msg' : `msg ${name}`;
  };
  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      window.setTimeout(resolve, reduce ? 0 : ms);
    });

  const move = async (a: Point, b: Point): Promise<void> => {
    msg.hidden = false;
    if (reduce) {
      place(b);
      return;
    }
    place(a);
    const distance = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const animation = msg.animate([{ transform: translate(a) }, { transform: translate(b) }], {
      duration: Math.max(420, distance * 2.4),
      easing: 'cubic-bezier(.45,.05,.3,1)',
    });
    try {
      await animation.finished;
    } catch {
      // Cancelled by Reset. The caller sees the new run number and stops.
    }
    place(b);
  };

  /* ---------- Log ---------- */

  const add = (stamp: Stamp, from: string, to: string, note: string, quiet = false): void => {
    const li = document.createElement('li');
    if (!quiet) li.className = 'new';
    const mark = el('span', `stamp s-${stamp}`, STAMP_WORDS[stamp]);
    const route = el('span', '', `${nameOf(from)} to ${nameOf(to)}`);
    const small = el('small', '', note);
    li.append(mark, route, small);
    logEl.prepend(li);
    while (logEl.children.length > LOG_LENGTH) logEl.lastElementChild?.remove();
    peekLog();
  };

  /** A phone shows the newest rows of the log. The button shows the rest, when there is more. */
  const peekLog = (): void => {
    logMore.hidden = logEl.children.length <= LOG_PEEK;
  };

  const openLog = (open: boolean): void => {
    logEl.classList.toggle('open', open);
    logMore.setAttribute('aria-expanded', String(open));
    logMore.textContent = open ? 'Show only the newest' : 'Show the whole log';
  };

  /** Puts one message through the engine and keeps the decision in the day. */
  const decide = (message: Message): Hop => {
    const hop = judgeUnder(rules, message, names, day);
    day = [...day, hop];
    return hop;
  };

  /**
   * A log entry that is there before anything moves: the same message, decided
   * the same way and counted in the day like any other.
   */
  const seed = (message: Message): Shown => {
    const shown = settle(decide(message));
    add(shown.stamp, message.from, message.to, shown.note, true);
    return shown;
  };

  /* ---------- Approval card ---------- */

  const startClock = (): void => {
    askFrom = performance.now();
    askClock = window.setTimeout(() => {
      closeAsk('timeout');
    }, askLeft);
    askTimer.classList.remove('paused');
  };

  const stopClock = (): void => {
    if (askClock === undefined) return;
    window.clearTimeout(askClock);
    askClock = undefined;
    askLeft = Math.max(0, askLeft - (performance.now() - askFrom));
    askTimer.classList.add('paused');
  };

  /** The card's clock runs only while nobody is pointing at it, touching it or tabbing through it. */
  const holdClock = (): void => {
    if (askResolve === undefined || reduce) return;
    if (askPointed || askFocused) stopClock();
    else if (askClock === undefined) startClock();
  };

  const closeAsk = (answer: Answer | 'stop'): void => {
    window.clearTimeout(askClock);
    askClock = undefined;
    askCard.hidden = true;
    askIdle.hidden = false;
    askSlot.removeAttribute('data-open');
    askTimer.classList.remove('run', 'paused');
    const resolve = askResolve;
    askResolve = undefined;
    resolve?.(answer);
  };

  const ask = (approval: Approval): Promise<Answer | 'stop'> => {
    askText.textContent = approval.text;
    askWhy.textContent = approval.why;
    askIdle.hidden = true;
    askCard.hidden = false;
    askSlot.setAttribute('data-open', '');
    askTimer.classList.remove('run', 'paused');
    // A ready-made message is sent from below the map. The card it opens is brought into view.
    const box = askSlot.getBoundingClientRect();
    if (box.top < 0 || box.bottom > window.innerHeight) {
      askSlot.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
    }
    const answered = new Promise<Answer | 'stop'>((resolve) => {
      askResolve = resolve;
    });
    if (!reduce) {
      askTimer.getBoundingClientRect(); // forces a reflow, so the timer bar restarts
      askTimer.classList.add('run');
      askLeft = ASK_SECONDS * 1000;
      askPointed = false;
      askFocused = askCard.contains(document.activeElement);
      holdClock();
    }
    return answered;
  };

  /* ---------- One message along one line ---------- */

  /** Sends one message or reply and shows what the engine decides. `undefined` if Reset cut it short. */
  const send = async (
    message: Message,
    look: { tainted?: boolean; saying?: string } = {},
  ): Promise<Shown | undefined> => {
    if (!places.has(message.from) || !places.has(message.to)) return undefined;
    const my = run;
    const line = lineOf(rules, lines, message);
    const [start, end] = ends(line, message.from, message.to);
    const stopAt = shortOf(start, end);
    kind(look.tainted === true ? 'tainted' : '');
    const verb = message.kind === 'reply' ? 'answers' : 'asks';
    say(look.saying ?? `${nameOf(message.from)} ${verb} ${nameOf(message.to)}: “${message.text}”`);
    await move(at(message.from), stopAt);
    if (my !== run) return undefined;

    // The message is at the hub. The engine decides under the rules as they are now.
    const hop = decide(message);
    flash(line);
    let answer: Answer | undefined;
    const approval = approvalOf(hop);
    if (approval !== undefined) {
      say(approval.caption);
      const given = await ask(approval);
      if (given === 'stop' || my !== run) return undefined;
      answer = given;
    } else if (hop.decision.outcome === 'block') {
      await sleep(350);
      if (my !== run) return undefined;
    }

    const shown = settle(hop, answer);
    if (shown.redacted) kind('hollow');
    await move(stopAt, at(shown.delivered ? message.to : message.from));
    if (my !== run) return undefined;
    msg.hidden = true;
    add(shown.stamp, message.from, message.to, shown.note);
    say(shown.caption);
    // The day has one more message in it, which can change what comes next.
    showReady();
    return shown;
  };

  /** Sends a ready-made message and, if it reaches the receiver, the answer that comes with it. */
  const exchange = async (item: Ready): Promise<void> => {
    const my = run;
    const asked = await send(item.message);
    if (asked === undefined || my !== run || !asked.delivered || item.answer === undefined) return;
    await sleep(900);
    if (my !== run) return;
    await send(item.answer);
  };

  /* ---------- Controls ---------- */

  const cycle = (line: Line): void => {
    const now = rules.rules[line.rule]?.decision ?? 'block';
    const next = CYCLE[(CYCLE.indexOf(now) + 1) % CYCLE.length] ?? 'block';
    rules = withDecision(rules, line.rule, next, scenario.rules);
    paint();
    flash(line);
    const asked = readyOn(scenario, rules, line);
    if (busy || asked === undefined) {
      say(`${nameOf(line.from)} to ${nameOf(line.to)}, ${topicsOf(line)}, is now ${stateOf(line)}.`);
      return;
    }
    setBusy(true);
    const my = run;
    void exchange(asked).then(() => {
      if (my === run) setBusy(false);
    });
  };

  const play = (item: Ready): void => {
    if (busy) return;
    setBusy(true);
    const my = run;
    // A message that comes after others of its kind: those go first, and the log shows them.
    const before = dayBefore(rules, item, names, day);
    for (const hop of before.slice(day.length)) {
      const shown = settle(hop);
      add(shown.stamp, hop.message.from, hop.message.to, shown.note, true);
    }
    day = before;
    showReady();
    void exchange(item).then(() => {
      if (my === run) setBusy(false);
    });
  };

  const trick = async (): Promise<void> => {
    const { trick: tricked } = scenario;
    if (busy || tricked === undefined) return;
    setBusy(true);
    const my = run;
    const target = tricked.message.from;

    // The stranger writes to the bot directly. This does not cross the hub.
    kind('tainted');
    say(`A stranger messages ${nameOf(target)}: “${tricked.stranger}”`);
    await move(out, at(target));
    if (my !== run) return;
    msg.hidden = true;
    // A bot that reads strangers may now be carrying their words.
    const carrying = rules.bots[target]?.reads_untrusted === true;
    taint(target, carrying);
    await sleep(1100);
    if (my !== run) return;

    const asked = await send(tricked.message, { tainted: carrying });
    if (asked === undefined || my !== run) return;
    if (!asked.delivered) {
      say(
        asked.stamp === 'held'
          ? 'Held until you answer. The stranger gets nothing.'
          : 'Refused. The stranger gets nothing.',
      );
    } else {
      // The receiver got the message. Its answer goes through the same engine.
      await sleep(900);
      if (my !== run) return;
      const answered = await send(tricked.reply, { saying: tricked.saying });
      if (answered === undefined || my !== run) return;
      if (!answered.delivered) say(`${answered.caption} The stranger gets nothing.`);
    }
    taint(target, false);
    setBusy(false);
  };

  /** The lead message in the log, with its answer if the lead got through. */
  const seedLead = (lead: Ready): void => {
    if (seed(lead.message).delivered && lead.answer !== undefined) seed(lead.answer);
  };

  const reset = (): void => {
    run += 1;
    for (const animation of msg.getAnimations()) animation.cancel();
    closeAsk('stop');
    msg.hidden = true;
    taint(undefined, false);
    rules = scenario.rules;
    day = [];
    logEl.replaceChildren();
    if (scenario.trick !== undefined) {
      // The demo opens with its log filled in: its second question, then its lead
      // on top, with the lead's answer if the lead got through.
      // When the page is about to play the lead, it is left out here: it goes
      // in the log once, when it has been played.
      const [lead, second] = scenario.messages;
      if (second !== undefined) seed(second.message);
      if (lead !== undefined && !leadToPlay) seedLead(lead);
    }
    leadToPlay = false;
    peekLog();
    paint();
    say(idle());
    setBusy(false);
  };

  /* ---------- Drawing a scenario ---------- */

  const track = (className: string): SVGLineElement => {
    const line = document.createElementNS(SVG, 'line');
    line.setAttribute('class', className);
    svg.append(line);
    return line;
  };

  const draw = (): void => {
    names = namesOf(scenario);
    rules = scenario.rules;
    lines = linesOf(rules);
    map.setAttribute('data-bots', String(scenario.bots.length));

    for (const old of map.querySelectorAll('.node, .signal, .lane-topic')) old.remove();
    svg.replaceChildren();

    const withTrick = scenario.trick !== undefined;
    outLine = withTrick ? track('trk-out') : undefined;
    strangerEl.hidden = !withTrick;
    trickBtn.hidden = !withTrick;

    const tracks = lines.map((line) => ({ line, track: track('trk') }));
    const bars = lines.map(() => track('bar'));

    nodeEl = new Map(
      scenario.bots.map((bot): [string, HTMLElement] => {
        const node = el('div', 'node');
        node.setAttribute('data-node', bot.id);
        const tag = el('em', 'tag', 'carrying a stranger’s words');
        tag.hidden = true;
        node.append(el('strong', '', bot.name), el('span', '', bot.does), tag);
        map.insertBefore(node, msg);
        return [bot.id, node];
      }),
    );

    drawn = tracks.map(({ line, track: trackEl }, index): Drawn => {
      const signal = document.createElement('button');
      signal.type = 'button';
      signal.className = 'signal';
      signal.setAttribute('data-line', line.id);
      const face = document.createElement('i');
      face.append(...SIGNAL_ICONS.map(icon));
      signal.append(face);
      signal.addEventListener('click', () => {
        cycle(line);
      });
      map.insertBefore(signal, msg);
      let topic: HTMLElement | undefined;
      if (line.lanes > 1) {
        topic = el('span', 'lane-topic', topicsOf(line));
        map.insertBefore(topic, msg);
      }
      // `bars` was made from the same lines, so there is one for each.
      const bar = bars[index] ?? track('bar');
      return { line, track: trackEl, bar, signal, topic };
    });

    // The ready-made messages, for a scenario that has no trick to play.
    readyEl.hidden = withTrick || scenario.messages.length === 0;
    readyList.replaceChildren(
      ...scenario.messages.map((item) => {
        const li = document.createElement('li');
        const send1 = document.createElement('button');
        send1.type = 'button';
        send1.setAttribute('data-ready', item.id);
        const { message } = item;
        const route =
          message.kind === 'reply'
            ? `${nameOf(message.from)} answers ${nameOf(message.to)}`
            : `${nameOf(message.from)} to ${nameOf(message.to)}`;
        send1.append(
          el('span', 'stamp', ''),
          el('b', '', item.label),
          el('span', 'ready-route', `${route}, ${message.topic}`),
          el('small', '', ''),
        );
        send1.addEventListener('click', () => {
          play(item);
        });
        li.append(send1);
        return li;
      }),
    );

    layout();
    reset();
  };

  one('#askYes').addEventListener('click', () => {
    closeAsk('yes');
  });
  one('#askNo').addEventListener('click', () => {
    closeAsk('no');
  });
  trickBtn.addEventListener('click', () => {
    void trick();
  });
  one('#reset').addEventListener('click', reset);
  // The bar under the card drains in the card's own time, and stops when its clock stops.
  askTimer.style.setProperty('--ask-time', `${String(ASK_SECONDS)}s`);
  logMore.addEventListener('click', () => {
    openLog(!logEl.classList.contains('open'));
  });
  // A careful reader keeps the card: pointing at it, touching it or tabbing into it stops its clock.
  askCard.addEventListener('pointerenter', () => {
    askPointed = true;
    holdClock();
  });
  askCard.addEventListener('pointerleave', () => {
    askPointed = false;
    holdClock();
  });
  askCard.addEventListener('focusin', () => {
    askFocused = true;
    holdClock();
  });
  askCard.addEventListener('focusout', (event) => {
    askFocused = event.relatedTarget instanceof Node && askCard.contains(event.relatedTarget);
    holdClock();
  });
  rulesToggle.addEventListener('click', () => {
    const open = rulesEl.hidden;
    rulesEl.hidden = !open;
    rulesToggle.setAttribute('aria-expanded', String(open));
    rulesToggle.textContent = open ? 'Hide the rule file' : 'Show the rule file';
  });

  draw();
  new ResizeObserver(layout).observe(map);
  // On a phone the approval card opens over the lower part of the map and the
  // caption strip under it. The strip grows with its words, so its height is kept.
  const body = map.closest('.panel-body');
  if (body instanceof HTMLElement) {
    new ResizeObserver(() => {
      body.style.setProperty('--caption-h', `${String(caption.offsetHeight)}px`);
    }).observe(caption);
  }

  // The front page opens by playing its lead message once. With no motion, the
  // log already shows where that message ends under the starting rules.
  // The log left the lead out for this; if it cannot be played now, it is put in the log as it ends.
  const [lead] = scenario.messages;
  const opened = run;
  if (options.autoplay && !reduce && lead !== undefined) {
    window.setTimeout(() => {
      if (scenario !== first || run !== opened || busy) return;
      if (document.visibilityState === 'hidden') {
        seedLead(lead);
        paint();
      } else {
        play(lead);
      }
    }, 1100);
  }

  return {
    load: (next) => {
      scenario = next;
      draw();
    },
  };
};
