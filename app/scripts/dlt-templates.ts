// Prints every SMS template in the form to register with TRAI DLT (Phase 0, issue #8).
//   npm run dlt-templates            readable list
//   npm run dlt-templates -- --md    markdown table (used by plan-v0/phase-0/sms-dlt-templates.md)
import { TEMPLATES, TEMPLATE_KEYS, dltText } from "../src/lib/notification-templates";

const rows = TEMPLATE_KEYS.flatMap((k) => (dltText(k) ? [{ key: k, category: TEMPLATES[k].category, text: dltText(k)! }] : []));
if (process.argv.includes("--md")) {
  console.log("| # | Template key | Category | Message to register |\n|---|---|---|---|");
  rows.forEach((r, i) => console.log(`| ${i + 1} | \`${r.key}\` | ${r.category} | \`${r.text}\` |`));
} else rows.forEach((r, i) => console.log(`${i + 1}. [${r.category}] ${r.key}\n   ${r.text}`));
