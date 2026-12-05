// Lists every string that needs translating: the English text inside t("...") and tr("...").
//   npm run i18n:extract > strings.json      then translate the values, and register them with register("ta", {...})
import { extractStrings } from "../src/i18n/extract";
console.log(JSON.stringify(Object.fromEntries(extractStrings().map((s) => [s, ""])), null, 2));
