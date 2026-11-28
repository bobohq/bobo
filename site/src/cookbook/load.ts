// Turns a recipe into a scenario the playground can play.
//
// The rule file is the recipe's YAML file, read as text and loaded with the
// hub's own parseRuleFile(): the same loader that reads an owner's rule file.
// A file the loader refuses stops the page, loudly, instead of showing a map
// that runs other rules than the ones printed below it.

import { parseRuleFile } from '../../../src/hub/rules';
import type { Scenario } from '../playground/model';
import { RECIPES, type Recipe } from './recipes';

/** Every recipe's rule file, as text, by its path from this folder. */
const FILES = import.meta.glob<string>('./recipes/*.yaml', {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** The text of a recipe's rule file. */
export const ruleFileText = (slug: string): string => {
  const text = FILES[`./recipes/${slug}.yaml`];
  if (text === undefined) throw new Error(`recipe "${slug}" has no rule file`);
  return text;
};

export const scenarioOf = (recipe: Recipe): Scenario => {
  const parsed = parseRuleFile(ruleFileText(recipe.slug));
  if (!parsed.ok) {
    throw new Error(`the rule file of recipe "${recipe.slug}" is not valid: ${parsed.problem.message}`);
  }
  return {
    id: recipe.slug,
    title: recipe.title,
    rules: parsed.rules,
    bots: recipe.bots.map(({ id, name, does }) => ({ id, name, does })),
    messages: recipe.messages,
  };
};

/** The scenario of the recipe with this slug, if there is one. */
export const scenarioFor = (slug: string | undefined): Scenario | undefined => {
  const recipe = RECIPES.find((each) => each.slug === slug);
  return recipe === undefined ? undefined : scenarioOf(recipe);
};
