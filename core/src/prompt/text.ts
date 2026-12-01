/** Strip standalone formatter directives from authored template source only. */
export function stripPrettierDirectives(text: string): string {
  return text.replaceAll(
    /^[\t ]*<!--[\t ]*prettier-ignore(?:-start|-end)?[\t ]*-->[\t ]*(?:\r?\n|$)/gmu,
    "",
  );
}

/** Preserve indentation, Markdown hard breaks, and interior blank lines. */
export function trimPromptBlankLines(text: string): string {
  if (!text.trim()) return "";
  return text.replaceAll(/^(?:[\t ]*\r?\n)+|(?:\r?\n[\t ]*)+$/gu, "");
}
