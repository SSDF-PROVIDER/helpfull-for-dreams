import { rupeesText } from "./money";
import { SETTINGS, SETTING_KEYS } from "./settings";

/**
 * Every rule value the app has, in plain words, for the sponsors to confirm (Phase 0, issue #13). One source for the printed table
 * (`npm run rule-values -- --md`) and the test that keeps the decisions register in step with the code.
 */
export interface RuleValueRow { key: string; description: string; start: string; range: string }

type Def = (typeof SETTINGS)[keyof typeof SETTINGS];

/** How a choice reads to a sponsor. Anything not listed is shown as it is. */
const CHOICE_WORDS: Record<string, string> = { category_min: "the category's Min" };
const choice = (v: string): string => CHOICE_WORDS[v] ?? v;

/** "1 advance", "2 advances": the unit says one thing when there is one of it. */
const unitFor = (unit: string, n: number): string => (n === 1 && unit.endsWith("s") && unit !== "paise" ? unit.slice(0, -1) : unit);

function show(def: Def, v: number | string): string {
  if (def.kind === "enum") return choice(String(v));
  if (def.unit === "paise") return `₹${rupeesText(Number(v))}`;
  if (def.unit === "percent") return `${v}%`;
  if (def.unit === "month") return `month ${v}`;
  return `${v} ${unitFor(def.unit, Number(v))}`;
}

/** "from low to high", with the unit said once ("1 to 60 months"). */
function showRange(def: Def): string {
  if (def.kind === "enum") return def.options.map(choice).join(" or ");
  if (def.unit === "paise" || def.unit === "percent") return `${show(def, def.min)} to ${show(def, def.max)}`;
  return `${def.min} to ${def.max} ${def.unit === "month" ? "(month of the year)" : unitFor(def.unit, def.max)}`;
}

export function ruleValueRows(): RuleValueRow[] {
  return SETTING_KEYS.map((key) => {
    const def: Def = SETTINGS[key];
    return {
      key, description: def.description, start: show(def, def.default), range: showRange(def),
    };
  });
}

/** The markdown table that goes into plan-v0/phase-0/decisions-register.md (the last two columns are for people to fill in). */
export function ruleValuesTable(): string {
  const head = "| Setting | What it does | Starting value | Allowed range | Confirmed value | Date |\n|---|---|---|---|---|---|";
  return [head, ...ruleValueRows().map((r) => `| \`${r.key}\` | ${r.description} | ${r.start} | ${r.range} | | |`)].join("\n");
}
