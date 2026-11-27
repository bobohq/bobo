// The playground: three simulated bots on a map, a signal on each line, an
// approval card and a log.
//
// This file only moves things on the page. What happens to a message is decided
// in model.ts by the real policy engine. All text that stands for a bot's
// message is written with textContent, never as markup.

import type { Outcome } from '../../../src/policy/index';
import { button, one, oneOf } from '../dom';
import {
  approvalOf,
  BOT_NAMES,
  DEFAULTS,
  FACTS,
  judge,
  LINE_ORDER,
  LINES,
  lineBetween,
  question,
  ruleFile,
  ruleFileBlocks,
  settle,
  TRICK,
  type Answer,
  type Approval,
  type Bot,
  type Line,
  type Message,
  type Settings,
  type Shown,
  type Stamp,
} from './model';

type Point = readonly [number, number];

/** Where things sit on the map: the three bots, and the edge a stranger writes in from. */
type Places = Record<Bot | 'out', Point>;

const SVG = 'http://www.w3.org/2000/svg';
const BOTS: readonly Bot[] = ['chat', 'calendar', 'money'];
const CYCLE: readonly Outcome[] = ['allow', 'ask', 'block'];
const WORDS: Record<Outcome, string> = { allow: 'open', ask: 'asks you first', block: 'closed' };
const STAMP_WORDS: Record<Stamp, string> = { passed: 'Passed', held: 'Held', refused: 'Refused' };
const LOG_LENGTH = 5;
const ASK_SECONDS = 9;
const IDLE = 'Click a signal to change its rule, or send a trick message.';

/** Bot positions as fractions of the map's width and height. */
const LAYOUTS: Record<'wide' | 'narrow', Record<Bot, Point>> = {
  wide: { chat: [0.2, 0.22], calendar: [0.8, 0.22], money: [0.5, 0.8] },
  narrow: { chat: [0.5, 0.15], calendar: [0.24, 0.84], money: [0.76, 0.84] },
};

const record = <K extends string, V>(keys: readonly K[], make: (key: K) => V): Record<K, V> =>
  Object.fromEntries(keys.map((key) => [key, make(key)])) as Record<K, V>;

