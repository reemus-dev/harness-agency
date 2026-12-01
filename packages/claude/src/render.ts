import {text} from "node:stream/consumers";
import {errorMessage} from "@reemus/harness-agency-core/utils/errors";
import {renderClaudePrompt, RenderInputSchema} from "./prompt.js";

// The mod's hook runs this file with Node, since the mod runtime has none.
// It reads one JSON object on stdin and prints one JSON object on stdout.

try {
  const input = RenderInputSchema.parse(JSON.parse(await text(process.stdin)));
  process.stdout.write(JSON.stringify(await renderClaudePrompt(input)));
} catch (error) {
  process.stderr.write(`${errorMessage(error)}\n`);
  process.exitCode = 1;
}
