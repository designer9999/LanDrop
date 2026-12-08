/**
 * The exact text of tokens.css: the rendered tokens, formatted by Prettier
 * with the repository's configuration so `format:check` accepts the file.
 */
import { format, resolveConfig } from "prettier";
import { renderTokensCss } from "./render-tokens.ts";

export async function formatTokensCss(filepath: string): Promise<string> {
  const config = await resolveConfig(filepath);
  return format(renderTokensCss(), { ...config, filepath });
}
