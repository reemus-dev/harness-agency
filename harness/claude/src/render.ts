import {text} from "node:stream/consumers";
import {errorMessage} from "@reemus/harness-agency-core/utils/errors";
import {renderClaudePrompt, RenderRequestSchema} from "./prompt.js";

// The mod's hook runs this file with Node, since the mod runtime has none.
// It reads one JSON object on stdin and prints one JSON object on stdout.

try {
  const request = RenderRequestSchema.parse(
    JSON.parse(await text(process.stdin)),
  );
  process.stdout.write(JSON.stringify(await renderClaudePrompt(request)));
} catch (error) {
  process.stderr.write(`${errorMessage(error)}\n`);
  process.exitCode = 1;
}
