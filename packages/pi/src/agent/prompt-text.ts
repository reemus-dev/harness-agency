/** Strip standalone formatter directives from authored template source only. */
export function stripPrettierDirectives(text: string): string {
  return text.replace(
    /^[\t ]*<!--[\t ]*prettier-ignore(?:-start|-end)?[\t ]*-->[\t ]*(?:\r?\n|$)/gm,
    "",
  );
}

/** Preserve indentation, Markdown hard breaks, and interior blank lines. */
export function trimPromptBlankLines(text: string): string {
  if (!text.trim()) return "";
  return text.replace(/^(?:[\t ]*\r?\n)+|(?:\r?\n[\t ]*)+$/g, "");
}
