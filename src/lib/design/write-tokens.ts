/**
 * Writes tokens.css next to this file. Node runs it directly:
 *   node src/lib/design/write-tokens.ts
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { formatTokensCss } from "./format-tokens.ts";

const target = fileURLToPath(new URL("./tokens.css", import.meta.url));
writeFileSync(target, await formatTokensCss(target));
console.log(`Wrote ${target}`);