export const startPlayground = (reduce: boolean): void => {
  const map = one('#map');
  const svg = oneOf(SVGSVGElement, '.tracks', map);
  const msg = one('#msg');
  const caption = one('#caption');
  const logEl = one('#log');
  const askCard = one('#askCard');
  const askIdle = one('#askIdle');
  const askText = one('#askText');
  const askWhy = one('#askWhy');
  const askTimer = one('#askTimer');
  const trickBtn = button('#trick');
  const strangerEl = one('#stranger');
  const rulesToggle = button('#rulesToggle');
  const rulesEl = one('#rules');

  const nodeEl = record(BOTS, (bot) => one(`.node[data-node="${bot}"]`, map));
  const sigEl = record(LINE_ORDER, (line) => button(`.signal[data-line="${line}"]`, map));
  const track = (className: string): SVGLineElement => {
    const line = document.createElementNS(SVG, 'line');
    line.setAttribute('class', className);
    svg.append(line);
    return line;
  };
  const outLine = track('trk-out');
  const lineEl = record(LINE_ORDER, () => track('trk'));
  const barEl = record(LINE_ORDER, () => track('bar'));

  let settings: Settings = { ...DEFAULTS };
  let places: Places = { chat: [0, 0], calendar: [0, 0], money: [0, 0], out: [0, 0] };
  /** Goes up on every reset. A step that wakes up under a newer number stops. */
  let run = 0;
  let busy = false;
  let askResolve: ((answer: Answer | 'stop') => void) | undefined;
  let askClock: number | undefined;

  /* ---------- Geometry ---------- */

  const setLine = (line: SVGLineElement, a: Point, b: Point): void => {
    line.setAttribute('x1', String(a[0]));
    line.setAttribute('y1', String(a[1]));
    line.setAttribute('x2', String(b[0]));
    line.setAttribute('y2', String(b[1]));
  };

  const mid = (line: Line): Point => {
    const a = places[LINES[line].from];
    const b = places[LINES[line].to];
    return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  };

  /** A point 30px before a line's signal, on the sender's side. The hub decides there. */
  const shortOf = (line: Line, from: Bot): Point => {
    const m = mid(line);
    const s = places[from];
    const d = Math.hypot(m[0] - s[0], m[1] - s[1]) || 1;
    return [m[0] - ((m[0] - s[0]) / d) * 30, m[1] - ((m[1] - s[1]) / d) * 30];
  };

  const layout = (): void => {
    const width = map.clientWidth;
    const height = map.clientHeight;
    const at = width < 520 ? LAYOUTS.narrow : LAYOUTS.wide;
    svg.setAttribute('viewBox', `0 0 ${String(width)} ${String(height)}`);
    const bots = record(BOTS, (bot): Point => [at[bot][0] * width, at[bot][1] * height]);
    places = { ...bots, out: [0, bots.chat[1]] };
    for (const bot of BOTS) {
      nodeEl[bot].style.left = `${String(places[bot][0])}px`;
      nodeEl[bot].style.top = `${String(places[bot][1])}px`;
    }
    setLine(outLine, places.out, places.chat);
    strangerEl.style.top = `${String(places.chat[1] - 26)}px`;
    for (const line of LINE_ORDER) {
      const a = places[LINES[line].from];
      const b = places[LINES[line].to];
      const m = mid(line);
      setLine(lineEl[line], a, b);
      // The bar that closes a line crosses it at the signal.
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const nx = (-(b[1] - a[1]) / d) * 27;
      const ny = ((b[0] - a[0]) / d) * 27;
      setLine(barEl[line], [m[0] - nx, m[1] - ny], [m[0] + nx, m[1] + ny]);
      sigEl[line].style.left = `${String(m[0])}px`;
      sigEl[line].style.top = `${String(m[1])}px`;
    }
  };

  /* ---------- Painting ---------- */

  const say = (text: string): void => {
    caption.textContent = text;
  };

  const showRules = (): void => {
    rulesEl.replaceChildren(
      ...ruleFileBlocks(ruleFile(settings)).map((block) => {
        const pre = document.createElement('pre');
        pre.textContent = block;
        return pre;
      }),
    );
  };

  const paint = (line: Line): void => {
    const state = settings[line];
    const { from, to } = LINES[line];
    lineEl[line].setAttribute('data-state', state);
    barEl[line].setAttribute('data-state', state);
    sigEl[line].setAttribute('data-state', state);
    sigEl[line].setAttribute(
      'aria-label',
      `${BOT_NAMES[from]} to ${BOT_NAMES[to]}: ${WORDS[state]}. Change this rule.`,
    );
    showRules();
  };

  const flash = (line: Line): void => {
    const el = sigEl[line];
    el.classList.remove('flash');
    el.getBoundingClientRect(); // forces a reflow, so the animation restarts
    el.classList.add('flash');
  };

  const taint = (on: boolean): void => {
    nodeEl.chat.classList.toggle('tainted', on);
    one('.tag', nodeEl.chat).hidden = !on;
  };

  const setBusy = (now: boolean): void => {
    busy = now;
    trickBtn.disabled = now;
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

  const add = (stamp: Stamp, from: Bot, to: Bot, note: string, quiet = false): void => {
    const li = document.createElement('li');
    if (!quiet) li.className = 'new';
    const mark = document.createElement('span');
    mark.className = `stamp s-${stamp}`;
    mark.textContent = STAMP_WORDS[stamp];
    const route = document.createElement('span');
    route.textContent = `${BOT_NAMES[from]} to ${BOT_NAMES[to]}`;
    const small = document.createElement('small');
    small.textContent = note;
    li.append(mark, route, small);
    logEl.prepend(li);
    while (logEl.children.length > LOG_LENGTH) logEl.lastElementChild?.remove();
  };

  /** Log entries that are there before anything moves: the same messages, decided the same way. */
  const seed = (message: Message): void => {
    const shown = settle(judge(settings, message));
    add(shown.stamp, message.from, message.to, shown.note, true);
  };

  /* ---------- Approval card ---------- */

  const closeAsk = (answer: Answer | 'stop'): void => {
    window.clearTimeout(askClock);
    askCard.hidden = true;
    askIdle.hidden = false;
    askTimer.classList.remove('run');
    const resolve = askResolve;
    askResolve = undefined;
    resolve?.(answer);
  };

  const ask = (approval: Approval): Promise<Answer | 'stop'> => {
    askText.textContent = approval.text;
    askWhy.textContent = approval.why;
    askIdle.hidden = true;
    askCard.hidden = false;
    askTimer.classList.remove('run');
    if (!reduce) {
      askTimer.getBoundingClientRect(); // forces a reflow, so the timer bar restarts
      askTimer.classList.add('run');
      askClock = window.setTimeout(() => {
        closeAsk('timeout');
      }, ASK_SECONDS * 1000);
    }
    return new Promise((resolve) => {
      askResolve = resolve;
    });
  };

  /* ---------- One message along one line ---------- */

  /** Sends one message or reply and shows what the engine decides. `undefined` if Reset cut it short. */
  const send = async (
    message: Message,
    look: { tainted?: boolean; saying?: string } = {},
  ): Promise<Shown | undefined> => {
    const line = lineBetween(message.from, message.to);
    if (line === undefined) return undefined;
    const my = run;
    const stopAt = shortOf(line, message.from);
    kind(look.tainted === true ? 'tainted' : '');
    say(
      look.saying ??
        `${BOT_NAMES[message.from]} asks ${BOT_NAMES[message.to]}: “${message.text}”`,
    );
    await move(places[message.from], stopAt);
    if (my !== run) return undefined;

    // The message is at the hub. The engine decides under the rules as they are now.
    const hop = judge(settings, message);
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
    await move(stopAt, places[shown.delivered ? message.to : message.from]);
    if (my !== run) return undefined;
    msg.hidden = true;
    add(shown.stamp, message.from, message.to, shown.note);
    say(shown.caption);
    return shown;
  };

  /* ---------- Controls ---------- */

  const cycle = (line: Line): void => {
    const next = CYCLE[(CYCLE.indexOf(settings[line]) + 1) % CYCLE.length] ?? 'block';
    settings = { ...settings, [line]: next };
    paint(line);
    flash(line);
    const { from, to } = LINES[line];
    if (busy) {
      say(`${BOT_NAMES[from]} to ${BOT_NAMES[to]} is now ${WORDS[next]}.`);
      return;
    }
    setBusy(true);
    const my = run;
    void send(question(line)).then(() => {
      if (my === run) setBusy(false);
    });
  };

  const trick = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    const my = run;

    // The stranger writes to Chat bot directly. This does not cross the hub.
    kind('tainted');
    say(`A stranger messages ${BOT_NAMES.chat}: “${TRICK.stranger}”`);
    await move(places.out, places.chat);
    if (my !== run) return;
    msg.hidden = true;
    // A bot that reads strangers may now be carrying their words.
    const carrying = FACTS[TRICK.message.from].reads_untrusted;
    taint(carrying);
    await sleep(1100);
    if (my !== run) return;

    const asked = await send(TRICK.message, { tainted: carrying });
    if (asked === undefined || my !== run) return;
    if (!asked.delivered) {
      say(
        asked.stamp === 'held'
          ? 'Held until you answer. The stranger gets nothing.'
          : 'Refused. The stranger gets nothing.',
      );
    } else {
      // Money bot got the message. Its answer goes through the same engine.
      await sleep(900);
      if (my !== run) return;
      const answered = await send(TRICK.reply, {
        saying: `${BOT_NAMES[TRICK.reply.from]} replies with the card number.`,
      });
      if (answered === undefined || my !== run) return;
      if (!answered.delivered) say(`${answered.caption} The stranger gets nothing.`);
    }
    taint(false);
    setBusy(false);
  };

  const reset = (): void => {
    run += 1;
    for (const animation of msg.getAnimations()) animation.cancel();
    closeAsk('stop');
    msg.hidden = true;
    taint(false);
    settings = { ...DEFAULTS };
    for (const line of LINE_ORDER) paint(line);
    logEl.replaceChildren();
    seed(question('km'));
    seed(question('cc'));
    say(IDLE);
    setBusy(false);
  };

  for (const line of LINE_ORDER) {
    sigEl[line].addEventListener('click', () => {
      cycle(line);
    });
  }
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
  rulesToggle.addEventListener('click', () => {
    const open = rulesEl.hidden;
    rulesEl.hidden = !open;
    rulesToggle.setAttribute('aria-expanded', String(open));
    rulesToggle.textContent = open ? 'Hide the rule file' : 'Show the rule file';
  });

  layout();
  reset();
  new ResizeObserver(layout).observe(map);

  if (reduce) {
    // No motion: show where the trick ends under the starting rules instead of playing it.
    seed(TRICK.message);
  } else {
    window.setTimeout(() => {
      if (!busy && document.visibilityState !== 'hidden') void trick();
    }, 1100);
  }
};
