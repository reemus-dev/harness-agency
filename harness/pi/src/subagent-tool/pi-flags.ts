import {type Args, parseArgs} from "@earendil-works/pi-coding-agent";
import {reservedPiFlagsMessage} from "../config.js";

/**
 * Parses extra Pi flags with Pi's own parser, rejecting diagnostics, reserved
 * flags, and prompt arguments (the child's Agency submits the task).
 */
export function parsePiArgs(piArgs: readonly string[]): Args {
  const parsed = parseArgs([...piArgs]);
  // Pi only warns about invalid values and then ignores the flag, so a
  // warning still means the caller's intent would be dropped.
  const problems = parsed.diagnostics.map((diagnostic) => diagnostic.message);

  const reserved = reservedPiFlagsMessage(piArgs);
  if (reserved) problems.push(reserved);
  if (parsed.messages.length > 0 || parsed.fileArgs.length > 0) {
    problems.push("Prompt arguments are not accepted; pass the prompt itself");
  }

  if (problems.length > 0) {
    throw new TypeError(`Invalid Pi flags: ${problems.join("; ")}`);
  }
  return parsed;
}
