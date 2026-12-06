// Prints every rule value the app has, for the sponsors to confirm (Phase 0, issue #13).
//   npm run rule-values -- --md      markdown table (used by plan-v0/phase-0/decisions-register.md)
import { ruleValueRows, ruleValuesTable } from "../src/lib/rule-values";

if (process.argv.includes("--md")) console.log(ruleValuesTable());
else ruleValueRows().forEach((r) => console.log(`${r.key}: ${r.start} (${r.range}) - ${r.description}`));
