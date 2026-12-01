import {getSystemMessageText} from "@earendil-works/pi-ai";
import type {BuildSystemPromptOptions} from "@earendil-works/pi-coding-agent";
import {buildSystemPrompt, buildSystemPromptSections} from "../pi-internals.js";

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

/** Preview the current logical prompt, not its chronological request history. */
export function buildOrderedSystemPrompt(
  options: BuildSystemPromptOptions,
  sectionOrder: readonly string[],
): string {
  if (options.forceSystemPrompt !== undefined)
    return buildSystemPrompt(options);
  return getSystemMessageText({
    role: "system",
    content: "",
    sections: orderPromptSections(
      buildSystemPromptSections(options),
      sectionOrder,
    ),
    timestamp: 0,
  });
}
