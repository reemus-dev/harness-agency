import {getSystemMessageText} from "@earendil-works/pi-ai";
import type {
  BuildSystemPromptOptions,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {renderSystemPrompt} from "./pi-prompt.js";

/** Keep the preamble first and retain unlisted sections in their existing order. */
export function orderPromptSections<T>(
  sections: Readonly<Record<string, T>>,
  sectionOrder: readonly string[],
): Record<string, T> {
  const names = [...new Set(["preamble", ...sectionOrder])];
  const positions = new Map(names.map((name, index) => [name, index]));
  return Object.fromEntries(
    Object.entries(sections).toSorted(
      ([left], [right]) =>
        (positions.get(left) ?? names.length) -
        (positions.get(right) ?? names.length),
    ),
  );
}

/**
 * Preview the current logical prompt, not its chronological request history.
 * The text is Pi's own. Its sections keep Pi's order when they cannot be told
 * apart.
 */
export async function buildOrderedSystemPrompt(
  ctx: Pick<ExtensionContext, "cwd" | "modelRegistry">,
  options: BuildSystemPromptOptions,
  sectionOrder: readonly string[],
): Promise<string> {
  const prompt = await renderSystemPrompt(ctx, options);
  if (options.forceSystemPrompt !== undefined) return prompt;

  const sections = splitPromptSections(prompt, options.customPrompt);
  if (!sections) return prompt;

  return getSystemMessageText({
    role: "system",
    content: "",
    sections: orderPromptSections(sections, sectionOrder),
    timestamp: 0,
  });
}

const SECTION_START = /\n\n<[a-z][a-z0-9_-]*>\n/u;
const SECTION = new RegExp(
  `\\n\\n(<([a-z][a-z0-9_-]*)>\\n[^]*?\\n</\\2>)(?=${SECTION_START.source}|$)`,
  "uy",
);

/**
 * Splits a prompt Pi rendered into its sections: the preamble, then one tagged
 * block per section, joined by blank lines. Returns nothing when the prompt
 * does not read that way.
 */
function splitPromptSections(
  prompt: string,
  customPrompt: string | undefined,
): Record<string, string> | undefined {
  // A custom preamble may hold tagged blocks of its own, so its length is the
  // only reliable end. Pi's default preamble holds none.
  let end = customPrompt ? customPrompt.length : prompt.search(SECTION_START);
  if (customPrompt && !prompt.startsWith(customPrompt)) return;
  if (end === -1) end = prompt.length;

  const sections: Record<string, string> = {preamble: prompt.slice(0, end)};
  while (end < prompt.length) {
    SECTION.lastIndex = end;
    const [match, block, name] = SECTION.exec(prompt) ?? [];
    if (!match || !block || !name || name in sections) return;
    sections[name] = block;
    end += match.length;
  }
  return sections;
}
