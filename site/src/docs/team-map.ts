// A small map for a team on the docs pages, drawn by the build from the
// recipe's own rule file: its bots, and one line with a signal for each rule.
//
// Beside it is the same in words. Each line has the stamp the policy engine
// gives the first ready-made message on it, so neither the drawing nor the
// stamp can drift from the rule file. A rule may say allow and its message
// still be held: that is the path check, and the words say so.
//
// It runs the policy engine and the hub's own rule-file loader, so
// vite.config.ts loads it through Vite and not as a plain import.

import { parseRuleFile } from '../../../src/hub/rules';
import type { Outcome, RuleFile } from '../../../src/policy/index';
import { RECIPES, type Recipe } from '../cookbook/recipes';
import { judgeReady, linesOf, readyOn, type Line, type Scenario } from '../playground/model';
import { signalIconMarkup } from '../playground/signal-icons';
import { escapeHtml } from './markup';

type Point = readonly [number, number];

/** What a decision is called on the map's legend, and the stamp it gives a message. */
const RULE_WORDS: Record<Outcome, string> = { allow: 'Allow', ask: 'Ask you', block: 'Block' };
const STAMPS: Record<Outcome, string> = {
  allow: '<span class="stamp s-passed">Passed</span>',
  ask: '<span class="stamp s-held">Held</span>',
  block: '<span class="stamp s-refused">Refused</span>',
};

const WIDTH = 360;
const PLATE = { width: 116, height: 52 };

/** Where the bots stand. Two face each other, with a lane for each rule; three make a triangle, one line to a side. */
const layoutOf = (bots: number, lanes: number): { height: number; plate: number; spots: readonly Point[] } => {
  if (bots === 2 && lanes <= 2) {
    const plate = lanes === 1 ? 64 : 118;
    const height = lanes === 1 ? 104 : 158;
    return { height, plate, spots: [[60, height / 2], [WIDTH - 60, height / 2]] };
  }
  if (bots === 3 && lanes === 1) return { height: 216, plate: PLATE.height, spots: [[60, 48], [WIDTH - 60, 48], [WIDTH / 2, 184]] };
  throw new Error(`a team map has room for two bots with two rules or three bots with one rule a pair, not ${String(bots)} bots and ${String(lanes)} rules`);
};

/** How far apart two rules between the same two bots run. */
const LANE_GAP = 54;

const topicsOf = (rules: RuleFile, line: Line): readonly string[] => {
  const topics = rules.rules[line.rule]?.topics;
  if (topics === undefined) throw new Error('a rule on a team map names its topics');
  return topics;
};

const drawLine = (rules: RuleFile, line: Line, from: Point, to: Point): string => {
  const state = rules.rules[line.rule]?.decision ?? 'block';
  const shift = (line.lane - (line.lanes - 1) / 2) * LANE_GAP;
  const [x1, y1, x2, y2] = [from[0], from[1] + shift, to[0], to[1] + shift];
  const [x, y] = [(x1 + x2) / 2, (y1 + y2) / 2];
  const level = y1 === y2;
  // The topic sits clear of the line: over it, under a second lane, or beside a line that runs down.
  const topic = level
    ? `x="${String(x)}" y="${String(line.lane === 0 ? y - 25 : y + 33)}" text-anchor="middle"`
    : `x="${String(x < WIDTH / 2 ? x - 25 : x + 25)}" y="${String(y + 4)}" text-anchor="${x < WIDTH / 2 ? 'end' : 'start'}"`;
  const length = Math.hypot(x2 - x1, y2 - y1);
  const [barX, barY] = [(-(y2 - y1) / length) * 23, ((x2 - x1) / length) * 23];
  const bar =
    state === 'block'
      ? `<line class="bar" data-state="block" x1="${String(x - barX)}" y1="${String(y - barY)}" x2="${String(x + barX)}" y2="${String(y + barY)}"/>`
      : '';
  return `<g class="lamp-${state}"><line class="trk" data-state="${state}" x1="${String(x1)}" y1="${String(y1)}" x2="${String(x2)}" y2="${String(y2)}"/>${bar}<circle class="glow" cx="${String(x)}" cy="${String(y)}" r="19"/><circle class="head" cx="${String(x)}" cy="${String(y)}" r="15"/><g transform="translate(${String(x - 8)} ${String(y - 8)})">${signalIconMarkup(state)}</g><text class="topic" ${topic}>${escapeHtml(topicsOf(rules, line).join(', '))}</text></g>`;
};

const drawBot = (id: string, name: string, [x, y]: Point, height: number): string =>
  `<rect class="plate" x="${String(x - PLATE.width / 2)}" y="${String(y - height / 2)}" width="${String(PLATE.width)}" height="${String(height)}" rx="10"/><text class="bot" x="${String(x)}" y="${String(y - 1)}" text-anchor="middle">${escapeHtml(name)}</text><text class="id" x="${String(x)}" y="${String(y + 17)}" text-anchor="middle">${escapeHtml(id)}</text>`;

const inWords = (recipe: Recipe, scenario: Scenario, line: Line): string => {
  const { rules } = scenario;
  const ready = readyOn(scenario, rules, line);
  if (ready === undefined) throw new Error(`recipe "${recipe.slug}" has no ready-made message for rule ${String(line.rule + 1)}`);
  const { decision } = judgeReady(rules, ready);
  const rule = rules.rules[line.rule]?.decision ?? 'block';
  const held = decision.outcome === 'ask' && rule === 'allow' && decision.reasons.some((reason) => reason.code === 'path_check');
  const nameOf = (id: string): string => recipe.bots.find((bot) => bot.id === id)?.name ?? id;
  return `<li><p><strong>${escapeHtml(nameOf(line.from))} to ${escapeHtml(nameOf(line.to))}</strong> <span>on ${escapeHtml(topicsOf(rules, line).join(', '))}</span></p><p><span>Your rule: ${RULE_WORDS[rule]}${held ? ', held by the path check' : ''}</span></p>${STAMPS[decision.outcome]}</li>`;
};

/** The map of a recipe and the same in words. `ruleFile` is the text of its YAML file. */
export const teamMap = (slug: string, ruleFile: string): string => {
  const recipe = RECIPES.find((each) => each.slug === slug);
  if (recipe === undefined) throw new Error(`there is no recipe "${slug}" to draw a team map of`);
  const parsed = parseRuleFile(ruleFile);
  if (!parsed.ok) throw new Error(`the rule file of recipe "${slug}" is not valid: ${parsed.problem.message}`);
  const { rules } = parsed;
  const scenario: Scenario = { id: slug, title: recipe.title, rules, bots: recipe.bots, messages: recipe.messages };
  const lines = linesOf(rules);
  const { height, plate, spots } = layoutOf(recipe.bots.length, Math.max(...lines.map((line) => line.lanes)));
  const spotOf = (id: string): Point => {
    const spot = spots[recipe.bots.findIndex((bot) => bot.id === id)];
    if (spot === undefined) throw new Error(`recipe "${slug}" does not describe its bot "${id}"`);
    return spot;
  };
  return `<div class="panel team-map" data-team-map="${slug}">
      <svg viewBox="0 0 ${String(WIDTH)} ${String(height)}" aria-hidden="true">${lines
        .map((line) => drawLine(rules, line, spotOf(line.from), spotOf(line.to)))
        .join('')}${recipe.bots.map((bot) => drawBot(bot.id, bot.name, spotOf(bot.id), plate)).join('')}</svg>
      <ul class="team-lines">
${lines.map((line) => `        ${inWords(recipe, scenario, line)}`).join('\n')}
      </ul>
    </div>`;
};
