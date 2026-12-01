import {type Args, parseArgs} from "@earendil-works/pi-coding-agent";

/**
 * Pi options that would move the child off its run's session or out of the
 * interactive tab Agency controls.
 */
const RESERVED_PI_OPTIONS = [
  "session",
  "sessionId",
  "sessionDir",
  "noSession",
  "continue",
  "resume",
  "fork",
  "mode",
  "print",
  "export",
  "help",
  "version",
  "listModels",
] as const satisfies readonly (keyof Args)[];

/**
 * Parses extra Pi flags with Pi's own parser, rejecting diagnostics, reserved
 * options, and prompt arguments (the prompt is Agency's final `@file`).
 */
export function parsePiArgs(piArgs: readonly string[]): Args {
  const parsed = parseArgs([...piArgs]);
  // Pi only warns about invalid values and then ignores the flag, so a
  // warning still means the caller's intent would be dropped.
  const problems = parsed.diagnostics.map((diagnostic) => diagnostic.message);

  const reserved = RESERVED_PI_OPTIONS.filter(
    (option) => parsed[option] !== undefined,
  ).map(
    (option) =>
      `--${option.replaceAll(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`)}`,
  );
  if (reserved.length > 0) {
    problems.push(`Agency controls ${reserved.join(", ")} for subagents`);
  }
  if (parsed.messages.length > 0 || parsed.fileArgs.length > 0) {
    problems.push("Prompt arguments are not accepted; pass the prompt itself");
  }

  if (problems.length > 0) {
    throw new TypeError(`Invalid Pi flags: ${problems.join("; ")}`);
  }
  return parsed;
}
